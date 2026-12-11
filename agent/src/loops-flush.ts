/**
 * loops-flush.ts — files a session's open follow-through items (#378).
 *
 * Run by the detached loops-flush worker. Per session: take the per-session
 * flush lock (a second worker exits quietly), fold the ledger, send only the
 * unfiled items the foreground session wrote, append `filed` for each one the
 * frontend confirms (created, or already on GitHub). Any failure writes
 * nothing, so the items stay open for the next flush or the next-start drain.
 * Items go per project id (project-id.ts, #653): the server files into the repo
 * the user confirmed for that project, and answers `needs link` when there is none.
 */
import { dirname } from 'node:path'
import { acquireLock, releaseLock } from './content/lens-paths.js'
import { fetchKnownIssues, postFollowThrough, projectRepoCall, NEEDS_LINK_DETAIL, type FollowThroughItem } from './follow-through-client.js'
import { addFiledToday, filedToday, filerApiKey, filerDailyCap, runIssueFiler } from './issue-filer.js'
import {
  FILEABLE_INFERRED_KINDS, LOOPS_LOCK, LOOPS_LOCK_TTL_MS, appendLoopRecord, fileableLoops, getLoopsPath, loopKey, planUpdates, readLoopRecords, repoFromCwd,
  type LoopItem,
} from './loops-ledger.js'
import { orderForDispatch } from './project-backlog.js'
import { projectIdFor } from './project-id.js'
import { osbornFrontendUrl } from './pushover.js'
import { ignoredModeReason, readProjectLink, readPublicSince } from './config.js'

/** Periodic sweep (#452): a second net for ledgers the live flush missed (a crash, a forgotten session). */
export const SWEEP_ACTIVE_MS = 25 * 60_000
export const SWEEP_QUIET_MS = 24 * 60 * 60_000

/** Every 25 minutes while a session is connected, else once a day. */
export const sweepDue = (now: number, lastAt: number, active: boolean): boolean =>
  now - lastAt >= (active ? SWEEP_ACTIVE_MS : SWEEP_QUIET_MS)

/** A ledger the sweep may file: not written for `idleMs` and not a live session's. */
export const sweepable = (mtimeMs: number, now: number, idleMs: number, live: ReadonlySet<string>, sessionId: string): boolean =>
  now - mtimeMs >= idleMs && !live.has(sessionId)

export type FlushStatus = 'locked' | 'incognito' | 'nothing' | 'needs-link' | 'no-token' | 'error' | 'capped' | 'done'

export interface FlushResult {
  status: FlushStatus
  filed: number
  /** The project filed (the first one when a ledger holds items of several). */
  projectId?: string
  /** The repo the server reported filing into (informational). */
  repo?: string
  /** Projects with no confirmed repo link: their items stay open and nothing was sent to GitHub for them. */
  needsLink?: string[]
  /** Items the server kept off GitHub, and why. */
  held?: Array<{ id: string; why?: string }>
  detail?: string
}

export interface FlushDeps {
  fetchFn?: typeof fetch
  syncToken?: string
  frontendUrl?: string
  /** Test seam: when the project went public, ISO (default: the saved one; undefined = incognito). */
  publicSince?: (cwd: string) => string | undefined
  /** Test seam: the issue filer's daily cap (default: OSBORN_ISSUE_FILER_DAILY_CAP, else 30; null = the filer is off, the flush files as before). */
  filerCap?: number | null
  /** Test seam: the repo the server has linked to a project id (default: asks /api/project-repo status). */
  linkedRepo?: (projectId: string) => Promise<string | undefined>
  /** Test seam: the issue filer's model call. */
  filer?: typeof runIssueFiler
  now?: number
}

// Small enough that the route answers inside the client's timeout (it creates issues one by one).
const MAX_BATCH = 10

/**
 * The repo to SUGGEST when offering a server link (#653): the repo the user confirmed locally (#685, it won over the
 * origin on main, #841), else the cwd's github.com origin. Never a filing target: the server files only into the
 * project's confirmed link.
 */
export function suggestedRepo(cwd: string, seams: { repoFor?: (cwd: string) => string | undefined; linkedRepo?: (cwd: string) => string | undefined } = {}): { repo?: string; via?: 'origin' | 'link' } {
  const linked = (seams.linkedRepo ?? readProjectLink)(cwd)
  if (linked) return { repo: linked, via: 'link' }
  const origin = (seams.repoFor ?? repoFromCwd)(cwd)
  return origin ? { repo: origin, via: 'origin' } : {}
}

/**
 * The one-time "file this project's items to <repo>?" offer (#841): the cwd's github.com origin when the project has
 * no stored link and is not yet public; a linked project is never offered another repo. Served by `filingState` as `offer`.
 * The yes is a server confirmation (#653), never an automatic link.
 */
export function filingOffer(cwd: string, seams: { repoFor?: (cwd: string) => string | undefined; linkedRepo?: (cwd: string) => string | undefined; publicSince?: (cwd: string) => string | undefined } = {}): string | undefined {
  if ((seams.linkedRepo ?? readProjectLink)(cwd) || (seams.publicSince ?? readPublicSince)(cwd)) return undefined
  return (seams.repoFor ?? repoFromCwd)(cwd)
}

/** The project's confirmed repo, or undefined (none, or the server could not say). */
async function linkedRepoOf(frontendUrl: string, token: string | undefined, projectId: string, fetchFn?: typeof fetch): Promise<string | undefined> {
  const r = await projectRepoCall(frontendUrl, token, { action: 'status', projectId }, fetchFn)
  return 'data' in r && typeof r.data.repo === 'string' ? r.data.repo : undefined
}

type ProjectOutcome = { status: 'done' | 'needs-link' | 'error' | 'capped'; filed: number; repo?: string; detail?: string }

/** A plan file's key: the session and the file's id, so it is stable for a retried flush and distinct per session. */
const planKey = (sessionId: string, id: string) => `${sessionId} ${id}`

/** Sends each rewritten plan file's newest excerpt for its issue in the project's linked repo; a confirmed answer closes the update (`filed` clears the stale mark). Returns how many closed. */
async function updateFiledPlans(sessionId: string, cwd: string, projectId: string, updates: LoopItem[], syncToken: string, deps: FlushDeps): Promise<number> {
  const byKey = new Map(updates.slice(0, MAX_BATCH).map((it) => [loopKey(it.kind, planKey(sessionId, it.id)), it]))
  const payload: FollowThroughItem[] = [...byKey].map(([key, it]) => ({ key, kind: it.kind, text: it.text, body: it.body, update: true, source: it.source, origin: it.origin, ...(typeof it.turn === 'number' ? { turn: it.turn } : {}) }))
  const results = await postFollowThrough(deps.frontendUrl ?? osbornFrontendUrl(), syncToken, projectId, payload, deps.fetchFn, undefined, (d) => console.log(`[follow-through] plan update refused: ${d}`))
  if (results === 'error' || results === 'needs-link') return 0
  let sent = 0
  for (const r of results) {
    const it = byKey.get(r.key)
    if (!it) continue
    // Held: the repo is public, so the update is never sent again from this project (as an open item held is not).
    if (r.action === 'held') appendLoopRecord(sessionId, cwd, { kind: 'held', id: it.id, projectId })
    else if (r.url && (r.action === 'updated' || r.action === 'skipped') && appendLoopRecord(sessionId, cwd, { kind: 'filed', id: it.id, url: r.url, projectId })) sent++
  }
  return sent
}

export async function flushSession(sessionId: string, cwd: string, deps: FlushDeps = {}): Promise<FlushResult> {
  // Incognito (the default) files nothing; a public project files only what was recorded after the switch.
  const since = (deps.publicSince ?? readPublicSince)(cwd)
  if (!since) {
    const why = deps.publicSince ? undefined : ignoredModeReason(cwd)
    return { status: 'incognito', filed: 0, ...(why ? { detail: `projectModes entry ignored: ${why}` } : {}) }
  }
  const lockDir = dirname(getLoopsPath(sessionId, cwd))
  if (!acquireLock(lockDir, deps.now ?? Date.now(), LOOPS_LOCK, LOOPS_LOCK_TTL_MS)) return { status: 'locked', filed: 0 }
  try {
    const records = readLoopRecords(sessionId, cwd)
    const open = fileableLoops(records).filter((i) => i.at >= since)
    const updates = planUpdates(records).filter((i) => i.at >= since)
    if (!open.length && !updates.length) return { status: 'nothing', filed: 0 }
    // The whole batch files under the session folder's own project: a stamp on a record (an id from before the folder
    // had an origin, a room's id) must never strand an item on an id that is never offered a link.
    const cwdProject = projectIdFor(cwd)
    const projectOf = (_i: LoopItem) => cwdProject
    // Once a project has held an item back its repo is known public: inferred items, and any ask it held (a
    // security-sounding one), are not re-sent (they would only be held again). The user's own asks go first so a
    // long tail of inferred items cannot starve them out.
    // A held record names the repo that held it; after a relink to another repo the old holds no longer count.
    const heldRecords = records.filter((r) => r.kind === 'held' && r.id)
    let currentRepo: string | undefined
    if (heldRecords.some((r) => r.repo)) {
      const token = deps.syncToken ?? process.env.OSBORN_SYNC_TOKEN
      currentRepo = await (deps.linkedRepo ?? ((pid: string) => linkedRepoOf(deps.frontendUrl ?? osbornFrontendUrl(), token, pid, deps.fetchFn)))(cwdProject)
    }
    const heldIn = new Map<string, Set<string>>()
    for (const r of heldRecords) {
      if (r.repo && currentRepo !== undefined && r.repo !== currentRepo) continue
      if (!heldIn.has(cwdProject)) heldIn.set(cwdProject, new Set())
      heldIn.get(cwdProject)!.add(r.id!)
    }
    const byProject = new Map<string, LoopItem[]>()
    for (const i of orderForDispatch(open)) {
      const pid = projectOf(i)
      const heldHere = heldIn.get(pid)
      if (heldHere && (heldHere.has(i.id) || (i.source !== 'explicit' && !FILEABLE_INFERRED_KINDS.has(i.kind)))) continue
      if (!byProject.has(pid)) byProject.set(pid, [])
      const batch = byProject.get(pid)!
      if (batch.length < MAX_BATCH) batch.push(i)
    }
    // A plan file rewritten after its issue was filed (#451): the issue is edited in place. The issue filer is skipped (it
    // would call the item a duplicate of its own issue); a project that held something back is public, so it is not sent.
    const updatesByProject = new Map<string, LoopItem[]>()
    for (const u of updates) {
      const pid = projectOf(u)
      if (heldIn.has(pid)) continue
      if (!updatesByProject.has(pid)) updatesByProject.set(pid, [])
      updatesByProject.get(pid)!.push(u)
    }
    if (!byProject.size && !updatesByProject.size) return { status: 'nothing', filed: 0 }
    const syncToken = deps.syncToken ?? process.env.OSBORN_SYNC_TOKEN
    if (!syncToken) return { status: 'no-token', filed: 0 }
    let updated = 0
    for (const [pid, ups] of updatesByProject) updated += await updateFiledPlans(sessionId, cwd, pid, ups, syncToken, deps)
    if (!byProject.size) return { status: updated ? 'done' : 'nothing', filed: 0, ...(updated ? { detail: `${updated} plan update(s)` } : {}) }

    const cap = deps.filerCap !== undefined ? deps.filerCap : filerDailyCap()
    const frontendUrl = deps.frontendUrl ?? osbornFrontendUrl()
    const outcomes: Array<ProjectOutcome & { projectId: string }> = []
    const needsLink: string[] = []
    const held: Array<{ id: string; why?: string }> = []
    let created = 0

    for (const [projectId, items] of byProject) {
      const byKey = new Map<string, string>()
      const payload: FollowThroughItem[] = []
      for (const it of items) {
        // A plan file's text changes on every rewrite, so its key is the session and the file's id: stable for a retried
        // flush, yet distinct per session (the server dedupes on repo and key, so two sessions' plan.md must not collide).
        const key = loopKey(it.kind, it.kind === 'plan_file' ? planKey(sessionId, it.id) : it.text)
        if (byKey.has(key)) continue
        byKey.set(key, it.id)
        payload.push({ key, kind: it.kind, text: it.text, ...(it.kind === 'plan_file' && it.body ? { body: it.body } : {}), source: it.source, origin: it.origin, ...(typeof it.turn === 'number' ? { turn: it.turn } : {}), ...(it.detail ? { detail: it.detail } : {}), ...(it.snapshot ? { snapshot: it.snapshot } : {}) })
      }
      if (!payload.length) continue

      // The issue filer (#457) runs here, at the flush point, unless filerDailyCap() is null (`0`, `off`, not a whole number): it merges duplicates against the
      // linked repo's open and closed issues and drops what is finished or noise. Capped or unreadable: nothing is filed, items stay open.
      const merged = new Map<string, string>()
      if (cap) {
        const room = cap - filedToday(deps.now) - created
        if (room <= 0) { outcomes.push({ projectId, status: 'capped', filed: 0 }); continue }
        // No usable key: say so (the flush log line prints `detail`) before the known-issues fetch, which could not help.
        if (!deps.filer && !filerApiKey()) { outcomes.push({ projectId, status: 'error', filed: 0, detail: 'issue filer has no usable ANTHROPIC_API_KEY' }); continue }
        let knownDetail: string | undefined
        const known = await fetchKnownIssues(frontendUrl, syncToken, projectId, deps.fetchFn, undefined, (d) => { knownDetail = d })
        if (!known && knownDetail === NEEDS_LINK_DETAIL) { needsLink.push(projectId); outcomes.push({ projectId, status: 'needs-link', filed: 0 }); continue }
        if (!known) { outcomes.push({ projectId, status: 'error', filed: 0, detail: knownDetail ? `known issues unreadable: ${knownDetail}` : 'known issues unreadable' }); continue }
        const decisions = await (deps.filer ?? runIssueFiler)(payload, known)
        if (!decisions) { outcomes.push({ projectId, status: 'error', filed: 0, detail: 'issue filer gave no usable answer' }); continue }
        const keep: FollowThroughItem[] = []
        // Payload order (the user's own asks first), so a small `room` never goes to an inferred item ahead of an explicit one.
        const byDecision = new Map(decisions.map((d) => [d.key, d]))
        for (const it of payload) {
          const d = byDecision.get(it.key)!
          const id = byKey.get(d.key)!
          // The user's own explicit ask is never judged away as noise: a skip or merge of one files it like 'file'.
          if (d.action === 'skip' && it.source !== 'explicit') appendLoopRecord(sessionId, cwd, { kind: 'judged', id, projectId })
          // Not 'filed': the recap would tell the user it was filed, and the issue may be closed.
          else if (d.action === 'duplicate') appendLoopRecord(sessionId, cwd, { kind: 'judged', id, projectId })
          else if (d.action === 'merge' && it.source !== 'explicit') merged.set(id, d.into)
          else if (keep.length < room) keep.push(it)
        }
        payload.splice(0, payload.length, ...keep)
        if (!payload.length) { outcomes.push({ projectId, status: 'done', filed: 0 }); continue }
      }

      let detail: string | undefined
      const results = await postFollowThrough(frontendUrl, syncToken, projectId, payload, deps.fetchFn, undefined, (d) => { detail = d })
      // No confirmed link: nothing went to GitHub, every item stays open until the user confirms one (index.ts offers it).
      if (results === 'needs-link') { needsLink.push(projectId); outcomes.push({ projectId, status: 'needs-link', filed: 0 }); continue }
      if (results === 'error') { outcomes.push({ projectId, status: 'error', filed: 0, ...(detail ? { detail } : {}) }); continue }
      let filed = 0
      const unjudgedN = results.filter((r) => r.action === 'error' && r.why === 'unjudged').length
      if (unjudgedN) detail = `${unjudgedN} item${unjudgedN === 1 ? '' : 's'} not screened (the security check gave no verdict); nothing posted, the next flush asks again`
      for (const r of results) {
        const id = byKey.get(r.key)
        if (!id) continue
        // Held: security-sounding (never posted anywhere), or a public repo and not the user's own ask. Stays a local item.
        if (r.action === 'held') {
          appendLoopRecord(sessionId, cwd, { kind: 'held', id, projectId, ...(results.repo ? { repo: results.repo } : {}), ...(r.why ? { why: r.why } : {}) })
          held.push({ id, ...(r.why ? { why: r.why } : {}) })
        }
        if (!r.url || (r.action !== 'created' && r.action !== 'skipped')) continue
        if (appendLoopRecord(sessionId, cwd, { kind: 'filed', id, url: r.url, projectId })) filed++
        if (r.action === 'created') created++
        // Items the filer merged into this one are covered by its issue.
        for (const [from, into] of merged) if (into === r.key) appendLoopRecord(sessionId, cwd, { kind: 'filed', id: from, url: r.url, projectId })
      }
      outcomes.push({ projectId, status: 'done', filed, ...(results.repo ? { repo: results.repo } : {}), ...(unjudgedN && detail ? { detail } : {}) })
    }
    if (cap) addFiledToday(created, deps.now)

    if (!outcomes.length) return { status: updated ? 'done' : 'nothing', filed: 0, ...(updated ? { detail: `${updated} plan update(s)` } : {}) }
    // One project's failure keeps its own items open; another project that filed still counts.
    const filed = outcomes.reduce((n, o) => n + o.filed, 0)
    const pick = (s: ProjectOutcome['status']) => outcomes.find((o) => o.status === s)
    const lead = pick('error') ?? pick('done') ?? pick('needs-link') ?? outcomes[0]
    const repo = outcomes.find((o) => o.repo)?.repo
    const detail = outcomes.map((o) => o.detail).filter(Boolean).join('; ')
    return {
      status: lead.status, filed, projectId: outcomes[0].projectId,
      ...(repo ? { repo } : {}), ...(needsLink.length ? { needsLink } : {}), ...(held.length ? { held } : {}), ...(detail ? { detail } : {}),
    }
  } finally {
    releaseLock(lockDir, LOOPS_LOCK)
  }
}

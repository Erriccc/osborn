/**
 * loops-flush.ts — files a session's open follow-through items (#378).
 *
 * Run by the detached loops-flush worker. Per session: take the per-session
 * flush lock (a second worker exits quietly), fold the ledger, send only the
 * unfiled items the foreground session wrote, append `filed` for each one the
 * frontend confirms (created, or already on GitHub). Any failure writes
 * nothing, so the items stay open for the next flush or the next-start drain.
 */
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { acquireLock, releaseLock } from './content/lens-paths.js'
import { fetchKnownIssues, postFollowThrough, type FollowThroughItem } from './follow-through-client.js'
import { filerRoute } from './filer-model.js'
import { addFiledToday, filedToday, filerDailyCap, runIssueFiler } from './issue-filer.js'
import {
  FILEABLE_INFERRED_KINDS, LOOPS_LOCK, LOOPS_LOCK_TTL_MS, appendLoopRecord, fileableLoops, type LoopItem, getLoopsPath, loopKey, planUpdates, readLoopRecords, repoFromCwd,
} from './loops-ledger.js'
import { orderForDispatch } from './project-backlog.js'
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

export type FlushStatus = 'locked' | 'incognito' | 'nothing' | 'no-repo' | 'no-token' | 'error' | 'capped' | 'done'

export interface FlushDeps {
  fetchFn?: typeof fetch
  syncToken?: string
  frontendUrl?: string
  /** Test seam: the repo for a cwd (default: the github.com origin). */
  repoFor?: (cwd: string) => string | undefined
  /** Test seam: the fallback repo when the cwd has no origin (default: OSBORN_FOLLOW_THROUGH_DEFAULT_REPO). */
  defaultRepo?: string
  /** Test seam: when the project went public, ISO (default: the saved one; undefined = incognito). */
  publicSince?: (cwd: string) => string | undefined
  /** Test seam: the cwd's linked repo (default: the saved link). */
  linkedRepo?: (cwd: string) => string | undefined
  /** Test seam: the issue filer's daily cap (default: OSBORN_ISSUE_FILER_DAILY_CAP, else 30; null = the filer is off, the flush files as before). */
  filerCap?: number | null
  /** Test seam: the issue filer's model call. */
  filer?: typeof runIssueFiler
  now?: number
}

// Small enough that the route answers inside the client's timeout (it creates issues one by one).
const MAX_BATCH = 10

/** The cwd or any parent holds `.git`, as `git remote get-url` resolves it (a subfolder counts). */
function inGitCheckout(cwd: string): boolean {
  for (let d = resolve(cwd); ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return true
    if (dirname(d) === d) return false
  }
}

/**
 * Where a project's follow-through goes: the project's linked repo (#685) wins, then the cwd's own origin (public projects only, #841); a folder
 * with neither falls back to the configured default (validated by the route, whose refusal the worker logs). The
 * default applies only outside a git checkout.
 */
export function filingRepo(cwd: string, deps: FlushDeps = {}): { repo?: string; via?: 'origin' | 'link' | 'default' } {
  const origin = (deps.repoFor ?? repoFromCwd)(cwd)
  const linked = (deps.linkedRepo ?? readProjectLink)(cwd)
  // The user's confirmed link wins, even over the origin (#841). A public project with no link already chose to file
  // (the Privacy chip, an earlier release), so its origin files; an origin never files before either (see `filingOffer`).
  if (linked) return { repo: linked, via: 'link' }
  if (origin) return (deps.publicSince ?? readPublicSince)(cwd) ? { repo: origin, via: 'origin' } : {}
  const fallback = inGitCheckout(cwd) ? undefined : deps.defaultRepo ?? (process.env.OSBORN_FOLLOW_THROUGH_DEFAULT_REPO?.trim() || undefined)
  return fallback ? { repo: fallback, via: 'default' } : {}
}

/** The project's GitHub repo for reading (a saved link, else its github.com origin, else the default); reading public issues is not filing, so an incognito clone counts. */
export function projectRepo(cwd: string, deps: FlushDeps = {}): string | undefined {
  return filingRepo(cwd, deps).repo ?? (deps.repoFor ?? repoFromCwd)(cwd)
}

/**
 * The one-time "file this project's items to <repo>?" offer (#841): the cwd's github.com origin when the project has
 * no stored link and is not yet public; a linked project is never offered another repo. Served by `filingState` as `offer`.
 * An origin files only after a link is saved or the project is public (`filingRepo`), so the yes (`POST /project-filing {repo}` or `{mode: 'public'}`, the spoken yes) saves the link; no yes, no filing.
 */
export function filingOffer(cwd: string, deps: FlushDeps = {}): string | undefined {
  if ((deps.linkedRepo ?? readProjectLink)(cwd) || (deps.publicSince ?? readPublicSince)(cwd)) return undefined
  return (deps.repoFor ?? repoFromCwd)(cwd)
}

/** Whether `flushSession` can file anything for this project: public mode and a repo to file to (#854: no read-back otherwise). */
export function filingPossible(cwd: string, deps: FlushDeps = {}): boolean {
  return !!(deps.publicSince ?? readPublicSince)(cwd) && !!filingRepo(cwd, deps).repo
}

/** A plan file's key: the session and the file's id, so it is stable for a retried flush and distinct per session. */
const planKey = (sessionId: string, id: string) => `${sessionId} ${id}`

/** Sends each rewritten plan file's newest excerpt for its issue; a confirmed answer closes the update (`filed` clears the stale mark). Returns how many closed. */
async function updateFiledPlans(sessionId: string, cwd: string, repo: string, updates: LoopItem[], deps: FlushDeps): Promise<number> {
  const syncToken = deps.syncToken ?? process.env.OSBORN_SYNC_TOKEN
  if (!syncToken) return 0
  const byKey = new Map(updates.slice(0, MAX_BATCH).map((it) => [loopKey(it.kind, planKey(sessionId, it.id)), it]))
  const payload: FollowThroughItem[] = [...byKey].map(([key, it]) => ({ key, kind: it.kind, text: it.text, body: it.body, update: true, source: it.source, origin: it.origin, ...(typeof it.turn === 'number' ? { turn: it.turn } : {}) }))
  const results = await postFollowThrough(deps.frontendUrl ?? osbornFrontendUrl(), syncToken, repo, payload, deps.fetchFn, undefined, (d) => console.log(`[follow-through] plan update refused: ${d}`))
  if (results === 'error') return 0
  let sent = 0
  for (const r of results) {
    const it = byKey.get(r.key)
    if (!it) continue
    // Held: the repo is public, so the update is never sent again from this repo (as an open item held is not).
    if (r.action === 'held') appendLoopRecord(sessionId, cwd, { kind: 'held', id: it.id, repo })
    else if (r.url && (r.action === 'updated' || r.action === 'skipped') && appendLoopRecord(sessionId, cwd, { kind: 'filed', id: it.id, url: r.url })) sent++
  }
  return sent
}

export async function flushSession(sessionId: string, cwd: string, deps: FlushDeps = {}): Promise<{ status: FlushStatus; filed: number; repo?: string; via?: 'origin' | 'link' | 'default'; detail?: string }> {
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
    const { repo, via } = filingRepo(cwd, deps)
    if (!repo) return { status: 'no-repo', filed: 0 }
    // Once this repo has held an item back it is known public: inferred items, and any ask it held
    // (a security-sounding one), are not re-sent (they would only be held again; if the repo later
    // turns private, they stay local). The user's own asks go first so a long tail of inferred
    // items cannot starve them out.
    const repoKey = repo.toLowerCase()
    const heldHere = new Set(records.filter((r) => r.kind === 'held' && r.repo?.toLowerCase() === repoKey).map((r) => r.id))
    const repoPublic = heldHere.size > 0
    // A plan file rewritten after its issue was filed (#451): the issue is edited in place. The issue filer is skipped (it
    // would call the item a duplicate of its own issue); a public repo holds it back (the route answers `held`).
    const hasToken = !!(deps.syncToken ?? process.env.OSBORN_SYNC_TOKEN)
    if (!open.length && updates.length && !hasToken) return { status: 'no-token', filed: 0 }
    const updated = updates.length && !repoPublic ? await updateFiledPlans(sessionId, cwd, repo, updates, deps) : 0
    if (!open.length) return { status: updated ? 'done' : 'nothing', filed: 0, repo, via, ...(updated ? { detail: `${updated} plan update(s)` } : {}) }
    const items = orderForDispatch(open.filter((i) => !(repoPublic && i.source !== 'explicit' && !FILEABLE_INFERRED_KINDS.has(i.kind)) && !heldHere.has(i.id)))
      .slice(0, MAX_BATCH)
    if (!items.length) return { status: updated ? 'done' : 'nothing', filed: 0, ...(updated ? { repo, via } : {}) }
    const syncToken = deps.syncToken ?? process.env.OSBORN_SYNC_TOKEN
    if (!syncToken) return { status: 'no-token', filed: 0 }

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
    if (!payload.length) return { status: 'nothing', filed: 0 }

    // The issue filer (#457) runs here, at the flush point, unless filerDailyCap() is null (`0`, `off`, not a whole number): it merges duplicates against the
    // repo's open and closed issues and drops what is finished or noise. Capped or unreadable: nothing is filed, items stay open.
    const cap = deps.filerCap !== undefined ? deps.filerCap : filerDailyCap()
    const frontendUrl = deps.frontendUrl ?? osbornFrontendUrl()
    const merged = new Map<string, string>()
    let created = 0
    if (cap) {
      const room = cap - filedToday(deps.now)
      if (room <= 0) return { status: 'capped', filed: 0, repo, via }
      // No model route (Claude login, Anthropic key, z.ai, OpenRouter): say so (the flush log line prints `detail`) before the known-issues fetch, which could not help.
      const route = deps.filer ? 'injected' : filerRoute()
      if (!route) return { status: 'error', filed: 0, repo, via, detail: 'issue filer has no model route (no Claude login, ANTHROPIC_API_KEY, z.ai or OpenRouter key); items stay open' }
      console.log(`[follow-through] issue filer route: ${route}`)
      let knownDetail: string | undefined
      const known = await fetchKnownIssues(frontendUrl, syncToken, repo, deps.fetchFn, undefined, (d) => { knownDetail = d })
      if (!known) return { status: 'error', filed: 0, repo, via, detail: knownDetail ? `known issues unreadable: ${knownDetail}` : 'known issues unreadable' }
      const decisions = await (deps.filer ?? runIssueFiler)(payload, known)
      if (!decisions) return { status: 'error', filed: 0, repo, via, detail: 'issue filer gave no usable answer' }
      const keep: FollowThroughItem[] = []
      // Payload order (the user's own asks first), so a small `room` never goes to an inferred item ahead of an explicit one.
      const byDecision = new Map(decisions.map((d) => [d.key, d]))
      for (const it of payload) {
        const d = byDecision.get(it.key)!
        const id = byKey.get(d.key)!
        // The user's own explicit ask is never judged away as noise: a skip or merge of one files it like 'file'.
        if (d.action === 'skip' && it.source !== 'explicit') appendLoopRecord(sessionId, cwd, { kind: 'judged', id })
        // Not 'filed': the recap would tell the user it was filed, and the issue may be closed.
        else if (d.action === 'duplicate') appendLoopRecord(sessionId, cwd, { kind: 'judged', id })
        else if (d.action === 'merge' && it.source !== 'explicit') merged.set(id, d.into)
        else if (keep.length < room) keep.push(it)
      }
      payload.splice(0, payload.length, ...keep)
      if (!payload.length) return { status: 'done', filed: 0, repo, via }
    }

    let detail: string | undefined
    const results = await postFollowThrough(frontendUrl, syncToken, repo, payload, deps.fetchFn, undefined, (d) => { detail = d })
    if (results === 'error') return { status: 'error', filed: 0, repo, via, ...(detail ? { detail } : {}) }
    let filed = 0
    for (const r of results) {
      const id = byKey.get(r.key)
      if (!id) continue
      // Held: the repo is public (or its visibility unknown) and the item is not the user's own ask.
      if (r.action === 'held') appendLoopRecord(sessionId, cwd, { kind: 'held', id, repo })
      if (!r.url || (r.action !== 'created' && r.action !== 'skipped')) continue
      if (appendLoopRecord(sessionId, cwd, { kind: 'filed', id, url: r.url })) filed++
      if (r.action === 'created') created++
      // Items the filer merged into this one are covered by its issue.
      for (const [from, into] of merged) if (into === r.key) appendLoopRecord(sessionId, cwd, { kind: 'filed', id: from, url: r.url })
    }
    if (cap) addFiledToday(created, deps.now)
    return { status: 'done', filed, repo, via }
  } finally {
    releaseLock(lockDir, LOOPS_LOCK)
  }
}

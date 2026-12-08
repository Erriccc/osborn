/**
 * Maintainer top-up (#567, slice 5 of #562): sponsor credit may pay for an upstream project's own agent workflow runs,
 * only where the maintainers opted in. This file is the consent gate and the run ledger; it does no network call and
 * holds no key. A log at `$OSBORN_HOME/maintainer/<hash of project dir>.jsonl` (machine-side, like the credit log) records
 * opt-ins, the one offer, declines, pauses and runs; every decision is a fold of it (`foldMaintainer`, `mayAct`).
 * Credit itself stays in `credit-ledger.ts`: a run reserves cents here (escrow-like, never leaves the ledger) and
 * `spendEntry` turns the finished run into the credit log's `spend`.
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readJsonlLines, readRefusal } from './jsonl-sidecar.js'
import { osbornHomeDir } from './lib/safe-artifact-path.js'
import { posInt } from './lib/validate.js'
import type { CreditEntry } from './credit-ledger.js'

export const REPO_SLUG = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
export const OPTIN_FILE = '.github/osborn-funding.json'
export type RunOutcome = 'pr_opened' | 'merged' | 'closed' | 'failed'

export type MaintainerEntry =
  | { kind: 'optin'; id: string; at: string; repo: string; by: string; maxRunCents: number; maxDayCents: number }
  | { kind: 'offer'; id: string; at: string; repo: string; url: string }
  | { kind: 'decline' | 'pause' | 'resume'; id: string; at: string; repo: string }
  | { kind: 'run_start'; id: string; at: string; repo: string; run: string; issue: number; cents: number }
  | { kind: 'run_end'; id: string; at: string; run: string; outcome: RunOutcome; spentCents: number; prUrl?: string }
  | { kind: 'run_outcome'; id: string; at: string; run: string; outcome: RunOutcome; prUrl?: string }

export interface RunState { run: string; repo: string; issue: number; reserved: number; startedAt: string; open: boolean; spentCents: number; outcome?: RunOutcome; prUrl?: string }
export interface RepoState { repo: string; optedIn: boolean; paused: boolean; declined: boolean; offered: boolean; maxRunCents: number; maxDayCents: number }
export interface MaintainerState { repos: Record<string, RepoState>; runs: RunState[]; reservedCents: number; errors: string[] }

/** Who may opt a repo in: GitHub's own answer for the signer's permission on that repo (the caller looks it up). */
export interface VerifiedOwner { login: string; role: 'admin' | 'maintain' | string }

const asRepo = (r: unknown): r is string => typeof r === 'string' && REPO_SLUG.test(r)
const day = (at: string) => String(at).slice(0, 10)

/**
 * The opt-in file, read from the repo's default branch by the caller. It must name its own repo (a copied file does not
 * opt in another repo), carry `optIn: true` and positive caps, and be signed off by a verified admin or maintainer.
 */
export function makeOptin(repo: string, fileText: string, who: VerifiedOwner | null, now: string, id: string): { entry?: MaintainerEntry; refused?: string } {
  if (!asRepo(repo)) return { refused: 'not an owner/name repo' }
  if (!who || !['admin', 'maintain'].includes(who.role) || typeof who.login !== 'string' || !who.login) return { refused: 'the opt-in is not from a verified admin or maintainer of this repo' }
  let j: any
  try { j = JSON.parse(fileText) } catch { return { refused: `${OPTIN_FILE} is not JSON` } }
  if (!j || j.optIn !== true) return { refused: 'optIn is not true' }
  if (String(j.repo).toLowerCase() !== repo.toLowerCase()) return { refused: 'the file names a different repo' }
  if (!posInt(j.maxRunCents) || !posInt(j.maxDayCents) || j.maxRunCents > j.maxDayCents) return { refused: 'needs whole-cent maxRunCents and maxDayCents (run cap no more than day cap)' }
  return { entry: { kind: 'optin', id, at: now, repo: repo.toLowerCase(), by: who.login, maxRunCents: j.maxRunCents, maxDayCents: j.maxDayCents } }
}

/** Fold the log. A bad entry is reported and skipped; a run that was never started, or is ended twice, changes nothing. */
export function foldMaintainer(entries: MaintainerEntry[]): MaintainerState {
  const repos: Record<string, RepoState> = {}
  const runs = new Map<string, RunState>()
  const ids = new Set<string>()
  const errors: string[] = []
  const get = (r: string) => (repos[r] ??= { repo: r, optedIn: false, paused: false, declined: false, offered: false, maxRunCents: 0, maxDayCents: 0 })
  for (const e of entries) {
    const bad = (why: string) => errors.push(`${e?.kind} ${e?.id}: ${why}`)
    if (!e || typeof e.id !== 'string' || !e.id) { errors.push('entry without an id'); continue }
    if (ids.has(e.id)) { bad('duplicate id'); continue }
    const repo = (e as any).repo
    if (e.kind === 'run_end' || e.kind === 'run_outcome') {
      const r = runs.get(e.run)
      if (!r) { bad('unknown run'); continue }
      if (e.kind === 'run_end') {
        if (!r.open) { bad('run already ended'); continue }
        if (!Number.isInteger(e.spentCents) || e.spentCents < 0 || e.spentCents > r.reserved) { bad('spent more than the run reserved'); continue }
        r.open = false; r.spentCents = e.spentCents
      } else if (r.open) { bad('run not ended'); continue }
      r.outcome = e.outcome; if (e.prUrl) r.prUrl = e.prUrl
    } else {
      if (!asRepo(repo)) { bad('needs an owner/name repo'); continue }
      const s = get(repo.toLowerCase())
      if (e.kind === 'optin') {
        if (s.declined) { bad('repo declined; a decline holds until the maintainers undo it'); continue }
        if (!posInt(e.maxRunCents) || !posInt(e.maxDayCents) || e.maxRunCents > e.maxDayCents || !e.by) { bad('needs a signer and caps'); continue }
        Object.assign(s, { optedIn: true, paused: false, maxRunCents: e.maxRunCents, maxDayCents: e.maxDayCents })
      } else if (e.kind === 'offer') { s.offered = true }
      else if (e.kind === 'decline') { s.declined = true; s.optedIn = false }
      else if (e.kind === 'pause') s.paused = true
      else if (e.kind === 'resume') s.paused = false
      else if (e.kind === 'run_start') {
        if (!posInt(e.cents) || !posInt(e.issue) || typeof e.run !== 'string' || !e.run || runs.has(e.run)) { bad('needs a new run id, an issue and positive cents'); continue }
        runs.set(e.run, { run: e.run, repo: repo.toLowerCase(), issue: e.issue, reserved: e.cents, startedAt: e.at, open: true, spentCents: 0 })
      } else { errors.push(`unknown kind ${JSON.stringify((e as any).kind)}`); continue }
    }
    ids.add(e.id)
  }
  const list = [...runs.values()]
  return { repos, runs: list, reservedCents: list.filter((r) => r.open).reduce((n, r) => n + r.reserved, 0), errors }
}

export type Action = 'offer' | 'issue' | 'pr' | 'run'
/**
 * Whether Osborn may act on an upstream repo. Opened issues, PRs and runs need a standing opt-in that is not paused or
 * declined. The single `offer` (an issue explaining this, the only contact before consent) is allowed once and never
 * after a decline. A run also needs `cents` within the repo's per-run and per-day caps and within what is unreserved
 * of `balance` (the credit set aside for this repo: `allocated['upstream:owner/name']` in the credit ledger's fold).
 */
export function mayAct(st: MaintainerState, repoIn: string, action: Action, ctx: { cents?: number; balance?: number; now?: string } = {}): { ok: boolean; reason?: string } {
  if (!asRepo(repoIn)) return { ok: false, reason: 'not an owner/name repo' }
  const s = st.repos[repoIn.toLowerCase()]
  if (action === 'offer') {
    if (s?.declined) return { ok: false, reason: 'the maintainers declined' }
    if (s?.offered || s?.optedIn) return { ok: false, reason: 'already contacted once' }
    return { ok: true }
  }
  if (!s?.optedIn) return { ok: false, reason: s?.declined ? 'the maintainers declined' : 'no maintainer opt-in' }
  if (s.paused) return { ok: false, reason: 'the maintainers paused funding' }
  if (action !== 'run') return { ok: true }
  const cents = ctx.cents
  if (!posInt(cents)) return { ok: false, reason: 'needs positive cents' }
  if (cents > s.maxRunCents) return { ok: false, reason: 'over the per-run cap' }
  const today = day(ctx.now ?? new Date().toISOString())
  const used = st.runs.filter((r) => r.repo === s.repo && day(r.startedAt) === today).reduce((n, r) => n + (r.open ? r.reserved : r.spentCents), 0)
  if (used + cents > s.maxDayCents) return { ok: false, reason: 'over the per-day cap' }
  if (ctx.balance === undefined || cents > ctx.balance - st.reservedCents) return { ok: false, reason: 'not enough unreserved credit' }
  return { ok: true }
}

/** The finished run as a credit-ledger spend drawn from the credit set aside for its upstream repo, so the balance falls only by what the run used. Null when it used nothing. */
export function spendEntry(r: RunState, id: string, at: string): CreditEntry | null {
  return !r.open && r.spentCents > 0 ? { kind: 'spend', id, at, cents: r.spentCents, run: r.run, issue: r.issue, route: `upstream:${r.repo}` } : null
}

/** What the sponsor sees: each run's issue, spend, outcome and PR link. */
export const sponsorView = (st: MaintainerState) =>
  st.runs.map((r) => ({ run: r.run, repo: r.repo, issue: r.issue, cents: r.open ? r.reserved : r.spentCents, open: r.open, outcome: r.outcome ?? null, prUrl: r.prUrl ?? null }))

export const maintainerFile = (dir: string): string =>
  join(osbornHomeDir(), 'maintainer', createHash('sha256').update(dir).digest('hex').slice(0, 16) + '.jsonl')

export function readMaintainer(dir: string): { entries: MaintainerEntry[]; refused?: string } {
  const path = maintainerFile(dir)
  const refused = readRefusal(path, 1_000_000)
  return refused ? { entries: [], refused } : { entries: readJsonlLines(path) as MaintainerEntry[] }
}

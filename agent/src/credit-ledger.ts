/**
 * Donation credit ledger (#570, #565): a log in `$OSBORN_HOME/credits/<hash of project dir>.jsonl` (machine-side, outside the project tree: a cloned repo can ship a file there, and donor names would be committed). The agent's pre-approved Bash can still write it and nothing enforces append-only yet; a payment webhook must be its only writer before a balance is trusted. A donor pays a payment
 * partner (merchant of record, never us); the confirmed payment becomes a `donate` entry, and agent runs `spend` it.
 * Nobody's API key is held. A balance is always the fold of the log; a spend draws from the oldest donations first and
 * records which, so each donation shows where its credit went. Amounts are whole US cents.
 */
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { appendJsonlLine, readJsonlLines, readRefusal } from './jsonl-sidecar.js'
import { osbornHomeDir } from './lib/safe-artifact-path.js'
import { posInt } from './lib/validate.js'
import { isRepoSlug } from './config.js'

export type CreditEntry =
  | { kind: 'donate'; id: string; at: string; donor: string; cents: number; ref: string }
  | { kind: 'spend'; id: string; at: string; cents: number; run: string; issue?: number; route?: string }
  | { kind: 'allocate'; id: string; at: string; donation: string; route: string; cents: number }
  | { kind: 'refund'; id: string; at: string; donation: string; cents: number }
  | { kind: 'expire'; id: string; at: string; donation: string }

/** Where a pledge can go (#565): the project itself, a replicable dev environment, or an upstream project as `upstream:owner/name`. */
export const isRoute = (r: unknown): r is string => typeof r === 'string' && (r === 'project' || r === 'environment' || (r.startsWith('upstream:') && isRepoSlug(r.slice(9))))
export interface DonationState {
  id: string; donor: string; cents: number
  /** Unspent and unallocated: what the streamer can still allocate, and what a spend with no route draws from. */
  remaining: number
  /** Credit set aside for a route and not yet spent, by route. */
  allocated: Record<string, number>
  spent: { run: string; issue?: number; cents: number; route?: string }[]
  refunded: number; expired: boolean
}
export interface CreditState {
  /** Unallocated live credit. */
  balance: number
  /** Live credit set aside, by route. */
  allocated: Record<string, number>
  donations: DonationState[]; errors: string[]
}

/** Split `cents` by whole percentages that add to 100 (a sponsor's choice or a streamer's default), the remainder going to the largest shares first, so the parts always sum to `cents`. Null for a bad split. */
function splitByPercent(cents: number, split: { route: string; percent: number }[]): { route: string; cents: number }[] | null {
  if (!posInt(cents) || !split.length || split.some((p) => !isRoute(p.route) || !Number.isInteger(p.percent) || p.percent <= 0)) return null
  if (new Set(split.map((p) => p.route)).size !== split.length || split.reduce((n, p) => n + p.percent, 0) !== 100) return null
  const parts = split.map((p) => ({ route: p.route, percent: p.percent, cents: Math.floor((cents * p.percent) / 100) }))
  let left = cents - parts.reduce((n, p) => n + p.cents, 0)
  for (const p of [...parts].sort((a, b) => b.percent - a.percent)) { if (!left) break; p.cents++; left-- }
  return parts.filter((p) => p.cents > 0).map(({ route, cents }) => ({ route, cents }))
}

/** Fold the log. An entry that breaks a rule is reported and skipped, so a bad line never changes a balance. */
export function foldCredits(entries: CreditEntry[], opts: { perIssueCapCents?: number } = {}): CreditState {
  const ds = new Map<string, DonationState>()
  const ids = new Set<string>()
  const refs = new Set<string>()
  const perIssue = new Map<number, number>()
  const errors: string[] = []
  const live = () => [...ds.values()].filter((d) => !d.expired && d.remaining > 0)
  for (const e of entries) {
    const bad = (why: string) => errors.push(`${e?.kind} ${e?.id}: ${why}`)
    if (!e || typeof e.id !== 'string' || !e.id) { errors.push('entry without an id'); continue }
    if (ids.has(e.id)) { bad('duplicate id'); continue }
    if (e.kind === 'donate') {
      if (!posInt(e.cents) || typeof e.donor !== 'string' || !e.donor || typeof e.ref !== 'string' || !e.ref) { bad('needs donor, payment ref and positive cents'); continue }
      if (refs.has(e.ref)) { bad('payment ref already recorded'); continue }  // a replayed webhook never credits twice
      refs.add(e.ref)
      ds.set(e.id, { id: e.id, donor: e.donor, cents: e.cents, remaining: e.cents, allocated: {}, spent: [], refunded: 0, expired: false })
    } else if (e.kind === 'allocate') {
      const d = ds.get(e.donation)
      if (!d || d.expired || !posInt(e.cents) || !isRoute(e.route)) { bad('needs a live donation, a known route and positive cents'); continue }
      if (e.cents > d.remaining) { bad('exceeds the unallocated credit'); continue }  // allocations never exceed the balance
      d.remaining -= e.cents; d.allocated[e.route] = (d.allocated[e.route] ?? 0) + e.cents
    } else if (e.kind === 'spend') {
      const route = e.route
      // A string or null issue would be counted apart from the number and slip past the per-issue cap.
      if (!posInt(e.cents) || typeof e.run !== 'string' || !e.run || (e.issue !== undefined && !posInt(e.issue)) || (route !== undefined && !isRoute(route))) { bad('needs run, positive cents, a whole issue number and a known route if any'); continue }
      // A spend with a route draws from credit set aside for it; with none, from unallocated credit.
      const pool = [...ds.values()].filter((d) => !d.expired && (route === undefined ? d.remaining : d.allocated[route] ?? 0) > 0)
      const have = (d: DonationState) => (route === undefined ? d.remaining : d.allocated[route] ?? 0)
      if (e.cents > pool.reduce((n, d) => n + have(d), 0)) { bad('exceeds the balance'); continue }
      if (e.issue !== undefined && opts.perIssueCapCents !== undefined && (perIssue.get(e.issue) ?? 0) + e.cents > opts.perIssueCapCents) { bad('exceeds the per-issue cap'); continue }
      let left = e.cents
      for (const d of pool) {
        const take = Math.min(have(d), left)
        if (route === undefined) d.remaining -= take; else d.allocated[route] -= take
        left -= take
        d.spent.push({ run: e.run, issue: e.issue, cents: take, ...(route ? { route } : {}) })
        if (!left) break
      }
      if (e.issue !== undefined) perIssue.set(e.issue, (perIssue.get(e.issue) ?? 0) + e.cents)
    } else if (e.kind === 'refund') {
      const d = ds.get(e.donation)
      if (!d || !posInt(e.cents) || e.cents > d.remaining + Object.values(d.allocated).reduce((n, c) => n + c, 0)) { bad('unknown donation or more than is unspent'); continue }  // spent credit is never refunded; set-aside credit is unspent
      // Unallocated credit goes back first, then the routes in the order they were set aside.
      let left = e.cents
      const rest = Math.min(left, d.remaining); d.remaining -= rest; left -= rest
      for (const r of Object.keys(d.allocated)) { const t = Math.min(left, d.allocated[r]); d.allocated[r] -= t; left -= t }
      d.refunded += e.cents
    } else if (e.kind === 'expire') {
      const d = ds.get(e.donation)
      if (!d) { bad('unknown donation'); continue }
      d.expired = true
    } else { errors.push(`unknown kind ${JSON.stringify((e as any).kind)}`); continue }
    ids.add(e.id)
  }
  const donations = [...ds.values()]
  const allocated: Record<string, number> = {}
  for (const d of donations) if (!d.expired) for (const [r, c] of Object.entries(d.allocated)) if (c) allocated[r] = (allocated[r] ?? 0) + c
  return { balance: live().reduce((n, d) => n + d.remaining, 0), allocated, donations, errors }
}

/**
 * The `allocate` entries for one donation's unallocated credit (#565): `cents` (default: all that is unallocated) for one
 * `route`, or split by a list of whole percentages. Checked by folding the log with the new entries, so a refusal is the
 * fold's own reason. Nothing is written here.
 */
export function planAllocation(entries: CreditEntry[], req: { donation?: unknown; cents?: unknown; route?: unknown; split?: unknown }, now = new Date().toISOString()): { entries: CreditEntry[] } | { error: string } {
  const before = foldCredits(entries)
  const d = typeof req.donation === 'string' ? before.donations.find((x) => x.id === req.donation) : undefined
  if (!d || d.expired) return { error: 'unknown or expired donation' }
  const cents = req.cents === undefined ? d.remaining : req.cents
  if (!posInt(cents)) return { error: 'cents must be a positive whole number' }
  const parts = req.split !== undefined
    ? splitByPercent(cents, Array.isArray(req.split) ? req.split.map((p: any) => ({ route: p?.route, percent: p?.percent })) : [])
    : isRoute(req.route) ?[{ route: req.route, cents }] : null
  if (!parts) return { error: 'send a route (project, environment or upstream:owner/name) or a split of whole percentages that adds to 100' }
  const added: CreditEntry[] = parts.map((p) => ({ kind: 'allocate', id: randomUUID(), at: now, donation: d.id, route: p.route, cents: p.cents }))
  const after = foldCredits([...entries, ...added])
  return after.errors.length > before.errors.length ? { error: after.errors[after.errors.length - 1] } : { entries: added }
}

/** Append entries to the project's log. */
export const appendCredits = (dir: string, entries: CreditEntry[]): void => { for (const e of entries) appendJsonlLine(creditsFile(dir), JSON.stringify(e)) }

/** Where a project's log lives: machine-side, keyed by the project dir. */
export const creditsFile = (dir: string): string =>
  join(osbornHomeDir(), 'credits', createHash('sha256').update(dir).digest('hex').slice(0, 16) + '.jsonl')

/** The project's log; a torn or blank line is skipped. A non-regular file (a FIFO, /dev/zero) or one over 1 MB is refused, and says why. */
export function readCredits(dir: string): { entries: CreditEntry[]; refused?: string } {
  const path = creditsFile(dir)
  const refused = readRefusal(path, 1_000_000)
  return refused ? { entries: [], refused } : { entries: readJsonlLines(path) as CreditEntry[] }
}

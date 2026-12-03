/**
 * Donation credit ledger (#570, #565): a log in `$OSBORN_HOME/credits/<hash of project dir>.jsonl` (machine-side, outside the project tree: the agent's pre-approved Bash can write the project tree, a cloned repo can ship a file there, and donor names would be committed). Nothing enforces append-only on the file yet; a payment webhook must be its only writer. A donor pays a payment
 * partner (merchant of record, never us); the confirmed payment becomes a `donate` entry, and agent runs `spend` it.
 * Nobody's API key is held. A balance is always the fold of the log; a spend draws from the oldest donations first and
 * records which, so each donation shows where its credit went. Amounts are whole US cents.
 */
import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readJsonlLines } from './jsonl-sidecar.js'

export type CreditEntry =
  | { kind: 'donate'; id: string; at: string; donor: string; cents: number; ref: string }
  | { kind: 'spend'; id: string; at: string; cents: number; run: string; issue?: number; packet?: string }
  | { kind: 'refund'; id: string; at: string; donation: string; cents: number }
  | { kind: 'expire'; id: string; at: string; donation: string }

export interface DonationState { id: string; donor: string; cents: number; remaining: number; spent: { run: string; issue?: number; cents: number }[]; refunded: number; expired: boolean }
export interface CreditState { balance: number; donations: DonationState[]; errors: string[] }

export const posInt = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0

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
      ds.set(e.id, { id: e.id, donor: e.donor, cents: e.cents, remaining: e.cents, spent: [], refunded: 0, expired: false })
    } else if (e.kind === 'spend') {
      const total = live().reduce((n, d) => n + d.remaining, 0)
      // A string or null issue would be counted apart from the number and slip past the per-issue cap.
      if (!posInt(e.cents) || typeof e.run !== 'string' || !e.run || (e.issue !== undefined && !posInt(e.issue))) { bad('needs run, positive cents and a whole issue number if any'); continue }
      if (e.cents > total) { bad('exceeds the balance'); continue }
      if (e.issue !== undefined && opts.perIssueCapCents !== undefined && (perIssue.get(e.issue) ?? 0) + e.cents > opts.perIssueCapCents) { bad('exceeds the per-issue cap'); continue }
      let left = e.cents
      for (const d of live()) {
        const take = Math.min(d.remaining, left)
        d.remaining -= take; left -= take
        d.spent.push({ run: e.run, issue: e.issue, cents: take })
        if (!left) break
      }
      if (e.issue !== undefined) perIssue.set(e.issue, (perIssue.get(e.issue) ?? 0) + e.cents)
    } else if (e.kind === 'refund') {
      const d = ds.get(e.donation)
      if (!d || !posInt(e.cents) || e.cents > d.remaining) { bad('unknown donation or more than is unspent'); continue }  // spent credit is never refunded
      d.remaining -= e.cents; d.refunded += e.cents
    } else if (e.kind === 'expire') {
      const d = ds.get(e.donation)
      if (!d) { bad('unknown donation'); continue }
      d.expired = true
    } else { errors.push(`unknown kind ${JSON.stringify((e as any).kind)}`); continue }
    ids.add(e.id)
  }
  const donations = [...ds.values()]
  return { balance: live().reduce((n, d) => n + d.remaining, 0), donations, errors }
}

/** Where a project's log lives: machine-side, keyed by the project dir. */
export const creditsFile = (dir: string): string =>
  join((process.env.OSBORN_HOME || '').trim() || join(homedir(), '.osborn'), 'credits', createHash('sha256').update(dir).digest('hex').slice(0, 16) + '.jsonl')

/** The project's log; a torn or blank line is skipped, a non-regular file (a FIFO, /dev/zero) or one over 1 MB reads as empty. */
export function readCredits(dir: string): CreditEntry[] {
  const path = creditsFile(dir)
  try { const st = statSync(path); if (!st.isFile() || st.size > 1_000_000) return [] } catch { return [] }
  return readJsonlLines(path) as CreditEntry[]
}

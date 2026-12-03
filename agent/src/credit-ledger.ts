/**
 * Donation credit ledger (#570, #565): an append-only log in `<project>/.osborn/credits.jsonl`. A donor pays a payment
 * partner (merchant of record, never us); the confirmed payment becomes a `donate` entry, and agent runs `spend` it.
 * Nobody's API key is held. A balance is always the fold of the log; a spend draws from the oldest donations first and
 * records which, so each donation shows where its credit went. Amounts are whole US cents.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export type CreditEntry =
  | { kind: 'donate'; id: string; at: string; donor: string; cents: number; ref: string }
  | { kind: 'spend'; id: string; at: string; cents: number; run: string; issue?: number; packet?: string }
  | { kind: 'refund'; id: string; at: string; donation: string; cents: number }
  | { kind: 'expire'; id: string; at: string; donation: string }

export interface DonationState { id: string; donor: string; cents: number; remaining: number; spent: { run: string; issue?: number; cents: number }[]; refunded: number; expired: boolean }
export interface CreditState { balance: number; donations: DonationState[]; errors: string[] }

const int = (n: unknown) => Number.isInteger(n) && (n as number) > 0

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
      if (!int(e.cents) || !e.donor || !e.ref) { bad('needs donor, payment ref and positive cents'); continue }
      if (refs.has(e.ref)) { bad('payment ref already recorded'); continue }  // a replayed webhook never credits twice
      refs.add(e.ref)
      ds.set(e.id, { id: e.id, donor: e.donor, cents: e.cents, remaining: e.cents, spent: [], refunded: 0, expired: false })
    } else if (e.kind === 'spend') {
      const total = live().reduce((n, d) => n + d.remaining, 0)
      if (!int(e.cents) || !e.run) { bad('needs run and positive cents'); continue }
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
      if (!d || !int(e.cents) || e.cents > d.remaining) { bad('unknown donation or more than is unspent'); continue }  // spent credit is never refunded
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

/** Would this spend be accepted now? Callers check before they start a run, then append the entry. */
export function canSpend(entries: CreditEntry[], cents: number, issue?: number, perIssueCapCents?: number): boolean {
  const probe: CreditEntry = { kind: 'spend', id: '\0probe', at: '', cents, run: 'probe', issue }
  return foldCredits([...entries, probe], { perIssueCapCents }).errors.length === foldCredits(entries, { perIssueCapCents }).errors.length
}

export function readCredits(dir: string): CreditEntry[] {
  let raw: string
  try { raw = readFileSync(join(dir, '.osborn', 'credits.jsonl'), 'utf8') } catch { return [] }
  const out: CreditEntry[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try { out.push(JSON.parse(line)) } catch { /* a torn line is skipped */ }
  }
  return out
}

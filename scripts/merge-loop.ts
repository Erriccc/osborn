// The merge loop (#999): the owner merges every PR; the sweep gets each one to the point where merging is safe, in order.
// Pure planners over facts the sweep already reads (mergeable state, changed files, live runs); no comment parsing, no labels.
// Marking a PR ready is the sweep's, in its five-minute pass (owner decision, 2026-12-08): a PR that goes green
// should not wait on the wrap-up run to leave draft.
import { jsonMarker, readJsonMarker, type PrFile } from './gh-batch.js'
import { CLAIMED_STATUSES } from '../frontend/src/lib/work-queue.js'

/** Place of PR `n` in a merge order (PR numbers); one not in it goes last, by number. */
const rank = (order: number[]) => (n: number) => { const i = order.indexOf(n); return i < 0 ? 1e9 + n : i }

/** Newest check run per name, then commit statuses (same rule as issue-sweep's checkStates, this file does not import issue-sweep). */
const PASS = new Set(['success', 'neutral', 'skipped'])
/** agent-review's commit status is a clean pass: success, not "not an agent PR", and no non-blocking findings listed (scripts/agent-review.py; the PR stays a draft until they are handled). */
const reviewPassedClean = (statuses: any[] = []) => {
  const r = statuses.find((s) => s.context === 'agent-review')
  return !!r && r.state === 'success' && r.description !== 'not an agent PR' && !/finding\(s\)$/.test(r.description ?? '')
}
export function fullyGreen(checkRuns: any[] = [], statuses: any[] = []): boolean {
  const named = new Map<string, any>()
  for (const r of [...checkRuns].sort((a, b) => (a.id ?? 0) - (b.id ?? 0))) named.set(r.name, r)
  const runsOk = [...named.values()].every((r) => r.status === 'completed' && PASS.has(r.conclusion))
  const statusOk = statuses.every((s) => s.state === 'success' || CLAIMED_STATUSES.includes(s.context))
  // agent-review must be there as a clean review (a pass on a non-agent PR is "not an agent PR"; one with notes keeps the PR a draft).
  const reviewed = reviewPassedClean(statuses) || (!statuses.some((s) => s.context === 'agent-review') && named.get('agent-review')?.conclusion === 'success')
  return named.size + statuses.length > 0 && runsOk && statusOk && !!reviewed
}

export type ReadyFacts = { number: number; draft: boolean; agent: boolean; sameRepo: boolean; baseRef: string; headSha: string; conflict: boolean | null; behindBy: number; checkRuns: any[]; statuses: any[] }
/** Draft agent PRs on main that are fully green (every check run passed AND every commit status success, agent-review included), conflict-free and up to date with main. The owner still merges. */
export const planReady = (prs: ReadyFacts[], mainRef = 'main') =>
  prs.filter((p) => p.agent && p.sameRepo && p.draft && p.baseRef === mainRef && p.conflict === false && p.behindBy === 0 && fullyGreen(p.checkRuns, p.statuses))
    .sort((a, b) => a.number - b.number).map((p) => ({ pr: p.number, sha: p.headSha }))

// ---- Merge main into a conflicting agent PR: one dispatch per PR head, one PR at a time, in merge order. ----
/** `frozen`: the PR head each conflicting PR was left to a person at, kept while it still conflicts at that head so the ledger keeps explaining it. `sent` and `renumbered`: the PR head each PR was last dispatched at, or left to a person at (a human-touched PR is recorded too, so it is not re-read every pass); a new head may be sent again. `retried`: the head whose dispatch started no run and was sent once more (never a third time). */
export type MergeMainMarker = { sent: Record<string, string>; renumbered: Record<string, string>; retried: Record<string, string>; frozen: Record<string, string>; at?: Record<string, number> }
/** A sent PR whose run is still live this long after the dispatch no longer holds the queue (a run is killed at 90 minutes). */
export const MERGE_MAIN_HOLD_MS = 2 * 3600_000
export const readMergeMainMarker = (body: unknown): MergeMainMarker => {
  const o = readJsonMarker('merge-main', body)
  const clean = (m: any) => Object.fromEntries(Object.entries(m && typeof m === 'object' ? m : {})
    .map(([k, v]) => [k, String(v).toLowerCase()]).filter(([k, v]) => /^\d+$/.test(k) && /^[0-9a-f]{40}$/.test(v)))
  // An older marker kept main's shas under sent (it has a main key): they are not PR heads, so drop them.
  const at = Object.fromEntries(Object.entries(o?.at && typeof o.at === 'object' ? o.at : {}).filter(([k, v]) => /^\d+$/.test(k) && Number.isFinite(v))) as Record<string, number>
  return { sent: (o && 'main' in o ? {} : clean(o?.sent)) as Record<string, string>, renumbered: clean(o?.renumbered) as Record<string, string>, retried: clean(o?.retried) as Record<string, string>, frozen: clean(o?.frozen) as Record<string, string>, ...(Object.keys(at).length ? { at } : {}) }
}
export const mergeMainMarker = (m: MergeMainMarker) => jsonMarker('merge-main', m)

/** `live`: an issue-agent run for it is queued or running; `human`: a person pushed or triggered a run on it, so the loop leaves it alone. */
export type ConflictFacts = { number: number; agent: boolean; headSha: string; conflict: boolean | null; live: boolean; human: boolean; unread?: boolean; started?: boolean }

/** A dispatch recorded at this head whose run never started (`started` false: no non-cancelled run titled for the PR and head) and not yet retried: it is sent once more. */
export const dispatchLost = (p: { number: number; headSha: string; live: boolean; human: boolean; unread?: boolean; started?: boolean }, recorded: Record<string, string>, marker: MergeMainMarker) =>
  recorded[p.number] === p.headSha && p.started === false && !p.live && !p.human && !p.unread && marker.retried[p.number] !== p.headSha

/**
 * `order` is the ledger's merge order (PR numbers). A conflicting agent PR (mergeable false) gets one merge-main dispatch
 * per head: the same head is never sent twice, a push (still conflicting) may be sent once more. One PR per pass, the first
 * in merge order; none while a PR sent at its current head still has a run in flight, so the runs follow the order. A PR
 * with a live run or one in `skip` (another action this pass) is left. act=false keeps the marker. A sent PR whose run is
 * still live MERGE_MAIN_HOLD_MS after its dispatch (after it was first seen live, for a marker with no time) stops holding
 * the queue and is returned in `stuck`, which the ledger lists.
 * `frozen`: the conflicting PRs left to a person at their current head (human-touched, no live run), for the ledger to explain.
 */
export function planMergeMain({ prs, order, marker, skip = new Set<number>(), act = true, now = Date.now() }: { prs: ConflictFacts[]; order: number[]; marker: MergeMainMarker; skip?: Set<number>; act?: boolean; now?: number }) {
  const none = [] as { action: 'merge-main'; pr: number; sha: string; attempt: number }[]
  if (!act) return { actions: none, marker, frozen: [] as number[], stuck: [] as number[] }
  const open = new Set(prs.map((p) => String(p.number)))
  const keep = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m ?? {}).filter(([k]) => open.has(k))) as Record<string, T>
  const next: MergeMainMarker = { sent: keep(marker.sent), renumbered: keep(marker.renumbered), retried: keep(marker.retried ?? {}), frozen: {} }
  const at: Record<string, number> = keep(marker.at ?? {})
  const r = rank(order)
  const conflicting = prs.filter((p) => p.agent && p.conflict === true).sort((a, b) => r(a.number) - r(b.number))
  const sentLive = conflicting.filter((p) => next.sent[p.number] === p.headSha && p.live)
  for (const p of sentLive) at[p.number] ??= now
  const stuck = sentLive.filter((p) => now - at[p.number] > MERGE_MAIN_HOLD_MS).map((p) => p.number)
  const held = sentLive.some((p) => !stuck.includes(p.number))
  for (const p of conflicting) {
    if (p.human && !p.live && p.headSha && !p.unread) { next.sent[p.number] = p.headSha; next.frozen[p.number] = p.headSha }
    else if (!p.live && marker.frozen?.[p.number] === p.headSha) next.frozen[p.number] = p.headSha
  }
  const left = Object.keys(next.frozen).map(Number)
  const target = held ? undefined : conflicting.find((p) => !p.live && !p.human && !p.unread && !skip.has(p.number) && (next.sent[p.number] !== p.headSha || dispatchLost(p, next.sent, marker)))
  if (target) {
    if (next.sent[target.number] === target.headSha) next.retried[target.number] = target.headSha
    next.sent[target.number] = target.headSha
    at[target.number] = now
  }
  if (Object.keys(at).length) next.at = at
  return { actions: target ? [{ action: 'merge-main' as const, pr: target.number, sha: target.headSha, attempt: 1 }] : none, marker: next, frozen: left, stuck }
}
/** Ledger note for a conflicting PR the loop leaves to a person (`frozen` of planMergeMain), so it is not a silent "conflicts with main". */
export const FROZEN_NOTE = 'conflicts with main; a person pushed or started a run on it, so the merge loop leaves it alone: merge main into it yourself, or comment `/agent` on it to have the run do it'

// ---- Migration numbers ----
export const MIGRATION_DIR = 'frontend/supabase/migrations/'
const migrationNumber = (path: string) => { const m = new RegExp(`^${MIGRATION_DIR.replace(/\//g, '\\/')}(\\d+)_[^/]+\\.sql$`).exec(path); return m ? +m[1] : null }
/** The migrations a PR adds: added files, and renamed ones whose number changed (a rename with no known old path is left out). */
export const addedMigrations = (files: PrFile[]): string[] => files.filter((f) => migrationNumber(f.path) != null && (f.status === 'added'
  || (f.status === 'renamed' && !!f.previous && migrationNumber(f.previous) !== migrationNumber(f.path)))).map((f) => f.path)
/**
 * `files`: the migrations each open PR adds (addedMigrations); `mainNumbers`: the migration numbers on main; `order`: merge
 * order. A PR that adds a migration whose number is on main, or taken by an earlier PR in the order, is flagged with the next
 * free number above all of them. Every open PR counts toward the taken numbers; only agent PRs are renumbered (planRenumber).
 */
export function migrationClashes({ files, mainNumbers, order }: { files: Record<number, string[]>; mainNumbers: number[]; order: number[] }) {
  const taken = new Set(mainNumbers)
  let top = Math.max(0, ...mainNumbers)
  const out: { pr: number; number: number; renumberTo: number }[] = []
  const r = rank(order)
  for (const pr of Object.keys(files).map(Number).sort((a, b) => r(a) - r(b))) {
    for (const n of [...new Set(files[pr].map(migrationNumber).filter((x): x is number => x != null))].sort((a, b) => a - b)) {
      if (taken.has(n)) { top += 1; out.push({ pr, number: n, renumberTo: top }); taken.add(top) }
      else { taken.add(n); top = Math.max(top, n) }
    }
  }
  return out
}
/** One renumber dispatch per pass, for the first clashing PR in merge order, and one per agent PR head: a PR already dispatched at this head, one with a live run, or one in `skip` (another action this pass) is left. */
export function planRenumber({ clashes, prs, marker, skip = new Set<number>() }: { clashes: { pr: number; number: number; renumberTo: number }[]; prs: { number: number; agent: boolean; headSha: string; live: boolean; human: boolean; unread?: boolean; started?: boolean }[]; marker: MergeMainMarker; skip?: Set<number> }) {
  const next = { ...marker, renumbered: { ...marker.renumbered }, retried: { ...marker.retried } }
  const by = new Map(prs.map((p) => [p.number, p]))
  const actions: { action: 'renumber'; pr: number; sha: string; attempt: number }[] = []
  for (const c of clashes) {
    if (actions.length) break
    const p = by.get(c.pr)
    if (p?.agent && p.headSha && !p.unread && p.human && !p.live) next.renumbered[c.pr] = p.headSha
    if (!p?.agent || !p.headSha || p.unread || p.live || p.human || skip.has(c.pr) || (next.renumbered[c.pr] === p.headSha && !dispatchLost(p, next.renumbered, marker))) continue
    if (next.renumbered[c.pr] === p.headSha) next.retried[c.pr] = p.headSha
    next.renumbered[c.pr] = p.headSha
    actions.push({ action: 'renumber', pr: c.pr, sha: p.headSha, attempt: c.renumberTo })
  }
  return { actions, marker: next }
}

// ---- Ordering: a PR that shares a file with an older open PR merges after it. ----
/** Files nearly every PR touches (lockfiles, changelog, CLAUDE.md, README, docs): sharing one orders nothing. */
export const NOISE = /(^|\/)(package-lock\.json|package\.json|CHANGELOG\.md|CLAUDE\.md|README\.md)$|^docs\//
/** Paths both lists change, ignoring the files every PR touches. */
export const sharedFiles = (a: string[], b: string[]): string[] => { const mine = new Set(b.filter((f) => !NOISE.test(f))); return a.filter((f) => !NOISE.test(f) && mine.has(f)) }
/** `after[n]`: open PRs created before n that touch one of the same files (noise aside); they merge first. */
export function orderAfter(files: Record<number, string[]>, created: Record<number, string>): Record<number, number[]> {
  const older = (a: number, b: number) => Date.parse(created[a]) - Date.parse(created[b]) || a - b
  const out: Record<number, number[]> = {}
  const nums = Object.keys(files).map(Number)
  for (const a of nums) for (const b of nums) {
    if (a === b || older(a, b) >= 0) continue
    if (sharedFiles(files[a], files[b]).length) (out[b] ??= []).push(a)
  }
  return out
}

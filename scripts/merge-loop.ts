// The merge loop (#999): the owner merges every PR; the sweep gets each one to the point where merging is safe, in order.
// Pure planners over facts the sweep already reads (check runs, commit statuses, mergeable state); no comment parsing, no labels.
import { jsonMarker, readJsonMarker } from './gh-batch.js'
import { CLAIMED_STATUSES } from '../frontend/src/lib/work-queue.js'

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

// ---- Merge main after a merge: one dispatch per PR per window, one PR at a time, in merge order. ----
/** A window is one main head: it changes with every merge. `sent` is the window each PR was last dispatched in. */
export type MergeMainMarker = { main: string; sent: Record<string, string>; renumbered: Record<string, string> }
export const readMergeMainMarker = (body: unknown): MergeMainMarker => {
  const o = readJsonMarker('merge-main', body)
  const clean = (m: any) => Object.fromEntries(Object.entries(m && typeof m === 'object' ? m : {}).filter(([k, v]) => /^\d+$/.test(k) && /^[0-9a-f]{40}$/.test(String(v))))
  return { main: /^[0-9a-f]{40}$/.test(String(o?.main)) ? o.main : '', sent: clean(o?.sent) as Record<string, string>, renumbered: clean(o?.renumbered) as Record<string, string> }
}
export const mergeMainMarker = (m: MergeMainMarker) => jsonMarker('merge-main', m)

export type ConflictFacts = { number: number; agent: boolean; headSha: string; conflict: boolean | null; busy: boolean }
/**
 * `order` is the ledger's merge order (PR numbers). A conflicting agent PR (mergeable false) gets exactly one merge-main
 * dispatch per window. One PR at a time: while a PR dispatched in this window still conflicts, nobody else is sent, so the
 * runs follow the merge order instead of fighting it. A PR with a live run, or one already in `skip` (the stale pass acts on it), is left.
 */
export function planMergeMain({ prs, order, mainSha, marker, skip = new Set<number>(), act = true }: { prs: ConflictFacts[]; order: number[]; mainSha: string; marker: MergeMainMarker; skip?: Set<number>; act?: boolean }) {
  const next: MergeMainMarker = { main: mainSha, sent: marker.main === mainSha ? { ...marker.sent } : {}, renumbered: { ...marker.renumbered } }
  const rank = (n: number) => { const i = order.indexOf(n); return i < 0 ? 1e9 + n : i }
  const conflicting = prs.filter((p) => p.agent && p.conflict === true).sort((a, b) => rank(a.number) - rank(b.number))
  const inFlight = conflicting.some((p) => next.sent[p.number] === mainSha)
  const target = !act || inFlight || !mainSha ? undefined : conflicting.find((p) => !p.busy && !skip.has(p.number) && next.sent[p.number] !== mainSha)
  if (!target) return { actions: [] as { action: 'merge-main'; pr: number; sha: string; attempt: number }[], marker: next }
  next.sent[target.number] = mainSha
  return { actions: [{ action: 'merge-main' as const, pr: target.number, sha: target.headSha, attempt: 1 }], marker: next }
}

// ---- Migration numbers ----
export const MIGRATION_DIR = 'frontend/supabase/migrations/'
const migrationNumber = (path: string) => { const m = new RegExp(`^${MIGRATION_DIR.replace(/\//g, '\\/')}(\\d+)_[^/]+\\.sql$`).exec(path); return m ? +m[1] : null }
/**
 * `files`: the paths each open PR adds; `mainNumbers`: the migration numbers on main; `order`: merge order. A PR that adds a
 * migration whose number is on main, or taken by an earlier PR in the order, is flagged with the next free number above all of them.
 */
export function migrationClashes({ files, mainNumbers, order }: { files: Record<number, string[]>; mainNumbers: number[]; order: number[] }) {
  const taken = new Set(mainNumbers)
  let top = Math.max(0, ...mainNumbers)
  const out: { pr: number; number: number; renumberTo: number }[] = []
  const ranked = Object.keys(files).map(Number).sort((a, b) => { const r = (n: number) => { const i = order.indexOf(n); return i < 0 ? 1e9 + n : i }; return r(a) - r(b) })
  for (const pr of ranked) {
    for (const n of [...new Set(files[pr].map(migrationNumber).filter((x): x is number => x != null))].sort((a, b) => a - b)) {
      if (taken.has(n)) { top += 1; out.push({ pr, number: n, renumberTo: top }); taken.add(top) }
      else { taken.add(n); top = Math.max(top, n) }
    }
  }
  return out
}
/** One renumber dispatch per PR head: a PR already dispatched at this head is left until it pushes. */
export function planRenumber({ clashes, heads, marker }: { clashes: { pr: number; number: number; renumberTo: number }[]; heads: Record<number, string>; marker: MergeMainMarker }) {
  const next = { ...marker, renumbered: { ...marker.renumbered } }
  const actions: { action: 'renumber'; pr: number; sha: string; attempt: number }[] = []
  for (const c of clashes) {
    const sha = heads[c.pr]
    if (!sha || next.renumbered[c.pr] === sha || actions.some((a) => a.pr === c.pr)) continue
    next.renumbered[c.pr] = sha
    actions.push({ action: 'renumber', pr: c.pr, sha, attempt: c.renumberTo })
  }
  return { actions, marker: next }
}

// ---- Ordering: a PR that shares a file with an older open PR merges after it. ----
/** Files nearly every PR touches: sharing them says nothing. */
export const NOISE = /(^|\/)(package-lock\.json|package\.json|CHANGELOG\.md)$/
/** Paths both lists change, ignoring the files every PR touches. */
export const sharedFiles = (a: string[], b: string[]): string[] => { const mine = new Set(b.filter((f) => !NOISE.test(f))); return a.filter((f) => !NOISE.test(f) && mine.has(f)) }
/** `after[n]`: open PRs that should merge before n because they touch the same file (older first) or an earlier migration number. */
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

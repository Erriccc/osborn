// The merge loop (#999): the owner merges every PR; the sweep gets each one to the point where merging is safe, in order.
// Pure planners over facts the sweep already reads (mergeable state, changed files, live runs); no comment parsing, no labels.
// Marking a PR ready is the wrap-up run's (issue-agent.yml), never the sweep's.
import { jsonMarker, readJsonMarker, type PrFile } from './gh-batch.js'

/** Place of PR `n` in a merge order (PR numbers); one not in it goes last, by number. */
export const rank = (order: number[]) => (n: number) => { const i = order.indexOf(n); return i < 0 ? 1e9 + n : i }

// ---- Merge main into a conflicting agent PR: one dispatch per PR head, one PR at a time, in merge order. ----
/** `sent` and `renumbered`: the PR head each PR was last dispatched at; a new head may be sent again. */
export type MergeMainMarker = { sent: Record<string, string>; renumbered: Record<string, string> }
export const readMergeMainMarker = (body: unknown): MergeMainMarker => {
  const o = readJsonMarker('merge-main', body)
  const clean = (m: any) => Object.fromEntries(Object.entries(m && typeof m === 'object' ? m : {}).filter(([k, v]) => /^\d+$/.test(k) && /^[0-9a-f]{40}$/.test(String(v))))
  return { sent: clean(o?.sent) as Record<string, string>, renumbered: clean(o?.renumbered) as Record<string, string> }
}
export const mergeMainMarker = (m: MergeMainMarker) => jsonMarker('merge-main', m)

/** `files`: the PR's changed files, null or absent when they were not read. `busy`: an issue-agent run for it is queued or running. */
export type ConflictFacts = { number: number; agent: boolean; headSha: string; conflict: boolean | null; busy: boolean; files?: unknown[] | null }
/** Conflicting agent PRs with nothing left to merge (no changed file: a merged change already holds the work): offered for closing, never dispatched. */
export const supersededPrs = (prs: ConflictFacts[]) =>
  prs.filter((p) => p.agent && p.conflict === true && Array.isArray(p.files) && !p.files.length).map((p) => p.number).sort((a, b) => a - b)

/**
 * `order` is the ledger's merge order (PR numbers). A conflicting agent PR (mergeable false) gets one merge-main dispatch
 * per head: the same head is never sent twice, a push (still conflicting) may be sent once more. One PR per pass, the first
 * in merge order; none while a PR sent at its current head still has a run in flight, so the runs follow the order. A PR
 * with a live run, one in `skip` (another action this pass) or a superseded one is left. act=false keeps the marker.
 */
export function planMergeMain({ prs, order, marker, skip = new Set<number>(), act = true }: { prs: ConflictFacts[]; order: number[]; marker: MergeMainMarker; skip?: Set<number>; act?: boolean }) {
  const none = [] as { action: 'merge-main'; pr: number; sha: string; attempt: number }[]
  if (!act) return { actions: none, marker }
  const open = new Set(prs.map((p) => String(p.number)))
  const next: MergeMainMarker = { sent: Object.fromEntries(Object.entries(marker.sent).filter(([k]) => open.has(k))), renumbered: { ...marker.renumbered } }
  const r = rank(order)
  const gone = new Set(supersededPrs(prs))
  const conflicting = prs.filter((p) => p.agent && p.conflict === true && !gone.has(p.number)).sort((a, b) => r(a.number) - r(b.number))
  const held = conflicting.some((p) => next.sent[p.number] === p.headSha && p.busy)
  const target = held ? undefined : conflicting.find((p) => !p.busy && !skip.has(p.number) && next.sent[p.number] !== p.headSha)
  if (!target) return { actions: none, marker: next }
  next.sent[target.number] = target.headSha
  return { actions: [{ action: 'merge-main' as const, pr: target.number, sha: target.headSha, attempt: 1 }], marker: next }
}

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
/** One renumber dispatch per agent PR head: a PR already dispatched at this head, one with a live run, or one in `skip` (another action this pass) is left. */
export function planRenumber({ clashes, prs, marker, skip = new Set<number>() }: { clashes: { pr: number; number: number; renumberTo: number }[]; prs: { number: number; agent: boolean; headSha: string; busy: boolean }[]; marker: MergeMainMarker; skip?: Set<number> }) {
  const next = { ...marker, renumbered: { ...marker.renumbered } }
  const by = new Map(prs.map((p) => [p.number, p]))
  const actions: { action: 'renumber'; pr: number; sha: string; attempt: number }[] = []
  for (const c of clashes) {
    const p = by.get(c.pr)
    if (!p?.agent || !p.headSha || p.busy || skip.has(c.pr) || next.renumbered[c.pr] === p.headSha || actions.some((a) => a.pr === c.pr)) continue
    next.renumbered[c.pr] = p.headSha
    actions.push({ action: 'renumber', pr: c.pr, sha: p.headSha, attempt: c.renumberTo })
  }
  return { actions, marker: next }
}

// ---- Ordering: a PR that shares a file with an older open PR merges after it. ----
/** Files nearly every PR touches (lockfiles, changelog, CLAUDE.md, README, docs): sharing one orders nothing. */
export const NOISE = /(^|\/)(package-lock\.json|package\.json|CHANGELOG\.md|CLAUDE\.md|README\.md)$|^docs\//
/** `after[n]`: open PRs created before n that touch one of the same files (noise aside); they merge first. */
export function orderAfter(files: Record<number, string[]>, created: Record<number, string>): Record<number, number[]> {
  const older = (a: number, b: number) => Date.parse(created[a]) - Date.parse(created[b]) || a - b
  const out: Record<number, number[]> = {}
  const nums = Object.keys(files).map(Number)
  for (const a of nums) for (const b of nums) {
    if (a === b || older(a, b) >= 0) continue
    const mine = new Set(files[b].filter((f) => !NOISE.test(f)))
    if (files[a].some((f) => !NOISE.test(f) && mine.has(f))) (out[b] ??= []).push(a)
  }
  return out
}

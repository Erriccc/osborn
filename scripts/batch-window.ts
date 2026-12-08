import { jsonMarker, readJsonMarker } from './gh-batch.js'
// Batching of the repo's automation (#980). Every agent push used to start its own ledger sweep and decision pass, all
// drawing on one hourly API budget. Now triggers collapse into 5-minute windows: a run waits for the next window
// boundary (`sleep $((300 - $(date +%s) % 300))` in the workflows: 300 is the 5-minute window), its concurrency group keeps one run and one
// pending run (cancel-in-progress: false), so a burst makes at most two passes; and the sweep reads only PRs that changed.
/** One full read of an open PR (compare and branch runs; pulls and commits come from the GraphQL read): what skipping a quiet PR saves. */
export const CALLS_PER_PR_READ = 2
/** Most PRs read in full per sweep, and the most API calls one sweep may spend (15% of GITHUB_TOKEN's 1,000/hour per repository, 3% of a 5,000/hour user token). */
export const MAX_PR_READS = 8
export const CALL_CAP = 150
/** Only a PR touched within this long is recorded as seen; an idler one is a stale candidate and is always read (the stale threshold is 24h). */
export const SEEN_RECORD_MAX_IDLE_MS = 18 * 3600e3
/** A PR whose head has not moved is still read again after this long, so a PR going stale is noticed. */
export const MAX_SEEN_AGE_MS = 6 * 3600e3

export type Seen = { sha: string; at: string }
/** The PRs read in full last time, from the ledger body: head sha and when. */
export function readSeen(body: string): Record<string, Seen> {
  const o = readJsonMarker('batch-seen', body)
  const out: Record<string, Seen> = {}
  if (o && typeof o === 'object') for (const [k, e] of Object.entries<any>(o))
    if (/^\d+$/.test(k) && /^[0-9a-f]{40}$/.test(String(e?.sha)) && Date.parse(e?.at)) out[k] = { sha: e.sha, at: e.at }
  return out
}
export const seenMarker = (seen: Record<string, Seen>) => jsonMarker('batch-seen', seen)

type Pr = { number: number; headSha: string; updated_at?: string }
/**
 * Which PRs get a full read this sweep. A PR is skipped when its head and its last update are what the last full read
 * saw (`updated_at` is not after `seen.at`), and that read is under MAX_SEEN_AGE_MS old. Only a PR touched within SEEN_RECORD_MAX_IDLE_MS (18h) is ever recorded as seen (`recordSeen`), so one skipped for up to 6h is still under the 24h stale threshold and an idle one, a stale candidate, is always read. The rest are
 * read oldest-seen first, at most `maxReads`; the others wait for the next window (`deferred`).
 */
export function planReads({ prs, seen = {} as Record<string, Seen>, now = Date.now(), maxReads = MAX_PR_READS }:
  { prs: Pr[]; seen?: Record<string, Seen>; now?: number; maxReads?: number }) {
  const unchanged = (p: Pr) => {
    const s = seen[String(p.number)]
    return !!s && s.sha === p.headSha && Date.parse(p.updated_at ?? '') <= Date.parse(s.at) && now - Date.parse(s.at) < MAX_SEEN_AGE_MS
  }
  const skipped = prs.filter(unchanged).map((p) => p.number)
  const due = prs.filter((p) => !unchanged(p)).sort((a, b) => (Date.parse(seen[String(a.number)]?.at ?? '') || 0) - (Date.parse(seen[String(b.number)]?.at ?? '') || 0) || a.number - b.number)
  return { read: due.slice(0, maxReads).map((p) => p.number), deferred: due.slice(maxReads).map((p) => p.number), skipped }
}

/** Calls counted since the process began; the sweep stops its optional reads past CALL_CAP. */
let spent = 0
/** One request, or `n` (a paginated list counts every page it fetched). */
export const countCall = (n = 1) => { spent += n }
export const callsSpent = () => spent
export const overCap = (cap = CALL_CAP) => spent >= cap

/** The line the ledger shows: what this window read and what it saved. */
export const batchLine = ({ read, skipped, deferred, calls, notModified = 0 }: { read: number; skipped: number; deferred: number; calls: number; notModified?: number }) =>
  `Batch (5-minute window): ${read} PR${read === 1 ? '' : 's'} read in full, ${skipped} unchanged and skipped (about ${skipped * CALLS_PER_PR_READ} calls saved), ${deferred} left for the next window; ${calls} API calls this run${notModified ? `, ${notModified} more answered 304 (free)` : ''}`

/** The seen record after a sweep: the PRs read this time (touched in the last 18h) and the earlier records still current. */
export function recordSeen({ prs, read, seen = {} as Record<string, Seen>, now = Date.now() }: { prs: Pr[]; read: number[]; seen?: Record<string, Seen>; now?: number }): Record<string, Seen> {
  const open = new Set(prs.map((p) => String(p.number)))
  const out: Record<string, Seen> = Object.fromEntries(Object.entries(seen).filter(([k]) => open.has(k)))
  for (const p of prs) if (read.includes(p.number)) {
    if (now - Date.parse(p.updated_at ?? '') < SEEN_RECORD_MAX_IDLE_MS) out[String(p.number)] = { sha: p.headSha, at: new Date(now).toISOString() }
    else delete out[String(p.number)]
  }
  return out
}

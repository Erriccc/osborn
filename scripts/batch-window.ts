// Batching of the repo's automation (#980). Every agent push used to start its own ledger sweep and decision pass, all
// drawing on one hourly API budget. Now triggers collapse into 5-minute windows: a run waits for the next window
// boundary (`sleep $((WINDOW_S - $(date +%s) % WINDOW_S))` in the workflows), its concurrency group keeps one run and one
// pending run (cancel-in-progress: false), so a burst makes one pass; and the sweep reads only PRs that changed.
export const WINDOW_MS = 5 * 60e3
export const WINDOW_S = WINDOW_MS / 1000

/** The window a time falls in. */
export const windowOf = (t: number) => Math.floor(t / WINDOW_MS)
/** Milliseconds until the next window starts: how long a run waits before it reads anything. */
export const msToNextWindow = (now: number) => (windowOf(now) + 1) * WINDOW_MS - now

/** One full read of an open PR (pull, runs, compare, commits): what skipping a quiet PR saves. */
export const CALLS_PER_PR_READ = 4
/** Most PRs read in full per sweep, and the most API calls one sweep may spend (about 6% of the 5,000/hour budget). */
export const MAX_PR_READS = 8
export const CALL_CAP = 300
/** A PR whose head has not moved is still read again after this long, so a PR going stale is noticed. */
export const MAX_SEEN_AGE_MS = 6 * 3600e3

export type Seen = { sha: string; at: string }
const SEEN_MARK = /<!-- batch-seen (.*?) -->/

/** The PRs read in full last time, from the ledger body: head sha and when. */
export function readSeen(body: string): Record<string, Seen> {
  let o: any
  try { o = JSON.parse(SEEN_MARK.exec(String(body ?? ''))?.[1] ?? '{}') } catch { return {} }
  const out: Record<string, Seen> = {}
  if (o && typeof o === 'object') for (const [k, e] of Object.entries<any>(o))
    if (/^\d+$/.test(k) && /^[0-9a-f]{40}$/.test(String(e?.sha)) && Date.parse(e?.at)) out[k] = { sha: e.sha, at: e.at }
  return out
}
export const seenMarker = (seen: Record<string, Seen>) => `<!-- batch-seen ${JSON.stringify(seen).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')} -->`

type Pr = { number: number; headSha: string; updated_at?: string }
/**
 * Which PRs get a full read this sweep. A PR is skipped when its head and its last update are what the last full read
 * saw (`updated_at` is not after `seen.at`), and that read is under MAX_SEEN_AGE_MS old. Only a PR touched within the last day is ever recorded as seen (`recordSeen`), so an idle one, a stale candidate, is always read. The rest are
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
export const countCall = () => { spent++ }
export const callsSpent = () => spent
export const overCap = (cap = CALL_CAP) => spent >= cap

/** The line the ledger shows: what this window read and what it saved. */
export const batchLine = ({ read, skipped, deferred, calls, notModified = 0 }: { read: number; skipped: number; deferred: number; calls: number; notModified?: number }) =>
  `Batch (5-minute window): ${read} PR${read === 1 ? '' : 's'} read in full, ${skipped} unchanged and skipped (about ${skipped * CALLS_PER_PR_READ} calls saved), ${deferred} left for the next window; ${calls} API calls this run${notModified ? `, ${notModified} more answered 304 (free)` : ''}`

/** The seen record after a sweep: the PRs read this time (idle under a day) and the earlier records still current. */
export function recordSeen({ prs, read, seen = {} as Record<string, Seen>, now = Date.now() }: { prs: Pr[]; read: number[]; seen?: Record<string, Seen>; now?: number }): Record<string, Seen> {
  const open = new Set(prs.map((p) => String(p.number)))
  const out: Record<string, Seen> = Object.fromEntries(Object.entries(seen).filter(([k]) => open.has(k)))
  for (const p of prs) if (read.includes(p.number)) {
    if (now - Date.parse(p.updated_at ?? '') < 864e5) out[String(p.number)] = { sha: p.headSha, at: new Date(now).toISOString() }
    else delete out[String(p.number)]
  }
  return out
}

/**
 * Feed of open issues and PRs for subscribed developers (#568, slice of #562). A view, never a store: the caller passes
 * items just read from GitHub (`checkedAt`) and this folds them against subscriptions. An item that is not open, or whose
 * state was read more than `FEED_MAX_AGE_MS` ago, is dropped; a merge leaves the feed once the caller re-reads GitHub.
 * Claims come from `claim:` comment lines and the `q:claimed` label. Not wired yet: the GitHub reader and the route that
 * serves it are the next part of #568 (topics and streamer come from #563 and the #564 ranking).
 */
import { CLAIMED_LABEL, latestClaim } from './claim.js'

export const FEED_MAX_AGE_MS = 60_000

export interface FeedItem {
  kind: 'issue' | 'pr'
  repo: string // owner/name
  number: number
  title: string
  url: string
  state: 'open' | 'closed' | 'merged'
  createdAt: string
  /** Epoch ms when `state` was read from GitHub. */
  checkedAt: number
  topics?: string[]
  language?: string
  /** Streamer page the item was published from (slice #563). */
  streamer?: string
  fundedCents?: number
  /** Comment bodies, oldest first; the newest `claim:` line counts. */
  comments?: string[]
  labels?: string[]
  /** An `auto/<n>-*` branch or open PR names the item. */
  inFlight?: boolean
}

export interface Subscription {
  topics?: string[]
  repos?: string[]
  languages?: string[]
  streamers?: string[]
}

export interface FeedEntry extends FeedItem { claim: Claim | null; matched: string[] }
export interface Claim { agent: string; session: string; expires: string }

const norm = (s: string) => s.trim().toLowerCase()

/** The sweep's rule (scripts/issue-sweep.ts): a live newest claim line, else `q:claimed` with a branch or PR in flight. */
function claimOf(item: FeedItem, now: number): Claim | null {
  const c = latestClaim(item.comments ?? [])
  if (c && c.ms >= now) return { agent: c.agent, session: c.session, expires: c.expiry }
  if (c && Number.isNaN(c.ms)) return null
  return item.inFlight && item.labels?.includes(CLAIMED_LABEL) ? { agent: 'autopilot', session: '', expires: '' } : null
}

function matches(item: FeedItem, sub: Subscription): string[] {
  const hit: string[] = []
  const has = (list: string[] | undefined, v: string | undefined) => !!v && !!list?.some((x) => norm(x) === norm(v))
  if (has(sub.repos, item.repo)) hit.push(`repo:${item.repo}`)
  if (has(sub.languages, item.language)) hit.push(`language:${item.language}`)
  if (has(sub.streamers, item.streamer)) hit.push(`streamer:${item.streamer}`)
  for (const t of item.topics ?? []) if (has(sub.topics, t)) hit.push(`topic:${t}`)
  return hit
}

/**
 * Open items matching any subscription, one entry per issue or PR however many subscriptions or topics hit it.
 * With no subscriptions the feed is empty (unsubscribing removes the items).
 */
export function buildFeed(items: FeedItem[], subs: Subscription[], now: number, order: 'newest' | 'funded' = 'newest'): FeedEntry[] {
  const seen = new Map<string, FeedEntry>()
  for (const item of items) {
    if (item.state !== 'open' || !(now - item.checkedAt <= FEED_MAX_AGE_MS)) continue
    const matched = [...new Set(subs.flatMap((s) => matches(item, s)))]
    if (!matched.length) continue
    const key = `${item.kind}:${norm(item.repo)}#${item.number}`
    const prev = seen.get(key)
    if (prev) { prev.matched = [...new Set([...prev.matched, ...matched])]; continue }
    seen.set(key, { ...item, claim: claimOf(item, now), matched })
  }
  const time = (e: FeedEntry) => Date.parse(e.createdAt) || 0
  return [...seen.values()].sort((a, b) =>
    order === 'funded' ? (b.fundedCents ?? 0) - (a.fundedCents ?? 0) || time(b) - time(a) : time(b) - time(a))
}

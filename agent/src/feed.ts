/**
 * Feed of open issues and PRs for subscribed developers (#568, slice of #562). A view, never a store: the caller passes
 * items just read from GitHub (`checkedAt`) and this folds them against subscriptions. An item that is not open, or whose
 * state was read more than `FEED_MAX_AGE_MS` ago, is dropped; a merge leaves the feed once the caller re-reads GitHub.
 * Claims follow the sweep's rule (`claimState` in claim.ts). `feed-fetch.ts` reads GitHub and `GET /feed` serves it;
 * subscription storage and the UI are later parts of #568 (streamer comes from #563).
 */
import { CLAIMED_LABEL, claimState } from './claim.js'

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
  /** An open PR names the item. */
  openPr?: boolean
  /** An `auto/<n>-*` branch names the item. */
  branch?: boolean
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

/** The sweep's rule, shared through `claimState`. A hold with no claim line (label plus branch, or an open PR) has no named claimer. */
function claimOf(item: FeedItem, now: number): Claim | null {
  const s = claimState({ bodies: item.comments ?? [], labelled: !!item.labels?.includes(CLAIMED_LABEL), openPr: !!item.openPr, branch: !!item.branch, now })
  if (!s.claimed || (s.expired && !item.openPr)) return null
  return s.claim ? { agent: s.claim.agent, session: s.claim.session, expires: s.claim.expiry } : { agent: '', session: '', expires: '' }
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
    const { comments, ...rest } = item
    seen.set(key, { ...rest, claim: claimOf(item, now), matched })
  }
  const time = (e: FeedEntry) => Date.parse(e.createdAt) || 0
  return [...seen.values()].sort((a, b) =>
    order === 'funded' ? (b.fundedCents ?? 0) - (a.fundedCents ?? 0) || time(b) - time(a) : time(b) - time(a))
}

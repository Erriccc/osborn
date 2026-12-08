// A developer's feed subscription (#568): pure rules shared by storage and the feed screen.
// Limits mirror parseSubscription in agent/src/feed-fetch.ts (50 values of 100 characters).

export const SUBSCRIPTION_KINDS = ['topics', 'repos', 'languages', 'streamers'] as const
export type SubscriptionKind = (typeof SUBSCRIPTION_KINDS)[number]
export type FeedSubscription = Record<SubscriptionKind, string[]>

export const MAX_VALUES = 50
export const MAX_VALUE_LENGTH = 100

export const emptySubscription = (): FeedSubscription => ({ topics: [], repos: [], languages: [], streamers: [] })

/** Trimmed, lower-cased, deduped, capped; commas split a value, as the agent's query parser does. */
export function normalizeValues(values: unknown): string[] {
  if (!Array.isArray(values)) return []
  const out = values.flatMap((v) => (typeof v === 'string' ? v.split(',') : []))
    .map((v) => v.trim().toLowerCase().slice(0, MAX_VALUE_LENGTH))
    .filter(Boolean)
  return [...new Set(out)].slice(0, MAX_VALUES)
}

export function normalizeSubscription(raw: unknown): FeedSubscription {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out = emptySubscription()
  for (const k of SUBSCRIPTION_KINDS) out[k] = normalizeValues(r[k])
  return out
}

export const subscriptionIsEmpty = (s: FeedSubscription) => SUBSCRIPTION_KINDS.every((k) => s[k].length === 0)

/** Agent `GET /feed` query: `topic`, `repo`, `language` and `streamer`, one parameter per value. */
export function subscriptionQuery(s: FeedSubscription, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams(extra)
  const names: Record<SubscriptionKind, string> = { topics: 'topic', repos: 'repo', languages: 'language', streamers: 'streamer' }
  for (const k of SUBSCRIPTION_KINDS) for (const v of s[k]) q.append(names[k], v)
  return q.toString()
}

'use client'

import { useCallback, useEffect, useState } from 'react'
import { SettingsRow, inputClass, secondaryClass } from './ui'
import { agentError, UNREACHABLE, type AgentRequest } from '@/lib/agent-read'
import { SUBSCRIPTION_KINDS, normalizeValues, subscriptionIsEmpty, subscriptionQuery, type FeedSubscription, type SubscriptionKind } from '@/lib/feed-subscription'

// Feed (#568): open issues and PRs matching what you follow. Modelled on DonationCredits (Settings rows, an agent read
// through `request`). Subscriptions are stored per user (use-feed-subscription.ts); GET /feed reads GitHub on each call.
// order=funded and the streamer subscription match nothing until #563 and #570 supply data, so neither is offered here.
interface FeedEntry { kind: 'issue' | 'pr'; repo: string; number: number; title: string; url: string; matched: string[]; claim: { agent: string } | null }
interface FeedState { entries: FeedEntry[]; repos: string[]; errors: string[] }
// GET /match/repos (#564): maintained repos for a topic, each scored with named parts; the first followed topic seeds the suggestions.
interface Suggestion { repo: string; description: string; score: number }

const LABELS: Record<SubscriptionKind, [string, string]> = {
  topics: ['Topics', 'ai, voice'],
  repos: ['Repos', 'owner/name'],
  languages: ['Languages', 'typescript'],
  streamers: ['Streamers', 'not used yet'],
}
const KINDS = SUBSCRIPTION_KINDS.filter((k) => k !== 'streamers')

export default function FeedList({ request, ready = true, sub, save }: {
  request: AgentRequest
  ready?: boolean
  sub: FeedSubscription | null
  save: (next: FeedSubscription) => Promise<string | null>
}) {
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [feed, setFeed] = useState<FeedState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [suggested, setSuggested] = useState<Suggestion[] | null>(null)
  const [suggesting, setSuggesting] = useState(false)

  const load = useCallback(async () => {
    if (!sub || subscriptionIsEmpty(sub)) { setFeed(null); return }
    setLoading(true)
    try {
      const { ok, status, d } = await request(`feed?${subscriptionQuery(sub)}`)
      if (ok) { setFeed(d as FeedState); setError(null) } else setError(agentError(status, d, UNREACHABLE))
    } catch { setError(UNREACHABLE) } finally { setLoading(false) }
  }, [request, sub])
  useEffect(() => { if (ready) void load() }, [ready, load])

  if (!sub) return null
  const suggest = async () => {
    setSuggesting(true)
    try {
      const { ok, status, d } = await request(`match/repos?${new URLSearchParams({ topic: sub.topics[0] })}`)
      if (ok) { setSuggested(((d?.matches ?? []) as Suggestion[]).filter((m) => !sub.repos.includes(m.repo.toLowerCase())).slice(0, 5)); setError(null) } else setError(agentError(status, d, UNREACHABLE))
    } catch { setError(UNREACHABLE) } finally { setSuggesting(false) }
  }
  const change = async (k: SubscriptionKind, values: string[]) => {
    const err = await save({ ...sub, [k]: values })
    if (err) setError(err)
  }
  const add = async (k: SubscriptionKind) => {
    const more = normalizeValues([draft[k] ?? ''])
    if (!more.length) return
    setDraft({ ...draft, [k]: '' })
    await change(k, [...new Set([...sub[k], ...more])])
  }

  return (
    <>
      {KINDS.map((k) => (
        <SettingsRow key={k} stacked label={LABELS[k][0]}>
          <div className="flex flex-wrap items-center gap-2">
            {sub[k].map((v) => (
              <button key={v} type="button" aria-label={`Unfollow ${v}`} onClick={() => void change(k, sub[k].filter((x) => x !== v))}
                className="min-h-[32px] rounded-full border border-[var(--border-subtle)] bg-[var(--surface-2)] px-3 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                {v} ×
              </button>
            ))}
          </div>
          <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); void add(k) }}>
            <input aria-label={`Add ${LABELS[k][0].toLowerCase()}`} placeholder={LABELS[k][1]} value={draft[k] ?? ''} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} className={inputClass} />
            <button type="submit" className={secondaryClass}>Follow</button>
          </form>
        </SettingsRow>
      ))}
      {subscriptionIsEmpty(sub)
        ? <SettingsRow label="Nothing followed yet" sublabel="Follow a topic, repo or language and matching open issues and PRs show here." />
        : (
          <>
            <SettingsRow label={loading ? 'Reading GitHub…' : `${feed?.entries.length ?? 0} open item${feed?.entries.length === 1 ? '' : 's'}`}
              sublabel={feed?.errors.length ? `Not read: ${feed.errors.join('; ')}` : 'Newest first. Read from GitHub each time.'}>
              <button type="button" className={secondaryClass} disabled={loading} onClick={() => void load()}>Refresh</button>
            </SettingsRow>
            {feed?.entries.map((e) => (
              <SettingsRow key={e.url} label={<a href={e.url} target="_blank" rel="noreferrer" className="hover:underline">{e.title}</a>}
                sublabel={`${e.repo}#${e.number} · ${e.kind === 'pr' ? 'PR' : 'Issue'} · ${e.matched.join(', ')}${e.claim ? ` · claimed${e.claim.agent ? ` by ${e.claim.agent}` : ''}` : ''}`} />
            ))}
          </>
        )}
      {sub.topics.length > 0 && (
        <SettingsRow label="Suggested repos" sublabel={`Maintained projects for "${sub.topics[0]}", scored from public GitHub data.`}>
          <button type="button" className={secondaryClass} disabled={suggesting} onClick={() => void suggest()}>{suggesting ? 'Looking…' : 'Suggest'}</button>
        </SettingsRow>
      )}
      {suggested?.map((m) => (
        <SettingsRow key={m.repo} label={m.repo} sublabel={m.description || `Score ${m.score}`}>
          <button type="button" className={secondaryClass} onClick={() => { setSuggested(suggested.filter((x) => x.repo !== m.repo)); void change('repos', [...sub.repos, m.repo.toLowerCase()]) }}>Follow</button>
        </SettingsRow>
      ))}
      {error && <SettingsRow label="Feed" sublabel={error} />}
    </>
  )
}

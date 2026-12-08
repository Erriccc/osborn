'use client'

import { useState } from 'react'
import { SettingsRow, inputClass, secondaryClass } from './ui'
import { type AgentRequest } from '@/lib/agent-read'
import { useAgentSetting } from '@/lib/use-agent-setting'
import { SUBSCRIPTION_KINDS, normalizeValues, subscriptionIsEmpty, subscriptionQuery, type FeedSubscription, type SubscriptionKind } from '@/lib/feed-subscription'

// Feed (#568): open issues and PRs matching what you follow. Modelled on DonationCredits (Settings rows, an agent read
// through `request`). Subscriptions are stored per user (use-feed-subscription.ts); GET /feed reads GitHub on each call.
// order=funded and the streamer subscription match nothing until #563 and #570 supply data, so neither is offered here.
interface FeedEntry { kind: 'issue' | 'pr'; repo: string; number: number; title: string; url: string; matched: string[]; claim: { agent: string } | null }
interface FeedState { entries: FeedEntry[]; repos: string[]; errors: string[] }
// GET /match/repos (#564): maintained repos for a topic, each scored with named parts; the first followed topic seeds the suggestions.
interface Suggestion { repo: string; description: string; score: number }

const LABELS: Record<Exclude<SubscriptionKind, 'streamers'>, [string, string]> = {
  topics: ['Topics', 'ai, voice'],
  repos: ['Repos', 'owner/name'],
  languages: ['Languages', 'typescript'],
}
const KINDS = SUBSCRIPTION_KINDS.filter((k): k is Exclude<SubscriptionKind, 'streamers'> => k !== 'streamers')

export default function FeedList({ request, ready = true, sub, save, loadError }: {
  request: AgentRequest
  ready?: boolean
  sub: FeedSubscription | null
  save: (next: FeedSubscription) => Promise<string | null>
  loadError?: string | null
}) {
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [suggested, setSuggested] = useState<Suggestion[] | null>(null)
  const [notes, setNotes] = useState<string[]>([])
  const hasFeed = !!sub && !subscriptionIsEmpty(sub)
  const { state: feed, error: feedError, busy: loading, apply: reload } = useAgentSetting<FeedState>(request, `feed?${sub ? subscriptionQuery(sub) : ''}`, ready && hasFeed)
  const { error: suggestError, busy: suggesting, apply: suggest } = useAgentSetting<{ matches?: Suggestion[]; notes?: string[] }>(request, `match/repos?${new URLSearchParams({ topic: sub?.topics[0] ?? '' })}`, false)
  const error = saveError ?? feedError ?? suggestError ?? loadError ?? null

  if (!sub) return loadError ? <SettingsRow label="Feed" sublabel={loadError} /> : null
  const runSuggest = async () => {
    const d = await suggest()
    setSuggested(d ? (d.matches ?? []).filter((m) => !sub.repos.includes(m.repo.toLowerCase())).slice(0, 5) : null)
    setNotes(d?.notes ?? [])
  }
  const change = async (k: SubscriptionKind, values: string[]) => {
    if (saving) return
    setSaving(true)
    setSaveError(await save({ ...sub, [k]: values }))
    setSaving(false)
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
              <button key={v} type="button" disabled={saving} aria-label={`Unfollow ${v}`} onClick={() => void change(k, sub[k].filter((x) => x !== v))}
                className="min-h-[32px] rounded-full border border-[var(--border-subtle)] bg-[var(--surface-2)] px-3 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                {v} ×
              </button>
            ))}
          </div>
          <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); void add(k) }}>
            <input aria-label={`Add ${LABELS[k][0].toLowerCase()}`} placeholder={LABELS[k][1]} value={draft[k] ?? ''} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} className={inputClass} />
            <button type="submit" className={secondaryClass} disabled={saving}>Follow</button>
          </form>
        </SettingsRow>
      ))}
      {subscriptionIsEmpty(sub)
        ? <SettingsRow label="Nothing followed yet" sublabel="Follow a topic, repo or language and matching open issues and PRs show here." />
        : (
          <>
            <SettingsRow label={loading || !feed ? 'Reading GitHub…' : `${feed.entries.length} open item${feed.entries.length === 1 ? '' : 's'}`}
              sublabel={feed?.errors.length ? `Not read: ${feed.errors.join('; ')}` : 'Newest first. Read from GitHub each time.'}>
              <button type="button" className={secondaryClass} disabled={loading} onClick={() => void reload()}>Refresh</button>
            </SettingsRow>
            {feed?.entries.map((e) => (
              <SettingsRow key={e.url} label={<a href={e.url} target="_blank" rel="noreferrer" className="hover:underline">{e.title}</a>}
                sublabel={`${e.repo}#${e.number} · ${e.kind === 'pr' ? 'PR' : 'Issue'} · ${e.matched.join(', ')}${e.claim ? ` · claimed${e.claim.agent ? ` by ${e.claim.agent}` : ''}` : ''}`} />
            ))}
          </>
        )}
      {sub.topics.length > 0 && (
        <SettingsRow label="Suggested repos" sublabel={`Maintained projects for "${sub.topics[0]}", scored from public GitHub data.`}>
          <button type="button" className={secondaryClass} disabled={suggesting} onClick={() => void runSuggest()}>{suggesting ? 'Looking…' : 'Suggest'}</button>
        </SettingsRow>
      )}
      {suggested && !suggested.length && <SettingsRow label="No suggestions" sublabel={notes.join(' ') || 'No maintained repos found for this topic.'} />}
      {suggested?.map((m) => (
        <SettingsRow key={m.repo} label={m.repo} sublabel={m.description || `Score ${m.score}`}>
          <button type="button" className={secondaryClass} disabled={saving} onClick={() => { setSuggested(suggested.filter((x) => x.repo !== m.repo)); void change('repos', [...sub.repos, m.repo.toLowerCase()]) }}>Follow</button>
        </SettingsRow>
      ))}
      {error && <SettingsRow label="Feed" sublabel={error} />}
    </>
  )
}

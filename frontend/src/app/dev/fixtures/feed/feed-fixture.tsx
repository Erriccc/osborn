'use client'

import { useState } from 'react'
import FeedList from '@/components/settings/FeedList'
import { SettingsSection } from '@/components/settings/ui'
import { normalizeSubscription, type FeedSubscription } from '@/lib/feed-subscription'
import type { AgentRequest } from '@/lib/agent-read'

const entry = (n: number, kind: 'issue' | 'pr', title: string, matched: string[], claimed = false) => ({
  kind, repo: 'acme/voice-kit', number: n, title, url: `https://github.com/acme/voice-kit/issues/${n}`, matched, claim: claimed ? { agent: 'osborn' } : null,
})
const feed = { entries: [entry(41, 'issue', 'Endpointing cuts people off on slow connections', ['topic:voice', 'language:typescript']), entry(38, 'pr', 'Soniox fallback for the meeting canvas', ['repo:acme/voice-kit'], true), entry(35, 'issue', 'Docs: setting up a local agent', ['topic:voice'])], repos: ['acme/voice-kit'], errors: [] }
const suggest = { matches: [{ repo: 'acme/voice-sdk', description: 'Streaming speech SDK, merged within a day.', score: 82 }, { repo: 'acme/turn-detector', description: 'End-of-turn detection models.', score: 74 }] }
const request: AgentRequest = async (path) => ({ ok: true, status: 200, d: path.startsWith('match/') ? suggest : feed })

// ?s=empty shows the nothing-followed state.
export function FeedFixture() {
  const empty = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('s') === 'empty'
  const [sub, setSub] = useState<FeedSubscription>(normalizeSubscription(empty ? {} : { topics: ['voice'], repos: ['acme/voice-kit'], languages: ['typescript'] }))
  return (
    <main className="mx-auto max-w-2xl p-4">
      <SettingsSection title="Feed" description="Open issues and PRs that match what you follow.">
        <FeedList request={request} sub={sub} save={async (n) => { setSub(normalizeSubscription(n)); return null }} />
      </SettingsSection>
    </main>
  )
}

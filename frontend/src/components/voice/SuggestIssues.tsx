'use client'

import { useEffect, useState } from 'react'
import { HEADER_TAP_TARGET } from '../LogsDrawer'

// "Suggest issues" (#575): the streamer picks the moment; the agent matches the recent talk to open
// issues and PRs that need help. Modelled on the Activity row's mode chips (ApprovalPicker) with a small
// popover under it; nothing runs on a timer and nothing is spoken.

// Mirrors AttentionMatch / AttentionResult in agent/src/attention-match.ts (the frontend cannot import the agent).
export interface AttentionMatch { repo: string; number: number; title: string; evidence: string; topic: string }
export interface AttentionCards { ok: boolean; author: AttentionMatch[]; review: AttentionMatch[]; notes: string[] }

/** The user's last turns joined into the text sent for matching (the agent keeps none). */
export function recentTalk(messages: { role: string; content: string }[], maxChars = 4000, maxTurns = 20): string {
  const turns = messages.filter((m) => m.role === 'user' && m.content.trim()).slice(-maxTurns).map((m) => m.content.trim())
  let out = ''
  for (let i = turns.length - 1; i >= 0; i--) {
    const next = out ? `${turns[i]}\n${out}` : turns[i]
    if (next.length > maxChars) break
    out = next
  }
  return out || (turns.length ? turns[turns.length - 1].slice(-maxChars) : '')
}

function Group({ title, items }: { title: string; items: AttentionMatch[] }) {
  if (!items.length) return null
  return (
    <div className="mb-2 last:mb-0">
      <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-1">{title}</div>
      <ul className="space-y-1.5">
        {items.map((m) => (
          <li key={`${m.repo}#${m.number}`} className="text-xs">
            <a href={`https://github.com/${m.repo}/issues/${m.number}`} target="_blank" rel="noopener noreferrer" className="text-violet-300 hover:underline break-words">
              {m.repo}#{m.number} {m.title}
            </a>
            <div className="text-gray-500 break-words">heard &ldquo;{m.evidence.slice(0, 160)}&rdquo; ({m.topic})</div>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function SuggestIssues({ onAsk, cards, busy, defaultOpen = false }: { onAsk: (topic: string) => void; cards: AttentionCards | null; busy: boolean; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const [topic, setTopic] = useState('')
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  const empty = !!cards && cards.ok && !cards.author.length && !cards.review.length
  return (
    <div className="relative shrink-0 flex items-center">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title="Match what you said to open issues that need help. Runs only when you ask"
        className={`${HEADER_TAP_TARGET} flex items-center`}
      >
        <span className="rounded-full border border-gray-700/60 bg-gray-800/60 px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-gray-200">Suggest issues</span>
      </button>
      {open && (
        <div role="dialog" aria-label="Suggest issues" className="absolute bottom-full right-0 mb-1 z-30 w-72 max-w-[calc(100vw-1.5rem)] rounded-lg border border-gray-700/60 bg-gray-900 p-3 shadow-xl">
          <form
            className="flex gap-1.5"
            onSubmit={(e) => { e.preventDefault(); if (topic.trim() && !busy) onAsk(topic.trim()) }}
          >
            <input
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="Topic, e.g. rust parser"
              aria-label="Topic"
              maxLength={200}
              className="min-w-0 flex-1 rounded-md border border-gray-700/60 bg-gray-800/60 px-2 py-1 text-base sm:text-xs text-ink placeholder:text-gray-500"
            />
            <button type="submit" disabled={busy || !topic.trim()} className="rounded-md bg-gray-700 px-2.5 py-1 text-xs text-ink disabled:opacity-50">
              {busy ? 'Looking…' : 'Find'}
            </button>
          </form>
          {cards && (
            <div className="mt-2 max-h-64 overflow-y-auto">
              <Group title="Needs an author" items={cards.author} />
              <Group title="Needs a reviewer" items={cards.review} />
              {empty && <div className="text-xs text-gray-500">Nothing open matched what you said.</div>}
              {cards.notes.map((n, i) => <div key={i} className="text-xs text-amber-300 break-words">{n}</div>)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

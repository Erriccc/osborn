// Key moments of a conversation, derived from the chat rows with no model call:
// steward verdicts, refused gates, sub-agent results, files made, compactions and
// the user's own decisions. Pure, so the rail and the highlights export share it.
import type { ChatMessage } from '@/components/voice/shared'

export type MomentKind = 'verdict' | 'blocked' | 'result' | 'file' | 'decision' | 'compaction'

export interface KeyMoment {
  /** The chat row's id: the rail scrolls to `[data-row-id=<rowId>]`. */
  rowId: string
  kind: MomentKind
  label: string
  at: number
  /** 0..1 position along the conversation, by row order. */
  pos: number
}

export const KIND_TITLE: Record<MomentKind, string> = {
  verdict: 'Verdict', blocked: 'Blocked', result: 'Result', file: 'File', decision: 'Decision', compaction: 'Compacted',
}

// A short spoken or typed commitment: "let's go with B", "ship it", "I decided ...".
const DECISION = /\b(let'?s go with|go with|we(?:'ll| will) use|i(?:'ve)? decided|decided to|ship it|do it|that'?s the plan|sounds good,? (?:do|go|build))\b/i
const MAX_DECISION_WORDS = 40
const MAX_LABEL = 90

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const clip = (s: string) => { const t = oneLine(s); return t.length > MAX_LABEL ? `${t.slice(0, MAX_LABEL - 1)}…` : t }

function classify(m: ChatMessage): { kind: MomentKind; label: string } | null {
  if (m.category === 'log') return null
  if (m.steward) return { kind: 'verdict', label: `${m.steward.verdict}: ${clip(m.steward.summary || '')}`.replace(/: $/, '') }
  if (m.stewardGate) return m.stewardGate.gate === 'deny' ? { kind: 'blocked', label: clip(m.content) } : null
  if (m.agentResult) return { kind: 'result', label: clip(`${m.agentResult.agent}: ${m.agentResult.result}`) }
  if (m.fileRef) return { kind: 'file', label: m.fileRef.fileName }
  if (m.compaction) return { kind: 'compaction', label: 'Conversation compacted' }
  if (m.role === 'user') {
    const text = oneLine(m.content)
    if (text && text.split(' ').length <= MAX_DECISION_WORDS && DECISION.test(text)) return { kind: 'decision', label: clip(text) }
  }
  return null
}

/** Moments in conversation order, positioned by row index so the rail needs no layout reads. */
export function deriveMoments(messages: ChatMessage[]): KeyMoment[] {
  const rows = messages.filter(m => m.category !== 'log')
  const last = Math.max(1, rows.length - 1)
  const out: KeyMoment[] = []
  rows.forEach((m, i) => {
    const c = classify(m)
    if (c) out.push({ rowId: m.id, kind: c.kind, label: c.label, at: m.timestamp.getTime(), pos: i / last })
  })
  return out
}

/** The highlights as markdown, for a post or a note. Empty when there is nothing to share. */
export function momentsMarkdown(moments: KeyMoment[], title = 'Key moments'): string {
  if (!moments.length) return ''
  const t = (at: number) => new Date(at).toISOString().slice(11, 16)
  return [`# ${title}`, '', ...moments.map(m => `- ${t(m.at)} **${KIND_TITLE[m.kind]}** ${m.label}`)].join('\n')
}

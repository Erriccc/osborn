// Key moments of a conversation, derived from the chat rows with no model call:
// steward verdicts, refused gates, sub-agent results, files made, compactions and
// the user's own decisions. Pure, so the rail and the highlights export share it.
import type { ChatMessage } from '@/components/voice/shared'
import { clip as clipTo } from './outputs-model'
import { userBubbleText, echoMatchKey } from './chat-echo'
import { redactSecrets } from './redactSecrets'
import { norm } from './claude-output'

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

const KIND_TITLE: Record<MomentKind, string> = {
  verdict: 'Verdict', blocked: 'Blocked', result: 'Result', file: 'File', decision: 'Decision', compaction: 'Compacted',
}

// A short spoken or typed commitment: "let's go with B", "ship it", "I decided ...".
const DECISION = /\b(let'?s go with|we(?:'ll| will) use|i(?:'ve)? decided|decided to|ship it|that'?s the plan)\b/i
const NEGATED = /\b(don'?t|do not|not|never|no)\b[^.!?,;]*$/i
const MIN_GAP = 0.03
const MAX_DECISION_WORDS = 40
const MAX_LABEL = 90

const oneLine = (s: string) => norm(redactSecrets(s))
// Verdicts and blocks matter most: they win a crowded rail slot and go first into a post.
const isTop = (k: MomentKind) => k === 'verdict' || k === 'blocked'
const rank = (k: MomentKind) => (isTop(k) ? 0 : k === 'decision' ? 1 : 2)
/** One moment as a line: the rail's tooltip and a line of the post. */
export const momentLine = (m: KeyMoment) => `${KIND_TITLE[m.kind]}: ${m.label}`
const clip = (s: string) => clipTo(oneLine(s), MAX_LABEL)

function classify(m: ChatMessage): { kind: MomentKind; label: string } | null {
  if (m.steward) return { kind: m.steward.verdict === 'BLOCK' ? 'blocked' : 'verdict', label: `${m.steward.verdict}: ${clip(m.steward.summary || '')}`.replace(/: $/, '') }
  if (m.stewardGate) return m.stewardGate.gate === 'deny' ? { kind: 'blocked', label: clip(m.stewardGate.message ?? '') } : null
  if (m.agentResult) return { kind: 'result', label: clip(m.content) }
  if (m.fileRef) return { kind: 'file', label: clip(m.fileRef.fileName) }
  if (m.compaction) return { kind: 'compaction', label: 'Conversation compacted' }
  if (m.role === 'user') {
    const text = oneLine(userBubbleText(m.content) ?? '')
    if (text && text.split(' ').length <= MAX_DECISION_WORDS && DECISION.test(text) && !text.endsWith('?') && !NEGATED.test(text.slice(0, text.search(DECISION)))) return { kind: 'decision', label: clip(text) }
  }
  return null
}

/** Moments in conversation order, positioned by index among the rows the chat shows, so the rail needs no layout reads. */
export function deriveMoments(rows: ChatMessage[]): KeyMoment[] {
  const last = Math.max(1, rows.length - 1)
  const out: KeyMoment[] = []
  rows.forEach((m, i) => {
    const c = classify(m)
    if (c) out.push({ rowId: m.id, kind: c.kind, label: c.label, at: m.timestamp.getTime(), pos: i / last })
  })
  return out
}

/** Ticks for the rail only: one per slot, a verdict or block winning over a result or file. The export keeps every moment. */
export function thinForRail(moments: KeyMoment[]): KeyMoment[] {
  const out: KeyMoment[] = []
  for (const m of moments) {
    const prev = out[out.length - 1]
    if (!prev || m.pos - prev.pos >= MIN_GAP) out.push(m)
    else if (isTop(m.kind) && !isTop(prev.kind)) out[out.length - 1] = m
  }
  return out
}

/** The highlights as markdown, for a post or a note. Empty when there is nothing to share. */
export function momentsMarkdown(moments: KeyMoment[]): string {
  if (!moments.length) return ''
  const t = (at: number) => (at > 0 ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')
  return ['# Key moments', '', ...moments.map(m => `- ${t(m.at) ? `${t(m.at)} ` : ''}**${KIND_TITLE[m.kind]}** ${m.label}`)].join('\n')
}

const POST_MAX = 280

/** A post for X: the moments that matter most (verdicts and blocks first), kept in conversation order, within the post limit. Empty when there is nothing to share. */
export function momentsPost(moments: KeyMoment[]): string {
  const chosen = new Set<KeyMoment>()
  let used = 0
  for (const m of [...moments].sort((a, b) => rank(a.kind) - rank(b.kind) || a.pos - b.pos)) {
    const cost = momentLine(m).length + 1
    if (used + cost > POST_MAX) continue
    chosen.add(m)
    used += cost
  }
  return moments.filter(m => chosen.has(m)).map(momentLine).join('\n')
}

const KINDS = Object.keys(KIND_TITLE) as MomentKind[]
const SHARE_MAX = 30
const SHARE_URL_MAX = 6000
const MAX_AT = 8.64e15 // the largest time a Date holds

const toB64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)))

/** The moments packed into a URL-safe token, so a shared clip needs no server store or sign-in. Verdicts and blocks win a crowded clip; the rest keep conversation order. Empty when there is nothing to share. */
export function encodeMoments(moments: KeyMoment[]): string {
  const ranked = [...moments].sort((a, b) => rank(a.kind) - rank(b.kind) || a.pos - b.pos).slice(0, SHARE_MAX)
  while (ranked.length) {
    const keep = moments.filter(m => ranked.includes(m))
    const token = toB64(JSON.stringify(keep.map(m => [KINDS.indexOf(m.kind), m.label, m.at])))
    if (token.length <= SHARE_URL_MAX) return token
    ranked.pop()
  }
  return ''
}

/** A token from `encodeMoments`, or from anyone's hand: every field is checked, labels are redacted again and clipped. Empty for a bad token. */
export function decodeMoments(token: string): { kind: MomentKind; label: string; at: number }[] {
  if (token.length > SHARE_URL_MAX) return []
  try {
    const raw = JSON.parse(fromB64(token))
    if (!Array.isArray(raw)) return []
    return raw.slice(0, SHARE_MAX).flatMap((r): { kind: MomentKind; label: string; at: number }[] => {
      if (!Array.isArray(r) || !Number.isInteger(r[0]) || !KINDS[r[0]] || typeof r[1] !== 'string') return []
      const label = clip(r[1])
      return label ? [{ kind: KINDS[r[0]], label, at: Number.isFinite(r[2]) && Math.abs(r[2]) <= MAX_AT ? r[2] : 0 }] : []
    })
  } catch { return [] }
}

export const momentKindTitle = (k: MomentKind) => KIND_TITLE[k]

export const postIntentUrl = (text: string) => `https://x.com/intent/post?text=${encodeURIComponent(text)}`

/** The rows up to and including `rowId`: the conversation as it stood at that moment. The whole list when the row is gone. */
export function replayRows<T extends { id: string }>(rows: T[], rowId: string): T[] {
  const i = rows.findIndex(r => r.id === rowId)
  return i < 0 ? rows : rows.slice(0, i + 1)
}

/** The moment before (-1) or after (+1) `rowId`; null at either end. From a row that is no moment, the nearest one in that direction. */
export function stepMoment(moments: KeyMoment[], rows: { id: string }[], rowId: string, dir: 1 | -1): KeyMoment | null {
  const at = rows.findIndex(r => r.id === rowId)
  const idx = (m: KeyMoment) => rows.findIndex(r => r.id === m.rowId)
  const ok = moments.filter(m => (dir > 0 ? idx(m) > at : idx(m) < at))
  return (dir > 0 ? ok[0] : ok[ok.length - 1]) ?? null
}

/** `clipped`: the agent sent only the start of a long prompt, so it matches by prefix. */
export interface PromptCheckpoint { id: string; text: string; clipped?: boolean }

/** The restore point at or before `rowId`: the newest user row up to it whose text matches exactly one agent checkpoint. A prompt that matches two checkpoints, or whose text appears in two user rows (say "yes" twice), has no safe restore point, so it is skipped. */
export function checkpointAt(rows: { id: string; role: string; content: string }[], rowId: string, checkpoints: PromptCheckpoint[]): { rowId: string; checkpointId: string } | null {
  const i = rows.findIndex(r => r.id === rowId)
  const upto = i < 0 ? rows : rows.slice(0, i + 1)
  const cn = checkpoints.map(c => ({ t: echoMatchKey(c.text) ?? '', clipped: c.clipped }))
  for (let k = upto.length - 1; k >= 0; k--) {
    const r = upto[k]
    if (r.role !== 'user') continue
    const text = echoMatchKey(r.content)
    if (!text || rows.filter(x => x.role === 'user' && echoMatchKey(x.content) === text).length > 1) continue
    const hits = cn.flatMap((c, n) => (c.t && (c.t === text || (c.clipped && text.startsWith(c.t))) ? [n] : []))
    const exact = hits.filter(n => cn[n].t === text)
    if (exact.length) hits.splice(0, hits.length, ...exact)
    if (hits.length === 1) return { rowId: r.id, checkpointId: checkpoints[hits[0]].id }
  }
  return null
}

export interface FileRestoreState { checkpointId: string; phase: 'previewing' | 'confirm' | 'restoring' | 'done' | 'error'; files?: string[]; insertions?: number; deletions?: number; skipped?: number; error?: string }

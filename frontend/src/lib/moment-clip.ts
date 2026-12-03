// A short clip of a conversation's key moments, carried whole in a link's #fragment:
// the fragment never reaches a server, so there is no storage, no account and nothing
// to take down; whoever has the link sees exactly what the sender copied. Pure.
import { clip as clipTo } from './outputs-model'
import { redactSecrets } from './redactSecrets'
import type { KeyMoment, MomentKind } from './key-moments'

const KINDS: readonly MomentKind[] = ['verdict', 'blocked', 'result', 'file', 'decision', 'compaction']
export const MAX_CLIP_MOMENTS = 30
const MAX_LABEL = 90

export interface ClipMoment { kind: MomentKind; label: string; at: number }

const cleanLabel = (s: unknown) => (typeof s === 'string' ? clipTo(redactSecrets(s).replace(/\s+/g, ' ').trim(), MAX_LABEL) : '')

const toB64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)))

/** The fragment value for these moments: the newest MAX_CLIP_MOMENTS, in order, labels redacted again. Empty when there are none. */
export function encodeClip(moments: KeyMoment[]): string {
  const rows = moments.slice(-MAX_CLIP_MOMENTS).map(m => [m.kind, cleanLabel(m.label), m.at] as const)
  return rows.length ? toB64(JSON.stringify(rows)) : ''
}

/** A link's fragment back to moments. The fragment is untrusted: every field is checked, bad rows are dropped, and nothing throws. */
export function decodeClip(fragment: string): ClipMoment[] {
  try {
    const data: unknown = JSON.parse(fromB64(fragment.replace(/^#/, '')))
    if (!Array.isArray(data)) return []
    const out: ClipMoment[] = []
    for (const r of data.slice(0, MAX_CLIP_MOMENTS)) {
      if (!Array.isArray(r) || !KINDS.includes(r[0])) continue
      const label = cleanLabel(r[1])
      if (label) out.push({ kind: r[0], label, at: typeof r[2] === 'number' && Number.isFinite(r[2]) ? r[2] : 0 })
    }
    return out
  } catch {
    return []
  }
}

/** The shareable link, or '' when there is nothing to share. */
export const clipUrl = (origin: string, moments: KeyMoment[]) => {
  const f = encodeClip(moments)
  return f ? `${origin}/clip#${f}` : ''
}

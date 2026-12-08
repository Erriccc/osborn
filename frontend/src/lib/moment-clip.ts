// A short clip of a conversation's key moments, carried whole in a link's #fragment:
// the fragment never reaches a server, so there is no storage, no account and nothing
// to take down; whoever has the link sees exactly what the sender copied. Pure.
import { momentLabel, MOMENT_KINDS, type KeyMoment } from './key-moments'

export const MAX_CLIP_MOMENTS = 30
// Whole milliseconds a Date can hold.
const MAX_AT = 8.64e15

export type ClipMoment = Pick<KeyMoment, 'kind' | 'label' | 'at'>

// Control, zero-width and bidi-override characters can hide or reorder text on a page anyone can write to.
export const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu
const cleanLabel = (s: unknown) => (typeof s === 'string' ? momentLabel(s.slice(0, 400).replace(HIDDEN, ' ')) : '')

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
      if (!Array.isArray(r) || !MOMENT_KINDS.includes(r[0])) continue
      const label = cleanLabel(r[1])
      if (label) out.push({ kind: r[0], label, at: typeof r[2] === 'number' && r[2] >= 0 && r[2] <= MAX_AT ? r[2] : 0 })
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

/** The origin a shared link points at: this page's own only when it is https (a http host is local, a LAN or a tunnel nobody else reaches), else the public site. */
export const shareOrigin = (origin: string, site: string) => (origin.startsWith('https://') ? origin : site)

// What the user is watching (#836). A viewer (video, deck, visual) calls reportAttention; the
// room forwards it to the agent as `user_attention`, re-sent every 15 s while it plays (the
// agent drops a report after 45 s, so a closed tab never mutes it for good).
export type AttentionDetail = { kind: 'video' | 'deck' | 'visual'; state: 'playing' | 'paused' | 'closed'; summary?: string }
export const ATTENTION_EVENT = 'osborn-attention'
export const ATTENTION_HEARTBEAT_MS = 15_000

export function reportAttention(detail: AttentionDetail): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<AttentionDetail>(ATTENTION_EVENT, { detail }))
}

/** Props for a media element: reports play, pause, end and unmount. */
export function attentionHandlers(kind: AttentionDetail['kind'], summary?: string) {
  return {
    onPlay: () => reportAttention({ kind, state: 'playing', summary }),
    onPause: () => reportAttention({ kind, state: 'paused', summary }),
    onEnded: () => reportAttention({ kind, state: 'closed' }),
  }
}

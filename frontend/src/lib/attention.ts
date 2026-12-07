import { useEffect } from 'react'

// What the user is watching (#836). A viewer (video, deck, visual) calls reportAttention; the
// room forwards it to the agent as `user_attention`, re-sent every 15 s while it plays (the
// agent drops a report after 45 s, so a closed tab never mutes it for good).
export type AttentionDetail = { kind: 'video' | 'deck' | 'visual'; state: 'playing' | 'paused' | 'closed'; summary?: string }
const ATTENTION_EVENT = 'osborn-attention'
const ATTENTION_HEARTBEAT_MS = 15_000

function reportAttention(detail: AttentionDetail): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<AttentionDetail>(ATTENTION_EVENT, { detail }))
}

/** Props for a media element: reports play, pause and end (a removed video is caught by the relay's heartbeat check). */
export function attentionHandlers(kind: AttentionDetail['kind'], summary?: string) {
  return {
    onPlay: (e: { currentTarget: HTMLMediaElement }) => reportAttention({ kind, state: e.currentTarget.muted || e.currentTarget.volume === 0 ? 'paused' : 'playing', summary }),
    onVolumeChange: (e: { currentTarget: HTMLMediaElement }) => { const v = e.currentTarget; if (!v.paused && !v.ended) reportAttention({ kind, state: v.muted || v.volume === 0 ? 'paused' : 'playing', summary }) },
    onPause: () => reportAttention({ kind, state: 'paused', summary }),
    onEnded: () => reportAttention({ kind, state: 'closed' }),
  }
}

const anyVideoPlaying = () => typeof document !== 'undefined' && Array.from(document.querySelectorAll('video')).some(v => !v.paused && !v.ended && !v.muted && v.volume > 0)

/** Forward viewer reports to the agent as `user_attention`, repeating while media plays. A heartbeat
 *  that finds no playing video (it was removed, e.g. a session switch) sends `closed` and stops, and
 *  a pause while another video still plays keeps `playing`. */
export function useAttentionRelay(send: (m: Record<string, unknown>) => void): void {
  useEffect(() => {
    let last: AttentionDetail | null = null
    let beat: ReturnType<typeof setInterval> | null = null
    const stop = () => { if (beat) { clearInterval(beat); beat = null } }
    const push = () => { if (last) send({ type: 'user_attention', ...last }) }
    const tick = () => {
      if (anyVideoPlaying() || last?.kind !== 'video') return push()
      last = { kind: 'video', state: 'closed' }
      push(); stop()
    }
    const onReport = (e: Event) => {
      last = (e as CustomEvent<AttentionDetail>).detail
      if (last.kind === 'video' && last.state !== 'playing' && anyVideoPlaying()) last = { ...last, state: 'playing' }
      push(); stop()
      if (last.state === 'playing') beat = setInterval(tick, ATTENTION_HEARTBEAT_MS)
    }
    window.addEventListener(ATTENTION_EVENT, onReport)
    return () => {
      window.removeEventListener(ATTENTION_EVENT, onReport)
      stop()
      if (last?.state === 'playing') send({ type: 'user_attention', kind: last.kind, state: 'closed' })
    }
  }, [send])
}

/**
 * Attention (#836): what the user is looking at in the app, as the browser reports it over the
 * `user_attention` data message ({kind, state, summary?}). Pure state; the speech queue asks
 * `holding()` (hold replies while a video or visual plays, never talk over it) and the next turn
 * asks `visibleSummary()` (do not restate what is on screen). It adds no hold system of its own:
 * held text rides the existing suppressed blocks, replay and unheard-gap restate (#581, #612).
 * No report, a stale one or OSBORN_SPEECH_TIMELINE_HOLD=off: behaviour is unchanged.
 */
import { speechTimelineHold } from './speech-timeline.js'

export type AttentionKind = 'video' | 'deck' | 'visual'
export type AttentionPlayState = 'playing' | 'paused' | 'closed'
export type AttentionReport = { kind: AttentionKind; state: AttentionPlayState; summary?: string }

/** The browser re-reports every 15 s while something plays; a report older than this is dropped (a closed tab never mutes the agent for good). */
export const ATTENTION_TTL_MS = 45_000
const SUMMARY_MAX = 600
const KINDS: ReadonlySet<string> = new Set(['video', 'deck', 'visual'])
const STATES: ReadonlySet<string> = new Set(['playing', 'paused', 'closed'])

/** Validate a data-channel payload; control characters out, summary clipped. */
export function parseAttention(data: any): AttentionReport | null {
  if (!data || !KINDS.has(data.kind) || !STATES.has(data.state)) return null
  const summary = typeof data.summary === 'string'
    ? data.summary.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, SUMMARY_MAX)
    : ''
  return { kind: data.kind, state: data.state, ...(summary ? { summary } : {}) }
}

export class AttentionState {
  #report: AttentionReport | null = null
  #at = 0

  /** Record a report. Returns true when speech was held and may now play (a playing report became paused, closed or stale-replaced). */
  set(report: AttentionReport | null, now = Date.now()): boolean {
    const was = this.holding(now, true)
    this.#report = report && report.state !== 'closed' ? report : null
    this.#at = now
    return was && !this.holding(now, true)
  }

  #live(now: number): AttentionReport | null {
    return this.#report && now - this.#at < ATTENTION_TTL_MS ? this.#report : null
  }

  /** Media is playing: do not speak over it. Only with the speech-timeline switch on. */
  holding(now = Date.now(), on = speechTimelineHold()): boolean {
    return on && this.#live(now)?.state === 'playing'
  }

  /** The text on screen (playing or paused, still in focus) the reply must not repeat, else null. */
  visibleSummary(now = Date.now(), on = speechTimelineHold()): string | null {
    const r = on ? this.#live(now) : null
    return r?.summary ? r.summary : null
  }

  reset(): void { this.#report = null; this.#at = 0 }
}

export const attention = new AttentionState()

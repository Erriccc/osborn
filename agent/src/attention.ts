/**
 * Attention (#836): whether the user is watching a video in the app, as the browser reports it over the
 * `user_attention` data message ({kind:'video', state}). Pure state; the speech queue asks `holding()`
 * (hold new replies while a video plays; one already playing finishes). It adds no hold system of its own:
 * held text rides the existing suppressed blocks, replay and unheard-gap restate (#581, #612).
 * No report, a stale one or OSBORN_SPEECH_TIMELINE_HOLD=off: behaviour is unchanged.
 */
import { speechTimelineHold } from './speech-timeline.js'

/** `paused` and `closed` mean the same to the agent: the hold ends. */
type AttentionPlayState = 'playing' | 'paused' | 'closed'
type AttentionReport = { kind: 'video'; state: AttentionPlayState }

/** The browser re-reports every 15 s while something plays; a report older than this is dropped (a closed tab never mutes the agent for good). */
export const ATTENTION_TTL_MS = 45_000
const STATES: ReadonlySet<string> = new Set(['playing', 'paused', 'closed'])

/** Validate a data-channel payload. */
export function parseAttention(data: any): AttentionReport | null {
  if (!data || data.kind !== 'video' || !STATES.has(data.state)) return null
  return { kind: 'video', state: data.state }
}

export class AttentionState {
  #report: AttentionReport | null = null
  #at = 0
  #holdSince: number | null = null

  /** Record a report. Returns true when speech was held and may now play (a playing report became paused, closed or stale-replaced). */
  set(report: AttentionReport | null, now = Date.now()): boolean {
    const was = this.holding(now, true)
    this.#report = report && report.state !== 'closed' ? report : null
    this.#at = now
    const holds = this.holding(now, true)
    if (holds && !was) this.#holdSince = now
    return was && !holds
  }

  #live(now: number): AttentionReport | null {
    return this.#report && now - this.#at < ATTENTION_TTL_MS ? this.#report : null
  }

  /** Media is playing: do not speak over it. Only with the speech-timeline switch on. */
  holding(now = Date.now(), on = speechTimelineHold()): boolean {
    return on && this.#live(now)?.state === 'playing'
  }

  /** How long the current hold has lasted; clears it. Held text is aged by this so a video never revives old text (#549). */
  takeHeldMs(now = Date.now()): number {
    const ms = this.heldMs(now)
    this.#holdSince = null
    return ms
  }

  /** The same length without clearing the hold. */
  heldMs(now = Date.now()): number {
    return this.#holdSince === null ? 0 : Math.max(0, now - this.#holdSince)
  }

  reset(): void { this.#report = null; this.#at = 0; this.#holdSince = null }
}

export const attention = new AttentionState()

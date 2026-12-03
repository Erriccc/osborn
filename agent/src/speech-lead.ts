/**
 * How far reply text runs ahead of playback (#454), logged as one `[speech-lead] {json}` line
 * per spoken run (no text). Lead = chars handed to speech minus chars whose playback finished,
 * sampled at each enqueue and each first audio frame; a small steady lead is the target, the
 * whole answer is the failure. A run ends when everything enqueued has finished or a cut/teardown.
 */
export const LEAD_CHARS_PER_SEC = 14  // same spoken-rate estimate as the heard cut in index.ts

export type LeadSummary = { chunks: number; totalChars: number; maxLeadChars: number; maxLeadSec: number; firstAudioMs: number | null; cut: boolean }

export class SpeechLead {
  #enq = 0
  #done = 0
  #chunks = 0
  #max = 0
  #firstEnqAt: number | null = null
  #firstAudioMs: number | null = null
  #pending = 0

  #sample() { this.#max = Math.max(this.#max, this.#enq - this.#done) }

  /** A chunk of reply text was handed to speech. */
  enqueued(chars: number, now = Date.now()) {
    if (this.#pending === 0 && this.#chunks === 0) this.#firstEnqAt = now
    this.#enq += chars; this.#chunks++; this.#pending++
    this.#sample()
  }
  /** A chunk's first audio frame went out. */
  audio(now = Date.now()) {
    if (this.#firstAudioMs == null && this.#firstEnqAt != null) this.#firstAudioMs = Math.max(0, now - this.#firstEnqAt)
    this.#sample()
  }
  /** A chunk played to the end; returns the run's summary when nothing is left. */
  finished(chars: number): LeadSummary | null {
    this.#done += chars; this.#pending = Math.max(0, this.#pending - 1)
    return this.#pending === 0 ? this.#end(false) : null
  }
  /** A barge-in or teardown ended the run. Null when nothing was spoken. */
  cut(): LeadSummary | null { return this.#chunks ? this.#end(true) : null }

  #end(cut: boolean): LeadSummary {
    const s: LeadSummary = { chunks: this.#chunks, totalChars: this.#enq, maxLeadChars: this.#max, maxLeadSec: Math.round((this.#max / LEAD_CHARS_PER_SEC) * 10) / 10, firstAudioMs: this.#firstAudioMs, cut }
    this.#enq = this.#done = this.#chunks = this.#max = this.#pending = 0
    this.#firstEnqAt = this.#firstAudioMs = null
    return s
  }
}

export const formatSpeechLead = (s: LeadSummary) => `[speech-lead] ${JSON.stringify(s)}`

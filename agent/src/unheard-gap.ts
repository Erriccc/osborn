/**
 * Unheard reply text to bring back during a quiet gap (#612). Reply text that aged out unspoken (the user was talking
 * for its whole life, so it never played) is kept here for a while; when the agent is idle and the user quiet,
 * `take` hands it back once so the agent can restate it. Pure: the caller owns the clock and the idle checks.
 * The note clips the text (`getUnheardGapNote`), so only the newest pass is kept.
 */
const MAX_AGE_MS = 10 * 60_000
const MIN_GAP_MS = 2 * 60_000

export class UnheardGap {
  #item: { text: string; at: number } | null = null
  #lastTakeAt = 0

  add(text: string, at: number): void {
    const t = String(text || '').replace(/\s+/g, ' ').trim()
    if (t) this.#item = { text: t, at }
  }

  clear(): void { this.#item = null }

  /** The text to restate, or null: nothing left after the age limit, or the last take was under two minutes ago (the text is kept). */
  take(now: number): string | null {
    if (this.#item && now - this.#item.at > MAX_AGE_MS) this.#item = null
    if (!this.#item) return null
    if (this.#lastTakeAt && now - this.#lastTakeAt < MIN_GAP_MS) return null
    const text = this.#item.text
    this.#item = null
    this.#lastTakeAt = now
    return text
  }
}

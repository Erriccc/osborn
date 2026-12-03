/**
 * Unheard reply text to bring back during a quiet gap (#612). A reply that aged out unspoken (the user was talking
 * for its whole life, so it never played) is kept here for a while; when the agent is idle and the user quiet,
 * `take` hands it back once so the agent can restate it. Pure: the caller owns the clock and the idle checks.
 */
const MAX_ITEMS = 1
const MAX_ITEM_CHARS = 300
const MAX_AGE_MS = 10 * 60_000
const MIN_GAP_MS = 2 * 60_000

export class UnheardGap {
  #items: Array<{ text: string; at: number }> = []
  #lastTakeAt = 0

  add(text: string, at: number): void {
    const t = String(text || '').replace(/\s+/g, ' ').trim()
    if (!t) return
    this.#items.push({ text: t.length > MAX_ITEM_CHARS ? t.slice(0, MAX_ITEM_CHARS) : t, at })
    if (this.#items.length > MAX_ITEMS) this.#items.splice(0, this.#items.length - MAX_ITEMS)
  }

  clear(): void { this.#items = [] }

  /** The text to restate, or null: nothing left after the age limit, or the last take was under two minutes ago (the queue is kept). */
  take(now: number): string | null {
    this.#items = this.#items.filter((i) => now - i.at <= MAX_AGE_MS)
    if (!this.#items.length) return null
    if (this.#lastTakeAt && now - this.#lastTakeAt < MIN_GAP_MS) return null
    const text = this.#items.map((i) => i.text).join(' ')
    this.#items = []
    this.#lastTakeAt = now
    return text
  }
}

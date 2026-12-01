// Word-by-word reply reveal (#711). Soniox TTS gives no word timestamps, so the
// chat estimates how much of the playing chunk has been spoken from the time
// since `tts_chunk_playing` and the spoken rate the agent serves on it
// (`charsPerSec`, the rate of its own heard-text estimate on a barge-in). A word
// is lit once its last character is reached (the cut of `heardSlice` in
// agent/src/stale-turn.ts; a test keeps them equal); the first word is lit at once. It
// is an estimate and never runs ahead of the whole chunk.

export function splitWords(text: string): string[] {
  return text.match(/\S+\s*/g) ?? []
}

/** How many of `words` are spoken `elapsedMs` after the chunk began playing at `charsPerSec`. */
export function revealedWordCount(words: string[], elapsedMs: number, charsPerSec: number): number {
  if (!(elapsedMs > 0) || !(charsPerSec > 0) || words.length === 0) return 0
  const heard = (elapsedMs / 1000) * charsPerSec
  let n = 0
  let at = 0
  for (const w of words) {
    if (at + w.trimEnd().length > heard) break
    at += w.length
    n++
  }
  return Math.max(1, n)
}

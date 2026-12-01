// Word-by-word reply reveal (#711). Soniox TTS gives no word timestamps, so the
// chat estimates how many words of the playing chunk have been spoken from the
// time since `tts_chunk_playing` and a speech rate. It is an estimate and never
// runs ahead of the whole chunk.

export const WORDS_PER_SEC = 2.6 // ~14 chars/s, the rate the agent's barge-in estimate uses

export function splitWords(text: string): string[] {
  return text.match(/\S+\s*/g) ?? []
}

/** How many of `total` words are spoken `elapsedMs` after the chunk began playing. */
export function revealedWordCount(total: number, elapsedMs: number, wps = WORDS_PER_SEC): number {
  if (!(elapsedMs > 0) || total <= 0) return 0
  return Math.min(total, Math.floor((elapsedMs / 1000) * wps) + 1)
}

// Live user text (#711): forwards STT partials to the chat as `user_interim`
// so the words show while the user is still talking. The text is the whole
// turn so far (finals already heard plus the current partial), so the client
// replaces its live bubble each time and never appends: a partial can revise
// earlier words. The committed `user_transcript` clears it (`commit`); an
// empty `user_interim` also clears it.

export interface InterimRelayOptions {
  send: (msg: { type: 'user_interim'; text: string }) => void
  /** Cleans one transcript piece; null or '' = nothing the user said (noise, "thank you"). */
  clean: (raw: string) => string | null
  /** True while the agent is talking: a short fragment is then probably its own echo. */
  agentSpeaking: () => boolean
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
}

const MIN_GAP_MS = 100       // at most one message per this many ms (trailing edge kept)
const STALE_MS = 8000        // a live bubble with no commit after this long is cleared
const ECHO_MIN_WORDS = 3     // fewest words shown while the agent speaks

export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length

export function createInterimRelay(opts: InterimRelayOptions) {
  const now = opts.now ?? Date.now
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as any))

  let finals = ''
  let pending = ''
  let lastSent = ''
  let lastSentAt = -Infinity
  let trailing: unknown = null
  let stale: unknown = null

  const stop = (t: unknown) => { if (t != null) clearTimer(t) }

  function emit(text: string) {
    if (text === lastSent) return
    lastSent = text
    lastSentAt = now()
    opts.send({ type: 'user_interim', text })
  }

  function clear() {
    stop(trailing); trailing = null
    stop(stale); stale = null
    finals = ''
    pending = ''
    if (lastSent !== '') emit('')
  }

  function flush() {
    trailing = null
    if (pending) emit(pending)
  }

  function onTranscript(raw: string, isFinal: boolean) {
    const piece = opts.clean(raw ?? '')
    if (!piece) return
    if (opts.agentSpeaking() && !finals && wordCount(piece) < ECHO_MIN_WORDS) return
    const joined = (finals ? finals + ' ' : '') + piece.trim()
    if (isFinal) finals = joined
    pending = joined
    stop(stale)
    stale = setTimer(clear, STALE_MS)
    const wait = lastSentAt + MIN_GAP_MS - now()
    if (wait <= 0) { stop(trailing); trailing = null; emit(pending) }
    else if (trailing == null) trailing = setTimer(flush, wait)
  }

  return { onTranscript, commit: clear }
}

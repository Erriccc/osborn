/**
 * Speaking timeline (#581). Pure state fed from the session events: when the
 * newest user turn was committed and whether the user started talking again
 * after it (a mid-thought pause: the first chunk became a turn, the rest is
 * still coming). It only records; holding reply blocks and the prompt note act
 * on it only unless OSBORN_SPEECH_TIMELINE_HOLD is off (default on). The hold waits for
 * nothing; the one wait it changes is the end-of-turn gap of a long ramble (`rambleDelayMs`).
 */
import { envFlagUnlessOff } from './env-keys.js'

/** Post-commit speech younger than this still counts as "the thought continues". */
export const CONTINUATION_WINDOW_MS = 6_000
/** The user's quiet window (#720), longer than a pause inside a sentence: the replay's delay, how long queued speech waits after an interim, and how long the agent's duck holds after VAD quiet (a new onset cancels it). */
export const USER_QUIET_MS = 1200
/** A transcript counts as the user's speech only with 3+ words (echo and noise show up as 1-2 word fragments, index.ts user_input_transcribed) and not while the agent speaks (its own echo). */
const countsAsSpeech = (words: number, agentSpeaking: boolean): boolean => words >= 3 && !agentSpeaking

/** On unless OSBORN_SPEECH_TIMELINE_HOLD=off|0|false|no (kill switch): hold reply blocks while the user continues, and note it in the next turn. */
export const speechTimelineHold = (env: NodeJS.ProcessEnv = process.env): boolean => envFlagUnlessOff(env.OSBORN_SPEECH_TIMELINE_HOLD)

/** A gap in the user's speech longer than this ends the ramble: the next talk is a new one. */
const RAMBLE_GAP_MS = 4_000
/** A user talking for less than this keeps the plain end-of-turn gap (a 5 s question is unchanged). */
const RAMBLE_START_MS = 10_000
/** The end-of-turn gap grows by 1 ms for every RAMBLE_SLOPE ms of talk past RAMBLE_START_MS, up to RAMBLE_MAX_EXTRA_MS. */
const RAMBLE_SLOPE = 25
const RAMBLE_MAX_EXTRA_MS = 1_800

/**
 * End-of-turn gap for a user who has been talking `talkMs` (#581): `baseMs` up to 10 s, then growing
 * to `baseMs + 1800` at 55 s, so a long explanation with 1-2 s breaths is one turn, not several.
 */
export function rambleDelayMs(baseMs: number, talkMs: number): number {
  if (!(talkMs > RAMBLE_START_MS)) return baseMs
  return baseMs + Math.min(RAMBLE_MAX_EXTRA_MS, Math.round((talkMs - RAMBLE_START_MS) / RAMBLE_SLOPE))
}

export class SpeechTimeline {
  #talkStartAt: number | null = null
  #talkEndAt: number | null = null
  #agentSpeaking = false
  #answered = false
  #lastTurnCommitAt: number | null = null
  #spokeAfterAt: number | null = null
  #lastInterimAt = 0  // newest interim that counts as speech; a final clears it

  onAgentState(speaking: boolean): void {
    this.#agentSpeaking = speaking
    if (!speaking) return
    this.#answered = true
    this.#spokeAfterAt = null  // the agent spoke after that speech (a dropped side remark, an abandoned fragment): the next turn is not its continuation
  }

  /**
   * A user transcript (interim or final) of `words` words. Counts only within the window after the
   * newest commit and before the agent has spoken since it (later speech is a new turn, not the rest
   * of the thought); never under 3 words or while the agent speaks (its own echo).
   */
  onTranscript(words: number, now = Date.now(), isFinal = false, speechQueuedOrPlaying = this.#agentSpeaking): void {
    if (isFinal) this.#lastInterimAt = 0
    else if (countsAsSpeech(words, speechQueuedOrPlaying)) this.#lastInterimAt = now  // speechQueuedOrPlaying (index.ts agentSpeaking(): handles or state) gates only the interim stamp
    if (!countsAsSpeech(words, this.#agentSpeaking) || this.#answered || this.#lastTurnCommitAt === null) return
    const since = now - this.#lastTurnCommitAt
    if (since > 0 && since < CONTINUATION_WINDOW_MS) this.#spokeAfterAt = now
  }

  /** A user turn reached the agent. Returns how long after the PREVIOUS commit the user kept talking, or null. */
  onTurnCommit(now = Date.now()): { continuedAfterMs: number } | null {
    const prev = this.#lastTurnCommitAt !== null && this.#spokeAfterAt !== null && now - this.#spokeAfterAt < CONTINUATION_WINDOW_MS
      ? { continuedAfterMs: this.#spokeAfterAt - this.#lastTurnCommitAt } : null
    this.#lastTurnCommitAt = now
    this.#spokeAfterAt = null
    this.#answered = false
    return prev
  }

  /** The user's speech state changed. Returns how long this ramble has lasted (breaths under 4 s do not end it). */
  onUserSpeech(speaking: boolean, now = Date.now()): number {
    if (speaking) {
      if (this.#talkStartAt === null || this.#talkEndAt === null || now - this.#talkEndAt > RAMBLE_GAP_MS) this.#talkStartAt = now
      this.#talkEndAt = null
      return now - this.#talkStartAt
    }
    if (this.#talkStartAt === null) return 0
    this.#talkEndAt = now
    return now - this.#talkStartAt
  }

  /** Forget everything (session switch, hang-up, re-attach): nothing pending carries over. */
  reset(): void {
    this.#talkStartAt = null
    this.#talkEndAt = null
    this.#answered = false
    this.#lastTurnCommitAt = null
    this.#spokeAfterAt = null
    this.#lastInterimAt = 0
  }

  /** Words arrived within USER_QUIET_MS and no final since (#720): queued speech waits. Off with the kill switch. */
  interimRecent(now = Date.now(), on = speechTimelineHold()): boolean {
    return on && this.#lastInterimAt > 0 && now - this.#lastInterimAt < USER_QUIET_MS
  }

  /** The user spoke after the newest commit, within the window: that turn was a fragment. */
  awaitingContinuation(now = Date.now()): boolean {
    return this.#spokeAfterAt !== null && now - this.#spokeAfterAt < CONTINUATION_WINDOW_MS
  }

  /** Hold a reply block (and its replay) for the continuation: only with the flag on. */
  shouldHold(now = Date.now(), on = speechTimelineHold()): boolean {
    return on && this.awaitingContinuation(now)
  }
}

export const speechTimeline = new SpeechTimeline()

const LONG_TURN_WORDS = 20
const OVERLAP_TURN_WORDS = 12
/** Words no finished sentence ends on: a period after one is the STT closing a cut-off turn. */
const DANGLING = new Set(['and', 'but', 'or', 'because', 'the', 'an', 'my', 'our', 'your'])

/**
 * A spoken turn that probably lost its tail (#687): a long turn with no closing punctuation or ending on
 * a dangling word, or a turn spoken over the agent (`overlapped`) that stops without closing. Returns the
 * last words heard, or null. Text starting with a `[` tag is not a raw transcript (a typed turn carries
 * `[time:`, injected notes `[SYSTEM`/`[MEETING`/`[NOTIFICATION`) and is never flagged.
 * A heuristic: a false hit costs one confirming question.
 */
export function truncatedInput(text: string, overlapped = false): { lastWords: string } | null {
  const t = text.trim()
  if (t.startsWith('[')) return null
  const words = t.split(/\s+/).filter(Boolean)
  if (words.length < (overlapped ? OVERLAP_TURN_WORDS : LONG_TURN_WORDS)) return null
  const closed = /[.?!…]["')\]]*$/.test(t)
  const last = (words[words.length - 1] || '').toLowerCase().replace(/[^a-z']/g, '')
  if (/[?!]["')\]]*$/.test(t)) return null
  if (closed && !DANGLING.has(last)) return null
  return { lastWords: words.slice(-8).join(' ') }
}

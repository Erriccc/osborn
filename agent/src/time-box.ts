/**
 * time-box.ts — a session with a time budget (#1046). Pure: matching the spoken command, the clock phases and the
 * notes the hub hears. index.ts owns the timer and the one `time_box` state; the hand-off itself is the hub's own
 * work (commit, push through the approval mode and project privacy gates, draft PRs, cloud `/agent` runs, ledger).
 */
import { normalizeUtterance } from './phone-voice-actions.js'

export const TIME_BOX_CHOICES = [10, 20, 30, 40] as const
export const TIME_BOX_WARN_MS = 5 * 60_000

export type TimeBox = { minutes: number; startedAt: number; warned: boolean; expired: boolean }
export type TimeBoxCommand = { kind: 'set'; minutes: number } | { kind: 'cancel' } | { kind: 'ask' }

/** A budget from the UI or a command: one of the offered lengths, else null. */
export function validMinutes(n: unknown): number | null {
  return typeof n === 'number' && (TIME_BOX_CHOICES as readonly number[]).includes(n) ? n : null
}

const WORDS: Record<string, number> = { ten: 10, twenty: 20, thirty: 30, forty: 40 }
const LEN = '(10|20|30|40|ten|twenty|thirty|forty)(?: |-)?(?:minutes?|mins?)'
const SET = new RegExp(
  `^(?:time ?box|set a timer for|limit|cap) (?:this |the )?(?:session )?(?:to |at |for )?${LEN}$` +
  `|^(?:set |start |make )(?:a |the |this )?${LEN} (?:time ?box|session|timer)$` +
  `|^(?:i have|i got|we have|i only have) ${LEN}(?: (?:left|for this|for this session))?$` +
  `|^(?:this session is|session is|session length is) ${LEN}$`)
const CANCEL = /^(?:cancel|clear|remove|stop|turn off|end) (?:the |this )?(?:time ?box|session timer|timer)$/
const ASK = /^(?:how much time|how long) (?:is |do we have |do i have )?(?:left|remaining)(?: in (?:the|this) session)?$/

/** The command in an utterance, or null (an ordinary turn). Only whole, short commands match. */
export function matchTimeBoxCommand(text: string): TimeBoxCommand | null {
  const s = normalizeUtterance(text)
  if (!s || s.split(' ').length > 10) return null
  const m = SET.exec(s)
  if (m) {
    const raw = m.slice(1).find((x) => x)
    const minutes = raw ? (WORDS[raw] ?? Number(raw)) : NaN
    return validMinutes(minutes) ? { kind: 'set', minutes } : null
  }
  if (CANCEL.test(s)) return { kind: 'cancel' }
  if (ASK.test(s)) return { kind: 'ask' }
  return null
}

export const startTimeBox = (minutes: number, now: number): TimeBox => ({ minutes, startedAt: now, warned: false, expired: false })

export const remainingMs = (b: TimeBox, now: number): number => Math.max(0, b.startedAt + b.minutes * 60_000 - now)

/** What the 15 s tick should do next: `warn` once at 5 minutes left (a 10-minute box warns at the halfway mark, 5), `expire` once at zero. */
export function nextPhase(b: TimeBox, now: number): 'none' | 'warn' | 'expire' {
  const left = remainingMs(b, now)
  if (left <= 0) return b.expired ? 'none' : 'expire'
  return left <= TIME_BOX_WARN_MS && !b.warned && !b.expired ? 'warn' : 'none'
}

/** Review rounds the work can still afford: none inside the last 5 minutes, one inside 10, else two. */
export function reviewRoundsLeft(b: TimeBox | null, now: number): number {
  if (!b) return Infinity
  const left = remainingMs(b, now)
  return left <= TIME_BOX_WARN_MS ? 0 : left <= 2 * TIME_BOX_WARN_MS ? 1 : 2
}

export const sayRemaining = (b: TimeBox | null, now: number): string => {
  if (!b) return 'No time budget is set for this session.'
  const min = Math.ceil(remainingMs(b, now) / 60_000)
  return min <= 0 ? 'The time is up.' : `${min} minute${min === 1 ? '' : 's'} left of your ${b.minutes}.`
}

const SWEEP = [
  'Hand-off sweep, for everything in flight:',
  '1. Commit what is uncommitted on a branch and push it through the normal gates (approval mode, project privacy); open a draft PR if none exists. Never merge a PR that is not green.',
  '2. Work that cannot finish: queue a cloud run (an owner `/agent` comment on its issue or PR), or write its next step as a "Left off at:" line.',
  '3. Say what was done, what was queued and each next step, in two or three short sentences; the ledger gets the same summary.',
].join('\n')

/** Heard once when 5 minutes remain; a [SYSTEM prefix so it never steers a live turn. */
export function getTimeBoxWarningNote(b: TimeBox, now: number): string {
  const min = Math.max(1, Math.ceil(remainingMs(b, now) / 60_000))
  return `[SYSTEM note — the user's ${b.minutes}-minute session has about ${min} minutes left. Tell them in one short sentence. Start no new large work and run no more review rounds than one; finish or park what is in flight. Do not read this note aloud.]`
}

/** Heard once at expiry. */
export function getTimeBoxExpiryNote(b: TimeBox): string {
  return `[SYSTEM note — the user's ${b.minutes}-minute session time is up and they may leave. Start no new work. ${SWEEP} Do not read this note aloud.]`
}

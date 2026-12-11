/**
 * time-box.ts — a session with a time budget (#1046). Pure: matching the spoken command, the clock phases and the
 * lines said back. The notes the hub hears are in prompts.ts. index.ts owns the one budget and its tick; the hand-off
 * itself is the hub's own work (commit, push through the approval mode and project privacy gates, draft PRs).
 */
import { normalizeUtterance } from './phone-voice-actions.js'

const TIME_BOX_CHOICES = [10, 20, 30, 40] as const
const TIME_BOX_WARN_MS = 5 * 60_000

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

/** The command in an utterance, or null (an ordinary turn). Only whole, short commands match; `ask` and `cancel` only while a box is set, so "stop the timer" in a build conversation goes to the model. */
export function matchTimeBoxCommand(text: string, active = true): TimeBoxCommand | null {
  const s = normalizeUtterance(text)
  if (!s || s.split(' ').length > 10) return null
  const m = SET.exec(s)
  if (m) {
    const raw = m.slice(1).find((x) => x)
    const minutes = raw ? (WORDS[raw] ?? Number(raw)) : NaN
    return validMinutes(minutes) ? { kind: 'set', minutes } : null
  }
  if (!active) return null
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

export const sayRemaining = (b: TimeBox, now: number): string => {
  const min = Math.ceil(remainingMs(b, now) / 60_000)
  return min <= 0 ? 'The time is up.' : `${min} minute${min === 1 ? '' : 's'} left of your ${b.minutes}.`
}

export const sayTimeBoxSet = (minutes: number): string =>
  `Okay, ${minutes} minutes. I will warn you at five minutes left and hand off anything unfinished at the end.`
export const sayTimeBoxCleared = 'Time box cleared.'

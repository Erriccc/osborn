/**
 * time-box.ts — a session with a time budget (#1046). Pure: matching the spoken command, the clock phases and the
 * lines said back. The notes the hub hears are in prompts.ts. index.ts owns the one budget and its tick; the hand-off
 * itself is the hub's own work (commit, push through the approval mode and project privacy gates, draft PRs).
 */
import { normalizeUtterance, MAX_WORDS } from './phone-voice-actions.js'

const TIME_BOX_WARN_MS = 5 * 60_000

export type TimeBox = { minutes: number; startedAt: number; warned: boolean; expired: boolean }
export type TimeBoxCommand = { kind: 'set'; minutes: number } | { kind: 'cancel' } | { kind: 'ask' }

/** The offered lengths, spoken; the digits 10, 20, 30, 40 are the same four. */
const WORDS: Record<string, number> = { ten: 10, twenty: 20, thirty: 30, forty: 40 }
const LEN = `(10|20|30|40|${Object.keys(WORDS).join('|')})(?: |-)?(?:minutes?|mins?)`
const SET = new RegExp(
  `^time ?box (?:this |the )?(?:session )?(?:to |at |for )?${LEN}$` +
  `|^(?:limit|cap) (?:this |the )?(?:session|time ?box) (?:to |at |for )?${LEN}$` +
  `|^(?:set |start |make )(?:a |the |this )?${LEN} (?:time ?box|session|timer)$` +
  `|^(?:i have|i got|we have|i only have) ${LEN} for (?:this|the) session$` +
  `|^(?:this session is|session is|session length is) ${LEN}$`)
const CANCEL = /^(?:cancel|clear|remove|stop|turn off|end) (?:the |this )?(?:time ?box|session timer|timer)$/
const ASK = /^(?:how much time|how long) (?:is |do we have |do i have )?(?:left|remaining)(?: in (?:the|this) session)?$/

/** The command in an utterance, or null (an ordinary turn). Only whole, short commands match; `ask` and `cancel` only while a box is set, so "stop the timer" in a build conversation goes to the model. */
export function matchTimeBoxCommand(text: string, active = true): TimeBoxCommand | null {
  const s = normalizeUtterance(text)
  if (!s || s.split(' ').length > MAX_WORDS) return null
  const m = SET.exec(s)
  if (m) {
    const raw = m.slice(1).find((x) => x)
    return { kind: 'set', minutes: WORDS[raw] ?? Number(raw) }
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
  `Okay, ${minutes} minutes. at about five minutes left I will tell you to wrap up, and at the first pause once time is up I will commit, send the work up and open a draft pull request for anything unfinished, while you are still here.`
export const sayTimeBoxCleared = 'Time box cleared.'

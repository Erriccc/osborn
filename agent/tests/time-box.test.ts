import assert from 'node:assert/strict'
import { matchTimeBoxCommand, startTimeBox, nextPhase, remainingMs, reviewRoundsLeft, sayRemaining, validMinutes, getTimeBoxExpiryNote } from '../src/time-box.js'

// Commands: whole, short, only the offered lengths.
assert.deepEqual(matchTimeBoxCommand('Time box this session to 20 minutes'), { kind: 'set', minutes: 20 })
assert.deepEqual(matchTimeBoxCommand('ok, I have thirty minutes'), { kind: 'set', minutes: 30 })
assert.deepEqual(matchTimeBoxCommand('set a 10-minute session'), { kind: 'set', minutes: 10 })
assert.deepEqual(matchTimeBoxCommand('start a forty minute timer'), { kind: 'set', minutes: 40 })
assert.deepEqual(matchTimeBoxCommand('cancel the time box'), { kind: 'cancel' })
assert.deepEqual(matchTimeBoxCommand('how much time is left'), { kind: 'ask' })
assert.equal(matchTimeBoxCommand('time box this session to 25 minutes'), null)
assert.equal(matchTimeBoxCommand('I have 30 minutes to explain why the build fails on every single branch'), null)
assert.equal(matchTimeBoxCommand('fix the timer bug'), null)
assert.equal(validMinutes(20), 20)
assert.equal(validMinutes(25), null)
assert.equal(validMinutes('20'), null)

// Clock: warn once at 5 minutes left, expire once.
const t0 = 1_000_000
const b = startTimeBox(10, t0)
assert.equal(nextPhase(b, t0), 'none')
assert.equal(nextPhase(b, t0 + 5 * 60_000 - 1), 'none')
assert.equal(nextPhase(b, t0 + 5 * 60_000), 'warn')
b.warned = true
assert.equal(nextPhase(b, t0 + 6 * 60_000), 'none')
assert.equal(nextPhase(b, t0 + 10 * 60_000), 'expire')
b.expired = true
assert.equal(nextPhase(b, t0 + 11 * 60_000), 'none')
assert.equal(remainingMs(b, t0 + 99 * 60_000), 0)

// A late first tick (nothing ran for 7 minutes) still expires, never skips the sweep.
assert.equal(nextPhase(startTimeBox(10, t0), t0 + 17 * 60_000), 'expire')

// Review loops shrink with the budget.
const c = startTimeBox(40, t0)
assert.equal(reviewRoundsLeft(null, t0), Infinity)
assert.equal(reviewRoundsLeft(c, t0), 2)
assert.equal(reviewRoundsLeft(c, t0 + 31 * 60_000), 1)
assert.equal(reviewRoundsLeft(c, t0 + 36 * 60_000), 0)

assert.match(sayRemaining(startTimeBox(20, t0), t0 + 5 * 60_000), /15 minutes left of your 20/)
assert.match(sayRemaining(null, t0), /No time budget/)
assert.match(getTimeBoxExpiryNote(b), /^\[SYSTEM note/)
assert.match(getTimeBoxExpiryNote(b), /Left off at/)
console.log('time-box: ok')

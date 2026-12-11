import assert from 'node:assert/strict'
import { matchTimeBoxCommand, startTimeBox, nextPhase, remainingMs, sayRemaining } from '../src/time-box.js'
import { getTimeBoxExpiryNote, getTimeBoxWarningNote } from '../src/prompts.js'

// Commands: whole, short, only the offered lengths.
assert.deepEqual(matchTimeBoxCommand('Time box this session to 20 minutes'), { kind: 'set', minutes: 20 })
assert.deepEqual(matchTimeBoxCommand('ok, I have thirty minutes for this session'), { kind: 'set', minutes: 30 })
assert.deepEqual(matchTimeBoxCommand('set a 10-minute session'), { kind: 'set', minutes: 10 })
assert.deepEqual(matchTimeBoxCommand('start a forty minute timer'), { kind: 'set', minutes: 40 })
assert.deepEqual(matchTimeBoxCommand('cancel the time box'), { kind: 'cancel' })
assert.deepEqual(matchTimeBoxCommand('how much time is left'), { kind: 'ask' })
assert.equal(matchTimeBoxCommand('time box this session to 25 minutes'), null)
assert.equal(matchTimeBoxCommand('I have 30 minutes to explain why the build fails on every single branch'), null)
assert.equal(matchTimeBoxCommand('fix the timer bug'), null)
assert.equal(matchTimeBoxCommand('set a timer for ten minutes'), null)
assert.equal(matchTimeBoxCommand('I have thirty minutes'), null)
assert.equal(matchTimeBoxCommand('cap at 10 minutes'), null)
assert.equal(matchTimeBoxCommand('limit to 30 minutes'), null)
assert.deepEqual(matchTimeBoxCommand('limit this session to 30 minutes'), { kind: 'set', minutes: 30 })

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

// With no box set, ask and cancel are ordinary turns; a set still matches.
assert.equal(matchTimeBoxCommand('how much time is left', false), null)
assert.equal(matchTimeBoxCommand('stop the timer', false), null)
assert.deepEqual(matchTimeBoxCommand('stop the timer', true), { kind: 'cancel' })
assert.deepEqual(matchTimeBoxCommand('I have twenty minutes for this session', false), { kind: 'set', minutes: 20 })

assert.match(sayRemaining(startTimeBox(20, t0), t0 + 5 * 60_000), /15 minutes left of your 20/)
assert.match(getTimeBoxExpiryNote(10), /^\[SYSTEM note/)
assert.match(getTimeBoxExpiryNote(10), /Left off at/)
assert.match(getTimeBoxWarningNote(10, 5), /about 5 minutes left/)
assert.doesNotMatch(getTimeBoxExpiryNote(10), /\/agent|merge a/)
console.log('time-box: ok')

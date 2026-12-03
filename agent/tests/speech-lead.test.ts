import assert from 'node:assert/strict'
import { SpeechLead, formatSpeechLead } from '../src/speech-lead.js'

const l = new SpeechLead()
assert.equal(l.cut(), null, 'nothing spoken: no line')
l.enqueued(100, 1000); l.enqueued(100, 1010)
l.audio(1400)
l.audio(1800)
assert.equal(l.finished(100), null, 'one chunk left')
l.enqueued(50, 3000)
const s = l.finished(100)
assert.equal(s, null, 'a third chunk is still pending')
const end = l.finished(50)!
assert.equal(end.chunks, 3)
assert.equal(end.totalChars, 250)
assert.equal(end.maxLeadChars, 200, 'lead peaked at two chunks ahead')
assert.equal(end.firstAudioMs, 400, 'first audio measured from the first enqueue')
assert.equal(end.cut, false)
assert.match(formatSpeechLead(end), /^\[speech-lead\] \{/)

// a run resets after it ends
l.enqueued(30, 5000)
const c = l.cut()!
assert.equal(c.cut, true)
assert.equal(c.chunks, 1)
assert.equal(c.firstAudioMs, null, 'cut before any frame')
assert.equal(l.cut(), null, 'cut twice logs once')
console.log('speech-lead ok')

import assert from 'node:assert/strict'
import { TrackKind, TrackSource } from '@livekit/rtc-node'
import { fitWithin, isScreenShareVideo, turnTakesFrame, latestScreenImage, stopScreenCapture } from '../src/screen-frame.js'

assert.deepEqual(fitWithin(1920, 1080), { width: 1280, height: 720 })
assert.deepEqual(fitWithin(800, 600), { width: 800, height: 600 })
assert.deepEqual(fitWithin(1000, 3000), { width: 427, height: 1280 })

assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_VIDEO }, { source: TrackSource.SOURCE_SCREENSHARE }), true)
assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_VIDEO }, { source: TrackSource.SOURCE_CAMERA }), false)
assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_AUDIO }, { source: TrackSource.SOURCE_SCREENSHARE }), false)

// voice, typed (the chat prepends a time tag) and interrupted/suppressed user turns take a frame
for (const t of ['what is on my screen?', '[time: 2026-11-30 10:00 local] what is on my screen?', '[INTERRUPTED] The user interrupted', '[CONTEXT] You generated speech']) assert.equal(turnTakesFrame(t), true, t)
for (const t of ['[MEETING — x]: hi', '[SYSTEM note] x', '[NOTIFICATION] x', '[EMERGENCY STOP] x']) assert.equal(turnTakesFrame(t), false, t)

// no share: no image
assert.equal(await latestScreenImage(), null)
stopScreenCapture()
console.log('screen-frame ok')

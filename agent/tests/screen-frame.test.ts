import assert from 'node:assert/strict'
import { TrackKind, TrackSource } from '@livekit/rtc-node'
import { fitWithin, isScreenShareVideo, latestScreenImage, stopScreenCapture } from '../src/screen-frame.js'
import { cleanTurnText, steersTurn } from '../src/content/transcript-sanitizer.js'
import { getInterruptedNote, getSuppressedNote, getNoiseCancelNote } from '../src/prompts.js'

assert.deepEqual(fitWithin(1920, 1080), { width: 1280, height: 720 })
assert.deepEqual(fitWithin(800, 600), { width: 800, height: 600 })
assert.deepEqual(fitWithin(1000, 3000), { width: 427, height: 1280 })

assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_VIDEO }, { source: TrackSource.SOURCE_SCREENSHARE }), true)
assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_VIDEO }, { source: TrackSource.SOURCE_CAMERA }), false)
assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_AUDIO }, { source: TrackSource.SOURCE_SCREENSHARE }), false)

// The frame rule (ClaudeLLM.screenFrameFor): only a turn with the user's own words takes a frame.
const ask = 'what is on my screen?'
const takesFrame = (t: string) => steersTurn(t) && cleanTurnText(t) !== null
for (const t of [ask, `[time: 2026-11-30 10:00 local] ${ask}`, '[time: 2026-11-30 10:00 local] [SYSTEM design] fix login',
  getInterruptedNote({ spokenText: 'Sure, so', userText: ask, liveSubagents: [] }), getSuppressedNote(ask, 'Sure')]) assert.equal(takesFrame(t), true, t)
for (const t of ['[MEETING — x]: hi', '[SYSTEM] x', getNoiseCancelNote(true), '[NOTIFICATION] x', '[EMERGENCY STOP] x',
  '[time: 2026-11-30 10:00 local] [liked] "x"', '[time: 2026-11-30 10:00 local] [welcome-back] x']) assert.equal(takesFrame(t), false, t)

// no share: no image
assert.equal(await latestScreenImage(), null)
stopScreenCapture()
console.log('screen-frame ok')

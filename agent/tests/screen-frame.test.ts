import assert from 'node:assert/strict'
import { TrackKind, TrackSource } from '@livekit/rtc-node'
import { fitWithin, isScreenShareVideo, turnTakesFrame, screenShareLive, latestScreenImage, stopScreenCapture } from '../src/screen-frame.js'
import { getInterruptedNote, getSuppressedNote, getNoiseCancelNote, SCREEN_NO_FRAME_NOTE, getScreenFrameCapNote, SCREEN_UNCHANGED_NOTE } from '../src/prompts.js'
import { cleanTurnText } from '../src/content/transcript-sanitizer.js'

assert.deepEqual(fitWithin(1920, 1080), { width: 1280, height: 720 })
assert.deepEqual(fitWithin(800, 600), { width: 800, height: 600 })
assert.deepEqual(fitWithin(1000, 3000), { width: 427, height: 1280 })

assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_VIDEO }, { source: TrackSource.SOURCE_SCREENSHARE }), true)
assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_VIDEO }, { source: TrackSource.SOURCE_CAMERA }), false)
assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_AUDIO }, { source: TrackSource.SOURCE_SCREENSHARE }), false)

// The frame rule (ClaudeLLM.screenFrameFor): only a turn with the user's own words takes a frame.
const ask = 'what is on my screen?'
const takesFrame = turnTakesFrame
for (const t of [ask, `[time: 2026-11-30 10:00 local] ${ask}`, '[time: 2026-11-30 10:00 local] [SYSTEM design] fix login',
  getInterruptedNote({ spokenText: 'Sure, so', userText: ask, liveSubagents: [] }), getSuppressedNote(ask, 'Sure')]) assert.equal(takesFrame(t), true, t)
for (const t of ['[MEETING — x]: hi', '[SYSTEM] x', getNoiseCancelNote(true), '[NOTIFICATION] x', '[EMERGENCY STOP] x',
  '[time: 2026-11-30 10:00 local] [liked] "x"', '[time: 2026-11-30 10:00 local] [welcome-back] x']) assert.equal(takesFrame(t), false, t)

// the no-frame note is stripped from history like other reminders, never read back as the user's words
assert.equal(cleanTurnText(`${ask}\n${SCREEN_NO_FRAME_NOTE}`), ask)
for (const cap of ['share', 'session'] as const) assert.equal(cleanTurnText(`${ask}\n${getScreenFrameCapNote(cap)}`), ask)

assert.equal(cleanTurnText(`${ask}\n${SCREEN_UNCHANGED_NOTE}`), ask)

// no share: no image
assert.equal(await latestScreenImage(), null)
assert.equal(screenShareLive(), false)
stopScreenCapture()
console.log('screen-frame ok')

{
  const { trackLabel } = await import('../src/screen-frame.js')
  const { TrackKind, TrackSource } = await import('@livekit/rtc-node')
  assert.equal(trackLabel(TrackKind.KIND_VIDEO, TrackSource.SOURCE_SCREENSHARE), 'video/screen_share')
  assert.equal(trackLabel(TrackKind.KIND_AUDIO, TrackSource.SOURCE_MICROPHONE), 'audio/microphone')
}

import assert from 'node:assert/strict'
import { TrackKind, TrackSource } from '@livekit/rtc-node'
import { fitWithin, trackLabel, isScreenShareVideo, turnTakesFrame, latestScreenImage, screenShareActive, stopScreenCapture } from '../src/screen-frame.js'

assert.deepEqual(fitWithin(1920, 1080), { width: 1280, height: 720 })
assert.deepEqual(fitWithin(800, 600), { width: 800, height: 600 })
assert.deepEqual(fitWithin(1000, 3000), { width: 427, height: 1280 })

assert.equal(trackLabel(TrackKind.KIND_VIDEO, TrackSource.SOURCE_SCREENSHARE), 'kind=video(2) source=screen_share(3)')
assert.equal(trackLabel(undefined, undefined), 'kind=unknown source=unknown')

assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_VIDEO }, { source: TrackSource.SOURCE_SCREENSHARE }), true)
assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_VIDEO }, { source: TrackSource.SOURCE_CAMERA }), false)
assert.equal(isScreenShareVideo({ kind: TrackKind.KIND_AUDIO }, { source: TrackSource.SOURCE_SCREENSHARE }), false)

assert.equal(turnTakesFrame('what is on my screen?'), true)
for (const t of ['[MEETING — x]: hi', '[SYSTEM note] x', '[NOTIFICATION] x', '[EMERGENCY STOP] x']) assert.equal(turnTakesFrame(t), false)

// no share: no image, nothing active
assert.equal(screenShareActive(), false)
assert.equal(await latestScreenImage(), null)
stopScreenCapture()
console.log('screen-frame ok')

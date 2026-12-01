import assert from 'node:assert/strict'
import { transcriptRecent, INTERIM_QUIET_MS } from '../src/stale-turn.js'

assert.equal(transcriptRecent(0, 5000), false, 'no transcript yet')
assert.equal(transcriptRecent(1000, 1000 + INTERIM_QUIET_MS - 1), true, 'inside the window')
assert.equal(transcriptRecent(1000, 1000 + INTERIM_QUIET_MS), false, 'window over')
console.log('interim-quiet ok')

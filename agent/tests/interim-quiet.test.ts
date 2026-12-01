import assert from 'node:assert/strict'
import { transcriptRecent, interimStamp, INTERIM_QUIET_MS } from '../src/stale-turn.js'

assert.equal(interimStamp(500, true, 5, false, 9000), 0, 'a final clears the stamp')
assert.equal(interimStamp(500, false, 0, false, 9000), 500, 'an empty interim keeps the stamp')
assert.equal(interimStamp(500, false, 1, false, 9000), 9000, 'one word stamps while the agent is quiet')
assert.equal(interimStamp(500, false, 2, true, 9000), 500, '1-2 words while the agent speaks is echo: no stamp')
assert.equal(interimStamp(500, false, 3, true, 9000), 9000, '3 words stamp even while the agent speaks')

assert.equal(transcriptRecent(0, 5000), false, 'no transcript yet')
assert.equal(transcriptRecent(1000, 1000 + INTERIM_QUIET_MS - 1), true, 'inside the window')
assert.equal(transcriptRecent(1000, 1000 + INTERIM_QUIET_MS), false, 'window over')
console.log('interim-quiet ok')

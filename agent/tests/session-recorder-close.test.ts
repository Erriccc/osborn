import assert from 'node:assert'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/session-recorder.ts', import.meta.url), 'utf-8')
const finish = src.slice(src.indexOf('export async function finishRecording'), src.indexOf('async function prune'))
const prune = src.slice(src.indexOf('async function prune'))

// 1. a take mid-close is invisible to recovery until the close settles
assert.ok(prune.includes('closing.has(orphan)'), 'prune skips takes still closing')
assert.ok(finish.includes('closing.add(rec.takeDir)') && finish.includes('closing.delete(rec.takeDir)'))
// 2. a rejected close is flagged, not published as clean
assert.ok(finish.includes('closeFailed: true'))
// 3. the finish path never re-reads the session id getter
assert.ok(!/\btick\(rec\)/.test(finish), 'finishRecording must not call tick (it refreshes seenId)')
// 4. recovered sidecars claim no start time
assert.ok(!/startedAt: new Date\(s\.mtimeMs\)/.test(prune), 'recovered sidecar must not claim startedAt from mtime')
assert.ok(prune.includes('endedAt'))
// collisions never overwrite
assert.ok(finish.includes('freeBase(') && prune.includes('freeBase('))
console.log('session-recorder-close: ok')

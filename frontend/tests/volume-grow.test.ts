// Auto-grow plan for a Fly volume (#429): 85% full -> +10 GB, never past 100 GB.
// Run:  cd frontend && npx tsx tests/volume-grow.test.ts

import assert from 'node:assert/strict'
import { planVolumeGrow } from '../src/lib/volume-grow'

assert.deepEqual(planVolumeGrow(30, 85, 30), { grow: true, fromGb: 30, toGb: 40 })
assert.deepEqual(planVolumeGrow(30, 97, 30), { grow: true, fromGb: 30, toGb: 40 })
assert.deepEqual(planVolumeGrow(30, 84, 30), { grow: false, reason: 'below_threshold' })
assert.deepEqual(planVolumeGrow(95, 90, 95), { grow: true, fromGb: 95, toGb: 100 })
assert.deepEqual(planVolumeGrow(100, 99, 100), { grow: false, reason: 'at_ceiling' })
assert.deepEqual(planVolumeGrow(120, 99, 120), { grow: false, reason: 'at_ceiling' })
assert.deepEqual(planVolumeGrow(undefined, 90, 29.4), { grow: false, reason: 'unknown_size' })
assert.deepEqual(planVolumeGrow(0, 90, 29.4), { grow: false, reason: 'unknown_size' })
assert.deepEqual(planVolumeGrow(30, null, 30), { grow: false, reason: 'below_threshold' })
assert.deepEqual(planVolumeGrow(30, NaN, 30), { grow: false, reason: 'below_threshold' })
// The last extension has not reached the filesystem yet: no second grow on a stale reading.
assert.deepEqual(planVolumeGrow(40, 95, 29.4), { grow: false, reason: 'pending_resize' })
assert.deepEqual(planVolumeGrow(40, 95, null), { grow: false, reason: 'pending_resize' })
assert.deepEqual(planVolumeGrow(40, 95, 39.2), { grow: true, fromGb: 40, toGb: 50 })
// At large sizes a 10 GB step not yet in the filesystem is still pending (80 GB filesystem, 90 GB volume).
assert.deepEqual(planVolumeGrow(90, 95, 74.5), { grow: false, reason: 'pending_resize' })
assert.deepEqual(planVolumeGrow(90, 95, 83.5), { grow: true, fromGb: 90, toGb: 100 })

console.log('volume-grow: ok')

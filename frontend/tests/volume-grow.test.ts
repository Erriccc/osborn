// Auto-grow plan for a Fly volume (#429): 85% full -> +10 GB, never past 100 GB.
// Run:  cd frontend && npx tsx tests/volume-grow.test.ts

import assert from 'node:assert/strict'
import { planVolumeGrow, GROW_CEILING_GB } from '../src/lib/volume-grow'

assert.deepEqual(planVolumeGrow(30, 85), { grow: true, fromGb: 30, toGb: 40 })
assert.deepEqual(planVolumeGrow(30, 97), { grow: true, fromGb: 30, toGb: 40 })
assert.deepEqual(planVolumeGrow(30, 84), { grow: false, reason: 'below_threshold' })
assert.deepEqual(planVolumeGrow(95, 90), { grow: true, fromGb: 95, toGb: GROW_CEILING_GB })
assert.deepEqual(planVolumeGrow(100, 99), { grow: false, reason: 'at_ceiling' })
assert.deepEqual(planVolumeGrow(120, 99), { grow: false, reason: 'at_ceiling' })
assert.deepEqual(planVolumeGrow(undefined, 90), { grow: false, reason: 'unknown_size' })
assert.deepEqual(planVolumeGrow(0, 90), { grow: false, reason: 'unknown_size' })
assert.deepEqual(planVolumeGrow(30, null), { grow: false, reason: 'below_threshold' })
assert.deepEqual(planVolumeGrow(30, NaN), { grow: false, reason: 'below_threshold' })

console.log('volume-grow: ok')

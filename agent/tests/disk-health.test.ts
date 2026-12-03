// Disk health unit tests. Run: npx tsx agent/tests/disk-health.test.ts
import assert from 'node:assert/strict'
import { readDiskHealth } from '../src/disk-health.js'

const bsize = 4096
const blocksFor = (gb: number) => Math.round((gb * 1024 ** 3) / bsize)
const stat = (totalGb: number, usedGb: number) => ({
  blocks: blocksFor(totalGb), bfree: blocksFor(totalGb - usedGb), bavail: blocksFor(totalGb - usedGb), bsize,
})
const at = (s: { blocks: number; bfree: number; bavail: number; bsize: number }) => readDiskHealth('/w', (() => s) as any)!

const ok = at(stat(50, 20))
assert.equal(ok.pct, 40); assert.equal(ok.level, 'ok'); assert.equal(ok.freeGb, 30)
assert.equal(at(stat(50, 40)).level, 'warn')
assert.equal(at(stat(50, 45)).level, 'critical')
assert.equal(at({ blocks: 0, bfree: 0, bavail: 0, bsize }).pct, 0)
// Every block free but none available to this process (all reserved): no NaN.
assert.equal(at({ blocks: 10, bfree: 10, bavail: 0, bsize }).pct, 0)

assert.equal(readDiskHealth('/nope', (() => { throw new Error('x') }) as any), null)
console.log('disk-health: ok')

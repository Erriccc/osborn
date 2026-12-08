// scripts/flip-check.ts (#1010): a commit that re-adds what an earlier commit of the same PR removed is a flip.
import assert from 'node:assert/strict'
import { flipsInPr, type Commit } from '../../scripts/flip-check.js'

const c = (sha: string, subject: string, added: string[], removed: string[]): Commit => ({ sha, subject, added, removed })
const FAIL = '  if (verdict === "UNSURE") return { ok: false, reason: "unsure" }'
const COULD = '  if (verdict === "UNSURE") return { ok: null, reason: "could not run" }'

// The #989 pattern: FAIL -> could-not-run -> FAIL again.
const flips = flipsInPr([
  c('1'.repeat(40), 'Judge UNSURE fails closed', [FAIL], []),
  c('2'.repeat(40), 'Judge UNSURE counts as could-not-run', [COULD], [FAIL]),
  c('3'.repeat(40), 'Judge UNSURE counts as FAIL again', [FAIL], [COULD]),
])
assert.equal(flips.length, 1)
assert.equal(flips[0].sha, '3'.repeat(40))
assert.match(flips[0].why, /re-adds 1 line\(s\) removed by 22222222/)

// A subject alone is enough; plain progress and trivial lines are not flips.
assert.equal(flipsInPr([c('a', 'Revert the cache', [], []), c('b', 'Add x', ['const x = computeTheThing(input)'], [])]).length, 1)
assert.deepEqual(flipsInPr([c('a', 'x', [], ['}', '  // note', 'return']), c('b', 'y', ['}', '  // note', 'return'], [])]), [])
assert.deepEqual(flipsInPr([c('a', 'Add a', ['const a = computeTheThing(input)'], []), c('b', 'Add b', ['const b = otherThing(input, 2)'], [])]), [])
// Two shorter lines count; one short line does not.
const [s1, s2] = ['const alpha = compute(1)', 'const beta = compute(2)']
assert.equal(flipsInPr([c('a', 'm', [], [s1, s2]), c('b', 'n', [s1, s2], [])]).length, 1)
assert.equal(flipsInPr([c('a', 'm', [], [s1]), c('b', 'n', [s1], [])]).length, 0)
console.log('flip-check: ok')

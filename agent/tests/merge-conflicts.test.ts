import assert from 'node:assert/strict'
import { planMergeMain, orderAfter } from '../../scripts/merge-loop.js'
import { mergeOrder } from '../../scripts/issue-sweep.js'

const sha = (c: string) => c.repeat(40)
const empty = { main: '', sent: {}, renumbered: {} }
const pr = (number: number, over: any = {}) => ({ number, agent: true, headSha: sha('a'), conflict: true, busy: false, ...over })

// One merge-main per conflicting agent PR; none for clean, non-agent, busy.
const m1 = planMergeMain({ prs: [pr(1), pr(2, { conflict: false }), pr(3, { agent: false })], order: [1, 2, 3], mainSha: sha('m'), marker: empty })
assert.deepEqual(m1.actions.map((x) => x.pr), [1])
assert.deepEqual(planMergeMain({ prs: [pr(1, { busy: true })], order: [1], mainSha: sha('m'), marker: empty }).actions, [], 'never when its run is in flight')

// Same head, later main window: no second dispatch.
const m2 = planMergeMain({ prs: [pr(1)], order: [1], mainSha: sha('n'), marker: m1.marker })
assert.deepEqual(m2.actions, [], 'same head SHA is not dispatched again in a later main window')
// Same window repeated: still none.
assert.deepEqual(planMergeMain({ prs: [pr(1)], order: [1], mainSha: sha('m'), marker: m1.marker }).actions, [])
// A new head (the agent pushed, still conflicts) may be dispatched again.
const m3 = planMergeMain({ prs: [pr(1, { headSha: sha('b') })], order: [1], mainSha: sha('n'), marker: m1.marker })
assert.deepEqual(m3.actions.map((x) => x.pr), [1])

// Each sweep gives exactly one action even with several conflicting PRs.
const two = planMergeMain({ prs: [pr(5), pr(4)], order: [4, 5], mainSha: sha('m'), marker: empty })
assert.equal(two.actions.length, 1)
assert.equal(two.actions[0].pr, 4)

// A PR whose remaining diff is empty is not dispatched.
const emptyDiff = planMergeMain({ prs: [pr(1, { emptyDiff: true, changedFiles: 0, files: [] } as any)], order: [1], mainSha: sha('m'), marker: empty })
assert.deepEqual(emptyDiff.actions, [], 'empty remaining diff is not dispatched')

// mergeOrder: same files in sequence, conflicting PRs after the PR they overlap, order changes with new overlap.
const created = { 7: '2026-12-01T00:00:00Z', 8: '2026-12-02T00:00:00Z', 9: '2026-12-03T00:00:00Z' }
const mk = (number: number) => ({ number, title: `t${number}`, body: '', draft: false, created_at: (created as any)[number], head: { ref: `auto/${number}-x`, sha: `s${number}`, repo: { full_name: 'o/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } }, user: { login: 'osborn-voice-native[bot]' } })
const ok: any = Object.fromEntries([7, 8, 9].map((n) => [`s${n}`, { x: 'pass', 'agent-review': 'pass' }]))
const nums = (after: any) => mergeOrder({ openPrs: [mk(9), mk(8), mk(7)], checks: ok, after }).map((e) => e.number)
const a1 = orderAfter({ 7: ['a.ts'], 8: ['a.ts'], 9: ['z.ts'] }, created)
assert.deepEqual(a1, { 8: [7] })
const o1 = nums(a1)
assert.ok(o1.indexOf(8) > o1.indexOf(7), 'overlapping PR after the one it overlaps')
const a2 = orderAfter({ 7: ['a.ts'], 8: ['a.ts'], 9: ['a.ts'] }, created)
const o2 = nums(a2)
assert.ok(o2.indexOf(7) < o2.indexOf(8) && o2.indexOf(8) < o2.indexOf(9), 'chain: 7, 8, 9')
// (An order change after a new overlap is asserted in merge-loop.test.ts, where the fixture makes it differ.)

console.log('merge-conflicts ok')

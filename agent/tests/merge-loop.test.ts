import assert from 'node:assert/strict'
import { fullyGreen, planReady, planMergeMain, readMergeMainMarker, mergeMainMarker, migrationClashes, planRenumber, orderAfter } from '../../scripts/merge-loop.js'
import { mergeOrder, renderLedger } from '../../scripts/issue-sweep.js'

const sha = (c: string) => c.repeat(40)
const run = (name: string, conclusion = 'success', status = 'completed') => ({ id: Math.random(), name, status, conclusion })
const status = (context: string, state: string, description = '') => ({ context, state, description })
const green = [run('typecheck'), run('agent-tests')]
const review = status('agent-review', 'success', 'reviewed')
const facts = (over: any = {}) => ({ number: 1, draft: true, agent: true, sameRepo: true, baseRef: 'main', headSha: sha('a'), conflict: false, behindBy: 0, checkRuns: green, statuses: [review], ...over })

// Ready flip: fully green only.
assert.equal(fullyGreen(green, [review]), true)
assert.equal(fullyGreen(green, [review, status('ci/other', 'failure')]), false, 'a failing commit status is not green')
assert.equal(fullyGreen(green, [review, status('ci/other', 'pending')]), false, 'a pending commit status is not green')
assert.equal(fullyGreen([...green, run('lint', 'failure')], [review]), false, 'a failing check run is not green')
assert.equal(fullyGreen([...green, run('lint', 'success', 'in_progress')], [review]), false, 'a running check is not green')
assert.equal(fullyGreen(green, []), false, 'no agent-review verdict is not green')
assert.equal(fullyGreen(green, [status('agent-review', 'success', 'not an agent PR')]), false)
assert.equal(fullyGreen(green, [status('agent-review', 'success', '2 non-blocking finding(s)')]), false, 'a pass with notes keeps the PR a draft')
assert.equal(fullyGreen([...green, run('agent-review', 'success')], [status('agent-review', 'success', '1 non-blocking finding(s)')]), false, 'the status wins over a check run')
assert.equal(fullyGreen([run('typecheck', 'failure'), { ...run('typecheck'), id: Infinity }], [review]), true, 'the newest run of a name counts')
assert.deepEqual(planReady([facts()]), [{ pr: 1, sha: sha('a') }], 'a fully green draft is marked ready')
assert.deepEqual(planReady([facts({ statuses: [review, status('ci/other', 'error')] })]), [], 'green runs with a failing status are NOT marked ready')
assert.deepEqual(planReady([facts({ behindBy: 2 })]), [], 'behind main')
assert.deepEqual(planReady([facts({ conflict: true })]), [])
assert.deepEqual(planReady([facts({ conflict: null })]), [], 'mergeability still computing')
assert.deepEqual(planReady([facts({ draft: false })]), [], 'already ready')
assert.deepEqual(planReady([facts({ baseRef: 'auto/9-x' })]), [], 'stacked on another branch')
assert.deepEqual(planReady([facts({ sameRepo: false })]), [])

// Merge main after a merge: one dispatch per PR per window, one PR at a time, in merge order.
const c = (number: number, conflict: boolean | null = true, busy = false) => ({ number, agent: true, headSha: sha('b'), conflict, busy })
const empty = readMergeMainMarker('')
const w1 = planMergeMain({ prs: [c(5), c(3), c(4, false)], order: [3, 5, 4], mainSha: sha('1'), marker: empty })
assert.deepEqual(w1.actions, [{ action: 'merge-main', pr: 3, sha: sha('b'), attempt: 1 }], 'the first conflicting PR in merge order only')
const again = planMergeMain({ prs: [c(5), c(3), c(4, false)], order: [3, 5, 4], mainSha: sha('1'), marker: w1.marker })
assert.deepEqual(again.actions, [], 'one dispatch per window: #3 was sent, #5 waits while it still conflicts')
const resolved = planMergeMain({ prs: [c(5), c(3, false)], order: [3, 5], mainSha: sha('1'), marker: w1.marker })
assert.deepEqual(resolved.actions.map((a) => a.pr), [5], 'once the first is clean, the next one goes, in the same window')
const w2 = planMergeMain({ prs: [c(5), c(3)], order: [3, 5], mainSha: sha('2'), marker: w1.marker })
assert.deepEqual(w2.actions.map((a) => a.pr), [3], 'a new merge opens a new window, so a PR still conflicting is sent once more')
assert.deepEqual(planMergeMain({ prs: [c(3, null)], order: [3], mainSha: sha('1'), marker: empty }).actions, [], 'mergeability unknown')
assert.deepEqual(planMergeMain({ prs: [c(3, true, true)], order: [3], mainSha: sha('1'), marker: empty }).actions, [], 'a live run is left alone')
assert.deepEqual(planMergeMain({ prs: [c(3)], order: [3], mainSha: sha('1'), marker: empty, skip: new Set([3]) }).actions, [], 'the stale pass already acts on it')
assert.deepEqual(planMergeMain({ prs: [c(3)], order: [3], mainSha: sha('1'), marker: empty, act: false }).actions, [])
assert.deepEqual(readMergeMainMarker(mergeMainMarker(w1.marker)), w1.marker, 'the marker round-trips through the ledger body')

// Migration numbers.
const mig = (n: string) => `frontend/supabase/migrations/${n}_x.sql`
const cl = migrationClashes({ files: { 940: [mig('028'), 'a.ts'], 950: [mig('030')], 960: [mig('030')] }, mainNumbers: [27, 28, 29], order: [950, 940, 960] })
assert.deepEqual(cl, [{ pr: 940, number: 28, renumberTo: 31 }, { pr: 960, number: 30, renumberTo: 32 }], 'main\'s number and an earlier PR\'s number are clashes; renumbers do not collide')
assert.deepEqual(migrationClashes({ files: { 1: [mig('030')] }, mainNumbers: [29], order: [1] }), [])
const rn = planRenumber({ clashes: cl, heads: { 940: sha('c'), 960: sha('d') }, marker: empty })
assert.deepEqual(rn.actions.map((a) => [a.pr, a.attempt]), [[940, 31], [960, 32]])
assert.deepEqual(planRenumber({ clashes: cl, heads: { 940: sha('c'), 960: sha('d') }, marker: rn.marker }).actions, [], 'one renumber per head')

// Ordering: a PR sharing a file merges after the older one; the ledger shows why.
const created = { 7: '2026-12-01T00:00:00Z', 8: '2026-12-02T00:00:00Z', 9: '2026-12-03T00:00:00Z' }
const after = orderAfter({ 7: ['a.ts', 'package-lock.json'], 8: ['a.ts'], 9: ['package-lock.json', 'z.ts'] }, created)
assert.deepEqual(after, { 8: [7] }, 'lockfiles are noise; the older PR goes first')
const pr = (number: number, createdAt: string) => ({ number, title: `t${number}`, body: '', draft: false, created_at: createdAt, head: { ref: `auto/${number}-x`, sha: `s${number}`, repo: { full_name: 'o/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } }, user: { login: 'osborn-voice-native[bot]' } })
const ok = { 's7': { x: 'pass', 'agent-review': 'pass' }, 's8': { x: 'pass', 'agent-review': 'pass' } }
const order = mergeOrder({ openPrs: [pr(8, created[8]), pr(7, created[7])], checks: ok as any, after })
assert.deepEqual(order.map((e) => e.number), [7, 8])
assert.match(order[1].why, /after #7 \(same files\)/)
assert.match(renderLedger({ waiting: [], order, leftovers: [] }, [], 'https://github.com/o/r', new Date()), /Why here: .*after #7/)
console.log('merge-loop ok')

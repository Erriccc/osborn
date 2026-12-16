import assert from 'node:assert/strict'
import { MERGE_MAIN_HOLD_MS, planMergeMain, readMergeMainMarker, mergeMainMarker, migrationClashes, planRenumber, orderAfter, addedMigrations } from '../../scripts/merge-loop.js'
import { mergeOrder, renderLedger, staleActionLines } from '../../scripts/issue-sweep.js'
import { fromNode, prFactsQuery, restFiles } from '../../scripts/gh-batch.js'

const sha = (c: string) => c.repeat(40)

// Merge main into a conflicting agent PR: one dispatch per PR head, one PR per pass, in merge order.
const c = (number: number, o: any = {}) => ({ number, agent: true, headSha: sha('b'), conflict: true, live: false, human: false, ...o })
const empty = readMergeMainMarker('')
{
  const upper = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01'
  assert.deepEqual(readMergeMainMarker(mergeMainMarker({ sent: { '5': upper }, renumbered: { '6': upper } })),
    { sent: { '5': upper.toLowerCase() }, renumbered: { '6': upper.toLowerCase() }, retried: {}, frozen: {} }, 'an uppercase head sha is kept, lowercased')
}
assert.deepEqual(empty, { sent: {}, renumbered: {}, retried: {}, frozen: {} })
const p1 = planMergeMain({ prs: [c(5), c(3), c(4, { conflict: false })], order: [3, 5, 4], marker: empty })
assert.deepEqual(p1.actions, [{ action: 'merge-main', pr: 3, sha: sha('b'), attempt: 1 }], 'the first conflicting PR in merge order only')
assert.deepEqual(p1.marker.sent, { 3: sha('b') }, 'the head it was sent at is recorded')
// #3's run is in flight: nobody else goes, so the runs follow the merge order.
assert.deepEqual(planMergeMain({ prs: [c(5), c(3, { live: true })], order: [3, 5], marker: p1.marker }).actions, [], 'held while the sent PR still has its run in flight')
// A sent PR the sweep did not read this pass (past the read cap) still holds the queue while its run is live, and is never recorded or targeted itself.
assert.deepEqual(planMergeMain({ prs: [c(5), c(3, { live: true, unread: true })], order: [3, 5], marker: p1.marker }).actions, [], 'an unread sent PR with a live run holds the queue')
assert.deepEqual(planMergeMain({ prs: [c(3, { unread: true })], order: [3], marker: empty }).actions, [], 'an unread PR is not targeted')
assert.deepEqual(planMergeMain({ prs: [c(3, { unread: true, human: true })], order: [3], marker: empty }).marker.sent, {}, 'an unread PR is not recorded')
// #3's run ended and it still conflicts at the same head: it is not sent again, and the hold is released for #5.
const p2 = planMergeMain({ prs: [c(5), c(3)], order: [3, 5], marker: p1.marker })
assert.deepEqual(p2.actions.map((a) => a.pr), [5], 'once its run completed, the next PR goes')
assert.deepEqual(planMergeMain({ prs: [c(5), c(3)], order: [3, 5], marker: p2.marker }).actions, [], 'no PR is sent twice at the same head')
// A dirty PR gets one merge-main, then none at the same head, however often the sweep runs; a new head may be sent once more.
{
  let m = empty
  const sent: number[] = []
  for (let i = 0; i < 4; i++) { const r = planMergeMain({ prs: [c(9)], order: [9], marker: m }); sent.push(...r.actions.map((a) => a.pr)); m = r.marker }
  assert.deepEqual(sent, [9], 'one merge-main for one head across sweeps')
  assert.deepEqual(readMergeMainMarker(mergeMainMarker(m)), m, 'the marker round-trips through the ledger body')
  assert.deepEqual(planMergeMain({ prs: [c(9, { headSha: sha('e') })], order: [9], marker: m }).actions.map((a) => a.sha), [sha('e')], 'a pushed head that still conflicts is sent once more')
}
assert.deepEqual(planMergeMain({ prs: [c(3, { conflict: null })], order: [3], marker: empty }).actions, [], 'mergeability unknown')
assert.deepEqual(planMergeMain({ prs: [c(3, { live: true })], order: [3], marker: empty }).actions, [], 'a live run is left alone')
assert.deepEqual(planMergeMain({ prs: [c(3, { live: true }), c(4)], order: [3, 4], marker: empty }).actions.map((a) => a.pr), [4], 'a busy PR never sent by the loop holds nobody')
assert.deepEqual(planMergeMain({ prs: [c(5), c(3, { human: true })], order: [3, 5], marker: p1.marker }).actions.map((a) => a.pr), [5], 'a human-touched PR is left alone and holds nobody')
const ht = planMergeMain({ prs: [c(3, { human: true })], order: [3], marker: empty })
assert.deepEqual(ht.actions, [], 'a human-touched PR is not sent')
assert.equal(ht.marker.sent[3], sha('b'), 'a human-touched head is recorded, so the PR is not re-read every pass')
assert.deepEqual(ht.frozen, [3], 'a human-touched conflicting PR is listed as frozen')
assert.deepEqual(planMergeMain({ prs: [c(3, { human: true, unread: true })], order: [3], marker: ht.marker }).frozen, [3], 'it stays listed on a pass that did not read it')
assert.deepEqual(planMergeMain({ prs: [c(3, { human: true, headSha: sha('c'), unread: true })], order: [3], marker: ht.marker }).frozen, [], 'a new head drops it until read')
assert.deepEqual(planMergeMain({ prs: [c(3, { conflict: false })], order: [3], marker: ht.marker }).frozen, [], 'resolved: no longer listed')
assert.deepEqual(planMergeMain({ prs: [c(3)], order: [3], marker: empty }).frozen, [], 'a PR the loop sends is not frozen')
assert.equal(planMergeMain({ prs: [c(3, { human: true, headSha: sha('c') })], order: [3], marker: ht.marker }).marker.sent[3], sha('c'), 'a new head is recorded again')
assert.equal(planMergeMain({ prs: [c(3, { human: true, live: true })], order: [3], marker: empty }).marker.sent[3], undefined, 'a PR with a live run is not recorded')
assert.deepEqual(planMergeMain({ prs: [c(3, { human: true }), c(4)], order: [3, 4], marker: planMergeMain({ prs: [c(3)], order: [3], marker: empty }).marker }).actions.map((a) => a.pr), [4], 'a sent, human-touched PR with no live run holds nobody')
assert.deepEqual(planMergeMain({ prs: [c(3)], order: [3], marker: empty, skip: new Set([3]) }).actions, [], 'the stale pass already acts on it')
assert.deepEqual(planMergeMain({ prs: [c(3, { agent: false })], order: [3], marker: empty }).actions, [], 'agent PRs only')
const off = planMergeMain({ prs: [c(3)], order: [3], marker: p1.marker, act: false })
assert.deepEqual(off, { actions: [], marker: p1.marker, frozen: [], stuck: [] }, 'act=false plans nothing and keeps the marker')
// A sent PR whose run stays live past the time-box stops holding the queue and is reported as stuck (#1104).
{
  const t0 = 1_000_000_000_000
  const sent = planMergeMain({ prs: [c(3), c(5)], order: [3, 5], marker: empty, now: t0 })
  assert.deepEqual(sent.marker.at, { 3: t0 }, 'the dispatch time is recorded')
  const prs = [c(3, { live: true }), c(5)]
  const early = planMergeMain({ prs, order: [3, 5], marker: sent.marker, now: t0 + MERGE_MAIN_HOLD_MS - 1 })
  assert.deepEqual([early.actions, early.stuck], [[], []], 'inside the time-box the run holds the queue')
  const late = planMergeMain({ prs, order: [3, 5], marker: sent.marker, now: t0 + MERGE_MAIN_HOLD_MS + 1 })
  assert.deepEqual(late.actions.map((a) => a.pr), [5], 'past the time-box the next PR goes')
  assert.deepEqual(late.stuck, [3], 'the stuck PR is reported')
  // A marker with no time starts its clock when the run is first seen live.
  const old = planMergeMain({ prs, order: [3, 5], marker: { sent: { 3: sha('b') }, renumbered: {}, retried: {}, frozen: {} }, now: t0 })
  assert.deepEqual([old.actions, old.stuck, old.marker.at], [[], [], { 3: t0 }], 'an old marker holds, and is stamped')
  assert.deepEqual(readMergeMainMarker(mergeMainMarker(late.marker)), late.marker, 'times round-trip through the ledger body')
  assert.match(renderLedger({ waiting: [], leftovers: [], mergeStuck: [3] }, [], 'https://x'), /Merge-main stuck.*#3/, 'the ledger lists it')
}
assert.deepEqual(Object.keys(planMergeMain({ prs: [c(5)], order: [5], marker: p2.marker }).marker.sent), ['5'], 'closed PRs drop out of the marker')


// Migration numbers: only added files (and renames that changed the number) count.
const mig = (n: string) => `frontend/supabase/migrations/${n}_x.sql`
assert.deepEqual(addedMigrations([
  { path: mig('030'), status: 'added' }, { path: mig('028'), status: 'modified' }, { path: mig('031'), status: 'renamed', previous: mig('029') },
  { path: 'frontend/supabase/migrations/032_y.sql', status: 'renamed', previous: mig('032') }, { path: mig('033'), status: 'renamed' }, { path: 'a.ts', status: 'added' },
]), [mig('030'), mig('031')], 'a modified migration, a same-number rename and a rename with no known old path are not added')
const cl = migrationClashes({ files: { 940: [mig('028')], 950: [mig('030')], 960: [mig('030')] }, mainNumbers: [27, 28, 29], order: [950, 940, 960] })
assert.deepEqual(cl, [{ pr: 940, number: 28, renumberTo: 31 }, { pr: 960, number: 30, renumberTo: 32 }], 'main\'s number and an earlier PR\'s number are clashes; renumbers do not collide')
assert.deepEqual(migrationClashes({ files: { 1: [mig('030')] }, mainNumbers: [29], order: [1] }), [])
const rp = (number: number, o: any = {}) => ({ number, agent: true, headSha: sha(String(number % 10)), live: false, human: false, ...o })
const rn = planRenumber({ clashes: cl, prs: [rp(940), rp(960)], marker: empty })
assert.deepEqual(rn.actions.map((a) => [a.pr, a.attempt]), [[940, 31]], 'one renumber per pass, first in merge order')
const rn2 = planRenumber({ clashes: cl, prs: [rp(940), rp(960)], marker: rn.marker })
assert.deepEqual(rn2.actions.map((a) => [a.pr, a.attempt]), [[960, 32]], 'the next pass takes the next PR')
assert.deepEqual(planRenumber({ clashes: cl, prs: [rp(940), rp(960)], marker: rn2.marker }).actions, [], 'one renumber per head')
assert.deepEqual(planRenumber({ clashes: cl, prs: [rp(940, { agent: false }), rp(960)], marker: empty }).actions.map((a) => a.pr), [960], 'an owner PR only takes its number, it is never dispatched')
assert.deepEqual(planRenumber({ clashes: cl, prs: [rp(940, { live: true }), rp(960)], marker: empty }).actions.map((a) => a.pr), [960], 'a PR with a live run is left')
assert.deepEqual(planRenumber({ clashes: cl, prs: [rp(940), rp(960)], marker: empty, skip: new Set([960]) }).actions.map((a) => a.pr), [940], 'one dispatch per PR per pass')
assert.deepEqual(rn.marker.sent, {}, 'renumbers keep merge-main sends apart')
assert.equal(staleActionLines([...p1.actions, ...rn.actions]), `merge-main 3 ${sha('b')} 1\nrenumber 940 ${sha('0')} 31`)

// Files from the one GraphQL read: REST status words; a node listing fewer files than changedFiles is unread (null).
assert.ok(prFactsQuery([7]).includes('files(first:100){nodes{path changeType}}'))
const node = (files: any, changedFiles?: number) => ({ number: 7, state: 'OPEN', merged: false, mergeable: 'CONFLICTING', headRefOid: sha('a'), changedFiles, files })
assert.deepEqual(fromNode(node({ nodes: [{ path: 'a.ts', changeType: 'ADDED' }, { path: 'b.ts', changeType: 'RENAMED' }] }, 2)).files, [{ path: 'a.ts', status: 'added' }, { path: 'b.ts', status: 'renamed' }])
assert.deepEqual(fromNode(node({ nodes: [] }, 0)).files, [], 'no changed file left')
assert.equal(fromNode(node({ nodes: [{ path: 'a.ts', changeType: 'MODIFIED' }] }, 120)).files, null, 'more than 100 files: read them through REST')
assert.equal(fromNode(node(undefined)).files, null)
assert.deepEqual(restFiles([{ filename: mig('031'), status: 'renamed', previous_filename: mig('029') }]), [{ path: mig('031'), status: 'renamed', previous: mig('029') }])

// Ordering: a PR sharing a file merges after the older one, inside its group; the ledger shows why.
const created = { 7: '2026-12-01T00:00:00Z', 8: '2026-12-02T00:00:00Z', 9: '2026-12-03T00:00:00Z' }
const after = orderAfter({ 7: ['a.ts', 'package-lock.json', 'CLAUDE.md'], 8: ['a.ts', 'CLAUDE.md'], 9: ['package-lock.json', 'z.ts', 'CLAUDE.md', 'docs/issue-flow.md'] }, created)
assert.deepEqual(after, { 8: [7] }, 'lockfiles, CLAUDE.md and docs are noise; the older PR goes first')
assert.deepEqual(orderAfter({ 1: ['agent/package.json', 'docs/x.md'], 2: ['agent/package.json', 'docs/x.md'] }, { 1: created[7], 2: created[8] }), {}, 'package.json and docs are noise')
assert.deepEqual(orderAfter({ 1: ['agent/src/docs.ts'], 2: ['agent/src/docs.ts'] }, { 1: created[7], 2: created[8] }), { 2: [1] }, 'a source file named docs is not noise')
const pr = (number: number, createdAt: string, o: any = {}) => ({ number, title: `t${number}`, body: '', draft: false, created_at: createdAt, head: { ref: `auto/${number}-x`, sha: `s${number}`, repo: { full_name: 'o/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } }, user: { login: 'osborn-voice-native[bot]' }, ...o })
const ok = { 's7': { x: 'pass', 'agent-review': 'pass' }, 's8': { x: 'pass', 'agent-review': 'pass' }, 's9': { x: 'pass', 'agent-review': 'pass' } }
const order = mergeOrder({ openPrs: [pr(8, created[8]), pr(7, created[7])], checks: ok as any, after })
assert.deepEqual(order.map((e) => e.number), [7, 8])
assert.match(order[1].why, /after #7 \(same files\)/)
assert.match(renderLedger({ waiting: [], order, leftovers: [] }, [], 'https://github.com/o/r', new Date()), /Why here: .*after #7/)
// Shared files do not gate across groups: a ready PR is not held behind an older one whose CI is still running.
{
  const running = { ...ok, s7: { x: 'pending' } }
  const o = mergeOrder({ openPrs: [pr(8, created[8]), pr(7, created[7])], checks: running as any, after })
  assert.deepEqual(o.map((e) => [e.number, e.mark]), [[8, 'ready'], [7, 'not ready: CI running']], 'ready first is kept')
  assert.doesNotMatch(o[0].why, /same files/, 'no "after" reason where it did not apply')
}
// A conflicting PR goes after the PRs it shares files with, whatever their group, and its reason says so.
{
  const red = { ...ok, s7: { x: 'fail' } }
  const o = mergeOrder({ openPrs: [pr(8, created[8]), pr(7, created[7]), pr(9, created[9])], checks: red as any, after, conflicts: new Set([8]) })
  assert.deepEqual(o.map((e) => [e.number, e.group]), [[9, 0], [7, 2], [8, 1]], 'the conflicting PR waits for the red PR it overlaps')
  assert.equal(o[2].mark, 'not ready: conflicts with main')
  assert.match(o[2].why, /after #7 \(same files; it conflicts with main, so it waits for them\)/)
  assert.deepEqual(mergeOrder({ openPrs: [pr(8, created[8]), pr(7, created[7])], checks: red as any, after }).map((e) => e.number), [8, 7], 'not conflicting: the group decides')
}
// Derived each sweep: an overlap that appears among the open PRs changes the order.
{
  const prs = [pr(20, '2026-12-01T00:00:00Z'), pr(21, '2026-12-02T00:00:00Z')]
  const cr = { 20: '2026-12-01T00:00:00Z', 21: '2026-12-02T00:00:00Z' }
  const checks = { s20: ok.s7, s21: ok.s7 } as any
  const closing = new Map([[21, [60, 61]]])
  const before = mergeOrder({ openPrs: prs, checks, closing, after: orderAfter({ 20: ['x.ts'], 21: ['y.ts'] }, cr) }).map((e) => e.number)
  const later = mergeOrder({ openPrs: prs, checks, closing, after: orderAfter({ 20: ['x.ts'], 21: ['x.ts', 'y.ts'] }, cr) }).map((e) => e.number)
  assert.deepEqual(before, [21, 20], 'no overlap: the PR that closes more goes first')
  assert.deepEqual(later, [20, 21], 'once #21 touches a file #20 touches, it goes after the older #20')
}
console.log('merge-loop ok')

// The ready flip lives in the five-minute sweep, not the hourly pass (owner decision, 2026-12-08): a PR that goes
// green should not wait up to an hour to leave draft.
{
  const { readFileSync } = await import('node:fs')
  const sweep = readFileSync(new URL('../../scripts/issue-sweep.ts', import.meta.url), 'utf8')
  assert.match(sweep, /const readyPass = \(\)/, 'the sweep plans ready flips itself')
  assert.match(sweep, /l\.loopActions = \[\.\.\.readyPass\(\)/, 'and dispatches them with the other loop actions')
  // It must not be behind the hourly `act`/stale gate: `--act` and the budget pause are the only guards.
  const pass = sweep.slice(sweep.indexOf('const readyPass'), sweep.indexOf('const ciPass'))
  assert.doesNotMatch(pass, /staleAct|ciOnly/, 'the hourly gate does not reach it')
  assert.match(pass, /process\.argv\.includes\('--act'\) \|\| paused/, 'only --act and the budget pause do')
  console.log('ok  the ready flip runs in the five-minute pass')
}

// A dispatch that started no run (#1101) is sent once more at the same head, never a third time.
{
  const m0 = readMergeMainMarker('')
  const first = planMergeMain({ prs: [c(7, { started: false })], order: [7], marker: m0 })
  assert.equal(first.actions.length, 1)
  assert.deepEqual(first.marker.retried, {})
  assert.deepEqual(planMergeMain({ prs: [c(7, { started: true })], order: [7], marker: first.marker }).actions, [], 'a run exists: not resent')
  assert.deepEqual(planMergeMain({ prs: [c(7, { started: false, live: true })], order: [7], marker: first.marker }).actions, [], 'live: not resent')
  const again = planMergeMain({ prs: [c(7, { started: false })], order: [7], marker: first.marker })
  assert.equal(again.actions.length, 1, 'no run came: sent once more')
  assert.equal(again.marker.retried[7], sha('b'))
  assert.deepEqual(planMergeMain({ prs: [c(7, { started: false })], order: [7], marker: again.marker }).actions, [], 'not a third time')
  assert.equal(planMergeMain({ prs: [c(7, { started: false, headSha: sha('c') })], order: [7], marker: again.marker }).actions.length, 1, 'a new head is sent')
  const clashes = [{ pr: 7, number: 5, renumberTo: 9 }]
  const rp = (o: any, marker) => planRenumber({ clashes, prs: [{ number: 7, agent: true, headSha: sha('b'), live: false, human: false, ...o }], marker })
  const r1 = rp({ started: false }, m0)
  assert.equal(r1.actions.length, 1)
  assert.equal(rp({ started: true }, r1.marker).actions.length, 0)
  const r2 = rp({ started: false }, r1.marker)
  assert.equal(r2.actions.length, 1, 'renumber sent once more')
  assert.equal(rp({ started: false }, r2.marker).actions.length, 0, 'not a third time')
}

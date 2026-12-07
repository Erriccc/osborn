// Batching of ledger sweeps and decision passes into 5-minute windows (#980).
import assert from 'node:assert/strict'
import { WINDOW_MS, WINDOW_S, windowOf, msToNextWindow, planReads, recordSeen, readSeen, seenMarker, batchLine, MAX_SEEN_AGE_MS, CALLS_PER_PR_READ } from '../../scripts/batch-window.js'
import { planStale, renderLedger, readStaleMarker } from '../../scripts/issue-sweep.js'

// Window: runs wait for the next boundary, so a burst inside one window starts at one time.
const t0 = Date.UTC(2026, 11, 7, 10, 0, 0)
assert.equal(WINDOW_S, 300)
assert.equal(msToNextWindow(t0), WINDOW_MS, 'exactly on a boundary waits a whole window')
assert.equal(msToNextWindow(t0 + 1), WINDOW_MS - 1)
assert.equal(msToNextWindow(t0 + 4 * 60e3 + 59e3), 1000)
assert.equal(windowOf(t0 + 10), windowOf(t0 + WINDOW_MS - 1))
assert.notEqual(windowOf(t0), windowOf(t0 + WINDOW_MS))
// The shell form the workflows use gives the same wait.
const shell = (now: number) => (WINDOW_S - Math.floor(now / 1000) % WINDOW_S) * 1000
for (const d of [0, 1000, 123e3, 299e3]) assert.equal(shell(t0 + d), msToNextWindow(t0 + d))

const sha = (c: string) => c.repeat(40)
const iso = (t: number) => new Date(t).toISOString()
const now = t0 + 3600e3
const pr = (number: number, c: string, updated: number) => ({ number, headSha: sha(c), updated_at: iso(updated) })

// An unchanged PR is skipped; a moved head, a later update, an old read or an unseen PR is read.
const seen = { '1': { sha: sha('a'), at: iso(now - 60e3) }, '2': { sha: sha('b'), at: iso(now - 60e3) }, '3': { sha: sha('c'), at: iso(now - 60e3) }, '4': { sha: sha('d'), at: iso(now - MAX_SEEN_AGE_MS - 1) } }
const prs = [pr(1, 'a', now - 120e3), pr(2, 'x', now - 120e3), pr(3, 'c', now - 10e3), pr(4, 'd', now - 7 * 3600e3), pr(5, 'e', now - 1000)]
const p = planReads({ prs, seen, now })
assert.deepEqual(p.skipped, [1])
assert.deepEqual([...p.read].sort(), [2, 3, 4, 5])
assert.deepEqual(p.deferred, [])

// The per-sweep cap: oldest-seen first, never-seen first of all; the rest wait for the next window.
const many = Array.from({ length: 12 }, (_, i) => pr(10 + i, 'f', now))
const capped = planReads({ prs: many, seen: {}, now, maxReads: 8 })
assert.equal(capped.read.length, 8)
assert.equal(capped.deferred.length, 4)
assert.deepEqual([...capped.read, ...capped.deferred].sort(), many.map((x) => x.number).sort())
const olderSeen = { '10': { sha: sha('0'), at: iso(now - 5000) }, '11': { sha: sha('0'), at: iso(now - 9000) } }
const two = planReads({ prs: [pr(10, 'f', now), pr(11, 'f', now), pr(12, 'f', now)], seen: olderSeen, now, maxReads: 2 })
assert.deepEqual(two.read, [12, 11], 'never-seen, then the one seen longest ago')
assert.deepEqual(two.deferred, [10])

// The record: read PRs touched within a day are recorded; an idle PR is not (so it is always read); closed PRs drop out.
const rec = recordSeen({ prs: [pr(1, 'a', now - 1000), pr(2, 'b', now - 2 * 864e5), pr(3, 'c', now - 1000)], read: [1, 2], seen: { '2': seen['2'], '9': seen['1'] }, now })
assert.deepEqual(Object.keys(rec).sort(), ['1'])
assert.equal(rec['1'].sha, sha('a'))
assert.equal(rec['1'].at, iso(now))

// The marker round-trips, survives a body, and refuses junk.
const body = `<!-- backlog-ledger -->\n${seenMarker(rec)}\ntext`
assert.deepEqual(readSeen(body), rec)
assert.deepEqual(readSeen('<!-- batch-seen {"1":{"sha":"zz","at":"x"},"q":{}} -->'), {})
assert.deepEqual(readSeen('<!-- batch-seen not json -->'), {})
assert.ok(!seenMarker({ '1': { sha: sha('a'), at: '<>' } }).slice(4, -4).match(/[<>]/), 'no angle bracket can end the comment')

// The ledger shows the batch line and keeps both markers; the stale marker still reads back.
const l: any = { order: [], waiting: [], notices: [], retired: [], leftovers: [], close: [], overlaps: [], acted: [], staleMarker: '<!-- stale-sweep {} -->', seenMarker: seenMarker(rec), batch: batchLine({ read: 2, skipped: 3, deferred: 1, calls: 40 }) }
const text = renderLedger(l, [])
{
  assert.ok(text.includes('Batch (5-minute window): 2 PRs read in full, 3 unchanged and skipped'))
  assert.deepEqual(readSeen(text), rec)
  assert.deepEqual(readStaleMarker(text), {})
}
assert.ok(batchLine({ read: 1, skipped: 2, deferred: 0, calls: 5 }).includes(`about ${2 * CALLS_PER_PR_READ} calls saved`))

// A PR the batch did not read has no detail facts (no commits, runs or mergeability): planStale plans nothing for it.
const bare = { number: 7, title: 't', body: 'Refs #1', created_at: iso(now - 5 * 864e5), draft: true, state: 'open', agent: true, headSha: sha('a'), headRef: 'auto/1-x', green: false, failing: ['typecheck'] }
const r = planStale({ prs: [bare], now, act: true })
assert.deepEqual(r.actions, [])
console.log('batch-window: ok')

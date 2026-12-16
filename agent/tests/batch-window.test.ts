// Batching of ledger sweeps and decision passes into 5-minute windows (#980).
import assert from 'node:assert/strict'
import { planReads, recordSeen, readSeen, seenMarker, batchLine, MAX_SEEN_AGE_MS, CALLS_PER_PR_READ } from '../../scripts/batch-window.js'
import { planStale, renderLedger, readStaleMarker, staleFacts } from '../../scripts/issue-sweep.js'

const sha = (c: string) => c.repeat(40)
const iso = (t: number) => new Date(t).toISOString()
const now = Date.parse("2026-01-01T00:00:00Z") + 3600e3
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

// The record: read PRs touched within 18h are recorded; an idle PR is not (so it is always read); closed PRs drop out.
const rec = recordSeen({ prs: [pr(1, 'a', now - 1000), pr(2, 'b', now - 2 * 864e5), pr(3, 'c', now - 1000), pr(4, 'd', now - 20 * 3600e3)], read: [1, 2, 4], seen: { '2': seen['2'], '9': seen['1'] }, now })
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

// Fewer calls per run (#980): one GraphQL query per 25 PRs, and conditional reads.
const gb = await import('../../scripts/gh-batch.js')
const q = gb.prFactsQuery([7, 9])
assert.ok(q.includes('p7:pullRequest(number:7)') && q.includes('p9:pullRequest(number:9)'))
assert.equal((q.match(/query\(/g) ?? []).length, 1, 'many PRs, one query')
const node = (head: string) => ({ number: 7, state: 'OPEN', merged: false, mergeable: 'CONFLICTING', headRefOid: head,
  commits: { nodes: [{ commit: { committedDate: '2026-12-07T10:00:00Z', authoredDate: '2026-12-07T09:59:00Z', author: { user: { login: 'Erriccc' }, name: 'O' } } },
    { commit: { committedDate: '2026-12-07T11:00:00Z', authoredDate: '2026-12-07T11:00:00Z', author: { user: null, name: 'Someone' } } }] },
  headCommit: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [
    { __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS', databaseId: 1 },
    { __typename: 'CheckRun', name: 'lint', status: 'IN_PROGRESS', conclusion: null, databaseId: 2 },
    { __typename: 'StatusContext', context: 'agent-review', state: 'SUCCESS', description: 'not an agent PR' }] } } } }] } })
const f = gb.fromNode(node(sha('a')))
assert.ok(q.includes('files(first:100){nodes{path changeType}}'), 'changed paths ride the same query')
assert.equal(f.files, null, 'no files in the node: unread')
assert.deepEqual(gb.fromNode({ ...node(sha('a')), changedFiles: 1, files: { nodes: [{ path: 'a.ts', changeType: 'ADDED' }] } }).files, [{ path: 'a.ts', status: 'added' }])
assert.equal(gb.fromNode({ ...node(sha('a')), files: { nodes: [{ path: 'a.ts', changeType: 'ADDED' }] } }).files, null, 'no changedFiles count: unread')
{
  const cut = gb.fromNode({ ...node(sha('a')), changedFiles: 100, files: { nodes: Array.from({ length: 100 }, (_, i) => ({ path: 'f' + i })) } })
  assert.equal(cut.files?.length, 100, '100 paths are kept for merge order')
  assert.equal(gb.fromNode({ ...node(sha('a')), changedFiles: 150, files: { nodes: [{ path: 'a.ts', changeType: 'ADDED' }] } }).files, null, 'a cut list is unread')
}
assert.equal(f.mergeable, false); assert.equal(f.state, 'open'); assert.equal(f.headSha, sha('a'))
const { checkStates } = await import('../../scripts/issue-sweep.js')
assert.deepEqual(checkStates(f.checkRuns, f.statuses), { tests: 'pass', lint: 'pending', 'agent-review': 'pass' })
assert.equal(f.commits[0].author.login, 'Erriccc'); assert.equal(f.commits[1].author, null, 'no linked account')
assert.equal(f.commits[1].commit.committer.date, '2026-12-07T11:00:00Z')
assert.equal(gb.fromNode({ ...node(sha('a')), merged: true, state: 'MERGED' }).state, 'merged')
assert.equal(gb.fromNode({ ...node(sha('a')), mergeable: 'UNKNOWN' }).mergeable, null)
// 60 PRs -> 3 calls, and a PR the answer lacks is simply absent.
let calls = 0
const facts = gb.readPrFacts(Array.from({ length: 60 }, (_, i) => i + 1), (query) => { calls++; return { data: { repository: Object.fromEntries([...query.matchAll(/p(\d+):pullRequest/g)].filter((m) => m[1] !== '5').map((m) => [`p${m[1]}`, node(sha('b'))])) } } })
assert.equal(calls, 3); assert.equal(facts.size, 59); assert.ok(!facts.has(5))

// ETags: a 304 returns the cached body; a 200 stores the new etag; an error that is not a 304 is thrown.
const mem = new Map<string, { etag: string; body: string }>()
const store = { get: (k: string) => mem.get(k), set: (k: string, v: { etag: string; body: string }) => void mem.set(k, v) }
const seenArgs: string[][] = []
const resp = (status: string, etag: string, body: string) => `HTTP/2.0 ${status}\r\nEtag: ${etag}\r\nContent-Type: application/json\r\n\r\n${body}`
assert.equal(gb.parseResponse(resp('200 OK', '"x"', '[1]')).etag, '"x"')
let r1 = gb.etagGet('repos/o/r/pulls', store, (a) => (seenArgs.push(a), resp('200 OK', '"v1"', '[1,2]')))
assert.deepEqual([r1.body, r1.cached], ['[1,2]', false]); assert.ok(!seenArgs[0].includes('-H'))
r1 = gb.etagGet('repos/o/r/pulls', store, (a) => { seenArgs.push(a); const e: any = new Error('exit 1'); e.stdout = 'HTTP/2.0 304 Not Modified\r\nEtag: "v1"\r\n\r\n'; throw e })
assert.deepEqual([r1.body, r1.cached], ['[1,2]', true]); assert.ok(seenArgs[1].includes('If-None-Match: "v1"'))
r1 = gb.etagGet('repos/o/r/pulls', store, () => resp('200 OK', '"v2"', '[3]'))
assert.deepEqual([r1.body, r1.cached, mem.get('repos/o/r/pulls')?.etag], ['[3]', false, '"v2"'])
assert.throws(() => gb.etagGet('repos/o/r/pulls', store, () => { const e: any = new Error('HTTP 403'); e.stdout = 'HTTP/2.0 403 Forbidden\r\n\r\n{}'; throw e }), /403/)
assert.match(batchLine({ read: 1, skipped: 0, deferred: 0, calls: 10, notModified: 4 }), /4 more answered 304/)
{
  const { mkdtempSync, utimesSync, existsSync } = await import('node:fs')
  const { createHash } = await import('node:crypto')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(`${tmpdir()}/etag-`)
  const fs1 = gb.fileStore(dir)!
  fs1.set('old', { etag: '"o"', body: '1' }); fs1.set('new', { etag: '"n"', body: '2' })
  const oldFile = `${dir}/${createHash('sha256').update('old').digest('hex').slice(0, 40)}.json`
  utimesSync(oldFile, new Date(Date.now() - 4 * 864e5), new Date(Date.now() - 4 * 864e5))
  const fs2 = gb.fileStore(dir)!
  assert.equal(fs2.get('old'), undefined, 'a file older than 3 days is pruned'); assert.equal(fs2.get('new')?.body, '2')
  assert.ok(!existsSync(oldFile))
}
console.log('gh-batch: ok')

// An unread agent PR keeps its GraphQL commits and no runs (no action planned); a read one does not throw on the facts map.
{
  const open = [{ number: 5, title: 't', body: 'Refs #1', created_at: iso(now - 5 * 864e5), draft: true, state: 'open', user: { login: 'github-actions[bot]' }, head: { ref: 'auto/1-x', sha: sha('a') }, base: { ref: 'main' } }]
  const facts = new Map([[5, { headSha: sha('a'), merged: false, state: 'open', mergeable: true, commits: [{ sha: 'c' }], checkRuns: [], statuses: [] } as any]])
  const [u] = staleFacts(open, { [sha('a')]: {} }, new Set(), [], facts, { required: [], agentRuns: [] })
  assert.equal(u.unread, true)
  assert.deepEqual(u.commits, [{ sha: 'c' }])
  assert.equal(u.runs, undefined)
}

// A GitHub App's commit has no GraphQL user: it is still a bot, not a person (humanTouch must not hold the PR as touched).
{
  const { fromNode } = await import('../../scripts/gh-batch.js')
  const { humanTouch } = await import('../../scripts/issue-sweep.js')
  const node = { commits: { nodes: [{ commit: { author: { user: null, name: 'osborn-voice-native[bot]' }, committedDate: iso(now), authoredDate: iso(now) } }] } }
  assert.equal(humanTouch({ commits: fromNode(node).commits, runs: [], owner: 'Erriccc' }), null)
}

// Both state markers round-trip through the one serialiser.
{
  const { jsonMarker, readJsonMarker } = await import('../../scripts/gh-batch.js')
  assert.deepEqual(readJsonMarker('x', `a\n${jsonMarker('x', { k: '<>' })}`), { k: '<>' })
  assert.doesNotMatch(jsonMarker('x', { k: '<>' }), /<>/)
  assert.deepEqual(readJsonMarker('x', 'none'), {})
}

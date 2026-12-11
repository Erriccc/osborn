import assert from 'node:assert/strict'
import { RELEASED_MARKER, TAKEN_MARKER, agentRunItems, failingPrs, notTaken, orderQueue, readWorkSnapshot, releaseItem, takeItem, waitingOnOwner } from '../src/lib/work-queue'
import { openQuestion, takenByLiveCall } from '../src/lib/owner-questions'

const pr = (number: number, updatedAt: string, ctx: any[]) => ({ number, title: `PR ${number}`, url: `https://github.com/o/r/pull/${number}`, updatedAt, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: ctx } } } }] } })
const items = failingPrs([
  pr(1, '2026-12-02T00:00:00Z', [{ __typename: 'CheckRun', name: 'typecheck', conclusion: 'FAILURE' }, { __typename: 'CheckRun', name: 'ledger', conclusion: 'CANCELLED' }]),
  pr(2, '2026-12-01T00:00:00Z', [{ __typename: 'CheckRun', name: 'ledger', conclusion: 'CANCELLED' }]),
  pr(3, '2026-12-03T00:00:00Z', [{ __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' }]),
  pr(4, '2026-12-01T12:00:00Z', [{ __typename: 'StatusContext', context: 'ci/x', state: 'ERROR' }]),
])
assert.deepEqual(items.map((i) => i.number), [1, 4], 'cancelled and green are not failing')
assert.match(items[0].detail, /typecheck/)
assert.doesNotMatch(items[0].detail, /ledger/)

const now = Date.parse('2026-12-08T00:00:00Z')
const runs = [
  { id: 10, event: 'workflow_dispatch', status: 'queued', display_title: 'Start issue-5', html_url: 'https://github.com/o/r/actions/runs/10', created_at: '2026-12-07T00:00:00Z' },
  { id: 11, event: 'workflow_dispatch', status: 'completed', conclusion: 'failure', display_title: 'CI retry pr-6 try 1', html_url: 'u', created_at: '2026-12-07T10:00:00Z', updated_at: '2026-12-07T11:00:00Z' },
  { id: 12, status: 'completed', conclusion: 'failure', display_title: 'Fix x', html_url: 'u', created_at: '2026-12-06T10:00:00Z', updated_at: '2026-12-06T11:00:00Z' },
  { id: 13, status: 'completed', conclusion: 'success', display_title: 'Fix x', html_url: 'u', created_at: '2026-12-06T12:00:00Z', updated_at: '2026-12-06T13:00:00Z' },
  { id: 14, status: 'completed', conclusion: 'timed_out', display_title: 'Old', html_url: 'u', created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-01T11:00:00Z' },
  { id: 15, status: 'in_progress', display_title: 'Running', html_url: 'u', created_at: '2026-12-07T00:00:00Z' },
]
const r = agentRunItems(runs, now)
assert.deepEqual(r.map((i) => [i.runId, i.kind]), [[10, 'queued-run'], [11, 'stopped-run']])
assert.equal(r[0].number, 5)
assert.equal(r[1].number, 6)

// Item numbers from a run title only on a dispatched run (our App sets those titles); any other event's title is not trusted.
const dispatched = { id: 50, event: 'workflow_dispatch', status: 'queued', display_title: 'Start issue-8', html_url: 'u', created_at: '2026-12-07T00:00:00Z' }
const fromIssue = { id: 51, event: 'issues', status: 'queued', display_title: 'issue-9', html_url: 'u', created_at: '2026-12-07T00:00:00Z' }
const viaPr = { id: 52, event: 'pull_request', status: 'queued', display_title: 'issue-9', pull_requests: [{ number: 12 }], html_url: 'u', created_at: '2026-12-07T00:00:00Z' }
const byEvent = agentRunItems([dispatched, fromIssue, viaPr], now)
assert.equal(byEvent[0].number, 8, 'a dispatch run titled Start issue-<n> keeps its number')
assert.equal(byEvent[1].number, undefined, 'an issues-event run titled issue-<n> has no number')
assert.equal(byEvent[2].number, 12, 'another event takes its number from pull_requests[]')
assert.ok(byEvent.every((i) => !i.adoptable), 'no trust check given: nothing adoptable')
assert.deepEqual(agentRunItems([dispatched, viaPr], now, (n) => n === 8).map((i) => i.adoptable), [true, false], 'only numbers the trust check passes')

// Idle adoption (#993): only same-repo PRs written by the owner or a bot; the read-out still lists every failing PR.
const failing = [{ __typename: 'CheckRun', name: 'test', conclusion: 'FAILURE' }]
const by = (n: number, login: string, bot: boolean, cross: boolean) => ({ ...pr(n, '2026-12-02T00:00:00Z', failing), isCrossRepository: cross, author: { login, __typename: bot ? 'Bot' : 'User' } })
const trustQ = failingPrs([by(60, 'o', false, true), by(61, 'stranger', false, false), by(62, 'o', false, false), by(63, 'osborn-voice-native', true, false), by(64, 'github-actions', true, false), by(65, 'osborn-voice-native', false, false)], 'o')
assert.deepEqual(trustQ.map((i) => i.number), [60, 61, 62, 63, 64, 65], 'the read-out lists them all')
assert.deepEqual(trustQ.filter((i) => i.adoptable).map((i) => i.number), [62, 63, 64], 'a fork PR, a stranger\'s PR and a user posing as the bot are never adoptable')
assert.ok(failingPrs([by(62, 'o', false, false)]).every((i) => !i.adoptable), 'no owner given: nothing adoptable')

const q = orderQueue([...items, ...r])
assert.deepEqual(q.map((i) => i.since), [...q.map((i) => i.since)].sort(), 'oldest first')
assert.equal(orderQueue(Array.from({ length: 30 }, (_, i) => ({ ...items[0], number: i }))).length, 20)

// Questions (#993): the ledger's rules, read from one GraphQL snapshot, no label needed.
const cm = (login: string, body: string, at: string, bot = false, updatedAt = at) => ({ author: { login, __typename: bot ? 'Bot' : 'User' }, body, createdAt: at, updatedAt })
const node = (number: number, createdAt: string, comments: any[], labels: string[] = []) => ({ number, title: `Item ${number}`, url: `https://github.com/o/r/issues/${number}`, createdAt, updatedAt: createdAt, labels: { nodes: labels.map((name) => ({ name })) }, comments: { nodes: comments } })
const Q = (at: string) => cm('osborn-voice-native', 'Hand-off\n\nQuestion for owner: pick A or B?', at, true)
const issuesN = [
  node(10, '2026-12-01T00:00:00Z', [Q('2026-12-02T00:00:00Z')]),                                           // open question, no label
  node(11, '2026-12-01T00:00:00Z', [Q('2026-12-02T00:00:00Z'), cm('o', 'use A', '2026-12-03T00:00:00Z')]),   // owner answered
  node(12, '2026-12-01T00:00:00Z', [Q('2026-12-02T00:00:00Z')]),                                           // answered on #13
  node(13, '2026-12-01T00:00:00Z', [cm('o', 'This answers #12: use B', '2026-12-03T00:00:00Z')]),
  node(14, '2026-12-01T00:00:00Z', [], ['needs:founder']),                                                  // label only
  node(15, '2026-12-01T00:00:00Z', [cm('stranger', 'Question for owner: spam?', '2026-12-02T00:00:00Z')]),  // not the agent's
  node(16, '2026-12-01T00:00:00Z', [cm('github-actions', '<!-- agent-continue:stop -->\nQuestion for owner: stopped', '2026-12-02T00:00:00Z', true)]), // notice, not a question
  node(17, '2026-12-01T00:00:00Z', [Q('2026-12-02T00:00:00Z')]),                                           // decided by a design doc
]
const prsN = [node(20, '2026-12-01T00:00:00Z', [Q('2026-12-01T12:00:00Z')])]
const w = waitingOnOwner(issuesN, prsN, ['Pick for #99.\n\n(d) Hybrid (chosen) for #17'], 'o', null)
assert.deepEqual(w.map((i) => i.number), [14, 20, 10], 'open question on a PR and an issue, plus the label; oldest first')
assert.equal(w[1].kind, 'pr')
assert.equal(w[2].question, 'pick A or B?')
assert.equal(w[0].question, undefined)
assert.equal(waitingOnOwner(issuesN, prsN, [], 'o', '2026-12-02T00:00:00Z').find((i) => i.number === 10)!.comments.length, 0, 'since drops older comments')

// Cost: one GraphQL call for the questions, plus one Actions call for the queue; nothing per item.
const calls: string[] = []
const fake: any = async (url: string) => { calls.push(String(url)); return String(url).endsWith('/graphql') ? { ok: true, json: async () => ({ data: { repository: { issues: { nodes: issuesN }, pullRequests: { nodes: prsN }, design: null } } }) } : { ok: true, json: async () => ({ workflow_runs: [] }) } }
process.env.GITHUB_TOKEN = 'ghp_testtesttesttesttesttesttesttest1234'
const snap = await readWorkSnapshot('o/r', { since: null }, fake)
assert.equal(snap?.questions.length, 4, 'no design doc in this fake, so #17 stays open: 14, 20, 10, 17')
assert.equal(calls.length, 2, 'one GraphQL call and one Actions list call')
calls.length = 0
// The snapshot marks run items adoptable only for issues/PRs a trusted author wrote.
{
  const iss = (n: number, login: string, bot = false) => ({ ...node(n, '2026-12-01T00:00:00Z', []), author: { login, __typename: bot ? 'Bot' : 'User' } })
  const run = (id: number, n: number) => ({ id, event: 'workflow_dispatch', status: 'queued', display_title: `Start issue-${n}`, html_url: 'u', created_at: '2026-12-07T00:00:00Z' })
  const f2: any = async (url: string) => String(url).endsWith('/graphql')
    ? { ok: true, json: async () => ({ data: { repository: { issues: { nodes: [iss(70, 'o'), iss(71, 'stranger'), iss(72, 'osborn-voice-native', true)] }, pullRequests: { nodes: [by(73, 'stranger', false, true), by(74, 'o', false, false)] }, design: null } } }) }
    : { ok: true, json: async () => ({ workflow_runs: [run(1, 70), run(2, 71), run(3, 72), run(4, 99)] }) }
  const s2 = await readWorkSnapshot('o/r', { since: null }, f2, now)
  assert.deepEqual(s2!.queue.filter((i) => i.adoptable).map((i) => i.number).sort(), [70, 72, 74], 'owner and bot issues, the owner\'s same-repo PR; a stranger\'s issue, a fork PR and an unknown number are not')
  assert.equal(s2!.queue.length, 6, 'the read-out still lists everything')
  // An item another live call took: its queued and stopped runs leave the queue, so idle adoption cannot take it twice.
  const takenIss = { ...iss(80, 'o'), comments: { nodes: [cm('o', TAKEN_MARKER, new Date(now - 3600_000).toISOString())] } }
  const stopped = { id: 5, event: 'workflow_dispatch', status: 'completed', conclusion: 'failure', display_title: 'Start issue-80', html_url: 'u', created_at: '2026-12-07T00:00:00Z', updated_at: new Date(now).toISOString() }
  const f3: any = async (url: string) => String(url).endsWith('/graphql')
    ? { ok: true, json: async () => ({ data: { repository: { issues: { nodes: [takenIss, iss(70, 'o')] }, pullRequests: { nodes: [] }, design: null } } }) }
    : { ok: true, json: async () => ({ workflow_runs: [stopped, run(6, 80), run(1, 70)] }) }
  const s3 = await readWorkSnapshot('o/r', { since: null }, f3, now)
  assert.deepEqual(s3!.queue.map((i) => i.number), [70], 'a taken item\'s stopped and queued runs are not in the queue')
}
await readWorkSnapshot('o/r', { runs: false }, fake)
assert.equal(calls.length, 1, 'questions only: one call')
// Taken markers (#993): only the owner's or the App's count; anyone else's is ignored.
const nowT = Date.parse('2026-12-08T12:00:00Z')
const rc = (login: string, body: string, at: string) => ({ user: { login }, body, created_at: at })
assert.equal(takenByLiveCall([rc('stranger', TAKEN_MARKER, '2026-12-08T11:00:00Z')], 'o', nowT), false, 'a stranger cannot block cloud runs')
assert.equal(takenByLiveCall([rc('o', TAKEN_MARKER, '2026-12-08T11:00:00Z')], 'o', nowT), true)
assert.equal(takenByLiveCall([rc('osborn-voice-native[bot]', TAKEN_MARKER, '2026-12-08T11:00:00Z')], 'o', nowT), true)
assert.equal(takenByLiveCall([rc('o', TAKEN_MARKER, '2026-12-08T11:00:00Z'), rc('stranger', RELEASED_MARKER, '2026-12-08T11:30:00Z')], 'o', nowT), true, 'a stranger cannot release a take')
assert.equal(takenByLiveCall([rc('o', TAKEN_MARKER, '2026-12-08T11:00:00Z'), rc('o', RELEASED_MARKER, '2026-12-08T11:30:00Z')], 'o', nowT), false)
assert.equal(takenByLiveCall([rc('o', TAKEN_MARKER, '2026-12-08T05:00:00Z')], 'o', nowT), false, 'lapses after 6 hours')
const takenPr = { ...pr(30, '2026-12-01T00:00:00Z', []), comments: { nodes: [cm('o', TAKEN_MARKER, '2026-12-08T11:00:00Z')] } }
const forgedPr = { ...pr(31, '2026-12-01T00:00:00Z', []), comments: { nodes: [cm('stranger', TAKEN_MARKER, '2026-12-08T11:00:00Z')] } }
assert.deepEqual(notTaken([takenPr, forgedPr], 'o', nowT).map((n: any) => n.number), [31])

// Take and release comments are automated: they never answer an open owner question.
const qc = { user: { login: 'osborn-voice-native[bot]' }, body: 'Question for owner: A or B?', created_at: '2026-12-08T10:00:00Z' }
assert.ok(openQuestion([qc, rc('o', `${TAKEN_MARKER}\nAutomated note`, '2026-12-08T11:00:00Z')], 'o'), 'a take comment is not an answer')
assert.ok(openQuestion([qc, rc('o', `${RELEASED_MARKER}\nAutomated note`, '2026-12-08T11:00:00Z')], 'o'), 'a release comment is not an answer')
assert.equal(openQuestion([qc, rc('o', 'use A', '2026-12-08T11:00:00Z')], 'o'), null)
const wElse = waitingOnOwner([node(40, '2026-12-01T00:00:00Z', [Q('2026-12-02T00:00:00Z')]), node(41, '2026-12-01T00:00:00Z', [cm('o', `${RELEASED_MARKER}\nAutomated note, not an answer from the owner. This resolves #40`, '2026-12-03T00:00:00Z')])], [], [], 'o', null)
assert.deepEqual(wElse.map((i) => i.number), [40], 'a release note naming #40 does not answer it elsewhere')

// takeItem / releaseItem against a fake GitHub.
const gh = (opts: { run?: any; comments?: any[] } = {}) => {
  const log: Array<{ url: string; method: string; body?: string }> = []
  const f: any = async (url: string, init: any = {}) => {
    const u = String(url), method = init.method ?? 'GET'
    log.push({ url: u, method, body: init.body })
    if (/\/actions\/runs\/\d+$/.test(u)) return { ok: true, json: async () => opts.run }
    if (method === 'GET' && /\/issues\/\d+\/comments\?/.test(u)) return { ok: true, json: async () => (/page=1$/.test(u) ? opts.comments ?? [] : []) }
    return { ok: true, status: 201, json: async () => ({}) }
  }
  return { log, f }
}
{
  // Compare-and-swap: a fresh marker already on the item (another call took it since the snapshot) means no second marker and no cancel.
  const fresh = [rc('o', TAKEN_MARKER, new Date(Date.now() - 60_000).toISOString())]
  const { log, f } = gh({ comments: fresh, run: { status: 'queued', path: '.github/workflows/issue-agent.yml', pull_requests: [{ number: 5 }] } })
  assert.deepEqual(await takeItem('o/r', { number: 5, runId: 9 }, f, false), { ok: false, error: 'already taken' })
  assert.ok(!log.some((l) => l.method === 'POST'), 'nothing posted or cancelled')
  const stale = gh({ comments: [rc('o', TAKEN_MARKER, new Date(Date.now() - 7 * 3600_000).toISOString())] })
  assert.equal((await takeItem('o/r', { number: 5 }, stale.f, false)).ok, true, 'a lapsed marker does not block')
  const own = gh({ comments: [rc('o', TAKEN_MARKER, new Date(Date.now() - 3600_000).toISOString())] })
  assert.equal((await takeItem('o/r', { number: 5 }, own.f, false)).ok, true, 'a marker over 5 minutes old (a crashed call) does not block a retake')
  const released = gh({ comments: [...fresh, rc('o', RELEASED_MARKER, new Date().toISOString())] })
  assert.equal((await takeItem('o/r', { number: 5 }, released.f, false)).ok, true, 'a released marker does not block')
}
{
  const { log, f } = gh()
  assert.deepEqual(await takeItem('o/r', { number: 5, runId: 9 }, f, true), { ok: false, error: 'not a public repo' })
  assert.deepEqual(await releaseItem('o/r', 5, 'done', f), { ok: false, error: 'not a public repo' }, 'unknown visibility posts nothing')
  assert.ok(!log.some((l) => l.method === 'POST'), 'a private repo gets no comment and no cancel')
}
{
  const { log, f } = gh({ run: { status: 'queued', path: '.github/workflows/deploy.yml', pull_requests: [{ number: 5 }] } })
  const r = await takeItem('o/r', { number: 5, runId: 9 }, f, false)
  assert.deepEqual(r, { ok: true, cancelled: false, commented: true })
  assert.ok(!log.some((l) => l.url.endsWith('/cancel')), 'another workflow\'s run is never cancelled')
  const body = JSON.parse(log.find((l) => l.method === 'POST')!.body!).body
  assert.ok(body.startsWith(TAKEN_MARKER) && /Automated/.test(body), 'the take comment is marked automated')
}
{
  const { log, f } = gh({ run: { status: 'in_progress', path: '.github/workflows/issue-agent.yml', pull_requests: [{ number: 5 }] } })
  assert.equal((await takeItem('o/r', { number: 5, runId: 9 }, f, false) as any).cancelled, false, 'a running issue-agent run is never cancelled')
  assert.ok(!log.some((l) => l.url.endsWith('/cancel')))
}
{
  const { log, f } = gh({ run: { status: 'queued', path: '.github/workflows/issue-agent.yml', pull_requests: [{ number: 5 }] } })
  assert.equal((await takeItem('o/r', { number: 6, runId: 9 }, f, false) as any).cancelled, false, "another item's run is never cancelled")
  assert.ok(!log.some((l) => l.url.endsWith('/cancel')))
}
{
  const { log, f } = gh({ run: { status: 'queued', path: '.github/workflows/issue-agent.yml', pull_requests: [{ number: 5 }] } })
  assert.equal((await takeItem('o/r', { number: 5, runId: 9 }, f, false) as any).cancelled, true, 'a queued issue-agent run is cancelled')
  assert.ok(log.some((l) => l.url.endsWith('/actions/runs/9/cancel')))
}
{
  const { log, f } = gh()
  assert.deepEqual(await releaseItem('o/r', 5, 'Fixed in /Users/someone/dev/osborn/agent/src/x.ts, ping me at a.person@example.com', f, false), { ok: true, restarted: false })
  const body = JSON.parse(log.find((l) => l.method === 'POST')!.body!).body
  assert.ok(body.startsWith(RELEASED_MARKER) && /Automated/.test(body))
  assert.doesNotMatch(body, /\/Users\/someone|a\.person@example\.com/, 'local paths and emails are scrubbed')
  assert.match(body, /<path>/)
  assert.match(body, /<email>/)
}
{
  // A release re-runs the issue-agent run its take cancelled; never another workflow's, never one that is not cancelled.
  const { log, f } = gh({ run: { status: 'completed', conclusion: 'cancelled', path: '.github/workflows/issue-agent.yml' } })
  assert.deepEqual(await releaseItem('o/r', 5, 'done', f, false, 9), { ok: true, restarted: true })
  assert.ok(log.some((l) => l.method === 'POST' && l.url.endsWith('/actions/runs/9/rerun')))
  for (const run of [{ status: 'completed', conclusion: 'cancelled', path: '.github/workflows/deploy.yml' }, { status: 'completed', conclusion: 'success', path: '.github/workflows/issue-agent.yml' }]) {
    const g = gh({ run })
    assert.deepEqual(await releaseItem('o/r', 5, 'done', g.f, false, 9), { ok: true, restarted: false })
    assert.ok(!g.log.some((l) => l.url.endsWith('/rerun')))
  }
}
// A stopped run's newer success or active run is matched by item number, not exact title.
{
  const now2 = Date.parse('2026-12-11T12:00:00Z')
  const mkRun = (id: number, title: string, conclusion: string | null, at: string, status = 'completed') => ({
    id, display_title: title, event: 'workflow_dispatch', status, conclusion, created_at: at, updated_at: at, html_url: `https://x/${id}`, pull_requests: [],
  })

  // A try-2 success with a different title clears the earlier failure for the same PR.
  let items2 = agentRunItems([
    mkRun(1, 'CI retry pr-7 try 1', 'failure', '2026-12-11T09:00:00Z'),
    mkRun(2, 'CI retry pr-7 try 2', 'success', '2026-12-11T10:00:00Z'),
  ], now2)
  assert.deepStrictEqual(items2.filter((i) => i.kind === 'stopped-run'), [])

  // A later wrap-up with a sha title also clears it.
  items2 = agentRunItems([
    mkRun(1, 'CI retry pr-7 try 1', 'failure', '2026-12-11T09:00:00Z'),
    mkRun(2, 'Wrap-up pr-7 abc1234', 'success', '2026-12-11T10:00:00Z'),
  ], now2)
  assert.strictEqual(items2.length, 0)

  // A newer in-progress run for the same item suppresses it too.
  items2 = agentRunItems([
    mkRun(1, 'CI retry pr-7 try 1', 'failure', '2026-12-11T09:00:00Z'),
    mkRun(2, 'CI retry pr-7 try 2', null, '2026-12-11T10:00:00Z', 'in_progress'),
  ], now2)
  assert.strictEqual(items2.length, 0)

  // Another item's success does not clear it; an older success does not either.
  items2 = agentRunItems([
    mkRun(1, 'CI retry pr-7 try 1', 'failure', '2026-12-11T09:00:00Z'),
    mkRun(2, 'CI retry pr-8 try 2', 'success', '2026-12-11T10:00:00Z'),
    mkRun(3, 'Wrap-up pr-7 old', 'success', '2026-12-11T08:00:00Z'),
  ], now2)
  assert.strictEqual(items2.length, 1)
  assert.strictEqual(items2[0].kind, 'stopped-run')
  assert.strictEqual(items2[0].number, 7)

  // Numberless runs still match by exact title.
  items2 = agentRunItems([
    { ...mkRun(1, 'Some run', 'failure', '2026-12-11T09:00:00Z'), event: 'schedule' },
    { ...mkRun(2, 'Some run', 'success', '2026-12-11T10:00:00Z'), event: 'schedule' },
  ], now2)
  assert.strictEqual(items2.length, 0)
}
console.log('work-queue: ok')

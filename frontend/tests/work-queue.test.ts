import assert from 'node:assert/strict'
import { agentRunItems, failingPrs, orderQueue } from '../src/lib/work-queue'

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
  { id: 10, status: 'queued', display_title: 'Start issue-5', html_url: 'https://github.com/o/r/actions/runs/10', created_at: '2026-12-07T00:00:00Z' },
  { id: 11, status: 'completed', conclusion: 'failure', display_title: 'CI retry pr-6 try 1', html_url: 'u', created_at: '2026-12-07T10:00:00Z', updated_at: '2026-12-07T11:00:00Z' },
  { id: 12, status: 'completed', conclusion: 'failure', display_title: 'Fix x', html_url: 'u', created_at: '2026-12-06T10:00:00Z', updated_at: '2026-12-06T11:00:00Z' },
  { id: 13, status: 'completed', conclusion: 'success', display_title: 'Fix x', html_url: 'u', created_at: '2026-12-06T12:00:00Z', updated_at: '2026-12-06T13:00:00Z' },
  { id: 14, status: 'completed', conclusion: 'timed_out', display_title: 'Old', html_url: 'u', created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-01T11:00:00Z' },
  { id: 15, status: 'in_progress', display_title: 'Running', html_url: 'u', created_at: '2026-12-07T00:00:00Z' },
]
const r = agentRunItems(runs, now)
assert.deepEqual(r.map((i) => [i.runId, i.kind]), [[10, 'queued-run'], [11, 'stopped-run']])
assert.equal(r[0].number, 5)
assert.equal(r[1].number, 6)

const q = orderQueue([...items, ...r])
assert.deepEqual(q.map((i) => i.since), [...q.map((i) => i.since)].sort(), 'oldest first')
assert.equal(orderQueue(Array.from({ length: 30 }, (_, i) => ({ ...items[0], number: i }))).length, 20)
console.log('work-queue: ok')

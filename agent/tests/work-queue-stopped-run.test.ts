import assert from 'node:assert'
import { agentRunItems } from '../../frontend/src/lib/work-queue.js'

const now = Date.parse('2026-12-11T12:00:00Z')
const run = (id: number, title: string, conclusion: string | null, at: string, status = 'completed') => ({
  id, display_title: title, event: 'workflow_dispatch', status, conclusion, created_at: at, updated_at: at, html_url: `https://x/${id}`, pull_requests: [],
})

// A try-2 success with a different title clears the earlier failure for the same PR.
let items = agentRunItems([
  run(1, 'CI retry pr-7 try 1', 'failure', '2026-12-11T09:00:00Z'),
  run(2, 'CI retry pr-7 try 2', 'success', '2026-12-11T10:00:00Z'),
], now)
assert.deepStrictEqual(items.filter((i) => i.kind === 'stopped-run'), [])

// A later wrap-up with a sha title also clears it.
items = agentRunItems([
  run(1, 'CI retry pr-7 try 1', 'failure', '2026-12-11T09:00:00Z'),
  run(2, 'Wrap-up pr-7 abc1234', 'success', '2026-12-11T10:00:00Z'),
], now)
assert.strictEqual(items.length, 0)

// A newer in-progress run for the same item suppresses it too.
items = agentRunItems([
  run(1, 'CI retry pr-7 try 1', 'failure', '2026-12-11T09:00:00Z'),
  run(2, 'CI retry pr-7 try 2', null, '2026-12-11T10:00:00Z', 'in_progress'),
], now)
assert.strictEqual(items.length, 0)

// Another item's success does not clear it; an older success does not either.
items = agentRunItems([
  run(1, 'CI retry pr-7 try 1', 'failure', '2026-12-11T09:00:00Z'),
  run(2, 'CI retry pr-8 try 2', 'success', '2026-12-11T10:00:00Z'),
  run(3, 'Wrap-up pr-7 old', 'success', '2026-12-11T08:00:00Z'),
], now)
assert.strictEqual(items.length, 1)
assert.strictEqual(items[0].kind, 'stopped-run')
assert.strictEqual(items[0].number, 7)

// Numberless runs still match by exact title.
items = agentRunItems([
  { ...run(1, 'Some run', 'failure', '2026-12-11T09:00:00Z'), event: 'push' },
  { ...run(2, 'Some run', 'success', '2026-12-11T10:00:00Z'), event: 'push' },
], now)
assert.strictEqual(items.length, 0)

console.log('work-queue-stopped-run: ok')

// Run: npx tsx agent/tests/prepass.test.ts
// #492: the pre-pass surfaces an earlier decision, redacts secrets, stays in the project, and obeys its deadline.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.HOME = mkdtempSync(join(tmpdir(), 'osborn-prepass-'))
process.env.OSBORN_EMBED = '0'
delete process.env.OSBORN_CROSS_PROJECT_RECALL

const { getSessionDir } = await import('../src/config.js')
const { openStore, recall, updateSessionStore, getStorePath, clipHitText } = await import('../src/session-store.js')
const { runPrepass } = await import('../src/prepass.js')

const A = join(process.env.HOME, 'projA'), B = join(process.env.HOME, 'projB')
mkdirSync(A, { recursive: true }); mkdirSync(B, { recursive: true })
const sid = '22222222-3333-4444-8555-666666666666'
const dir = getSessionDir(A); mkdirSync(dir, { recursive: true })
const rec = (type: string, cwd: string, text: string, n: number) => JSON.stringify({
  type, uuid: `u${n}`, timestamp: `2026-11-19T10:00:${String(n).padStart(2, '0')}.000Z`, sessionId: sid, cwd,
  message: type === 'user' ? { role: 'user', content: text } : { role: 'assistant', model: 'm', content: [{ type: 'text', text }] },
}) + '\n'
const SECRET = 'sk-ant-api03-' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6'
writeFileSync(join(dir, `${sid}.jsonl`), [
  rec('user', A, 'We decided: invoices use postgres advisory locks, not redis locks', 1),
  rec('assistant', A, `Decision recorded: advisory locks for invoices. key ${SECRET}`, 2),
  rec('user', B, 'invoices advisory locks secret plan of project B', 3),
  // tool output with the same words must not take a slot from the decision rows
  ...[4, 5, 6, 7, 8].map((n) => JSON.stringify({
    type: 'user', uuid: `t${n}`, timestamp: `2026-11-19T10:00:${String(n + 10).padStart(2, '0')}.000Z`, sessionId: sid, cwd: A,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `x${n}`, content: `grep hit: invoices advisory locks advisory locks invoices ${n}` }] },
  }) + '\n'),
].join(''))
await updateSessionStore(sid, A)

const db = openStore(getStorePath(sid, A), { readonly: true })
const search = (q: string) => recall(db, q, { mode: 'keyword', topK: 4, scopeCwd: A, msgTypes: ['user', 'assistant'] })

// the plan parser tolerates fences and junk, and drops repeats and non-strings
const asked: string[] = []
const spy = (q: string) => { asked.push(q); return search(q) }
await runPrepass('Which lock should the invoice worker use?', { plan: async () => '```json\n["invoices advisory locks", "invoices advisory locks", 5]\n```', search: spy })
assert.deepEqual(asked, ['invoices advisory locks'])
assert.equal((await runPrepass('Which lock should the invoice worker use?', { plan: async () => 'nothing', search })).block, '')

// golden set: each message depends on the earlier decision
const msgs = ['Which lock should the invoice worker use?', 'Add locking to invoices like we agreed', 'Why not redis for invoice locks?']
for (const m of msgs) {
  const r = await runPrepass(m, { plan: async () => '["invoices advisory locks"]', search })
  assert.match(r.block, /advisory locks/, m)
  assert.ok(!r.block.includes('project B'), 'other project must not leak')
  assert.ok(!r.block.includes(SECRET), 'secret must be redacted')
}

// planner failure, empty plan, and a late planner all give an empty block without throwing
assert.equal((await runPrepass(msgs[0], { plan: async () => { throw new Error('x') }, search })).block, '')
assert.equal((await runPrepass(msgs[0], { plan: async () => '[]', search })).block, '')
const t0 = Date.now()
const late = await runPrepass(msgs[0], { plan: () => new Promise((r) => setTimeout(() => r('["invoices"]'), 2000)), search, budgetMs: 100 })
assert.equal(late.block, '')
assert.ok(Date.now() - t0 < 500, 'deadline holds')

// a late planner request is aborted at the deadline
let planSignal: AbortSignal | undefined
await runPrepass(msgs[0], { plan: (_m, s) => { planSignal = s; return new Promise((r) => setTimeout(() => r('[]'), 2000)) }, search, budgetMs: 50 })
assert.equal(planSignal?.aborted, true, 'planner signal aborted at the deadline')

// rows the per-turn recall already injected are not repeated
const first = await search('invoices advisory locks')
const dedup = await runPrepass(msgs[0], { plan: async () => '["invoices advisory locks"]', search, skipIds: Promise.resolve(new Set(first.map((h) => h.id))) })
assert.equal(dedup.block, '')

assert.equal((await runPrepass(msgs[0], { plan: async () => '["zzzz qqqq"]', search: async () => [] })).block, '')
assert.equal(clipHitText('a\n\n\n\nb', 10), 'a\n\nb')
assert.equal(clipHitText('x'.repeat(12), 10), 'x'.repeat(10) + ' …')
db.close()
console.log('prepass: ok')

// #884: parking a tangent files an issue with Decisions, Open questions and Running, through the existing flush.
// Run: npx tsx agent/tests/tangent-snapshot.test.ts
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = mkdtempSync(join(tmpdir(), 'tangent-test-'))
process.env.CLAUDE_CONFIG_DIR = join(home, '.claude')
process.env.HOME = home
const cwd = join(home, 'proj')
mkdirSync(cwd, { recursive: true })
const L = await import('../src/loops-ledger.js')
const { buildTangentSnapshot, tangentRecord } = await import('../src/tangent-snapshot.js')
const { flushSession } = await import('../src/loops-flush.js')

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}

const SECRET = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'
const spec = `## Goal\nShip the disk fix\n\n## Open Questions\n### From User\n- [ ] Which volume is full?\n- [x] Is it Fly? → yes\n\n## Decisions\n- Use prune, not resize (token ${SECRET})\n\n## Plan\n- step\n`
const sid = 's-tangent'
const rec = (r: any) => L.appendLoopRecord(sid, cwd, { fg: true, ...r })
rec({ kind: 'work_opened', id: L.loopIds.work('a1'), owner: 'local:researcher', role: 'researcher', via: 'task', text: 'diagnose the full disk', thread: 'why is the disk full', source: 'inferred', origin: 'tool' })
rec({ kind: 'question', id: L.loopIds.question('q1'), text: 'Delete old backups?', source: 'inferred', origin: 'tool' })

await t('snapshot has the three sections, secrets redacted', () => {
  const s = buildTangentSnapshot(L.readLoopRecords(sid, cwd), spec)
  assert.deepEqual(s.openQuestions.sort(), ['Delete old backups?', 'Which volume is full?'])
  assert.equal(s.decisions.length, 1)
  assert.ok(!s.decisions[0].includes(SECRET))
  assert.deepEqual(s.running, ['researcher: why is the disk full'])
})

await t('an empty snapshot files nothing', () => {
  assert.equal(tangentRecord('some thread', { decisions: [], openQuestions: [], running: [] }), null)
})

await t('the flush sends the tangent with its snapshot (public project, same path as other items)', async () => {
  const r = tangentRecord('why is the disk full', buildTangentSnapshot(L.readLoopRecords(sid, cwd), spec))!
  rec(r)
  const sent: any[] = []
  const fetchFn = (async (_u: string, init: any) => {
    const body = JSON.parse(init.body); sent.push(body)
    return new Response(JSON.stringify({ results: body.items.map((i: any) => ({ key: i.key, action: 'created', url: 'https://github.com/o/r/issues/9' })) }), { status: 200 })
  }) as unknown as typeof fetch
  const out = await flushSession(sid, cwd, { publicSince: () => '2000-01-01T00:00:00.000Z', syncToken: 'tok-0123456789abcdef', frontendUrl: 'https://f', repoFor: () => 'o/r', linkedRepo: () => 'o/r', fetchFn, filerCap: null } as any)
  assert.equal(out.status, 'done')
  const item = sent[0].items.find((i: any) => i.kind === 'tangent')
  assert.ok(item, 'tangent sent')
  assert.deepEqual(Object.keys(item.snapshot).sort(), ['decisions', 'openQuestions', 'running'])
  assert.ok(!JSON.stringify(item).includes(SECRET))
})

await t('incognito projects file nothing', async () => {
  const out = await flushSession(sid, cwd, { publicSince: () => null } as any)
  assert.equal(out.status, 'incognito')
})

await t('running is limited to the parked thread', () => {
  rec({ kind: 'work_opened', id: L.loopIds.work('a2'), owner: 'local:researcher', role: 'researcher', via: 'task', text: 'other work', thread: 'another thread', source: 'inferred', origin: 'tool' })
  const s = buildTangentSnapshot(L.readLoopRecords(sid, cwd), spec, 'why is the disk full')
  assert.ok(s.running.length === 1 && !s.running[0].includes('another thread'))
})

await t('a dismissed tangent stays closed when the thread is parked again', () => {
  const r = tangentRecord('why is the disk full', buildTangentSnapshot(L.readLoopRecords(sid, cwd), spec))!
  rec(r)
  rec({ kind: 'backlog_state', id: r.id, status: 'dismissed', handler: 'session' })
  rec(r)
  const item = L.foldLoops(L.readLoopRecords(sid, cwd)).get(r.id)!
  assert.equal(item.open, false)
})

console.log(`${pass} passed`)

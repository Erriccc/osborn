// A tested change becomes a ledger item for follow-through (#373).
// Run: npx tsx agent/tests/tested-change.test.ts
import assert from 'node:assert/strict'
import { testedChangeRecord, isTestPath } from '../src/tested-change.js'
import { fileableLoops, foldLoops, loopIds } from '../src/loops-ledger.js'
import { outboundDetail } from '../src/follow-through-client.js'

let n = 0
const t = (name: string, fn: () => void) => { try { fn(); n++; console.log('ok   ', name) } catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 } }

const RET = `RESULT: PASS
COMMAND: npx tsx agent/tests/x.test.ts
OUTPUT: 3 passed
EXPERIENCE: The Outputs tab is now called Files.
CHECK:
1. Open the app and look at the right drawer.
2. Confirm the tab reads "Files".
DONE WHEN:
- The tab label reads Files on desktop and mobile.
TEST FILES: agent/tests/x.test.ts, frontend/tests/tab.test.ts and /etc/passwd
UNFINISHED: none
ROOT CAUSE: n/a`

t('reads the sections of a tester return', () => {
  const r = testedChangeRecord(RET)!
  assert.equal(r.kind, 'tested_change')
  assert.equal(r.text, 'The Outputs tab is now called Files.')
  assert.deepEqual(r.detail!.steps, ['Open the app and look at the right drawer.', 'Confirm the tab reads "Files".'])
  assert.deepEqual(r.detail!.doneWhen, ['The tab label reads Files on desktop and mobile.'])
  assert.deepEqual(r.detail!.tests, ['agent/tests/x.test.ts', 'frontend/tests/tab.test.ts'])
  assert.equal(r.detail!.unfinished, undefined)
  assert.equal(r.detail!.result, 'PASS')
  assert.equal(r.source, 'inferred')
})

t('no EXPERIENCE section: nothing is recorded', () => {
  assert.equal(testedChangeRecord('RESULT: PASS\nOUTPUT: ok'), null)
})

t('unfinished work is kept; the next heading ends a section', () => {
  const r = testedChangeRecord('EXPERIENCE: Search finds notes.\nUNFINISHED: mobile layout still wraps\nOUTPUT: x')!
  assert.equal(r.detail!.unfinished, 'mobile layout still wraps')
  assert.ok(!r.text.includes('OUTPUT'))
})

t('secrets are redacted and paths that are not test files are refused', () => {
  const r = testedChangeRecord('EXPERIENCE: Login uses sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 now.\nTEST FILES: ../x.test.ts /abs/x.test.ts src/app.ts a/b.test.ts')!
  assert.ok(!r.text.includes('sk-ant-api03'))
  assert.deepEqual(r.detail!.tests, ['a/b.test.ts'])
  assert.ok(isTestPath('agent/tests/a-b.test.ts') && !isTestPath('a/..b.test.ts'))
})

t('the same change keeps one open ledger item with its newest sections until it is filed', () => {
  const a = testedChangeRecord(RET)!
  const b = testedChangeRecord(RET.replace('Confirm the tab reads "Files".', 'Check the tab again.'))!
  assert.equal(a.id, b.id); assert.equal(a.id, loopIds.tested(a.text!))
  const rec = (r: any, at: string) => ({ v: 1 as const, at, fg: true, ...r })
  const items = fileableLoops([rec(a, '2026-01-01T00:00:00Z'), rec(b, '2026-01-01T00:01:00Z')])
  assert.equal(items.length, 1)
  assert.equal(items[0].detail!.steps[1], 'Check the tab again.')
  const filed = foldLoops([rec(a, '2026-01-01T00:00:00Z'), rec({ kind: 'filed', id: a.id, url: 'https://github.com/o/r/issues/1' }, '2026-01-01T00:02:00Z'), rec(b, '2026-01-01T00:03:00Z')])
  assert.equal(filed.get(a.id)!.detail!.steps[1], 'Confirm the tab reads "Files".')
})

t('outboundDetail redacts each string before it leaves the machine', () => {
  const d = outboundDetail({ steps: ['use ghp_abcdefghijklmnopqrstuvwxyz0123456789ab'], doneWhen: [], tests: ['a.test.ts'], unfinished: 'x', result: 'FAIL' })
  assert.ok(!d.steps[0].includes('ghp_abc')); assert.deepEqual(d.tests, ['a.test.ts']); assert.equal(d.result, 'FAIL')
})
console.log(`${n} passed`)

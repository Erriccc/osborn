// Run: cd frontend && npx --yes tsx tests/tested-change-item.test.ts
// Spec (#373): a tested_change item carries the issue's sections; the route cleans them, files them to a public repo
// unless any of it sounds security-related, and a plain inferred item is still held there.
import assert from 'node:assert/strict'
import { cleanItem, mayFile } from '../src/lib/follow-through'
import { securityScreen } from '../src/lib/security-hold'
const securityHeld = async (items: any[], deps?: any) => { const { held, unjudged } = await securityScreen(items, deps); return new Set([...held, ...unjudged]) }

let n = 0
const t = (name: string, fn: () => void) => { try { fn(); n++; console.log('ok   ', name) } catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 } }

const raw = (over: any = {}) => ({
  key: 'abcdef012345', kind: 'tested_change', text: 'The Outputs tab is now called Files.', source: 'inferred', origin: 'tool',
  detail: { steps: ['Open the drawer.'], doneWhen: ['The tab reads Files.'], tests: ['agent/tests/x.test.ts', '../evil.test.ts', 'src/app.ts'], result: 'PASS' },
  ...over,
})

t('cleanItem keeps the sections and only valid test paths', () => {
  const it = cleanItem(raw())!
  assert.deepEqual(it.detail!.tests, ['agent/tests/x.test.ts'])
  assert.deepEqual(it.detail!.steps, ['Open the drawer.'])
  assert.equal(it.detail!.result, 'PASS')
})
t('a tested_change with no detail object is dropped', () => assert.equal(cleanItem(raw({ detail: undefined })), null))
t('detail on another kind is ignored', () => assert.equal(cleanItem(raw({ kind: 'open_loop' }))!.detail, undefined))
t('a public repo takes a tested change', () => assert.equal(mayFile(cleanItem(raw())!, false), true))
t('a public repo still holds an ordinary inferred item', () => assert.equal(mayFile(cleanItem(raw({ kind: 'open_loop', detail: undefined }))!, false), false))
// security-related wording is held (security-hold.ts, fail closed)
const held = async (it: any) => (await securityHeld([it], { classify: async () => '1: SAFE' })).has(it.key)
;(async () => {
  assert.equal(await held(cleanItem(raw({ text: 'Fixes an XSS hole in the tab label.' }))!), true)
  assert.equal(await held(cleanItem(raw({ detail: { steps: ['Try the auth bypass.'], doneWhen: [], tests: [] } }))!), true)
  n++; console.log('ok    a public repo holds one that sounds security-related')
  console.log(`${n} passed`)
})()

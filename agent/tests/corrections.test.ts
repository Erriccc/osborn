// Corrections: parse CORRECTION lines, count repeats across sessions, promote once.
// Run: npx tsx agent/tests/corrections.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { parseCorrectionLines, correctionKey, recordCorrections, correctionCounts, promotable, promoteCorrections } =
  await import('../src/corrections.js')

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}

const dir = mkdtempSync(join(tmpdir(), 'corrections-'))
let n = 0
const fresh = () => join(dir, `c${++n}.jsonl`)
const one = { turn: 3, wrong: 'used tabs', wanted: 'use two spaces' }

await t('parser reads well-formed lines and bullets', () => {
  const r = parseCorrectionLines(
    'CORRECTION: turn=3 | WRONG: used tabs | WANTED: use two spaces\n- CORRECTION: turn=12 | WRONG: a | WANTED: b\n',
  )
  assert.deepEqual(r, [
    { turn: 3, wrong: 'used tabs', wanted: 'use two spaces' },
    { turn: 12, wrong: 'a', wanted: 'b' },
  ])
})

await t('parser ignores malformed lines', () => {
  const r = parseCorrectionLines([
    'CORRECTION: turn=1 | WRONG: only wrong',
    'CORRECTION: turn=1 | WANTED: only wanted',
    'CORRECTION: turn=x | WRONG: a | WANTED: b',
    'CORRECTION: turn=2 | WRONG:  | WANTED: b',
    'CORRECTION: turn=2 | WRONG: a | WANTED:   ',
    'just some other text',
    '',
    'CORRECTION: turn=5 | WRONG: ok | WANTED: fine',
  ].join('\n'))
  assert.deepEqual(r, [{ turn: 5, wrong: 'ok', wanted: 'fine' }])
  assert.deepEqual(parseCorrectionLines(''), [])
})

await t('turn is optional', () => {
  assert.deepEqual(parseCorrectionLines('CORRECTION: WRONG: a | WANTED: b'), [{ turn: null, wrong: 'a', wanted: 'b' }])
})

await t('counts are per project and ignore rows before `since`', () => {
  const f = fresh()
  recordCorrections(f, 's1', [one], 1000, '/a')
  recordCorrections(f, 's2', [one], 2000, '/b')
  const k = correctionKey(one.wrong, one.wanted)
  assert.equal(correctionCounts(f, '/a').get(k)?.count, 1)
  assert.deepEqual(promotable(f, 2, '/a'), [])
  recordCorrections(f, 's3', [one], 3000, '/a')
  assert.deepEqual(promotable(f, 2, '/a'), [k])
  assert.deepEqual(promotable(f, 2, '/a', 2500), [])
})

await t('an unknown session is not recorded', () => {
  const f = fresh()
  assert.equal(recordCorrections(f, 'unknown', [one]), 0)
})

await t('key is 12 hex and stable under case, punctuation, whitespace', () => {
  const k = correctionKey('Used tabs', 'Use two spaces')
  assert.match(k, /^[0-9a-f]{12}$/)
  assert.equal(correctionKey('  used   TABS!! ', 'use, two spaces.'), k)
  assert.notEqual(correctionKey('used tabs', 'use four spaces'), k)
})

await t('one session repeating a correction is not promotable', async () => {
  const f = fresh()
  recordCorrections(f, 's1', [one, { ...one, turn: 9 }], 1000)
  recordCorrections(f, 's1', [one], 2000)
  const c = correctionCounts(f).get(correctionKey(one.wrong, one.wanted))
  assert.equal(c?.count, 1)
  assert.equal(c?.wrong, one.wrong)
  assert.equal(c?.wanted, one.wanted)
  assert.deepEqual(promotable(f), [])
})

await t('two sessions make it promotable; a one-off never is', async () => {
  const f = fresh()
  const other = { turn: 1, wrong: 'one-off wrong', wanted: 'one-off wanted' }
  recordCorrections(f, 's1', [one, other], 1000)
  recordCorrections(f, 's2', [one], 2000)
  const key = correctionKey(one.wrong, one.wanted)
  assert.equal(correctionCounts(f).get(key)?.count, 2)
  assert.deepEqual(promotable(f), [key])
  assert.deepEqual(promotable(f, 3), [])
})

await t('promote files once through post; second run files nothing', async () => {
  const f = fresh()
  recordCorrections(f, 's1', [one], 1)
  recordCorrections(f, 's2', [one], 2)
  const key = correctionKey(one.wrong, one.wanted)
  let calls = 0
  let seen: any[] = []
  const post = async (items: any[]) => {
    calls++; seen = items
    return items.map(i => ({ key: i.key, action: 'created' as const, url: 'https://github.com/o/r/issues/1' }))
  }
  const r = await promoteCorrections(f, post)
  assert.equal(r.filed, 1)
  assert.equal(calls, 1)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].key, key)
  assert.equal(seen[0].kind, 'correction')
  assert.equal(seen[0].source, 'inferred')
  assert.equal(seen[0].origin, 'system')
  assert.deepEqual(promotable(f), [])
  const r2 = await promoteCorrections(f, post)
  assert.equal(r2.filed, 0)
  assert.equal(calls, 1)
})

await t('post error records nothing and the next call retries', async () => {
  const f = fresh()
  recordCorrections(f, 's1', [one], 1)
  recordCorrections(f, 's2', [one], 2)
  let calls = 0
  const r = await promoteCorrections(f, async () => { calls++; return 'error' })
  assert.equal(r.filed, 0)
  assert.equal(promotable(f).length, 1)
  const r2 = await promoteCorrections(f, async items => {
    calls++
    return items.map(i => ({ key: i.key, action: 'created' as const, url: 'https://github.com/o/r/issues/2' }))
  })
  assert.equal(calls, 2)
  assert.equal(r2.filed, 1)
})

await t('held result stays unpromoted', async () => {
  const f = fresh()
  recordCorrections(f, 's1', [one], 1)
  recordCorrections(f, 's2', [one], 2)
  const r = await promoteCorrections(f, async items => items.map(i => ({ key: i.key, action: 'held' as const })))
  assert.equal(r.filed, 0)
  assert.equal(promotable(f).length, 1)
})

rmSync(dir, { recursive: true, force: true })
console.log(`\n${pass} passed`)

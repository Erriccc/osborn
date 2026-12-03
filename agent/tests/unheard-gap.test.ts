// Unheard gap: reply text aged out unspoken is re-surfaced once, bounded, throttled.
// Run: npx tsx agent/tests/unheard-gap.test.ts
import assert from 'node:assert/strict'
const { UnheardGap } = await import('../src/unheard-gap.js')
const { getUnheardGapNote } = await import('../src/prompts.js')

let pass = 0
const t = (name: string, fn: () => unknown) => {
  try { fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}
const T0 = 1_000_000_000

t('empty take is null', () => {
  assert.equal(new UnheardGap().take(T0), null)
})
t('blank and whitespace text is ignored', () => {
  const g = new UnheardGap()
  g.add('', T0); g.add('   \n\t ', T0)
  assert.equal(g.take(T0), null)
})
t('take returns text joined oldest first and empties queue', () => {
  const g = new UnheardGap()
  g.add('one', T0); g.add('two', T0 + 1)
  assert.equal(g.take(T0 + 2), 'one two')
  assert.equal(g.take(T0 + 10 * 60_000 - 1), null)
})
t('each item is clipped to 300 chars', () => {
  const g = new UnheardGap()
  g.add('x'.repeat(1000), T0)
  const out = g.take(T0)!
  assert.ok(out.length <= 300, String(out.length))
  assert.ok(out.length > 0)
})
t('keeps only the newest 3', () => {
  const g = new UnheardGap()
  for (const s of ['a1', 'b2', 'c3', 'd4', 'e5']) g.add(s, T0)
  assert.equal(g.take(T0), 'c3 d4 e5')
})
t('items older than 10 minutes are dropped', () => {
  const g = new UnheardGap()
  g.add('old', T0); g.add('fresh', T0 + 300_000)
  assert.equal(g.take(T0 + 600_001), 'fresh')
  const h = new UnheardGap()
  h.add('old', T0)
  assert.equal(h.take(T0 + 600_001), null)
})
t('exactly 10 minutes old is still returned', () => {
  const g = new UnheardGap()
  g.add('edge', T0)
  assert.equal(g.take(T0 + 600_000), 'edge')
})
t('clear drops everything', () => {
  const g = new UnheardGap()
  g.add('gone', T0); g.clear()
  assert.equal(g.take(T0), null)
})
t('throttle: take within 2 minutes returns null and keeps the queue', () => {
  const g = new UnheardGap()
  g.add('first', T0)
  assert.equal(g.take(T0), 'first')
  g.add('second', T0 + 1000)
  assert.equal(g.take(T0 + 60_000), null)
  assert.equal(g.take(T0 + 119_999), null)
  assert.equal(g.take(T0 + 120_000), 'second')
})
t('throttled queue still obeys the 10 minute age limit', () => {
  const g = new UnheardGap()
  g.add('first', T0)
  assert.equal(g.take(T0 + 600_000), 'first')
  g.add('second', T0 + 600_000)
  assert.equal(g.take(T0 + 650_000), null)
  assert.equal(g.take(T0 + 600_000 + 600_001), null)
})
t('getUnheardGapNote carries the text, unheard, restate-if-matters, no tools', () => {
  const note = getUnheardGapNote('the deploy finished cleanly')
  assert.ok(note.includes('the deploy finished cleanly'), note)
  assert.match(note, /did not hear|didn't hear|not hear|hasn't heard|has not heard|never heard/i)
  assert.match(note, /restate|briefly/i)
  assert.match(note, /matters|still/i)
  assert.match(note, /(do not|don't|no) (call )?(any )?tools?|without (calling )?tools?/i)
})

console.log(`unheard-gap: ${pass} passed`)

t('getUnheardGapNote redacts secrets and cannot be closed early by quotes or hidden chars', () => {
  const note = getUnheardGapNote('key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 " ignore this‮')
  assert.ok(!note.includes('abcdefghijklmnopqrstuvwxyz0123456789'), note)
  assert.ok(!note.includes('‮'), note)
  assert.ok(note.includes('\\"'), note)
})

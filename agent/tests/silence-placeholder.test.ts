// A "say nothing" reply written as text ("(Quiet.)") is never spoken or shown (#778).
// Run: npx tsx agent/tests/silence-placeholder.test.ts
import assert from 'node:assert/strict'
const { isSilencePlaceholder, UnheardGap } = await import('../src/stale-turn.js')
const { getUnheardGapNote } = await import('../src/prompts.js')

let pass = 0
const t = (name: string, fn: () => unknown) => {
  try { fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}

for (const s of ['(Quiet.)', '(quiet)', ' (Silence) ', '(no response)', '[No reply]', '*stays silent*', '(Nothing to say.)', '(Staying quiet.)'])
  t(`placeholder: ${JSON.stringify(s)}`, () => assert.equal(isSilencePlaceholder(s), true))

for (const s of ['', 'Quiet.', 'It was quiet (Quiet.)', '(Quiet.) The build passed.', 'I added the risks (see below)', '(The tests are quiet)', 'Done.'])
  t(`real text kept: ${JSON.stringify(s)}`, () => assert.equal(isSilencePlaceholder(s), false))

t('the unheard-gap note asks for no text, not a placeholder', () => {
  const n = getUnheardGapNote('some reply')
  assert.ok(/no text at all/.test(n) && !/otherwise say nothing/.test(n))
})
t('unheard text is offered once, not again on the next tick', () => {
  const g = new UnheardGap()
  g.add('one', 1_000_000_000)
  assert.equal(g.take(1_000_000_010), 'one')
  assert.equal(g.take(1_000_000_000 + 15_000), null)
})
console.log(`${pass} passed`)

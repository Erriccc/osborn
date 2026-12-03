// Intent pass (#853): stub-model checks. Run with `cd agent && npx tsx tests/intent-pass.test.ts`.
import assert from 'node:assert'
import { runIntentPass, parseIntentReply, offersChoice, isBareYes, buildIntentPrompt, INTENT_DEFAULTS } from '../src/intent-pass.js'

const stub = (reply: unknown) => async () => reply as string
const items = (o: unknown) => JSON.stringify({ items: o })

async function main() {
  // Single proposal + "Go ahead" maps to that proposal.
  const prop = 'I can add a retry to the upload route so it survives a flaky network. Want me to do that?'
  let r = await runIntentPass({ user: 'Go ahead', agent: prop }, stub(items([{ text: 'add a retry to the upload route so it survives a flaky network', kind: 'agreement', confirmedBy: 'Go ahead' }])))
  assert.equal(r.items.length, 1)
  assert.equal(r.items[0].kind, 'agreement')
  assert.equal(r.items[0].confirmedBy, 'Go ahead')

  // Two options plus "yeah" yields no agreement, even if the model claims one.
  const opts = 'Should I use Redis for the cache or keep it in memory?'
  assert.ok(offersChoice(opts))
  r = await runIntentPass({ user: 'yeah', agent: opts }, stub(items([{ text: 'use Redis for the cache', kind: 'agreement', confirmedBy: 'yeah' }])))
  assert.deepEqual(r.items, [])
  assert.ok(offersChoice('1. Fix the bug\n2. Rewrite the module'))
  assert.ok(!offersChoice(prop))

  // "no, do X instead" files X.
  r = await runIntentPass({ user: 'no, do the migration first instead', agent: prop }, stub(items([{ text: 'do the migration first', kind: 'correction' }])))
  assert.equal(r.items[0].text, 'do the migration first')
  r = await runIntentPass({ user: 'no, do the migration first instead', agent: prop }, stub(items([{ text: 'no', kind: 'correction' }])))
  assert.deepEqual(r.items, [])

  // Garbage, oversized, throwing and non-quoted output yields [].
  for (const bad of ['', 'not json', '{"items": 5}', 'null', '[]', '{"items":[{"text":5,"kind":"ask"}]}', 'x'.repeat(INTENT_DEFAULTS.maxReplyChars + 1), undefined, 42]) {
    assert.deepEqual((await runIntentPass({ user: 'remind me to ship it' }, stub(bad))).items, [], String(bad).slice(0, 20))
  }
  assert.deepEqual((await runIntentPass({ user: 'hi' }, async () => { throw new Error('boom') })).items, [])
  assert.deepEqual((await runIntentPass({ user: 'remind me to ship it' }, stub(items([{ text: 'a model rewrite', kind: 'ask' }])))).items, [], 'not the user\'s words')
  assert.deepEqual((await runIntentPass({ user: '  ' }, stub(items([])))).items, [])

  // Negated or partial-word quotes are not asks (agent-review on #900).
  assert.deepEqual((await runIntentPass({ user: "no, don't delete the branch" }, stub(items([{ text: 'delete the branch', kind: 'ask' }])))).items, [])
  assert.deepEqual((await runIntentPass({ user: 'leave the cache alone' }, stub(items([{ text: 'the cache', kind: 'ask' }])))).items, [])
  assert.deepEqual((await runIntentPass({ user: 'rebuild the cachebuster' }, stub(items([{ text: 'the cache', kind: 'ask' }])))).items, [])
  assert.equal((await runIntentPass({ user: 'please delete the branch' }, stub(items([{ text: 'delete the branch', kind: 'ask' }])))).items.length, 1)
  // A yes/no proposal stays a proposal; a question starting with a wh-word is a choice.
  assert.ok(!offersChoice('1. add the retry\n2. add a test\nWant me to go ahead?'))
  assert.ok(!offersChoice('Should I change how retries work?'))
  assert.ok(offersChoice('Which retry policy do you want?'))
  // maxItems 0 gives nothing.
  assert.deepEqual(parseIntentReply(items([{ text: 'one thing', kind: 'ask' }]), 'one thing', undefined, { maxItems: 0 }), [])

  // Ideas stay ideas; unknown kinds are dropped.
  r = await runIntentPass({ user: 'we should maybe cache the lookups' }, stub(items([{ text: 'cache the lookups', kind: 'idea' }, { text: 'cache', kind: 'bogus' }])))
  assert.deepEqual(r.items.map((i) => i.kind), ['idea'])

  // Long turns: clip, dedupe keeping the last restatement, at most maxItems.
  const user = 'one thing. two thing. three thing. four thing. five thing. six thing. one thing.'
  const many = ['one thing', 'two thing', 'three thing', 'four thing', 'five thing', 'six thing', 'one thing'].map((text) => ({ text, kind: 'ask' }))
  const out = parseIntentReply(items(many), user, undefined)
  assert.equal(out.length, INTENT_DEFAULTS.maxItems)
  assert.equal(out[out.length - 1].text, 'one thing')
  assert.equal(out.filter((i) => i.text === 'one thing').length, 1)
  const longUser = 'remind me to ' + 'x'.repeat(500)
  const clipped = parseIntentReply(items([{ text: longUser, kind: 'ask' }]), longUser, undefined)
  assert.equal(clipped[0].text.length, INTENT_DEFAULTS.maxItemChars)
  assert.equal(parseIntentReply(items(many), user, undefined, { maxItems: 2 }).length, 2, 'thresholds are settings')

  // Prompt carries the data as JSON strings.
  assert.ok(buildIntentPrompt('hi "there"', prop, [{ role: 'user', text: 'earlier' }]).includes('"hi \\"there\\""'))
  assert.ok(isBareYes('yeah do it') && !isBareYes('yeah and also rewrite the whole billing page tomorrow'))
  console.log('intent-pass: ok')
}
main().catch((e) => { console.error(e); process.exit(1) })

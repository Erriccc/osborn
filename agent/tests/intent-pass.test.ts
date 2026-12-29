// Intent pass (#853): stub-model checks. Run with `cd agent && npx tsx tests/intent-pass.test.ts`.
import assert from 'node:assert'
import { runIntentPass, parseIntentReply, offersChoice, isBareYes, buildIntentPrompt, asksOwnAction, INTENT_DEFAULTS } from '../src/intent-pass.js'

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

  // The agent asking leave for its own next step is not an item (#1149); a proposed piece of work still is.
  const own = 'The change is ready. Should I do the git step and open the PR?'
  assert.ok(asksOwnAction(own) && !asksOwnAction(prop))
  for (const q of ['Should I push it and open the PR?', 'Want me to run the tests?', 'Should I commit this?', 'Ok if I deploy now?', 'Shall I proceed?', 'Want me to continue?', 'Should I deploy to production?', 'Want me to quickly run the tests?', 'Can I push the branch?', 'Want me to run all the tests?', 'Should I continue with the migration?', 'Want me to proceed with the plan?', 'Should I... deploy?', 'Should I...deploy?', 'Should I…deploy?', 'Should I run the failing tests?', 'Should I run the passing tests?', 'Should I run existing tests?', 'Want me to deploy to staging?', 'Should I run the tests this morning?', 'Should I run the long-running tests?', 'Should I commit during the meeting?', 'Should I run the failing test during the meeting?', 'Should I run the passing tests during the meeting?', 'Should I run the failing test during the deploy?', 'Should I run the tests on the main branch one more time before lunch?', 'Should I run the failing test during the big morning meeting?', 'Should I run all of the unit tests in the repository before merging?', 'Want me to deploy this build to staging so the whole team can test it tonight?', 'Should I ship this hotfix straight to production before the customers wake up tomorrow morning?', 'Want me to proceed with merging the branches?', 'Want me to proceed with all of the migration work?', 'Should I proceed with all of the unit tests in the repository before merging?', 'Want me to proceed with running the failing tests during the meeting?', 'Want me to proceed with deploying to staging?', 'Want me to proceed with shipping this hotfix straight to production today?', 'Want me to proceed with committing this?', 'Release is ready. Want me to deploy this build to staging tonight so the whole team can check it first thing tomorrow morning?', 'Want me to deploy this build and check something before the team wakes up?', 'Should I run the tests and look at anything odd in the string handling?', 'Should I run all the tests in the suite?', 'Should I run the tests for the login module again?', 'Should I ship the fix for the broken checkout flow?', 'Should I commit the changes to the feature branch right?', 'Should I run the tests for the login module again before the big release tomorrow morning?', 'Should I commit the changes to the feature branch after the review passes later today please?', 'Should I ship the fix for the broken checkout flow on the main site today?']) assert.ok(asksOwnAction(q), q)
  for (const q of ['Want me to run; the tests?', 'Should I run: the tests?', 'Should I run — the tests?', 'Should I run the A vs. B tests?', 'Should I run the A/B tests?', 'Should I run the A versus B tests?', 'Should I run the A-vs-B tests?', 'Should I run the A/B/C tests?', 'Should I proceed: with running the tests?', 'Should I proceed — with running the tests?']) assert.ok(asksOwnAction(q), q)
  for (const q of ['Should I run user interviews for the feature launch next week?', 'Should I ship the kits for the beta testers in Ohio?']) assert.ok(!asksOwnAction(q), q)
  for (const q of ['Should  I run the tests?', 'Should\tI run the tests?', 'Want  me  to  run the tests?', 'Should I open the pull request?', 'Should I open a pull request?', 'Should I open the PR?', 'Should I deploy John’s branch?', 'Should I deploy café branch?', 'Should I deploy John\'s branch?']) assert.ok(asksOwnAction(q), q)
  for (const q of ['Should I merge duplicate vendor records in the supplier database?', 'Should I merge the two customer accounts into one?', 'Want me to run user interviews with five customers next week?', 'Want me to ship physical kits to beta testers in Ohio?', 'Should I commit funds to the community grant programme?', 'Want me to run paid ads on social media this month?', 'Should I merge the branch office into the downtown location?', 'Should I push the chairs against the wall in the conference room before the guests arrive tomorrow morning?', 'Should I push the sales presentation to all of the regional managers before the quarterly review tomorrow morning?', 'Should I run the test kitchen for the new menu this week?', 'Want me to run the dishwasher tonight after dinner?', 'Should I run the washing machine now?', 'Want me to run the vacuum before guests arrive?', 'Want me to run the full dishwasher tonight?', 'Want me to run the empty dishwasher tonight?', 'Should I run the dishwashers tonight?', 'Want me to run this dishwasher tonight?', 'Want me to run their dishwasher tonight?', 'Want me to run the dish washer tonight?', 'Should I run their vacuum before guests arrive?', 'Should I run this vacuum tonight?', 'Should I run that blender tonight?', 'Should I run his faucet tonight?', 'Should I run the big vacuum tonight?', 'Should I run the full vacuum tonight?', 'Should I run the vacuums tonight?', 'Should I run the blenders tonight?']) assert.ok(!asksOwnAction(q), q)
  for (const q of ['Should I deploy the app to staging in the cloud?', 'Should I run the app locally to check it?', 'Should I deploy the website to the staging server tonight?', 'Should I ship the release to the app store today?', 'Should I deploy the service to the production cluster now?', 'Should I run the server locally on port three thousand?']) assert.ok(asksOwnAction(q), q)
  assert.ok(asksOwnAction('Should I run the failing tests in the browser?'))
  // #1270: vacuum, blender and faucet are code nouns too unless the clause ends or a time word follows
  // #1263: code nouns that are also household words stay own actions
  for (const q of ['Should I run the vacuum on the database?', 'Should I run the blender render overnight?', 'Should I run the faucet server now?', 'Should I run the generator?', 'Should I run the race condition tests?', 'Should I run the race detector?', 'Should I run the kitchen-sink test suite?', 'Should I run the tap handler tests?']) assert.ok(asksOwnAction(q), q)
  for (const q of ['Want me to run the blender now?', 'Should I run the faucet?']) assert.ok(!asksOwnAction(q), q)
  // #1228: a second noun after the object makes an everyday compound, a work proposal
  for (const q of ['Should I ship the release party invites to the whole office staff this Friday evening?', 'Should I merge the branch party into the main office celebration next Friday evening?', 'Want me to ship the package holiday brochures to the travel agents across the region tomorrow?', 'Should I ship the release balloons to the whole office staff this Friday evening?', 'Should I merge the branch forms into the main office celebration next Friday evening?']) assert.ok(!asksOwnAction(q), q)
  for (const q of ['Want me to run user interviews with Dr. Smith and five customers next week in Ohio?', 'Want me to run user interviews with e.g. Dr. Smith and five customers next week in Ohio?']) assert.ok(!asksOwnAction(q), q)
for (const q of ['Want me to run user interviews at approx. five sites with customers next week in Ohio?', 'Want me to run user interviews approx. five customers next week?', 'Want me to run user interviews with the Dept. of Health and five customers next week?', 'Want me to run user interviews with j. smith and five customers next week in Ohio?', 'Want me to run user interviews in the U.S. with five customers next week in Ohio?', 'Want me to run user interviews with Fig. 5 and five customers next week in Ohio?', 'Want me to run user interviews at 5 p.m. with five customers next week in Ohio?']) assert.ok(!asksOwnAction(q), q)
  for (const q of ['Should I run; user interviews with five customers next week?', 'Should I run: user interviews with five customers next week?', 'Should I run — user interviews with five customers next week?', 'Should I ship; the kits for the beta testers in Ohio?', 'Should I merge; the two customer accounts into one?', 'Want me to ship: physical kits to beta testers in Ohio?']) assert.ok(!asksOwnAction(q), q)
  assert.ok(asksOwnAction('Should I run; the tests?'))
  assert.ok(asksOwnAction('Should I run the tests? I could also run user interviews with five customers next week in Ohio.'))
  assert.ok(asksOwnAction('I could run user interviews with five customers next week. Should I run the tests?'))
  assert.ok(!asksOwnAction('Want me to open a pull request template file in the repo?'))
  for (const q of ['Should I ship the release through the party planning committee for approval next Friday evening?', 'Should I ship the release through the legal department for approval next week?', 'Should I run the release through the review board for sign-off this Friday?', 'Should I merge the branch through the compliance team for approval next Monday morning?', 'Should I run the tests between the two party venues for the office celebration?', 'Should I deploy the release between the two holidays for the team party next month?']) assert.ok(!asksOwnAction(q), q)
  for (const q of ['Should I run the tests before merging?', 'Should I run the tests through the pipeline before merging?', 'Should I run the tests between the two deploys before merging?', 'Should I run the tests per the checklist before merging today?', 'Should I run the tests under the CI config before merging?', 'Should I run the tests five times before merging?', 'Should I run the tests three times before merging?', 'Should I run the tests ten times before merging?', 'Should I run the tests eleven times before merging?', 'Should I run the tests twelve times before merging?', 'Should I run the tests twenty times before merging?', 'Should I run the tests a dozen times before merging?', 'Should I run the tests a hundred times before merging?', 'Should I run the tests thirty times before merging?', 'Should I run the tests forty times before merging?', 'Should I run the tests fifty times before merging?', 'Should I run the tests ninety times before merging?', 'Should I run the tests thirty five times before merging?']) assert.ok(asksOwnAction(q), q)
  for (const q of ['Want me to add a retry to the deploy script?', 'Should I add a deploy button to the settings page?', 'Want me to write a commit message template for the repo?', 'Should I build a dashboard for deploy status?', 'Want me to create a merge conflict resolver tool?', 'Should I add tests for the deploy pipeline?', 'Want me to document how to run the build locally?', 'Should I ship a new onboarding flow?', 'Want me to open a PR template file in the repo?', 'Want me to refactor the auth module and then run the tests to verify?', 'Want me to proceed with adding a retry?', 'Want me to continue building the importer?', 'Want me to deploy a new landing page?', 'Should I ship the new onboarding flow?', 'Want me to continue with the migration and add a retry to the upload route?', 'Want me to proceed with running a new benchmark suite for the importer?', 'Want me to proceed with deploying a new landing page?', 'Want me to run, user interviews with five customers next week in Ohio?', 'Want me to run user interviews,with five customers next week in Ohio?', 'Want me to run user interviews,, with five customers next week in Ohio?', 'Want me to run user interviews, with five customers next week in Ohio?', 'Should I run user interviews with five customers, next week in Ohio?', 'Want me to run user interviews with five customers next week in Ohio?', 'Want me to proceed with running user interviews with five customers next week?', 'Want me to proceed with shipping physical kits to beta testers in Ohio?', 'Want me to proceed with merging duplicate vendor records in the supplier database?', 'Want me to proceed with pushing the chairs against the wall in the conference room tomorrow?']) assert.ok(!asksOwnAction(q), q)
  r = await runIntentPass({ user: 'sure', agent: own }, stub(items([{ text: 'do the git step and open the PR', kind: 'agreement', confirmedBy: 'sure' }])))
  assert.deepEqual(r.items, [])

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
  // #1250: an -ly adverb or a digit after the object noun must not revive an everyday compound.
  for (const q of ['Should I ship the release eagerly awaited party invites to the whole office staff Friday?', 'Should I ship the release 2026 party invites to the whole office staff this Friday evening?', 'Want me to run the test carefully designed customer survey for the new menu this week?']) assert.ok(!asksOwnAction(q), q)
  for (const q of ['Should I run the tests carefully and report back?', 'Should I run the tests 3 times?', 'Want me to run the tests again carefully for the login module?']) assert.ok(asksOwnAction(q), q)
  console.log('intent-pass: ok')
}
main().catch((e) => { console.error(e); process.exit(1) })

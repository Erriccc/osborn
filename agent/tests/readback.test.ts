// Read-back state machine (#854): `cd agent && npx tsx tests/readback.test.ts`.
import assert from 'node:assert'
import { newReadback, addCandidates, offer, answer, silence, looseEnds, classifyReply } from '../src/readback.js'
const confirmedItems = (st: any) => st.items.filter((i: any) => i.status === 'confirmed')
import { getReadbackNote } from '../src/prompts.js'

const base = () => addCandidates(newReadback(), [{ text: 'rotate the staging key' }, { text: 'add a retry to the upload route' }])

// confirm: a clear yes covers the batch.
{
  const o = offer(base())
  assert.equal(o.say, "I'm filing two things: rotate the staging key and add a retry to the upload route. Say yes to file them.")
  const r = answer(o.state, 'yes please')
  assert.equal(r.kind, 'cover')
  assert.equal(r.confirmed.length, 2)
  assert.equal(confirmedItems(r.state).length, 2)
  assert.equal(answer(offer(base()).state, 'go ahead').confirmed.length, 2)
}
// at most 3 per read-back, the rest wait.
{
  const s = addCandidates(newReadback(), ['a one thing', 'b two thing', 'c three thing', 'd four thing'].map((text) => ({ text })))
  const o = offer(s)
  assert.equal(o.offered.length, 3)
  assert.equal(offer(o.state).say, null) // one at a time
}
// filler yes: nothing confirmed, counts as an unanswered offer.
{
  const r = answer(offer(base()).state, 'yeah')
  assert.equal(r.kind, 'filler')
  assert.equal(r.confirmed.length, 0)
  assert.equal(confirmedItems(r.state).length, 0)
  assert.ok(r.state.items.every((i) => i.status === 'candidate'))
}
// silence once: stays local, offered once more; silence twice: parked on the loose-ends list.
{
  let s = silence(offer(base()).state)
  assert.ok(s.items.every((i) => i.status === 'candidate' && i.offers === 1))
  assert.equal(confirmedItems(s).length, 0)
  const again = offer(s)
  assert.ok(again.say)
  s = silence(again.state)
  assert.equal(looseEnds(s).length, 2)
  assert.equal(offer(s).say, null) // never offered a third time
  assert.equal(confirmedItems(s).length, 0)
}
// public item: a bare yes does not confirm it; a yes that names it does.
{
  const s = addCandidates(newReadback(), [{ text: 'publish the release notes' }, { text: 'tidy the readme' }])
  let r = answer(offer(s).state, 'yes please')
  assert.deepEqual(r.confirmed.map((i) => i.text), ['tidy the readme'])
  assert.equal(r.state.items.find((i) => i.text.startsWith('publish'))!.status, 'candidate')
  r = answer(offer(s).state, 'yes, publish the release notes')
  assert.deepEqual(r.confirmed.map((i) => i.text), ['publish the release notes'])
  assert.ok(offer(s).say!.includes('say what it is'))
}
// a yes naming one item confirms only that one; no drops; unrelated talk confirms nothing.
{
  const r = answer(offer(base()).state, 'yes, the retry one')
  assert.deepEqual(r.confirmed.map((i) => i.text), ['add a retry to the upload route'])
  const n = answer(offer(base()).state, 'no, leave it')
  assert.ok(n.state.items.every((i) => i.status === 'dropped'))
  assert.equal(offer(n.state).say, null)
  const o = answer(offer(base()).state, 'what is the weather like')
  assert.equal(o.confirmed.length, 0)
  assert.equal(classifyReply('mhm', []), 'filler')
}
// nothing is filed without a yes: confirmed stays empty through every non-yes path; duplicates are not added twice.
{
  let s = base()
  assert.equal(confirmedItems(s).length, 0)
  s = addCandidates(s, [{ text: 'Rotate the staging key.' }])
  assert.equal(s.items.length, 2)
  s = answer(offer(s).state, 'hmm okay').state
  assert.equal(confirmedItems(s).length, 0)
  assert.equal(answer(newReadback(), 'yes').confirmed.length, 0) // a yes with nothing offered
}
// silence parks on the second unanswered read-back, not the first.
{
  const once = silence(offer(base()).state)
  assert.equal(looseEnds(once).length, 0, 'one silence re-queues, it does not park')
  assert.equal(looseEnds(silence(offer(once).state)).length, 2)
  // A read-back with a one-offer budget (the last one of a session) parks at once.
  const last = { maxOffers: 1 }
  assert.equal(looseEnds(silence(offer(base(), last).state, last)).length, 2)
}
// a no drops the batch, never a guess at what it keeps.
assert.equal(answer(offer(base()).state, 'no, just the retry one').kind, 'no')
// a risky item needs its own word, not just a shared noun.
{
  const s = addCandidates(newReadback(), [{ text: 'publish the release notes' }])
  assert.equal(answer(offer(s).state, 'yes, tidy the release notes').confirmed.length, 0)
  assert.equal(answer(offer(s).state, 'yes, publish the release notes').confirmed.length, 1)
}
// the note quotes the sentence as data.
assert.match(getReadbackNote('I\'m filing one thing: "x". Say yes to file it.'), /^\[NOTIFICATION\] Ask the user this, word for word/)
// an exclusion after the yes confirms nothing, even when it names an item.
{
  const s2 = addCandidates(newReadback(), [{ text: 'add a retry to the upload route' }, { text: 'publish the release notes' }])
  assert.equal(answer(offer(s2).state, "yeah, but not the retry one").confirmed.length, 0)
  assert.equal(answer(offer(s2).state, "yes, don't publish the release notes").confirmed.length, 0)
  assert.equal(classifyReply("yes, don't publish the release notes", offer(s2).offered), 'other')
}

// #1122: a lone non-yes word is not a cover; naming needs a distinguishing word and every risky action.
{
  for (const w of ['please', 'them', 'all', 'those']) {
    const r = answer(offer(base()).state, w)
    assert.equal(r.confirmed.length, 0, `a lone "${w}" confirms nothing`)
    assert.notEqual(r.kind, 'cover')
  }
  assert.equal(answer(offer(base()).state, 'file them').confirmed.length, 2)
  const two = addCandidates(newReadback(), [{ text: 'rotate the staging key' }, { text: 'rotate the staging database' }])
  assert.deepEqual(answer(offer(two).state, 'yes, rotate the staging key').confirmed.map((i) => i.text), ['rotate the staging key'])
  const comp = addCandidates(newReadback(), [{ text: 'delete the backup and publish the notes' }])
  assert.equal(answer(offer(comp).state, 'yes, delete it').confirmed.length, 0)
  assert.equal(answer(offer(comp).state, 'yes, delete the backup and publish the notes').confirmed.length, 1)
  const mail = addCandidates(newReadback(), [{ text: 'send an email to the team' }])
  assert.equal(answer(offer(mail).state, 'yes, email the team').confirmed.length, 1)
}
console.log('readback: ok')

// The sentence must ask for a word the classifier accepts. "OK?" invited "ok", which is filler on purpose, so the
// read-back asked a question whose natural answer confirmed nothing and the item came back a minute later.
{
  const say = offer(base()).say!
  const word = say.match(/Say (\w+) to file/)
  assert.ok(word, `the read-back names the word that confirms: ${say}`)
  const st = offer(base())
  assert.equal(answer(st.state, word![1]).confirmed.length, 2, `"${word![1]}" alone must cover the batch`)
  // And the words it does not ask for still confirm nothing: a grunt is not a yes to filing a batch.
  for (const grunt of ['ok', 'okay', 'sure', 'yeah', 'mhm']) {
    assert.equal(classifyReply(grunt, offer(base()).offered), 'filler', `${grunt} is filler`)
    assert.ok(!say.toLowerCase().includes(` ${grunt}?`), `the sentence must not invite "${grunt}"`)
  }
}

// #1128: "excluding/minus/leave" exclusions, nominalised risky actions, and a subset item named by its superset.
{
  const two = addCandidates(newReadback(), [{ text: 'delete the backup' }, { text: 'delete the archive' }])
  for (const r of ['yes, delete the backup excluding the archive one', 'yes, delete the backup minus the archive', 'yes, delete the backup and leave the archive']) {
    assert.equal(answer(offer(two).state, r).confirmed.length, 0, `exclusion "${r}" confirms nothing`)
  }
  for (const text of ['schedule the deletion of the prod backup', 'publication of the release notes', 'deployment of the build', 'publishing the post', 'merging the branch', 'removal of the old key']) {
    const st = addCandidates(newReadback(), [{ text }])
    assert.equal(answer(offer(st).state, 'yes please').confirmed.length, 0, `bare yes does not confirm risky "${text}"`)
  }
  const del = addCandidates(newReadback(), [{ text: 'schedule the deletion of the prod backup' }])
  assert.equal(answer(offer(del).state, 'yes, delete the prod backup').confirmed.length, 1, 'naming the verb names the nominalised item')
  const sub = addCandidates(newReadback(), [{ text: 'delete the backup' }, { text: 'delete the backup copy' }])
  assert.deepEqual(answer(offer(sub).state, 'yes, delete the backup copy').confirmed.map((i) => i.text), ['delete the backup copy'])
}
console.log('readback #1128: ok')

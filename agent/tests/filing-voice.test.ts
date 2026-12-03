import assert from 'node:assert/strict'
import { matchFilingCommand, planFiling, filingAnswer, spokenRepo, sayFilingChanged, noRepoNotice, PUBLIC_MODE_NOTE } from '../src/filing-voice.js'

assert.equal(spokenRepo('erriccc slash osborn'), 'erriccc/osborn')
assert.equal(spokenRepo('acme/my-repo.js'), 'acme/my-repo.js')
assert.equal(spokenRepo('acme slash my dash repo'), 'acme/my-repo')
assert.equal(spokenRepo('just words'), null)

assert.deepEqual(matchFilingCommand('Link this project to Erriccc/osborn.'), { kind: 'link', repo: 'erriccc/osborn' })
assert.deepEqual(matchFilingCommand('hey osborn, link this project to erriccc slash osborn please'), { kind: 'link', repo: 'erriccc/osborn' })
assert.deepEqual(matchFilingCommand('turn filing on'), { kind: 'on' })
assert.deepEqual(matchFilingCommand('Turn filing off.'), { kind: 'off' })
assert.equal(matchFilingCommand('keep this project private'), null)
assert.equal(matchFilingCommand('make this project public'), null)
assert.equal(matchFilingCommand('link this project to the billing team'), null)
assert.equal(matchFilingCommand('is filing on for this project'), null)
assert.equal(matchFilingCommand('turn filing on and then refactor the whole auth module and run every test'), null)

// A link reads back project and repo and waits for a yes.
const link = planFiling({ kind: 'link', repo: 'a/b' }, { on: false }, '/workspace/proj')
assert.ok(link.say.includes('proj') && link.say.includes('a/b'))
assert.deepEqual(link.pending, { kind: 'link', repo: 'a/b' })

assert.ok(link.say.includes(PUBLIC_MODE_NOTE))
// A link to another repo wins over the folder's own origin, so it is read back.
const orig = planFiling({ kind: 'link', repo: 'a/b' }, { on: true, repo: 'x/y', via: 'origin' }, '/w/p')
assert.deepEqual(orig.pending, { kind: 'link', repo: 'a/b' })

// On with no repo asks for one and changes nothing.
const on = planFiling({ kind: 'on' }, { on: false }, '/w/p')
assert.equal(on.pending, undefined)
assert.match(on.say, /Which repo/)
assert.deepEqual(planFiling({ kind: 'on' }, { on: false, repo: 'a/b' }, '/w/p').pending, { kind: 'mode', mode: 'public' })
assert.equal(planFiling({ kind: 'on' }, { on: true, repo: 'a/b' }, '/w/p').pending, undefined)
// An unlinked clone reads back its origin, and the yes turns filing on (saved as the link).
const offered = planFiling({ kind: 'on' }, { on: false, offer: 'o/n' }, '/w/p')
assert.match(offered.say, /filing to o\/n/)
assert.deepEqual(offered.pending, { kind: 'mode', mode: 'public' })
assert.deepEqual(planFiling({ kind: 'off' }, { on: true, repo: 'a/b' }, '/w/p').pending, { kind: 'mode', mode: 'incognito' })
assert.equal(planFiling({ kind: 'off' }, { on: false }, '/w/p').pending, undefined)

assert.equal(filingAnswer('Yes.'), true)
assert.equal(filingAnswer('no'), false)
assert.equal(filingAnswer('what about tomorrow'), null)

assert.match(sayFilingChanged({ kind: 'link', repo: 'a/b' }, true), /linked to a\/b/)
assert.match(sayFilingChanged({ kind: 'mode', mode: 'incognito' }, false), /couldn't save/)
assert.match(noRepoNotice(1), /One follow-through item is not being filed/)
assert.match(noRepoNotice(3), /3 follow-through items/)
console.log('filing-voice: ok')

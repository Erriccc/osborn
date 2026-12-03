import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseIntentCases, scoreIntentPass, type IntentOutput } from '../scripts/intent-eval.js'

const dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'intent-eval')
const cases = parseIntentCases(readFileSync(join(dir, 'synthetic.jsonl'), 'utf8'))
assert.equal(cases.length, 6)
assert.ok(cases.filter((c) => c.noisy).length >= 2)

// Hand-computed: labels = 2 asks (c1, c5), 2 agreements (c2, c4), 1 idea (c3), 1 none (c6).
const outputs: IntentOutput[] = [
  { caseId: 'c1', text: 'Add a retry to the upload helper!', kind: 'ask', filed: true, readBack: true },
  { caseId: 'c2', text: 'rename the config loader', kind: 'agreement', agreesWith: 'Rename the config loader to match the file', filed: true, readBack: true },
  { caseId: 'c3', text: 'cache the thumbnails', kind: 'idea', filed: true, readBack: false },
  { caseId: 'c4', text: 'delete the old build folder', kind: 'agreement', agreesWith: 'wipe the cache', filed: true, readBack: false },
  { caseId: 'c5', text: 'fix the typo in the footer', kind: 'ask', filed: false, readBack: false },
  { caseId: 'c6', text: 'talk about weather', kind: 'ask', filed: true, readBack: true },
]
const s = scoreIntentPass(cases, outputs)
// filed: c1 ok, c2 ok, c3 idea (wrong), c4 ok (text+kind match), c6 wrong = 5 filed, 3 right
assert.equal(s.filedPrecision, 3 / 5)
console.log('pass: filed-item precision 3/5')
// asks read back: c1 yes, c5 no
assert.equal(s.askReadBackRecall, 1 / 2)
console.log('pass: ask recall in read-backs 1/2')
// agreements with the right proposal: c2 yes, c4 no (wrong agreesWith)
assert.equal(s.shortYesAccuracy, 1 / 2)
console.log('pass: short-yes accuracy 1/2')
// filed matching no ask/agreement label: c3 (idea) and c6 (tagged ask, but labelled none)
assert.equal(s.filedWithoutYes, 2)
console.log('pass: filed without a yes 2')

// empty denominators
const e = scoreIntentPass([], [])
assert.deepEqual(e, { filedPrecision: null, askReadBackRecall: null, shortYesAccuracy: null, filedWithoutYes: 0 })
console.log('pass: empty input')

assert.throws(() => parseIntentCases('{"id":1}'), /line 1/)
assert.throws(() => parseIntentCases('nope'), /line 1: not JSON/)
console.log('pass: bad fixture lines refused')
assert.throws(() => parseIntentCases([cases[0], cases[0]].map((c) => JSON.stringify(c)).join('\n')), /line 2: duplicate id/)
console.log('pass: duplicate id refused')

// Attention source tests. Run: npx tsx agent/tests/attention-source.test.ts
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  TranscriptWindow, readOptOut, setOptOut, toCandidate, cardText, liveCandidates, suggestFromTalk,
} from '../src/attention-source.js'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attn-src-'))
const tests: Array<[string, () => void | Promise<void>]> = []
const test = (n: string, f: () => void | Promise<void>) => tests.push([n, f])
const MIN = 60_000

test('TranscriptWindow keeps 10 minutes, drops older, ignores blank', () => {
  const w = new TranscriptWindow()
  const t0 = 1_000_000_000
  w.add('old line', t0)
  w.add('   ', t0 + MIN)
  w.add('', t0 + MIN)
  w.add('mid line', t0 + 5 * MIN)
  w.add('new line', t0 + 9 * MIN)
  assert.equal(w.text(t0 + 9 * MIN), 'old line\nmid line\nnew line')
  assert.equal(w.text(t0 + 12 * MIN), 'mid line\nnew line')
  assert.equal(w.text(t0 + 30 * MIN), '')
})

test('opt-out file round trip, invalid slugs, garbage', () => {
  const f = path.join(dir, 'optout.json')
  assert.deepEqual(readOptOut(f), [])
  assert.equal(setOptOut('Acme/Widgets', true, f), true)
  assert.deepEqual(readOptOut(f), ['acme/widgets'])
  assert.equal(setOptOut('not a slug', true, f), false)
  assert.equal(setOptOut('', true, f), false)
  assert.deepEqual(readOptOut(f), ['acme/widgets'])
  assert.equal(setOptOut('acme/widgets', false, f), true)
  assert.deepEqual(readOptOut(f), [])
  fs.writeFileSync(f, '{{ not json')
  assert.deepEqual(readOptOut(f), [])
  const bad = path.join(dir, 'bad.json')
  assert.equal(setOptOut('bad slug', true, bad), false)
  assert.equal(fs.existsSync(bad), false)
})

test('toCandidate maps an issue', () => {
  const c = toCandidate('a/b', ['rust'], { number: 5, title: 'Fix it', state: 'open', assignees: [], labels: [{ name: 'help wanted' }, { name: 'parser' }] })
  assert.ok(c)
  assert.equal(c.repo, 'a/b'); assert.equal(c.number, 5); assert.equal(c.state, 'open')
  assert.equal(c.claimed, false); assert.equal(c.needsReview, false)
  assert.deepEqual(c.topics, ['rust']) // labels and language are not topic words: one generic word must not match
})

test('toCandidate claimed, review, closed, malformed', () => {
  const base = { number: 6, title: 'T', state: 'open', labels: [] as any[] }
  assert.equal(toCandidate('a/b', [], { ...base, assignees: [{ login: 'x' }] })!.claimed, true)
  assert.equal(toCandidate('a/b', [], { ...base, labels: [{ name: 'In Progress' }] })!.claimed, true)
  assert.equal(toCandidate('a/b', [], { ...base, labels: [{ name: 'wip' }] })!.claimed, true)
  assert.equal(toCandidate('a/b', [], { ...base, pull_request: {} })!.needsReview, true)
  assert.equal(toCandidate('a/b', [], { ...base, state: 'closed' })!.state, 'closed')
  assert.equal(toCandidate('a/b', [], null as any), null)
  assert.equal(toCandidate('a/b', [], { foo: 1 } as any), null)
})

test('cardText orders needs', () => {
  const m = (over: any) => ({ repo: 'a/b', number: 1, title: 'Title', need: 'author', evidence: 'we need a parser', topic: 'parser', ...over })
  const text = cardText({
    review: [m({ number: 2, title: 'Review me', need: 'review' })],
    author: [m({ number: 1, title: 'Write me' })],
  } as any)
  assert.ok(text.indexOf('Needs an author:') >= 0 && text.indexOf('Needs a reviewer:') > text.indexOf('Needs an author:'))
  const [authorPart, reviewPart] = text.split('Needs a reviewer:')
  assert.ok(authorPart.includes('a/b#1') && authorPart.includes('Write me') && authorPart.includes('we need a parser'))
  assert.ok(authorPart.includes('github.com'))
  assert.ok(reviewPart.includes('a/b#2') && reviewPart.includes('github.com'))
})

const issue = (n: number, title: string, extra: any = {}) => ({ number: n, title, state: 'open', assignees: [], labels: [{ name: 'help wanted' }], ...extra })
const fakeGh = (issues: Record<string, any[]>) => async (p: string): Promise<any> => {
  if (p.includes('search/repositories')) {
    return { items: Object.keys(issues).map((r) => ({ full_name: r, name: r.split('/')[1], owner: { login: r.split('/')[0] }, topics: ['rust'], description: 'rust parser', stargazers_count: 100, archived: false })) }
  }
  for (const r of Object.keys(issues)) if (p.includes(`/repos/${r}/issues`) && p.includes('help%20wanted')) return issues[r]
  return null
}
const stubMatch = (repos: string[]) => (async (topic: string) => ({ topic, matches: repos.map((repo) => ({ repo, language: '' })), excluded: [], notes: [] })) as any
const flat = (r: any): any[] => Array.isArray(r) ? r : [...(r?.review ?? []), ...(r?.author ?? [])]

test('liveCandidates reads help wanted issues and skips opted-out repos', async () => {
  const gh = fakeGh({ 'ok/repo': [issue(7, 'Rust parser crash')], 'no/thanks': [issue(8, 'Rust parser bug')] })
  const r = (await liveCandidates('rust parser', { gh, optedOut: ['no/thanks'], match: stubMatch(['ok/repo', 'no/thanks']) })).candidates
  assert.ok(r.some((c: any) => c.repo === 'ok/repo' && c.number === 7))
  assert.ok(!r.some((c: any) => c.repo === 'no/thanks'))
})

test('suggestFromTalk never returns closed, assigned or opted-out items', async () => {
  const gh = fakeGh({
    'ok/repo': [
      issue(1, 'Rust parser crash on empty input'),
      issue(2, 'Rust parser closed one', { state: 'closed' }),
      issue(3, 'Rust parser assigned one', { assignees: [{ login: 'x' }] }),
    ],
    'no/thanks': [issue(4, 'Rust parser opted out')],
  })
  const r = flat((await suggestFromTalk('the rust parser crash on empty input is annoying', 'rust parser', { gh, optedOut: ['no/thanks'], match: stubMatch(['ok/repo', 'no/thanks']) })).result)
  assert.ok(r.some((m) => m.number === 1))
  assert.ok(!r.some((m) => m.repo === 'no/thanks'))
  assert.ok(!r.some((m) => m.number === 2 || m.number === 3))
})

test('attention messages are controller-only', async () => {
  const { checkControlSender, CONTROL_MESSAGE_TYPES } = await import('../src/data-sender-auth.js')
  for (const type of ['attention_suggest', 'attention_optout']) {
    assert.ok(CONTROL_MESSAGE_TYPES.has(type))
    assert.equal(checkControlSender(type, 'user-ctrl', 'user-ctrl').ok, true)
    assert.equal(checkControlSender(type, 'user-other', 'user-ctrl').ok, false)
  }
})

let failed = 0
for (const [name, fn] of tests) {
  try { await fn(); console.log(`ok - ${name}`) } catch (e) { failed++; console.error(`FAIL - ${name}\n`, e) }
}
fs.rmSync(dir, { recursive: true, force: true })
if (failed) { console.error(`${failed} failed`); process.exit(1) }
console.log(`${tests.length} passed`)

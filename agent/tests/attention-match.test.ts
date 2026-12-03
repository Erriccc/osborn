// Attention matcher tests. Run: npx tsx agent/tests/attention-match.test.ts
import assert from 'node:assert/strict'
import { matchTranscript, type AttentionCandidate } from '../src/attention-match.js'

const TRANSCRIPT = [
  'We should rewrite the rust compiler pass for borrow checking.',
  'Our kubernetes operators keep leaking reconcile loops.',
  'I am also learning svelte for the dashboard.',
  'Lunch was great today.',
].join(' ')

const c = (over: Partial<AttentionCandidate> & { repo: string; number: number }): AttentionCandidate => ({
  title: 'Something generic', state: 'open', claimed: false, needsReview: false, topics: [], ...over,
})

const candidates: AttentionCandidate[] = [
  c({ repo: 'rust-lang/rust', number: 1, topics: ['rust'], needsReview: true }),
  c({ repo: 'rust-lang/rust', number: 2, topics: ['rust'] }),
  c({ repo: 'rust-lang/rust', number: 3, topics: ['rust'], state: 'closed' }),
  c({ repo: 'rust-lang/rust', number: 4, topics: ['rust'], claimed: true }),
  c({ repo: 'kubernetes-sigs/operator-sdk', number: 10, topics: ['kubernetes'] }),
  c({ repo: 'cloud/k8s-tools', number: 11, topics: ['kubernetes'] }),
  c({ repo: 'sveltejs/svelte', number: 20, topics: ['svelte'], needsReview: true }),
  c({ repo: 'SvelteJS/Kit', number: 21, topics: ['svelte'] }),
  c({ repo: 'old/cobol', number: 30, topics: ['cobol'] }),
  c({ repo: 'acme/widgets', number: 40, title: 'Operators reconcile deadlock' }),
  c({ repo: 'acme/kubernetes', number: 41, title: 'Operators fail on startup' }),
  c({ repo: 'acme/rust', number: 42 }),
  c({ repo: 'acme/tools', number: 43, title: 'Rust enhancement documentation', topics: [] }),
]

const tests: Array<[string, () => void]> = []
const test = (n: string, f: () => void) => tests.push([n, f])

const run = (opts?: Parameters<typeof matchTranscript>[2], cands = candidates) =>
  matchTranscript(TRANSCRIPT, cands, opts)
const all = (r: ReturnType<typeof run>) => [...r.review, ...r.author]
const find = (r: ReturnType<typeof run>, repo: string, n: number) =>
  all(r).find((m) => m.repo === repo && m.number === n)

test('three topics each propose issues with evidence', () => {
  const r = run({ optedOut: ['sveltejs/kit'] })
  for (const [repo, n, word] of [
    ['rust-lang/rust', 1, 'rust'],
    ['kubernetes-sigs/operator-sdk', 10, 'kubernetes'],
    ['sveltejs/svelte', 20, 'svelte'],
  ] as const) {
    const m = find(r, repo, n)
    assert.ok(m, `${repo}#${n} proposed`)
    assert.ok(TRANSCRIPT.includes(m.evidence), 'evidence is a substring of the transcript')
    assert.ok(m.evidence.toLowerCase().includes(word), 'evidence contains the topic word')
    assert.ok(m.topic.length > 0)
  }
})

test('every match carries evidence from the transcript', () => {
  for (const m of all(run())) {
    assert.ok(m.evidence.length > 0)
    assert.ok(TRANSCRIPT.includes(m.evidence), `${m.repo}#${m.number} evidence in transcript`)
  }
})

test('closed and claimed issues never appear', () => {
  const r = run()
  assert.equal(find(r, 'rust-lang/rust', 3), undefined)
  assert.equal(find(r, 'rust-lang/rust', 4), undefined)
})

test('opted-out repo never appears, compared case-insensitively', () => {
  for (const out of ['sveltejs/kit', 'SVELTEJS/KIT', 'SvelteJS/Kit']) {
    const r = run({ optedOut: [out] })
    assert.ok(!all(r).some((m) => m.repo.toLowerCase() === 'sveltejs/kit'), out)
    assert.ok(find(r, 'sveltejs/svelte', 20), 'other repos unaffected')
  }
  assert.ok(find(run(), 'SvelteJS/Kit', 21), 'appears when not opted out')
  const whole = run({ optedOut: new Set(['rust-lang/rust']) })
  assert.ok(!all(whole).some((m) => m.repo === 'rust-lang/rust'))
})

test('review and author needs are listed separately', () => {
  const r = run()
  assert.ok(r.review.length > 0 && r.author.length > 0)
  assert.ok(r.review.every((m) => m.need === 'review'))
  assert.ok(r.author.every((m) => m.need === 'author'))
  assert.ok(r.review.some((m) => m.repo === 'rust-lang/rust' && m.number === 1))
  assert.ok(r.review.some((m) => m.repo === 'sveltejs/svelte' && m.number === 20))
  assert.ok(r.author.some((m) => m.repo === 'rust-lang/rust' && m.number === 2))
  assert.ok(!r.author.some((m) => m.number === 1 && m.repo === 'rust-lang/rust'))
  assert.ok(!r.review.some((m) => m.number === 2 && m.repo === 'rust-lang/rust'))
})

test('unrelated candidate is not proposed', () => {
  assert.equal(find(run(), 'old/cobol', 30), undefined)
})

test('repo-name word plus one title word, or two title words, match', () => {
  const r = run()
  const byRepo = find(r, 'acme/kubernetes', 41)
  assert.ok(byRepo, 'repo-name word plus a title word matches')
  assert.ok(byRepo.evidence.toLowerCase().includes('kubernetes'))
  const byTitle = find(r, 'acme/widgets', 40)
  assert.ok(byTitle, 'two title words match')
  assert.ok(TRANSCRIPT.includes(byTitle.evidence))
  assert.ok(/operators/i.test(byTitle.evidence) && /reconcile/i.test(byTitle.evidence))
})

test('a repo-name word alone, or language and generic labels, match nothing', () => {
  assert.equal(find(run(), 'acme/rust', 42), undefined, 'repo name alone is one weak word')
  assert.equal(find(run(), 'acme/tools', 43), undefined, 'a title of generic words is not enough')
  const r = matchTranscript('The enhancement for documentation in rust is great.', [
    c({ repo: 'a/b', number: 1, title: 'Plain', topics: [] }),
  ])
  assert.equal(all(r).length, 0)
})

test('whole word only, one title word is not enough', () => {
  const r = matchTranscript(TRANSCRIPT, [
    c({ repo: 'x/y', number: 1, topics: ['rus'] }),
    c({ repo: 'x/z', number: 2, title: 'Reconcile everything' }),
  ])
  assert.equal(all(r).length, 0)
})

test('topic match is case-insensitive', () => {
  const r = matchTranscript('We love RUST here.', [c({ repo: 'a/b', number: 1, topics: ['Rust'] })])
  assert.equal(all(r).length, 1)
})

test('perTopic caps matches per topic', () => {
  const many = [1, 2, 3, 4].map((n) => c({ repo: `r/rust${n}`, number: n, topics: ['rust'] }))
  const capped = matchTranscript(TRANSCRIPT, many, { perTopic: 1 })
  assert.equal(all(capped).filter((m) => m.topic.toLowerCase() === 'rust').length, 1)
  const two = matchTranscript(TRANSCRIPT, many, { perTopic: 2 })
  assert.equal(all(two).length, 2)
  assert.ok(all(matchTranscript(TRANSCRIPT, many)).length >= 2)
})

test('empty transcript or candidates give empty lists', () => {
  const e = matchTranscript('', candidates)
  assert.deepEqual([e.review, e.author], [[], []])
  const f = matchTranscript(TRANSCRIPT, [])
  assert.deepEqual([f.review, f.author], [[], []])
})

let failed = 0
for (const [name, fn] of tests) {
  try { fn(); console.log(`ok - ${name}`) } catch (e) { failed++; console.error(`FAIL - ${name}\n`, e) }
}
if (failed) { console.error(`${failed} failed`); process.exit(1) }
console.log(`${tests.length} passed`)

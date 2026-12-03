// Attention radar tests (#877). Run: npx tsx agent/tests/attention-radar.test.ts
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.OSBORN_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-home-'))
const { DEFAULT_SOURCES, loadSources, parseHn, parseRssPosts, runRadar, radarText } = await import('../src/attention-radar.js')
type RadarSource = import('../src/attention-radar.js').RadarSource

const DAY = 86_400_000
const iso = (ago: number) => new Date(Date.now() - ago).toISOString()
const tests: Array<[string, () => void | Promise<void>]> = []
const test = (n: string, f: () => void | Promise<void>) => tests.push([n, f])

// ── Fake gh: 7 active parser repos, one whose last merge is 100 days old ─────
const ACTIVE = ['acme/parser-one', 'acme/parser-two', 'acme/parser-three', 'acme/parser-four', 'acme/parser-five', 'acme/parser-six', 'acme/parser-seven']
const STALE = 'old/parser-abandoned'
const item = (full: string, stale: boolean) => ({
  full_name: full, html_url: `https://github.com/${full}`, description: 'A fast markdown parser library', topics: ['parser', 'markdown'],
  language: 'Rust', stargazers_count: 100, archived: false, fork: false, has_issues: true, pushed_at: iso(stale ? 100 * DAY : 2 * DAY),
})
const fakeGh = async (p: string, _raw?: boolean): Promise<any> => {
  if (p.startsWith('/search/repositories')) return { items: [...ACTIVE.map((r) => item(r, false)), item(STALE, true)] }
  const m = /^\/repos\/([^/]+\/[^/?]+)\/(.*)$/.exec(p)
  if (!m) return null
  const [, repo, rest] = m
  const stale = repo === STALE
  if (rest.startsWith('commits')) return stale ? [] : [{ committer: { login: 'a' }, author: { login: 'a' }, commit: { committer: { date: iso(3 * DAY) } } }]
  if (rest.startsWith('issues?state=open&labels=')) return [{ number: 11, title: 'Markdown parser drops nested lists', state: 'open', assignees: [], labels: [{ name: 'help wanted' }], user: { type: 'User' } }]
  if (rest.startsWith('labels')) return [{ name: 'help wanted' }]
  if (rest.startsWith('issues') || rest.startsWith('pulls') || rest.startsWith('releases')) return []
  if (rest === 'contents/') return []
  return null
}

// ── Fixtures ─────────────────────────────────────────────────────────────────
const titles = ['Show HN: A fast markdown parser in Rust', 'Ask HN: best markdown parser library?', 'Markdown parser benchmarks 2026', 'Why my markdown parser got slow', 'Writing a markdown parser from scratch']
const hnJson = { hits: titles.map((t, i) => ({ objectID: String(1000 + i), title: t, story_text: `We need help with the markdown parser, number ${i}`, url: `https://example.com/${i}` })) }
const atom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>r/programming</title>
<entry><title>Markdown parser for Rust released</title><link href="https://www.reddit.com/r/rust/comments/abc/markdown_parser/"/><content type="html">&lt;p&gt;Looking for contributors to the parser&lt;/p&gt;</content></entry>
<entry><title>Another parser question</title><link href="https://www.reddit.com/r/rust/comments/def/another/"/><content type="html">&lt;p&gt;Which one?&lt;/p&gt;</content></entry>
</feed>`

const hnSrc: RadarSource = { id: 'hackernews', url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story', kind: 'api', rateLimit: { perMinute: 10 }, terms: 'https://hn.algolia.com/api' }
const redditSrc: RadarSource = { id: 'reddit', url: 'https://www.reddit.com/r/programming/new/.rss', kind: 'rss', rateLimit: { perMinute: 6 }, terms: 'https://www.redditinc.com/policies/data-api-terms' }
const json = (o: any, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
const okFetch = (async (url: any) => String(url).includes('reddit') ? new Response(atom, { status: 200 }) : json(hnJson)) as unknown as typeof fetch

// ── Tests ────────────────────────────────────────────────────────────────────
test('default sources are hackernews and reddit with terms', () => {
  assert.deepEqual(DEFAULT_SOURCES.map((s) => s.id).sort(), ['hackernews', 'reddit'])
  assert.ok(DEFAULT_SOURCES.every((s) => s.terms.trim() && s.rateLimit.perMinute > 0))
  assert.equal(loadSources(DEFAULT_SOURCES).refused.length, 0)
})

test('a source without a terms note is refused', async () => {
  for (const terms of ['', '   ', undefined as any]) {
    const bad = { ...hnSrc, id: 'nope', terms }
    const { sources, refused } = loadSources([bad, redditSrc])
    assert.deepEqual(sources.map((s) => s.id), ['reddit'])
    assert.equal(refused.length, 1); assert.equal(refused[0].id, 'nope'); assert.ok(refused[0].reason)
  }
  let calls = 0
  const rep = await runRadar({ sources: [{ ...hnSrc, terms: '' }], fetch: (async () => { calls++; return json(hnJson) }) as any, gh: fakeGh })
  assert.equal(calls, 0)
  assert.equal(rep.results.length, 0)
  assert.ok(rep.notes.length >= 1)
})

test('HN Algolia JSON parses', () => {
  const posts = parseHn(hnJson)
  assert.equal(posts.length, 5)
  assert.equal(posts[0].title, titles[0])
  assert.equal(posts[0].link, 'https://news.ycombinator.com/item?id=1000')
  assert.ok(posts[0].snippet.includes('markdown parser'))
  assert.deepEqual(parseHn({}), [])
})

test('Reddit Atom RSS parses', () => {
  const posts = parseRssPosts(atom)
  assert.equal(posts.length, 2)
  assert.equal(posts[0].title, 'Markdown parser for Rust released')
  assert.equal(posts[0].link, 'https://www.reddit.com/r/rust/comments/abc/markdown_parser/')
  assert.ok(posts[0].snippet.includes('contributors'))
  assert.deepEqual(parseRssPosts('not xml'), [])
})

test('five fixture posts: at most five repos each, linked, active only', async () => {
  const rep = await runRadar({ sources: [hnSrc], fetch: okFetch, gh: fakeGh, maxPosts: 5 })
  assert.equal(rep.results.length, 5)
  for (const r of rep.results) {
    assert.equal(r.source, 'hackernews')
    assert.ok(r.repos.length >= 1 && r.repos.length <= 5)
    for (const repo of r.repos) {
      assert.equal(repo.postUrl, r.post.link)
      assert.match(repo.postUrl, /^https:\/\/news\.ycombinator\.com\/item\?id=/)
      assert.equal(repo.repoUrl, `https://github.com/${repo.repo}`)
      assert.ok(ACTIVE.includes(repo.repo), `${repo.repo} is active`)
      assert.notEqual(repo.repo, STALE)
      assert.ok(Array.isArray(repo.issues))
    }
  }
  assert.ok(!rep.results.some((r) => r.repos.some((x) => x.repo === STALE)))
})

test('a repo with no merge in 90 days never appears (reddit too)', async () => {
  const rep = await runRadar({ sources: [hnSrc, redditSrc], fetch: okFetch, gh: fakeGh })
  assert.ok(rep.results.some((r) => r.source === 'reddit'))
  assert.ok(rep.results.length > 0)
  assert.ok(!radarText(rep).includes(STALE))
  for (const r of rep.results) assert.ok(r.repos.every((x) => x.repo !== STALE))
})

test('a 429 gives a note and no result for that source', async () => {
  const f = (async (url: any) => String(url).includes('reddit') ? new Response('slow down', { status: 429 }) : json(hnJson)) as unknown as typeof fetch
  const rep = await runRadar({ sources: [hnSrc, redditSrc], fetch: f, gh: fakeGh })
  assert.ok(rep.results.length > 0)
  assert.ok(rep.results.every((r) => r.source === 'hackernews'))
  assert.ok(rep.notes.some((n) => /reddit/i.test(n)))
})

test('a thrown fetch error gives a note, no throw, one call, no retry', async () => {
  let calls = 0
  const f = (async () => { calls++; throw new Error('network down') }) as unknown as typeof fetch
  const rep = await runRadar({ sources: [hnSrc], fetch: f, gh: fakeGh })
  assert.equal(calls, 1)
  assert.equal(rep.results.length, 0)
  assert.ok(rep.notes.some((n) => /hackernews/i.test(n)))
  let c429 = 0
  const f2 = (async () => { c429++; return new Response('', { status: 429 }) }) as unknown as typeof fetch
  await runRadar({ sources: [hnSrc], fetch: f2, gh: fakeGh })
  assert.equal(c429, 1)
})

test('text report holds the post link and repo link', async () => {
  const rep = await runRadar({ sources: [hnSrc], fetch: okFetch, gh: fakeGh, maxPosts: 2 })
  const text = radarText(rep)
  assert.ok(text.includes('https://news.ycombinator.com/item?id=1000'))
  assert.ok(text.includes(`https://github.com/${rep.results[0].repos[0].repo}`))
})

let failed = 0
for (const [n, f] of tests) {
  try { await f(); console.log('ok  -', n) } catch (e) { failed++; console.log('FAIL-', n, '\n', (e as Error).stack) }
}
if (failed) { console.log(`${failed} failed`); process.exit(1) }
console.log(`${tests.length} passed`)

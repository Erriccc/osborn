// Run: npx tsx agent/tests/feed-fetch.test.ts
// Feed reader (#568): reads open items per configured repo, applies the shared claim rule, folds through buildFeed.
import assert from 'node:assert/strict'
import { parseFeedRepos, parseSubscription, readFeed, MAX_FEED_REPOS } from '../src/feed-fetch.js'
import { RateLimited, type GhGet } from '../src/repo-match.js'

const now = Date.parse('2026-12-03T12:00:00Z')
const future = new Date(now + 3_600_000).toISOString()

// repos: owner/name only, deduped, capped
assert.deepEqual(parseFeedRepos([' a/b, c/d ,a/b,bad,../x/y,e/f/g']), ['a/b', 'c/d'])
assert.deepEqual(parseFeedRepos(['']), [])
assert.equal(parseFeedRepos(Array.from({ length: 50 }, (_, i) => `o/r${i}`)).length, MAX_FEED_REPOS)

// subscription: repeated and comma separated params
const sub = parseSubscription(new URLSearchParams('topic=voice,ai&topic=x&language=TypeScript&repo=a/b'))
assert.deepEqual(sub.topics, ['voice', 'ai', 'x'])
assert.deepEqual(sub.languages, ['TypeScript'])
assert.deepEqual(sub.streamers, [])

const issue = (n: number, o: any = {}) => ({ number: n, title: 'i' + n, html_url: `https://github.com/a/b/issues/${n}`, created_at: `2026-12-0${n}T00:00:00Z`, labels: [], ...o })
const calls: string[] = []
const gh: GhGet = async (path) => {
  calls.push(path)
  if (path.startsWith('/repos/bad/repo')) throw new RateLimited()
  if (path.startsWith('/repos/gone/repo')) return null
  if (path === '/repos/priv/repo') return { private: true }
  if (path === '/repos/a/b') return { topics: ['voice'], language: 'TypeScript' }
  if (path.startsWith('/repos/a/b/issues?')) return [
    issue(1),
    issue(2, { labels: [{ name: 'q:claimed' }], comments: 1 }),
    issue(3, { labels: [{ name: 'q:claimed' }], comments: 1 }),
    issue(4),
    issue(5, { pull_request: {} }),
    issue(6, { labels: [{ name: 'q:claimed' }], comments: 1 }),
  ]
  if (path === '/repos/a/b/issues/2/comments?per_page=100') return [{ body: `claim: hub s1 ${future}` }]
  if (path === '/repos/a/b/issues/3/comments?per_page=100') return [{ body: 'claim: hub s2 2026-12-03T00:00:00Z' }]
  if (path === '/repos/a/b/issues/6/comments?per_page=100') return [{ body: 'claim: hub s3 2026-12-03T00:00:00Z' }]
  if (path.startsWith('/repos/a/b/pulls?state=closed')) return [{ head: { ref: 'auto/6-merged' } }]
  if (path.startsWith('/repos/a/b/pulls?')) return [{ head: { ref: 'auto/4-thing' }, body: '' }, { head: { ref: 'x' }, body: 'Fixes #1' }]
  if (path.startsWith('/repos/a/b/branches?')) return [{ name: 'main' }, { name: 'auto/3-old' }, { name: 'auto/6-merged' }]
  return null
}

const r = await readFeed(gh, ['a/b', 'bad/repo', 'gone/repo', 'priv/repo'], [{ topics: ['voice'] }], { now })
// open items only, each once; the PR (5) is a pr, not held by itself
assert.deepEqual(r.entries.map((e) => `${e.kind}:${e.number}`).sort(), ['issue:1', 'issue:2', 'issue:3', 'issue:4', 'issue:6', 'pr:5'])
const by = (n: number) => r.entries.find((e) => e.number === n)!
assert.equal(by(1).claim?.agent, '') // an open PR names it: held, no claim line
assert.equal(by(2).claim?.agent, 'hub') // label plus live claim comment
assert.equal(by(3).claim?.agent, 'hub') // expired claim kept alive by its auto branch
assert.equal(by(4).claim?.agent, '') // open PR from auto/4-*
assert.equal(by(5).claim, null)
assert.equal(by(6).claim, null) // its branch belongs to a merged PR and the claim expired: free
// comments are read only for labelled items
assert.deepEqual(calls.filter((c) => c.includes('/comments')).sort(), ['/repos/a/b/issues/2/comments?per_page=100', '/repos/a/b/issues/3/comments?per_page=100', '/repos/a/b/issues/6/comments?per_page=100'])
// a failing repo is named, the others still answer
assert.equal(r.errors.length, 3)
assert.ok(r.errors.some((e) => e.startsWith('priv/repo:')))
assert.ok(calls.filter((c) => c.startsWith('/repos/priv/repo')).length === 1) // a private repo costs one call
assert.ok(r.errors.some((e) => e.startsWith('bad/repo:') && e.includes('rate limit')))
assert.ok(r.errors.some((e) => e.startsWith('gone/repo:')))

// no subscription: empty feed
assert.equal((await readFeed(gh, ['a/b'], [{}], { now })).entries.length, 0)
// a language-only subscription matches on the repo's language
assert.equal((await readFeed(gh, ['a/b'], [{ languages: ['typescript'] }], { now })).entries.length, 6)
console.log('feed-fetch tests passed')

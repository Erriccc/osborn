import assert from 'node:assert/strict'
import { buildFeed, FEED_MAX_AGE_MS, type FeedItem } from '../src/feed.js'

const now = Date.parse('2026-12-03T12:00:00Z')
const it = (n: number, o: Partial<FeedItem> = {}): FeedItem => ({
  kind: 'issue', repo: 'a/b', number: n, title: 't' + n, url: 'u', state: 'open',
  createdAt: `2026-12-0${n}T00:00:00Z`, checkedAt: now, topics: ['voice'], language: 'TypeScript', ...o,
})

// only open items matching a subscription; newest first
let f = buildFeed([it(1), it(2), it(3, { state: 'merged' }), it(4, { topics: ['x'], language: 'Go' })], [{ topics: ['voice'] }], now)
assert.deepEqual(f.map((e) => e.number), [2, 1])

// a merge seen on the next read drops the item; a state read over a minute ago is not trusted
assert.equal(buildFeed([it(1, { state: 'merged' })], [{ repos: ['a/b'] }], now).length, 0)
assert.equal(buildFeed([it(1, { checkedAt: now - FEED_MAX_AGE_MS - 1 })], [{ repos: ['a/b'] }], now).length, 0)

// no item twice: two subscriptions, several topics and a repeated item in the input yield one entry
f = buildFeed([it(1, { topics: ['voice', 'ai'] }), it(1, { topics: ['voice', 'ai'] })], [{ topics: ['voice', 'AI'] }, { repos: ['A/B'], streamers: ['zed'] }], now)
assert.equal(f.length, 1)
assert.deepEqual(f[0].matched.sort(), ['repo:a/b', 'topic:ai', 'topic:voice'])
// an issue and a PR with the same number are different items
assert.equal(buildFeed([it(1), it(1, { kind: 'pr' })], [{ repos: ['a/b'] }], now).length, 2)

// unsubscribing removes everything
assert.equal(buildFeed([it(1)], [{}], now).length, 0)
assert.equal(buildFeed([it(1)], [], now).length, 0)

// most-funded first, ties newest first
f = buildFeed([it(1, { fundedCents: 500 }), it(2), it(3, { fundedCents: 900 }), it(4, { fundedCents: 500 })], [{ repos: ['a/b'] }], now, 'funded')
assert.deepEqual(f.map((e) => e.number), [3, 4, 1, 2])

// claims follow the sweep's rule (claimState): a claim line counts only on a `q:claimed` item; an expired or malformed one frees it unless a branch or PR is in flight
const one = (extra: Partial<FeedItem>) => buildFeed([it(1, extra)], [{ repos: ['a/b'] }], now)[0].claim
const L = ['q:claimed']
assert.deepEqual(one({ labels: L, comments: ['hi', 'claim: bot s1 2026-12-03T18:00:00Z.'] }), { agent: 'bot', session: 's1', expires: '2026-12-03T18:00:00Z' })
assert.equal(one({ comments: ['claim: bot s1 2026-12-03T18:00:00Z'] }), null) // no label: not held, as in the sweep
assert.equal(one({ labels: L, comments: ['claim: bot s1 2026-12-03T06:00:00Z'] }), null) // expired
assert.equal(one({ labels: L, comments: ['claim: bot s1 2026-12-03T18:00:00'] }), null) // no offset
assert.equal(one({ labels: L, comments: ['claim: bot s1'] }), null)
assert.equal(one({ labels: L }), null)
assert.equal(one({ labels: L, branch: true })?.agent, '') // held with no claim line: no named claimer
assert.equal(one({ openPr: true })?.agent, '') // an open PR holds it without the label
assert.equal(one({ labels: L, branch: true, comments: ['claim: bot s1 2026-12-03T06:00:00Z'] })?.agent, 'bot') // expired claim kept live by a branch, as in the sweep
assert.equal(one({ labels: L, branch: true, comments: ['claim: bot s1 2026-12-03T18:00:00'] }), null) // malformed expiry frees it even with a branch

console.log('feed tests passed')
assert.equal(one({ labels: L, openPr: true, comments: ['claim: bot s1 2026-12-03T18:00:00'] })?.agent, "bot") // malformed expiry but an open PR: still held

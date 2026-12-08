import assert from 'node:assert/strict'
import { emptySubscription, normalizeSubscription, normalizeValues, subscriptionIsEmpty, subscriptionQuery, MAX_VALUES, MAX_VALUE_LENGTH } from '../src/lib/feed-subscription'

assert.deepEqual(normalizeValues([' Rust ', 'rust', 'Go,TS', '', 5, null]), ['rust', 'go', 'ts'])
assert.equal(normalizeValues('rust').length, 0)
assert.equal(normalizeValues(Array.from({ length: 80 }, (_, i) => `t${i}`)).length, MAX_VALUES)
assert.equal(normalizeValues(['x'.repeat(300)])[0].length, MAX_VALUE_LENGTH)

assert.deepEqual(normalizeSubscription(null), emptySubscription())
assert.deepEqual(normalizeSubscription({ topics: ['AI'], repos: ['Owner/Name'], extra: ['x'] }), { topics: ['ai'], repos: ['owner/name'], languages: [], streamers: [] })
assert.equal(subscriptionIsEmpty(emptySubscription()), true)
assert.equal(subscriptionIsEmpty({ ...emptySubscription(), streamers: ['a'] }), false)

const q = new URLSearchParams(subscriptionQuery({ topics: ['ai', 'voice'], repos: ['a/b'], languages: ['typescript'], streamers: [] }, { order: 'newest' }))
assert.deepEqual(q.getAll('topic'), ['ai', 'voice'])
assert.deepEqual(q.getAll('repo'), ['a/b'])
assert.deepEqual(q.getAll('language'), ['typescript'])
assert.equal(q.has('streamer'), false)
assert.equal(q.get('order'), 'newest')
console.log('feed-subscription ok')

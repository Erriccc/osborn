// Run: npx tsx agent/tests/filing-offer.test.ts
import assert from 'node:assert/strict'
import { filingOffer, flushSession } from '../src/loops-flush.js'

const origin = () => 'acme/widgets'
const none = () => undefined

assert.equal(filingOffer('/p', { repoFor: origin, linkedRepo: none }), 'acme/widgets', 'clone with origin and no link is offered')
assert.equal(filingOffer('/p', { repoFor: origin, linkedRepo: () => 'me/other' }), undefined, 'a linked project is never offered a repo')
assert.equal(filingOffer('/p', { repoFor: none, linkedRepo: none }), undefined, 'no github.com origin, no offer')

// Nothing files before the confirmation: an unlinked, incognito project flushes nothing.
const r = await flushSession('s', '/p', { repoFor: origin, linkedRepo: none, publicSince: () => undefined })
assert.equal(r.status, 'incognito')
assert.equal(r.filed, 0)
console.log('ok')

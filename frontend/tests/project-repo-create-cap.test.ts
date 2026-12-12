// `create` makes a real repo in the server token's account, and the route can only take the caller's word that a
// user said yes (GHSA-85vp-hppp-hx4q). The cap is not consent; it bounds what a loop or a hostile caller can make.
// Run: npx tsx frontend/tests/project-repo-create-cap.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRateLimiter } from '../src/lib/demo-rate-limit'

const src = readFileSync(new URL('../src/app/api/project-repo/route.ts', import.meta.url), 'utf8')

assert.match(src, /const CREATE_PER_DAY = \d+/, 'the cap is a named constant')
assert.match(src, /createLimiter\.limited\(userId\)/, 'it is keyed by account, not by project or repo name')
assert.match(src, /too many repos created today/, 'and answers 429')
// Counted before the GitHub call: counting after would let a burst race past it.
const limitAt = src.indexOf('createLimiter.limited(userId)')
const callAt = src.indexOf('await createPrivateRepo(')
assert.ok(limitAt > 0 && limitAt < callAt, 'the cap is checked before the repo is made')
// `release` clears the key outright, so at a cap above 1 it would hand back the whole day on one failure.
assert.doesNotMatch(src, /createLimiter\.release/, 'a refused attempt still counts')

// The limiter itself: the Nth call in the window is refused, and the cap is per key.
const cap = Number(/const CREATE_PER_DAY = (\d+)/.exec(src)![1])
const l = createRateLimiter({ limit: cap, windowMs: 60_000, maxKeys: 10 })
for (let i = 0; i < cap; i++) assert.equal(l.limited('acct-a'), false, `call ${i + 1} of ${cap} is allowed`)
assert.equal(l.limited('acct-a'), true, `call ${cap + 1} is refused`)
assert.equal(l.limited('acct-b'), false, 'another account is unaffected')

console.log('project-repo create cap ok')

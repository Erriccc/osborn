import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { NUDGE_GAP_MS, pingRepo } from '../src/lib/github-webhook'
import { verifyHubSignature as verifyGithubSignature } from '../src/lib/standard-webhook'
import { createRateLimiter } from '../src/lib/demo-rate-limit'

const secret = 's3cret'
const body = JSON.stringify({ repository: { full_name: 'Erriccc/osborn' } })
const sig = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex')

// signature
assert.equal(verifyGithubSignature(body, sig, secret), true)
assert.equal(verifyGithubSignature(body, sig, undefined), false, 'no secret: fail closed')
assert.equal(verifyGithubSignature(body, sig, ''), false)
assert.equal(verifyGithubSignature(body, null, secret), false)
assert.equal(verifyGithubSignature(body, sig.replace(/.$/, (c) => (c === '0' ? '1' : '0')), secret), false)
assert.equal(verifyGithubSignature(body + ' ', sig, secret), false)
assert.equal(verifyGithubSignature(body, 'sha256=zz', secret), false)
assert.equal(verifyGithubSignature(body, sig.slice(7), secret), false, 'prefix required')

// event filter
const payload = JSON.parse(body)
for (const e of ['issues', 'issue_comment', 'pull_request', 'pull_request_review', 'check_suite']) assert.equal(pingRepo(e, payload), 'Erriccc/osborn')
for (const e of ['ping', 'push', 'star', '', null, undefined]) assert.equal(pingRepo(e as any, payload), null)
assert.equal(pingRepo('issues', {}), null)
assert.equal(pingRepo('issues', { repository: { full_name: '../x/y z' } }), null)
assert.equal(pingRepo('issues', null), null)

// debounce: one per 30 s per repo
const lim = createRateLimiter({ limit: 1, windowMs: NUDGE_GAP_MS, maxKeys: 10 })
assert.equal(NUDGE_GAP_MS, 30_000)
assert.equal(lim.limited('a/b', 0), false)
assert.equal(lim.limited('a/b', 29_999), true)
assert.equal(lim.limited('c/d', 29_999), false, 'another project is separate')
assert.equal(lim.limited('a/b', 30_000), false)
console.log('github-webhook: ok')

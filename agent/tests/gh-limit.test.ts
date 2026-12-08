// GitHub API rate limits are transient (#980): classification, backoff, decision paths, the dispatch cap and the ledger's own state.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LIMIT_ERE, lowBudget, floorBudget, isRateLimited, waitMs, withBackoff, RateLimitError, isLimitError, budgetLine, readBudget, MAX_STALE_DISPATCH } from '../../scripts/gh-limit.js'
import { planStale, renderLedger } from '../../scripts/issue-sweep.js'

// Classification: the text, or a 403 with nothing left, or any 429; a plain 403 is not a limit.
assert.equal(isRateLimited({ text: 'gh: API rate limit exceeded for installation ID 123. (HTTP 403)' }), true)
assert.equal(isRateLimited({ status: 403, headers: { 'X-RateLimit-Remaining': '0' } }), true)
assert.equal(isRateLimited({ status: 429 }), true)
assert.equal(isRateLimited({ text: 'You have exceeded a secondary rate limit' }), true)
assert.equal(isRateLimited({ status: 403, headers: { 'x-ratelimit-remaining': '4000' }, text: 'Resource not accessible by integration' }), false)
assert.equal(isRateLimited({ status: 404 }), false)

// Wait: retry-after wins, then the reset header, else a minute; jitter is added, never under 1s.
assert.equal(waitMs({ headers: { 'retry-after': '30' }, rand: 0 }), 30e3)
assert.equal(waitMs({ headers: { 'x-ratelimit-reset': 1000 + 90 }, now: 1000e3, rand: 0 }), 90e3)
assert.equal(waitMs({ rand: 0 }), 60e3)
assert.equal(waitMs({ headers: { 'x-ratelimit-reset': 1 }, now: 1e9, rand: 0 }), 1000)
assert.equal(waitMs({ rand: 0.5, jitterMs: 4000 }), 62e3)

const limitErr = () => Object.assign(new Error('Command failed'), { stderr: 'gh: API rate limit exceeded for installation ID 1. (HTTP 403)' })
const clock = { t: 1_000_000 }
const fake = { sleep: (ms: number) => { clock.t += ms }, now: () => clock.t, rand: () => 0, budget: () => ({ limit: 5000, remaining: 0, reset: clock.t + 120e3 }) }

// Backoff: waits for the reset, then the call goes through.
let calls = 0
assert.equal(withBackoff(() => { if (++calls < 3) throw limitErr(); return 'ok' }, fake), 'ok')
assert.equal(calls, 3)
assert.ok(clock.t >= 1_000_000 + 2 * 120e3, 'slept until the reset twice')

// A call that is still limited past the wait budget throws RateLimitError carrying the reset, not a generic failure.
let threw: any
try { withBackoff(() => { throw limitErr() }, { ...fake, maxWaitMs: 60e3 }) } catch (e) { threw = e }
assert.ok(threw instanceof RateLimitError && isLimitError(threw) && threw.resetAt > clock.t - 1)

// Other errors pass straight through, without a wait.
const before = clock.t
assert.throws(() => withBackoff(() => { throw Object.assign(new Error('x'), { stderr: 'gh: Not Found (HTTP 404)' }) }, fake), /x/)
assert.equal(clock.t, before)

// An unreadable budget is null, never a throw.
assert.equal(readBudget(() => { throw new Error('no gh') }), null)
assert.deepEqual(readBudget(() => JSON.stringify({ resources: { core: { limit: 5000, remaining: 7, reset: 1700000000 } } })), { limit: 5000, remaining: 7, reset: 1700000000e3 })
assert.match(budgetLine({ limit: 5000, remaining: 7, reset: 1700000000e3 }, true), /7 of 5000 left, resets \d\d:\d\dZ; the stale-PR pass is paused/)

// A burst of 20 stale PRs dispatches at most MAX_STALE_DISPATCH; the rest are deferred, unrecorded, and shown as waiting on the limit.
const now = Date.parse('2026-12-03T00:00:00Z')
const ago = (h: number) => new Date(now - h * 36e5).toISOString()
const pr = (n: number) => ({ number: n, title: `PR ${n}`, body: '', created_at: ago(100), draft: false, state: 'open', agent: true, headSha: 'a'.repeat(40), headRef: `auto/${n + 1000}-x`,
  conflict: false as boolean | null, behindBy: 0, green: false, failing: ['typecheck'], commits: [{ author: { login: 'Erriccc' }, commit: { committer: { date: ago(48) }, author: { name: 'x' } } }],
  runs: [{ event: 'workflow_dispatch', actor: 'osborn-voice-native[bot]', status: 'completed', created_at: ago(48), updated_at: ago(47) }], continues: 0, reworks: 0 })
const burst = planStale({ prs: Array.from({ length: 20 }, (_, i) => pr(100 + i)), now, owner: 'Erriccc', max: MAX_STALE_DISPATCH })
assert.equal(burst.actions.length, MAX_STALE_DISPATCH)
assert.equal(burst.deferred.length, 20 - MAX_STALE_DISPATCH)
assert.equal(Object.keys(burst.marker).length, MAX_STALE_DISPATCH)
assert.equal(planStale({ prs: [pr(100), pr(101)], now, owner: 'Erriccc' }).actions.length, 2, 'no cap given: unchanged')

// The ledger names the budget and the waiting state as its own, not as stalled or waiting on you.
const md = renderLedger({ waiting: [], leftovers: [], budget: budgetLine({ limit: 5000, remaining: 90, reset: 1700000000e3 }, true), rateLimited: burst.deferred.slice(0, 1) }, [])
assert.match(md, /GitHub API budget: 90 of 5000 left/)
assert.match(md, /Deferred to the next sweep \(1\)/)
assert.match(md, /\*\*deferred\*\* \(this run's cap of 3 restarts/)
assert.doesNotMatch(md, /waiting on you\*\*/)

// One classifier: both workflow proposals grep for the same text rule as gh-limit.ts.
// agent-ci-retry.yml is checked only while it still holds the decide job: the #1009 stub has no rate-limit rerun (the sweep uses isRateLimited).
const wfText = (f: string) => { try { return readFileSync(new URL(`../../.github/workflows/${f}.yml`, import.meta.url), 'utf8') } catch { return '' } }
for (const f of ['agent-review', 'agent-ci-retry']) if (f !== 'agent-ci-retry' || wfText(f).includes('decide:')) assert.ok(wfText(f).includes(LIMIT_ERE), `${f} carries LIMIT_ERE`)
assert.equal(isRateLimited({ text: 'HTTP 429 from gh' }), true)

// Thresholds scale with the budget's own limit (a GITHUB_TOKEN has about 1,000 an hour).
assert.equal(lowBudget({ limit: 1000, remaining: 79, reset: 0 }), true)
assert.equal(lowBudget({ limit: 1000, remaining: 80, reset: 0 }), false)
assert.equal(floorBudget({ limit: 5000, remaining: 119, reset: 0 }), true)
assert.equal(floorBudget({ limit: 5000, remaining: 120, reset: 0 }), false)

console.log('gh-limit: ok')

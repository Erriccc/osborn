// GitHub API rate limits as a transient failure (#980). The installation shares one hourly budget across every workflow,
// so a limit is never "no progress": callers wait for the reset (with jitter) and retry, and a decision that still cannot
// read GitHub says "limited", never "stop". Pure helpers here; scripts/issue-sweep.ts wires them around `gh`.
import { execFileSync } from 'node:child_process'
import { isLimitStatus } from '../agent/src/rate-limit.js'

export class RateLimitError extends Error {
  constructor(message: string, readonly resetAt: number) { super(message); this.name = 'RateLimitError' }
}

/** The one rate-limit text rule. The workflow proposals (agent-review, and agent-ci-retry until the #1009 stub is applied) grep for this same ERE; agent/tests/gh-limit.test.ts checks they carry it verbatim. */
export const LIMIT_ERE = 'API rate limit (already )?exceeded|secondary rate limit|abuse detection|rate limit exceeded for installation|HTTP 429|GitHub API rate limit, resets'
const LIMIT_TEXT = new RegExp(LIMIT_ERE, 'i')

/** A failed call is a rate limit: the message says so, or a 403/429 came with no budget left (`x-ratelimit-remaining: 0`), or any 429. */
export function isRateLimited({ status, text = '', headers = {} as Record<string, string | number | undefined> }: { status?: number; text?: string; headers?: Record<string, string | number | undefined> }): boolean {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return LIMIT_TEXT.test(String(text)) || isLimitStatus(status, h['x-ratelimit-remaining'])
}

/** `HTTP 403` / `(HTTP 429)` out of a gh error text. */
const statusOf = (text: string): number | undefined => { const m = /HTTP (\d{3})/.exec(String(text)); return m ? +m[1] : undefined }
/** A thrown `gh` error's text and the rate-limit verdict on it. */
const errText = (e: any) => `${e?.stderr ?? ''}\n${e?.stdout ?? ''}\n${e?.message ?? ''}`
export const isLimitError = (e: any) => e instanceof RateLimitError || isRateLimited({ status: statusOf(errText(e)), text: errText(e) })

/**
 * Milliseconds to wait: `retry-after` (seconds), else until `x-ratelimit-reset` (epoch seconds), else `fallbackMs`;
 * plus up to `jitterMs` so parallel jobs do not all retry at once. Never under one second.
 */
export function waitMs({ headers = {} as Record<string, string | number | undefined>, now = Date.now(), rand = Math.random(), fallbackMs = 60e3, jitterMs = 5e3 } = {}): number {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  const retry = Number(h['retry-after']), reset = Number(h['x-ratelimit-reset'])
  const base = Number.isFinite(retry) && retry > 0 ? retry * 1e3 : Number.isFinite(reset) && reset > 0 ? reset * 1e3 - now : fallbackMs
  return Math.max(1000, base) + Math.floor(rand * jitterMs)
}

export type Budget = { limit: number; remaining: number; reset: number }
/** The installation's core budget (`gh api rate_limit` does not count against it), or null when unreadable. */
export function readBudget(run: (args: string[]) => string = (a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })): Budget | null {
  try {
    const c = JSON.parse(run(['api', 'rate_limit'])).resources?.core
    return c && Number.isFinite(c.remaining) ? { limit: +c.limit, remaining: +c.remaining, reset: +c.reset * 1e3 } : null
  } catch { return null }
}

export const sleepSync = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms)) }

/**
 * Run `fn`; on a rate limit wait for the reset and run it again, up to `tries` times and `maxWaitMs` of waiting in all.
 * Other errors pass through. Still limited: throws RateLimitError (its resetAt says when to look again).
 */
export function withBackoff<T>(fn: () => T, { tries = 4, maxWaitMs = 12 * 60e3, sleep = sleepSync, now = Date.now, rand = Math.random, budget = readBudget }: {
  tries?: number; maxWaitMs?: number; sleep?: (ms: number) => void; now?: () => number; rand?: () => number; budget?: () => Budget | null } = {}): T {
  let waited = 0
  for (let i = 1; ; i++) {
    try { return fn() } catch (e: any) {
      if (!isLimitError(e)) throw e
      // A secondary limit leaves the core budget alone, so its reset (up to an hour off) is used only when core is spent.
      const b = e instanceof RateLimitError ? null : budget()
      const reset = e instanceof RateLimitError ? e.resetAt : b && b.remaining === 0 ? b.reset : 0
      const ms = waitMs({ headers: reset ? { 'x-ratelimit-reset': Math.ceil(reset / 1e3) } : {}, now: now(), rand: rand() })
      if (i >= tries || waited + ms > maxWaitMs) throw new RateLimitError(`GitHub API rate limit, resets ${reset ? new Date(reset).toISOString() : 'at an unknown time'}`, reset || now() + ms)
      console.error(`gh: rate limited; waiting ${Math.round(ms / 1000)}s (try ${i} of ${tries})`)
      sleep(ms); waited += ms
    }
  }
}

/** The one-line budget the ledger header shows. */
export const budgetLine = (b: Budget | null, limited = false) => b
  ? `GitHub API budget: ${b.remaining} of ${b.limit} left, resets ${new Date(b.reset).toISOString().slice(11, 16)}Z${limited ? '; the stale-PR pass is paused until then' : ''}`
  : 'GitHub API budget: unreadable'

/** Fractions of the budget's own `limit` (5,000/hour for a user token, about 1,000/hour per repository for GITHUB_TOKEN): below LOW the hourly ledger skips its stale-PR pass, below FLOOR the whole pass. */
export const LOW_BUDGET_FRACTION = 0.08
export const FLOOR_BUDGET_FRACTION = 0.024
export const lowBudget = (b: Budget) => b.remaining < Math.ceil(b.limit * LOW_BUDGET_FRACTION)
export const floorBudget = (b: Budget) => b.remaining < Math.ceil(b.limit * FLOOR_BUDGET_FRACTION)
/** At most this many PRs are restarted, reworked or updated per sweep: a bulk restart must not drain the budget. */
export const MAX_STALE_DISPATCH = 3

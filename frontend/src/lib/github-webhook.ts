/**
 * github-webhook.ts — pure helpers for the GitHub App webhook (#993). The webhook only pings: nothing is
 * stored, and no event text is forwarded (titles and comments are public input). Server-only (node:crypto).
 */
import { createHmac } from 'node:crypto'
import { sameBytes } from '@/lib/standard-webhook'
import { createRateLimiter } from '@/lib/demo-rate-limit'
import { validRepo } from '@/lib/follow-through'

/** The events that can change the founder queue; `ping` and everything else is acknowledged and ignored. */
export const WATCHED_EVENTS = new Set(['issues', 'issue_comment', 'pull_request', 'pull_request_review', 'check_suite'])

/** GitHub signs the raw body with the webhook secret: `X-Hub-Signature-256: sha256=<hex>`. Fails closed with no secret. */
export function verifyGithubSignature(rawBody: string, header: string | null | undefined, secret: string | undefined): boolean {
  if (!secret || !header?.startsWith('sha256=')) return false
  const got = Buffer.from(header.slice('sha256='.length), 'hex')
  return sameBytes(got, createHmac('sha256', secret).update(rawBody).digest())
}

/** `owner/name` of the delivery's repository when the event is one we watch, else null. */
export function pingRepo(event: string | null | undefined, payload: unknown): string | null {
  if (!event || !WATCHED_EVENTS.has(event)) return null
  const full = (payload as { repository?: { full_name?: unknown } } | null)?.repository?.full_name
  return typeof full === 'string' && validRepo(full) ? full : null
}

export const NUDGE_GAP_MS = 30_000

/** At most one nudge per repo (its project) every 30 s: a burst of events collapses into the first. */
export const nudgeLimiter = createRateLimiter({ limit: 1, windowMs: NUDGE_GAP_MS, maxKeys: 500 })

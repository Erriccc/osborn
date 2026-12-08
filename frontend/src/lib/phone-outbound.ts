/**
 * phone-outbound.ts — pure rules for Osborn calling a user (#369). Client-safe, no I/O.
 * The agent asks (POST /api/phone/outbound, sync token); the frontend checks consent and the
 * verified number, then dials through a LiveKit outbound SIP trunk (Telnyx) and brings the
 * user's agent into the room (phone-outbound-calls.ts).
 */
import { toUsE164 } from './phone'
import { createRateLimiter } from './demo-rate-limit'

/** Room prefix of calls we place. Not "call-": that is the inbound dispatch rule's, and routes callers. */
export const OUTBOUND_ROOM_PREFIX = 'ocall-'

/** The only event that rings the user: `done`. (An approval call waits for #362: phone approvals are off.) */
export function parseOutboundEvent(body: unknown): 'done' | null {
  return (body as { event?: unknown } | null)?.event === 'done' ? 'done' : null
}

/** A fresh room name for one call: `ocall-` plus 16 hex characters. */
export function outboundRoomName(hex: string): string | null {
  return /^[0-9a-f]{16}$/.test(hex) ? `${OUTBOUND_ROOM_PREFIX}${hex}` : null
}

/** The LiveKit outbound trunk id (LIVEKIT_SIP_OUTBOUND_TRUNK_ID, "ST_…"), or null when calling is not set up. */
export function outboundTrunkId(raw: string | undefined = process.env.LIVEKIT_SIP_OUTBOUND_TRUNK_ID): string | null {
  const id = String(raw ?? '').trim()
  return /^[A-Za-z0-9_]{4,64}$/.test(id) ? id : null
}

/** Why a call is not placed, in the words the agent logs. */
export type OutboundRefusal = 'not-configured' | 'no-consent' | 'no-number' | 'rate-limited'

/**
 * Whether to place this call. Consent (instances.call_consent_at) and a verified US
 * number are both needed; unticking consent, or no number, means no call. Pure.
 */
export function outboundDecision(i: { trunkId: string | null; consentAt: string | null; phone: string | null; phoneConfirmed: boolean }):
  { ok: true; to: string } | { ok: false; reason: OutboundRefusal } {
  if (!i.trunkId) return { ok: false, reason: 'not-configured' }
  if (!i.consentAt) return { ok: false, reason: 'no-consent' }
  const to = i.phoneConfirmed ? toUsE164(i.phone) : null
  return to ? { ok: true, to } : { ok: false, reason: 'no-number' }
}

// One call per user in 10 minutes (a repeat ask joins the first), and at most 6 a day.
const recent = createRateLimiter({ limit: 1, windowMs: 10 * 60_000, maxKeys: 2000 })
const perDay = createRateLimiter({ limit: 6, windowMs: 24 * 3_600_000, maxKeys: 2000 })

/** True (and nothing recorded) when this user may not be called right now; else records the call. */
export function outboundThrottled(userId: string, now = Date.now()): boolean {
  if (recent.atLimit(userId, now) || perDay.atLimit(userId, now)) return true
  recent.limited(userId, now)
  perDay.limited(userId, now)
  return false
}

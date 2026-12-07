/**
 * phone-call-out.ts — ask the frontend to ring the user's phone (#369). The frontend checks
 * consent and the verified number, dials through the carrier trunk, and brings this agent into
 * the call; the agent only asks, once per kind of event until the user is back.
 */
import { osbornFrontendUrl } from './pushover.js'

export type PhoneCallEvent = 'done' | 'approval'
export type PhoneCallResult = 'placed' | 'refused' | 'error'

/** The frontend's answer to POST /api/phone/outbound, read strictly. */
export function readPhoneCallReply(status: number, body: unknown): PhoneCallResult {
  const ok = (body as { ok?: unknown } | null)?.ok
  if (status === 202 && ok === true) return 'placed'
  if (status === 200 && ok === false) return 'refused'
  return 'error'
}

export async function requestPhoneCall(
  event: PhoneCallEvent,
  syncToken: string | undefined = process.env.OSBORN_SYNC_TOKEN,
  fetchFn: typeof fetch = fetch,
  frontendUrl: string = osbornFrontendUrl(),
): Promise<PhoneCallResult> {
  if (!syncToken) return 'error'
  try {
    const r = await fetchFn(`${frontendUrl}/api/phone/outbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
      body: JSON.stringify({ event }),
      signal: AbortSignal.timeout(15_000),
    })
    return readPhoneCallReply(r.status, await r.json().catch(() => null))
  } catch {
    return 'error'
  }
}

/** One call per kind of event per stretch of working: `reset` when the user is back. */
export function createCallOnce(ask: (e: PhoneCallEvent) => Promise<PhoneCallResult> = requestPhoneCall) {
  const asked = new Set<PhoneCallEvent>()
  return {
    async call(event: PhoneCallEvent): Promise<PhoneCallResult | 'already'> {
      if (asked.has(event)) return 'already'
      asked.add(event)
      return ask(event)
    },
    reset(): void { asked.clear() },
  }
}

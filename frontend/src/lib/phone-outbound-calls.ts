/**
 * phone-outbound-calls.ts — place one call to a user (#369). Server-only; called from
 * /api/phone/outbound. Dials the user's verified number through the LiveKit outbound SIP
 * trunk, waits for the answer, then brings the user's agent into the room (the agent greets).
 */
import { randomBytes } from 'node:crypto'
import { SipClient } from 'livekit-server-sdk'
import { machineForPhone, serviceClient } from '@/lib/sandbox-claims'
import { bringAgentIn, hangUp, livekitHost } from '@/lib/phone-calls'
import {
  outboundDecision, outboundRoomName, outboundThrottled, outboundTrunkId, type OutboundRefusal,
} from '@/lib/phone-outbound'

/**
 * Checks everything that can be checked before dialling. `refused` names why (the
 * agent logs it); `run` dials and joins the agent in the background, since an
 * answer can take half a minute and the agent should not wait on it.
 */
export async function planOutboundCall(userId: string, publicOrigin?: string):
  Promise<{ refused: OutboundRefusal | 'unavailable' } | { run: () => Promise<void> }> {
  const admin = serviceClient()
  const host = livekitHost()
  if (!admin || !host) return { refused: 'unavailable' }
  const [{ data: inst }, { data: account }] = await Promise.all([
    admin.from('instances').select('sandbox_id, call_consent_at').eq('user_id', userId).single(),
    admin.auth.admin.getUserById(userId),
  ])
  const decision = outboundDecision({
    trunkId: outboundTrunkId(),
    consentAt: (inst?.call_consent_at as string | null | undefined) ?? null,
    phone: account?.user?.phone ?? null,
    phoneConfirmed: !!account?.user?.phone_confirmed_at,
  })
  if (!decision.ok) return { refused: decision.reason }
  // The machine must be this user's alone (the same check an inbound call passes).
  const owner = await machineForPhone(admin, decision.to)
  if (!owner || owner.userId !== userId || owner.sandboxId !== inst?.sandbox_id) return { refused: 'no-number' }
  if (outboundThrottled(userId)) return { refused: 'rate-limited' }
  const roomName = outboundRoomName(randomBytes(8).toString('hex'))
  const trunkId = outboundTrunkId()
  if (!roomName || !trunkId) return { refused: 'not-configured' }

  const run = async () => {
    try {
      // Rings until the user picks up; throws if nobody does, and the room is cleaned up.
      await new SipClient(host, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET).createSipParticipant(
        trunkId, decision.to, roomName,
        { participantIdentity: `sip_${decision.to}`, participantName: 'You', waitUntilAnswered: true, krispEnabled: true },
      )
    } catch (e) {
      console.warn(`[phone-out] ${roomName} not answered: ${(e as Error).message}`)
      await hangUp(roomName)
      return
    }
    try {
      await bringAgentIn(admin, roomName, owner, publicOrigin)
    } catch (e) {
      console.warn(`[phone-out] ${roomName} failed: ${(e as Error).message}`)
      await hangUp(roomName)
    }
  }
  return { run }
}

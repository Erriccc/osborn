/**
 * phone-outbound-calls.ts — place one call to a user (#369). Server-only; called from
 * /api/phone/outbound. Dials the user's verified number through the LiveKit outbound SIP
 * trunk, waits for the answer, brings the user's agent into the room, then speaks the notice.
 */
import { randomBytes } from 'node:crypto'
import { SipClient } from 'livekit-server-sdk'
import { machineForPhone, serviceClient } from '@/lib/sandbox-claims'
import { connectUserAgent } from '@/lib/connect-agent'
import { touchLastSeen } from '@/lib/last-seen'
import { agentLine, hangUp, livekitHost, playInto, say, HOLD_AUDIO_PATH } from '@/lib/phone-calls'
import {
  OUTBOUND_LINES, outboundDecision, outboundRoomName, outboundThrottled, outboundTrunkId, type OutboundEvent, type OutboundRefusal,
} from '@/lib/phone-outbound'

const NOTICE_MS = 14_000

/**
 * Checks everything that can be checked before dialling. `refused` names why (the
 * agent logs it); `run` dials and joins the agent in the background, since an
 * answer can take half a minute and the agent should not wait on it.
 */
export async function planOutboundCall(userId: string, event: OutboundEvent, publicOrigin?: string):
  Promise<{ refused: OutboundRefusal | 'unavailable' } | { run: () => Promise<void> }> {
  const admin = serviceClient()
  const host = livekitHost()
  if (!admin || !host) return { refused: 'unavailable' }
  const [{ data: inst }, { data: account }] = await Promise.all([
    admin.from('instances').select('sandbox_id, sync_token, call_consent_at').eq('user_id', userId).single(),
    admin.auth.admin.getUserById(userId),
  ])
  const phone = account?.user?.phone ?? null
  const decision = outboundDecision({
    trunkId: outboundTrunkId(),
    consentAt: (inst?.call_consent_at as string | null | undefined) ?? null,
    phone,
    phoneConfirmed: !!account?.user?.phone_confirmed_at,
  })
  if (!decision.ok) return { refused: decision.reason }
  const sandboxId = inst?.sandbox_id as string | undefined
  const syncToken = inst?.sync_token as string | undefined
  // The machine must be this user's alone (the same check an inbound call passes).
  const owner = phone ? await machineForPhone(admin, decision.to) : null
  if (!owner || owner.userId !== userId || owner.sandboxId !== sandboxId || !syncToken) return { refused: 'no-number' }
  if (outboundThrottled(userId, event)) return { refused: 'rate-limited' }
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
    const hold: { playing?: ReturnType<typeof playInto> } = {}
    try {
      const r = await connectUserAgent(userId, sandboxId, async () => syncToken, roomName,
        () => { hold.playing = playInto(roomName, 'hold', publicOrigin ? `${publicOrigin}${HOLD_AUDIO_PATH}` : undefined) })
      await (await hold.playing)?.()
      if (!r.ok) {
        console.warn(`[phone-out] could not bring the agent into ${roomName}: ${r.reason}`)
        await hangUp(roomName)
        return
      }
      touchLastSeen(admin, userId)
      await say(roomName, 'notice', agentLine(r.agentUrl, syncToken, OUTBOUND_LINES[event]), NOTICE_MS)
    } catch (e) {
      await (await hold.playing?.catch(() => null))?.()
      console.warn(`[phone-out] ${roomName} failed: ${(e as Error).message}`)
      await hangUp(roomName)
    }
  }
  return { run }
}

/**
 * Server-side cleanup after a hung room.disconnect(): the local Room instance is
 * abandoned, but LiveKit may still hold the agent as a ghost participant. Remove
 * it; if no one else is in the room (viewers do not count), delete the room.
 */
import { RoomServiceClient } from 'livekit-server-sdk'
import { ParticipantKind } from '@livekit/rtc-node'
import { roomOccupants } from './data-sender-auth.js'

type GhostClient = Pick<RoomServiceClient, 'removeParticipant' | 'listParticipants' | 'deleteRoom'>

export async function cleanupGhostRoom(
  roomName: string | null | undefined,
  agentIdentity: string,
  client: GhostClient | null = defaultRoomService(),
): Promise<'deleted' | 'removed' | 'failed' | 'skipped'> {
  if (!client || !roomName) return 'skipped'
  let removed = false
  try { await client.removeParticipant(roomName, agentIdentity); removed = true } catch (e) {
    console.warn(`👻 removeParticipant ${agentIdentity} in ${roomName}: ${(e as Error).message}`)
  }
  try {
    const left = roomOccupants((await client.listParticipants(roomName)).filter((p) => p.identity !== agentIdentity)
      .map((p) => ({ identity: p.identity, ingress: Number(p.kind) === ParticipantKind.INGRESS })))
    if (left === 0) {
      await client.deleteRoom(roomName)
      return 'deleted'
    }
    return removed ? 'removed' : 'failed'
  } catch (e) {
    console.warn(`👻 ghost cleanup failed for ${roomName}: ${(e as Error).message}`)
    return removed ? 'removed' : 'failed'
  }
}

export function defaultRoomService(): RoomServiceClient | null {
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = process.env
  return url && key && secret ? new RoomServiceClient(url, key, secret) : null
}

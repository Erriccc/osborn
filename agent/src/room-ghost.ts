/**
 * Server-side cleanup after a hung room.disconnect(): the local Room instance is
 * abandoned, but LiveKit may still hold the agent as a ghost participant. Remove
 * it; if no one else is in the room, delete the room.
 */
import { RoomServiceClient } from 'livekit-server-sdk'

type GhostClient = Pick<RoomServiceClient, 'removeParticipant' | 'listParticipants' | 'deleteRoom'>

export async function cleanupGhostRoom(
  roomName: string | null | undefined,
  agentIdentity: string | null | undefined,
  client: GhostClient | null = defaultClient(),
): Promise<'deleted' | 'removed' | 'failed' | 'skipped'> {
  if (!client || !roomName) return 'skipped'
  try {
    if (agentIdentity) {
      try { await client.removeParticipant(roomName, agentIdentity) } catch (e) {
        console.warn(`👻 removeParticipant ${agentIdentity} in ${roomName}: ${(e as Error).message}`)
      }
    }
    const left = await client.listParticipants(roomName)
    if (left.length === 0) {
      await client.deleteRoom(roomName)
      console.log(`👻 ghost cleanup: deleted empty room ${roomName}`)
      return 'deleted'
    }
    console.log(`👻 ghost cleanup: removed agent from ${roomName}; ${left.length} participant(s) remain`)
    return 'removed'
  } catch (e) {
    console.warn(`👻 ghost cleanup failed for ${roomName}: ${(e as Error).message}`)
    return 'failed'
  }
}

function defaultClient(): GhostClient | null {
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = process.env
  return url && key && secret ? new RoomServiceClient(url, key, secret) : null
}

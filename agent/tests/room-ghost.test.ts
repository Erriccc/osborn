import assert from 'node:assert'
import { cleanupGhostRoom } from '../src/room-ghost.js'
import { MEETING_CANVAS_IDENTITY } from '../src/data-sender-auth.js'
import { ParticipantKind } from '@livekit/rtc-node'

const mk = (identities: (string | { identity: string; kind: number })[], fail: { remove?: boolean; list?: boolean } = {}) => {
  const calls: string[] = []
  return { calls, c: {
    removeParticipant: async (r: string, i: string) => { calls.push(`remove ${r} ${i}`); if (fail.remove) throw new Error('x'); return {} as any },
    listParticipants: async () => { if (fail.list) throw new Error('y'); return identities.map((i) => typeof i === 'string' ? { identity: i } : i) as any },
    deleteRoom: async (r: string) => { calls.push(`delete ${r}`) },
  } }
}
let m = mk([])
assert.equal(await cleanupGhostRoom('r', 'agent', m.c), 'deleted')
assert.deepEqual(m.calls, ['remove r agent', 'delete r'])
m = mk(['user'])
assert.equal(await cleanupGhostRoom('r', 'agent', m.c), 'removed')
assert.deepEqual(m.calls, ['remove r agent'])
// Only a hidden viewer left: nobody is in the room.
m = mk(['viewer-1a2b3c4d'])
assert.equal(await cleanupGhostRoom('r', 'agent', m.c), 'deleted')
// Only the meeting canvas left: it is not a person either.
m = mk([MEETING_CANVAS_IDENTITY])
assert.equal(await cleanupGhostRoom('r', 'agent', m.c), 'deleted')
// Only a phone line player (ingress) left: media, not a person.
m = mk([{ identity: 'osborn-hold', kind: ParticipantKind.INGRESS }])
assert.equal(await cleanupGhostRoom('r', 'agent', m.c), 'deleted')
// The removal failed and the agent is still listed: it does not count as someone else.
m = mk(['agent'], { remove: true })
assert.equal(await cleanupGhostRoom('r', 'agent', m.c), 'deleted')
m = mk(['user'], { remove: true })
assert.equal(await cleanupGhostRoom('r', 'agent', m.c), 'failed')
m = mk([], { list: true })
assert.equal(await cleanupGhostRoom('r', 'agent', m.c), 'removed')
// A URL ingress participant (the phone line or meeting player) is not a person either.
{
  const calls: string[] = []
  const c = {
    removeParticipant: async () => ({}) as any,
    listParticipants: async () => [{ identity: 'line-player', kind: 1 }] as any,
    deleteRoom: async (r: string) => { calls.push(`delete ${r}`) },
  }
  assert.equal(await cleanupGhostRoom('r', 'agent', c), 'deleted')
  assert.deepEqual(calls, ['delete r'])
}
assert.equal(await cleanupGhostRoom(null, 'a', m.c), 'skipped')
assert.equal(await cleanupGhostRoom('r', 'a', null), 'skipped')
console.log('room-ghost ok')

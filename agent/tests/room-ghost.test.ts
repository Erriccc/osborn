import assert from 'node:assert'
import { cleanupGhostRoom } from '../src/room-ghost.js'

const mk = (remaining: number, failRemove = false) => {
  const calls: string[] = []
  return { calls, c: {
    removeParticipant: async (r: string, i: string) => { calls.push(`remove ${r} ${i}`); if (failRemove) throw new Error('x'); return {} as any },
    listParticipants: async () => new Array(remaining).fill({}) as any,
    deleteRoom: async (r: string) => { calls.push(`delete ${r}`) },
  } }
}
let m = mk(0)
assert.equal(await cleanupGhostRoom('r', 'agent', m.c), 'deleted')
assert.deepEqual(m.calls, ['remove r agent', 'delete r'])
m = mk(1)
assert.equal(await cleanupGhostRoom('r', 'agent', m.c), 'removed')
assert.deepEqual(m.calls, ['remove r agent'])
m = mk(0, true)
assert.equal(await cleanupGhostRoom('r', 'agent', m.c), 'deleted')
assert.equal(await cleanupGhostRoom(null, 'a', m.c), 'skipped')
assert.equal(await cleanupGhostRoom('r', 'a', null), 'skipped')
console.log('room-ghost ok')

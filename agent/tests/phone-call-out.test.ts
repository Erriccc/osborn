// Osborn rings the user (#369): the agent's ask and its once-per-event rule.
// Run: npx tsx agent/tests/phone-call-out.test.ts
import assert from 'node:assert/strict'
import { createCallOnce, readPhoneCallReply, requestPhoneCall } from '../src/phone-call-out.js'
import { isPhoneRoomName } from '../src/data-sender-auth.js'

assert.equal(readPhoneCallReply(202, { ok: true }), 'placed')
assert.equal(readPhoneCallReply(200, { ok: false, reason: 'no-consent' }), 'refused')
assert.equal(readPhoneCallReply(200, { ok: true }), 'error')
assert.equal(readPhoneCallReply(401, { error: 'unauthorized' }), 'error')
assert.equal(readPhoneCallReply(202, null), 'error')

let seen: { url: string; init: any } | null = null
const fakeFetch = (status: number, body: unknown) => (async (url: any, init: any) => { seen = { url, init }; return { status, json: async () => body } }) as any
assert.equal(await requestPhoneCall('done', 'tok-1234567890123456', fakeFetch(202, { ok: true }), 'https://fe.example'), 'placed')
assert.equal(seen!.url, 'https://fe.example/api/phone/outbound')
assert.equal(seen!.init.headers.Authorization, 'Bearer tok-1234567890123456')
assert.equal(seen!.init.body, JSON.stringify({ event: 'done' }))
assert.equal(await requestPhoneCall('done', undefined, fakeFetch(202, { ok: true })), 'error', 'no sync token: nothing is sent')
assert.equal(await requestPhoneCall('approval', 'tok', (async () => { throw new Error('down') }) as any, 'https://fe.example'), 'error')

let asked: string[] = []
const once = createCallOnce(async (e) => { asked.push(e); return 'placed' })
assert.equal(await once.call('done'), 'placed')
assert.equal(await once.call('done'), 'already', 'one call per event')
assert.equal(await once.call('approval'), 'placed', 'the other event has its own call')
once.reset()
assert.equal(await once.call('done'), 'placed', 'asks again once the user was back')
assert.deepEqual(asked, ['done', 'approval', 'done'])

// The agent joins the outbound room, and still refuses arbitrary names.
assert.ok(isPhoneRoomName('ocall-0123456789abcdef'))
assert.ok(isPhoneRoomName('call-_+15551230000_AbC123'))
assert.ok(!isPhoneRoomName('xcall-abc'))
assert.ok(!isPhoneRoomName('ocall-../x'))

console.log('phone-call-out: all passed')

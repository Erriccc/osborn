// Osborn calls you (#369) and WhatsApp calls in (#368): the pure rules.
// Run: cd frontend && npx tsx tests/phone-outbound.test.ts
import assert from 'node:assert/strict'
import {
  OUTBOUND_LINES, OUTBOUND_ROOM_PREFIX, outboundDecision, outboundRoomName, outboundThrottled, outboundTrunkId, parseOutboundEvent,
} from '../src/lib/phone-outbound'
import { phoneCallFromEvent } from '../src/lib/phone'

// Event parsing: only the two known kinds.
assert.equal(parseOutboundEvent({ event: 'done' }), 'done')
assert.equal(parseOutboundEvent({ event: 'approval' }), 'approval')
for (const bad of [null, {}, { event: 'other' }, { event: 1 }, 'done']) assert.equal(parseOutboundEvent(bad), null)
assert.ok(OUTBOUND_LINES.done && OUTBOUND_LINES.approval)

// Room name: never the inbound "call-" prefix (that would route it as a caller).
assert.equal(outboundRoomName('0123456789abcdef'), 'ocall-0123456789abcdef')
assert.ok(!outboundRoomName('0123456789abcdef')!.startsWith('call-'))
assert.equal(OUTBOUND_ROOM_PREFIX, 'ocall-')
assert.equal(outboundRoomName('../etc'), null)
assert.equal(outboundRoomName('ABCDEF0123456789'), null)

// Trunk id.
assert.equal(outboundTrunkId('ST_abc123'), 'ST_abc123')
assert.equal(outboundTrunkId(''), null)
assert.equal(outboundTrunkId(undefined), null)
assert.equal(outboundTrunkId('bad id;'), null)

// Decision: consent and a verified US number are both needed.
const ok = { trunkId: 'ST_abc', consentAt: '2026-12-01T00:00:00Z', phone: '12122345678', phoneConfirmed: true }
assert.deepEqual(outboundDecision({ ...ok, phone: '12122345678' }), { ok: true, to: '+12122345678' })
assert.deepEqual(outboundDecision({ ...ok, phone: '12122345678', consentAt: null }), { ok: false, reason: 'no-consent' })
assert.deepEqual(outboundDecision({ ...ok, phone: '12122345678', trunkId: null }), { ok: false, reason: 'not-configured' })
assert.deepEqual(outboundDecision({ ...ok, phone: '12122345678', phoneConfirmed: false }), { ok: false, reason: 'no-number' })
assert.deepEqual(outboundDecision({ ...ok, phone: null }), { ok: false, reason: 'no-number' })
assert.deepEqual(outboundDecision({ ...ok, phone: '442071838750' }), { ok: false, reason: 'no-number' })

// Throttle: one per user and event, six a day per user.
const t0 = 1_000_000
assert.equal(outboundThrottled('u1', 'done', t0), false)
assert.equal(outboundThrottled('u1', 'done', t0 + 1000), true, 'a repeat ask joins the first')
assert.equal(outboundThrottled('u1', 'approval', t0 + 1000), false, 'another kind is its own call')
assert.equal(outboundThrottled('u2', 'done', t0 + 1000), false, 'another user is not limited')
assert.equal(outboundThrottled('u1', 'done', t0 + 11 * 60_000), false, 'allowed again after 10 minutes')
let n = 0
for (let i = 0; i < 10; i++) if (!outboundThrottled('u3', i % 2 ? 'done' : 'approval', t0 + i * 11 * 60_000)) n++
assert.equal(n, 6, 'daily cap of 6')

// WhatsApp calls in (#368): Meta forwards to the same trunk, dialled number is the WhatsApp business number.
const ev = (trunk: string) => ({
  event: 'participant_joined',
  room: { name: 'call-_+12122345678_x' },
  participant: { identity: 'sip_+12122345678', kind: 3, attributes: { sipPhoneNumber: '+12122345678', sipTrunkPhoneNumber: trunk } },
})
const PHONE = '+13102341234', WA = '+14152342671'
assert.ok(phoneCallFromEvent(ev(PHONE), PHONE, WA), 'the phone number is accepted')
assert.ok(phoneCallFromEvent(ev(WA), PHONE, WA), 'the WhatsApp number is accepted')
assert.equal(phoneCallFromEvent(ev('+16175552222'), PHONE, WA), null, 'another number is refused')
assert.ok(phoneCallFromEvent(ev(PHONE), PHONE, undefined), 'phone only: as before')
assert.equal(phoneCallFromEvent(ev(WA), PHONE, undefined), null, 'WhatsApp number unset: refused as before')
assert.equal(phoneCallFromEvent(ev(WA), PHONE, 'not a number'), null, 'unreadable WhatsApp number fails closed')
assert.ok(phoneCallFromEvent(ev(WA), '', WA), 'WhatsApp only')

console.log('phone-outbound: all passed')

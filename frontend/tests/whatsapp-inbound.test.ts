// WhatsApp messages in (#679): signature, handshake, text parsing.
// Run: cd frontend && npx tsx tests/whatsapp-inbound.test.ts
import assert from 'node:assert'
import { createHmac } from 'node:crypto'
import { askAgentForReply, sendWhatsAppText, textMessages, verifyChallenge, verifyMetaSignature } from '../src/lib/whatsapp-inbound'

const body = '{"a":1}'
const sig = 'sha256=' + createHmac('sha256', 's3cret').update(body).digest('hex')
assert(verifyMetaSignature(body, sig, 's3cret'))
assert(!verifyMetaSignature(body, sig, 'other'))
assert(!verifyMetaSignature(body + ' ', sig, 's3cret'))
assert(!verifyMetaSignature(body, null, 's3cret'))
assert(!verifyMetaSignature(body, sig, undefined))
assert(!verifyMetaSignature(body, 'sha256=zz', 's3cret'))

const q = (o: Record<string, string>) => new URLSearchParams(o)
assert.equal(verifyChallenge(q({ 'hub.mode': 'subscribe', 'hub.verify_token': 't', 'hub.challenge': '42' }), 't'), '42')
assert.equal(verifyChallenge(q({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': '42' }), 't'), null)
assert.equal(verifyChallenge(q({ 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': '42' }), undefined), null)

const msg = (m: object) => ({ entry: [{ changes: [{ value: { messages: [m] } }] }] })
assert.deepEqual(textMessages(msg({ from: '15551230000', id: 'w1', timestamp: '100', type: 'text', text: { body: 'status?' } })),
  [{ id: 'w1', from: '15551230000', text: 'status?', phoneNumberId: '' }])
assert.deepEqual(textMessages(msg({ from: '1', id: 'w', timestamp: '1', type: 'image' })), [])
assert.deepEqual(textMessages(msg({ from: '1', id: 'w', timestamp: '1', type: 'text', text: { body: '  ' } })), [])
assert.deepEqual(textMessages({ entry: [{ changes: [{ value: { statuses: [{}] } }] }] }), [])
assert.deepEqual(textMessages(null), [])

assert.equal(textMessages({ entry: [{ changes: [{ value: { metadata: { phone_number_id: 'P1' }, messages: [{ from: '1', id: 'w2', type: 'text', text: { body: 'hi' } }] } }] }] })[0].phoneNumberId, 'P1')
assert.deepEqual(textMessages(msg({ from: '1', type: 'text', text: { body: 'no id' } })), [])

console.log('whatsapp-inbound: ok')

// Reply path: agent turn, then Meta send.
async function replyPath() {
  const calls: { url: string; init: any }[] = []
  const ok = (j: unknown) => (async (url: any, init: any) => { calls.push({ url: String(url), init }); return { ok: true, json: async () => j } as any }) as typeof fetch
  assert.equal(await askAgentForReply('https://a', 'tok', 'hi', ok({ reply: 'yes' })), 'yes')
  assert.equal(calls[0].url, 'https://a/text-turn')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok')
  assert.equal(await askAgentForReply('https://a', 'tok', 'hi', ok({ reply: '  ' })), null)
  assert.equal(await askAgentForReply('https://a', 'tok', 'hi', (async () => ({ ok: false }) as any) as typeof fetch), null)
  calls.length = 0
  assert.equal(await sendWhatsAppText('P1', 'mt', '15551230000', 'x'.repeat(5000), ok({})), true)
  assert.equal(calls[0].url, 'https://graph.facebook.com/v23.0/P1/messages')
  const sent = JSON.parse(calls[0].init.body)
  assert.equal(sent.to, '15551230000')
  assert.equal(sent.text.body.length, 4000)
  assert.equal(await sendWhatsAppText('P1', 'mt', '1', 'x', (async () => ({ ok: false }) as any) as typeof fetch), false)
}
replyPath().then(() => console.log('whatsapp reply path ok'))

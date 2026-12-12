// Osborn texts the user (#679): 24-hour window fallback. Run: cd frontend && npx tsx tests/whatsapp-outbound.test.ts
import assert from 'node:assert'
import { cleanNotice, isOutsideWindow, sendNotice, NOTICE_MAX } from '../src/lib/whatsapp-outbound'
import { whatsappBodyTemplateMessage } from '../src/lib/phone'

assert.equal(cleanNotice('a\n\tb   c\u0007'), 'a b c')
assert.equal(cleanNotice('x'.repeat(2000)).length, NOTICE_MAX)
assert.equal(cleanNotice(null), '')
assert(isOutsideWindow({ error: { code: 131047 } }))
assert(!isOutsideWindow({ error: { code: 131026 } }))
assert(!isOutsideWindow(null))
assert.deepEqual(whatsappBodyTemplateMessage('15551230000', 'hi', 'osborn_update', 'en_US').template.components, [{ type: 'body', parameters: [{ type: 'text', text: 'hi' }] }])

const cfg = { phoneNumberId: 'P1', token: 'T', template: 'osborn_update' }
const script = (...answers: { ok: boolean; json: unknown }[]) => {
  const sent: any[] = []
  const f = (async (_u: any, init: any) => { sent.push(JSON.parse(init.body)); const a = answers.shift()!; return { ok: a.ok, json: async () => a.json } as any }) as typeof fetch
  return { f, sent }
}
const accepted = { ok: true, json: { messages: [{ id: 'wamid.1' }] } }
const closed = { ok: false, json: { error: { code: 131047 } } }

async function main() {
  let s = script(accepted)
  assert.deepEqual(await sendNotice(cfg, '15551230000', 'done', s.f), { ok: true, via: 'text' })
  assert.equal(s.sent.length, 1)
  assert.equal(s.sent[0].type, 'text')

  s = script(closed, accepted)
  assert.deepEqual(await sendNotice(cfg, '15551230000', 'done', s.f), { ok: true, via: 'template' })
  assert.equal(s.sent[1].type, 'template')

  s = script(closed)
  assert.deepEqual(await sendNotice({ ...cfg, template: undefined }, '15551230000', 'done', s.f), { ok: false, reason: 'window' })
  assert.equal(s.sent.length, 1, 'no template configured: nothing else is tried')

  s = script({ ok: false, json: { error: { code: 131026 } } })
  assert.deepEqual(await sendNotice(cfg, '15551230000', 'done', s.f), { ok: false, reason: 'refused' })
  assert.equal(s.sent.length, 1, 'only the window error falls back to the template')

  s = script({ ok: true, json: {} })
  assert.deepEqual(await sendNotice(cfg, '15551230000', 'done', s.f), { ok: false, reason: 'refused' }, 'no message id is not a send')
  assert.deepEqual(await sendNotice(cfg, '15551230000', '  ', s.f), { ok: false, reason: 'refused' })
  const boom = (async () => { throw new Error('x') }) as unknown as typeof fetch
  assert.deepEqual(await sendNotice(cfg, '15551230000', 'done', boom), { ok: false, reason: 'error' })
  console.log('whatsapp-outbound: ok')
}
main()

// The hub's reach tools (#679): WhatsApp text and phone call. Run: npx tsx agent/tests/reach-user.test.ts
import assert from 'node:assert/strict'
import { reachCallRefusal, reachServers, sendWhatsAppToUser, REACH_TOOLS } from '../src/reach-user.js'

// Refusal: sub-agents only, only these tools.
assert.ok(reachCallRefusal(REACH_TOOLS[0], 'writer'))
assert.ok(reachCallRefusal(REACH_TOOLS[1], 'writer'))
assert.equal(reachCallRefusal(REACH_TOOLS[0], null), null)
assert.equal(reachCallRefusal('mcp__mail__draft', 'writer'), null)

const reply = (status: number, json: unknown) => {
  const calls: { url: string; init: any }[] = []
  const f = (async (url: any, init: any) => { calls.push({ url: String(url), init }); return { status, json: async () => json } as any }) as typeof fetch
  return { f, calls }
}

async function main() {
  // Request: the text is cleaned and secrets are redacted; the sync token is the only identity.
  let r = reply(200, { ok: true, via: 'text' })
  assert.equal(await sendWhatsAppToUser('done\n\u0007 ok', 'tok-1234567890abcdef', r.f, 'https://f'), 'Sent on WhatsApp.')
  assert.equal(r.calls[0].url, 'https://f/api/whatsapp/send')
  assert.equal(r.calls[0].init.headers.Authorization, 'Bearer tok-1234567890abcdef')
  assert.deepEqual(JSON.parse(r.calls[0].init.body), { text: 'done ok' })
  assert.deepEqual(Object.keys(JSON.parse(r.calls[0].init.body)), ['text'], 'no recipient field')

  r = reply(200, { ok: true, via: 'template' })
  assert.match(await sendWhatsAppToUser('hi', 'tok', r.f, 'https://f'), /template/)
  r = reply(200, { ok: false, reason: 'window' })
  assert.match(await sendWhatsAppToUser('hi', 'tok', r.f, 'https://f'), /^Not sent: .*24 hours/)
  r = reply(200, { ok: false, reason: 'no-number' })
  assert.match(await sendWhatsAppToUser('hi', 'tok', r.f, 'https://f'), /not verified/)
  r = reply(401, { error: 'unauthorized' })
  assert.match(await sendWhatsAppToUser('hi', 'tok', r.f, 'https://f'), /^Not sent/)
  assert.match(await sendWhatsAppToUser('   ', 'tok', r.f, 'https://f'), /empty/)
  assert.match(await sendWhatsAppToUser('hi', undefined, r.f, 'https://f'), /not linked/)
  const boom = (async () => { throw new Error('x') }) as unknown as typeof fetch
  assert.match(await sendWhatsAppToUser('hi', 'tok', boom, 'https://f'), /could not be reached/)

  // The server lists both tools and takes a fresh instance per call.
  const a = reachServers(async () => 'ok', async () => 'placed')()
  const b = reachServers(async () => 'ok', async () => 'placed')()
  assert.ok(a.reach && b.reach && a.reach !== b.reach)
  console.log('reach-user: ok')
}
main()

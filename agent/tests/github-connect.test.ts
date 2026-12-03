// Inline GitHub login (#463): device flow, token store, revocation. Run: npx tsx agent/tests/github-connect.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const g = await import('../src/github-connect.js')
const { CONTROL_MESSAGE_TYPES, READ_ONLY_MESSAGE_TYPES } = await import('../src/data-sender-auth.js')

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}
const TOKEN = 'gho_' + 'a'.repeat(30)
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
const dir = () => join(mkdtempSync(join(tmpdir(), 'ghc-')), 'github-token.json')
const device = { device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }

await t('flow: code card, pending, then connected; token stored 0600', async () => {
  const file = dir(); const events: any[] = []; let polls = 0
  const f = (async (url: string) => {
    if (url.includes('device/code')) return json(device)
    if (url.includes('access_token')) return json(++polls < 2 ? { error: 'authorization_pending' } : { access_token: TOKEN })
    return json({ login: 'octo-cat' })
  }) as any
  const h = g.startConnect({ fetch: f, emit: (e) => events.push(e), file, clientId: 'cid', sleep: async () => {} }, { reason: 'file this\n now', repo: 'o/r' })
  const end: any = await h.done
  assert.equal(events[0].state, 'code'); assert.equal(events[0].userCode, 'ABCD-1234'); assert.equal(events[0].reason, 'file this now')
  assert.deepEqual(end, { state: 'connected', login: 'octo-cat' })
  assert.equal(g.readToken(file), TOKEN)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.ok(!JSON.stringify(events).includes(TOKEN), 'token never in events')
})

await t('no client id: unavailable, no request', async () => {
  let called = false; const events: any[] = []
  const h = g.startConnect({ fetch: (async () => { called = true; return json({}) }) as any, emit: (e) => events.push(e), file: dir(), clientId: '' })
  assert.equal(((await h.done) as any).state, 'unavailable'); assert.equal(called, false)
})

await t('declined and expired end the flow with a plain message', async () => {
  for (const [err, state] of [['access_denied', 'denied'], ['expired_token', 'expired']] as const) {
    const f = (async (url: string) => url.includes('device/code') ? json(device) : json({ error: err })) as any
    const h = g.startConnect({ fetch: f, emit: () => {}, file: dir(), clientId: 'c', sleep: async () => {} })
    assert.equal(((await h.done) as any).state, state)
  }
})

await t('device start failure and a non-github link are errors', async () => {
  const bad = (async () => json({ ...device, verification_uri: 'https://evil.example/x' })) as any
  assert.equal(((await g.startConnect({ fetch: bad, emit: () => {}, file: dir(), clientId: 'c' }).done) as any).state, 'error')
  const down = (async () => { throw new Error('net') }) as any
  assert.equal(((await g.startConnect({ fetch: down, emit: () => {}, file: dir(), clientId: 'c' }).done) as any).state, 'error')
})

await t('cancel stops polling', async () => {
  let polls = 0; let h: any
  const f = (async (url: string) => { if (url.includes('device/code')) return json(device); polls++; return json({ error: 'authorization_pending' }) }) as any
  h = g.startConnect({ fetch: f, emit: () => {}, file: dir(), clientId: 'c', sleep: async () => { h.cancel() } })
  await h.done; assert.equal(polls, 0)
})

await t('revoked token is deleted, outage keeps it, valid returns it', async () => {
  const file = dir(); g.saveToken(TOKEN, 'octo', file)
  assert.equal(await g.validToken((async () => json({ login: 'octo' })) as any, file), TOKEN)
  assert.equal(await g.validToken((async () => json({}, 503)) as any, file), TOKEN)
  assert.equal(await g.validToken((async () => json({}, 401)) as any, file), null)
  assert.equal(existsSync(file), false); assert.equal(g.readToken(file), null)
})

await t('reason is cleaned; spoken line has no code', () => {
  assert.equal(g.cleanReason('a‮b\x00c'.repeat(100))!.length <= 120, true)
  assert.equal(g.cleanReason(42), undefined)
  assert.ok(!g.spokenConnectLine('o/r').includes('-'))
  assert.equal(g.spokenCode('AB-12'), 'A, B, dash, 1, 2')
})

await t('connect messages are controller-only', () => {
  for (const m of ['github_connect_start', 'github_connect_cancel']) { assert.ok(CONTROL_MESSAGE_TYPES.has(m)); assert.ok(!READ_ONLY_MESSAGE_TYPES.has(m)) }
})
console.log(`${pass} passed`)

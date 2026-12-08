// Agent email (#469): draft, read-back, send only on the very next spoken yes; Resend and Gmail backends with a fake fetch.
// Run: npx tsx agent/tests/mail.test.ts
import assert from 'node:assert/strict'

const { MailDrafts, resendBackend, gmailBackend, mailBackendFromEnv, mailCallRefusal, isMailAddress, rfc2822 } = await import('../src/mail.js')

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}
const fakeBackend = (result: any = { ok: true, id: 'm1' }) => {
  const sent: any[] = []
  return { sent, backend: { name: 'fake', from: 'agent@example.com', send: async (m: any) => { sent.push(m); return result } } }
}

await t('draft sends nothing; a yes on the very next turn sends once', async () => {
  const { backend, sent } = fakeBackend()
  const m = new MailDrafts(() => backend)
  m.noteUserTurn('email Sam that lunch is at noon')
  const rb = m.draft('sam@example.com', 'Lunch', 'Lunch is at noon.')
  assert.match(rb, /Read this back/); assert.match(rb, /agent@example\.com/); assert.equal(sent.length, 0)
  m.noteUserTurn('yes')
  assert.match(await m.confirm(), /^Sent to sam@example\.com/)
  assert.equal(sent.length, 1)
  assert.match(await m.confirm(), /no drafted email/)
  assert.equal(sent.length, 1)
})

await t('no yes, a "go", or a turn in between never sends', async () => {
  for (const turns of [[], ['go'], ['ok do it'], ['yes', 'wait what'], ['no']]) {
    const { backend, sent } = fakeBackend()
    const m = new MailDrafts(() => backend)
    m.draft('sam@example.com', 'Hi', 'Hello.')
    for (const x of turns) m.noteUserTurn(x)
    assert.match(await m.confirm(), /^Not sent/, turns.join('|'))
    assert.equal(sent.length, 0)
  }
})

await t('a yes said before the draft does not confirm it', async () => {
  const { backend, sent } = fakeBackend()
  const m = new MailDrafts(() => backend)
  m.noteUserTurn('yes')
  m.draft('sam@example.com', 'Hi', 'Hello.')
  assert.match(await m.confirm(), /^Not sent/); assert.equal(sent.length, 0)
})

await t('bad recipients, empty fields and no account are refused at draft', () => {
  const { backend } = fakeBackend()
  const m = new MailDrafts(() => backend)
  for (const to of ['', 'sam', 'a@b.com, c@d.com', 'a@b.com\nBcc: x@y.com', '<a@b.com>', 'a b@c.com']) assert.match(m.draft(to, 'Hi', 'x'), /^Not drafted/, to)
  assert.match(m.draft('a@b.com', '  ', 'x'), /^Not drafted/)
  assert.match(m.draft('a@b.com', 'Hi', ''), /^Not drafted/)
  assert.match(new MailDrafts(() => null).draft('a@b.com', 'Hi', 'x'), /not set up/)
})

await t('subject and body lose control characters and secrets', async () => {
  const { backend, sent } = fakeBackend()
  const m = new MailDrafts(() => backend)
  m.draft('a@b.com', 'Hi\r\nBcc: x@y.com‮', 'line one\r\n\r\n\r\n\r\nline two sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789')
  m.noteUserTurn('yes'); await m.confirm()
  assert.ok(!/[\r\n‮]/.test(sent[0].subject)); assert.ok(!/sk-ant-api03/.test(sent[0].body)); assert.ok(!/\n\n\n/.test(sent[0].body))
})

await t('a failed send keeps the draft and does not count toward the hourly cap', async () => {
  const { backend, sent } = fakeBackend({ ok: false, error: 'Resend refused the mail (HTTP 500)' })
  const m = new MailDrafts(() => backend)
  m.draft('a@b.com', 'Hi', 'x'); m.noteUserTurn('yes')
  assert.match(await m.confirm(), /^Not sent: Resend refused/)
  assert.equal(sent.length, 1)
  backend.send = async (x: any) => { sent.push(x); return { ok: true } }
  assert.match(await m.confirm(), /^Sent/)
})

await t('ten sends an hour is the limit', async () => {
  const { backend } = fakeBackend()
  let now = 1_000_000
  const m = new MailDrafts(() => backend, undefined, () => now)
  const one = async () => { m.draft('a@b.com', 'Hi', 'x'); m.noteUserTurn('yes'); return m.confirm() }
  for (let i = 0; i < 10; i++) assert.match(await one(), /^Sent/)
  assert.match(await one(), /limit/)
  now += 61 * 60_000
  assert.match(await one(), /^Sent/)
})

await t('resend backend posts to the own-domain address with the key', async () => {
  const calls: any[] = []
  const b = resendBackend({ apiKey: 're_key', domain: 'mail.example.com', handle: 'Osborn!', replyTo: 'me@x.com' }, (async (url: any, init: any) => { calls.push({ url, init }); return new Response(JSON.stringify({ id: 'abc' }), { status: 200 }) }) as any)
  assert.equal(b.from, 'osborn@mail.example.com')
  assert.deepEqual(await b.send({ to: 'a@b.com', subject: 'S', body: 'B' }), { ok: true, id: 'abc' })
  assert.equal(calls[0].url, 'https://api.resend.com/emails')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer re_key')
  const sentBody = JSON.parse(calls[0].init.body)
  assert.deepEqual([sentBody.from, sentBody.to, sentBody.reply_to], ['osborn@mail.example.com', ['a@b.com'], 'me@x.com'])
})

await t('resend failure and network error come back as text, never a throw or the key', async () => {
  const bad = resendBackend({ apiKey: 're_key', domain: 'x.com' }, (async () => new Response(JSON.stringify({ message: 'domain not verified' }), { status: 403 })) as any)
  const r: any = await bad.send({ to: 'a@b.com', subject: 'S', body: 'B' })
  assert.equal(r.ok, false); assert.match(r.error, /403.*domain not verified/); assert.ok(!r.error.includes('re_key'))
  const down = resendBackend({ apiKey: 're_key', domain: 'x.com' }, (async () => { throw new Error('boom re_key') }) as any)
  const r2: any = await down.send({ to: 'a@b.com', subject: 'S', body: 'B' })
  assert.equal(r2.ok, false); assert.ok(!r2.error.includes('re_key'))
})

await t('gmail backend refreshes a token once, then sends a raw message with an encoded subject', async () => {
  const calls: any[] = []
  const b = gmailBackend({ clientId: 'cid', clientSecret: 'sec', refreshToken: 'rt', address: 'me@gmail.com' }, (async (url: any, init: any) => {
    calls.push({ url, init })
    return String(url).includes('oauth2') ? new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }), { status: 200 }) : new Response(JSON.stringify({ id: 'g1' }), { status: 200 })
  }) as any)
  assert.deepEqual(await b.send({ to: 'a@b.com', subject: 'Héllo', body: 'Hi' }), { ok: true, id: 'g1' })
  await b.send({ to: 'a@b.com', subject: 'Again', body: 'Hi' })
  assert.equal(calls.filter((c) => String(c.url).includes('oauth2')).length, 1)
  const send = calls.find((c) => String(c.url).includes('gmail.googleapis.com'))
  assert.equal(send.init.headers.Authorization, 'Bearer at')
  const raw = Buffer.from(JSON.parse(send.init.body).raw, 'base64url').toString('utf8')
  assert.match(raw, /^From: me@gmail\.com\r\nTo: a@b\.com\r\nSubject: =\?UTF-8\?B\?/)
  assert.ok(!/H[ée]llo/.test(raw))
})

await t('gmail with a dead refresh token says to reconnect and sends nothing', async () => {
  const calls: string[] = []
  const b = gmailBackend({ clientId: 'c', clientSecret: 's', refreshToken: 'r', address: 'me@gmail.com' }, (async (url: any) => { calls.push(String(url)); return new Response('{"error":"invalid_grant"}', { status: 400 }) }) as any)
  const r: any = await b.send({ to: 'a@b.com', subject: 'S', body: 'B' })
  assert.equal(r.ok, false); assert.match(r.error, /connect Gmail again/); assert.equal(calls.length, 1)
})

await t('backend choice: explicit, else Gmail when connected, else own domain, else none', () => {
  const gm = { GOOGLE_MAIL_CLIENT_ID: 'c', GOOGLE_MAIL_CLIENT_SECRET: 's', GMAIL_REFRESH_TOKEN: 'r', GMAIL_ADDRESS: 'me@gmail.com' }
  const rs = { RESEND_API_KEY: 'k', OSBORN_MAIL_DOMAIN: 'mail.example.com' }
  assert.equal(mailBackendFromEnv({ ...gm, ...rs } as any)?.name, 'gmail')
  assert.equal(mailBackendFromEnv({ ...gm, ...rs, OSBORN_MAIL_BACKEND: 'resend' } as any)?.name, 'resend')
  assert.equal(mailBackendFromEnv(rs as any)?.name, 'resend')
  assert.equal(mailBackendFromEnv({ ...rs, OSBORN_MAIL_BACKEND: 'gmail' } as any), null)
  assert.equal(mailBackendFromEnv({ RESEND_API_KEY: 'k', OSBORN_MAIL_DOMAIN: 'not a domain' } as any), null)
  assert.equal(mailBackendFromEnv({} as any), null)
})

await t('sub-agents are refused both tools; the main conversation is not', () => {
  assert.match(mailCallRefusal('mcp__mail__confirm', 'writer') ?? '', /sub-agent/)
  assert.match(mailCallRefusal('mcp__mail__draft', 'researcher') ?? '', /sub-agent/)
  assert.equal(mailCallRefusal('mcp__mail__confirm', undefined), null)
  assert.equal(mailCallRefusal('Bash', 'writer'), null)
})

await t('address check and message format', () => {
  assert.ok(isMailAddress('a.b+c@d.example.com')); assert.ok(!isMailAddress('a@b')); assert.ok(!isMailAddress('a@b.com>'))
  assert.ok(rfc2822('me@x.com', { to: 'a@b.com', subject: 'S', body: 'x'.repeat(200) }).split('\r\n').every((l) => l.length <= 78))
})

console.log(`${pass} passed`)

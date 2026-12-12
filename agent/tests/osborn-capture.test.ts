// Osborn capture (#583): one mid-call Osborn problem is filed to Osborn's own repo, no research or fix in the project session.
// Run: npx tsx agent/tests/osborn-capture.test.ts
import assert from 'node:assert/strict'

const { OSBORN_CAPTURE_REPO, captureEnabled, CAPTURE_TOOL, captureCallRefusal, OsbornCapture } = await import('../src/osborn-capture.js')

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}
const URL_ = 'https://github.com/Erriccc/osborn/issues/9999'
// A frontend reply that carries the issue URL in every shape a route might use.
const okReply = (b?: any) => ({
  ok: true, status: 200,
  json: async () => ({ results: [{ key: b?.items?.[0]?.key, action: 'created', url: URL_ }] }),
  text: async () => JSON.stringify({ ok: true, url: URL_ }),
})
const mk = (reply: (b?: any) => any = okReply, now?: () => number) => {
  const calls: { url: string; init: any; body: any }[] = []
  const fetchFn = async (url: any, init: any) => {
    let body: any = null
    try { body = JSON.parse(init?.body) } catch {}
    calls.push({ url: String(url), init, body })
    const r = reply(body)
    if (r instanceof Error) throw r
    return r
  }
  const cap = new OsbornCapture({ frontendUrl: 'https://app.example.com', syncToken: 'sync-token-abc', fetchFn: fetchFn as any, ...(now ? { now } : {}) })
  return { cap, calls }
}

await t('constants', () => {
  assert.equal(OSBORN_CAPTURE_REPO, 'Erriccc/osborn')
  assert.equal(CAPTURE_TOOL, 'mcp__osborn__capture_issue')
})

await t('captureEnabled: default off, on|1|true only', () => {
  assert.equal(captureEnabled({}), false)
  assert.equal(captureEnabled({ OSBORN_CAPTURE: '' }), false)
  assert.equal(captureEnabled({ OSBORN_CAPTURE: 'off' }), false)
  assert.equal(captureEnabled({ OSBORN_CAPTURE: '0' }), false)
  assert.equal(captureEnabled({ OSBORN_CAPTURE: 'maybe' }), false)
  for (const v of ['on', '1', 'true']) assert.equal(captureEnabled({ OSBORN_CAPTURE: v }), true, v)
})

await t('captureCallRefusal: sub-agent refused, main and other tools not', () => {
  assert.ok(captureCallRefusal(CAPTURE_TOOL, 'writer'))
  assert.ok(captureCallRefusal(CAPTURE_TOOL, 'researcher'))
  assert.equal(captureCallRefusal(CAPTURE_TOOL, null), null)
  assert.equal(captureCallRefusal(CAPTURE_TOOL, undefined as any), null)
  assert.equal(captureCallRefusal('Bash', 'writer'), null)
  assert.equal(captureCallRefusal('mcp__dispatch__send', 'writer'), null)
})

await t('capture posts one item to /api/follow-through for Erriccc/osborn', async () => {
  const { cap, calls } = mk()
  cap.noteUserTurn('the voice cut out again')
  const out = await cap.capture('Voice cuts out mid reply', 'TTS stopped after 3 words')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://app.example.com/api/follow-through')
  assert.equal(calls[0].init.method, 'POST')
  assert.match(JSON.stringify(calls[0].init.headers), /sync-token-abc/)
  const b = calls[0].body
  assert.equal(b.projectId, 'git:erriccc/osborn')
  assert.equal(b.repo, undefined)
  const items = b.items ?? [b.item]
  assert.equal(items.length, 1)
  assert.equal(items[0].kind, 'osborn_report')
  assert.equal(items[0].text, 'Voice cuts out mid reply')
  assert.equal(items[0].body, 'TTS stopped after 3 words')
  assert.equal(items[0].source, 'explicit')
  assert.equal(items[0].origin, 'tool')
  assert.ok(out.includes(URL_))
  assert.match(out, /do not investigate/i)
})

await t('secrets are redacted before sending', async () => {
  const { cap, calls } = mk()
  cap.noteUserTurn('x')
  const key = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef'
  await cap.capture(`Leaks ${key}`, `header was Authorization: Bearer ${key}\nkey=${key}`)
  assert.equal(calls.length, 1)
  assert.ok(!calls[0].init.body.includes('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'), 'key leaked')
})

await t('title is one line <=200 chars, evidence <=1200 chars', async () => {
  const { cap, calls } = mk()
  cap.noteUserTurn('x')
  await cap.capture('line one\nline two ' + 'a'.repeat(500), 'e'.repeat(5000))
  const it = (calls[0].body.items ?? [calls[0].body.item])[0]
  assert.ok(!/\n/.test(it.text))
  assert.ok(it.text.length <= 200)
  assert.ok(it.body.length <= 1200)
})

await t('empty title is not filed', async () => {
  const { cap, calls } = mk()
  cap.noteUserTurn('x')
  for (const title of ['', '   ', '\n']) assert.match(await cap.capture(title, 'evidence'), /^Not filed/)
  assert.equal(calls.length, 0)
})

await t('frontend held reply and fetch failure are Not filed', async () => {
  const held = mk((b) => ({ ok: true, status: 200, json: async () => ({ results: [{ key: b?.items?.[0]?.key, action: 'held' }] }), text: async () => '{}' }))
  held.cap.noteUserTurn('x')
  assert.match(await held.cap.capture('t', 'e'), /^Not filed/)
  const bad = mk(() => new Error('network down'))
  bad.cap.noteUserTurn('x')
  assert.match(await bad.cap.capture('t', 'e'), /^Not filed/)
  const http = mk(() => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }), text: async () => 'boom' }))
  http.cap.noteUserTurn('x')
  assert.match(await http.cap.capture('t', 'e'), /^Not filed/)
})

await t('hourly cap of 5: the 6th is Not filed, an hour later it works again', async () => {
  let clock = 1_000_000
  const { cap, calls } = mk(okReply, () => clock)
  for (let i = 0; i < 5; i++) { cap.noteUserTurn('t' + i); const r = await cap.capture('Problem ' + i, 'ev'); assert.ok(r.includes(URL_), 'capture ' + i) }
  cap.noteUserTurn('t6')
  assert.match(await cap.capture('Problem 6', 'ev'), /^Not filed/)
  assert.equal(calls.length, 5)
  clock += 61 * 60_000
  cap.noteUserTurn('t7')
  assert.ok((await cap.capture('Problem 7', 'ev')).includes(URL_))
})

await t('researchRefusal: null before any capture', () => {
  const { cap } = mk()
  cap.noteUserTurn('x')
  assert.equal(cap.researchRefusal('Bash', { command: 'gh issue view 12 --repo Erriccc/osborn' }, null), null)
  assert.equal(cap.researchRefusal('Read', { file_path: '/home/u/osborn/agent/src/index.ts' }, null), null)
})

await t('researchRefusal after a capture: gh/git on Osborn repo and reads in its checkout refused', async () => {
  const { cap } = mk()
  cap.noteUserTurn('x')
  await cap.capture('Problem', 'ev')
  assert.ok(cap.researchRefusal('Bash', { command: 'gh issue list --repo Erriccc/osborn' }, null))
  assert.ok(cap.researchRefusal('Bash', { command: 'gh api repos/Erriccc/osborn/issues' }, null))
  assert.ok(cap.researchRefusal('Bash', { command: 'git -C /home/u/osborn log' }, null) || cap.researchRefusal('Bash', { command: 'git clone https://github.com/Erriccc/osborn.git' }, null))
  assert.ok(cap.researchRefusal('Read', { file_path: '/home/u/osborn/agent/src/index.ts' }, null))
  assert.ok(cap.researchRefusal('Grep', { pattern: 'x', path: '/home/u/osborn/frontend/src' }, null))
  assert.ok(cap.researchRefusal('Glob', { pattern: '*.ts', path: '/home/u/osborn/agent/src' }, null))
  assert.ok(cap.researchRefusal('Bash', { command: 'rg foo /home/u/osborn/agent/src' }, null))
  assert.ok(cap.researchRefusal('Bash', { command: 'ls /home/u/osborn/agent && cat y' }, null))
  assert.ok(cap.researchRefusal('Task', { prompt: 'read /home/u/osborn/agent/src and fix it' }, null))
  assert.equal(cap.researchRefusal('Task', { prompt: 'refactor the billing module' }, null), null)
  // unrelated calls pass
  assert.equal(cap.researchRefusal('Bash', { command: 'ls -la' }, null), null)
  assert.equal(cap.researchRefusal('Bash', { command: 'gh issue list --repo someone/else' }, null), null)
  assert.equal(cap.researchRefusal('Read', { file_path: '/home/u/myproject/src/a.ts' }, null), null)
  assert.equal(cap.researchRefusal('Write', { file_path: '/home/u/myproject/a.ts' }, null), null)
})

await t('researchRefusal clears on the next user turn', async () => {
  const { cap } = mk()
  cap.noteUserTurn('x')
  await cap.capture('Problem', 'ev')
  assert.ok(cap.researchRefusal('Read', { file_path: '/home/u/osborn/agent/src/index.ts' }, null))
  cap.noteUserTurn('ok, what next?')
  assert.equal(cap.researchRefusal('Read', { file_path: '/home/u/osborn/agent/src/index.ts' }, null), null)
  assert.equal(cap.researchRefusal('Bash', { command: 'gh issue list --repo Erriccc/osborn' }, null), null)
})

await t('a failed capture does not start the research block', async () => {
  const bad = mk(() => new Error('down'))
  bad.cap.noteUserTurn('x')
  await bad.cap.capture('t', 'e')
  assert.equal(bad.cap.researchRefusal('Read', { file_path: '/home/u/osborn/agent/src/index.ts' }, null), null)
})

console.log(`\n${pass} passed`)

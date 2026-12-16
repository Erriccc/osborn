// #653: the follow-through client sends {projectId, items} and never a repo; a 409 "needs link" is its own
// answer; the network-error path returns 'error' and calls onFailure; logged detail never carries the sync
// token, newlines or secrets.
// Run: npx tsx agent/tests/follow-through-client.test.ts
import assert from 'node:assert/strict'
const { postFollowThrough, fetchKnownIssues, readFollowThroughReply, projectRepoCall } = await import('../src/follow-through-client.js') as any

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}

const TOKEN = 'sync-token-abcdef0123456789-SECRETVALUE'
const PID = 'dir:0123456789abcdef'
const item = { key: 'a'.repeat(12), kind: 'ask', text: 'remind me to ship', source: 'explicit' as const, origin: 'user_mic' as const }
const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

await t('sends {projectId, items} with the bearer token and never a repo', async () => {
  let seen: any
  const f = (async (url: string, init: any) => { seen = { url, init, body: JSON.parse(init.body) }; return new Response(JSON.stringify({ results: [{ key: item.key, action: 'created', url: 'https://github.com/o/r/issues/1' }], repo: 'o/r' }), { status: 200 }) }) as unknown as typeof fetch
  const r = await postFollowThrough('https://f', TOKEN, PID, [item], f)
  assert.ok(Array.isArray(r) && r[0].action === 'created')
  assert.equal(seen.url, 'https://f/api/follow-through')
  assert.equal(seen.body.projectId, PID)
  assert.ok(!('repo' in seen.body), 'no repo field in the request')
  assert.equal(seen.init.headers.Authorization, `Bearer ${TOKEN}`)
})

await t('409 "needs link" answers needs-link and logs nothing alarming', async () => {
  const r = await postFollowThrough('https://f', TOKEN, PID, [item], reply(409, { error: 'needs link' }))
  assert.equal(r, 'needs-link')
})

await t('a 409 with another error is an error, not needs-link', async () => {
  const r = await postFollowThrough('https://f', TOKEN, PID, [item], reply(409, { error: 'something else' }))
  assert.equal(r, 'error')
})

await t('no token, no url, no projectId or nothing to send: error without a request', async () => {
  let n = 0
  const f = (async () => { n++; return new Response('{}') }) as unknown as typeof fetch
  assert.equal(await postFollowThrough('https://f', undefined, PID, [item], f), 'error')
  assert.equal(await postFollowThrough('', TOKEN, PID, [item], f), 'error')
  assert.equal(await postFollowThrough('https://f', TOKEN, '', [item], f), 'error')
  assert.equal(await postFollowThrough('https://f', TOKEN, PID, [], f), 'error')
  assert.equal(n, 0)
})

await t('readFollowThroughReply keeps why on held results and tolerates an informational repo', () => {
  const r = readFollowThroughReply(200, { results: [{ key: item.key, action: 'held', why: 'security' }, { key: 'b'.repeat(12), action: 'held', why: 'public' }], repo: 'o/r' })
  assert.ok(Array.isArray(r))
  assert.deepEqual((r as any[]).map((x) => x.why), ['security', 'public'])
})

await t('network error: returns error and calls onFailure once', async () => {
  const details: string[] = []
  const f = (async () => { throw new Error('connect ECONNREFUSED 10.0.0.1:443') }) as unknown as typeof fetch
  const r = await postFollowThrough('https://f', TOKEN, PID, [item], f, 1000, (d) => details.push(d))
  assert.equal(r, 'error')
  assert.equal(details.length, 1)
  assert.ok(details[0].length > 0)
})

await t('the sync token never appears in a logged detail (network message, response error, known issues)', async () => {
  const details: string[] = []
  const f1 = (async () => { throw new Error(`fetch to https://f failed with header Authorization: Bearer ${TOKEN}`) }) as unknown as typeof fetch
  await postFollowThrough('https://f', TOKEN, PID, [item], f1, 1000, (d) => details.push(d))
  await postFollowThrough('https://f', TOKEN, PID, [item], reply(403, { error: `bad token ${TOKEN}` }), 1000, (d) => details.push(d))
  await postFollowThrough('https://f', TOKEN, PID, [item], reply(500, { error: `echo ${TOKEN}` }), 1000, (d) => details.push(d))
  await fetchKnownIssues('https://f', TOKEN, PID, f1, 1000, (d) => details.push(d))
  await fetchKnownIssues('https://f', TOKEN, PID, reply(401, { error: `nope ${TOKEN}` }), 1000, (d) => details.push(d))
  assert.ok(details.length >= 3, `details ${details.length}`)
  for (const d of details) assert.ok(!d.includes(TOKEN) && !d.includes('SECRETVALUE'), `leaked: ${d}`)
})

await t('logged detail has no newlines or control characters and secrets are redacted', async () => {
  const details: string[] = []
  const ghp = 'ghp_' + 'A1b2C3d4E5'.repeat(4)
  const ant = 'sk-ant-api03-' + 'x'.repeat(30)
  const f = (async () => { throw new Error(`line one\r\nline two\n${ghp}\t${ant}\u0007bell\u001b[31m`) }) as unknown as typeof fetch
  await postFollowThrough('https://f', TOKEN, PID, [item], f, 1000, (d) => details.push(d))
  await postFollowThrough('https://f', TOKEN, PID, [item], reply(500, { error: `bad\nthing ${ghp}` }), 1000, (d) => details.push(d))
  assert.ok(details.length === 2)
  for (const d of details) {
    assert.ok(!/[\r\n\u0000-\u0008\u000b-\u001f\u007f]/.test(d), `control chars in ${JSON.stringify(d)}`)
    assert.ok(!d.includes(ghp) && !d.includes(ant), `secret in ${d}`)
  }
})

await t('a very long error message is capped', async () => {
  const details: string[] = []
  const f = (async () => { throw new Error('x'.repeat(5000)) }) as unknown as typeof fetch
  await postFollowThrough('https://f', TOKEN, PID, [item], f, 1000, (d) => details.push(d))
  assert.ok(details[0].length < 400, `len ${details[0].length}`)
})

await t('fetchKnownIssues posts {projectId} and maps a 409 needs link to null', async () => {
  let body: any
  const f = (async (_u: string, init: any) => { body = JSON.parse(init.body); return new Response(JSON.stringify({ error: 'needs link' }), { status: 409 }) }) as unknown as typeof fetch
  const r = await fetchKnownIssues('https://f', TOKEN, PID, f)
  assert.equal(r, null)
  assert.equal(body.projectId, PID)
  assert.ok(!('repo' in body))
})

await t('fetchKnownIssues reads a valid list', async () => {
  const r = await fetchKnownIssues('https://f', TOKEN, PID, reply(200, { issues: [{ number: 1, title: 'x', state: 'open', url: 'https://github.com/o/r/issues/1' }] }))
  assert.equal(r?.length, 1)
})

await t('projectRepoCall: ok result, refusal and network error shapes; token never in detail', async () => {
  let seen: any
  const okF = (async (url: string, init: any) => { seen = { url, body: JSON.parse(init.body), auth: init.headers.Authorization }; return new Response(JSON.stringify({ linked: true, repo: 'o/r' }), { status: 200 }) }) as unknown as typeof fetch
  const a = await projectRepoCall('https://f', TOKEN, { action: 'status', projectId: PID }, okF)
  assert.equal(a.ok, true)
  assert.deepEqual(a.data, { linked: true, repo: 'o/r' })
  assert.equal(seen.url, 'https://f/api/project-repo')
  assert.equal(seen.auth, `Bearer ${TOKEN}`)
  const b = await projectRepoCall('https://f', TOKEN, { action: 'confirm' }, reply(400, { error: `confirmation required ${TOKEN}` }))
  assert.equal(b.ok, false)
  assert.ok(!b.detail.includes(TOKEN))
  const c = await projectRepoCall('https://f', TOKEN, { action: 'status' }, (async () => { throw new Error(`down ${TOKEN}\n`) }) as unknown as typeof fetch)
  assert.equal(c.ok, false)
  assert.ok(!c.detail.includes(TOKEN) && !/\n/.test(c.detail))
})

console.log(`\n${pass} passed`)

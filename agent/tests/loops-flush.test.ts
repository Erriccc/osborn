// Follow-through (#378) flush: what is sent, what is marked filed, the per-session lock.
// Run: npx tsx agent/tests/loops-flush.test.ts
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const home = mkdtempSync(join(tmpdir(), 'loops-flush-test-'))
process.env.CLAUDE_CONFIG_DIR = join(home, '.claude')
process.env.HOME = home // the saved project mode is read from ~/.osborn/config.yaml
const cwd = join(home, 'proj')
mkdirSync(cwd, { recursive: true })
const L = await import('../src/loops-ledger.js')
const { flushSession, filingRepo, filingOffer, sweepDue, sweepable } = await import('../src/loops-flush.js')
const { readPublicSince, ignoredModeReason } = await import('../src/config.js')
const { acquireLock, releaseLock } = await import('../src/content/lens-paths.js')

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}

let sent: any[] = []
// A stand-in for the route: files everything explicit, holds inferred (as for a public repo).
const routeStub = (mode: 'ok' | 'fail' = 'ok') => (async (_url: string, init: any) => {
  const body = JSON.parse(init.body)
  sent.push(body)
  if (mode === 'fail') return new Response('{}', { status: 503 })
  const results = body.items.map((i: any, n: number) => i.source === 'explicit'
    ? { key: i.key, action: 'created', url: `https://github.com/o/r/issues/${n + 1}` }
    : { key: i.key, action: 'held' })
  return new Response(JSON.stringify({ results }), { status: 200 })
}) as unknown as typeof fetch
const deps = (extra: any = {}) => ({ publicSince: () => '2000-01-01T00:00:00.000Z', syncToken: 'tok-0123456789abcdef', frontendUrl: 'https://f', repoFor: () => 'o/r', linkedRepo: () => undefined, fetchFn: routeStub(), filerCap: null, ...extra })

function seed(sid: string) {
  L.appendLoopRecord(sid, cwd, { kind: 'prompt', text: 'remind me to ship', origin: 'user_mic', fg: true })
  L.appendLoopRecord(sid, cwd, { kind: 'ask', id: L.loopIds.ask('remind me to ship'), text: 'remind me to ship', source: 'explicit', origin: 'user_mic', fg: true })
  L.appendLoopRecord(sid, cwd, { kind: 'todo', id: L.loopIds.todo('wire the route'), text: 'wire the route', status: 'pending', source: 'inferred', origin: 'tool', fg: true })
  L.appendLoopRecord(sid, cwd, { kind: 'ask', id: L.loopIds.ask('remind me bg'), text: 'remind me bg', source: 'explicit', origin: 'user_mic', fg: false })
}

await t('posts only unfiled items; explicit-only for public repos', async () => {
  seed('s1'); sent = []
  const r = await flushSession('s1', cwd, deps())
  assert.equal(r.status, 'done')
  assert.equal(sent.length, 1)
  const kinds = sent[0].items.map((i: any) => i.kind).sort()
  assert.deepEqual(kinds, ['ask', 'todo'], 'prompt lines and background items are never sent')
  assert.ok(sent[0].items.every((i: any) => /^[0-9a-f]{12}$/.test(i.key)))
  // Second flush: the explicit one is filed and the inferred one was held by this repo: nothing is sent.
  sent = []
  const again = await flushSession('s1', cwd, deps())
  assert.equal(again.status, 'nothing')
  assert.equal(sent.length, 0)
  const held = L.readLoopRecords('s1', cwd).filter((x) => x.kind === 'held')
  assert.deepEqual(held.map((h) => [h.id, h.repo]), [[L.loopIds.todo('wire the route'), 'o/r']])
  // A different repo has not held it: it would be sent there.
  sent = []
  await flushSession('s1', cwd, deps({ repoFor: () => 'o/other' }))
  assert.deepEqual(sent[0].items.map((i: any) => i.kind), ['todo'])
})

await t('explicit asks are never starved: 25 inferred then 1 ask, through the public stand-in', async () => {
  for (let i = 0; i < 25; i++) {
    L.appendLoopRecord('s-many', cwd, { kind: 'todo', id: L.loopIds.todo(`todo ${i}`), text: `todo ${i}`, status: 'pending', source: 'inferred', origin: 'tool', fg: true })
  }
  L.appendLoopRecord('s-many', cwd, { kind: 'ask', id: L.loopIds.ask('remind me to call the bank'), text: 'remind me to call the bank', source: 'explicit', origin: 'user_mic', fg: true })
  sent = []
  const r = await flushSession('s-many', cwd, deps())
  assert.equal(r.filed, 1, 'the ask is filed on the first flush')
  assert.equal(sent[0].items[0].kind, 'ask', 'explicit first')
  assert.ok(sent[0].items.length <= 10, `batch ${sent[0].items.length}`)
  // The repo held inferred items, so it is known public: the second flush sends nothing.
  sent = []
  const last = await flushSession('s-many', cwd, deps())
  assert.equal(last.status, 'nothing')
  assert.equal(sent.length, 0)
})

await t('appends filed with url on success', async () => {
  const filed = L.readLoopRecords('s1', cwd).filter((r) => r.kind === 'filed')
  assert.equal(filed.length, 1)
  assert.equal(filed[0].url, 'https://github.com/o/r/issues/1')
  assert.equal(filed[0].id, L.loopIds.ask('remind me to ship'))
})

await t('leaves items open on route failure', async () => {
  seed('s2')
  const r = await flushSession('s2', cwd, deps({ fetchFn: routeStub('fail') }))
  assert.equal(r.status, 'error')
  assert.equal(L.readLoopRecords('s2', cwd).filter((x) => x.kind === 'filed').length, 0)
  assert.equal(L.fileableLoops(L.readLoopRecords('s2', cwd)).length, 2)
})

await t('second concurrent worker exits on the flush lock', async () => {
  seed('s3'); sent = []
  const dir = dirname(L.getLoopsPath('s3', cwd))
  assert.ok(acquireLock(dir, Date.now(), L.LOOPS_LOCK, L.LOOPS_LOCK_TTL_MS))
  const r = await flushSession('s3', cwd, deps())
  assert.equal(r.status, 'locked')
  assert.equal(sent.length, 0)
  releaseLock(dir, L.LOOPS_LOCK)
})

await t('stale flush lock (over the 90s TTL, shorter than the 120s startup drain) is replaced', async () => {
  assert.ok(L.LOOPS_LOCK_TTL_MS < 120_000, 'TTL must be shorter than the startup-drain delay')
  seed('s4'); sent = []
  const dir = dirname(L.getLoopsPath('s4', cwd))
  mkdirSync(dir, { recursive: true })
  const lock = join(dir, L.LOOPS_LOCK)
  writeFileSync(lock, '{}')
  const old = new Date(Date.now() - 3 * 60_000)
  utimesSync(lock, old, old)
  const r = await flushSession('s4', cwd, deps())
  assert.equal(r.status, 'done')
})

await t('no repo derivable (not github.com) leaves items open', async () => {
  seed('s5'); sent = []
  const r = await flushSession('s5', cwd, deps({ repoFor: () => undefined }))
  assert.equal(r.status, 'no-repo')
  assert.equal(sent.length, 0)
  assert.equal(L.fileableLoops(L.readLoopRecords('s5', cwd)).length, 2)
})

await t('no sync token leaves items open without a request', async () => {
  seed('s6'); sent = []
  const prev = process.env.OSBORN_SYNC_TOKEN
  delete process.env.OSBORN_SYNC_TOKEN
  const r = await flushSession('s6', cwd, deps({ syncToken: undefined }))
  if (prev !== undefined) process.env.OSBORN_SYNC_TOKEN = prev
  assert.equal(r.status, 'no-token')
  assert.equal(sent.length, 0)
})

await t('a background session\'s items stay local (nothing to send)', async () => {
  L.appendLoopRecord('s-bg', cwd, { kind: 'ask', id: L.loopIds.ask('remind me x'), text: 'remind me x', source: 'explicit', origin: 'user_mic', fg: false })
  sent = []
  const r = await flushSession('s-bg', cwd, deps())
  assert.equal(r.status, 'nothing')
  assert.equal(sent.length, 0)
})

await t('no origin in the cwd: the configured default repo is used and reported; none set keeps no-repo', async () => {
  seed('s-def'); sent = []
  const none = await flushSession('s-def', cwd, deps({ repoFor: () => undefined, defaultRepo: undefined }))
  assert.equal(none.status, 'no-repo')
  assert.equal(sent.length, 0)
  const r = await flushSession('s-def', cwd, deps({ repoFor: () => undefined, defaultRepo: 'o/default' }))
  assert.equal(r.status, 'done')
  assert.equal(sent[0].repo, 'o/default')
  assert.deepEqual([r.repo, r.via], ['o/default', 'default'])
  // A cwd with its own origin never uses the default.
  seed('s-own'); sent = []
  const own = await flushSession('s-own', cwd, deps({ defaultRepo: 'o/default' }))
  assert.deepEqual([sent[0].repo, own.via], ['o/r', 'origin'])
})

await t('no origin: the repo the user confirmed (#685) is used before the default', async () => {
  seed('s-link'); sent = []
  const r = await flushSession('s-link', cwd, deps({ repoFor: () => undefined, linkedRepo: () => 'o/linked', defaultRepo: 'o/default' }))
  assert.equal(r.status, 'done')
  assert.deepEqual([sent[0].repo, r.via], ['o/linked', 'link'])
})

await t('filingRepo (#685): link, then origin, then default; none is empty', () => {
  assert.deepEqual(filingRepo(cwd, { repoFor: () => 'o/r', linkedRepo: () => 'o/l' }), { repo: 'o/l', via: 'link' })
  assert.deepEqual(filingRepo(cwd, { repoFor: () => undefined, linkedRepo: () => 'o/l', defaultRepo: 'o/d' }), { repo: 'o/l', via: 'link' })
  assert.deepEqual(filingRepo(cwd, { repoFor: () => undefined, linkedRepo: () => undefined, defaultRepo: 'o/d' }), { repo: 'o/d', via: 'default' })
})

await t('filingRepo (#841): an incognito origin with no link files nothing; a link wins; a public one files to the origin', async () => {
  assert.deepEqual(filingRepo(cwd, { repoFor: () => 'o/r', linkedRepo: () => undefined, publicSince: () => undefined }), {})
  assert.deepEqual(filingRepo(cwd, { repoFor: () => 'o/r', linkedRepo: () => 'o/r' }), { repo: 'o/r', via: 'link' })
  assert.deepEqual(filingRepo(cwd, { repoFor: () => 'o/r', linkedRepo: () => undefined, publicSince: () => '2026-01-01T00:00:00Z' }), { repo: 'o/r', via: 'origin' })
  L.appendLoopRecord('s-nolink', cwd, { kind: 'ask', id: L.loopIds.ask('remind me nolink'), text: 'remind me nolink', source: 'explicit', origin: 'user_mic', fg: true })
  const r = await flushSession('s-nolink', cwd, deps({ linkedRepo: () => undefined }))
  assert.equal(r.status, 'done')
})

await t('filingOffer (#841): an origin with no link; never with a link or without an origin', () => {
  assert.equal(filingOffer(cwd, { repoFor: () => 'o/r', linkedRepo: () => undefined, publicSince: () => undefined }), 'o/r')
  assert.equal(filingOffer(cwd, { repoFor: () => 'o/r', linkedRepo: () => 'o/l' }), undefined)
  assert.equal(filingOffer(cwd, { repoFor: () => undefined, linkedRepo: () => undefined }), undefined)
  assert.equal(filingOffer(cwd, { repoFor: () => 'o/r', linkedRepo: () => undefined, publicSince: () => '2026-01-01T00:00:00Z' }), undefined)
})

await t('the env default is used when no seam is given', async () => {
  seed('s-env'); sent = []
  process.env.OSBORN_FOLLOW_THROUGH_DEFAULT_REPO = ' o/env '
  try {
    const r = await flushSession('s-env', cwd, deps({ repoFor: () => undefined }))
    assert.deepEqual([sent[0].repo, r.via], ['o/env', 'default'])
  } finally { delete process.env.OSBORN_FOLLOW_THROUGH_DEFAULT_REPO }
})

await t('an ask the repo held (security-sounding) is not re-sent to that repo', async () => {
  seed('s-sec'); sent = []
  const holdAll = (async (_u: string, init: any) => {
    const body = JSON.parse(init.body); sent.push(body)
    return new Response(JSON.stringify({ results: body.items.map((i: any) => ({ key: i.key, action: 'held' })) }), { status: 200 })
  }) as unknown as typeof fetch
  await flushSession('s-sec', cwd, deps({ fetchFn: holdAll }))
  assert.equal(sent.length, 1)
  const again = await flushSession('s-sec', cwd, deps({ fetchFn: holdAll }))
  assert.equal(again.status, 'nothing')
  assert.equal(sent.length, 1)
  // Another repo may still take it.
  await flushSession('s-sec', cwd, deps({ repoFor: () => 'o/private' }))
  assert.equal(sent[1].repo, 'o/private')
})

await t('a git checkout without a github origin never uses the default repo', async () => {
  const gitCwd = join(home, 'gl'); mkdirSync(join(gitCwd, '.git'), { recursive: true })
  L.appendLoopRecord('s-gl', gitCwd, { kind: 'ask', id: L.loopIds.ask('remind me gl'), text: 'remind me gl', source: 'explicit', origin: 'user_mic', fg: true })
  const r = await flushSession('s-gl', gitCwd, deps({ repoFor: () => undefined, defaultRepo: 'o/default' }))
  assert.equal(r.status, 'no-repo')
  // A subfolder of that checkout is still inside it.
  const sub = join(gitCwd, 'pkg'); mkdirSync(sub, { recursive: true })
  L.appendLoopRecord('s-gl2', sub, { kind: 'ask', id: L.loopIds.ask('remind me sub'), text: 'remind me sub', source: 'explicit', origin: 'user_mic', fg: true })
  assert.equal((await flushSession('s-gl2', sub, deps({ repoFor: () => undefined, defaultRepo: 'o/default' }))).status, 'no-repo')
})

await t('a refused post reports why', async () => {
  seed('s-why')
  const fetchFn = (async () => new Response(JSON.stringify({ error: 'not allowed' }), { status: 403 })) as unknown as typeof fetch
  const r = await flushSession('s-why', cwd, deps({ fetchFn }))
  assert.equal(r.status, 'error')
  assert.match(r.detail ?? '', /403: not allowed/)
})

await t('incognito (the default) sends nothing and writes nothing', async () => {
  seed('s-incog')
  sent = []
  const r = await flushSession('s-incog', cwd, { ...deps(), publicSince: undefined })
  assert.equal(r.status, 'incognito')
  assert.equal(sent.length, 0)
  assert.equal(L.fileableLoops(L.readLoopRecords('s-incog', cwd)).length > 0, true)
})
await t('public needs mode public and a valid since; anything else is incognito', async () => {
  const file = join(home, '.osborn', 'config.yaml')
  mkdirSync(dirname(file), { recursive: true })
  const put = (v: string) => writeFileSync(file, `approvalMode: ask\nprojectModes:\n  ${JSON.stringify(cwd)}: ${v}\n`)
  writeFileSync(file, 'projectModes: [not: a map')
  assert.equal(readPublicSince(cwd), undefined)
  put('public')
  assert.equal(readPublicSince(cwd), undefined)
  put('{ mode: PUBLIC, since: "2026-01-01T00:00:00Z" }')
  assert.equal(readPublicSince(cwd), undefined)
  put('{ mode: public, since: "not a date" }')
  assert.equal(readPublicSince(cwd), undefined)
  put('{ mode: public, since: "2026-01-01T00:00:00Z" }')
  assert.equal(readPublicSince(cwd), '2026-01-01T00:00:00.000Z')
  assert.equal(readPublicSince(join(cwd, '.')), '2026-01-01T00:00:00.000Z')
  assert.equal(readPublicSince(join(home, 'other')), undefined)
})
await t('an ignored projectModes entry says why; plain incognito and public say nothing', async () => {
  const file = join(home, '.osborn', 'config.yaml')
  const put = (v: string) => writeFileSync(file, `projectModes:\n  ${JSON.stringify(cwd)}: ${v}\n`)
  put('public')
  assert.match(ignoredModeReason(cwd)!, /not a map/)
  put('{ mode: PUBLIC, since: "2026-01-01T00:00:00Z" }')
  assert.match(ignoredModeReason(cwd)!, /unknown mode/)
  put('{ mode: public }')
  assert.match(ignoredModeReason(cwd)!, /needs a since/)
  put('{ mode: public, since: "not a date" }')
  assert.match(ignoredModeReason(cwd)!, /not a valid time/)
  put('{ mode: public, since: 1735689600000 }')
  assert.match(ignoredModeReason(cwd)!, /not a valid time/)
  put('{ mode: public, since: "not a date" }')
  const r = await flushSession('s-incog', cwd, { ...deps(), publicSince: undefined })
  assert.equal(r.status, 'incognito')
  assert.match(r.detail ?? '', /ignored: since is not a valid time/)
  put('{ mode: incognito }')
  assert.equal(ignoredModeReason(cwd), undefined)
  put('{ mode: public, since: "2026-01-01T00:00:00Z" }')
  assert.equal(ignoredModeReason(cwd), undefined)
  assert.equal(ignoredModeReason(join(home, 'other')), undefined)
})
await t('switching to public files only items recorded after the switch (no back-fill)', async () => {
  seed('s-back')
  sent = []
  const past = await flushSession('s-back', cwd, { ...deps(), publicSince: () => '2999-01-01T00:00:00.000Z' })
  assert.equal(past.status, 'nothing')
  assert.equal(sent.length, 0)
  const after = await flushSession('s-back', cwd, deps())
  assert.equal(after.status, 'done')
  assert.ok(sent.length > 0)
})

await t('plan_file: two sessions writing the same file name send distinct keys; a retry sends the same key', async () => {
  const rec = L.planFileRecord('/x/osb/s/plan.md', '# Ship it\nstep one')!
  for (const sid of ['s-plan-a', 's-plan-b']) L.appendLoopRecord(sid, cwd, { ...rec, fg: true })
  const keysFor = async (sid: string) => {
    sent = []
    await flushSession(sid, cwd, deps({ repoFor: () => `o/${sid}`, fetchFn: routeStub('fail') }))
    return sent[0].items.map((i: any) => i.key)
  }
  const a = await keysFor('s-plan-a')
  const b = await keysFor('s-plan-b')
  assert.equal(a.length, 1)
  assert.notEqual(a[0], b[0], 'same file name in two sessions must not collide on the server key')
  assert.deepEqual(await keysFor('s-plan-a'), a, 'a retried flush keeps the key')
})

await t('plan_file (#451): the body goes with the item; a rewrite after filing is sent as an update and closes on the answer', async () => {
  const sid = 's-plan-up'
  const priv = (calls: any[]) => (async (_u: string, init: any) => {
    const b = JSON.parse(init.body); calls.push(b)
    return new Response(JSON.stringify({ results: b.items.map((i: any) => ({ key: i.key, action: i.update ? 'updated' : 'created', url: 'https://github.com/o/p/issues/9' })) }), { status: 200 })
  }) as unknown as typeof fetch
  const calls: any[] = []
  const d = () => deps({ repoFor: () => 'o/p', fetchFn: priv(calls) })
  L.appendLoopRecord(sid, cwd, { ...L.planFileRecord('/x/osb/s/plan.md', '# Ship it\nstep one')!, fg: true })
  await flushSession(sid, cwd, d())
  assert.equal(calls[0].items[0].body, '# Ship it\nstep one')
  assert.ok(!calls[0].items[0].update)
  calls.length = 0
  assert.equal((await flushSession(sid, cwd, d())).status, 'nothing', 'nothing changed: nothing sent')
  L.appendLoopRecord(sid, cwd, { ...L.planFileRecord('/x/osb/s/plan.md', '# Ship it\nstep one\nstep two')!, fg: true })
  await flushSession(sid, cwd, d())
  assert.equal(calls.length, 1)
  assert.equal(calls[0].items[0].update, true)
  assert.match(calls[0].items[0].body, /step two/)
  calls.length = 0
  await flushSession(sid, cwd, d())
  assert.equal(calls.length, 0, 'the answer closed the update')
  // A held answer (public repo) leaves it stale and records the repo as held.
  const heldSid = 's-plan-held'
  L.appendLoopRecord(heldSid, cwd, { ...L.planFileRecord('/x/osb/s/plan.md', '# A')!, fg: true })
  L.appendLoopRecord(heldSid, cwd, { kind: 'filed', id: L.loopIds.plan('plan.md'), url: 'https://github.com/o/r/issues/2' })
  L.appendLoopRecord(heldSid, cwd, { ...L.planFileRecord('/x/osb/s/plan.md', '# A\nmore')!, fg: true })
  sent = []
  await flushSession(heldSid, cwd, deps({ fetchFn: routeStub() }))
  assert.equal(sent[0].items[0].update, true)
  assert.equal(L.planUpdates(L.readLoopRecords(heldSid, cwd)).length, 1)
  assert.ok(L.readLoopRecords(heldSid, cwd).some((r) => r.kind === 'held'), 'a held update is recorded')
})

await t('periodic sweep (#452): 25 min while a session is connected, daily otherwise', () => {
  const m = 60_000
  assert.equal(sweepDue(24 * m, 0, true), false)
  assert.equal(sweepDue(25 * m, 0, true), true)
  assert.equal(sweepDue(25 * m, 0, false), false)
  assert.equal(sweepDue(24 * 60 * m, 0, false), true)
})

await t('periodic sweep leaves a recently written or live ledger alone', () => {
  const m = 60_000
  const live = new Set(['live'])
  assert.equal(sweepable(100 * m, 110 * m, 25 * m, live, 'a'), false, 'written 10 min ago')
  assert.equal(sweepable(100 * m, 130 * m, 25 * m, live, 'a'), true)
  assert.equal(sweepable(0, 130 * m, 25 * m, live, 'live'), false, 'live session')
})

rmSync(home, { recursive: true, force: true })
console.log(`\n${pass} passed`)

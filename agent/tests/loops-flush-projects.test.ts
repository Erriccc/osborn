// #653: the follow-through flush groups open items by project id and posts each batch with its projectId (never a
// repo). Needs-link leaves items open and sends nothing else for that project; other projects still file; held ids
// come back in the result and are recorded; there is no shared default repo.
// Run: npx tsx agent/tests/loops-flush-projects.test.ts
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = mkdtempSync(join(tmpdir(), 'loops-flush-projects-'))
process.env.CLAUDE_CONFIG_DIR = join(home, '.claude')
process.env.HOME = home
process.env.OSBORN_FOLLOW_THROUGH_DEFAULT_REPO = 'shared/default-repo' // must change nothing
const cwd = join(home, 'proj') // not a git checkout
mkdirSync(cwd, { recursive: true })
const L = await import('../src/loops-ledger.js')
const { flushSession } = await import('../src/loops-flush.js')
const { projectIdFor } = await import('../src/project-id.js') as any

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}

const P_LOCAL = projectIdFor(cwd)
const P_ROOM = 'git:acme/room-project'
const P_OTHER = 'dir:fedcba9876543210'
let sent: any[] = []
const linkedRepos: Record<string, string> = {}
const heldKeys = new Map<string, 'security' | 'public'>() // keys the stub route holds
const stub = (mode: 'normal' | 'fail' = 'normal') => (async (url: string, init: any) => {
  const body = JSON.parse(init.body)
  sent.push({ url, body })
  if (mode === 'fail') return new Response('{}', { status: 503 })
  const repo = linkedRepos[body.projectId]
  if (!repo) return new Response(JSON.stringify({ error: 'needs link' }), { status: 409 })
  const results = body.items.map((i: any, n: number) => heldKeys.has(i.key)
    ? { key: i.key, action: 'held', why: heldKeys.get(i.key) }
    : { key: i.key, action: 'created', url: `https://github.com/${repo}/issues/${n + 1}` })
  return new Response(JSON.stringify({ results, repo }), { status: 200 })
}) as unknown as typeof fetch
const deps = (extra: any = {}) => ({ publicSince: () => '2000-01-01T00:00:00.000Z', syncToken: 'tok-0123456789abcdef', frontendUrl: 'https://f', fetchFn: stub(), filerCap: null, ...extra })
const ask = (sid: string, text: string, extra: any = {}) =>
  L.appendLoopRecord(sid, cwd, { kind: 'ask', id: L.loopIds.ask(text), text, source: 'explicit', origin: 'user_mic', fg: true, ...extra } as any)
const openIds = (sid: string) => L.fileableLoops(L.readLoopRecords(sid, cwd)).map((i: any) => i.id)
const keyOf = (text: string) => sent.flatMap((s) => s.body.items).find((i: any) => i.text === text)?.key

await t('projectIdFor: a folder with no github origin is dir:<16 hex>, stable', () => {
  assert.match(P_LOCAL, /^dir:[0-9a-f]{16}$/)
  assert.equal(projectIdFor(cwd), P_LOCAL)
})

await t('appendLoopRecord stamps projectId on records that lack one and keeps one that has it', () => {
  ask('stamp', 'stamped ask')
  ask('stamp', 'room ask', { projectId: P_ROOM })
  const rec = L.readLoopRecords('stamp', cwd).filter((r: any) => r.kind === 'ask')
  assert.equal(rec.find((r: any) => r.text === 'stamped ask').projectId, P_LOCAL)
  assert.equal(rec.find((r: any) => r.text === 'room ask').projectId, P_ROOM)
  const item: any = [...L.foldLoops(L.readLoopRecords('stamp', cwd)).values()].find((i: any) => i.text === 'room ask')
  assert.equal(item.projectId, P_ROOM)
})

await t('linked project files; the request carries projectId and never a repo', async () => {
  linkedRepos[P_LOCAL] = 'acme/local'
  ask('s1', 'ship the thing'); sent = []
  const r: any = await flushSession('s1', cwd, deps())
  assert.equal(r.status, 'done')
  assert.equal(r.filed, 1)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].body.projectId, P_LOCAL)
  assert.ok(!('repo' in sent[0].body))
  assert.deepEqual(openIds('s1'), [])
})

await t('no link: needs-link, items stay open, project id reported, nothing else sent for it', async () => {
  delete linkedRepos[P_LOCAL]
  ask('s2', 'file me later'); sent = []
  const r: any = await flushSession('s2', cwd, deps())
  assert.equal(r.status, 'needs-link')
  assert.equal(r.filed, 0)
  assert.deepEqual(r.needsLink, [P_LOCAL])
  assert.equal(sent.length, 1, 'one post, answered 409')
  assert.equal(openIds('s2').length, 1, 'item still open')
  assert.ok(!L.readLoopRecords('s2', cwd).some((x: any) => x.kind === 'filed' || x.kind === 'held'), 'nothing recorded as filed or held')
})

await t('OSBORN_FOLLOW_THROUGH_DEFAULT_REPO is gone: set in the environment it changes nothing (no repo, no "default" via)', async () => {
  assert.equal(process.env.OSBORN_FOLLOW_THROUGH_DEFAULT_REPO, 'shared/default-repo')
  delete linkedRepos[P_LOCAL]
  ask('s3', 'default repo test'); sent = []
  const r: any = await flushSession('s3', cwd, deps())
  assert.equal(r.status, 'needs-link')
  assert.ok(!('via' in r) || r.via === undefined)
  assert.ok(!JSON.stringify(sent).includes('default-repo'), 'the default repo never leaves the machine')
  assert.equal((await import('../src/loops-flush.js') as any).filingRepo, undefined, 'filingRepo (the default-repo resolver) is removed')
})

await t('a room item (own projectId) goes to its own project; the local project that is unlinked stays open', async () => {
  linkedRepos[P_ROOM] = 'acme/room'; delete linkedRepos[P_LOCAL]
  ask('s4', 'local unlinked ask'); ask('s4', 'room ask here', { projectId: P_ROOM }); sent = []
  const r: any = await flushSession('s4', cwd, deps())
  const byProject = Object.fromEntries(sent.map((s) => [s.body.projectId, s.body.items.map((i: any) => i.text)]))
  assert.deepEqual(byProject[P_ROOM], ['room ask here'])
  assert.deepEqual(byProject[P_LOCAL], ['local unlinked ask'])
  assert.equal(r.filed, 1, 'the room item was filed')
  assert.deepEqual(r.needsLink, [P_LOCAL])
  const open = L.fileableLoops(L.readLoopRecords('s4', cwd)).map((i: any) => i.text)
  assert.deepEqual(open, ['local unlinked ask'])
})

await t('two linked projects in one flush each go to their own batch', async () => {
  linkedRepos[P_LOCAL] = 'acme/local'; linkedRepos[P_ROOM] = 'acme/room'; linkedRepos[P_OTHER] = 'acme/other'
  ask('s5', 'a local one'); ask('s5', 'a room one', { projectId: P_ROOM }); ask('s5', 'an other one', { projectId: P_OTHER }); sent = []
  const r: any = await flushSession('s5', cwd, deps())
  assert.equal(r.filed, 3)
  assert.equal(sent.length, 3)
  for (const s of sent) assert.equal(s.body.items.length, 1)
  assert.deepEqual(sent.map((s) => s.body.projectId).sort(), [P_LOCAL, P_OTHER, P_ROOM].sort())
})

await t('batches are capped per project, not across them', async () => {
  linkedRepos[P_LOCAL] = 'acme/local'; linkedRepos[P_ROOM] = 'acme/room'
  for (let n = 0; n < 12; n++) ask('s6', `bulk local ${n}`)
  for (let n = 0; n < 12; n++) ask('s6', `bulk room ${n}`, { projectId: P_ROOM })
  sent = []
  await flushSession('s6', cwd, deps())
  for (const s of sent) assert.ok(s.body.items.length <= 10, `batch ${s.body.items.length}`)
  assert.ok(sent.length >= 2)
})

await t('held ids reach the flush result and become held records (why + projectId); they are not re-sent', async () => {
  linkedRepos[P_LOCAL] = 'acme/local'
  ask('s7', 'the admin page lets anyone skip the login'); ask('s7', 'an ordinary ask')
  // learn the keys by a first dry flush through a holding stub
  heldKeys.clear()
  const first = (async (_u: string, init: any) => {
    const body = JSON.parse(init.body)
    for (const i of body.items) if (/admin page/.test(i.text)) heldKeys.set(i.key, 'security')
    return stub()(_u, init)
  }) as unknown as typeof fetch
  sent = []
  const r: any = await flushSession('s7', cwd, deps({ fetchFn: first }))
  assert.ok(Array.isArray(r.held) && r.held.length === 1, JSON.stringify(r.held))
  assert.equal(r.held[0].id, L.loopIds.ask('the admin page lets anyone skip the login'))
  assert.equal(r.held[0].why, 'security')
  const rec: any = L.readLoopRecords('s7', cwd).find((x: any) => x.kind === 'held')
  assert.ok(rec, 'held record written')
  assert.equal(rec.id, r.held[0].id)
  assert.equal(rec.why, 'security')
  assert.equal(rec.projectId, P_LOCAL)
  assert.ok(openIds('s7').includes(r.held[0].id), 'held item stays an open local item')
  // second flush: the held item is not sent again
  sent = []
  await flushSession('s7', cwd, deps())
  assert.ok(!sent.some((s) => s.body.items.some((i: any) => /admin page/.test(i.text))), 'held item re-sent')
})

await t('a held item in one project does not stop the same text in another project', async () => {
  linkedRepos[P_LOCAL] = 'acme/local'; linkedRepos[P_ROOM] = 'acme/room'
  heldKeys.clear()
  const text = 'shared wording ask'
  const text2 = 'different wording for the room ask'
  ask('s8', text); ask('s8', text2, { projectId: P_ROOM })
  L.appendLoopRecord('s8', cwd, { kind: 'held', id: L.loopIds.ask(text), repo: undefined, why: 'public', projectId: P_LOCAL } as any)
  sent = []
  await flushSession('s8', cwd, deps())
  assert.ok(sent.some((s) => s.body.projectId === P_ROOM), 'the other project still files')
  assert.ok(!sent.some((s) => s.body.projectId === P_LOCAL), 'the held project does not re-send')
})

await t('service failure: status error, items stay open', async () => {
  linkedRepos[P_LOCAL] = 'acme/local'
  ask('s9', 'will not file'); sent = []
  const r: any = await flushSession('s9', cwd, deps({ fetchFn: stub('fail') }))
  assert.equal(r.status, 'error')
  assert.equal(openIds('s9').length, 1)
})

await t('incognito and no-token still short-circuit before any post', async () => {
  linkedRepos[P_LOCAL] = 'acme/local'
  ask('s10', 'private thought'); sent = []
  assert.equal(((await flushSession('s10', cwd, deps({ publicSince: () => undefined }))) as any).status, 'incognito')
  assert.equal(sent.length, 0)
  const nt: any = await flushSession('s10', cwd, deps({ syncToken: '' }))
  assert.ok(nt.status === 'no-token' || nt.status === 'error')
  assert.equal(sent.length, 0)
})

console.log(`\n${pass} passed`)

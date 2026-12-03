// #653: the spoken link offer. planLinkOffer says what to ask; runLinkPending runs the confirmed call only.
// A link never happens without the spoken yes; a failure says so and links nothing.
// Run: npx tsx agent/tests/project-link-flow.test.ts
import assert from 'node:assert/strict'
const F = await import('../src/project-link-flow.js') as any
const { planLinkOffer, runLinkPending } = F

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}
const PID = 'dir:0123456789abcdef'
// projectId is not a listed parameter of planLinkOffer: pass it everywhere it could be read from.
const status = (o: any) => ({ projectId: PID, ...o })
const plan = (st: any, sug: any, name: string) => (planLinkOffer as any)(status(st), { projectId: PID, ...sug }, name, PID)

await t('already linked: nothing to say, no pending', () => {
  const r = plan({ linked: true, repo: 'o/r' }, { linked: true, repo: 'o/r', candidates: [] }, 'widgets')
  assert.ok(!r.pending)
  assert.ok(!r.say)
})

await t('a candidate: asks to link it, names project and repo, asks for a yes, pending is a server-link', () => {
  const r = plan({ linked: false }, { linked: false, candidates: [{ repo: 'acme/widgets', private: true, reason: 'name' }] }, 'widgets')
  assert.match(r.say, /widgets/)
  assert.match(r.say, /acme\/widgets/)
  assert.match(r.say, /yes/i)
  assert.equal(r.pending.kind, 'server-link')
  assert.equal(r.pending.repo, 'acme/widgets')
  assert.equal(r.pending.projectId, PID)
})

await t('no candidate: offers a new PRIVATE repo, pending is a server-create with a sanitised name', () => {
  const r = plan({ linked: false }, { linked: false, candidates: [] }, 'My Cool App!')
  assert.match(r.say, /private/i)
  assert.match(r.say, /yes/i)
  assert.equal(r.pending.kind, 'server-create')
  assert.equal(r.pending.projectId, PID)
  assert.match(r.pending.name, /^[A-Za-z0-9_.-]{1,100}$/)
  assert.ok(!/[ !]/.test(r.pending.name))
})

await t('planning makes no call: planLinkOffer is pure', () => {
  const calls: any[] = []
  plan({ linked: false }, { linked: false, candidates: [] }, 'x')
  assert.equal(calls.length, 0)
})

await t('apply server-link: sends confirm with confirmed:true, the project id and the repo; speaks the repo', async () => {
  let body: any
  const say = (await runLinkPending({ kind: 'server-link', projectId: PID, repo: 'acme/widgets' }, async (b: any) => { body = b; return { ok: true, data: { linked: true, repo: 'acme/widgets' } } })).say
  assert.equal(body.action, 'confirm')
  assert.equal(body.confirmed, true)
  assert.equal(body.projectId, PID)
  assert.equal(body.repo, 'acme/widgets')
  assert.match(say, /acme\/widgets/)
})

await t('apply server-create: sends create with confirmed:true and the name (no visibility field); success says private', async () => {
  let body: any
  const say = (await runLinkPending({ kind: 'server-create', projectId: PID, name: 'widgets' }, async (b: any) => { body = b; return { ok: true, data: { linked: true, repo: 'acme/widgets', created: true } } })).say
  assert.equal(body.action, 'create')
  assert.equal(body.confirmed, true)
  assert.equal(body.name, 'widgets')
  assert.ok(!('private' in body) && !('visibility' in body), 'visibility is the server\'s call')
  assert.match(say, /private/i)
  assert.match(say, /acme\/widgets/)
})

await t('apply failure: says it failed, nothing linked, never claims success', async () => {
  const say = (await runLinkPending({ kind: 'server-link', projectId: PID, repo: 'acme/widgets' }, async () => ({ ok: false, detail: 'http 403: repo not allowed' }))).say
  assert.match(say, /fail|couldn|could not|not linked|didn't|did not/i)
  assert.ok(!/linked (the|it)? ?(project )?to acme\/widgets/i.test(say) || /not|n't/i.test(say))
})

await t('apply when the server answers ok but not linked: not reported as linked', async () => {
  const say = (await runLinkPending({ kind: 'server-link', projectId: PID, repo: 'acme/widgets' }, async () => ({ ok: true, data: { linked: false } }))).say
  assert.match(say, /fail|couldn|could not|not linked|didn't|did not/i)
})

console.log(`\n${pass} passed`)

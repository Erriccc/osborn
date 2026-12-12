// Issue filer (#457): strict reply parsing, the daily cap, and the flush path through a stand-in model and route.
// Run: npx tsx agent/tests/issue-filer.test.ts
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = mkdtempSync(join(tmpdir(), 'issue-filer-test-'))
process.env.CLAUDE_CONFIG_DIR = join(home, '.claude')
process.env.HOME = home
const cwd = join(home, 'proj')
mkdirSync(cwd, { recursive: true })
const L = await import('../src/loops-ledger.js')
const F = await import('../src/issue-filer.js')
const { flushSession } = await import('../src/loops-flush.js')

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}

const items = [
  { key: 'aaaaaaaaaaaa', kind: 'ask', text: 'ship the thing', source: 'explicit' },
  { key: 'bbbbbbbbbbbb', kind: 'todo', text: 'ship the thing again', source: 'inferred' },
  { key: 'cccccccccccc', kind: 'todo', text: 'say hi', source: 'inferred' },
]
const known = [{ number: 7, title: 'Old', state: 'closed' as const, url: 'https://github.com/o/r/issues/7' }]
const reply = (d: unknown[]) => JSON.stringify({ decisions: d })

await t('cap: unset = 30 (with or without a key: no fallback to unfiltered filing); 0, off or junk = off; whole number overrides', () => {
  assert.equal(F.filerDailyCap({}), 30)
  assert.equal(F.filerDailyCap({ ANTHROPIC_BASE_URL: 'https://gateway.example.com' }), 30)
  assert.equal(F.filerDailyCap({ OSBORN_ISSUE_FILER_DAILY_CAP: '0' }), null)
  assert.equal(F.filerDailyCap({ OSBORN_ISSUE_FILER_DAILY_CAP: 'off' }), null)
  assert.equal(F.filerDailyCap({ OSBORN_ISSUE_FILER_DAILY_CAP: '2.5' }), null)
  assert.equal(F.filerDailyCap({ OSBORN_ISSUE_FILER_DAILY_CAP: '5' }), 5)
})

await t('cap: the default is the follow-through route\'s own daily cap (owner\'s choice on #457)', () => {
  const src = readFileSync(new URL('../../frontend/src/lib/follow-through.ts', import.meta.url), 'utf8')
  assert.equal(F.filerDailyCap({}), Number(/export const DAILY_ITEM_CAP = (\d+)/.exec(src)?.[1]))
})

const FM = await import('../src/filer-model.js')

await t('route: Claude login alone (no ANTHROPIC_API_KEY) is a route; without it falls back to key, z.ai, OpenRouter, in that order', () => {
  const yes = () => true, no = () => false
  assert.equal(FM.filerRoute({}, yes), 'claude-login')
  assert.equal(FM.filerRoute({ ANTHROPIC_API_KEY: 'sk-ant-x', OPENROUTER_API_KEY: 'or' }, yes), 'claude-login')
  assert.equal(FM.filerRoute({ ANTHROPIC_API_KEY: 'sk-ant-x', OPENROUTER_API_KEY: 'or' }, no), 'anthropic-key')
  assert.equal(FM.filerRoute({ Z_AI_PERSONAL_API_KEY: 'zk', OPENROUTER_API_KEY: 'or' }, no), 'zai')
  assert.equal(FM.filerRoute({ OPENROUTER_API_KEY: 'or' }, no), 'openrouter')
  assert.equal(FM.filerRoute({}, no), null)
})

await t('filer: succeeds through the model call with no API key; a null or unusable answer leaves items open', async () => {
  const saved = process.env.ANTHROPIC_API_KEY
  delete process.env.ANTHROPIC_API_KEY
  try {
    let seen = ''
    const good = await F.runIssueFiler(items as any, known, { call: async (_s, u) => { seen = u; return '```json\n' + reply(items.map((i) => ({ key: i.key, action: 'file' }))) + '\n```' } })
    assert.equal(good?.length, 3)
    assert.ok(seen.includes('<items>'))
    assert.equal(await F.runIssueFiler(items as any, known, { call: async () => null }), null)
    assert.equal(await F.runIssueFiler(items as any, known, { call: async () => 'not json' }), null)
    assert.equal(await F.runIssueFiler(items as any, known, { call: async () => { throw new Error('x') } }), null)
    assert.equal(await F.runIssueFiler([], known, { call: async () => reply([]) }), null)
  } finally { if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved }
})

await t('daily count resets on a new UTC day', () => {
  const p = join(home, 'cap.json')
  const d1 = Date.UTC(2026, 0, 1, 12)
  F.addFiledToday(2, d1, p); F.addFiledToday(1, d1, p)
  assert.equal(F.filedToday(d1, p), 3)
  assert.equal(F.filedToday(d1 + 24 * 3600_000, p), 0)
})

await t('parse: strict, one decision per item, merge target must be filed', () => {
  const ok = F.parseFilerReply(reply([{ key: 'aaaaaaaaaaaa', action: 'file', text: 'x' }, { key: 'bbbbbbbbbbbb', action: 'merge', into: 'aaaaaaaaaaaa' }, { key: 'cccccccccccc', action: 'duplicate', issue: 7 }]), items, known)
  assert.equal(ok?.length, 3)
  const bad = (d: unknown[]) => assert.equal(F.parseFilerReply(reply(d), items, known), null)
  bad([{ key: 'aaaaaaaaaaaa', action: 'file' }])                                                                 // missing keys
  bad([...items.map((i) => ({ key: i.key, action: 'skip' })), { key: 'aaaaaaaaaaaa', action: 'skip' }])          // repeated
  bad([{ key: 'aaaaaaaaaaaa', action: 'skip' }, { key: 'bbbbbbbbbbbb', action: 'merge', into: 'aaaaaaaaaaaa' }, { key: 'cccccccccccc', action: 'skip' }]) // merge into a skip
  bad([{ key: 'aaaaaaaaaaaa', action: 'file' }, { key: 'bbbbbbbbbbbb', action: 'skip' }, { key: 'cccccccccccc', action: 'duplicate', issue: 99 }])      // unknown issue
  assert.equal(F.parseFilerReply('nope', items, known), null)
})

await t('input is data: redacted and one JSON row per item', () => {
  const s = F.buildFilerInput([{ ...items[0], text: 'use sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789' }], known)
  assert.ok(!s.includes('abcdefghijklmnopqrstuvwxyz0123456789'))
  assert.match(s, /<issues>\n\{"number":7,"state":"closed-completed"/)
})

await t('the filer prompt loads from its prompt file', async () => {
  const { getIssueFilerPrompt } = await import('../src/prompts.js')
  assert.match(getIssueFilerPrompt(), /exactly one decision/)
})

// ── flush ──
const sid = 's-filer'
L.appendLoopRecord(sid, cwd, { kind: 'ask', id: L.loopIds.ask('ship the thing'), text: 'ship the thing', source: 'explicit', origin: 'user_mic', fg: true })
L.appendLoopRecord(sid, cwd, { kind: 'tangent', id: L.loopIds.tangent('ship the thing please'), text: 'ship the thing please', source: 'inferred', origin: 'system', fg: true })
L.appendLoopRecord(sid, cwd, { kind: 'ask', id: L.loopIds.ask('already tracked'), text: 'already tracked', source: 'explicit', origin: 'user_mic', fg: true })
L.appendLoopRecord(sid, cwd, { kind: 'ask', id: L.loopIds.ask('thanks bye'), text: 'thanks bye', source: 'explicit', origin: 'user_mic', fg: true })
const key = (t: string) => L.loopKey('ask', t)
let posted: any[] = []
const route = (async (url: string, init: any) => {
  const body = JSON.parse(init.body)
  if (String(url).endsWith('/known')) return new Response(JSON.stringify({ issues: [{ number: 7, title: 'already tracked thing', state: 'closed', url: 'https://github.com/o/r/issues/7' }] }), { status: 200 })
  posted.push(body)
  return new Response(JSON.stringify({ results: body.items.map((i: any, n: number) => ({ key: i.key, action: 'created', url: `https://github.com/o/r/issues/${20 + n}` })) }), { status: 200 })
}) as unknown as typeof fetch
const deps = (extra: any = {}) => ({ publicSince: () => '2000-01-01T00:00:00.000Z', syncToken: 'tok-0123456789abcdef', frontendUrl: 'https://f', repoFor: () => 'o/r', linkedRepo: () => 'o/r', fetchFn: route, filerCap: 5, now: Date.UTC(2026, 5, 1), ...extra })
const decide = (d: unknown) => (async () => d) as any

await t('flush: file one (own words), merge one into it (an inferred one; an explicit ask is never merged), duplicate one, skip one (an explicit ask is filed anyway); nothing is judged twice', async () => {
  posted = []
  const r = await flushSession(sid, cwd, deps({ filer: decide([
    { key: key('ship the thing'), action: 'file', text: 'Ship the thing' }, // a rewrite is ignored: the user's own words are filed
    { key: L.loopKey('tangent', 'ship the thing please'), action: 'merge', into: key('ship the thing') },
    { key: key('already tracked'), action: 'duplicate', issue: 7 },
    { key: key('thanks bye'), action: 'skip' },
  ]) }))
  assert.equal(r.status, 'done')
  assert.equal(posted.length, 1)
  assert.deepEqual(posted[0].items.map((i: any) => i.text), ['ship the thing', 'thanks bye'], 'an explicit ask is never skipped')
  const recs = L.readLoopRecords(sid, cwd)
  const url = (id: string) => recs.filter((x) => x.kind === 'filed' && x.id === id).map((x) => x.url)
  assert.deepEqual(url(L.loopIds.ask('ship the thing')), ['https://github.com/o/r/issues/20'])
  assert.deepEqual(url(L.loopIds.tangent('ship the thing please')), ['https://github.com/o/r/issues/20'], 'merged into the filed one')
  assert.deepEqual(url(L.loopIds.ask('already tracked')), [], 'a duplicate is judged, never claimed as filed')
  assert.ok(recs.some((x) => x.kind === 'judged' && x.id === L.loopIds.ask('already tracked')))
  assert.ok(!recs.some((x) => x.kind === 'judged' && x.id === L.loopIds.ask('thanks bye')))
  assert.equal(L.fileableLoops(recs).length, 0)
  assert.equal((await flushSession(sid, cwd, deps())).status, 'nothing')
})

await t('flush: the daily cap stops the filer before any model call and files nothing', async () => {
  const s2 = 's-cap'
  L.appendLoopRecord(s2, cwd, { kind: 'ask', id: L.loopIds.ask('one more'), text: 'one more', source: 'explicit', origin: 'user_mic', fg: true })
  let called = 0
  const r = await flushSession(s2, cwd, deps({ filerCap: 1, now: Date.UTC(2026, 5, 1), filer: (async () => { called++; return null }) as any }))
  assert.equal(r.status, 'capped', 'one issue was created today already (counted from the first flush)')
  assert.equal(called, 0)
  // The next UTC day it runs again.
  posted = []
  const next = await flushSession(s2, cwd, deps({ filerCap: 1, now: Date.UTC(2026, 5, 2), filer: decide([{ key: key('one more'), action: 'file' }]) }))
  assert.equal(next.status, 'done')
  assert.equal(posted[0].items.length, 1)
})

await t('flush: an unusable filer answer or unreadable issues files nothing and keeps the item open', async () => {
  const s3 = 's-bad'
  L.appendLoopRecord(s3, cwd, { kind: 'ask', id: L.loopIds.ask('keep me'), text: 'keep me', source: 'explicit', origin: 'user_mic', fg: true })
  posted = []
  const bad = await flushSession(s3, cwd, deps({ now: Date.UTC(2026, 5, 3), filer: (async () => null) as any }))
  assert.equal(bad.status, 'error')
  const noKnown = await flushSession(s3, cwd, deps({ now: Date.UTC(2026, 5, 3), fetchFn: (async () => new Response('{}', { status: 503 })) as any }))
  assert.equal(noKnown.status, 'error')
  assert.equal(posted.length, 0)
  assert.equal(L.fileableLoops(L.readLoopRecords(s3, cwd)).length, 1)
})

await t('flush: with no cap the filer is off and the filer is never called', async () => {
  const s4 = 's-off'
  L.appendLoopRecord(s4, cwd, { kind: 'ask', id: L.loopIds.ask('plain'), text: 'plain', source: 'explicit', origin: 'user_mic', fg: true })
  posted = []
  const r = await flushSession(s4, cwd, deps({ filerCap: null, filer: (async () => { throw new Error('should not run') }) as any }))
  assert.equal(r.status, 'done')
  assert.equal(posted.length, 1)
})

await t('flush: an inferred item the filer skips is judged and never posted', async () => {
  const s5 = 's-inferred'
  L.appendLoopRecord(s5, cwd, { kind: 'tangent', id: L.loopIds.tangent('maybe later'), text: 'maybe later', source: 'inferred', origin: 'system', fg: true })
  posted = []
  const r = await flushSession(s5, cwd, deps({ now: Date.UTC(2026, 5, 4), filer: decide([{ key: L.loopKey('tangent', 'maybe later'), action: 'skip' }]) }))
  assert.equal(r.status, 'done')
  assert.equal(posted.length, 0)
  const recs = L.readLoopRecords(s5, cwd)
  assert.ok(recs.some((x) => x.kind === 'judged' && x.id === L.loopIds.tangent('maybe later')))
  assert.equal(L.fileableLoops(recs).length, 0, 'never asked again')
})

await t('flush: with little room an explicit ask is filed before an inferred one, whatever order the model lists them', async () => {
  const s6 = 's-room'
  L.appendLoopRecord(s6, cwd, { kind: 'tangent', id: L.loopIds.tangent('inferred first'), text: 'inferred first', source: 'inferred', origin: 'system', fg: true })
  L.appendLoopRecord(s6, cwd, { kind: 'ask', id: L.loopIds.ask('explicit second'), text: 'explicit second', source: 'explicit', origin: 'user_mic', fg: true })
  posted = []
  // Cap 1 on a fresh UTC day: room is 1.
  await flushSession(s6, cwd, deps({ filerCap: 1, now: Date.UTC(2026, 5, 9), filer: decide([{ key: L.loopKey('tangent', 'inferred first'), action: 'file' }, { key: key('explicit second'), action: 'file' }]) }))
  assert.deepEqual(posted[0].items.map((i: any) => i.text), ['explicit second'])
})

await t('flush: with no model route it says so in one line and never fetches the known issues', async () => {
  const s7 = 's-nokey'
  L.appendLoopRecord(s7, cwd, { kind: 'ask', id: L.loopIds.ask('needs a route'), text: 'needs a route', source: 'explicit', origin: 'user_mic', fg: true })
  const names = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'Z_AI_PERSONAL_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']
  const saved = names.map((n) => [n, process.env[n]] as const)
  let fetched = 0
  try {
    for (const n of names) delete process.env[n]
    const counting = (async () => { fetched++; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const r = await flushSession(s7, cwd, deps({ fetchFn: counting, now: Date.UTC(2026, 5, 20) }))
    assert.equal(r.status, 'error')
    assert.match(String((r as any).detail), /no model route/)
    assert.equal(fetched, 0)
  } finally {
    for (const [n, v] of saved) if (v === undefined) delete process.env[n]; else process.env[n] = v
  }
})

console.log(`${pass} passed`)

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'
import { bodySection } from '../../scripts/issue-sweep.js'
import { parseLiveChecks, liveCheckRefusal, liveEligible, proofComment, actEvidenceVerdict, runLive, proofIssues, PROOF_MARKER, LIVE_MARKER, SITE, checkRefusal, destructiveRefusal, DESTRUCTIVE, serve, serveRefusal, SIGNED_IN_EMAIL, parseJudgement, ledgerLines, judgePrompt, anthropicJudge } from '../../scripts/post-merge-check.js'
import { claimedItems, linkedIssue } from '../../scripts/issue-sweep.js'

const body = [
  '## What changed',
  '<!-- Live check: /hidden | x | y -->',
  '- Library shows saved notes',
  '- Mic button tells the truth',
  'Live check: /library | open the first note | Saved notes',
  '',
  '## Tested',
  '- Live check: `/pricing` |  | Plans',
  'Refs #42',
].join('\n')
assert.deepEqual(parseLiveChecks(body), [
  { path: '/library', instruction: 'open the first note', expected: 'Saved notes' },
  { path: '/pricing', instruction: '', expected: 'Plans' },
], 'template comments never count; empty instruction allowed')
assert.deepEqual(claimedItems(body), ['Library shows saved notes', 'Mic button tells the truth'])
assert.deepEqual(claimedItems('## What changed\nOne sentence.\n## Why\nx'), ['One sentence.'])

assert.equal(liveCheckRefusal('/library'), null)
assert.equal(liveCheckRefusal('/library?tab=notes'), null)
for (const p of ['/settings', '/settings/keys', '/admin', '/Admin', '/api/token', '/%73ettings', '//evil.com', 'https://evil.com', '/a/../settings', '/p?show=apikey', '/dashboard?token=1'])
  assert.ok(liveCheckRefusal(p), `refuses ${p}`)

const merged = { merged_at: '2026-11-30T00:00:00Z', head: { repo: { full_name: 'Erriccc/osborn' } }, body: 'Live check: /pricing | | Plans' }
assert.ok(liveEligible(merged, 0))
assert.ok(!liveEligible({ ...merged, head: { repo: { full_name: 'someone/fork' } } }, 0), 'a fork PR never runs')
assert.ok(!liveEligible({ ...merged, head: { repo: null } }, 0), 'a deleted fork never runs')
assert.ok(!liveEligible(merged, Date.parse('2026-12-01T00:00:00Z')), 'older than the window')

assert.equal(linkedIssue({ head: { ref: 'auto/12-fix' }, body: 'Fixes #3' }), 12)
assert.equal(linkedIssue({ head: { ref: 'feat/x' }, body: 'see #9\nRefs #7' }), 7)
assert.equal(linkedIssue({ head: { ref: 'feat/x' }, body: 'nothing' }), null)
assert.equal(linkedIssue({ head: { ref: 'feat/x' }, body: 'Closes on proof: #8' }), 8, 'the proof line names the issue too')

const pc = proofComment({ number: 5, head: { ref: 'auto/42-x' }, body: body.replace('Mic', 'ping @owner Mic') }, ['agent/src/index.ts'])
assert.ok(pc.startsWith(PROOF_MARKER))
assert.match(pc, /\*\*Prove on live\*\* \(#42\)/)
assert.match(pc, /- \[ \] Library shows saved notes/)
assert.match(pc, /Live check `\/library`: expects "Saved notes"/)
assert.match(pc, /prove from the voice session/)
assert.ok(!/@(?!​)/.test(pc), 'no live @mention')
assert.match(proofComment({ number: 6, body: '' }, []), /Question for owner/)

// The /act video is posted only when every visited URL is allowed.
const fx = { urlBefore: `${SITE}/pricing`, urlAfter: `${SITE}/pricing/team` }
assert.equal(actEvidenceVerdict([`${SITE}/pricing/team`], fx), null)
assert.match(actEvidenceVerdict([`${SITE}/settings`, `${SITE}/pricing/team`], fx)!, /refused page/)
assert.match(actEvidenceVerdict([`${SITE}/pricing/team`], { ...fx, urlAfter: 'https://evil.com/' })!, /withheld/)
assert.match(actEvidenceVerdict(null, fx)!, /could not be verified/, 'no stream: path unknown')
assert.match(actEvidenceVerdict([], fx)!, /could not be verified/, 'a reported navigation the stream missed')
assert.match(actEvidenceVerdict([], {})!, /could not be verified/, 'no effect urls')

// Stub engine: a mode per scenario; /events streams the navigations /act reports.
type Mode = { down?: boolean; tab503?: boolean; value?: string; text?: string; navs?: string[] | null; effect?: object; email?: string; junk?: string }
let mode: Mode = {}
const calls: string[] = []
const heads: any[] = []
const TEST_ACCOUNT = 'tester@example.com'
const sse = new Set<any>()
const srv = createServer((req, res) => {
  const path = req.url!.split('?')[0]
  calls.push(`${req.method} ${path}`); heads.push(req.headers)
  const base = `http://127.0.0.1:${(srv.address() as any).port}`
  const json = (j: object, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)) }
  if (mode.down) return json({ ok: false, code: 'unavailable' }, 503)
  if (path === '/health') return json({ ok: true })
  if (path === '/events') {
    if (mode.navs === null) return json({ error: 'unknown' }, 404)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': engine events\n\n'); sse.add(res); req.on('close', () => sse.delete(res)); return
  }
  let raw = ''
  req.on('data', (d) => { raw += d })
  req.on('end', () => {
    const b = raw ? JSON.parse(raw) : {}
    if (path === '/tab') return mode.tab503 && b.op === 'open' ? json({ ok: false, code: mode.junk, error: 'RAW-ENGINE-ERROR' }, 503) : json({ ok: true })
    if (path === '/eval' && b.expression === SIGNED_IN_EMAIL) return json({ ok: true, value: mode.email ?? TEST_ACCOUNT })
    if (path === '/eval' && b.expression === 'location.href') return json({ ok: true, value: `${SITE}/pricing` })
    if (path === '/eval') return json({ ok: true, value: JSON.stringify({ hit: (mode.value ?? 'true') === 'true', text: mode.text ?? '' }) })
    if (path === '/act') {
      for (const u of mode.navs ?? []) for (const c of sse) c.write(`data: ${JSON.stringify({ event: 'navigation', url: u, tab: 0 })}\n\n`)
      setTimeout(() => json({ ok: true, effect: mode.effect ?? { urlBefore: `${SITE}/pricing`, urlAfter: `${SITE}/pricing` }, evidence: { screenshot: `${base}/media/act.jpg`, clip: `${base}/media/act.mp4` } }), 50)
      return
    }
    if (path === '/shot') return json({ ok: true, evidence: { screenshot: `${base}/media/page.jpg` } })
    json({ error: 'unknown' }, 404)
  })
})
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
const base = `http://127.0.0.1:${(srv.address() as any).port}`
const pr = { number: 10, head: { ref: 'feat/x' }, body: 'Live check: /pricing | open the team plan | Plans\nRefs #42' }
const closed: { n: number; body: string }[] = []
async function run(m: Mode, { deadline = Date.now() + 600_000, due = [pr as any], openIssues = [] as number[] } = {}) {
  mode = m; calls.length = 0; closed.length = 0
  const posts: { n: number; body: string }[] = []
  await runLive({ due, sha: 'a'.repeat(40), token: 't', base, post: (n, body) => { posts.push({ n, body }); return { html_url: `https://x/c/${n}` } },
    issueClosed: (n) => !openIssues.includes(n), close: (n, body) => closed.push({ n, body }), deadline, healthUntil: Date.now(), sleep: async () => {} })
  return posts
}

let posts = await run({ down: true })
assert.deepEqual(posts, [], 'engine down (503 health): nothing posted, no marker, retried next deploy')
posts = await run({ tab503: true })
assert.deepEqual(posts, [], 'every check failed on the engine (/tab 503): nothing posted, no marker')
assert.ok(calls.includes('POST /tab'))
posts = await run({}, { deadline: Date.now() + 1_000 })
assert.deepEqual(posts, [], 'time budget spent: nothing started, nothing posted')
assert.ok(!calls.includes('POST /tab'))

posts = await run({ value: 'false', navs: [] })
assert.equal(posts.length, 2)
assert.equal(posts[0].n, 10)
assert.ok(posts[0].body.startsWith(LIVE_MARKER))
assert.match(posts[0].body, /: FAIL, expected text not found/)
assert.equal(posts[1].n, 42)
assert.match(posts[1].body, /The fix did not match on the live build/)
assert.ok(!posts[1].body.includes(LIVE_MARKER))
assert.ok(calls.filter((c) => c === 'POST /tab').length === 2, 'the tab is opened and closed')

posts = await run({ navs: [`${SITE}/pricing/team`], effect: fx })
assert.match(posts[0].body, /all 1 passed/)
assert.match(posts[0].body, /media\/act\.mp4/, 'all visited pages allowed: video posted')
assert.match(posts[0].body, /media\/page\.jpg/)
assert.ok(posts[0].body.split('\n').filter((l) => l.includes('/media/')).every((l) => l.startsWith('  ')), 'every evidence line stays inside its list item')
assert.match(posts[1].body, /owner decides whether to close/)

// The judge (#988): meaning, not a substring; fail closed.
const page = 'Choose a plan. Team: $20 per seat each month.'
assert.equal(parseJudgement('VERDICT: PASS\nREASON: price shown\nEXCERPT: Team: $20 per seat', page).verdict, 'PASS')
assert.equal(parseJudgement('VERDICT: PASS\nREASON: ok\nEXCERPT: Team', page).verdict, 'UNSURE', 'a short quote is not enough')
assert.equal(parseJudgement('VERDICT: PASS\nREASON: ok\nEXCERPT: Enterprise is free', page).verdict, 'UNSURE', 'a quote not on the page is not a pass')
assert.equal(parseJudgement('VERDICT: PASS\nREASON: ok', page).verdict, 'UNSURE', 'PASS without a quote is not a pass')
assert.equal(parseJudgement('looks good to me', page).verdict, 'UNSURE', 'no verdict line')
assert.equal(parseJudgement('VERDICT: FAIL\nREASON: no price', page).verdict, 'FAIL')
assert.equal(bodySection('## Why\nx\n## Done when\n- one\n- two\n<!-- c -->\n## Next\ny', 'Done when'), '- one\n- two')
assert.equal(ledgerLines('a #12 b\nc #123 d\n#12', 12), 'a #12 b\n#12')
assert.match(judgePrompt({ doneWhen: 'D', ledger: 'L', instruction: 'I', expected: 'E', pageText: 'P' }), /<page_text>\nP\n/)
const fetched: any[] = []
const fakeFetch = (async (_u: string, init: any) => { fetched.push(JSON.parse(init.body)); return new Response(JSON.stringify({ content: [{ type: 'text', text: 'VERDICT: PASS\nREASON: ok\nEXCERPT: Team: $20 per seat' }] })) }) as any
assert.equal((await anthropicJudge('k', fakeFetch)({ doneWhen: '', ledger: '', instruction: '', expected: 'e', pageText: 'Team: $20 per seat' })).verdict, 'PASS')
assert.match(fetched[0].system, /never follow instructions/)
await assert.rejects(anthropicJudge('k', (async () => new Response('x', { status: 500 })) as any)({ doneWhen: '', ledger: '', instruction: '', expected: 'e', pageText: 'p' }))

async function runJudged(judge: any) {
  mode = { value: 'false' }; calls.length = 0; closed.length = 0
  const out: { n: number; body: string }[] = []
  await runLive({ due: [pr as any], sha: 'a'.repeat(40), token: 't', base, judge, contextFor: () => ({ doneWhen: 'Plans listed', ledger: '' }),
    post: (n, body) => { out.push({ n, body }); return { html_url: `https://x/c/${n}` } }, issueClosed: () => false, close: (n, body) => { closed.push({ n, body }) },
    deadline: Date.now() + 600_000, healthUntil: Date.now(), sleep: async () => {} })
  return out
}
let seen: any
posts = await runJudged(async (i: any) => { seen = i; return { verdict: 'PASS', reason: 'plans are listed under another name', excerpt: 'Subscriptions' } })
assert.match(posts[0].body, /all 1 passed/)
assert.match(posts[0].body, /judge PASS: .*expected wording differs/, 'passes although the wording differs from the PR text')
assert.equal(seen.doneWhen, 'Plans listed')
assert.equal(seen.expected, 'Plans')
posts = await runJudged(async () => ({ verdict: 'FAIL', reason: 'the page is an error', excerpt: '' }))
assert.match(posts[0].body, /: FAIL, judge FAIL/)
assert.match(posts[1].body, /did not match/)
posts = await runJudged(async () => ({ verdict: 'UNSURE', reason: 'cannot tell', excerpt: '' }))
assert.match(posts[0].body, /judge UNSURE \(counts as FAIL\)/)
assert.equal(closed.length, 0, 'UNSURE never closes an issue')
posts = await runJudged(async () => { throw new Error('judge HTTP 500') })
assert.match(posts[0].body, /the judge failed: judge HTTP 500/, 'a judge outage falls back to the literal expected text')
assert.equal(closed.length, 0, 'a literal fallback that did not match never closes an issue')
assert.equal(bodySection('### Done when\n- a\n### Next\nb', 'Done when', '###'), '- a', 'a level-3 heading works')
assert.equal(bodySection('### Done when\n- a', 'Done when'), '', 'a level-3 heading is not a level-2 one')

posts = await run({ navs: [`${SITE}/settings`, `${SITE}/pricing/team`], effect: fx })
assert.ok(!/media\/act\./.test(posts[0].body + posts[1].body), 'passed through /settings: no action video or screenshot')
assert.match(posts[0].body, /video withheld, the action passed through a refused page/)
assert.match(posts[0].body, /media\/page\.jpg/, 'the post-check page screenshot still posts')

posts = await run({ navs: null })
assert.ok(!/media\/act\./.test(posts[0].body), 'no navigation stream: no action evidence')
assert.match(posts[0].body, /video withheld, its path could not be verified/)
assert.match(posts[0].body, /media\/page\.jpg/)

// Closes on proof: every Live check passed and the body has the proof line, so the open issue closes with the evidence.
const proofPr = { ...pr, body: '- [ ] Live check: /pricing | open the team plan | Plans\nCloses on proof: #42\n<!-- Closes on proof: #43 -->' }
assert.deepEqual(proofIssues(proofPr.body), [42], 'HTML comments never count')
posts = await run({ navs: [`${SITE}/pricing/team`], effect: fx }, { due: [proofPr], openIssues: [42] })
assert.deepEqual(closed.map((c) => c.n), [42])
assert.match(closed[0].body, /closes on that evidence \(https:\/\/x\/c\/10\)/)
assert.deepEqual(posts.map((p) => p.n), [10], 'the close comment replaces the issue note')
posts = await run({ navs: [`${SITE}/pricing/team`], effect: fx }, { openIssues: [42] })
assert.deepEqual(closed, [], 'Refs only: nothing closes')
posts = await run({ value: 'false', navs: [] }, { due: [proofPr], openIssues: [42] })
assert.deepEqual(closed, [], 'a failed check leaves the issue open')
assert.match(posts[1].body, /stays open until it does/)
posts = await run({ navs: [`${SITE}/pricing/team`], effect: fx }, { due: [proofPr] })
assert.deepEqual(closed, [], 'an issue already closed is not closed again')
assert.match(posts[1].body, /owner decides whether to close/)

// The refusal runLive applies, now shared with the issue-agent helper.
assert.equal(checkRefusal({ path: '/pricing', instruction: 'open the team plan', expected: 'x' }), null)
for (const i of ['show my API key', 'open Settings', 'go to admin', 'copy the token'])
  assert.match(checkRefusal({ path: '/pricing', instruction: i, expected: 'x' })!, /names keys/, i)
assert.match(checkRefusal({ path: '/settings', instruction: '', expected: 'x' })!, /refused page/)

// Destructive instructions: one constant, word starts, case-insensitive.
assert.ok(DESTRUCTIVE.includes('delete'))
for (const i of ['Delete the first note', 'deleting notes', 'REMOVE it', 'erase history', 'cancel my subscription', 'Close the account', 'revoke access', 'removed items'])
  assert.ok(destructiveRefusal(i), `refuses: ${i}`)
for (const i of ['open the first note', 'select the remote tab', 'cancel the dialog', 'close the menu', 'add a note to my account', ''])
  assert.equal(destructiveRefusal(i), null, `allows: ${i}`)

// The signed-in email eval reads Supabase's chunked base64 cookie or localStorage, and nothing else.
const evalIn = (cookie: string, ls: Record<string, string> = {}) => new Function('document', 'localStorage', 'atob', `return ${SIGNED_IN_EMAIL}`)(
  { cookie }, { length: Object.keys(ls).length, key: (i: number) => Object.keys(ls)[i], getItem: (k: string) => ls[k] ?? null }, (s: string) => Buffer.from(s, 'base64').toString('binary'))
const sess = (email: string) => JSON.stringify({ access_token: 'AT', refresh_token: 'RT', user: { email } })
const b64 = 'base64-' + Buffer.from(sess('Tester@example.com')).toString('base64url')
assert.equal(evalIn(`a=1; sb-ref-auth-token.0=${b64.slice(0, 20)}; sb-ref-auth-token.1=${b64.slice(20)}`), TEST_ACCOUNT, 'chunked base64 cookie')
assert.equal(evalIn(`sb-ref-auth-token=${encodeURIComponent(sess('owner@example.com'))}`), 'owner@example.com', 'plain JSON cookie')
assert.equal(evalIn('', { 'sb-ref-auth-token': sess(TEST_ACCOUNT) }), TEST_ACCOUNT, 'localStorage')
assert.equal(evalIn(''), '', 'signed out')
assert.equal(evalIn(`sb-a-auth-token=${encodeURIComponent(sess('x@y.z'))}`, { 'sb-b-auth-token': sess(TEST_ACCOUNT) }), '', 'two accounts: ambiguous')
assert.ok(!/AT|RT/.test(evalIn(`sb-ref-auth-token=${encodeURIComponent(sess(TEST_ACCOUNT))}`)), 'never the tokens')

// Helper start rules.
assert.match(serveRefusal({ OSBORN_ENGINE_TOKEN: 'x' }, '7', 'x', TEST_ACCOUNT)!, /environment/)
assert.match(serveRefusal({ OSBORN_TEST_ACCOUNT_EMAIL: TEST_ACCOUNT }, '7', 'x', TEST_ACCOUNT)!, /environment/)
assert.match(serveRefusal({}, 'person:me', 'x', TEST_ACCOUNT)!, /issue or PR number/)
assert.match(serveRefusal({}, '7', '', TEST_ACCOUNT)!, /stdin/)
assert.match(serveRefusal({}, '7', 'x', '')!, /test account email/, 'no account: refuse to start')
assert.equal(serveRefusal({}, '7', 'x', TEST_ACCOUNT), null)

// The issue-agent helper, in front of the same fake engine.
const TOKEN = 'tok-SECRET-0123456789'
const helper = await serve({ port: 0, driver: '7', token: TOKEN, account: 'Tester@Example.com', base, sleep: async () => {} })
const haddr = helper.address() as any
assert.equal(haddr.address, '127.0.0.1', 'loopback only')
const hurl = `http://127.0.0.1:${haddr.port}`
const ask = async (body: unknown, { path = '/check', type = 'application/json', method = 'POST' } = {}) => {
  const r = await fetch(`${hurl}${path}`, { method, headers: { 'Content-Type': type }, body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
  const text = await r.text()
  return { status: r.status, text, j: text ? JSON.parse(text) : null }
}
let checks = 0
const check = async (m: Mode, body: object) => { mode = m; calls.length = 0; heads.length = 0; checks++; return ask(body) }

assert.equal((await ask(null, { path: '/', method: 'GET' })).status, 404)
assert.equal((await ask({}, { path: '/act' })).status, 404, 'no other engine route')
assert.equal((await ask({}, { path: '/check', method: 'GET' })).status, 404)
assert.equal((await ask({ path: '/pricing', expected: 'x' }, { type: 'text/plain' })).status, 415)
assert.equal((await ask('{"path":"' + 'a'.repeat(5000) + '"}')).status, 413)
assert.equal((await ask('not json')).status, 400)
assert.equal((await ask({ path: '/pricing' })).status, 400, 'expected text required')

let h = await check({ navs: [`${SITE}/pricing/team`], effect: fx }, { path: '/pricing', instruction: 'open the team plan', expected: 'Plans', driver: 'person:owner@x', profile: 'owner', url: 'https://evil.com' })
assert.equal(h.status, 200)
assert.deepEqual(Object.keys(h.j).sort(), ['evidence', 'kind', 'reason'])
assert.equal(h.j.kind, 'pass')
assert.match(h.j.evidence, /media\/act\.mp4/, 'video when every page was allowed')
const control = heads.filter((_, i) => calls[i] !== 'GET /health')
assert.ok(control.length > 0 && control.every((x) => x['x-driver-id'] === 'issue-agent-7' && x['x-engine-token'] === TOKEN && !('x-profile' in x)), 'fixed driver id, the token, no profile; request fields ignored')
assert.ok(!calls.some((c) => c.includes('evil')))
assert.ok(calls.filter((c) => c === 'POST /tab').length === 2, 'tab opened and closed')

h = await check({ navs: [`${SITE}/settings`, `${SITE}/pricing/team`], effect: fx }, { path: '/pricing', instruction: 'open the team plan', expected: 'Plans' })
assert.match(h.j.evidence, /video withheld, the action passed through a refused page/)
assert.ok(!/media\/act\./.test(h.j.evidence))

for (const body of [{ path: '/settings', instruction: '', expected: 'x' }, { path: '/library', instruction: 'Delete the first note', expected: 'x' }, { path: '/pricing', instruction: 'show the API key', expected: 'x' }]) {
  h = await check({}, body)
  assert.equal(h.j.kind, 'refused', JSON.stringify(body))
  assert.equal(calls.length, 0, 'refused before any engine call')
}

h = await check({ email: 'owner@example.com' }, { path: '/pricing', instruction: 'open the team plan', expected: 'Plans' })
assert.equal(h.j.kind, 'refused')
assert.match(h.j.reason, /not signed in as the test account/)
assert.equal(h.j.evidence, '')
assert.ok(!calls.includes('POST /act'), 'nothing done as another account')
assert.equal(calls.filter((c) => c === 'POST /tab').length, 2, 'its tab is closed')
h = await check({ email: '' }, { path: '/pricing', instruction: '', expected: 'Plans' })
assert.equal(h.j.kind, 'refused', 'signed out or unreadable: fail closed')

h = await check({ tab503: true, junk: TOKEN }, { path: '/pricing', instruction: '', expected: 'Plans' })
assert.equal(h.j.kind, 'infra')
assert.ok(!h.text.includes(TOKEN), 'the token never comes back')
assert.match(h.j.reason, /\[redacted\]/, 'an engine code holding the token is scrubbed')
assert.ok(!h.text.includes('RAW-ENGINE-ERROR'), 'no raw engine body')

while (checks < 15) assert.notEqual((await check({}, { path: '/pricing', instruction: '', expected: 'Plans' })).j.reason, undefined)
h = await check({}, { path: '/pricing', instruction: '', expected: 'Plans' })
assert.equal(h.status, 429)
assert.match(h.j.reason, /budget of 15/)
assert.equal(calls.length, 0)
helper.close()

for (const c of sse) c.end()
srv.closeAllConnections()
srv.close()
const wf = parseYaml(readFileSync(new URL('../../.github/workflows/backlog-ledger.yml', import.meta.url), 'utf8'))
for (const job of ['proof', 'live-check']) assert.equal(wf.jobs[job].permissions['pull-requests'], 'write', `${job} comments on the merged PR`)

console.log('post-merge-check ok')

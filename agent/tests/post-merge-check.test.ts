import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'
import { parseLiveChecks, liveCheckRefusal, liveEligible, claimedItems, proofComment, actEvidenceVerdict, runLive, proofIssues, PROOF_MARKER, LIVE_MARKER, SITE } from '../../scripts/post-merge-check.js'
import { linkedIssue } from '../../scripts/issue-sweep.js'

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
type Mode = { down?: boolean; tab503?: boolean; value?: string; navs?: string[] | null; effect?: object }
let mode: Mode = {}
const calls: string[] = []
const sse = new Set<any>()
const srv = createServer((req, res) => {
  const path = req.url!.split('?')[0]
  calls.push(`${req.method} ${path}`)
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
    if (path === '/tab') return mode.tab503 && b.op === 'open' ? json({ ok: false }, 503) : json({ ok: true })
    if (path === '/eval') return json({ ok: true, value: b.expression === 'location.href' ? `${SITE}/pricing` : mode.value ?? 'true' })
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

for (const c of sse) c.end()
srv.closeAllConnections()
srv.close()
const wf = parseYaml(readFileSync(new URL('../../.github/workflows/backlog-ledger.yml', import.meta.url), 'utf8'))
for (const job of ['proof', 'live-check']) assert.equal(wf.jobs[job].permissions['pull-requests'], 'write', `${job} comments on the merged PR`)

console.log('post-merge-check ok')

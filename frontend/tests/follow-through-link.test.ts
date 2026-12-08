// Run: cd frontend && npx --yes tsx tests/follow-through-link.test.ts
// Spec (#653): POST /api/follow-through takes {projectId, items} and files to the project's server-side link.
// No link -> 409 "needs link" and nothing sent to GitHub. A repo in the body is never read. Two projects go to
// their own repos. A public/unknown repo holds security-looking items (fail closed) and non-explicit ones; a private
// repo files normally. /known uses the same lookup. (Complements follow-through-route.test.ts, which covers caps,
// dedupe and inertness.)
import Module from 'node:module'

const results: [string, boolean, string?][] = []
async function t(name: string, fn: () => any) {
  try { await fn(); results.push([name, true]) } catch (e: any) { results.push([name, false, String(e?.message ?? e).slice(0, 400)]) }
}
const ok = (c: any, m: string) => { if (!c) throw new Error(m) }

delete process.env.FIREWORKS_API_KEY; delete process.env.Z_AI_PERSONAL_API_KEY; delete process.env.ZAI_API_KEY // no classifier: anything past the screen is held on public repos
process.env.GITHUB_TOKEN = 'ghp_test_token_not_real'
const USER = 'user-0001-uuid-abc'
const TOKEN = 'sync-token-0001-0123456789abcdef'
process.env.ADMIN_EMAILS = `${USER}@example.com`

let links: any[] = []
const mkBuilder = (table: string) => {
  const filters: [string, any][] = []
  const rows = () => (table === 'instances'
    ? (filters.some(([k, v]) => k === 'sync_token' && v === TOKEN) ? [{ user_id: USER }] : [])
    : links.filter((r) => filters.every(([k, v]) => r[k] === v)))
  const b: any = {
    select: () => b, eq: (k: string, v: any) => { filters.push([k, v]); return b }, limit: () => b,
    maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    single: async () => ({ data: rows()[0] ?? null, error: null }),
    then: (res: any, rej: any) => Promise.resolve({ data: rows(), error: null }).then(res, rej),
  }
  return b
}
const mocks: Record<string, any> = {
  'next/server': { NextResponse: { json: (body: any, init?: any) => ({ body, status: init?.status ?? 200 }) } },
  '@/lib/sandbox-claims': { serviceClient: () => ({ from: mkBuilder, auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: `${id}@example.com` } }, error: null }) } } }) },
  '@/lib/admin': { isAdminEmail: (e?: string | null) => !!e && (process.env.ADMIN_EMAILS ?? '').split(',').includes(e) },
}

const privacy: Record<string, boolean> = { 'Erriccc/osborn': false, 'acme/priv': true, 'acme/pub': false, 'acme/priv2': true }
const gh = { calls: [] as string[], creates: [] as { repo: string; payload: any }[] }
const json = (o: any, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
;(globalThis as any).fetch = async (url: string, init: any = {}) => {
  const u = new URL(url); const method = init.method ?? 'GET'
  gh.calls.push(`${method} ${u.pathname}`)
  let m: RegExpMatchArray | null
  if (method === 'GET' && (m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)$/))) {
    const p = privacy[m[1]]
    return p === undefined ? json({ message: 'nope' }, 404) : json({ private: p, has_issues: true, permissions: { push: true } })
  }
  if (method === 'GET' && (u.pathname.endsWith('/issues') || u.pathname === '/search/issues')) return json(u.pathname === '/search/issues' ? { items: [] } : [])
  if (method === 'POST' && (m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/issues$/))) {
    gh.creates.push({ repo: m[1], payload: JSON.parse(init.body) })
    return json({ number: gh.creates.length, html_url: `https://github.com/${m[1]}/issues/${gh.creates.length}` }, 201)
  }
  if (method === 'POST' && u.pathname.endsWith('/labels')) return json({}, 201)
  return json({ message: 'unexpected' }, 404)
}
const reset = () => { links = []; gh.calls = []; gh.creates = [] }
const link = (projectId: string, repo: string) => links.push({ user_id: USER, project_id: projectId, github_repo: repo })
const writesToGitHub = () => gh.calls.filter((c) => c.startsWith('POST')).length

const PA = 'dir:0123456789abcdef'
const PB = 'git:acme/second'
const key = (n: number) => n.toString(16).padStart(12, '0')
const item = (n: number, extra: any = {}) => ({ key: key(n), kind: 'ask', text: `remind me to do thing ${n}`, source: 'explicit', origin: 'user_mic', turn: 3, ...extra })
const mk = (path: string, body: any, token: string | null = TOKEN) => new Request(`http://x/api/follow-through${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })

async function main() {
  const M: any = Module
  const orig = M._load
  M._load = function (request: string, ...rest: any[]) { return request in mocks ? mocks[request] : orig.call(this, request, ...rest) }
  const route: any = await import('../src/app/api/follow-through/route')
  const known: any = await import('../src/app/api/follow-through/known/route')
  const post = (body: any, token: string | null = TOKEN) => route.POST(mk('', body, token))
  const askKnown = (body: any, token: string | null = TOKEN) => known.POST(mk('/known', body, token))

  await t('no link: 409 "needs link", nothing sent to GitHub, no write', async () => {
    reset()
    const r = await post({ projectId: PA, items: [item(1)] })
    ok(r.status === 409 && r.body.error === 'needs link', JSON.stringify(r))
    ok(gh.calls.length === 0, `GitHub was called: ${gh.calls}`)
  })

  await t('a repo in the body is ignored: no link still means needs link, even for a reachable repo', async () => {
    reset()
    const r = await post({ projectId: PA, repo: 'acme/priv', items: [item(1)] })
    ok(r.status === 409 && gh.creates.length === 0, JSON.stringify(r))
  })

  await t('a linked project files to its own link, not the body repo', async () => {
    reset(); link(PA, 'acme/priv')
    const r = await post({ projectId: PA, repo: 'acme/pub', items: [item(1)] })
    ok(r.status === 200 && r.body.results[0].action === 'created', JSON.stringify(r))
    ok(gh.creates.length === 1 && gh.creates[0].repo === 'acme/priv', JSON.stringify(gh.creates.map((c) => c.repo)))
    ok(!gh.calls.some((c) => c.includes('acme/pub')), 'the body repo was never touched')
  })

  await t('two projects (a room item and a local one) go to their own repos', async () => {
    reset(); link(PA, 'acme/priv'); link(PB, 'acme/priv2')
    await post({ projectId: PA, items: [item(1)] })
    await post({ projectId: PB, items: [item(2)] })
    const by = Object.fromEntries(gh.creates.map((c) => [c.repo, c.payload.body]))
    ok(by['acme/priv']?.includes(key(1)) && by['acme/priv2']?.includes(key(2)), JSON.stringify(Object.keys(by)))
    ok(!by['acme/priv']?.includes(key(2)) && !by['acme/priv2']?.includes(key(1)), 'no crossover')
  })

  await t('another user\'s link for the same project id is not used', async () => {
    reset(); links.push({ user_id: 'someone-else', project_id: PA, github_repo: 'acme/priv' })
    const r = await post({ projectId: PA, items: [item(1)] })
    ok(r.status === 409 && gh.creates.length === 0, JSON.stringify(r))
  })

  await t('an Osborn capture (#583) is checked against Osborn\'s fixed repo, never a project link or a body repo', async () => {
    reset(); link(PA, 'acme/priv')
    const cap = { key: key(9), kind: 'osborn_report', text: 'Voice cuts out mid reply', body: 'stopped after 3 words', source: 'explicit', origin: 'tool' }
    const r = await post({ projectId: 'git:erriccc/osborn', repo: 'acme/priv', items: [cap] })
    ok(gh.calls.includes('GET /repos/Erriccc/osborn'), `fixed repo not checked: ${gh.calls}`)
    ok(!gh.calls.some((c) => c.includes('acme/')) && gh.creates.every((c: any) => c.repo === 'Erriccc/osborn'), JSON.stringify([gh.calls, r.body]))
  })

  await t('an osborn_report mixed into a project batch is held, even for a private link', async () => {
    reset(); link(PA, 'acme/priv')
    const cap = { key: key(9), kind: 'osborn_report', text: 'Voice cuts out mid reply', source: 'explicit', origin: 'tool' }
    const r = await post({ projectId: PA, items: [cap, item(1)] })
    ok(r.body.results.find((x: any) => x.key === key(9)).action === 'held', JSON.stringify(r.body.results))
    ok(gh.creates.length === 1 && gh.creates[0].repo === 'acme/priv' && !gh.creates[0].payload.body.includes(key(9)), 'only the ask filed')
  })

  await t('400 for a bad projectId; 401 without a token; nothing sent to GitHub', async () => {
    reset(); link(PA, 'acme/priv')
    ok((await post({ projectId: 'nope', items: [item(1)] })).status === 400, 'bad id')
    ok((await post({ items: [item(1)] })).status === 400, 'no id')
    ok((await post({ projectId: PA, items: [item(1)] }, null)).status === 401, 'no token')
    ok(gh.calls.length === 0, 'no GitHub calls')
  })

  await t('public repo: a security-looking item is held (reply says held/security), others pass the rules; private repo files it', async () => {
    reset(); link(PA, 'acme/pub'); link(PB, 'acme/priv')
    const sec = item(5, { text: 'the admin page lets anyone skip the login' })
    const pub = await post({ projectId: PA, items: [sec] })
    ok(pub.body.results[0].action === 'held' && pub.body.results[0].why === 'security', JSON.stringify(pub.body.results))
    ok(gh.creates.length === 0, 'nothing posted to the public repo')
    const priv = await post({ projectId: PB, items: [sec] })
    ok(priv.body.results[0].action === 'created' && gh.creates[0].repo === 'acme/priv', JSON.stringify(priv.body.results))
  })

  await t('public repo fails closed with no classifier: an innocent explicit ask is never created, and is retried (error), not recorded as held', async () => {
    reset(); link(PA, 'acme/pub')
    const r = await post({ projectId: PA, items: [item(7, { text: 'make the sidebar collapsible' })] })
    ok(r.body.results[0].action === 'error' && r.body.results[0].why === 'unjudged', JSON.stringify(r.body.results))
    ok(gh.creates.length === 0, 'nothing posted')
  })

  await t('held keys are logged (keys only) with a count', async () => {
    reset(); link(PA, 'acme/pub')
    const warns: any[][] = []
    const w = console.warn; console.warn = (...a: any[]) => { warns.push(a) }
    try { await post({ projectId: PA, items: [item(8, { text: 'our .env got committed' })] }) } finally { console.warn = w }
    const line = warns.find((a) => String(a[0]).includes('[follow-through] held'))
    ok(line, `no held log: ${JSON.stringify(warns)}`)
    const s = JSON.stringify(line)
    ok(s.includes(key(8)) && !s.includes('.env got committed'), s)
  })

  await t('the reply names the linked repo (informational)', async () => {
    reset(); link(PA, 'acme/priv')
    const r = await post({ projectId: PA, items: [item(9)] })
    ok(r.body.repo === 'acme/priv', JSON.stringify(r.body))
  })

  await t('known: 409 needs link without a link, no GitHub call; with a link it reads that repo; bad id 400', async () => {
    reset()
    const a = await askKnown({ projectId: PA })
    ok(a.status === 409 && a.body.error === 'needs link' && gh.calls.length === 0, JSON.stringify(a))
    link(PA, 'acme/priv')
    const b = await askKnown({ projectId: PA, repo: 'acme/pub' })
    ok(b.status === 200 && Array.isArray(b.body.issues), JSON.stringify(b))
    ok(gh.calls.every((c) => !c.includes('acme/pub')), 'body repo ignored')
    ok((await askKnown({ projectId: 'bad' })).status === 400, 'bad id')
  })

  let failed = 0
  for (const [name, pass, err] of results) {
    console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${err ? `\n      ${err}` : ''}`)
    if (!pass) failed++
  }
  console.log(`\n${results.length - failed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}
main()

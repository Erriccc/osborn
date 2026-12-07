// Run: cd frontend && npx --yes tsx tests/project-repo.test.ts
// Spec (#653): POST /api/project-repo links a project to ONE repo server-side, only on a literal
// `confirmed: true`; `create` makes a PRIVATE repo; a linked project cannot be linked or created again;
// `suggest` never writes; errors never carry a GitHub body or the token.
import Module from 'node:module'

const results: [string, boolean, string?][] = []
async function t(name: string, fn: () => any) {
  try { await fn(); results.push([name, true]) } catch (e: any) { results.push([name, false, String(e?.message ?? e).slice(0, 400)]) }
}
const ok = (c: any, m: string) => { if (!c) throw new Error(m) }

const TOKEN = 'sync-token-0001-0123456789abcdef'
const USER = 'user-0001-uuid-abc'
process.env.ADMIN_EMAILS = `${USER}@example.com`
process.env.GITHUB_TOKEN = 'ghp_test_token_not_real_0123456789abcdef'

// ── fake Supabase ──
let links: any[] = [] // project_repos rows
let writes = 0
const mkBuilder = (table: string) => {
  const filters: [string, any][] = []
  let pending: (() => any) | null = null
  const rows = () => (table === 'instances'
    ? (filters.some(([k, v]) => k === 'sync_token' && v === TOKEN) ? [{ user_id: USER }] : [])
    : links.filter((r) => filters.every(([k, v]) => r[k] === v)))
  const b: any = {
    select: () => b,
    eq: (k: string, v: any) => { filters.push([k, v]); return b },
    limit: () => b,
    maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    single: async () => ({ data: rows()[0] ?? null, error: null }),
    upsert: (row: any) => { pending = () => { writes++; links = links.filter((r) => !(r.user_id === row.user_id && r.project_id === row.project_id)); links.push(row) }; return b },
    update: (patch: any) => { pending = () => { writes++; for (const r of rows()) Object.assign(r, patch) }; return b },
    insert: (row: any) => { pending = () => { writes++; links.push(row) }; return b },
    then: (res: any, rej: any) => { try { if (pending) { pending(); return Promise.resolve({ data: null, error: null }).then(res, rej) } return Promise.resolve({ data: rows(), error: null }).then(res, rej) } catch (e) { return Promise.reject(e).then(res, rej) } },
  }
  return b
}
const mocks: Record<string, any> = {
  'next/server': { NextResponse: { json: (body: any, init?: any) => ({ body, status: init?.status ?? 200 }) } },
  '@/lib/sandbox-claims': {
    serviceClient: () => ({
      from: (table: string) => mkBuilder(table),
      auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: `${id}@example.com` } }, error: null }) } },
    }),
  },
  '@/lib/admin': { isAdminEmail: (e?: string | null) => !!e && (process.env.ADMIN_EMAILS ?? '').split(',').includes(e) },
}

// ── GitHub stub ──
const repos: Record<string, { private: boolean; push: boolean; issues: boolean }> = {
  'acme/widgets': { private: true, push: true, issues: true },
  'acme/other': { private: false, push: true, issues: true },
  'acme/noissues': { private: false, push: true, issues: false },
  'acme/readonly': { private: false, push: false, issues: true },
}
const ghCalls: { method: string; path: string; body?: any }[] = []
const json = (o: any, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
let failCreate = false
;(globalThis as any).fetch = async (url: string, init: any = {}) => {
  const u = new URL(url)
  const method = init.method ?? 'GET'
  const body = init.body ? JSON.parse(init.body) : undefined
  ghCalls.push({ method, path: u.pathname, body })
  let m: RegExpMatchArray | null
  if (method === 'GET' && (m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)$/))) {
    const r = repos[m[1]]
    return r ? json({ private: r.private, has_issues: r.issues, permissions: { push: r.push } }) : json({ message: 'Not Found' }, 404)
  }
  if (method === 'GET' && u.pathname.startsWith('/user/repos')) {
    return json(Object.entries(repos).map(([full_name, r]) => ({ full_name, name: full_name.split('/')[1], private: r.private, has_issues: r.issues, permissions: { push: r.push } })))
  }
  if (method === 'POST' && (u.pathname === '/user/repos' || u.pathname.endsWith('/repos'))) {
    if (failCreate) return json({ message: 'SECRET GITHUB BODY ghp_leak' }, 500)
    repos[`acme/${body.name}`] = { private: body.private === true, push: true, issues: true }
    return json({ full_name: `acme/${body.name}`, name: body.name, private: body.private === true, has_issues: true, permissions: { push: true } }, 201)
  }
  return json({ message: 'unexpected ' + url }, 404)
}
const reset = () => { links = []; writes = 0; ghCalls.length = 0; failCreate = false }

const PID = 'dir:0123456789abcdef'
const PID2 = 'git:acme/gitproj'
function req(body: any, token: string | null = TOKEN) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  return new Request('http://x/api/project-repo', { method: 'POST', headers, body: JSON.stringify(body) })
}

async function main() {
  const M: any = Module
  const orig = M._load
  M._load = function (request: string, ...rest: any[]) { return request in mocks ? mocks[request] : orig.call(this, request, ...rest) }
  const route: any = await import('../src/app/api/project-repo/route')
  const lib: any = await import('../src/lib/project-repo')
  const post = (body: any, token: string | null = TOKEN) => route.POST(req(body, token))

  await t('validProjectId accepts git:/dir: ids only', () => {
    for (const good of ['git:acme/widgets', 'git:a.b-c_d/x.y', PID]) ok(lib.validProjectId(good), good)
    for (const bad of ['', 'acme/widgets', 'git:Acme/Widgets', 'dir:XYZ', 'dir:0123', 'dir:0123456789abcdef0', 'git:a/b/c', 'git:/x', 'x:y', 'dir:0123456789ABCDEF', 'git:a b/c', 5, null, undefined]) ok(!lib.validProjectId(bad as any), String(bad))
    ok(lib.PROJECT_ID_RE instanceof RegExp, 'PROJECT_ID_RE exported')
  })

  await t('401 without or with a wrong token; 400 for a bad projectId; nothing written', async () => {
    reset()
    ok((await post({ action: 'status', projectId: PID }, null)).status === 401, 'no token')
    ok((await post({ action: 'status', projectId: PID }, 'wrong-token-0123456789')).status === 401, 'wrong token')
    ok((await post({ action: 'status', projectId: 'bogus' })).status === 400, 'bad project id')
    ok((await post({ action: 'status' })).status === 400, 'missing project id')
    ok(writes === 0, 'no writes')
  })

  await t('403 for a non-admin account', async () => {
    reset()
    process.env.ADMIN_EMAILS = 'nobody@example.com'
    const r = await post({ action: 'status', projectId: PID })
    process.env.ADMIN_EMAILS = `${USER}@example.com`
    ok(r.status === 403, `status ${r.status}`)
  })

  await t('status: not linked, then linked', async () => {
    reset()
    const a = await post({ action: 'status', projectId: PID })
    ok(a.status === 200 && a.body.linked === false, JSON.stringify(a.body))
    links.push({ user_id: USER, project_id: PID, github_repo: 'acme/widgets' })
    const b = await post({ action: 'status', projectId: PID })
    ok(b.body.linked === true && b.body.repo === 'acme/widgets', JSON.stringify(b.body))
  })

  await t('confirm without confirmed:true is 400 and writes nothing (missing, false, "true", 1)', async () => {
    reset()
    for (const c of [undefined, false, 'true', 1, null]) {
      const r = await post({ action: 'confirm', projectId: PID, repo: 'acme/widgets', ...(c === undefined ? {} : { confirmed: c }) })
      ok(r.status === 400, `confirmed=${String(c)} -> ${r.status}`)
    }
    ok(writes === 0 && links.length === 0, 'nothing linked')
  })

  await t('confirm with confirmed:true links once; status then reports the link', async () => {
    reset()
    const r = await post({ action: 'confirm', projectId: PID, repo: 'acme/widgets', confirmed: true })
    ok(r.status === 200 && r.body.linked === true && r.body.repo === 'acme/widgets', JSON.stringify(r.body))
    ok(links.length === 1 && links[0].user_id === USER && links[0].project_id === PID && links[0].github_repo === 'acme/widgets', JSON.stringify(links))
    const again = await post({ action: 'confirm', projectId: PID, repo: 'acme/widgets', confirmed: true })
    ok(again.status === 200 && links.length === 1, 'same repo again is fine and keeps one row')
  })

  await t('confirm refuses a bad repo name, a repo without push access, and one without issues', async () => {
    reset()
    ok((await post({ action: 'confirm', projectId: PID, repo: 'not a repo', confirmed: true })).status >= 400, 'bad name')
    ok((await post({ action: 'confirm', projectId: PID, repo: 'acme/readonly', confirmed: true })).status === 403, 'no push')
    ok((await post({ action: 'confirm', projectId: PID, repo: 'acme/noissues', confirmed: true })).status === 403, 'no issues')
    ok((await post({ action: 'confirm', projectId: PID, repo: 'nobody/missing', confirmed: true })).status === 403, 'unreachable')
    ok(links.length === 0, 'nothing linked')
  })

  await t('a linked project can be relinked by a confirmed, authorized confirm; a refused repo leaves the link', async () => {
    reset()
    await post({ action: 'confirm', projectId: PID, repo: 'acme/widgets', confirmed: true })
    const no = await post({ action: 'confirm', projectId: PID, repo: 'acme/readonly', confirmed: true })
    ok(no.status === 403 && links[0].github_repo === 'acme/widgets', JSON.stringify(no))
    const r = await post({ action: 'confirm', projectId: PID, repo: 'acme/other', confirmed: true })
    ok(r.status === 200 && r.body.repo === 'acme/other', JSON.stringify(r))
    ok(links.length === 1 && links[0].github_repo === 'acme/other', 'link replaced, still one row')
  })

  await t('a non-repo folder: suggest, one confirmation, then linked (a git project is separate)', async () => {
    reset()
    const s = await post({ action: 'suggest', projectId: PID, name: 'widgets' })
    ok(s.status === 200 && s.body.linked === false && Array.isArray(s.body.candidates), JSON.stringify(s.body))
    ok(writes === 0 && links.length === 0, 'suggest never writes')
    ok(s.body.candidates.length <= 5, 'at most 5')
    ok(s.body.candidates[0]?.repo === 'acme/widgets', `name match first: ${JSON.stringify(s.body.candidates)}`)
    ok(ghCalls.every((c) => c.method === 'GET'), 'suggest only reads GitHub')
    const c = await post({ action: 'confirm', projectId: PID, repo: s.body.candidates[0].repo, confirmed: true })
    ok(c.body.linked === true, JSON.stringify(c.body))
    const s2 = await post({ action: 'suggest', projectId: PID, name: 'widgets' })
    ok(s2.body.linked === true && s2.body.repo === 'acme/widgets', 'suggest on a linked project returns just the link')
    ok((await post({ action: 'status', projectId: PID2 })).body.linked === false, 'other project unaffected')
  })

  await t('suggest ranks a valid originRepo first and ignores an invalid one', async () => {
    reset()
    const a = await post({ action: 'suggest', projectId: PID2, name: 'unrelated', originRepo: 'acme/other' })
    ok(a.body.candidates[0]?.repo === 'acme/other' && a.body.candidates[0].reason === 'origin', JSON.stringify(a.body.candidates))
    const b = await post({ action: 'suggest', projectId: PID2, name: 'unrelated', originRepo: 'bad origin!!' })
    ok(!b.body.candidates.some((c: any) => c.reason === 'origin'), 'invalid origin is not a candidate')
  })

  await t('create: needs confirmed:true; makes a PRIVATE repo whatever the request says; links it', async () => {
    reset()
    ok((await post({ action: 'create', projectId: PID, name: 'newrepo' })).status === 400, 'no confirmation')
    ok((await post({ action: 'create', projectId: PID, name: 'newrepo', confirmed: 'yes' })).status === 400, 'non-literal confirmation')
    ok(ghCalls.every((c) => c.method === 'GET') && links.length === 0, 'nothing created without confirmation')
    const r = await post({ action: 'create', projectId: PID, name: 'newrepo', confirmed: true, private: false, visibility: 'public' })
    ok(r.status === 200 && r.body.linked === true && r.body.created === true && r.body.repo === 'acme/newrepo', JSON.stringify(r))
    const posted = ghCalls.filter((c) => c.method === 'POST')
    ok(posted.length === 1 && posted[0].body.private === true, `create body: ${JSON.stringify(posted)}`)
    ok(links.length === 1 && links[0].github_repo === 'acme/newrepo', 'linked')
  })

  await t('create: bad names refused; a linked project gets 409 and no second repo', async () => {
    reset()
    for (const name of ['', 'a/b', 'has space', 'x'.repeat(101), '../x']) ok((await post({ action: 'create', projectId: PID, name, confirmed: true })).status === 400, `name ${name}`)
    ok(ghCalls.every((c) => c.method === 'GET'), 'no repo created for a bad name')
    await post({ action: 'confirm', projectId: PID, repo: 'acme/widgets', confirmed: true })
    ghCalls.length = 0
    const r = await post({ action: 'create', projectId: PID, name: 'second', confirmed: true })
    ok(r.status === 409 && r.body.error === 'already linked', JSON.stringify(r))
    ok(!ghCalls.some((c) => c.method === 'POST'), 'no GitHub repo created')
  })

  await t('a GitHub failure is 502 "github failed" with no GitHub body or token in the reply; nothing linked', async () => {
    reset(); failCreate = true
    const r = await post({ action: 'create', projectId: PID, name: 'doomed', confirmed: true })
    ok(r.status === 502, `status ${r.status}`)
    const s = JSON.stringify(r.body)
    ok(!s.includes('SECRET GITHUB BODY') && !s.includes('ghp_') && !s.includes(TOKEN), s)
    ok(links.length === 0, 'nothing linked')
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

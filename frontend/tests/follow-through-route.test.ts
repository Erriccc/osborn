// Run: cd frontend && npx --yes tsx tests/follow-through-route.test.ts
// Spec (#378, #653): POST /api/follow-through files a voice session's open items as GitHub
// issues into the project's server-side link (`{projectId, items}`; see follow-through-link.test.ts
// for the link rules themselves). Sync-token auth (like /api/phone/code), the linked repo must be
// one the server can push to with issues on, a daily per-account cap, only the user's own explicit
// mic asks go into a public repo (unknown visibility counts as public) and only when the security
// hold releases them, skip when an open or dismissed (not_planned) issue has the key, issues are
// inert (mentions, links, images and issue refs neutralized, no assignees, only follow-through +
// osborn:proposed/osborn:noted labels), and the bug report mirror behaves as before.
import Module from 'node:module'

const results: [string, boolean, string?][] = []
async function t(name: string, fn: () => any) {
  try { await fn(); results.push([name, true]) } catch (e: any) { results.push([name, false, String(e.message).slice(0, 400)]) }
}
const ok = (c: any, m: string) => { if (!c) throw new Error(m) }

// Each test runs as a fresh admin account (the daily cap is per account and in memory): its
// own sync token and an email listed in ADMIN_EMAILS.
const tokens = new Map<string, string>() // sync token → user id
const emails = (user: string) => `${user}@example.com`
const lookupFails = new Set<string>() // user ids whose account lookup errors
let GOOD_TOKEN = ''
let USER = ''
let accounts = 0
function newAccount(): { token: string; user: string } {
  accounts++
  const user = `user-${String(accounts).padStart(4, '0')}-uuid-abc`
  const token = `sync-token-${String(accounts).padStart(4, '0')}-0123456789abcdef`
  tokens.set(token, user)
  return { token, user }
}
function asNewAccount() {
  const a = newAccount()
  GOOD_TOKEN = a.token
  USER = a.user
  process.env.ADMIN_EMAILS = `someone-else@example.com, ${emails(USER)}`
}
process.env.GITHUB_TOKEN = 'ghp_test_token_not_real'
// The security hold's classifier (lib/security-hold.ts via resolveTextProvider) is answered by the
// fetch stub below with SAFE for every item it is shown, so only the keyword screen and the
// explicit-ask rules decide here. Fail-closed classifier cases live in security-hold.test.ts and
// follow-through-link.test.ts.
process.env.FIREWORKS_API_KEY = 'fw_test_key_not_real'
delete process.env.Z_AI_PERSONAL_API_KEY
delete process.env.ZAI_API_KEY

// ── Project links: project_repos(user_id, project_id → github_repo) ──
// Each repo a test files to gets its own project id; `fileTo` links it for the current account.
const links: { user_id: string; project_id: string; github_repo: string }[] = []
const projectIds = new Map<string, string>()
function projectFor(repo: string): string {
  let id = projectIds.get(repo)
  if (!id) { id = `dir:${(projectIds.size + 1).toString(16).padStart(16, '0')}`; projectIds.set(repo, id) }
  return id
}
function linkFor(repo: string, user = USER): string {
  const projectId = projectFor(repo)
  if (!links.some((l) => l.user_id === user && l.project_id === projectId)) links.push({ user_id: user, project_id: projectId, github_repo: repo })
  return projectId
}

// ── Supabase: instances(sync_token → user_id), project_repos ──
const fromTable = (table: string) => {
  const filters: [string, any][] = []
  const rows = () => table === 'instances'
    ? (filters.some(([k, v]) => k === 'sync_token' && tokens.has(v)) ? [{ user_id: tokens.get(filters.find(([k]) => k === 'sync_token')![1]) }] : [])
    : table === 'project_repos'
      ? links.filter((r) => filters.every(([k, v]) => (r as any)[k] === v))
      : []
  const b: any = {
    select: () => b,
    eq: (k: string, v: any) => { filters.push([k, v]); return b },
    limit: async () => ({ data: rows(), error: null }),
  }
  return b
}
const mocks: Record<string, any> = {
  'next/server': { NextResponse: { json: (body: any, init?: any) => ({ body, status: init?.status ?? 200 }) } },
  '@/lib/sandbox-claims': {
    serviceClient: () => ({
      from: fromTable,
      auth: { admin: { getUserById: async (id: string) => lookupFails.has(id)
        ? { data: { user: null }, error: { message: 'not found' } }
        : ({ data: { user: { id, email: emails(id) } }, error: null }) } },
    }),
  },
  // Same rule as lib/admin.ts, without its cookie-session imports.
  '@/lib/admin': {
    isAdminEmail: (email?: string | null) => !!email && (process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).includes(email.toLowerCase()),
  },
}

// ── GitHub stub (and the classifier's chat-completions endpoint) ──
type Issue = { number: number; html_url: string; body: string; state: string; state_reason?: string; labels: string[]; title: string; payload: any }
const row = (i: Issue) => ({ title: i.title, number: i.number, html_url: i.html_url, body: i.body, state: i.state, state_reason: i.state_reason ?? null })
const gh = { issues: new Map<string, Issue[]>(), labelPosts: [] as string[], creates: [] as any[], patches: [] as any[], calls: [] as string[] }
const privacy: Record<string, boolean | 'error' | 'readonly' | 'no-issues'> = { 'acme/public-repo': false, 'acme/private-repo': true, 'acme/broken-repo': 'error', 'acme/readonly-repo': 'readonly', 'acme/no-issues-repo': 'no-issues' }
const json = (o: any, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
;(globalThis as any).fetch = async (url: string, init: any = {}) => {
  const u = new URL(url)
  const method = init.method ?? 'GET'
  if (u.hostname === 'api.fireworks.ai') {
    const user = String(JSON.parse(init.body).messages?.[1]?.content ?? '')
    const nums = user.split('\n').map((l) => l.match(/^(\d+):/)?.[1]).filter(Boolean)
    return json({ choices: [{ message: { content: nums.map((n) => `${n}: SAFE`).join('\n') } }] })
  }
  gh.calls.push(`${method} ${u.pathname}${u.search}`)
  let m: RegExpMatchArray | null
  if (method === 'GET' && (m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)$/))) {
    const p = privacy[m[1]]
    if (p === 'error' || p === undefined) return json({ message: 'nope' }, 500)
    return json({ private: p === true, has_issues: p !== 'no-issues', permissions: { push: p !== 'readonly' } })
  }
  if (method === 'GET' && (m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/issues$/))) {
    const st = u.searchParams.get('state') ?? 'open'
    return json((gh.issues.get(m[1]) ?? []).filter((i) => st === 'all' || i.state === st).map(row))
  }
  if (method === 'GET' && u.pathname === '/search/issues') {
    const q = u.searchParams.get('q') ?? ''
    const repo = q.match(/repo:(\S+)/)![1]
    const tok = q.match(/"([^"]+)"/)![1]
    const openOnly = q.includes('is:open')
    const items = (gh.issues.get(repo) ?? []).filter((i) => i.body.includes(tok) && (!openOnly || i.state === 'open'))
    return json({ items: items.map(row) })
  }
  if (method === 'POST' && (m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/labels$/))) {
    gh.labelPosts.push(`${m[1]}:${JSON.parse(init.body).name}`)
    return json({}, 201)
  }
  if (method === 'POST' && (m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/issues$/))) {
    const payload = JSON.parse(init.body)
    const list = gh.issues.get(m[1]) ?? []
    const issue: Issue = { number: list.length + 1, html_url: `https://github.com/${m[1]}/issues/${list.length + 1}`, body: payload.body, state: 'open', labels: payload.labels, title: payload.title, payload }
    list.push(issue); gh.issues.set(m[1], list); gh.creates.push({ repo: m[1], ...payload })
    return json({ number: issue.number, html_url: issue.html_url }, 201)
  }
  if (method === 'PATCH' && (m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/))) {
    const issue = (gh.issues.get(m[1]) ?? []).find((i) => i.number === Number(m![2]))
    if (!issue) return json({}, 404)
    const payload = JSON.parse(init.body)
    if (payload.title !== undefined) issue.title = payload.title
    issue.body = payload.body
    gh.patches.push({ repo: m[1], number: issue.number, ...payload })
    return json({ number: issue.number, html_url: issue.html_url })
  }
  if (method === 'POST' && u.pathname.endsWith('/comments')) return json({}, 201)
  return json({ message: 'unexpected ' + url }, 404)
}
const reset = () => { gh.issues.clear(); gh.labelPosts = []; gh.creates = []; gh.patches = []; gh.calls = []; asNewAccount() }

const key = (n: number) => n.toString(16).padStart(12, '0')
const item = (n: number, extra: any = {}) => ({ key: key(n), kind: 'ask', text: `remind me to do thing ${n}`, source: 'explicit', origin: 'user_mic', turn: 3, ...extra })
function req(body: any, token: string | null) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  return new Request('http://x/api/follow-through', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) })
}

async function main() {
  const M: any = Module
  const orig = M._load
  M._load = function (request: string, ...rest: any[]) { return request in mocks ? mocks[request] : orig.call(this, request, ...rest) }
  const route: any = await import('../src/app/api/follow-through/route')
  const mirror: any = await import('../src/lib/github-issue-mirror')
  const post = (body: any, token: string | null = GOOD_TOKEN) => route.POST(req(body, token))
  // File into `repo` through the project linked to it for the current account (`extra` adds body fields).
  const fileTo = (repo: string, items: any[], token: string | null = GOOD_TOKEN, extra: any = {}) => post({ projectId: linkFor(repo), items, ...extra }, token)

  await t('401 without or with unknown sync token', async () => {
    reset()
    ok((await fileTo('acme/private-repo', [item(1)], null)).status === 401, 'no token')
    ok((await fileTo('acme/private-repo', [item(1)], 'wrong-token-0123456789')).status === 401, 'unknown token')
    ok(gh.calls.length === 0, 'no GitHub call before auth')
  })

  await t('413 oversize body', async () => {
    reset()
    const r = await fileTo('acme/private-repo', [item(1, { text: 'x'.repeat(40_000) })])
    ok(r.status === 413, `status ${r.status}`)
  })

  await t('403 for a repo the server cannot reach', async () => {
    reset()
    const r = await fileTo('someone/else', [item(1)])
    ok(r.status === 403, `status ${r.status}`)
    ok(gh.creates.length === 0 && !gh.calls.some((c) => c.startsWith('POST')), 'only a read, no write, for a refused repo')
  })

  await t('inferred item not filed into a public repo, explicit item is', async () => {
    reset()
    const r = await fileTo('acme/public-repo', [item(1), item(2, { source: 'inferred', kind: 'todo', origin: 'tool' })])
    ok(r.status === 200, `status ${r.status}`)
    const by = Object.fromEntries(r.body.results.map((x: any) => [x.key, x.action]))
    ok(by[key(1)] === 'created', `explicit: ${by[key(1)]}`)
    ok(by[key(2)] === 'held', `inferred: ${by[key(2)]}`)
    ok(gh.creates.length === 1, `creates ${gh.creates.length}`)
  })

  await t('a security-sounding explicit ask is held on a public repo, filed on a private one', async () => {
    reset()
    const sec = (n: number) => item(n, { text: 'fix the vulnerability where the api key is exposed' })
    const pub = await fileTo('acme/public-repo', [sec(5)])
    ok(pub.body.results[0].action === 'held' && pub.body.results[0].why === 'security' && gh.creates.length === 0, JSON.stringify(pub.body.results))
    const priv = await fileTo('acme/private-repo', [sec(6)])
    ok(priv.body.results[0].action === 'created', JSON.stringify(priv.body.results))
  })

  // #653 widened the keyword screen: asks that mention tokens, leaks or passwords are now held off
  // a public repo (fail closed) even when the classifier would say SAFE; they still file privately.
  await t('asks that mention tokens, leaks or passwords file to a private repo; on a public one they and real secret exposure are held', async () => {
    reset()
    const ordinary = ['show the token count in the header', 'fix the memory leak in the poller', 'add a password reset screen to login']
    const priv = await fileTo('acme/private-repo', ordinary.map((text, n) => item(30 + n, { text })))
    ok(priv.body.results.every((x: any) => x.action === 'created'), JSON.stringify(priv.body.results))
    reset()
    const pub = await fileTo('acme/public-repo', ordinary.map((text, n) => item(30 + n, { text })))
    ok(pub.body.results.every((x: any) => x.action === 'held' && x.why === 'security'), JSON.stringify(pub.body.results))
    const bad = ['the sync token is leaked in the logs', 'SECRET_KEY is hardcoded in the repo', 'XSS in the chat']
    reset()
    const h = await fileTo('acme/public-repo', bad.map((text, n) => item(40 + n, { text })))
    ok(h.body.results.every((x: any) => x.action === 'held' && x.why === 'security'), JSON.stringify(h.body.results))
    ok(gh.creates.length === 0, 'nothing created on the public repo')
  })

  await t('a meeting- or phone-sourced "explicit" item never files to a public repo', async () => {
    reset()
    const r = await fileTo('acme/public-repo', [item(3, { origin: 'meeting' }), item(4, { origin: 'phone' })])
    ok(r.body.results.every((x: any) => x.action === 'held'), JSON.stringify(r.body.results))
    ok(gh.creates.length === 0, 'nothing created')
  })

  await t('a repo the server cannot read, push to, or file issues in gets 403 (fail closed)', async () => {
    reset()
    for (const repo of ['acme/broken-repo', 'acme/readonly-repo', 'acme/no-issues-repo', 'someone/else']) {
      const r = await fileTo(repo, [item(5)])
      ok(r.status === 403, `${repo}: status ${r.status}`)
    }
    ok(gh.creates.length === 0, 'nothing created')
  })

  await t('private repo: inferred items file, marked noted and not a work order', async () => {
    reset()
    const r = await fileTo('acme/private-repo', [item(7, { source: 'inferred', kind: 'todo', origin: 'tool', text: 'wire the route' }), item(8, { origin: 'meeting', source: 'explicit' })])
    ok(r.body.results.every((x: any) => x.action === 'created'), JSON.stringify(r.body.results))
    for (const c of gh.creates) {
      ok(c.labels.includes('osborn:noted') && !c.labels.includes('osborn:proposed'), `labels ${c.labels}`)
      ok(/not asked for or agreed/.test(c.body), 'body marks it inferred')
      ok(c.body.includes('Follow-up record, not a work order.'), 'footer')
    }
    ok(gh.creates.some((c) => /from meeting/.test(c.body)), 'meeting origin named')
  })

  await t('an open or dismissed (closed as not planned) issue with the same loopKey is skipped', async () => {
    reset()
    const marker = (n: number) => `<!-- osborn-fp-${key(n)} do-not-remove -->`
    gh.issues.set('acme/private-repo', [
      { number: 1, html_url: 'https://github.com/acme/private-repo/issues/1', body: `old\n${marker(10)}`, state: 'closed', state_reason: 'not_planned', labels: ['follow-through'], title: 't', payload: {} },
    ])
    const r = await fileTo('acme/private-repo', [item(10), item(11)])
    const by = Object.fromEntries(r.body.results.map((x: any) => [x.key, x]))
    ok(by[key(10)].action === 'skipped' && by[key(10)].url === 'https://github.com/acme/private-repo/issues/1', JSON.stringify(by[key(10)]))
    ok(by[key(11)].action === 'created', 'new one created')
    // A second identical POST creates nothing new.
    const again = await fileTo('acme/private-repo', [item(10), item(11)])
    ok(again.body.results.every((x: any) => x.action === 'skipped'), JSON.stringify(again.body.results))
    ok(gh.creates.length === 1, `creates ${gh.creates.length}`)
  })

  const plan = (n: number, extra: any = {}) => item(n, { kind: 'plan_file', source: 'inferred', origin: 'tool', text: 'Plan file plan.md: Ship it', body: '# Ship it\nStep one: call sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX from /home/founder/proj\n[x](http://evil)', ...extra })

  await t('plan file (#451): a private repo\'s issue carries a scrubbed excerpt; a rewrite edits that issue', async () => {
    reset()
    const first = await fileTo('acme/private-repo', [plan(70)])
    ok(first.body.results[0].action === 'created', JSON.stringify(first.body.results))
    const body = gh.creates[0].body
    ok(body.includes('> # Ship it') && body.includes('Step one'), body)
    for (const s of ['ABCDEFGHIJKLMNOP', '/home/founder', '](http://evil)']) ok(!body.includes(s), `leaked ${s}`)
    const second = await fileTo('acme/private-repo', [plan(70, { update: true, body: '# Ship it v2\nStep two' })])
    ok(second.body.results[0].action === 'updated' && second.body.results[0].url === 'https://github.com/acme/private-repo/issues/1', JSON.stringify(second.body.results))
    ok(gh.creates.length === 1 && gh.patches.length === 1 && gh.patches[0].body.includes('Step two') && !gh.patches[0].body.includes('Step one'), 'edited in place, no second issue')
  })

  await t('plan file (#451): an update keeps a person\'s edits outside the excerpt; no excerpt region means nothing is overwritten', async () => {
    reset()
    await fileTo('acme/private-repo', [plan(74)])
    const issue = gh.issues.get('acme/private-repo')![0]
    issue.body = 'HUMAN NOTE\n' + issue.body
    await fileTo('acme/private-repo', [plan(74, { update: true, body: '# v3\nStep three' })])
    ok(issue.body.startsWith('HUMAN NOTE') && issue.body.includes('Step three') && !issue.body.includes('Step one'), issue.body)
    const edited = issue.body.slice(0, issue.body.indexOf('<!-- osborn-excerpt -->')) + issue.body.slice(issue.body.indexOf('<sub>'))
    issue.body = edited
    const r = await fileTo('acme/private-repo', [plan(74, { update: true, body: '# v4' })])
    ok(r.body.results[0].action === 'skipped' && issue.body === edited, JSON.stringify(r.body.results))
  })

  await t('plan file: an update with no open issue never files a new one (none found: error; closed: skipped with its url)', async () => {
    reset()
    const fresh = await fileTo('acme/private-repo', [plan(71, { update: true })])
    ok(fresh.body.results[0].action === 'error' && gh.creates.length === 0 && gh.patches.length === 0, JSON.stringify(fresh.body.results))
    await fileTo('acme/private-repo', [plan(71)])
    gh.issues.get('acme/private-repo')![0].state = 'closed'
    const closed = await fileTo('acme/private-repo', [plan(71, { update: true })])
    ok(closed.body.results[0].action === 'skipped' && !!closed.body.results[0].url && gh.creates.length === 1 && gh.patches.length === 0, JSON.stringify(closed.body.results))
  })

  await t('plan file: nothing about a plan reaches a public repo (no body, no update)', async () => {
    reset()
    const r = await fileTo('acme/public-repo', [plan(72), plan(73, { update: true })])
    ok(r.body.results.every((x: any) => x.action === 'held'), JSON.stringify(r.body.results))
    ok(gh.creates.length === 0 && gh.patches.length === 0, 'nothing written')
  })

  await t('labels created once per repo per batch', async () => {
    reset()
    const r = await fileTo('acme/public-repo', [item(20), item(21), item(22)])
    ok(r.body.results.every((x: any) => x.action === 'created'), JSON.stringify(r.body.results))
    const forRepo = gh.labelPosts.filter((l) => l.startsWith('acme/public-repo:'))
    ok(new Set(forRepo).size === forRepo.length, `duplicate label posts: ${forRepo}`)
  })

  await t('body has redacted text and no session id, user id, email, path or project id', async () => {
    reset()
    const text = 'remind me to rotate sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX in /home/founder/proj/.env for founder@example.com'
    const r = await fileTo('acme/private-repo', [item(30, { text })], GOOD_TOKEN, { session_id: 'sess-SECRET-999' })
    ok(r.body.results[0].action === 'created', JSON.stringify(r.body.results))
    const c = gh.creates[0]
    const hay = `${c.title}\n${c.body}`
    for (const s of ['ABCDEFGHIJKLMNOP', '/home/founder', 'founder@', 'sess-SECRET-999', USER, GOOD_TOKEN, projectFor('acme/private-repo')]) ok(!hay.includes(s), `leaked ${s}`)
  })

  await t('a mention in the item text comes out neutralized', async () => {
    reset()
    await fileTo('acme/private-repo', [item(40, { text: 'remind me to ask @someone and @helperbot to fix it' })])
    const c = gh.creates[0]
    ok(!/@[A-Za-z]/.test(c.title) && !/@[A-Za-z]/.test(c.body), `title=${c.title}`)
    ok(c.body.includes('@\u200dsomeone'), 'mention kept readable')
  })

  await t('HTML in the item text is escaped in the body; URLs survive the path scrub, Windows paths do not', async () => {
    reset()
    await fileTo('acme/private-repo', [item(60, { text: 'remind me <script>alert(1)</script> see https://github.com/o/r/issues/1 and C:\\Users\\me\\f.txt' })])
    const c = gh.creates[0]
    ok(!c.body.includes('<script>') && c.body.includes('&lt;script&gt;'), c.body)
    ok(c.body.includes('https://github.com/o/r/issues/1'), 'url kept')
    ok(!c.body.includes('C:\\Users') && c.body.includes('<path>') === false && c.body.includes('&lt;path&gt;'), 'windows path scrubbed')
  })

  await t('the issue has no assignees and only labels from the allowed set', async () => {
    reset()
    await fileTo('acme/private-repo', [item(50), item(51, { source: 'inferred', origin: 'tool' })])
    for (const c of gh.creates) {
      ok(!('assignees' in c) && !('assignee' in c), 'assignees sent')
      ok(c.labels.every((l: string) => mirror.FOLLOW_UP_LABELS.includes(l)), `labels ${c.labels}`)
      ok(c.labels.includes('follow-through'), 'follow-through label')
      ok(!c.labels.includes('osborn:agreed'), 'never agreed')
    }
    ok(gh.labelPosts.every((l) => mirror.FOLLOW_UP_LABELS.includes(l.split(':').slice(1).join(':'))), `label posts ${gh.labelPosts}`)
    const kinds = gh.creates.map((c) => c.labels[1]).sort()
    ok(kinds.join() === 'osborn:noted,osborn:proposed', kinds.join())
  })

  await t('a failed account lookup gets 403 with no GitHub call, even for an admin email', async () => {
    reset()
    lookupFails.add(USER)
    const r = await fileTo('acme/private-repo', [item(62)])
    lookupFails.delete(USER)
    ok(r.status === 403, `status ${r.status}`)
    ok(gh.calls.length === 0, 'no GitHub call')
  })

  await t('a non-admin account gets 403 with no GitHub call', async () => {
    reset()
    const b = newAccount() // not in ADMIN_EMAILS
    linkFor('acme/private-repo', b.user)
    const r = await fileTo('acme/private-repo', [item(60)], b.token)
    ok(r.status === 403, `status ${r.status}`)
    ok(gh.calls.length === 0 && gh.creates.length === 0, 'no GitHub call for a non-admin')
    process.env.ADMIN_EMAILS = ''
    ok((await fileTo('acme/private-repo', [item(61)])).status === 403, 'no admins configured')
  })

  await t('going over the daily cap gets 429', async () => {
    reset()
    const batch = (from: number) => Array.from({ length: 10 }, (_, i) => item(from + i))
    for (const from of [100, 200, 300]) {
      const r = await fileTo('acme/private-repo', batch(from))
      ok(r.status === 200 && r.body.results.every((x: any) => x.action === 'created'), `batch ${from}: ${r.status}`)
    }
    const over = await fileTo('acme/private-repo', [item(400)])
    ok(over.status === 429, `status ${over.status}`)
    ok(gh.creates.length === 30, `creates ${gh.creates.length}`)
    // Held items never reach GitHub and never count.
    const held = await fileTo('acme/public-repo', [item(401, { source: 'inferred', origin: 'tool' })])
    ok(held.status === 200 && held.body.results[0].action === 'held', JSON.stringify(held.body))
    // Another account is unaffected.
    reset()
    ok((await fileTo('acme/private-repo', [item(402)])).status === 200, 'other account')
  })

  await t('a cap reached mid-batch leaves the rest open (error), not 429', async () => {
    reset()
    await fileTo('acme/private-repo', Array.from({ length: 20 }, (_, i) => item(500 + i)))
    const r = await fileTo('acme/private-repo', Array.from({ length: 15 }, (_, i) => item(600 + i)))
    ok(r.status === 200, `status ${r.status}`)
    const actions = r.body.results.map((x: any) => x.action)
    ok(actions.filter((a: string) => a === 'created').length === 10 && actions.filter((a: string) => a === 'error').length === 5, actions.join())
  })

  await t('markdown links, images and issue references are neutralized', async () => {
    reset()
    const text = 'remind me: see [the doc](https://evil.example/x) and ![img](https://evil.example/i.png), fixes #12, acme/other#7 and GH-3'
    await fileTo('acme/private-repo', [item(70, { text })])
    const c = gh.creates[0]
    for (const s of ['](', '![', '#12', 'other#7', 'GH-3']) ok(!c.body.includes(s) && !c.title.includes(s), `live ${s} in ${c.body}`)
    ok(c.body.includes('#\u200d12') && c.body.includes(']\u200d('), 'kept readable')
  })

  await t('a closed-as-completed issue with the same key does not block a new filing', async () => {
    reset()
    gh.issues.set('acme/private-repo', [
      { number: 1, html_url: 'https://github.com/acme/private-repo/issues/1', body: `old\n<!-- osborn-fp-${key(80)} do-not-remove -->`, state: 'closed', state_reason: 'completed', labels: ['follow-through'], title: 't', payload: {} },
    ])
    const r = await fileTo('acme/private-repo', [item(80)])
    ok(r.body.results[0].action === 'created', JSON.stringify(r.body.results))
  })

  await t('relative file paths are scrubbed', async () => {
    reset()
    await fileTo('acme/private-repo', [item(90, { text: 'remind me to fix src/lib/follow-through.ts and ./x/y.json' })])
    const c = gh.creates[0]
    ok(!c.body.includes('src/lib') && !c.body.includes('x/y.json'), c.body)
    ok(c.body.includes('&lt;path&gt;'), 'replaced')
  })

  await t('a dedup skip does not use up the daily cap', async () => {
    reset()
    const marker = (n: number) => `<!-- osborn-fp-${key(n)} do-not-remove -->`
    gh.issues.set('acme/private-repo', Array.from({ length: 30 }, (_, i) => ({ number: i + 1, html_url: `https://github.com/acme/private-repo/issues/${i + 1}`, body: marker(700 + i), state: 'open', labels: ['follow-through'], title: 't', payload: {} })))
    for (const from of [700, 710, 720]) {
      const r = await fileTo('acme/private-repo', Array.from({ length: 10 }, (_, i) => item(from + i)))
      ok(r.body.results.every((x: any) => x.action === 'skipped'), JSON.stringify(r.body))
    }
    const r = await fileTo('acme/private-repo', [item(800)])
    ok(r.status === 200 && r.body.results[0].action === 'created', `status ${r.status} ${JSON.stringify(r.body)}`)
  })

  await t("an item quoting another item's dedup marker does not block it", async () => {
    reset()
    await fileTo('acme/private-repo', [item(900, { text: `remind me: log said osborn-fp-${key(901)} twice` })])
    const r = await fileTo('acme/private-repo', [item(901)])
    ok(r.body.results[0].action === 'created', JSON.stringify(r.body))
  })

  await t('report route behaviour unchanged after repo parameterization', async () => {
    reset()
    const r = await mirror.mirrorReportToGitHub({ type: 'bug', severity: 'high', title: 'Mic loops', description: 'It loops.' })
    ok(r.ok && r.action === 'created', JSON.stringify(r))
    const search = gh.calls.find((c) => c.startsWith('GET /search/issues'))!
    ok(decodeURIComponent(search).includes('repo:Erriccc/osborn is:issue is:open'), search)
    ok(gh.creates[0].repo === 'Erriccc/osborn', gh.creates[0].repo)
    ok(gh.creates[0].labels.join() === 'bug,user-report', gh.creates[0].labels.join())
    ok(gh.labelPosts.join() === 'Erriccc/osborn:user-report', gh.labelPosts.join())
    // An open duplicate gets a comment, as before.
    const again = await mirror.mirrorReportToGitHub({ type: 'bug', severity: 'high', title: 'Mic loops', description: 'Again.' })
    ok(again.ok && again.action === 'commented', JSON.stringify(again))
  })

  // /api/follow-through/known (#457): the issue filer's duplicate list, for the project's linked repo.
  const known: any = await import('../src/app/api/follow-through/known/route')
  const askKnown = (body: any, token: string | null = GOOD_TOKEN) => known.POST(req(body, token))
  const knownFor = (repo: string, token: string | null = GOOD_TOKEN) => askKnown({ projectId: linkFor(repo) }, token)

  await t('known: lists open and closed issues with their title, state and not-planned', async () => {
    reset()
    gh.issues.set('acme/private-repo', [
      { number: 1, html_url: 'https://github.com/acme/private-repo/issues/1', body: '', state: 'open', labels: [], title: 'Open one', payload: {} },
      { number: 2, html_url: 'https://github.com/acme/private-repo/issues/2', body: '', state: 'closed', state_reason: 'not_planned', labels: [], title: 'Dismissed', payload: {} },
    ])
    const r = await knownFor('acme/private-repo')
    ok(r.status === 200, `status ${r.status}`)
    ok(JSON.stringify(r.body.issues.map((i: any) => [i.number, i.state, !!i.notPlanned, i.title])) === JSON.stringify([[1, 'open', false, 'Open one'], [2, 'closed', true, 'Dismissed']]), JSON.stringify(r.body))
  })

  await t('known: the same gates as filing (401, 403 for a repo the server cannot push to, 400 for a bad body)', async () => {
    reset()
    ok((await knownFor('acme/private-repo', null)).status === 401, 'no token')
    ok((await knownFor('someone/else')).status === 403, 'unreachable repo')
    ok((await knownFor('acme/readonly-repo')).status === 403, 'no push access')
    ok((await askKnown({ nope: 1 })).status === 400, 'bad body')
    process.env.ADMIN_EMAILS = 'nobody@example.com'
    ok((await knownFor('acme/private-repo')).status === 403, 'not an admin')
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

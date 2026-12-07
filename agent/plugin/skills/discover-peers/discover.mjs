#!/usr/bin/env node
// Read-only GitHub discovery for the discover-peers skill (#967).
// node discover.mjs <themes.json> [--optout <file>] [--self owner/name] [--since YYYY-MM-DD] [--per 8]
// themes.json: [{ "theme": "...", "queries": ["phrase", ...] }]. Prints JSON: matches grouped by theme.
// Only GET requests to api.github.com; output fields are a fixed whitelist (no emails, no score, no rank).
import { readFileSync } from 'node:fs'

const API = 'https://api.github.com'

/** One login per line; '#' starts a comment. Names compare lowercase, with or without a leading @. */
export function parseOptOut(text) {
  return new Set(String(text).split('\n').map((l) => l.replace(/#.*/, '').trim().replace(/^@/, '').toLowerCase()).filter(Boolean))
}

/** The only network call: GET on api.github.com. Anything else throws, so nothing is ever posted or contacted. */
export async function ghGet(path, f = fetch, token = process.env.GITHUB_TOKEN) {
  const url = new URL(path, API)
  if (url.origin !== API) throw new Error(`refused: ${url.origin}`)
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'discover-peers' }
  if (token) headers.authorization = `Bearer ${token}`
  const res = await f(url, { method: 'GET', headers })
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${url.pathname}`)
  return res.json()
}

/** Whitelisted evidence for a repository: what it is and what is happening, never an email or a score. */
export function repoMatch(r) {
  return {
    kind: 'project',
    person: r.owner?.login,
    personUrl: r.owner?.html_url,
    title: r.full_name,
    url: r.html_url,
    about: r.description ?? '',
    evidence: { lastPush: r.pushed_at, stars: r.stargazers_count, forks: r.forks_count, openIssues: r.open_issues_count, license: r.license?.spdx_id ?? null },
  }
}

/** Whitelisted evidence for a PR or issue: the author and what they opened. */
export function threadMatch(i) {
  return {
    kind: i.pull_request ? 'pull-request' : 'issue',
    person: i.user?.login,
    personUrl: i.user?.html_url,
    title: i.title,
    url: i.html_url,
    about: (i.repository_url ?? '').replace(`${API}/repos/`, ''),
    evidence: { updated: i.updated_at, comments: i.comments, state: i.state },
  }
}

const isBot = (login = '', type) => type === 'Bot' || /\[bot\]$/i.test(login)

export async function discover(themes, { optOut = new Set(), self = '', since = '', per = 8, get = ghGet } = {}) {
  const seen = new Set()
  const groups = []
  for (const t of themes) {
    const matches = []
    for (const q of t.queries) {
      const date = since ? ` pushed:>=${since}` : ''
      const repos = await get(`/search/repositories?q=${encodeURIComponent(q + date)}&per_page=${per}`)
      const threads = await get(`/search/issues?q=${encodeURIComponent(q + (since ? ` updated:>=${since}` : ''))}&per_page=${per}`)
      for (const m of [...(repos.items ?? []).map(repoMatch), ...(threads.items ?? []).map(threadMatch)]) {
        const login = (m.person ?? '').toLowerCase()
        if (!login || optOut.has(login) || isBot(m.person)) continue
        if (self && (m.title.toLowerCase() === self.toLowerCase() || m.about.toLowerCase() === self.toLowerCase())) continue
        if (seen.has(m.url)) continue
        seen.add(m.url)
        matches.push({ ...m, foundBy: q })
      }
    }
    // Alphabetical, not ranked: nothing here orders people by activity or popularity.
    matches.sort((a, b) => a.title.localeCompare(b.title))
    groups.push({ theme: t.theme, matches })
  }
  return { note: 'Grouped by topical similarity, sorted by name. Evidence is shown, not scored. Contact is human-sent only.', groups }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [file, ...rest] = process.argv.slice(2)
  const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined }
  if (!file) { console.error('usage: discover.mjs <themes.json> [--optout file] [--self owner/name] [--since YYYY-MM-DD] [--per n]'); process.exit(2) }
  const optFile = opt('--optout')
  const out = await discover(JSON.parse(readFileSync(file, 'utf8')), {
    optOut: optFile ? parseOptOut(readFileSync(optFile, 'utf8')) : new Set(),
    self: opt('--self') ?? '',
    since: opt('--since') ?? '',
    per: Number(opt('--per') ?? 8),
  })
  console.log(JSON.stringify(out, null, 2))
}

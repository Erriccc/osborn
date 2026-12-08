// Peer discovery (#967): read-only GitHub search for people and projects on the same problems.
// Output is a fixed whitelist of fields (no emails, no score, no rank), grouped by theme, sorted by name.
// The GitHub reader is makeGh (api.github.com only, GET only); nothing here posts or contacts anyone.
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadOptOut } from './digest-edition.js'
import { osbornHomeDir } from './lib/safe-artifact-path.js'
import { type GhGet, makeGh, RateLimited } from './repo-match.js'

export interface Theme { theme: string; queries: string[] }
export interface PeerMatch { kind: 'project' | 'pull-request' | 'issue'; person: string; type?: string; personUrl?: string; title: string; url: string; about: string; evidence: Record<string, unknown>; foundBy: string }

const API = 'https://api.github.com'

/** The logins to leave out: this skill's file and the digest's file together, so one request covers both. */
export function readPeerOptOut(file = join(osbornHomeDir(), 'discovery-optout.txt')): Set<string> {
  try { return new Set([...loadOptOut(), ...loadOptOut(file)]) } catch { return new Set() }
}

export function repoMatch(r: any): Omit<PeerMatch, 'foundBy'> {
  return {
    kind: 'project', person: r.owner?.login, type: r.owner?.type, personUrl: r.owner?.html_url, title: r.full_name, url: r.html_url, about: r.description ?? '',
    evidence: { lastPush: r.pushed_at, stars: r.stargazers_count, forks: r.forks_count, openIssues: r.open_issues_count, license: r.license?.spdx_id ?? null },
  }
}

export function threadMatch(i: any): Omit<PeerMatch, 'foundBy'> {
  return {
    kind: i.pull_request ? 'pull-request' : 'issue', person: i.user?.login, type: i.user?.type, personUrl: i.user?.html_url, title: i.title, url: i.html_url,
    about: (i.repository_url ?? '').replace(`${API}/repos/`, ''), evidence: { updated: i.updated_at, comments: i.comments, state: i.state },
  }
}

const isBot = (login = '', type?: string) => type === 'Bot' || /\[bot\]$/i.test(login)
// GitHub search allows 30 requests a minute with a token and 10 without; stay under the token limit.
const PACE_MS = 2100

export async function discoverPeers(themes: Theme[], opts: { optOut?: Set<string>; self?: string; since?: string; per?: number; gh?: GhGet; sleep?: (ms: number) => Promise<void> } = {}) {
  const { optOut = new Set<string>(), self = '', since = '', per = 8, gh = makeGh(), sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) } = opts
  const seen = new Set<string>()
  const notes: string[] = []
  const groups: { theme: string; matches: PeerMatch[] }[] = []
  let limited = false
  let calls = 0
  const search = async (path: string) => { if (calls++) await sleep(PACE_MS); return (await gh(path))?.items ?? [] }
  for (const t of themes) {
    const matches: PeerMatch[] = []
    for (const q of t.queries) {
      if (limited) break
      try {
        const repos = await search(`/search/repositories?q=${encodeURIComponent(q + (since ? ` pushed:>=${since}` : ''))}&per_page=${per}`)
        const threads = await search(`/search/issues?q=${encodeURIComponent(`${q} is:issue` + (since ? ` updated:>=${since}` : ''))}&per_page=${per}`)
        const prs = await search(`/search/issues?q=${encodeURIComponent(`${q} is:pr` + (since ? ` updated:>=${since}` : ''))}&per_page=${per}`)
        for (const m of [...repos.map(repoMatch), ...threads.map(threadMatch), ...prs.map(threadMatch)]) {
          const login = (m.person ?? '').toLowerCase()
          const owner = (m.kind === 'project' ? m.title : m.about).split('/')[0].toLowerCase()
          if (!login || optOut.has(login) || optOut.has(owner) || isBot(m.person, m.type)) continue
          if (self && [m.title, m.about].some((s) => s.toLowerCase() === self.toLowerCase())) continue
          if (seen.has(m.url)) continue
          seen.add(m.url)
          matches.push({ ...m, foundBy: q })
        }
      } catch (e) {
        if (!(e instanceof RateLimited)) throw e
        limited = true
        notes.push(`${(e as Error).message}: results so far are kept, later queries were skipped.`)
      }
    }
    matches.sort((a, b) => a.title.localeCompare(b.title))
    groups.push({ theme: t.theme, matches })
  }
  return { note: 'Grouped by topical similarity, sorted by name. Evidence is shown, not scored. Contact is human-sent only.', notes, groups }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, ...rest] = process.argv.slice(2)
  const opt = (name: string) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined }
  if (!file) { console.error('usage: discover-peers.ts <themes.json | -> [--optout file] [--self owner/name] [--since YYYY-MM-DD] [--per n]'); process.exit(2) }
  const themes = JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf8'))
  const optFile = opt('--optout')
  console.log(JSON.stringify(await discoverPeers(themes, { optOut: optFile ? readPeerOptOut(optFile) : readPeerOptOut(), self: opt('--self') ?? '', since: opt('--since') ?? '', per: Number(opt('--per')) || 8 }), null, 2))
}

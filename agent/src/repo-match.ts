// Matching (#564, slice 2 of #562): given a stream's topic (and stack), rank open-source repos
// that are maintained actively and consistently, so an audience's work lands and gets merged.
// Public GitHub data only, read-only. Every score is a list of named parts, each with the number
// it came from and a link, so the streamer can say why. Nothing is proposed for outside
// contributions to a repo that said no (or is archived, a fork, or quiet for 90 days).
// Topic match reuses the store catalog's minisearch term rules (`processTerm`).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import MiniSearch from 'minisearch'
import { processTerm } from './store-catalog.js'

const DAY = 86_400_000
export const WINDOW_DAYS = 90
export const MIN_RESULTS = 5
const FACTS_TTL_MS = 6 * 3600_000
const ENRICH_MAX = 16  // repos read in full per request: each costs ~8 API calls

/** One GitHub read: parsed JSON, or the raw text with `raw`; null when it does not exist. Throws RateLimited at the limit. */
export type GhGet = (path: string, raw?: boolean) => Promise<any | null>
export class RateLimited extends Error { constructor() { super('GitHub rate limit reached') } }

export interface RepoFacts {
  fullName: string
  url: string
  description: string
  topics: string[]
  language: string
  stars: number
  archived: boolean
  fork: boolean
  hasIssues: boolean
  pushedAt: string
  /** Hours from opening to the first comment by someone else, for external issues and PRs opened in the window (a sample). */
  responseHours: number[]
  responseSampled: number
  externalPrsClosed: number
  externalPrsMerged: number
  mergeHours: number[]
  commits: number
  releases: number
  /** Distinct people who committed (a merge by the web UI counts the author's committer, not "web-flow"). */
  committers: number
  files: { contributing: boolean; issueTemplates: boolean; agentsFile: string | null; devSetup: boolean; ci: boolean }
  labels: { goodFirst: string | null; helpWanted: string | null }
  /** 'out' = a notice or opt-out file says no; 'in' = an opt-in file or label. Evidence is the quoted line or file. */
  stance: { kind: 'in' | 'out' | null; evidence: string }
  fetchedAt: number
}

export interface Part { signal: string; value: string; points: number; max: number; link: string }
export interface Match {
  repo: string
  url: string
  description: string
  language: string
  optIn: boolean
  score: number
  parts: Part[]
}
export interface MatchResult {
  topic: string
  matches: Match[]
  /** Candidates dropped and why, so "why is X missing" has an answer. */
  excluded: { repo: string; reason: string }[]
  notes: string[]
}

/** A repo's help-wanted label, whatever it is called ("help wanted", "help-wanted", "status: help wanted"). */
export const HELP_WANTED = /help[- ]wanted/i

// ── Exclusions ───────────────────────────────────────────────────────────────

const NO_OUTSIDE = [
  /\bnot\s+(?:currently\s+)?(?:accept|taking|open to|looking for|seeking)\w*\s+(?:any\s+)?(?:outside|external|third[- ]party|unsolicited)\s+(?:contributions?|pull requests?|PRs?|patches)/i,
  /\b(?:no|do not (?:accept|want|submit))\s+(?:outside|external|unsolicited)\s+(?:contributions?|pull requests?|PRs?)/i,
  /\b(?:contributions?|pull requests?|PRs?)\s+(?:from\s+(?:outside|external)\w*\s+)?(?:are|is)\s+(?:not|no longer)\s+(?:accepted|welcome|being accepted)/i,
  /\bwe\s+(?:are\s+)?(?:not|no longer)\s+(?:accept|taking|reviewing)\w*\s+(?:any\s+)?(?:contributions?|pull requests?|PRs?)/i,
  /\b(?:ai|llm|agent)[- ](?:generated|assisted)\s+(?:contributions?|pull requests?|PRs?|code)\s+(?:are|will be)\s+(?:not accepted|rejected|closed)/i,
  /\bno\s+(?:ai|llm)[- ]generated\s+(?:contributions?|pull requests?|PRs?|code)/i,
]

/** The first line of a README or contributing guide that says outside contributions are not wanted. */
export function noOutsideNotice(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    if (NO_OUTSIDE.some((re) => re.test(line))) return line.trim().slice(0, 200)
  }
  return null
}

/** Why a repo is never proposed, or null. The stance file or label outranks the activity floor only for opt-in, never over a no. */
export function exclusion(f: RepoFacts, now: number): string | null {
  if (f.stance.kind === 'out') return `says no to outside contributions: ${f.stance.evidence}`
  if (f.archived) return 'archived'
  if (f.fork) return 'a fork'
  if (!f.hasIssues) return 'issues are off'
  const idle = (now - Date.parse(f.pushedAt)) / DAY
  if (!(idle <= WINDOW_DAYS) || f.commits === 0) return `no activity in ${WINDOW_DAYS} days`
  return null
}

// ── Scoring ──────────────────────────────────────────────────────────────────

const median = (xs: number[]): number | null => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const clamp01 = (n: number) => Math.max(0, Math.min(1, n))
const hours = (h: number) => (h < 48 ? `${Math.round(h * 10) / 10} h` : `${Math.round(h / 24)} d`)

/** Maintainer-health parts, 100 points in all (topic fit is added by the caller). No part hides inside another. */
export function healthParts(f: RepoFacts): Part[] {
  const base = f.url
  const parts: Part[] = []
  const add = (signal: string, value: string, frac: number, max: number, link: string) =>
    parts.push({ signal, value, points: Math.round(clamp01(frac) * max * 10) / 10, max, link })

  const resp = median(f.responseHours)
  add('First response', resp == null ? 'no external issues or PRs in the window' : `median ${hours(resp)} over ${f.responseHours.length} of ${f.responseSampled} sampled`,
    resp == null ? 0 : 1 - resp / (7 * 24), 25, `${base}/issues?q=is%3Aissue+created%3A%3E${new Date(Date.now() - WINDOW_DAYS * DAY).toISOString().slice(0, 10)}`)

  const closed = f.externalPrsClosed
  const rate = closed ? f.externalPrsMerged / closed : 0
  const mm = median(f.mergeHours)
  add('External PRs merged', closed ? `${f.externalPrsMerged} of ${closed} closed (${Math.round(rate * 100)}%)${mm == null ? '' : `, median ${hours(mm)} to merge`}` : 'no closed external PRs in the window',
    closed ? rate * 0.7 + (mm == null ? 0 : clamp01(1 - mm / (14 * 24)) * 0.3) : 0, 25, `${base}/pulls?q=is%3Apr+is%3Aclosed`)

  add('Commits', `${f.commits}${f.commits >= 100 ? '+' : ''} in ${WINDOW_DAYS} days, ${f.releases} release${f.releases === 1 ? '' : 's'}`,
    clamp01(f.commits / 30) * 0.7 + (f.releases > 0 ? 0.3 : 0), 15, `${base}/commits`)
  add('People who merge', `${f.committers} distinct committer${f.committers === 1 ? '' : 's'}`, (f.committers - 1) / 4, 10, `${base}/graphs/contributors`)

  const x = f.files
  const onboard = [x.contributing, x.issueTemplates, !!f.labels.goodFirst || !!f.labels.helpWanted, x.ci]
  add('Onboarding', [x.contributing && 'contributing guide', x.issueTemplates && 'issue templates', f.labels.goodFirst && `label "${f.labels.goodFirst}"`, f.labels.helpWanted && `label "${f.labels.helpWanted}"`, x.ci && 'CI workflows (a fork-PR run is not checked)']
    .filter(Boolean).join(', ') || 'none found', onboard.filter(Boolean).length / 4, 15, `${base}/tree/HEAD`)
  add('Agent-friendly', [x.agentsFile && x.agentsFile, x.devSetup && 'dev setup file'].filter(Boolean).join(', ') || 'no AGENTS.md, CLAUDE.md or dev setup file',
    (x.agentsFile ? 0.7 : 0) + (x.devSetup ? 0.3 : 0), 10, `${base}/tree/HEAD`)
  return parts
}

/** Ranks facts against the topic text. Excluded repos are returned separately, never scored. */
export function rank(topic: string, stack: string, facts: RepoFacts[], now = Date.now()): { matches: Match[]; excluded: { repo: string; reason: string }[] } {
  const excluded: { repo: string; reason: string }[] = []
  const live: RepoFacts[] = []
  for (const f of facts) {
    const why = exclusion(f, now)
    if (why) excluded.push({ repo: f.fullName, reason: why })
    else live.push(f)
  }
  if (!live.length) return { matches: [], excluded }
  const ms = new MiniSearch<RepoFacts & { id: string; text: string }>({
    fields: ['name', 'text'], storeFields: ['id'], processTerm,
    searchOptions: { boost: { name: 3 }, prefix: true, combineWith: 'OR' },
  })
  ms.addAll(live.map((f) => ({ ...f, id: f.fullName, name: f.fullName.replace(/[-_/]/g, ' '), text: `${f.description} ${f.topics.join(' ')} ${f.language}` })))
  const hits = ms.search(`${topic} ${stack}`.replace(/[-_/]/g, ' '))
  const top = hits[0]?.score || 1
  const fit = new Map(hits.map((h) => [h.id as string, h.score / top]))
  const matches = live.map((f): Match => {
    const parts = healthParts(f)
    const q = fit.get(f.fullName) ?? 0
    parts.push({ signal: 'Topic fit', value: q ? `matches "${topic}${stack ? ` ${stack}` : ''}" in its name, description or topics` : 'no match in its name, description or topics', points: Math.round(q * 20 * 10) / 10, max: 20, link: f.url })
    const optIn = f.stance.kind === 'in'
    if (optIn) parts.push({ signal: 'Maintainers opted in', value: f.stance.evidence, points: 0, max: 0, link: f.url })
    const score = Math.round(parts.reduce((s, p) => s + p.points, 0) * 10) / 10
    return { repo: f.fullName, url: f.url, description: f.description, language: f.language, optIn, score, parts }
  })
  // An explicit opt-in outranks everything; ties by name keep the order stable.
  matches.sort((a, b) => Number(b.optIn) - Number(a.optIn) || b.score - a.score || a.repo.localeCompare(b.repo))
  return { matches, excluded }
}

// ── GitHub reads ─────────────────────────────────────────────────────────────

const OUTSIDER = new Set(['NONE', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', 'CONTRIBUTOR'])
const AGENT_FILES = ['AGENTS.md', 'CLAUDE.md', '.cursorrules', 'GEMINI.md', '.github/copilot-instructions.md']
const OPT_FILES = ['.osborn/contributions.yml', '.github/osborn-contributions.yml']
const OPT_LABEL = /^osborn[:/ -]?(?:ok|open|opt[- ]?in|welcome)$/i
const OPT_OUT_LABEL = /^osborn[:/ -]?(?:no|opt[- ]?out|closed)$/i

/**
 * The GitHub reader. With `conditional`, each path's ETag and body are kept and sent back as
 * If-None-Match (a 304 costs no rate limit and returns the kept body), and a 202 (stats still being
 * computed) is retried up to `retry202` times, then read as null.
 */
export function makeGh(token = process.env.GITHUB_TOKEN, fetchImpl: typeof fetch = fetch, opts: { conditional?: boolean; retry202?: number; sleep?: (ms: number) => Promise<void> } = {}): GhGet {
  const kept = new Map<string, { etag: string; body: any }>()
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  return async (path, raw) => {
    const key = `${raw ? 'raw' : 'json'} ${path}`
    for (let attempt = 0; ; attempt++) {
      const prior = opts.conditional ? kept.get(key) : undefined
      const res = await fetchImpl(`https://api.github.com${path}`, {
        headers: { 'User-Agent': 'osborn-match', Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(prior ? { 'If-None-Match': prior.etag } : {}) },
        signal: AbortSignal.timeout(15000),
      })
      if (res.status === 304 && prior) return prior.body
      if (res.status === 202 && attempt < (opts.retry202 ?? 0)) { await sleep(1000 * 2 ** attempt); continue }
      if (res.status === 202) return null
      if (res.status === 404 || res.status === 451) return null
      if (res.status === 403 || res.status === 429) {
        if (res.headers.get('x-ratelimit-remaining') === '0' || res.status === 429) throw new RateLimited()
        return null
      }
      if (!res.ok) throw new Error(`GitHub ${res.status} for ${path.split('?')[0]}`)
      const body = raw ? await res.text() : await res.json()
      const etag = res.headers.get('etag')
      if (opts.conditional && etag) kept.set(key, { etag, body })
      return body
    }
  }
}

/** The stance a repo states in a file or label: opt-out always wins over opt-in. */
function stanceOf(optFile: string | null, labels: string[], texts: string[]): RepoFacts['stance'] {
  const allow = optFile == null ? null : /^\s*(?:allow|open|accept)\w*\s*:\s*(true|yes|false|no)\b/im.exec(optFile)
  const fileNo = !!allow && /^(false|no)$/i.test(allow[1])
  if (fileNo) return { kind: 'out', evidence: 'its contributions file says allow: false' }
  const out = labels.find((l) => OPT_OUT_LABEL.test(l))
  if (out) return { kind: 'out', evidence: `label "${out}"` }
  for (const t of texts) { const n = noOutsideNotice(t); if (n) return { kind: 'out', evidence: `"${n}"` } }
  if (allow) return { kind: 'in', evidence: 'its contributions file says allow: true' }
  const inn = labels.find((l) => OPT_LABEL.test(l))
  return inn ? { kind: 'in', evidence: `label "${inn}"` } : { kind: null, evidence: '' }
}

/** Reads one repo's signals. `item` is the search result for it (already holds the cheap fields). */
export async function readFacts(gh: GhGet, item: any, now = Date.now()): Promise<RepoFacts> {
  const repo: string = item.full_name
  const since = new Date(now - WINDOW_DAYS * DAY).toISOString()
  const [issues, pulls, commits, releases, root, github, labelList, readme, contributing, optFile] = await Promise.all([
    gh(`/repos/${repo}/issues?state=all&since=${since}&per_page=100&sort=created&direction=desc`),
    gh(`/repos/${repo}/pulls?state=closed&per_page=100&sort=updated&direction=desc`),
    gh(`/repos/${repo}/commits?since=${since}&per_page=100`),
    gh(`/repos/${repo}/releases?per_page=30`),
    gh(`/repos/${repo}/contents/`),
    gh(`/repos/${repo}/contents/.github`),
    gh(`/repos/${repo}/labels?per_page=100`),
    gh(`/repos/${repo}/readme`, true),
    gh(`/repos/${repo}/contents/CONTRIBUTING.md`, true),
    (async () => { for (const p of OPT_FILES) { const t = await gh(`/repos/${repo}/contents/${p}`, true); if (t != null) return t as string } return null })(),
  ])
  const names = new Set<string>([...(Array.isArray(root) ? root : []), ...(Array.isArray(github) ? github.map((e: any) => ({ ...e, name: `.github/${e.name}` })) : [])].map((e: any) => e.name))
  const has = (n: string) => names.has(n)
  const created = (x: any) => Date.parse(x.created_at)
  const inWindow = (x: any) => created(x) >= now - WINDOW_DAYS * DAY

  // First responses: a sample of external items, read through their first comment by someone else.
  const external = (Array.isArray(issues) ? issues : []).filter((i: any) => OUTSIDER.has(i.author_association) && i.user?.type !== 'Bot' && inWindow(i))
  const sample = external.slice(0, 12)
  const responseHours: number[] = []
  await Promise.all(sample.map(async (i: any) => {
    const cs = i.comments > 0 ? await gh(`/repos/${repo}/issues/${i.number}/comments?per_page=10`) : []
    const first = (Array.isArray(cs) ? cs : []).find((c: any) => c.user?.login !== i.user?.login && c.user?.type !== 'Bot')
    if (first) responseHours.push((Date.parse(first.created_at) - created(i)) / 3_600_000)
  }))

  const prs = (Array.isArray(pulls) ? pulls : []).filter((p: any) => OUTSIDER.has(p.author_association) && p.user?.type !== 'Bot' && Date.parse(p.closed_at || 0) >= now - WINDOW_DAYS * DAY)
  const merged = prs.filter((p: any) => p.merged_at)
  const labels: string[] = (Array.isArray(labelList) ? labelList : []).map((l: any) => String(l.name))
  const committers = new Set((Array.isArray(commits) ? commits : []).map((c: any) => c.committer?.login && c.committer.login !== 'web-flow' ? c.committer.login : c.author?.login).filter(Boolean))
  const agentsFile = AGENT_FILES.find(has) ?? null

  return {
    fullName: repo, url: item.html_url || `https://github.com/${repo}`, description: item.description || '', topics: item.topics || [],
    language: item.language || '', stars: item.stargazers_count || 0, archived: !!item.archived, fork: !!item.fork, hasIssues: item.has_issues !== false,
    pushedAt: item.pushed_at || '', responseHours, responseSampled: sample.length,
    externalPrsClosed: prs.length, externalPrsMerged: merged.length,
    mergeHours: merged.map((p: any) => (Date.parse(p.merged_at) - Date.parse(p.created_at)) / 3_600_000),
    commits: Array.isArray(commits) ? commits.length : 0,
    releases: (Array.isArray(releases) ? releases : []).filter((r: any) => Date.parse(r.published_at || r.created_at) >= now - WINDOW_DAYS * DAY).length,
    committers: committers.size,
    files: {
      contributing: has('CONTRIBUTING.md') || has('.github/CONTRIBUTING.md'),
      issueTemplates: has('.github/ISSUE_TEMPLATE') || has('.github/ISSUE_TEMPLATE.md'),
      agentsFile, devSetup: has('.devcontainer') || has('devcontainer.json') || has('.devcontainer.json') || has('flake.nix') || has('docker-compose.yml') || has('Makefile'),
      ci: has('.github/workflows'),
    },
    labels: { goodFirst: labels.find((l) => /good[- ]first[- ](?:issue|bug)|beginner|starter/i.test(l)) ?? null, helpWanted: labels.find((l) => HELP_WANTED.test(l)) ?? null },
    stance: stanceOf(optFile, labels, [readme, contributing].filter((t): t is string => typeof t === 'string').map((t) => t.slice(0, 40_000))),
    fetchedAt: now,
  }
}

// ── Cache and entry point ────────────────────────────────────────────────────

const cacheDir = (dir?: string) => dir ?? join(process.env.OSBORN_HOME || join(homedir(), '.osborn'), 'match-cache')
const cacheFile = (dir: string, repo: string) => join(dir, createHash('sha1').update(repo.toLowerCase()).digest('hex') + '.json')

function readCached(dir: string, repo: string, now: number): RepoFacts | null {
  try {
    const f = JSON.parse(readFileSync(cacheFile(dir, repo), 'utf8')) as RepoFacts
    return f.fullName === repo && now - f.fetchedAt < FACTS_TTL_MS ? f : null
  } catch { return null }
}
function writeCached(dir: string, f: RepoFacts) {
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const file = cacheFile(dir, f.fullName)
    writeFileSync(file + '.tmp', JSON.stringify(f)); renameSync(file + '.tmp', file)
  } catch { /* a missing cache only costs a re-read */ }
}

const SEARCH_WORDS = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#.\s-]/g, ' ').split(/\s+/).map(processTerm).filter((w): w is string => !!w).slice(0, 6)

/** Ranked repos for a topic (and optional stack): at least MIN_RESULTS when enough qualify. */
export async function matchRepos(topic: string, opts: { stack?: string; limit?: number; gh?: GhGet; dir?: string; now?: number } = {}): Promise<MatchResult> {
  const now = opts.now ?? Date.now()
  const gh = opts.gh ?? makeGh()
  const dir = cacheDir(opts.dir)
  const stack = (opts.stack || '').trim()
  const words = SEARCH_WORDS(`${topic} ${stack}`)
  const notes: string[] = []
  if (!words.length) return { topic, matches: [], excluded: [], notes: ['Give a topic of at least one specific word.'] }

  const pushed = new Date(now - WINDOW_DAYS * DAY).toISOString().slice(0, 10)
  const q = (terms: string) => `/search/repositories?q=${encodeURIComponent(`${terms} in:name,description,topics archived:false fork:false pushed:>=${pushed}`)}&sort=updated&per_page=40`
  const seen = new Map<string, any>()
  try {
    for (const terms of [words.join(' '), ...(stack ? [SEARCH_WORDS(topic).join(' ')] : []), words.slice(0, 2).join(' ')]) {
      if (!terms.trim()) continue
      for (const it of (await gh(q(terms)))?.items || []) if (!seen.has(it.full_name)) seen.set(it.full_name, it)
      if (seen.size >= ENRICH_MAX * 2) break
    }
  } catch (e) {
    if (!(e instanceof RateLimited)) throw e
    notes.push('GitHub rate limit reached while searching; set GITHUB_TOKEN for more.')
  }
  // Read the most promising first: the search's own topic words and stars decide the order of reads, not the final rank.
  const pool = [...seen.values()].sort((a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0))
  const facts: RepoFacts[] = []
  let limited = false
  for (const item of pool) {
    if (facts.length >= ENRICH_MAX) break
    const hit = readCached(dir, item.full_name, now)
    if (hit) { facts.push(hit); continue }
    if (limited) continue
    try { const f = await readFacts(gh, item, now); writeCached(dir, f); facts.push(f) } catch (e) {
      if (e instanceof RateLimited) { limited = true; notes.push('GitHub rate limit reached; results are partial. Set GITHUB_TOKEN for more.') } else notes.push(`${item.full_name}: ${(e as Error).message}`)
    }
  }
  const { matches, excluded } = rank(topic, stack, facts, now)
  if (matches.length < MIN_RESULTS && !limited) notes.push(`Only ${matches.length} qualified repo${matches.length === 1 ? '' : 's'} for this topic; try a broader topic or a different stack.`)
  return { topic, matches: matches.slice(0, opts.limit ?? 10), excluded, notes }
}

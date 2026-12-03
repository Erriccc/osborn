// Digest scan (#872, part of #606): per tracked repo, public GitHub counts for the last 24 h, 30 d
// and 90 d (commits, PRs opened and merged, releases, issues opened), for the repo and its top
// contributors, plus a simple mover flag. Read-only, one repo at a time, conditional requests, and
// the token goes only to api.github.com through repo-match's reader. Nothing is posted or contacted.
// The list is docs/digest/tracked.json: a repo removed from it is not scanned.
// Run: node scripts/digest-scan.mjs [--dry-run] [--tracked file] [--out dir] [--only owner/name]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RateLimited, makeGh, type GhGet } from './repo-match.js'

const DAY = 86_400_000
export const WINDOWS = { '24h': 1, '30d': 30, '90d': 90 } as const
export type WindowKey = keyof typeof WINDOWS
export type Counts = Record<WindowKey, { commits: number; prsOpened: number; prsMerged: number; releases: number; issuesOpened: number }>

export interface TrackedEntry { type: string; repo: string; tags: string[]; issue?: number; note?: string }
export interface RepoScan {
  repo: string
  tags: string[]
  issue: number | null
  url: string
  counts: Counts
  /** People with the most commits in 90 days, with their own counts. */
  contributors: { login: string; url: string; counts: Record<WindowKey, { commits: number; prsOpened: number; prsMerged: number }> }[]
  mover: 'up' | 'down' | null
  /** A list read hit its 100-item page inside the window, so a count may be a floor. */
  capped: boolean
  error?: string
}
export interface ScanResult { date: string; windows: typeof WINDOWS; repos: RepoScan[]; skipped: string[] }

const here = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_TRACKED = resolve(here, '../../docs/digest/tracked.json')
export const DEFAULT_OUT = resolve(here, '../../docs/digest/data')

/** The repos to scan, from the tracked file only. Duplicates (any case) count once. */
export function loadTracked(file: string = DEFAULT_TRACKED): TrackedEntry[] {
  const seen = new Set<string>()
  const out: TrackedEntry[] = []
  for (const e of JSON.parse(readFileSync(file, 'utf8')).entries ?? []) {
    if (e?.type !== 'repo' || !/^[\w.-]+\/[\w.-]+$/.test(e.repo ?? '') || seen.has(e.repo.toLowerCase())) continue
    seen.add(e.repo.toLowerCase())
    out.push(e)
  }
  return out
}

const zero = () => ({ commits: 0, prsOpened: 0, prsMerged: 0, releases: 0, issuesOpened: 0 })
const emptyCounts = (): Counts => ({ '24h': zero(), '30d': zero(), '90d': zero() })

function bump(counts: Counts, key: 'commits' | 'prsOpened' | 'prsMerged' | 'releases' | 'issuesOpened', at: string | null | undefined, now: number) {
  const t = Date.parse(at || '')
  if (!(t <= now + DAY)) return
  for (const [w, days] of Object.entries(WINDOWS) as [WindowKey, number][]) if (now - t <= days * DAY) counts[w][key]++
}

/** Up: the last 30 days run at 1.5x the 90-day pace (5+ commits). Down: at half of it or less (10+ commits in 90 days). */
export function moverFlag(c: Counts): 'up' | 'down' | null {
  const r30 = c['30d'].commits / 30
  const r90 = c['90d'].commits / 90
  if (c['30d'].commits >= 5 && r30 >= 1.5 * r90) return 'up'
  if (c['90d'].commits >= 10 && r30 <= 0.5 * r90) return 'down'
  return null
}

export async function scanRepo(gh: GhGet, e: TrackedEntry, now: number): Promise<RepoScan> {
  const since = new Date(now - WINDOWS['90d'] * DAY).toISOString()
  const r = e.repo
  const commits = await gh(`/repos/${r}/commits?since=${since}&per_page=100`)
  const pulls = await gh(`/repos/${r}/pulls?state=all&sort=created&direction=desc&per_page=100`)
  const releases = await gh(`/repos/${r}/releases?per_page=30`)
  const issues = await gh(`/repos/${r}/issues?state=all&since=${since}&sort=created&direction=desc&per_page=100`)
  const list = (x: any): any[] => (Array.isArray(x) ? x : [])
  const counts = emptyCounts()
  const people = new Map<string, Counts>()
  const of = (login: string | undefined) => { if (!login) return null; let c = people.get(login); if (!c) people.set(login, (c = emptyCounts())); return c }
  for (const c of list(commits)) { bump(counts, 'commits', c.commit?.committer?.date || c.commit?.author?.date, now); const p = of(c.author?.login); if (p) bump(p, 'commits', c.commit?.committer?.date || c.commit?.author?.date, now) }
  for (const p of list(pulls)) {
    if (p.user?.type === 'Bot') continue
    bump(counts, 'prsOpened', p.created_at, now); bump(counts, 'prsMerged', p.merged_at, now)
    const c = of(p.user?.login); if (c) { bump(c, 'prsOpened', p.created_at, now); bump(c, 'prsMerged', p.merged_at, now) }
  }
  for (const rel of list(releases)) bump(counts, 'releases', rel.published_at || rel.created_at, now)
  for (const i of list(issues)) if (!i.pull_request) bump(counts, 'issuesOpened', i.created_at, now)
  const inWin = (x: any, k: string) => now - Date.parse(x?.[k] || 0) <= WINDOWS['90d'] * DAY
  const capped = list(commits).length >= 100 || (list(pulls).length >= 100 && inWin(list(pulls).at(-1), 'created_at')) || (list(issues).length >= 100 && inWin(list(issues).at(-1), 'created_at'))
  const top = [...people].filter(([, c]) => c['90d'].commits > 0).sort((a, b) => b[1]['90d'].commits - a[1]['90d'].commits || a[0].localeCompare(b[0])).slice(0, 3)
  const slim = (c: Counts) => Object.fromEntries((Object.keys(WINDOWS) as WindowKey[]).map((w) => [w, { commits: c[w].commits, prsOpened: c[w].prsOpened, prsMerged: c[w].prsMerged }])) as Record<WindowKey, { commits: number; prsOpened: number; prsMerged: number }>
  return {
    repo: r, tags: e.tags ?? [], issue: e.issue ?? null, url: `https://github.com/${r}`, counts,
    contributors: top.map(([login, c]) => ({ login, url: `https://github.com/${login}`, counts: slim(c) })),
    mover: moverFlag(counts), capped,
  }
}

/** Scans each tracked repo in turn. A rate limit stops the run and lists what was not reached. */
export async function scan(entries: TrackedEntry[], gh: GhGet, now = Date.now()): Promise<ScanResult> {
  const repos: RepoScan[] = []
  const skipped: string[] = []
  let limited = false
  for (const e of entries) {
    if (limited) { skipped.push(e.repo); continue }
    try { repos.push(await scanRepo(gh, e, now)) } catch (err) {
      if (err instanceof RateLimited) { limited = true; skipped.push(e.repo) } else repos.push({ repo: e.repo, tags: e.tags ?? [], issue: e.issue ?? null, url: `https://github.com/${e.repo}`, counts: emptyCounts(), contributors: [], mover: null, capped: false, error: (err as Error).message })
    }
  }
  return { date: new Date(now).toISOString().slice(0, 10), windows: WINDOWS, repos, skipped }
}

export function summaryLines(res: ScanResult): string[] {
  const lines = res.repos.map((r) => r.error ? `${r.repo}: error ${r.error}` : `${r.repo}: ` + (Object.keys(WINDOWS) as WindowKey[]).map((w) => { const c = r.counts[w]; return `${w} commits ${c.commits}, PRs ${c.prsOpened} opened/${c.prsMerged} merged, releases ${c.releases}, issues ${c.issuesOpened}` }).join(' | ') + (r.mover ? ` | mover ${r.mover}` : '') + (r.capped ? ' | capped' : ''))
  if (res.skipped.length) lines.push(`not reached (rate limit): ${res.skipped.join(', ')}`)
  return lines
}

export async function main(argv: string[]): Promise<number> {
  const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }
  const entries = loadTracked(arg('--tracked') ?? DEFAULT_TRACKED).filter((e) => !arg('--only') || e.repo.toLowerCase() === arg('--only')!.toLowerCase())
  const res = await scan(entries, makeGh(process.env.GITHUB_TOKEN, fetch, { conditional: true }))
  for (const l of summaryLines(res)) console.log(l)
  if (argv.includes('--dry-run')) { console.log(`dry run: ${res.repos.length} repos scanned, nothing written`); return 0 }
  const dir = arg('--out') ?? DEFAULT_OUT
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const file = join(dir, `${res.date}.json`)
  writeFileSync(file, JSON.stringify(res, null, 2) + '\n')
  console.log(`wrote ${file}`)
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)))

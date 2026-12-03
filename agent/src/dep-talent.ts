// Dependency contributor pool (#871, part of #573): map a repo's open-source dependencies and, for
// each, list the people who contribute to it with "recent and consistent" numbers. Pure and
// read-only: lock file in, deps.dev v3 and GitHub reads through the injected readers, records out.
// Requests run one after another. The reader is repo-match's (`makeGh(..., { conditional: true,
// retry202: 3 })` adds ETag revalidation and the stats-endpoint 202 retry). Each record has its
// source links and `fetchedAt`. No emails, bio text or inferred traits are read or kept. The
// suppression list (GitHub user ids) is checked before a record is built and again before return.
import { RateLimited, type GhGet } from './repo-match.js'

const DAY = 86_400_000
const WEEK = 7 * DAY
export const RECENT_WEEKS = 12
export const WINDOW_DAYS = 90

/** One deps.dev read: parsed JSON, or null when it does not exist. */
export type DepsDevGet = (path: string) => Promise<any | null>

export function makeDepsDev(fetchImpl: typeof fetch = fetch): DepsDevGet {
  return async (path) => {
    const res = await fetchImpl(`https://api.deps.dev${path}`, { headers: { 'User-Agent': 'osborn-dep-talent' }, signal: AbortSignal.timeout(15000) })
    if (res.status === 404) return null
    if (res.status === 429) throw new RateLimited()
    if (!res.ok) throw new Error(`deps.dev ${res.status} for ${path.split('?')[0]}`)
    return res.json()
  }
}

export interface LockDep { name: string; version: string }

/** Direct dependencies of an npm lock file (lockfileVersion 2/3), sorted by name. */
export function parseLockDeps(lock: any): LockDep[] {
  const pk = lock?.packages ?? {}
  const direct = Object.keys({ ...(pk['']?.dependencies ?? {}) })
  return direct.sort().map((name) => ({ name, version: String(pk[`node_modules/${name}`]?.version ?? '') })).filter((d) => d.version)
}

export interface Contributor {
  login: string
  id: number
  profileUrl: string
  /** Weeks with at least one commit among the last 12. */
  weeksActive: number
  /** Median number of weeks between consecutive active weeks in that window; null with fewer than two. */
  medianGapWeeks: number | null
  mergedPrs90d: number
  reviews90d: number
  sources: { commits: string; mergedPrs: string; reviews: string }
  fetchedAt: number
}

export interface DepRecord {
  name: string
  version: string
  repo: string | null
  repoUrl: string | null
  stars: number | null
  forks: number | null
  scorecard: number | null
  sources: { depsDev: string }
  contributors: Contributor[]
  notes: string[]
  fetchedAt: number
}

export interface PoolOptions {
  gh: GhGet
  depsDev: DepsDevGet
  /** GitHub user ids (numbers or numeric strings) that must never appear. */
  suppressed?: Iterable<number | string>
  /** Dependencies to read, after ranking by stars. Default 3. */
  top?: number
  /** Contributors per dependency, most commits in the window first. Default 5. */
  perDep?: number
  now?: number
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export const suppressionSet = (ids: Iterable<number | string> = []): Set<string> => new Set([...ids].map(String))

/** The recency numbers from one GitHub stats/contributors entry (`weeks` is [{w: unix seconds, c: commits}]). */
export function recencyOf(weeks: { w: number; c: number }[], now: number): { weeksActive: number; medianGapWeeks: number | null } {
  const from = now - RECENT_WEEKS * WEEK
  const idx = weeks.filter((x) => x.c > 0 && x.w * 1000 >= from && x.w * 1000 <= now).map((x) => Math.round((x.w * 1000 - from) / WEEK)).sort((a, b) => a - b)
  const gaps = idx.slice(1).map((v, i) => v - idx[i])
  return { weeksActive: idx.length, medianGapWeeks: median(gaps) }
}

async function readDep(dep: LockDep, o: PoolOptions, now: number): Promise<DepRecord> {
  const enc = encodeURIComponent(dep.name)
  const base: DepRecord = { name: dep.name, version: dep.version, repo: null, repoUrl: null, stars: null, forks: null, scorecard: null, sources: { depsDev: `https://deps.dev/npm/${enc}/${encodeURIComponent(dep.version)}` }, contributors: [], notes: [], fetchedAt: now }
  const ver = await o.depsDev(`/v3/systems/npm/packages/${enc}/versions/${encodeURIComponent(dep.version)}`)
  const link = (ver?.links ?? []).find((l: any) => l.label === 'SOURCE_REPO' && /github\.com\//i.test(l.url))
  const m = link && /github\.com\/([^/\s]+)\/([^/\s#?]+)/i.exec(link.url)
  if (!m) { base.notes.push('no GitHub source repo listed on deps.dev'); return base }
  const repo = `${m[1]}/${m[2].replace(/\.git$/, '')}`
  const project = await o.depsDev(`/v3/projects/${encodeURIComponent(`github.com/${repo}`)}`)
  return { ...base, repo, repoUrl: `https://github.com/${repo}`, stars: project?.starsCount ?? null, forks: project?.forksCount ?? null, scorecard: project?.scorecard?.overallScore ?? null }
}

async function readContributors(rec: DepRecord, o: PoolOptions, sup: Set<string>, now: number): Promise<void> {
  if (!rec.repo) return
  const stats = await o.gh(`/repos/${rec.repo}/stats/contributors`)
  if (!Array.isArray(stats)) { rec.notes.push('contributor stats not ready (GitHub is still computing them)'); return }
  const since = new Date(now - WINDOW_DAYS * DAY).toISOString().slice(0, 10)
  const recent = (s: any) => (s.weeks ?? []).filter((x: any) => x.w * 1000 >= now - RECENT_WEEKS * WEEK).reduce((n: number, x: any) => n + (x.c || 0), 0)
  const ranked = stats
    .filter((s: any) => s?.author?.login && s.author.type !== 'Bot' && !sup.has(String(s.author.id)))
    .map((s: any) => ({ s, recent: recent(s) }))
    .filter((x) => x.recent > 0)
    .sort((a, b) => b.recent - a.recent || String(a.s.author.login).localeCompare(String(b.s.author.login)))
    .slice(0, o.perDep ?? 5)
  const count = async (q: string) => (await o.gh(`/search/issues?q=${encodeURIComponent(q)}&per_page=1`))?.total_count ?? 0
  for (const { s } of ranked) {
    const login: string = s.author.login
    const prQ = `repo:${rec.repo} is:pr is:merged author:${login} merged:>=${since}`
    const rvQ = `repo:${rec.repo} is:pr reviewed-by:${login} -author:${login} updated:>=${since}`
    const { weeksActive, medianGapWeeks } = recencyOf(s.weeks ?? [], now)
    rec.contributors.push({
      login, id: s.author.id, profileUrl: `https://github.com/${login}`, weeksActive, medianGapWeeks,
      mergedPrs90d: await count(prQ), reviews90d: await count(rvQ),
      sources: { commits: `https://github.com/${rec.repo}/graphs/contributors`, mergedPrs: `https://github.com/${rec.repo}/pulls?q=${encodeURIComponent(prQ.replace(`repo:${rec.repo} `, ''))}`, reviews: `https://github.com/${rec.repo}/pulls?q=${encodeURIComponent(rvQ.replace(`repo:${rec.repo} `, ''))}` },
      fetchedAt: now,
    })
  }
}

/** Drops every contributor on the suppression list, whatever built the records. */
export function withoutSuppressed(deps: DepRecord[], suppressed: Iterable<number | string> = []): DepRecord[] {
  const sup = suppressionSet(suppressed)
  return deps.map((d) => ({ ...d, contributors: d.contributors.filter((c) => !sup.has(String(c.id))) }))
}

/** The pool for a lock file: the `top` dependencies by stars, each with its recent contributors. */
export async function dependencyPool(lock: any, o: PoolOptions): Promise<DepRecord[]> {
  const now = o.now ?? Date.now()
  const sup = suppressionSet(o.suppressed)
  const out: DepRecord[] = []
  try {
    for (const dep of parseLockDeps(lock)) out.push(await readDep(dep, o, now))
    out.sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1) || a.name.localeCompare(b.name))
    const top = out.slice(0, o.top ?? 3)
    for (const rec of top) await readContributors(rec, o, sup, now)
    return withoutSuppressed(top, sup)
  } catch (e) {
    if (!(e instanceof RateLimited)) throw e
    const partial = out.slice(0, o.top ?? 3)
    for (const r of partial) r.notes.push('rate limit reached; the list is partial')
    return withoutSuppressed(partial, sup)
  }
}

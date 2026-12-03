/**
 * Reads open issues and PRs of the repos in `OSBORN_FEED_REPOS` from GitHub and folds them through `buildFeed` (#568).
 * Public reads only, nothing stored: subscriptions come in as query params. Each call re-reads GitHub, so `checkedAt`
 * is the read time and a merge leaves the feed on the next call. A repo that cannot be read is named in `errors`.
 */
import { buildFeed, type FeedEntry, type FeedItem, type Subscription } from './feed.js'
import { CLAIMED_LABEL } from './claim.js'
import { RateLimited, type GhGet } from './repo-match.js'

export const MAX_FEED_REPOS = 20
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const AUTO_BRANCH = /^auto\/(\d+)-/
const CLOSES = /\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?|refs?)\s+#(\d+)/gi

const list = (v: string[] | string | null | undefined) =>
  (Array.isArray(v) ? v : [v ?? '']).flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean)

/** Repos from the env value: owner/name only, deduped, capped. */
export function parseFeedRepos(raw: string | undefined): string[] {
  return [...new Set(list(raw).filter((r) => REPO.test(r)))].slice(0, MAX_FEED_REPOS)
}

/** One subscription from the query: `topic`, `repo`, `language` and `streamer`, each repeated or comma separated. */
export function parseSubscription(q: URLSearchParams): Subscription {
  const get = (k: string) => list(q.getAll(k)).slice(0, 50).map((s) => s.slice(0, 100))
  return { topics: get('topic'), repos: get('repo'), languages: get('language'), streamers: get('streamer') }
}

/** Issue numbers a PR names, by its `auto/<n>-*` branch and its Fixes/Closes/Resolves/Refs lines. */
function named(pr: any): number[] {
  const out = new Set<number>()
  const b = AUTO_BRANCH.exec(pr?.head?.ref ?? '')
  if (b) out.add(Number(b[1]))
  for (const m of String(pr?.body ?? '').matchAll(CLOSES)) out.add(Number(m[1]))
  return [...out]
}

/** Open items of one repo as feed items; throws on a GitHub failure (the caller names the repo). */
export async function readRepoItems(gh: GhGet, repo: string, now: number): Promise<FeedItem[]> {
  const [meta, issues, pulls, branches] = await Promise.all([
    gh(`/repos/${repo}`),
    gh(`/repos/${repo}/issues?state=open&per_page=100&sort=created&direction=desc`),
    gh(`/repos/${repo}/pulls?state=open&per_page=100`),
    gh(`/repos/${repo}/branches?per_page=100`),
  ])
  if (!meta || !Array.isArray(issues)) throw new Error('not readable')
  const openPrFor = new Set<number>((Array.isArray(pulls) ? pulls : []).flatMap(named))
  const branchFor = new Set<number>((Array.isArray(branches) ? branches : []).map((b: any) => AUTO_BRANCH.exec(b?.name ?? '')?.[1]).filter(Boolean).map(Number))
  const topics: string[] = Array.isArray(meta.topics) ? meta.topics : []
  const language: string | undefined = meta.language || undefined
  const items = await Promise.all(issues.map(async (i: any): Promise<FeedItem> => {
    const labels: string[] = (i.labels ?? []).map((l: any) => (typeof l === 'string' ? l : l?.name)).filter(Boolean)
    // A claim comment counts only on a labelled item (claimState), so only those are read.
    const comments = labels.includes(CLAIMED_LABEL) ? await gh(`/repos/${repo}/issues/${i.number}/comments?per_page=100`) : null
    const isPr = !!i.pull_request
    return {
      kind: isPr ? 'pr' : 'issue', repo, number: i.number, title: String(i.title ?? ''), url: String(i.html_url ?? ''),
      state: 'open', createdAt: String(i.created_at ?? ''), checkedAt: now, topics, language, labels,
      comments: Array.isArray(comments) ? comments.map((c: any) => String(c?.body ?? '')) : [],
      openPr: !isPr && openPrFor.has(i.number), branch: !isPr && branchFor.has(i.number),
    }
  }))
  return items
}

export interface FeedResult { entries: FeedEntry[]; repos: string[]; errors: string[] }

/** The feed for a subscription: reads each configured repo (all at once), skips a repo that fails and says so. */
export async function readFeed(gh: GhGet, repos: string[], subs: Subscription[], opts: { order?: 'newest' | 'funded'; now?: number } = {}): Promise<FeedResult> {
  const now = opts.now ?? Date.now()
  const errors: string[] = []
  const read = await Promise.all(repos.map(async (repo) => {
    try { return await readRepoItems(gh, repo, now) } catch (e) {
      errors.push(`${repo}: ${e instanceof RateLimited ? 'GitHub rate limit reached; set GITHUB_TOKEN for more' : e instanceof Error ? e.message : String(e)}`)
      return []
    }
  }))
  return { entries: buildFeed(read.flat(), subs, now, opts.order), repos, errors }
}

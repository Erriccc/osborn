// SERVER ONLY. Reads live status for a streamer page's items from GitHub
// (public data; GITHUB_TOKEN only raises the rate limit; the App token is never used here, since it can read private repos a public page must not show). Cached 30 s by Next's
// fetch cache, so a closed issue or a removed item shows within a minute.
import { GITHUB_API, explicitToken, ghHeaders } from './github-app-token'
import { isClaimed, prNamesIssue, statusOf, type GhFacts, type ItemStatus, type PageItem } from './streamer-page'

export interface ItemView extends PageItem {
  title: string | null
  url: string
  kind: 'issue' | 'pr'
  status: ItemStatus | 'unavailable'
  claimer?: string
}

const REVALIDATE = 30

async function gh(path: string): Promise<any | null> {
  try {
    const t = explicitToken()
    const r = await fetch(`${GITHUB_API}${path}`, { headers: t ? ghHeaders(t) : { Accept: 'application/vnd.github+json' }, next: { revalidate: REVALIDATE } })
    return r.ok ? await r.json() : null
  } catch {
    return null
  }
}

export async function loadItemViews(items: PageItem[]): Promise<ItemView[]> {
  const repos = Array.from(new Set(items.map((i) => i.repo)))
  const prsByRepo = new Map<string, any[]>()
  await Promise.all(
    repos.map(async (r) => {
      prsByRepo.set(r, (await gh(`/repos/${r}/pulls?state=open&per_page=100`)) ?? [])
    }),
  )
  return Promise.all(
    items.map(async (it): Promise<ItemView> => {
      const base = { ...it, url: `https://github.com/${it.repo}/issues/${it.number}` }
      const d = await gh(`/repos/${it.repo}/issues/${it.number}`)
      if (!d) return { ...base, title: null, kind: 'issue', status: 'unavailable' }
      const isPr = !!d.pull_request
      const pr = isPr ? null : (prsByRepo.get(it.repo) ?? []).find((p) => prNamesIssue({ head: p.head?.ref ?? '', body: p.body }, it.number))
      const claimed = isClaimed((d.labels ?? []).map((l: any) => l?.name))
      const claimer: string | undefined = pr?.user?.login ?? (claimed ? d.assignee?.login : undefined)
      const facts: GhFacts = {
        isPr,
        state: d.state === 'closed' ? 'closed' : 'open',
        merged: !!d.pull_request?.merged_at,
        claimed,
        claimer,
        openPr: pr ? { number: pr.number, author: pr.user?.login } : undefined,
      }
      return { ...base, url: d.html_url ?? base.url, title: d.title ?? null, kind: isPr ? 'pr' : 'issue', status: statusOf(facts), claimer: facts.claimer }
    }),
  )
}

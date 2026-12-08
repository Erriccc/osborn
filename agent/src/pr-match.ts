// PR matcher for /match on a pull request (#624): open issues (this repo's and upstream's) the PR may
// solve, and similar open PRs in other repos with their authors' profile links. Public data only,
// read-only: it never comments, stars, follows or mentions. Reuses issue-match's topic words, comment
// renderer and mention stripping, and repo-match's reader and no-outside-contributions check.
import { clean, noMentions, renderComment, topicWords, type IssueInput, type IssueMatch, type IssueMatchResult, type Sections } from './issue-match.js'
import { MIN_RESULTS, WINDOW_DAYS, makeGh, noOutsideNotice, type GhGet } from './repo-match.js'
import { terms } from './stopwords.js'

const DAY = 86_400_000
export interface PrInput extends IssueInput { number?: number }

const repoOf = (i: any): string => String(i.repository_url ?? '').split('/repos/')[1] ?? ''

export async function matchPr(pr: PrInput, opts: { gh?: GhGet; now?: number; limit?: number; dir?: string } = {}): Promise<IssueMatchResult> {
  const now = opts.now ?? Date.now()
  const gh = opts.gh ?? makeGh(process.env.GITHUB_TOKEN, fetch, { conditional: true })
  const words = topicWords(pr)
  if (!words.length) return { matches: [], notes: ['The PR has no specific subject words to match on.'] }
  const own = (pr.repo ?? '').toLowerCase()
  const since = new Date(now - WINDOW_DAYS * DAY).toISOString().slice(0, 10)
  const found = await gh(`/search/issues?q=${encodeURIComponent(`${words.join(' ')} is:open archived:false updated:>=${since}`)}&sort=updated&per_page=50`)
  const items: any[] = (found?.items ?? []).filter((i: any) => i.html_url && repoOf(i) && !(repoOf(i).toLowerCase() === own && i.number === pr.number))

  // A repo that says no to outside contributions is never proposed (README or CONTRIBUTING).
  const optedOut = new Set<string>()
  await Promise.all([...new Set(items.map((i) => repoOf(i)))].filter((r) => r.toLowerCase() !== own).slice(0, 15).map(async (r) => {
    for (const p of ['readme', 'contents/CONTRIBUTING.md']) {
      const t = await gh(`/repos/${r}/${p}`, true)
      if (typeof t === 'string' && noOutsideNotice(t.slice(0, 40_000))) { optedOut.add(r.toLowerCase()); return }
    }
  }))

  const mine = new Set(terms(`${pr.title} ${(pr.body ?? '').slice(0, 2000)}`))
  const shared = (i: any) => [...new Set(terms(String(i.title ?? '')))].filter((t) => mine.has(t) && t.length > 3).slice(0, 4)
  const out: (IssueMatch & { score: number })[] = []
  for (const i of items) {
    const repo = repoOf(i); const r = repo.toLowerCase()
    if (optedOut.has(r)) continue
    const sh = shared(i)
    if (sh.length < 2) continue
    const isPr = !!i.pull_request
    if (isPr && r === own) continue // similar PRs elsewhere only
    const login = i.user?.login && i.user?.type !== 'Bot' ? String(i.user.login) : ''
    out.push({
      kind: isPr ? 'pr' : 'issue', score: sh.length, url: i.html_url,
      title: clean(`${repo}#${i.number} ${i.title}`),
      reason: clean(`shares ${sh.map((t) => `"${t}"`).join(', ')} with this PR${isPr && login ? `; author https://github.com/${login}` : ''}`, 240),
    })
  }
  out.sort((a, b) => b.score - a.score)
  const seen = new Set<string>()
  const matches = out.filter((m) => !seen.has(m.url) && seen.add(m.url)).slice(0, opts.limit ?? 15).map(({ score, ...m }) => m)
  const notes = matches.length < MIN_RESULTS ? [`Only ${matches.length} match${matches.length === 1 ? '' : 'es'} found; the PR may need more specific words.`] : []
  return { matches, notes }
}

const PR_SECTIONS: Sections = [
  { kind: 'issue', head: 'Open issues this PR may solve' },
  { kind: 'pr', head: 'Similar open PRs elsewhere' },
]
export const renderPrComment = (res: IssueMatchResult): string => noMentions(renderComment(res, PR_SECTIONS))

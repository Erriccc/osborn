// Issue matcher core for /match (#874, part of #624): given an issue (title, body, labels), return
// matches with a link and a "why it matches" line: similar open issues in other repos, repos in the
// same niche, and their active maintainers. Public data only, read-only on other repos: it never
// comments, stars, follows or mentions. Reuses repo-match (search, health, opt-outs) and
// attention-match (the sentence that ties an issue to a candidate). The rendered comment links
// profiles as URLs and carries no @mention.
import { matchTranscript, type AttentionCandidate } from './attention-match.js'
import { MIN_RESULTS, WINDOW_DAYS, matchRepos, makeGh, type GhGet, type Match } from './repo-match.js'
import { SPEECH_STOPWORDS, terms } from './stopwords.js'

const DAY = 86_400_000

export interface IssueInput { title: string; body?: string; labels?: string[]; /** owner/name of the issue's own repo: never matched. */ repo?: string }
export interface IssueMatch {
  kind: 'issue' | 'repo' | 'maintainer' | 'pr'
  title: string
  url: string
  /** Why it matches, from what was read. */
  reason: string
}
export interface IssueMatchResult { matches: IssueMatch[]; notes: string[] }

const GENERIC = new Set([...SPEECH_STOPWORDS, 'bug', 'fix', 'add', 'issue', 'feature', 'request', 'support', 'error', 'problem', 'using', 'when', 'does', 'doesn', 'help', 'wanted', 'enhancement', 'question', 'documentation'])
/** The most repeated specific words of the issue, title words first; a tie keeps the order the words first appear. */
export function topicWords(issue: IssueInput, max = 4): string[] {
  const count = new Map<string, number>()
  const add = (s: string, w: number) => { for (const t of terms(s)) if (t.length > 3 && !GENERIC.has(t)) count.set(t, (count.get(t) ?? 0) + w) }
  add(issue.title, 3); add((issue.labels ?? []).join(' '), 1); add((issue.body ?? '').slice(0, 4000), 1)
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, max).map(([t]) => t)
}

/** No mention can come out of a comment: an @ before a name is dropped. */
export const noMentions = (s: string): string => s.replace(/@(?=[\w-])/g, '')
export const clean = (s: string, n = 120): string => noMentions(s.replace(/\s+/g, ' ').trim()).slice(0, n)

const repoReason = (m: Match): string => {
  const top = m.parts.filter((p) => p.signal !== 'Topic fit' && p.points > 0).sort((a, b) => b.points / b.max - a.points / a.max)[0]
  const fit = m.parts.find((p) => p.signal === 'Topic fit' && p.points > 0)
  return clean([fit && `its name, description or topics match the issue's subject`, top && `${top.signal.toLowerCase()}: ${top.value}`, m.optIn && 'maintainers opted in'].filter(Boolean).join('; ') || 'same niche', 220)
}

/** Matches for one issue. At least MIN_RESULTS when enough qualify (see `notes` otherwise). */
export async function matchIssue(issue: IssueInput, opts: { gh?: GhGet; dir?: string; now?: number; limit?: number } = {}): Promise<IssueMatchResult> {
  const now = opts.now ?? Date.now()
  const gh = opts.gh ?? makeGh(process.env.GITHUB_TOKEN, fetch, { conditional: true })
  const words = topicWords(issue)
  const notes: string[] = []
  if (!words.length) return { matches: [], notes: ['The issue has no specific subject words to match on.'] }
  const own = (issue.repo ?? '').toLowerCase()
  const out: IssueMatch[] = []

  const repos = await matchRepos(words.slice(0, 3).join(' '), { gh, dir: opts.dir, now, limit: 10 })
  notes.push(...repos.notes)
  const refused = new Set(repos.excluded.map((e) => e.repo.toLowerCase()))
  const niche = repos.matches.filter((m) => m.repo.toLowerCase() !== own)

  // Similar open issues in other repos, tied to the issue by the sentence that shares their words.
  const since = new Date(now - WINDOW_DAYS * DAY).toISOString().slice(0, 10)
  const found = await gh(`/search/issues?q=${encodeURIComponent(`${words.join(' ')} is:issue is:open archived:false updated:>=${since}${own ? ` -repo:${issue.repo}` : ''}`)}&sort=updated&per_page=30`)
  const items: any[] = (found?.items ?? []).filter((i: any) => !i.pull_request)
  const cands: AttentionCandidate[] = items.map((i) => ({ repo: String(i.repository_url ?? '').split('/repos/')[1] ?? '', number: i.number, title: String(i.title ?? ''), state: 'open' as const, claimed: !!i.assignee || (i.assignees?.length ?? 0) > 0, needsReview: false, topics: [] })).filter((c) => c.repo && !refused.has(c.repo.toLowerCase()) && c.repo.toLowerCase() !== own)
  const text = `${issue.title}. ${issue.body ?? ''}`
  const urlOf = new Map(items.map((i) => [`${String(i.repository_url).split('/repos/')[1]}#${i.number}`, i.html_url as string]))
  for (const m of matchTranscript(text, cands, { optedOut: refused, perTopic: 3 }).author) {
    const url = urlOf.get(`${m.repo}#${m.number}`)
    if (url) out.push({ kind: 'issue', title: clean(`${m.repo}#${m.number} ${m.title}`), url, reason: clean(`shares "${m.topic}" with the sentence "${m.evidence}"`, 220) })
  }

  for (const m of niche) out.push({ kind: 'repo', title: m.repo, url: m.url, reason: repoReason(m) })

  // Active maintainers: who committed most in the last 90 days to the best-matching repos.
  for (const m of niche.slice(0, 3)) {
    const commits = await gh(`/repos/${m.repo}/commits?since=${new Date(now - WINDOW_DAYS * DAY).toISOString()}&per_page=100`)
    const by = new Map<string, number>()
    for (const c of Array.isArray(commits) ? commits : []) { const l = c.author?.login; if (l && c.author?.type !== 'Bot' && l !== 'web-flow') by.set(l, (by.get(l) ?? 0) + 1) }
    for (const [login, n] of [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 2)) out.push({ kind: 'maintainer', title: login, url: `https://github.com/${login}`, reason: `${n} commit${n === 1 ? '' : 's'} in ${WINDOW_DAYS} days to ${m.repo}` })
  }

  const seen = new Set<string>()
  const matches = out.filter((m) => m.url && m.reason && !seen.has(m.url) && seen.add(m.url)).slice(0, opts.limit ?? 15)
  if (matches.length < MIN_RESULTS) notes.push(`Only ${matches.length} match${matches.length === 1 ? '' : 'es'} found; the issue may need more specific words.`)
  return { matches, notes }
}

export type Sections = { kind: IssueMatch['kind']; head: string }[]
const SECTIONS: Sections = [
  { kind: 'issue', head: 'Similar open issues' },
  { kind: 'repo', head: 'Repos in the same niche' },
  { kind: 'maintainer', head: 'Active maintainers' },
]

/** One markdown comment: links and reasons, profiles as URLs, no @mention. */
export function renderComment(res: IssueMatchResult, sections: Sections = SECTIONS): string {
  const lines = ['### Matches', '']
  for (const s of sections) {
    const ms = res.matches.filter((m) => m.kind === s.kind)
    if (!ms.length) continue
    lines.push(`**${s.head}**`, '', ...ms.map((m) => `- [${clean(m.title).replace(/[[\]]/g, '')}](${m.url}): ${clean(m.reason, 240)}`), '')
  }
  if (!res.matches.length) lines.push('No matches found.', '')
  for (const n of res.notes) lines.push(`_${clean(n, 200)}_`)
  lines.push('', '_Public data only. Nothing here follows, stars, comments on or mentions anyone._')
  return noMentions(lines.join('\n'))
}

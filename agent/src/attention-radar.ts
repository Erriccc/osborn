// Attention radar, slice 1 (#877, part of #577): public posts from sources that allow the read (an
// official API or RSS), each matched to active repos and their open issues through `suggestFromTalk`
// (#575). The output is a report for a human to review; nothing is posted or sent. A source with no
// `terms` note is refused, and a failed or rate limited fetch gives a note, never a throw or a retry.
import { suggestFromTalk } from './attention-source.js'
import type { GhGet } from './repo-match.js'

export interface RadarSource {
  id: string
  url: string
  kind: 'api' | 'rss'
  /** Requests allowed per minute; a run makes one request per source. */
  rateLimit: { perMinute: number }
  /** The page that allows this read. Required. */
  terms: string
}

export interface RadarPost { title: string; snippet: string; link: string }

export interface RadarRepo {
  repo: string
  repoUrl: string
  postUrl: string
  issues: { number: number; title: string; url: string }[]
}

export interface RadarReport {
  results: { source: string; post: RadarPost; repos: RadarRepo[] }[]
  notes: string[]
}

export const DEFAULT_SOURCES: RadarSource[] = [
  {
    id: 'hackernews',
    url: 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30',
    kind: 'api',
    rateLimit: { perMinute: 10 },
    terms: 'https://hn.algolia.com/api',
  },
  {
    id: 'reddit',
    url: 'https://www.reddit.com/r/programming/top/.rss?t=day',
    kind: 'rss',
    rateLimit: { perMinute: 10 },
    terms: 'https://www.redditinc.com/policies/data-api-terms',
  },
]

const MAX_REPOS = 5
const MAX_POSTS = 10

export function loadSources(list: RadarSource[]): { sources: RadarSource[]; refused: { id: string; reason: string }[] } {
  const sources: RadarSource[] = []
  const refused: { id: string; reason: string }[] = []
  for (const s of list) {
    if (typeof s?.terms !== 'string' || !s.terms.trim()) refused.push({ id: String(s?.id ?? '?'), reason: 'no terms note naming the page that allows the read' })
    else sources.push(s)
  }
  return { sources, refused }
}

const stripTags = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
const unescapeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')

export function parseHn(json: any): RadarPost[] {
  const out: RadarPost[] = []
  for (const h of Array.isArray(json?.hits) ? json.hits : []) {
    const title = typeof h?.title === 'string' ? h.title : ''
    if (!title || !h.objectID) continue
    out.push({ title, snippet: stripTags(String(h.story_text ?? '')), link: `https://news.ycombinator.com/item?id=${h.objectID}` })
  }
  return out
}

export function parseRssPosts(xml: string): RadarPost[] {
  const out: RadarPost[] = []
  const blocks = xml.match(/<(entry|item)[\s>][\s\S]*?<\/\1>/g) ?? []
  for (const b of blocks) {
    const title = /<title[^>]*>([\s\S]*?)<\/title>/.exec(b)?.[1]
    const link = /<link[^>]*\bhref="([^"]+)"/.exec(b)?.[1] ?? /<link[^>]*>([^<]+)<\/link>/.exec(b)?.[1]
    const body = /<(?:content|description|summary)[^>]*>([\s\S]*?)<\/(?:content|description|summary)>/.exec(b)?.[1] ?? ''
    if (!title || !link) continue
    const clean = (s: string) => stripTags(unescapeXml(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')))
    out.push({ title: clean(title), snippet: clean(body).slice(0, 500), link: unescapeXml(link.trim()) })
  }
  return out
}

export async function runRadar(opts: { sources?: RadarSource[]; fetch?: typeof fetch; gh?: GhGet; optedOut?: string[]; maxPosts?: number } = {}): Promise<RadarReport> {
  const f = opts.fetch ?? fetch
  const { sources, refused } = loadSources(opts.sources ?? DEFAULT_SOURCES)
  const report: RadarReport = { results: [], notes: refused.map((r) => `${r.id}: refused, ${r.reason}`) }
  const cap = Math.max(1, opts.maxPosts ?? MAX_POSTS)
  for (const s of sources) {
    let posts: RadarPost[]
    try {
      const res = await f(s.url, { headers: { 'User-Agent': 'osborn-radar', Accept: s.kind === 'api' ? 'application/json' : 'application/atom+xml, application/rss+xml, */*' }, signal: AbortSignal.timeout(15000) })
      if (res.status === 429) { report.notes.push(`${s.id}: rate limited (429), skipped`); continue }
      if (!res.ok) { report.notes.push(`${s.id}: fetch failed (HTTP ${res.status}), skipped`); continue }
      posts = s.kind === 'api' ? parseHn(await res.json()) : parseRssPosts(await res.text())
    } catch (e) {
      report.notes.push(`${s.id}: fetch failed (${(e as Error).message}), skipped`)
      continue
    }
    for (const post of posts.slice(0, cap)) {
      try {
        const { result, notes } = await suggestFromTalk(`${post.title}. ${post.snippet}`.trim(), post.title, { gh: opts.gh, optedOut: opts.optedOut })
        for (const n of notes) if (!report.notes.includes(n)) report.notes.push(`${s.id}: ${n}`)
        const byRepo = new Map<string, RadarRepo>()
        for (const m of [...result.author, ...result.review]) {
          let r = byRepo.get(m.repo)
          if (!r) {
            if (byRepo.size >= MAX_REPOS) continue
            r = { repo: m.repo, repoUrl: `https://github.com/${m.repo}`, postUrl: post.link, issues: [] }
            byRepo.set(m.repo, r)
          }
          r.issues.push({ number: m.number, title: m.title, url: `https://github.com/${m.repo}/issues/${m.number}` })
        }
        if (byRepo.size) report.results.push({ source: s.id, post, repos: [...byRepo.values()] })
      } catch (e) {
        report.notes.push(`${s.id}: "${post.title.slice(0, 60)}": ${(e as Error).message}`)
      }
    }
  }
  return report
}

export function radarText(report: RadarReport): string {
  const parts = report.results.map((r) =>
    [`[${r.source}] ${r.post.title}\n  post: ${r.post.link}`, ...r.repos.map((x) => `  - ${x.repo} ${x.repoUrl}\n${x.issues.map((i) => `      #${i.number} ${i.title} ${i.url}`).join('\n')}`)].join('\n'))
  if (report.notes.length) parts.push(`Notes:\n${report.notes.map((n) => `- ${n}`).join('\n')}`)
  return parts.join('\n\n')
}

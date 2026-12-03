/**
 * Attention funding (#575): match what a creator says live to open-source issues that need help.
 * Pure: the caller supplies the transcript and the candidate issues (with their current state); nothing
 * here fetches, speaks or posts. A match always carries the phrase that triggered it. A closed issue,
 * a claimed issue and an opted-out repo are never proposed. Issues that need a reviewer are listed
 * apart from those that need an author, because review labour is the scarce one.
 */

export interface AttentionCandidate {
  repo: string // owner/name
  number: number
  title: string
  state: 'open' | 'closed'
  /** Someone is already working on it (assignee, linked PR, claim label). */
  claimed: boolean
  /** A pull request waiting for review, as opposed to an issue waiting for an author. */
  needsReview: boolean
  /** Topic words the project or issue is known by (repo topics, labels). */
  topics: string[]
  /** Paid placement: the card must say so. */
  sponsored?: boolean
}

export interface AttentionMatch {
  repo: string
  number: number
  title: string
  need: 'review' | 'author'
  /** The words from the transcript that triggered the match, quoted from a single sentence. */
  evidence: string
  /** The topic term that matched. */
  topic: string
  sponsored: boolean
}

export interface AttentionResult { review: AttentionMatch[]; author: AttentionMatch[] }

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'is', 'it', 'this', 'that', 'fix', 'add', 'issue', 'bug', 'help', 'wanted', 'support', 'use', 'new', 'when', 'not', 'are', 'be', 'as', 'at', 'by', 'from', 'open', 'source'])

const words = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9+#.]+/).map((w) => w.replace(/^\.+|\.+$/g, '')).filter(Boolean)

/** Distinct terms an issue can be recognised by: its topics, its repo name, and the longer words of its title. */
function termsOf(c: AttentionCandidate): { term: string; strong: boolean }[] {
  const out = new Map<string, boolean>()
  for (const t of c.topics) for (const w of words(t)) if (w.length > 2 && !STOP.has(w)) out.set(w, true)
  for (const w of words(c.repo.split('/')[1] ?? '')) if (w.length > 2 && !STOP.has(w)) out.set(w, true)
  for (const w of words(c.title)) if (w.length > 3 && !STOP.has(w) && !out.has(w)) out.set(w, false)
  return [...out].map(([term, strong]) => ({ term, strong }))
}

const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean)

/**
 * Propose issues for a transcript. A candidate matches when a sentence names one of its topic or repo
 * words, or two of its title words; the first such sentence is the evidence. `optedOut` holds owner/name
 * repos whose maintainers asked not to be promoted (compared case-insensitively). At most `perTopic`
 * matches are returned per topic term (default 3), best-scored first, so a long transcript on three topics
 * gives a short list.
 */
export function matchTranscript(
  transcript: string,
  candidates: AttentionCandidate[],
  opts: { optedOut?: Iterable<string>; perTopic?: number } = {},
): AttentionResult {
  const out = new Set<string>()
  for (const r of opts.optedOut ?? []) out.add(r.toLowerCase())
  const perTopic = Math.max(1, opts.perTopic ?? 3)
  const sents = sentences(transcript).map((s) => ({ s, w: new Set(words(s)) }))
  const scored: { m: AttentionMatch; score: number }[] = []
  const seen = new Set<string>()
  for (const c of candidates) {
    if (c.state !== 'open' || c.claimed || out.has(c.repo.toLowerCase())) continue
    const key = `${c.repo.toLowerCase()}#${c.number}`
    if (seen.has(key)) continue
    const terms = termsOf(c)
    for (const { s, w } of sents) {
      const hit = terms.filter((t) => w.has(t.term))
      const strong = hit.find((t) => t.strong)
      if (!strong && hit.length < 2) continue
      seen.add(key)
      scored.push({
        m: { repo: c.repo, number: c.number, title: c.title, need: c.needsReview ? 'review' : 'author', evidence: s, topic: (strong ?? hit[0]).term, sponsored: !!c.sponsored },
        score: hit.length + (strong ? 1 : 0),
      })
      break
    }
  }
  scored.sort((a, b) => b.score - a.score || a.m.repo.localeCompare(b.m.repo) || a.m.number - b.m.number)
  const used = new Map<string, number>()
  const res: AttentionResult = { review: [], author: [] }
  for (const { m } of scored) {
    const n = used.get(m.topic) ?? 0
    if (n >= perTopic) continue
    used.set(m.topic, n + 1)
    res[m.need === 'review' ? 'review' : 'author'].push(m)
  }
  return res
}

// Attention funding (#575): the I/O around the pure matcher in attention-match.ts. A rolling window of
// what was said, live candidates read from GitHub (state read now, never cached), the maintainer opt-out
// list, and the card text with its sponsored disclosure. Nothing here posts or speaks on its own: the
// streamer asks (`attention_suggest`), the agent answers with `attention_cards`.
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type AttentionCandidate, type AttentionResult, matchTranscript } from './attention-match.js'
import { isRepoSlug } from './config.js'
import { writeAtomic } from './content/content-manifest.js'
import { osbornHomeDir } from './lib/safe-artifact-path.js'
import { type GhGet, makeGh, matchRepos, RateLimited } from './repo-match.js'

// ── Rolling transcript ───────────────────────────────────────────────────────

const WINDOW_MS = 10 * 60_000
const WINDOW_MAX = 120

/** What was said recently (the streamer's and a meeting's turns), oldest dropped first. */
export class TranscriptWindow {
  #lines: { at: number; text: string }[] = []
  add(text: string, now = Date.now()): void {
    const t = text.replace(/\s+/g, ' ').trim()
    if (!t) return
    this.#lines.push({ at: now, text: t })
    if (this.#lines.length > WINDOW_MAX) this.#lines.splice(0, this.#lines.length - WINDOW_MAX)
  }
  clear(): void { this.#lines = [] }
  text(now = Date.now()): string {
    return this.#lines.filter((l) => now - l.at <= WINDOW_MS).map((l) => l.text).join('\n')
  }
}

// ── Opt-out list (maintainers who asked not to be promoted) ──────────────────

const optOutFile = () => join(osbornHomeDir(), 'attention-optout.json')

/** The opted-out repos (lowercase owner/name); an unreadable file counts as empty. */
export function readOptOut(file = optOutFile()): string[] {
  try {
    const v = JSON.parse(readFileSync(file, 'utf-8'))
    return Array.isArray(v) ? [...new Set(v.filter((r): r is string => typeof r === 'string' && isRepoSlug(r)).map((r) => r.toLowerCase()))] : []
  } catch { return [] }
}

/** Adds or removes a repo; false when `repo` is not owner/name. */
export function setOptOut(repo: string, out: boolean, file = optOutFile()): boolean {
  if (!isRepoSlug(repo)) return false
  const key = repo.toLowerCase()
  const next = readOptOut(file).filter((r) => r !== key)
  if (out) next.push(key)
  mkdirSync(dirname(file), { recursive: true })
  writeAtomic(file, JSON.stringify(next.sort(), null, 2))
  return true
}

// ── Live candidates ──────────────────────────────────────────────────────────

const CANDIDATE_REPOS = 6
const PER_REPO = 8

/** An issue or PR from GitHub's list endpoint as a candidate; state, assignees and linked work are read now. */
export function toCandidate(repo: string, topics: string[], it: any): AttentionCandidate | null {
  if (!it || typeof it.number !== 'number' || typeof it.title !== 'string') return null
  const isPr = !!it.pull_request
  const labels: string[] = (it.labels || []).map((l: any) => String(l?.name ?? l))
  return {
    repo,
    number: it.number,
    title: it.title,
    state: it.state === 'open' ? 'open' : 'closed',
      claimed: (!isPr && ((it.assignees?.length ?? 0) > 0 || !!it.assignee)) || labels.some((l) => /\b(claimed|in progress|wip)\b/i.test(l)),
    needsReview: isPr,
    topics: [...topics, ...labels.filter((l) => !/help wanted|good first issue/i.test(l))],
  }
}

/**
 * Open issues and PRs that need help in the repos that best fit a topic. Repo choice is #564's
 * (`matchRepos`: maintained, not opted out by the repo itself); the issue state is read here, at the
 * moment of the call. A repo whose read fails is skipped, a rate limit ends the list early.
 */
export async function liveCandidates(topic: string, opts: { gh?: GhGet; optedOut?: Iterable<string>; repos?: string[] } = {}): Promise<{ candidates: AttentionCandidate[]; notes: string[] }> {
  const gh = opts.gh ?? makeGh()
  const out = new Set([...(opts.optedOut ?? readOptOut())].map((r) => r.toLowerCase()))
  // `repos` (owner/name) skips the repo search: the streamer named them.
  const { matches, notes } = opts.repos
    ? { matches: opts.repos.filter(isRepoSlug).map((repo) => ({ repo, language: '' })), notes: [] as string[] }
    : await matchRepos(topic, { gh, limit: CANDIDATE_REPOS + out.size })
  const candidates: AttentionCandidate[] = []
  const stop = notes.slice()
  for (const m of matches.filter((x) => !out.has(x.repo.toLowerCase())).slice(0, CANDIDATE_REPOS)) {
    const topics = [m.language, ...m.repo.split('/')[1].split(/[-_.]/)].filter(Boolean)
    try {
      const [wanted, wantedDash, pulls] = await Promise.all([
        gh(`/repos/${m.repo}/issues?state=open&labels=${encodeURIComponent('help wanted')}&per_page=${PER_REPO}`),
        gh(`/repos/${m.repo}/issues?state=open&labels=help-wanted&per_page=${PER_REPO}`),
        gh(`/repos/${m.repo}/pulls?state=open&per_page=${PER_REPO}`),
      ])
      for (const it of [...(wanted || []), ...(wantedDash || [])]) {
        if (it.user?.type === 'Bot' || it.pull_request) continue
        const c = toCandidate(m.repo, topics, it)
        if (c) candidates.push(c)
      }
      for (const p of pulls || []) {
        if (p.draft || p.user?.type === 'Bot' || (p.requested_reviewers?.length ?? 0) > 0) continue
        const c = toCandidate(m.repo, topics, { ...p, pull_request: {} })
        if (c) candidates.push(c)
      }
    } catch (e) {
      if (e instanceof RateLimited) { stop.push('GitHub rate limit reached; the list is partial.'); break }
      stop.push(`${m.repo}: ${(e as Error).message}`)
    }
  }
  return { candidates, notes: stop }
}

// ── Card text ────────────────────────────────────────────────────────────────

/** Spoken or shown label for a paid placement; the card never hides it. */
export const SPONSORED_LABEL = 'Sponsored'

/** The card for the streamer: author needs first, review needs after, each with the quoted trigger and its link. */
export function cardText(r: AttentionResult): string {
  const line = (m: AttentionResult['author'][number]) =>
    `- ${m.sponsored ? `[${SPONSORED_LABEL}] ` : ''}${m.repo}#${m.number} ${m.title}: heard "${m.evidence.slice(0, 160)}" (${m.topic}) https://github.com/${m.repo}/issues/${m.number}`
  const parts: string[] = []
  if (r.author.length) parts.push(`Needs an author:\n${r.author.map(line).join('\n')}`)
  if (r.review.length) parts.push(`Needs a reviewer:\n${r.review.map(line).join('\n')}`)
  return parts.join('\n\n')
}

/** One request: what was said, matched against live candidates for the topic. */
export async function suggestFromTalk(talk: string, topic: string, opts: { gh?: GhGet; optedOut?: Iterable<string>; repos?: string[] } = {}): Promise<{ result: AttentionResult; text: string; notes: string[] }> {
  const optedOut = [...(opts.optedOut ?? readOptOut())]
  const { candidates, notes } = await liveCandidates(topic, { ...opts, optedOut })
  const result = matchTranscript(talk, candidates, { optedOut })
  return { result, text: cardText(result), notes }
}

// Attention funding (#575): the I/O around the pure matcher in attention-match.ts. Live candidates read
// from GitHub (state read now, never cached), the maintainer opt-out list, and the card text. Nothing
// here keeps what was said, posts or speaks on its own: the streamer asks (`suggestFromTalk`, with the
// text to match).
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type AttentionCandidate, type AttentionResult, matchTranscript } from './attention-match.js'
import { isRepoSlug } from './config.js'
import { writeAtomic } from './content/content-manifest.js'
import { osbornHomeDir } from './lib/safe-artifact-path.js'
import { type GhGet, HELP_WANTED, makeGh, matchRepos, RateLimited } from './repo-match.js'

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

/** An issue or PR from GitHub's list endpoint as a candidate; state and assignees are read now. */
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
    topics: [...topics],
  }
}

/**
 * Open issues and PRs that need help in the repos that best fit a topic. Repo choice is #564's
 * (`matchRepos`: maintained, not opted out by the repo itself); the issue state is read here, at the
 * moment of the call. A repo whose read fails is skipped, a rate limit ends the list early.
 */
export async function liveCandidates(topic: string, opts: { gh?: GhGet; optedOut?: Iterable<string>; match?: typeof matchRepos } = {}): Promise<{ candidates: AttentionCandidate[]; notes: string[] }> {
  const gh = opts.gh ?? makeGh()
  const out = new Set([...(opts.optedOut ?? readOptOut())].map((r) => r.toLowerCase()))
  const { matches, notes } = await (opts.match ?? matchRepos)(topic, { gh, limit: CANDIDATE_REPOS + out.size })
  const candidates: AttentionCandidate[] = []
  const stop = notes.slice()
  for (const m of matches.filter((x) => !out.has(x.repo.toLowerCase())).slice(0, CANDIDATE_REPOS)) {
    try {
      const [labelList, pulls] = await Promise.all([gh(`/repos/${m.repo}/labels?per_page=100`), gh(`/repos/${m.repo}/pulls?state=open&per_page=${PER_REPO}`)])
      const label = (Array.isArray(labelList) ? labelList : []).map((l: any) => String(l?.name ?? '')).find((n) => HELP_WANTED.test(n))
      const wanted = label ? await gh(`/repos/${m.repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=${PER_REPO}`) : []
      for (const it of wanted || []) {
        if (it.user?.type === 'Bot' || it.pull_request) continue
        const c = toCandidate(m.repo, [], it)
        if (c) candidates.push(c)
      }
      for (const p of pulls || []) {
        if (p.draft || p.user?.type === 'Bot' || (p.requested_reviewers?.length ?? 0) > 0) continue
        const c = toCandidate(m.repo, [], { ...p, pull_request: {} })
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

/** The card for the streamer: author needs first, review needs after, each with the quoted trigger and its link. */
export function cardText(r: AttentionResult): string {
  const line = (m: AttentionResult['author'][number]) =>
    `- ${m.repo}#${m.number} ${m.title}: heard "${m.evidence.slice(0, 160)}" (${m.topic}) https://github.com/${m.repo}/issues/${m.number}`
  const parts: string[] = []
  if (r.author.length) parts.push(`Needs an author:\n${r.author.map(line).join('\n')}`)
  if (r.review.length) parts.push(`Needs a reviewer:\n${r.review.map(line).join('\n')}`)
  return parts.join('\n\n')
}

/** One request: the text given, matched against live candidates for the topic. */
export async function suggestFromTalk(talk: string, topic: string, opts: { gh?: GhGet; optedOut?: Iterable<string>; match?: typeof matchRepos } = {}): Promise<{ result: AttentionResult; text: string; notes: string[] }> {
  const optedOut = [...(opts.optedOut ?? readOptOut())]
  const { candidates, notes } = await liveCandidates(topic, { ...opts, optedOut })
  const result = matchTranscript(talk, candidates, { optedOut })
  return { result, text: cardText(result), notes }
}

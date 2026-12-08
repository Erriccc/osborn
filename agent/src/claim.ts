// Claim parser and rule (docs/issue-flow.md) shared by the issue sweep and the feed. The streamer page's `isClaimed` (frontend/src/lib/streamer-page.ts) mirrors `claimed`; agent/tests/claim-parity.test.ts keeps them equal.
export const CLAIMED_LABEL = 'q:claimed'
const CLAIM = /^claim:\s+(\S+)\s+(\S+)\s+(\S+?)[.,;]*[ \t]*$/m
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

/** First claim line of a text. `ms` is NaN when the expiry is not a full ISO time with Z or an offset. */
export function parseClaim(body: string) {
  const m = CLAIM.exec(body ?? '')
  if (!m) return null
  return { agent: m[1], session: m[2], expiry: m[3], ms: ISO.test(m[3]) ? Date.parse(m[3]) : NaN }
}

/** The claim in the newest comment that has one (bodies oldest first). */
const latestClaim = (bodies: string[]) => [...bodies].reverse().map(parseClaim).find(Boolean) ?? null

/**
 * Whether an item is held, by the sweep's rule (docs/issue-flow.md): the `q:claimed` label or an open PR holds it; a
 * claim comment counts only on a labelled item, and an expired or malformed one frees it unless a branch or PR is in flight.
 * `expired` is the sweep's expired-claim row, or null.
 */
export function claimState({ bodies, labelled, openPr, branch, now }: { bodies: string[]; labelled: boolean; openPr: boolean; branch: boolean; now: number }) {
  const claim = latestClaim(bodies)
  const inFlight = openPr || branch
  let expired: { reason?: string; agent?: string; expiry?: string } | null = null
  if (labelled) {
    if (!claim) { if (!inFlight) expired = { reason: 'no claim comment' } }
    else if (Number.isNaN(claim.ms)) expired = { agent: claim.agent, reason: 'bad expiry' }
    else if (claim.ms < now && !inFlight) expired = { agent: claim.agent, expiry: claim.expiry }
  }
  return { claimed: labelled || openPr, claim, expired }
}

/** Issue numbers a text refers to: `#N` only, not hex colours (`#1e293b`) or other-repo refs (`owner/repo#10`). */
export const refs = (text: string): number[] => [...text.matchAll(/(?<![\w/])#(\d+)\b/g)].map((m) => +m[1])

/** The issue number in an `auto/<n>-*` branch name, else null. */
export const branchIssue = (name: string): number | null => { const m = /^auto\/(\d+)-/.exec(name); return m ? +m[1] : null }

/** Label names of a GitHub issue or PR (the API gives objects, fixtures strings). */
export const labelNames = (i: { labels?: any[] }): string[] => (i.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean)

/** Each number the PRs' titles or bodies refer to → the first PR that does (a PR's own number excluded). */
export const mentionedBy = (prs: { number?: number; title?: string; body?: string | null }[]) => {
  const m = new Map<number, number>()
  for (const p of prs) for (const n of refs(`${p.title ?? ''} ${p.body ?? ''}`)) if (n !== p.number && !m.has(n)) m.set(n, p.number)
  return m
}

/** Issues the open PRs name in their title or body, or by an `auto/<n>-*` head branch (the PR's own number excluded). */
export function openPrRefs(openPrs: { number?: number; title?: string; body?: string | null; head?: { ref?: string } }[]): Set<number> {
  const out = new Set(mentionedBy(openPrs).keys())
  for (const p of openPrs) {
    const b = branchIssue(p.head?.ref ?? '')
    if (b && b !== p.number) out.add(b)
  }
  return out
}

/** Issues with a live `auto/<n>-*` branch: a branch whose PR is closed or merged (`doneRefs`, head branch names) is finished work. */
export function liveBranchIssues(branches: string[], doneRefs: Iterable<string | undefined>): Set<number> {
  const done = new Set(doneRefs)
  return new Set(branches.filter((b) => !done.has(b)).map(branchIssue).filter((n): n is number => !!n))
}

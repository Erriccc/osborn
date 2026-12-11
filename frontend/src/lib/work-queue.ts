// The repo's work queue for the live call (#993): the owner's open questions, failing PRs, queued agent runs and runs
// that stopped without a hand-off, read with one GraphQL call and one Actions list call; plus the "taken locally" marker comments that
// make cloud agents skip an item (the issue-agent workflow looks for TAKEN_MARKER). SERVER ONLY. Never throws.
import { GITHUB_API, explicitToken, ghHeaders, githubToken } from './github-app-token'
import { redactSecrets } from './redactSecrets'
import { FOUNDER_LABEL, LOCAL_MARKER, answeredElsewhere, decidedByDocs, isBot, isNotice, openQuestion, questionLine, takenByLiveCall, type CommentLike } from './owner-questions'
import type { FounderItem } from './github-issue-mirror'

export const TAKEN_MARKER = `${LOCAL_MARKER}taken -->`
export const RELEASED_MARKER = `${LOCAL_MARKER}released -->`
/** The issue agent's workflow: the queue reads its runs, and a take may cancel only its queued ones. */
const ISSUE_AGENT_FILE = 'issue-agent.yml'
const TIMEOUT_MS = 10_000
const STOPPED_WINDOW_MS = 3 * 24 * 3600_000
const WORK_QUEUE_MAX = 20
const FOUNDER_COMMENT_MAX = 600

export interface WorkQueueItem {
  kind: 'failing-pr' | 'queued-run' | 'stopped-run'
  /** The issue or PR the item is about, when it has one (a comment can be posted there). */
  number?: number
  runId?: number
  title: string
  url: string
  /** ISO time the item has waited since: the PR's last update, the run's creation. */
  since: string
  /** One line: the failing check's name, or what the run did. */
  detail: string
  /** True only when idle adoption may take it unasked: a same-repo PR, or an issue, written by the owner or the loop's bots. */
  adoptable?: boolean
}

const clean = (t: unknown, max: number) => redactSecrets(String(t ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max)

// A cancelled check is a batch duplicate (a newer run replaced it), never a failure to fix.
const FAILED_CONCLUSIONS = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED'])
const FAILED_STATES = new Set(['FAILURE', 'ERROR'])
/** Commit statuses the PR sign-off script (#745) sets from the PR body: self-reported, so they never count as a failing check. */
export const CLAIMED_STATUSES = ['steward', 'reviewer']

// Wide enough that chatter does not bury a marker or an owner question; the workflow's own check reads every comment.
const COMMENT_WINDOW = 50
const COMMENTS = `comments(last:${COMMENT_WINDOW}){nodes{author{login __typename} body createdAt updatedAt}}`
const ITEM = `number title url author{login __typename} createdAt updatedAt labels(first:20){nodes{name}} ${COMMENTS}`
const QUERY = `query($o:String!,$n:String!){repository(owner:$o,name:$n){` +
  `pullRequests(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:ASC}){nodes{${ITEM} isDraft isCrossRepository commits(last:1){nodes{commit{statusCheckRollup{contexts(first:50){nodes{__typename ... on CheckRun{name conclusion} ... on StatusContext{context state}}}}}}}}}` +
  ` issues(states:OPEN,first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{${ITEM}}}` +
  ` labelledIssues:issues(states:OPEN,labels:["${FOUNDER_LABEL}"],first:50,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{${ITEM}}}` +
  ` labelledPrs:pullRequests(states:OPEN,labels:["${FOUNDER_LABEL}"],first:50,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{${ITEM}}}` +
  ` design:object(expression:"HEAD:docs/design"){... on Tree{entries{name object{... on Blob{text}}}}}}}`

/** A GraphQL author as a REST login (a bot's login gets its `[bot]` suffix). */
const loginOf = (a: any): string => a?.login ? `${a.login}${a.__typename === 'Bot' ? '[bot]' : ''}` : ''
/** Written by the owner or one of the loop's bots (`BOTS`). */
const trustedAuthor = (node: any, owner: string): boolean => { const l = loginOf(node?.author); return !!l && (l === owner || isBot(l)) }
/** A PR idle adoption may take: from a branch of this repo (not a fork) and written by the owner or a bot. */
const adoptablePr = (pr: any, owner: string): boolean => pr?.isCrossRepository === false && trustedAuthor(pr, owner)

/**
 * Pure: GraphQL PR nodes -> one item per PR with at least one failing check (named), oldest first. Every failing PR is
 * listed for the read-out; `adoptable` (with `owner`) marks the ones idle adoption may take.
 */
export function failingPrs(nodes: any[], owner?: string): WorkQueueItem[] {
  const out: WorkQueueItem[] = []
  for (const pr of Array.isArray(nodes) ? nodes : []) {
    const ctx: any[] = pr?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []
    const failed = ctx.filter((c) => (c?.__typename === 'CheckRun' && FAILED_CONCLUSIONS.has(c.conclusion)) || (c?.__typename === 'StatusContext' && FAILED_STATES.has(c.state) && !CLAIMED_STATUSES.includes(c.context)))
      .map((c) => clean(c.name ?? c.context, 60))
    if (!failed.length || !Number.isInteger(pr?.number)) continue
    out.push({ kind: 'failing-pr', number: pr.number, title: clean(pr.title, 120), url: String(pr.url), since: String(pr.updatedAt ?? ''), detail: `failing: ${[...new Set(failed)].slice(0, 3).join(', ')}`, adoptable: !!owner && adoptablePr(pr, owner) })
  }
  return out
}

/**
 * Pure: issue-agent workflow runs -> queued runs, and runs that stopped (failed or timed out) with no newer success or active run for the
 * same item (matched by number, else by exact title). The item number comes from the run's PR, else from the title of a dispatched run only (the App sets those).
 * `trusted(number)` marks the items idle adoption may take; without it none are.
 */
export function agentRunItems(runs: any[], nowMs: number, trusted?: (number: number) => boolean): WorkQueueItem[] {
  const list = (Array.isArray(runs) ? runs : []).filter((r) => Number.isInteger(r?.id))
  const out: WorkQueueItem[] = []
  const numberOf = (r: any): number | undefined => {
    const titled = r.event === 'workflow_dispatch' ? Number(/(?:pr|issue)-(\d+)/.exec(String(r.display_title))?.[1]) : undefined
    const num = r.pull_requests?.[0]?.number ?? titled
    return Number.isInteger(num) && num > 0 ? num : undefined
  }
  for (const r of list) {
    const number = numberOf(r)
    const base = { number, adoptable: number !== undefined && !!trusted?.(number), runId: r.id as number, title: clean(r.display_title || r.name, 120), url: String(r.html_url), since: String(r.created_at ?? '') }
    if (r.status === 'queued') { out.push({ kind: 'queued-run', ...base, detail: 'agent run queued, not started' }); continue }
    if (r.status !== 'completed' || (r.conclusion !== 'failure' && r.conclusion !== 'timed_out')) continue
    if (nowMs - Date.parse(r.updated_at ?? r.created_at) > STOPPED_WINDOW_MS) continue
    // Run titles embed the try or sha, so a newer success or active run is matched by item number (by title only when a run has none).
    const newerOk = list.some((o) => (number !== undefined ? numberOf(o) === number : o.display_title === r.display_title)
      && (o.conclusion === 'success' || o.status !== 'completed') && Date.parse(o.created_at) > Date.parse(r.created_at))
    if (!newerOk) out.push({ kind: 'stopped-run', ...base, detail: `agent run ${r.conclusion === 'timed_out' ? 'timed out' : 'failed'} without a hand-off` })
  }
  return out
}

/** Oldest first, at most WORK_QUEUE_MAX (a failing PR with a trusted "taken" marker is dropped before, in `readWorkSnapshot`). */
export const orderQueue = (items: WorkQueueItem[]): WorkQueueItem[] =>
  [...items].sort((a, b) => (Date.parse(a.since) || 0) - (Date.parse(b.since) || 0)).slice(0, WORK_QUEUE_MAX)


/** GraphQL comment nodes -> the REST shape the shared question rules read (a bot's login gets its `[bot]` suffix). */
const restComments = (node: any): CommentLike[] => (node?.comments?.nodes ?? []).filter((c: any) => c && typeof c.createdAt === 'string')
  .map((c: any) => ({ user: { login: loginOf(c.author) }, body: String(c.body ?? ''), created_at: c.createdAt, updated_at: c.updatedAt ?? c.createdAt }))

/**
 * Pure: the items waiting on the owner, from the GraphQL snapshot: an unanswered "Question for owner:" comment (the
 * ledger's rules, lib/owner-questions.ts, including #946's answered-elsewhere check) or the needs:founder label, on open
 * issues AND PRs, oldest first. `since` limits each item's returned comments to newer ones (at most 3).
 */
export function waitingOnOwner(issueNodes: any[], prNodes: any[], docs: string[], owner: string, since: string | null): FounderItem[] {
  const nodes = [...(Array.isArray(issueNodes) ? issueNodes : []).map((n) => ({ n, pr: false })), ...(Array.isArray(prNodes) ? prNodes : []).map((n) => ({ n, pr: true }))]
    .filter((x) => Number.isInteger(x.n?.number) && typeof x.n.title === 'string')
  const comments: Record<number, CommentLike[]> = {}
  for (const { n } of nodes) comments[n.number] = restComments(n)
  const decided = decidedByDocs(docs)
  const rows: Array<{ at: string; item: FounderItem }> = []
  for (const { n, pr } of nodes) {
    const q = openQuestion(comments[n.number], owner)
    const asked = !!q && !isNotice(q) && !answeredElsewhere(n.number, q, { comments, decided, owner })
    const labelled = (n.labels?.nodes ?? []).some((l: any) => l?.name === FOUNDER_LABEL)
    if (!asked && !labelled) continue
    const fresh = comments[n.number].filter((c) => !since || Date.parse(c.created_at) > Date.parse(since)).slice(-3)
      .map((c) => ({ author: String(c.user?.login ?? '').slice(0, 60), at: c.created_at, text: clean(c.body, FOUNDER_COMMENT_MAX) }))
    const item: FounderItem = { number: n.number, kind: pr ? 'pr' : 'issue', title: clean(n.title, 200), url: String(n.url), updatedAt: String(n.updatedAt ?? ''), comments: fresh, ...(asked ? { question: clean(questionLine(q!), FOUNDER_COMMENT_MAX) } : {}) }
    rows.push({ at: asked ? q!.created_at : String(n.createdAt ?? ''), item })
  }
  return rows.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0)).map((r) => r.item)
}

/**
 * PR nodes without a live "taken" marker from the owner or the App (anyone else's marker is ignored). `owner` is the
 * repo slug's owner: for an org repo no person matches it, so only the App's markers count (fails safe: nothing skipped wrongly).
 */
export const notTaken = (nodes: any[], owner: string, nowMs: number): any[] => (Array.isArray(nodes) ? nodes : []).filter((n) => !takenByLiveCall(restComments(n), owner, nowMs))

const uniqueByNumber = (...lists: any[][]): any[] => [...new Map(lists.flatMap((l) => (Array.isArray(l) ? l : [])).map((n) => [n?.number, n])).values()]

export interface WorkSnapshot { questions: FounderItem[]; queue: WorkQueueItem[] }

/**
 * Everything the pause read-out needs from one pass: the owner's open questions and the work queue. One GraphQL call,
 * plus one Actions list call when `runs` (the questions-only read skips it). Null when GitHub cannot be read.
 */
export async function readWorkSnapshot(repo: string, { since = null, runs = true }: { since?: string | null; runs?: boolean } = {}, fetchFn: typeof fetch = fetch, nowMs = Date.now()): Promise<WorkSnapshot | null> {
  const tok = await githubToken(repo)
  if (!tok) return null
  const [owner, name] = repo.split('/')
  try {
    const [gql, runRes] = await Promise.all([
      fetchFn(`${GITHUB_API}/graphql`, { method: 'POST', headers: { ...ghHeaders(tok), 'Content-Type': 'application/json' }, body: JSON.stringify({ query: QUERY, variables: { o: owner, n: name } }), signal: AbortSignal.timeout(TIMEOUT_MS) }),
      runs ? fetchFn(`${GITHUB_API}/repos/${repo}/actions/workflows/${ISSUE_AGENT_FILE}/runs?per_page=50`, { headers: ghHeaders(tok), signal: AbortSignal.timeout(TIMEOUT_MS) }) : Promise.resolve(null),
    ])
    if (!gql.ok || (runRes && !runRes.ok)) return null
    const g: any = await gql.json()
    const repoNode = g?.data?.repository
    if (!repoNode) return null
    const r: any = runRes ? await runRes.json() : null
    const prNodes = Array.isArray(repoNode.pullRequests?.nodes) ? repoNode.pullRequests.nodes : []
    const issueNodes = Array.isArray(repoNode.issues?.nodes) ? repoNode.issues.nodes : []
    // A run's item may be adopted only when it names an open issue or PR this snapshot shows as trusted.
    const trusted = new Set<number>([...issueNodes.filter((n: any) => trustedAuthor(n, owner)), ...prNodes.filter((n: any) => adoptablePr(n, owner))].map((n: any) => n.number))
    const items = uniqueByNumber(issueNodes, prNodes)
    const free = new Set<number>(notTaken(items, owner, nowMs).map((n: any) => n.number))
    const taken = new Set<number>(items.map((n: any) => n.number).filter((n: number) => !free.has(n)))
    const docs = (repoNode.design?.entries ?? []).filter((e: any) => /\.md$/.test(String(e?.name)) && typeof e?.object?.text === 'string').map((e: any) => e.object.text as string)
    return {
      // The label's own lists keep a needs:founder item that fell out of the newest 100 issues or the oldest 50 PRs.
      questions: waitingOnOwner(uniqueByNumber(issueNodes, repoNode.labelledIssues?.nodes), uniqueByNumber(prNodes, repoNode.labelledPrs?.nodes), docs, owner, since),
      queue: runs ? orderQueue([...failingPrs(notTaken(prNodes, owner, nowMs), owner), ...agentRunItems(r?.workflow_runs, nowMs, (n) => trusted.has(n)).filter((i) => i.number === undefined || !taken.has(i.number))]) : [],
    }
  } catch { return null }
}

export type TakeResult = { ok: true; cancelled: boolean; commented: boolean } | { ok: false; error: string }

const TAKE_RACE_MS = 5 * 60_000
const TAKE_TEXT = 'Automated note, not an answer from the owner: a live Osborn call took this to work on locally. Cloud agents are asked to skip it until it is released.'
const RELEASE_TEXT = 'Automated note, not an answer from the owner: the live Osborn call released this.'

/**
 * The hand-off as it may go public: follow-through's scrub (secrets, local paths, emails), one line. Imported lazily:
 * follow-through -> github-issue-mirror -> work-queue would be an import cycle at load time.
 */
const releaseNote = async (note: unknown): Promise<string> => (await import('./follow-through')).scrubText(String(note ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '))

/**
 * Takes an item for the live call: posts the "taken locally" marker comment on its issue or PR (so cloud agents skip
 * it) and, when `runId` names this item's own issue-agent run that is still QUEUED, cancels it (a running one, another
 * workflow's, or another item's is never cancelled). Public repos only: `repoPrivate` is `authorizeFollowThrough`'s read; the default posts nothing.
 */
export async function takeItem(repo: string, input: { number: number; runId?: number }, fetchFn: typeof fetch = fetch, repoPrivate = true): Promise<TakeResult> {
  if (repoPrivate) return { ok: false, error: 'not a public repo' }
  const tok = explicitToken() ?? (await githubToken(repo))
  if (!tok) return { ok: false, error: 'no GitHub token' }
  let commented = false
  let cancelled = false
  // Re-read just before posting: another live call may have taken it since the snapshot this take came from.
  try {
    const owner = repo.split('/')[0]
    let all: CommentLike[] = []
    const readSignal = AbortSignal.timeout(TIMEOUT_MS) // one budget for the whole read, not one per page
    for (let page = 1; page <= 30; page++) {
      const res = await fetchFn(`${GITHUB_API}/repos/${repo}/issues/${input.number}/comments?per_page=100&page=${page}`, { headers: ghHeaders(tok), signal: readSignal })
      if (!res.ok) return { ok: false, error: `github ${res.status}` }
      const batch = await res.json()
      if (!Array.isArray(batch)) break
      all = all.concat(batch)
      if (batch.length < 100) break
    }
    // Only a recent marker refuses: that is a race with another live call. An older one may be this call's own,
    // left by a crash or a failed release, and the snapshot filter already hides taken items from adoption.
    if (takenByLiveCall(all, owner, Date.now(), TAKE_RACE_MS)) return { ok: false, error: 'already taken' }
  } catch { return { ok: false, error: 'github unavailable' } }
  try {
    const c = await fetchFn(`${GITHUB_API}/repos/${repo}/issues/${input.number}/comments`, { method: 'POST', headers: { ...ghHeaders(tok), 'Content-Type': 'application/json' }, body: JSON.stringify({ body: `${TAKEN_MARKER}\n${TAKE_TEXT}` }), signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!c.ok) return { ok: false, error: `github ${c.status}` }
    commented = true
  } catch {
    // The request may have reached GitHub before our side timed out: report the take as made, so a retry is not
    // refused as "already taken" by our own marker (a release posts its note either way).
    commented = true
  }
  // Once the marker is posted the take stands (so it is released later), even when the cancel below fails.
  try {
    if (input.runId) {
      const j = await issueAgentRun(repo, input.runId, tok, fetchFn)
      // Only the taken item's own run: a run for another issue or PR is never cancelled by this take.
      const runNumber = j?.pull_requests?.[0]?.number ?? Number(/(?:pr|issue)-(\d+)/.exec(String(j?.display_title))?.[1])
      if (j?.status === 'queued' && runNumber === input.number) cancelled = (await fetchFn(`${GITHUB_API}/repos/${repo}/actions/runs/${input.runId}/cancel`, { method: 'POST', headers: ghHeaders(tok), signal: AbortSignal.timeout(TIMEOUT_MS) })).ok
    }
  } catch { if (!commented) return { ok: false, error: 'github unavailable' } }
  return { ok: true, cancelled, commented }
}

/** The run when it is one of the issue agent's (the only workflow a take may cancel or a release re-run), else null. */
async function issueAgentRun(repo: string, runId: number, tok: string, fetchFn: typeof fetch): Promise<any | null> {
  const run = await fetchFn(`${GITHUB_API}/repos/${repo}/actions/runs/${runId}`, { headers: ghHeaders(tok), signal: AbortSignal.timeout(TIMEOUT_MS) })
  const j: any = run.ok ? await run.json() : null
  return String(j?.path ?? '').split('@')[0] === `.github/workflows/${ISSUE_AGENT_FILE}` ? j : null
}

/**
 * Posts the hand-off comment that releases an item and, when `runId` names the issue-agent run the take cancelled,
 * re-runs it (same inputs and trigger), so the cloud work the take stopped starts again. Public repos only, as in `takeItem`.
 */
export async function releaseItem(repo: string, number: number, note: string, fetchFn: typeof fetch = fetch, repoPrivate = true, runId?: number): Promise<{ ok: boolean; error?: string; restarted?: boolean }> {
  if (repoPrivate) return { ok: false, error: 'not a public repo' }
  const tok = explicitToken() ?? (await githubToken(repo))
  if (!tok) return { ok: false, error: 'no GitHub token' }
  try {
    const text = await releaseNote(note)
    const c = await fetchFn(`${GITHUB_API}/repos/${repo}/issues/${number}/comments`, { method: 'POST', headers: { ...ghHeaders(tok), 'Content-Type': 'application/json' }, body: JSON.stringify({ body: `${RELEASED_MARKER}\n${RELEASE_TEXT}${text ? ` ${text}` : ''}` }), signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!c.ok) return { ok: false, error: `github ${c.status}` }
    let restarted = false
    try {
      const run = runId ? await issueAgentRun(repo, runId, tok, fetchFn) : null
      if (run?.status === 'completed' && run.conclusion === 'cancelled') restarted = (await fetchFn(`${GITHUB_API}/repos/${repo}/actions/runs/${runId}/rerun`, { method: 'POST', headers: ghHeaders(tok), signal: AbortSignal.timeout(TIMEOUT_MS) })).ok
    } catch { /* the release stands; the sweep still sees the stopped item */ }
    return { ok: true, restarted }
  } catch { return { ok: false, error: 'github unavailable' } }
}

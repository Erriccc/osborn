// The repo's work queue for the live call (#993): failing PRs, queued agent runs and runs that stopped without a
// hand-off, read with one GraphQL call and one Actions list call; plus the "taken locally" marker comments that
// make cloud agents skip an item (the issue-agent workflow looks for TAKEN_MARKER). SERVER ONLY. Never throws.
import { GITHUB_API, explicitToken, ghHeaders, githubToken } from './github-app-token'
import { redactSecrets } from './redactSecrets'

export const TAKEN_MARKER = '<!-- osborn-local:taken -->'
export const RELEASED_MARKER = '<!-- osborn-local:released -->'
const TIMEOUT_MS = 10_000
const STOPPED_WINDOW_MS = 3 * 24 * 3600_000
export const WORK_QUEUE_MAX = 20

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
}

const clean = (t: unknown, max: number) => redactSecrets(String(t ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max)

// A cancelled check is a batch duplicate (a newer run replaced it), never a failure to fix.
const FAILED_CONCLUSIONS = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED'])
const FAILED_STATES = new Set(['FAILURE', 'ERROR'])

const QUERY = `query($o:String!,$n:String!){repository(owner:$o,name:$n){pullRequests(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:ASC}){nodes{number title url updatedAt isDraft commits(last:1){nodes{commit{statusCheckRollup{contexts(first:50){nodes{__typename ... on CheckRun{name conclusion} ... on StatusContext{context state}}}}}}}}}}}`

/** Pure: GraphQL PR nodes -> one item per PR with at least one failing check (named), oldest first. */
export function failingPrs(nodes: any[]): WorkQueueItem[] {
  const out: WorkQueueItem[] = []
  for (const pr of Array.isArray(nodes) ? nodes : []) {
    const ctx: any[] = pr?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []
    const failed = ctx.filter((c) => (c?.__typename === 'CheckRun' && FAILED_CONCLUSIONS.has(c.conclusion)) || (c?.__typename === 'StatusContext' && FAILED_STATES.has(c.state)))
      .map((c) => clean(c.name ?? c.context, 60))
    if (!failed.length || !Number.isInteger(pr?.number)) continue
    out.push({ kind: 'failing-pr', number: pr.number, title: clean(pr.title, 120), url: String(pr.url), since: String(pr.updatedAt ?? ''), detail: `failing: ${[...new Set(failed)].slice(0, 3).join(', ')}` })
  }
  return out
}

/** Pure: issue-agent workflow runs -> queued runs, and runs that stopped (failed or timed out) with no newer success for the same title. */
export function agentRunItems(runs: any[], nowMs: number): WorkQueueItem[] {
  const list = (Array.isArray(runs) ? runs : []).filter((r) => Number.isInteger(r?.id))
  const out: WorkQueueItem[] = []
  for (const r of list) {
    const num = r.pull_requests?.[0]?.number ?? Number(/(?:pr|issue)-(\d+)/.exec(String(r.display_title))?.[1]) ?? undefined
    const number = Number.isInteger(num) && num > 0 ? num : undefined
    const base = { number, runId: r.id as number, title: clean(r.display_title || r.name, 120), url: String(r.html_url), since: String(r.created_at ?? '') }
    if (r.status === 'queued') { out.push({ kind: 'queued-run', ...base, detail: 'agent run queued, not started' }); continue }
    if (r.status !== 'completed' || (r.conclusion !== 'failure' && r.conclusion !== 'timed_out')) continue
    if (nowMs - Date.parse(r.updated_at ?? r.created_at) > STOPPED_WINDOW_MS) continue
    const newerOk = list.some((o) => o.display_title === r.display_title && o.conclusion === 'success' && Date.parse(o.created_at) > Date.parse(r.created_at))
    if (!newerOk) out.push({ kind: 'stopped-run', ...base, detail: `agent run ${r.conclusion === 'timed_out' ? 'timed out' : 'failed'} without a hand-off` })
  }
  return out
}

/** Oldest first; a PR or run that already has a "taken" marker is dropped by the caller. At most WORK_QUEUE_MAX. */
export const orderQueue = (items: WorkQueueItem[]): WorkQueueItem[] =>
  [...items].sort((a, b) => (Date.parse(a.since) || 0) - (Date.parse(b.since) || 0)).slice(0, WORK_QUEUE_MAX)

/** The queue, or null when GitHub cannot be read. One GraphQL call and one Actions list call. */
export async function listWorkQueue(repo: string, fetchFn: typeof fetch = fetch, nowMs = Date.now()): Promise<WorkQueueItem[] | null> {
  const tok = await githubToken(repo)
  if (!tok) return null
  const [owner, name] = repo.split('/')
  try {
    const [gql, runs] = await Promise.all([
      fetchFn(`${GITHUB_API}/graphql`, { method: 'POST', headers: { ...ghHeaders(tok), 'Content-Type': 'application/json' }, body: JSON.stringify({ query: QUERY, variables: { o: owner, n: name } }), signal: AbortSignal.timeout(TIMEOUT_MS) }),
      fetchFn(`${GITHUB_API}/repos/${repo}/actions/workflows/issue-agent.yml/runs?per_page=50`, { headers: ghHeaders(tok), signal: AbortSignal.timeout(TIMEOUT_MS) }),
    ])
    if (!gql.ok || !runs.ok) return null
    const g: any = await gql.json()
    const r: any = await runs.json()
    return orderQueue([...failingPrs(g?.data?.repository?.pullRequests?.nodes), ...agentRunItems(r?.workflow_runs, nowMs)])
  } catch { return null }
}

export type TakeResult = { ok: true; cancelled: boolean; commented: boolean } | { ok: false; error: string }

/**
 * Takes an item for the live call: posts the "taken locally" marker comment on its issue or PR (so cloud agents skip
 * it) and, when `runId` names a run that is still QUEUED, cancels it (a running one is never cancelled).
 */
export async function takeItem(repo: string, input: { number?: number; runId?: number }, fetchFn: typeof fetch = fetch): Promise<TakeResult> {
  const tok = explicitToken() ?? (await githubToken(repo))
  if (!tok) return { ok: false, error: 'no GitHub token' }
  let commented = false
  let cancelled = false
  try {
    if (input.number) {
      const c = await fetchFn(`${GITHUB_API}/repos/${repo}/issues/${input.number}/comments`, { method: 'POST', headers: { ...ghHeaders(tok), 'Content-Type': 'application/json' }, body: JSON.stringify({ body: `${TAKEN_MARKER}\nTaken locally by a live Osborn call. Cloud agents skip this until it is released.` }), signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!c.ok) return { ok: false, error: `github ${c.status}` }
      commented = true
    }
    if (input.runId) {
      const run = await fetchFn(`${GITHUB_API}/repos/${repo}/actions/runs/${input.runId}`, { headers: ghHeaders(tok), signal: AbortSignal.timeout(TIMEOUT_MS) })
      const status = run.ok ? ((await run.json()) as any)?.status : null
      if (status === 'queued') cancelled = (await fetchFn(`${GITHUB_API}/repos/${repo}/actions/runs/${input.runId}/cancel`, { method: 'POST', headers: ghHeaders(tok), signal: AbortSignal.timeout(TIMEOUT_MS) })).ok
    }
    return { ok: true, cancelled, commented }
  } catch { return { ok: false, error: 'github unavailable' } }
}

/** Posts the hand-off comment that releases an item. */
export async function releaseItem(repo: string, number: number, note: string, fetchFn: typeof fetch = fetch): Promise<{ ok: boolean; error?: string }> {
  const tok = explicitToken() ?? (await githubToken(repo))
  if (!tok) return { ok: false, error: 'no GitHub token' }
  try {
    const c = await fetchFn(`${GITHUB_API}/repos/${repo}/issues/${number}/comments`, { method: 'POST', headers: { ...ghHeaders(tok), 'Content-Type': 'application/json' }, body: JSON.stringify({ body: `${RELEASED_MARKER}\nReleased by the live Osborn call. ${clean(note, 600)}` }), signal: AbortSignal.timeout(TIMEOUT_MS) })
    return c.ok ? { ok: true } : { ok: false, error: `github ${c.status}` }
  } catch { return { ok: false, error: 'github unavailable' } }
}

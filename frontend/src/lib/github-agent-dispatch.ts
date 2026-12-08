/**
 * github-agent-dispatch.ts — the receiver half of the central agent workflow (#948).
 * The osborn-voice-native App's webhook (issues, issue_comment) lands on
 * /api/github/webhook; `decideDispatch` applies the trigger rules and
 * `dispatchToCentral` sends a `repository_dispatch` to the central repo, whose
 * workflow (.github/workflow-proposals/central-agent.yml) does the work.
 * Server-only. Design and security model: docs/central-agent-workflow.md.
 */
import { ghHeaders, GITHUB_API, mintInstallationToken } from './github-app-token'
import { USER_REPORT_LABEL } from './github-issue-mirror'
import { validRepo } from './follow-through'

// A fixed literal on purpose (not github-issue-mirror's env-driven REPO): a retargeted mirror must not retarget the dispatch.
const CENTRAL_REPO = 'Erriccc/osborn'
const DISPATCH_EVENT = 'external-agent'

export type Decision =
  | { run: true; repo: string; number: number; isPr: boolean; trigger: 'opened' | 'comment'; commentId: number | null }
  | { run: false; reason: string }

interface Payload {
  action?: string
  sender?: { login?: string; type?: string }
  repository?: { full_name?: string; owner?: { login?: string } }
  issue?: { number?: number; user?: { login?: string }; pull_request?: unknown; labels?: { name?: string }[] }
  comment?: { id?: number; body?: string; user?: { login?: string } }
}

/**
 * Same rules as the per-repo workflow: an issue the owner opened, or an owner comment
 * starting "/agent"; never a label, a bot, another account, or the central repo itself
 * (its own issue-agent.yml handles that). `owners` is the allowlist of accounts whose
 * repos may be run, and the only accounts whose words start a run.
 */
export function decideDispatch(event: string, p: Payload, owners: string[]): Decision {
  const no = (reason: string): Decision => ({ run: false, reason })
  const repo = p.repository?.full_name ?? ''
  const sender = p.sender?.login ?? ''
  if (!validRepo(repo)) return no('bad repository')
  if (repo.toLowerCase() === CENTRAL_REPO.toLowerCase()) return no('central repo runs its own workflow')
  if (!owners.includes(p.repository?.owner?.login ?? '')) return no('repository owner not allowed')
  if (p.sender?.type === 'Bot' || !owners.includes(sender)) return no('sender is not an owner')
  const number = p.issue?.number
  if (!Number.isInteger(number) || (number as number) < 1) return no('no issue number')
  const isPr = !!p.issue?.pull_request
  if (event === 'issues') {
    if (p.action !== 'opened') return no('not an opened issue')
    if (p.issue?.user?.login !== sender) return no('issue not opened by the sender')
    if (p.issue?.labels?.some((l) => l.name === USER_REPORT_LABEL)) return no('user-report label')
    return { run: true, repo, number: number as number, isPr: false, trigger: 'opened', commentId: null }
  }
  if (event === 'issue_comment') {
    if (p.action !== 'created') return no('not a new comment')
    if (p.comment?.user?.login !== sender) return no('comment not written by the sender')
    if (!/^\/agent(\s|$)/.test(p.comment?.body ?? '')) return no('not an /agent comment')
    return { run: true, repo, number: number as number, isPr, trigger: 'comment', commentId: p.comment?.id ?? null }
  }
  return no('event not handled')
}

async function post(path: string, body: unknown, bearer: string): Promise<Response> {
  return fetch(`${GITHUB_API}${path}`, { method: 'POST', headers: { ...ghHeaders(bearer, 'voice-native-report-mirror'), 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) })
}

/**
 * Sends the dispatch with a token minted for the central repo alone and `contents: write`
 * (what repository_dispatch needs), so the sender is the App and the workflow can tell
 * it from a person. The payload carries only the repo, number and comment id: no text
 * from the issue travels, the workflow reads it itself with the target-scoped token.
 */
export async function dispatchToCentral(d: Extract<Decision, { run: true }>, creds: { clientId: string; privateKey: string }): Promise<{ ok: boolean; status: number }> {
  const t = await mintInstallationToken(creds, CENTRAL_REPO, { contents: 'write' })
  if (!t) return { ok: false, status: 0 }
  const res = await post(`/repos/${CENTRAL_REPO}/dispatches`, {
    event_type: DISPATCH_EVENT,
    client_payload: { repo: d.repo, number: d.number, is_pr: d.isPr, trigger: d.trigger, comment_id: d.commentId },
  }, t.token)
  return { ok: res.status === 204, status: res.status }
}

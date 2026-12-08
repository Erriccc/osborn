/**
 * github-agent-dispatch.ts — the receiver half of the central agent workflow (#948).
 * The osborn-voice-native App's webhook (issues, issue_comment) lands on
 * /api/github/webhook; `decideDispatch` applies the trigger rules and
 * `dispatchToCentral` sends a `repository_dispatch` to the central repo, whose
 * workflow (.github/workflow-proposals/central-agent.yml) does the work.
 * Server-only. Design and security model: docs/central-agent-workflow.md.
 */
import { createSign } from 'node:crypto'
import { ghHeaders, GITHUB_API } from './github-app-token'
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

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url')

/** The App's own JWT (RS256, 9 minutes), used only to ask for installation tokens. */
export function appJwt(appId: string, privateKeyPem: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const body = b64u(JSON.stringify({ iat: nowSec - 30, exp: nowSec + 9 * 60, iss: appId }))
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKeyPem)
  return `${head}.${body}.${b64u(sig)}`
}

async function gh(path: string, init: RequestInit, bearer: string): Promise<Response> {
  return fetch(`${GITHUB_API}${path}`, { ...init, headers: { ...ghHeaders(bearer, 'voice-native-report-mirror'), 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10_000) })
}

/**
 * Sends the dispatch with a token minted for the central repo alone and `contents: write`
 * (what repository_dispatch needs), so the sender is the App and the workflow can tell
 * it from a person. The payload carries only the repo, number and comment id: no text
 * from the issue travels, the workflow reads it itself with the target-scoped token.
 */
export async function dispatchToCentral(d: Extract<Decision, { run: true }>, appId: string, privateKeyPem: string): Promise<{ ok: boolean; status: number }> {
  const jwt = appJwt(appId, privateKeyPem)
  const inst = await gh(`/repos/${CENTRAL_REPO}/installation`, {}, jwt)
  if (!inst.ok) return { ok: false, status: inst.status }
  const { id } = (await inst.json()) as { id: number }
  const tok = await gh(`/app/installations/${id}/access_tokens`, {
    method: 'POST',
    body: JSON.stringify({ repositories: [CENTRAL_REPO.split('/')[1]], permissions: { contents: 'write' } }),
  }, jwt)
  if (!tok.ok) return { ok: false, status: tok.status }
  const { token } = (await tok.json()) as { token: string }
  const res = await gh(`/repos/${CENTRAL_REPO}/dispatches`, {
    method: 'POST',
    body: JSON.stringify({
      event_type: DISPATCH_EVENT,
      client_payload: { repo: d.repo, number: d.number, is_pr: d.isPr, trigger: d.trigger, comment_id: d.commentId },
    }),
  }, token)
  return { ok: res.status === 204, status: res.status }
}

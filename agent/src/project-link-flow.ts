/**
 * project-link-flow.ts — the spoken offer to link a project to a GitHub repo on the server (#653).
 *
 * Pure, with the server call injected. `planLinkOffer` turns the server's `status` and `suggest` answers into one
 * question and the change a yes would make; `applyLinkPending` makes that change only after the yes (index.ts holds
 * the yes/no window). Nothing is linked without the confirmation, and a created repo is private (the server decides).
 */
import type { ProjectRepoReply } from './follow-through-client.js'

export type LinkPending =
  | { kind: 'server-link'; projectId: string; repo: string }
  | { kind: 'server-create'; projectId: string; name: string }

export interface LinkStatus { linked?: boolean; repo?: string; projectId?: string }
export interface LinkCandidate { repo: string; private?: boolean; reason?: 'origin' | 'name' | 'other' }
export interface LinkSuggestion { linked?: boolean; repo?: string; candidates?: LinkCandidate[] }

const REPO_RE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/

/** A folder name as a GitHub repo name: letters, digits, `_`, `.`, `-`, at most 100. */
export function repoNameFor(name: string): string {
  const s = String(name || '').replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 100)
  return s || 'project'
}

/**
 * What to say for a project with no confirmed link, and the change a spoken yes makes. Linked: nothing. A suggested
 * repo (the origin, or one named like the project): link it. None: create a new private repo named after the project.
 */
export function planLinkOffer(status: LinkStatus, suggestion: LinkSuggestion | null | undefined, name: string, projectId = status?.projectId ?? ''): { say: string; pending?: LinkPending } {
  if (status?.linked || suggestion?.linked) return { say: '' }
  const candidate = (suggestion?.candidates ?? []).find((c) => c && typeof c.repo === 'string' && REPO_RE.test(c.repo) && c.reason !== 'other')
  if (candidate) {
    return { say: `Link the ${name} project to ${candidate.repo} for filing issues? Say yes to confirm.`, pending: { kind: 'server-link', projectId, repo: candidate.repo } }
  }
  const repoName = repoNameFor(name)
  return { say: `${name} has no GitHub repo linked. Create a new PRIVATE repo called ${repoName}? Say yes to confirm.`, pending: { kind: 'server-create', projectId, name: repoName } }
}

/** Makes the confirmed change; the result and the line to speak. */
export async function runLinkPending(pending: LinkPending, call: (body: Record<string, unknown>) => Promise<ProjectRepoReply>): Promise<{ ok: boolean; repo?: string; say: string }> {
  const create = pending.kind === 'server-create'
  const body = create
    ? { action: 'create', projectId: pending.projectId, name: pending.name, confirmed: true }
    : { action: 'confirm', projectId: pending.projectId, repo: pending.repo, confirmed: true }
  let reply: ProjectRepoReply
  try { reply = await call(body) } catch { reply = { ok: false, detail: 'request failed' } }
  const okData = 'data' in reply ? reply.data : null
  const repo = okData && typeof okData.repo === 'string' && REPO_RE.test(okData.repo) ? okData.repo : undefined
  if (okData && okData.linked === true && repo) {
    return { ok: true, repo, say: create ? `Done. I created the private repo ${repo} and linked this project to it for filing issues.` : `Done. This project is linked to ${repo} for filing issues.` }
  }
  const taken = 'detail' in reply && /already linked/.test(reply.detail) ? ' This project is already linked to another repo.' : ''
  return { ok: false, say: `${create ? 'Creating the repo' : 'Linking the repo'} failed, so nothing is linked.${taken} Your follow-through items stay in your local backlog.` }
}

/** The line to speak after the confirmed change. */
export async function applyLinkPending(pending: LinkPending, call: (body: Record<string, unknown>) => Promise<ProjectRepoReply>): Promise<string> {
  return (await runLinkPending(pending, call)).say
}

/**
 * follow-through-client.ts — files open items through the frontend (#378).
 *
 * Same shape as checkPhoneCode (phone-code.ts): POST to the frontend with the
 * machine's sync token, read the reply strictly, collapse every failure to
 * 'error'. The GitHub token never lives on this machine. Items stay open on
 * anything but a clean reply.
 */
import { HIDDEN_CHARS } from './lib/validate.js'
import { redactSecrets } from './content/secret-rules.js'
import { isRepoSlug } from './config.js'
import { MAX_ITEM_CHARS, MAX_PLAN_BODY, type LoopOrigin, type LoopSource } from './loops-ledger.js'
import type { TangentSnapshot } from './tangent-snapshot.js'
import type { TestedChangeDetail } from './tested-change.js'

export interface FollowThroughItem {
  /** loopKey: 12 hex, the dedup key in the issue body. */
  key: string
  kind: string
  text: string
  source: LoopSource
  origin: LoopOrigin
  turn?: number
  /** `tested_change` only: the issue's sections (#373). */
  detail?: TestedChangeDetail
  /** `tangent` only: decisions, open questions and running work (#884). */
  snapshot?: TangentSnapshot
  /** `plan_file`: the file's opening lines, used for a private repo and held back from any other (#451). `osborn_report`: the capture's evidence, kept for Osborn's own repo (#583). */
  body?: string
  /** `plan_file` only: its issue is already filed; edit that issue instead of skipping it. */
  update?: boolean
}

export interface FollowThroughResult {
  key: string
  action: 'created' | 'updated' | 'skipped' | 'held' | 'error'
  url?: string
  /** `held`: why the server kept it off GitHub (#653). */
  why?: 'security' | 'public' | 'unjudged'
}

/** The route's results; `repo` is the project's linked repo as the server reports it (informational, logged only). */
export type FollowThroughResults = FollowThroughResult[] & { repo?: string }

const KEY_RE = /^[0-9a-f]{12}$/
const GITHUB_URL_RE = /^https:\/\/github\.com\//
const ACTIONS = new Set(['created', 'updated', 'skipped', 'held', 'error'])
const WHYS = new Set(['security', 'public', 'unjudged'])
const DETAIL_MAX = 200
const FOLLOW_THROUGH_TIMEOUT_MS = 15_000

/** Redacted, one line, short: what may leave the machine for an item. The frontend scrubs paths and emails again. */
export function outboundText(text: string): string {
  const t = redactSecrets(String(text || '')).replace(/\s+/g, ' ').trim()
  return t.length > MAX_ITEM_CHARS ? t.slice(0, MAX_ITEM_CHARS - 1) + '…' : t
}

/** A plan excerpt as it may leave the machine: secrets redacted, line breaks kept, control characters dropped, short. */
const outboundBody = (text: string): string =>
  redactSecrets(String(text || '')).replace(HIDDEN_CHARS, '').trim().slice(0, MAX_PLAN_BODY)

/** A tested change's sections, each string redacted and clipped like the item text; test paths pass as they are (the route checks them). */
export const outboundDetail = (d: TestedChangeDetail): TestedChangeDetail => ({
  steps: d.steps.map(outboundText).filter(Boolean), doneWhen: d.doneWhen.map(outboundText).filter(Boolean), tests: d.tests,
  ...(d.unfinished ? { unfinished: outboundText(d.unfinished) } : {}), ...(d.result ? { result: d.result } : {}),
})

/** A tangent's snapshot lines, redacted and clipped like the item text. */
export const outboundSnapshot = (s: TangentSnapshot): TangentSnapshot => ({
  decisions: s.decisions.map(outboundText).filter(Boolean), openQuestions: s.openQuestions.map(outboundText).filter(Boolean), running: s.running.map(outboundText).filter(Boolean),
})

/** A JSON POST to a follow-through route, signed with the machine's sync token. */
export const postToFrontend = (fetchFn: typeof fetch, url: string, syncToken: string, body: unknown, timeoutMs: number) => fetchFn(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(timeoutMs),
})

/**
 * A failure detail safe to log: one line (control characters become spaces), secrets redacted, the sync token
 * removed wherever it appears, length capped. Every `onFailure` detail goes through it.
 */
export function safeDetail(s: string, syncToken?: string): string {
  let t = String(s ?? '')
  if (syncToken) t = t.split(syncToken).join('[sync token]')
  t = redactSecrets(t.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')).replace(/\s+/g, ' ').trim()
  if (syncToken) t = t.split(syncToken).join('[sync token]')
  return t.length > DETAIL_MAX ? t.slice(0, DETAIL_MAX - 1) + '…' : t
}

/** A refused reply as a log detail: the HTTP status and the route's own reason ("not allowed", "repo not allowed", ...). */
export const refusalDetail = (status: number, body: any): string =>
  `http ${status}${typeof body?.error === 'string' ? `: ${body.error.slice(0, 80)}` : ''}`

/** The route's answer when the project has no confirmed repo link (#653): nothing was sent to GitHub. */
const isNeedsLink = (status: number, body: any): boolean => status === 409 && body?.error === 'needs link'

/** The `onFailure` detail of a needs-link answer, so a caller can tell it from other failures. */
export const NEEDS_LINK_DETAIL = 'http 409: needs link'

const failureMessage = (err: unknown): string => `request failed: ${err instanceof Error ? err.message : 'unknown'}`

/** The frontend's answer to POST /api/follow-through, read strictly: anything unexpected is an error; 409 `needs link` is its own answer. */
export function readFollowThroughReply(status: number, body: unknown): FollowThroughResults | 'error' | 'needs-link' {
  if (isNeedsLink(status, body)) return 'needs-link'
  if (status !== 200) return 'error'
  const results = (body as { results?: unknown } | null)?.results
  if (!Array.isArray(results)) return 'error'
  const out: FollowThroughResults = []
  for (const r of results as any[]) {
    if (!r || typeof r.key !== 'string' || !KEY_RE.test(r.key) || !ACTIONS.has(r.action)) return 'error'
    if ((r.action === 'created' || r.action === 'updated' || r.action === 'skipped') && !(typeof r.url === 'string' && GITHUB_URL_RE.test(r.url))) return 'error'
    out.push({ key: r.key, action: r.action, ...(typeof r.url === 'string' ? { url: r.url } : {}), ...(WHYS.has(r.why) ? { why: r.why } : {}) })
  }
  const repo = (body as { repo?: unknown }).repo
  if (typeof repo === 'string' && isRepoSlug(repo)) out.repo = repo
  return out
}

/**
 * Asks the frontend to file `items` for project `projectId`. The server files into the repo the user confirmed for
 * that project (#653); no repo is ever sent. The machine's sync token proves which account is asking.
 */
export async function postFollowThrough(
  frontendUrl: string,
  syncToken: string | undefined,
  projectId: string,
  items: FollowThroughItem[],
  fetchFn: typeof fetch = fetch,
  timeoutMs = FOLLOW_THROUGH_TIMEOUT_MS,
  onFailure?: (detail: string) => void,
): Promise<FollowThroughResults | 'error' | 'needs-link'> {
  // Every item leaves through here, so redaction cannot be bypassed by a caller.
  const sent = items.map((i) => ({ ...i, text: outboundText(i.text), ...(i.detail ? { detail: outboundDetail(i.detail) } : {}), ...(i.snapshot ? { snapshot: outboundSnapshot(i.snapshot) } : {}), ...(i.body ? { body: outboundBody(i.body) } : {}) })).filter((i) => i.text)
  if (!syncToken || !frontendUrl || !projectId || !sent.length) return 'error'
  try {
    const r = await postToFrontend(fetchFn, `${frontendUrl}/api/follow-through`, syncToken, { projectId, items: sent }, timeoutMs)
    const body = await r.json().catch(() => null)
    const reply = readFollowThroughReply(r.status, body)
    // "not allowed" = not an admin account, "repo not allowed" = the linked repo lost push or issues access.
    if (reply === 'error') onFailure?.(safeDetail(refusalDetail(r.status, body), syncToken))
    return reply
  } catch (err) {
    onFailure?.(safeDetail(failureMessage(err), syncToken))
    return 'error'
  }
}

export interface KnownIssue { number: number; title: string; state: 'open' | 'closed'; notPlanned?: boolean; url: string }

/**
 * The linked repo's recent issues, open and closed, for the issue filer's duplicate check. Null on any failure (the
 * flush then files nothing); a project with no link calls `onFailure` with NEEDS_LINK_DETAIL.
 */
export async function fetchKnownIssues(
  frontendUrl: string,
  syncToken: string | undefined,
  projectId: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = FOLLOW_THROUGH_TIMEOUT_MS,
  onFailure?: (detail: string) => void,
): Promise<KnownIssue[] | null> {
  if (!syncToken || !frontendUrl || !projectId) return null
  try {
    const r = await postToFrontend(fetchFn, `${frontendUrl}/api/follow-through/known`, syncToken, { projectId }, timeoutMs)
    const body: any = await r.json().catch(() => null)
    if (isNeedsLink(r.status, body)) { onFailure?.(NEEDS_LINK_DETAIL); return null }
    if (r.status !== 200 || !Array.isArray(body?.issues)) { onFailure?.(safeDetail(refusalDetail(r.status, body), syncToken)); return null }
    const out: KnownIssue[] = []
    for (const i of body.issues) {
      if (!Number.isInteger(i?.number) || typeof i?.title !== 'string' || (i.state !== 'open' && i.state !== 'closed') || typeof i?.url !== 'string' || !GITHUB_URL_RE.test(i.url)) return null
      out.push({ number: i.number, title: i.title, state: i.state, ...(i.notPlanned === true ? { notPlanned: true } : {}), url: i.url })
    }
    return out
  } catch (err) {
    onFailure?.(safeDetail(failureMessage(err), syncToken))
    return null
  }
}

export type ProjectRepoReply = { ok: true; data: Record<string, unknown> } | { ok: false; detail: string }

/**
 * One call to POST /api/project-repo (#653): `status`, `suggest`, `confirm` or `create` for a project id. The server
 * decides what may be linked; a `confirm` or `create` is sent only after the user's spoken yes (project-link-flow.ts).
 */
export async function projectRepoCall(
  frontendUrl: string,
  syncToken: string | undefined,
  body: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
  timeoutMs = FOLLOW_THROUGH_TIMEOUT_MS,
): Promise<ProjectRepoReply> {
  if (!syncToken) return { ok: false, detail: 'no sync token' }
  if (!frontendUrl) return { ok: false, detail: 'no frontend url' }
  try {
    const r = await postToFrontend(fetchFn, `${frontendUrl}/api/project-repo`, syncToken, body, timeoutMs)
    const data: any = await r.json().catch(() => null)
    if (r.status !== 200 || !data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, detail: safeDetail(refusalDetail(r.status, data), syncToken) }
    return { ok: true, data }
  } catch (err) {
    return { ok: false, detail: safeDetail(failureMessage(err), syncToken) }
  }
}

/** The repo the server has confirmed for a project, or undefined (none, or the server could not say). */
export async function linkedRepoFor(frontendUrl: string, syncToken: string | undefined, projectId: string, fetchFn?: typeof fetch, timeoutMs?: number): Promise<string | undefined> {
  const st = await projectRepoCall(frontendUrl, syncToken, { action: 'status', projectId }, fetchFn, timeoutMs).catch(() => null)
  return st?.ok && st.data.linked === true && isRepoSlug(st.data.repo) ? st.data.repo : undefined
}

/** Ask the frontend to open the `research` PR for one finding file (#621). `{action, url?}` on a clean reply, null on any failure. */
export async function postResearchPr(
  frontendUrl: string,
  syncToken: string | undefined,
  repo: string,
  file: { path: string; title: string; content: string },
  fetchFn: typeof fetch = fetch,
  timeoutMs = FOLLOW_THROUGH_TIMEOUT_MS,
  onFailure?: (detail: string) => void,
): Promise<{ action: 'created' | 'updated' | 'held'; url?: string } | null> {
  if (!syncToken || !frontendUrl || !repo) return null
  try {
    const r = await postToFrontend(fetchFn, `${frontendUrl}/api/follow-through/research`, syncToken, { repo, ...file }, timeoutMs)
    const body: any = await r.json().catch(() => null)
    if (r.status !== 200 || !['created', 'updated', 'held'].includes(body?.action)) { onFailure?.(refusalDetail(r.status, body)); return null }
    return { action: body.action, ...(typeof body.url === 'string' ? { url: body.url } : {}) }
  } catch (err) {
    onFailure?.(`request failed: ${err instanceof Error ? err.message.slice(0, 80) : 'unknown'}`)
    return null
  }
}

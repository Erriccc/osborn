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
}

const KEY_RE = /^[0-9a-f]{12}$/
const GITHUB_URL_RE = /^https:\/\/github\.com\//
const ACTIONS = new Set(['created', 'updated', 'skipped', 'held', 'error'])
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

/** A refused reply as a log detail: the HTTP status and the route's own reason ("not allowed", "repo not allowed", ...). */
export const refusalDetail = (status: number, body: any): string =>
  `http ${status}${typeof body?.error === 'string' ? `: ${body.error.slice(0, 80)}` : ''}`

/** The frontend's answer to POST /api/follow-through, read strictly: anything unexpected is an error. */
export function readFollowThroughReply(status: number, body: unknown): FollowThroughResult[] | 'error' {
  if (status !== 200) return 'error'
  const results = (body as { results?: unknown } | null)?.results
  if (!Array.isArray(results)) return 'error'
  const out: FollowThroughResult[] = []
  for (const r of results as any[]) {
    if (!r || typeof r.key !== 'string' || !KEY_RE.test(r.key) || !ACTIONS.has(r.action)) return 'error'
    if ((r.action === 'created' || r.action === 'updated' || r.action === 'skipped') && !(typeof r.url === 'string' && GITHUB_URL_RE.test(r.url))) return 'error'
    out.push({ key: r.key, action: r.action, ...(typeof r.url === 'string' ? { url: r.url } : {}) })
  }
  return out
}

/** Asks the frontend to file `items` into `repo`. The machine's sync token proves which account is asking. */
export async function postFollowThrough(
  frontendUrl: string,
  syncToken: string | undefined,
  repo: string,
  items: FollowThroughItem[],
  fetchFn: typeof fetch = fetch,
  timeoutMs = FOLLOW_THROUGH_TIMEOUT_MS,
  onFailure?: (detail: string) => void,
): Promise<FollowThroughResult[] | 'error'> {
  // Every item leaves through here, so redaction cannot be bypassed by a caller.
  const sent = items.map((i) => ({ ...i, text: outboundText(i.text), ...(i.detail ? { detail: outboundDetail(i.detail) } : {}), ...(i.snapshot ? { snapshot: outboundSnapshot(i.snapshot) } : {}), ...(i.body ? { body: outboundBody(i.body) } : {}) })).filter((i) => i.text)
  if (!syncToken || !frontendUrl || !repo || !sent.length) return 'error'
  try {
    const r = await postToFrontend(fetchFn, `${frontendUrl}/api/follow-through`, syncToken, { repo, items: sent }, timeoutMs)
    const body = await r.json().catch(() => null)
    const reply = readFollowThroughReply(r.status, body)
    // "not allowed" = not an admin account, "repo not allowed" = bad name or no push access.
    if (reply === 'error') onFailure?.(refusalDetail(r.status, body))
    return reply
  } catch (err) {
    onFailure?.(`request failed: ${err instanceof Error ? err.message.slice(0, 80) : 'unknown'}`)
    return 'error'
  }
}

export interface KnownIssue { number: number; title: string; state: 'open' | 'closed'; notPlanned?: boolean; url: string }

/** The repo's recent issues, open and closed, for the issue filer's duplicate check. Null on any failure (the flush then files nothing). */
export async function fetchKnownIssues(
  frontendUrl: string,
  syncToken: string | undefined,
  repo: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = FOLLOW_THROUGH_TIMEOUT_MS,
  onFailure?: (detail: string) => void,
): Promise<KnownIssue[] | null> {
  if (!syncToken || !frontendUrl || !repo) return null
  try {
    const r = await postToFrontend(fetchFn, `${frontendUrl}/api/follow-through/known`, syncToken, { repo }, timeoutMs)
    const body: any = await r.json().catch(() => null)
    if (r.status !== 200 || !Array.isArray(body?.issues)) { onFailure?.(refusalDetail(r.status, body)); return null }
    const out: KnownIssue[] = []
    for (const i of body.issues) {
      if (!Number.isInteger(i?.number) || typeof i?.title !== 'string' || (i.state !== 'open' && i.state !== 'closed') || typeof i?.url !== 'string' || !GITHUB_URL_RE.test(i.url)) return null
      out.push({ number: i.number, title: i.title, state: i.state, ...(i.notPlanned === true ? { notPlanned: true } : {}), url: i.url })
    }
    return out
  } catch {
    return null
  }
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

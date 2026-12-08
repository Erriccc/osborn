// Mirror in-app "Report an issue" reports to GitHub Issues (issue #44).
//
// This project is open source, so user-filed bug/feature reports — which today
// land only in the private `bug_reports` table — are mirrored to GitHub Issues
// where outside developers and external agents can pick them up. The scheduled
// UI-test automation already posts its traced findings here; end-user reports
// now arrive in the same place and shape.
//
// SERVER ONLY. Holds `GITHUB_TOKEN`; never import from a client component.
//
// Privacy (issue #44, project-owner note): the input type `MirrorReport` is the
// allowlist. It carries only the report text + reproduction + product context —
// deliberately NOT reporter_email, reporter_user_id, session_id, sandbox_id,
// log_url, or free-form metadata. Because the mirror functions accept only this
// shape, account/session internals cannot reach GitHub by construction.
//
// Dedup (issue #44): each issue body carries a stable, searchable fingerprint
// token derived from type + normalized title. Before opening a new issue we
// search the repo for an OPEN issue with the same token; if one exists we add a
// comment to it instead of filing a duplicate. (A recurrence after the issue was
// closed opens a fresh issue, which is the intended "it's back" signal.)

import { createHash } from 'crypto'
import { redactSecrets } from './redactSecrets'
import { GITHUB_API, appTokenPermissions, explicitToken, ghHeaders, githubToken, githubTokenConfigured } from './github-app-token'

export type MirrorReportType = 'bug' | 'feature'
export type MirrorReportSeverity = 'low' | 'medium' | 'high' | 'critical'

// The privacy allowlist — the ONLY fields that may travel to GitHub.
export interface MirrorReport {
  type: MirrorReportType
  severity: MirrorReportSeverity
  title: string
  description: string
  reproduction_notes?: string | null
  tags?: string[] | null
  // Product context (safe to publish — about the software, not the person):
  osborn_version?: string | null
  voice_mode?: string | null
}

export type MirrorResult =
  | { ok: true; action: 'created' | 'commented'; issueNumber: number; url: string }
  | { ok: true; action: 'skipped'; reason: string }
  | { ok: false; error: string }

// Default to this repo; overridable so forks/staging can retarget without code edits.
export const REPO = (process.env.GITHUB_REPO || 'Erriccc/osborn').trim()
const USER_REPORT_LABEL = 'user-report'
const USER_REPORT_SPEC = { color: '0e8a16', description: 'Filed by a user via the in-app report form' }

// GITHUB_TOKEN when set, else a GitHub App installation token (#949).
const token = (repo: string = REPO): Promise<string | null> => githubToken(repo)

const ghJson = (tok: string): Record<string, string> => ({ ...ghHeaders(tok, 'voice-native-report-mirror'), 'Content-Type': 'application/json' })

// Stable dedup key: same report type + semantically-equal title collapse together.
// Short hash keeps the body marker compact while staying collision-safe enough for
// human-filed titles. Exported for tests.
export function reportFingerprint(type: string, title: string): string {
  const norm = `${type}:${(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`
  return createHash('sha256').update(norm).digest('hex').slice(0, 12)
}

// Plain, searchable token embedded in the issue body (GitHub search tokenizes on
// punctuation, so we keep this alphanumeric + dashes and search it quoted).
function fingerprintToken(fp: string): string {
  return `osborn-fp-${fp}`
}

function trim(s: string | null | undefined, max: number): string {
  return (s ?? '').toString().trim().slice(0, max)
}

// Pure: shape the privacy-safe GitHub issue from a report. Exported for tests so
// the "no private fields leak" guarantee is checked directly.
export function buildIssueContent(report: MirrorReport): { title: string; body: string; labels: string[] } {
  const fp = reportFingerprint(report.type, report.title)
  const kind = report.type === 'feature' ? 'feature' : 'bug'
  const cleanTitle = trim(report.title, 160) || 'Untitled report'
  const title = `[${kind}] ${cleanTitle}`

  const repro = trim(report.reproduction_notes, 4000)
  const tags = Array.isArray(report.tags)
    ? report.tags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim()).slice(0, 20)
    : []
  const version = trim(report.osborn_version, 64)
  const voiceMode = trim(report.voice_mode, 32)

  const lines: string[] = []
  lines.push(`**Type:** ${kind}  •  **Severity:** ${report.severity}`)
  lines.push('')
  lines.push('### What happened')
  lines.push(trim(report.description, 8000) || '_No description provided._')
  lines.push('')
  lines.push('### Steps to reproduce')
  lines.push(repro || '_Not provided._')

  const ctx: string[] = []
  if (version && version !== 'unknown' && version !== 'web') ctx.push(`Osborn version: \`${version}\``)
  if (voiceMode) ctx.push(`Voice mode: \`${voiceMode}\``)
  if (tags.length) ctx.push(`Tags: ${tags.map((t) => `\`${t}\``).join(', ')}`)
  if (ctx.length) {
    lines.push('')
    lines.push('---')
    lines.push(ctx.join('  •  '))
  }

  lines.push('')
  lines.push('<sub>Filed from an in-app report in Voice Native and mirrored here automatically. No reporter identity, session, or machine details are included.</sub>')
  // Dedup marker — keep last; `fingerprintToken` is what the search query matches.
  lines.push(`<!-- ${fingerprintToken(fp)} do-not-remove -->`)

  const labels = [kind === 'feature' ? 'enhancement' : 'bug', USER_REPORT_LABEL]
  return { title, body: lines.join('\n'), labels }
}

// Pure: the follow-up comment added when a duplicate is detected.
export function buildDuplicateComment(report: MirrorReport): string {
  const fp = reportFingerprint(report.type, report.title)
  const repro = trim(report.reproduction_notes, 4000)
  const lines: string[] = []
  lines.push('🔁 **Another in-app report matched this issue.**')
  lines.push('')
  lines.push(`**Severity:** ${report.severity}`)
  lines.push('')
  lines.push('### What happened')
  lines.push(trim(report.description, 8000) || '_No description provided._')
  if (repro) {
    lines.push('')
    lines.push('### Steps to reproduce')
    lines.push(repro)
  }
  lines.push('')
  lines.push(`<!-- ${fingerprintToken(fp)} do-not-remove -->`)
  return lines.join('\n')
}

// Best-effort: make sure a label exists so these are filterable apart from the
// automation's traced findings. Cached per repo per process; failures are
// non-fatal (the issue still files, the label is just dropped by GitHub).
const labelsEnsured = new Map<string, Set<string>>()
async function ensureLabel(tok: string, repo: string, label: { name: string; color: string; description: string }, timeoutMs?: number): Promise<void> {
  const done = labelsEnsured.get(repo) ?? new Set<string>()
  labelsEnsured.set(repo, done)
  if (done.has(label.name)) return
  done.add(label.name) // optimistic — don't retry every call even on failure
  try {
    await fetch(`${GITHUB_API}/repos/${repo}/labels`, {
      method: 'POST',
      headers: ghJson(tok),
      body: JSON.stringify(label),
      ...withTimeout(timeoutMs),
    }) // 201 created or 422 already-exists — either is fine
  } catch {
    // ignore
  }
}

type IssueHit = { number: number; url: string; body?: string }
type IssueRow = { number: number; title?: string; html_url?: string; body?: string; pull_request?: unknown; state?: string; state_reason?: string | null }
const withTimeout = (ms?: number): { signal?: AbortSignal } => (ms ? { signal: AbortSignal.timeout(ms) } : {})
const hitOf = (repo: string, it: IssueRow): IssueHit => ({ number: it.number, url: it.html_url || `https://github.com/${repo}/issues/${it.number}`, body: it.body })

// Find an issue already tracking `tokenStr`: OPEN only ('open'), or open or closed as not planned
// ('open-or-dismissed': a follow-up the user dismissed is never filed again; one closed as done
// may be filed again if the item comes back open).
async function findDuplicate(tok: string, repo: string, tokenStr: string, mode: 'open' | 'open-or-dismissed', timeoutMs?: number): Promise<IssueHit | null> {
  const q = `repo:${repo} is:issue${mode === 'open' ? ' is:open' : ''} in:body "${tokenStr}"`
  const url = `${GITHUB_API}/search/issues?per_page=5&q=${encodeURIComponent(q)}`
  try {
    const res = await fetch(url, { headers: ghJson(tok), ...withTimeout(timeoutMs) })
    if (!res.ok) return null
    const data = (await res.json()) as { items?: IssueRow[] }
    const items = Array.isArray(data.items) ? data.items : []
    // Confirm the marker is really in the body (search is fuzzy) and it's an issue.
    const hit = items.find((it) => !it.pull_request && typeof it.body === 'string' && it.body.includes(tokenStr) && (mode === 'open' || blocksRefiling(it)))
    return hit ? hitOf(repo, hit) : null
  } catch {
    return null
  }
}

async function findOpenDuplicate(tok: string, fp: string): Promise<number | null> {
  return (await findDuplicate(tok, REPO, fingerprintToken(fp), 'open'))?.number ?? null
}

// Mirror a single report to GitHub. Never throws — the caller's DB write already
// succeeded; mirroring is a best-effort downstream sync. No-ops (returns skipped)
// when no token is configured, so dev/un-configured deploys behave normally.
export async function mirrorReportToGitHub(report: MirrorReport): Promise<MirrorResult> {
  const tok = await token()
  if (!tok) return { ok: true, action: 'skipped', reason: 'GitHub not configured' }
  if (!report?.title || !report?.description) {
    return { ok: true, action: 'skipped', reason: 'missing title/description' }
  }

  const fp = reportFingerprint(report.type, report.title)

  try {
    // Dedup: comment on the existing open issue instead of opening a duplicate.
    const dup = await findOpenDuplicate(tok, fp)
    if (dup != null) {
      const res = await fetch(`${GITHUB_API}/repos/${REPO}/issues/${dup}/comments`, {
        method: 'POST',
        headers: ghJson(tok),
        body: JSON.stringify({ body: buildDuplicateComment(report) }),
      })
      if (!res.ok) return { ok: false, error: `comment failed: ${res.status} ${await safeText(res)}` }
      return { ok: true, action: 'commented', issueNumber: dup, url: `https://github.com/${REPO}/issues/${dup}` }
    }

    await ensureLabel(tok, REPO, { name: USER_REPORT_LABEL, ...USER_REPORT_SPEC })
    const { title, body, labels } = buildIssueContent(report)
    const res = await fetch(`${GITHUB_API}/repos/${REPO}/issues`, {
      method: 'POST',
      headers: ghJson(tok),
      body: JSON.stringify({ title, body, labels }),
    })
    if (!res.ok) return { ok: false, error: `create failed: ${res.status} ${await safeText(res)}` }
    const created = (await res.json()) as { number: number; html_url: string }
    return { ok: true, action: 'created', issueNumber: created.number, url: created.html_url }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'mirror failed' }
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 200)
  } catch {
    return ''
  }
}

// ── Follow-through (#378): open items from a voice session, filed inert ─────────
//
// Filed through /api/follow-through (sync-token auth, admin accounts only), into a repo
// the server's GitHub token can already push to. A follow-up is a record,
// never a work order: no assignees, only the labels below, @-mentions neutralized
// so no watching bot or person is pinged, and a body that says so.

export const FOLLOW_UP_SOURCES = ['explicit', 'inferred'] as const
export const FOLLOW_UP_ORIGINS = ['user_mic', 'meeting', 'phone', 'tool', 'system'] as const

export interface FollowUpItem {
  /** The agent's loopKey: 12 hex. */
  key: string
  kind: string
  /** Already redacted and path-scrubbed by the route; a short paraphrase. */
  text: string
  source: (typeof FOLLOW_UP_SOURCES)[number]
  origin: (typeof FOLLOW_UP_ORIGINS)[number]
  turn?: number
  /** `tested_change` (#373): the issue's sections, scrubbed by `cleanItem`; `tests` are validated repo paths. */
  detail?: { steps: string[]; doneWhen: string[]; tests: string[]; unfinished?: string; result?: 'PASS' | 'FAIL' }
  /** `tangent` (#884): where the conversation stood when the thread was parked, scrubbed by `cleanItem`. */
  snapshot?: { decisions: string[]; openQuestions: string[]; running: string[] }
  /** `plan_file` (#451): the file's opening lines, scrubbed; the route passes it only for a private repo. `osborn_report` (#583): the capture's evidence, passed for Osborn's own repo. */
  body?: string
  /** `plan_file`: edit the issue already filed under this key instead of skipping it. */
  update?: boolean
}

export const FOLLOW_THROUGH_LABEL = 'follow-through'
const PROPOSED_LABEL = 'osborn:proposed'
const NOTED_LABEL = 'osborn:noted'
/** The only labels a follow-up issue may carry. */
export const FOLLOW_UP_LABELS: readonly string[] = [FOLLOW_THROUGH_LABEL, PROPOSED_LABEL, NOTED_LABEL, USER_REPORT_LABEL]
const LABEL_SPECS: Record<string, { color: string; description: string }> = {
  [FOLLOW_THROUGH_LABEL]: { color: 'c5def5', description: 'Open item kept by Osborn follow-through; a record, not a work order' },
  [PROPOSED_LABEL]: { color: 'fef2c0', description: 'The user asked for this in their own words; not yet agreed' },
  [NOTED_LABEL]: { color: 'ededed', description: 'Inferred by Osborn; not asked for or agreed' },
  [USER_REPORT_LABEL]: USER_REPORT_SPEC,
}

/** `@name` → `@\u200dname` so GitHub links no one and no bot reacts to a mention. */
function neutralizeMentions(s: string): string {
  return (s ?? '').replace(/@(?=[A-Za-z0-9_-])/g, '@\u200d')
}

/** `<` and `>` as entities so item text never renders as HTML in the issue body. */
const escapeHtml = (s: string): string => s.replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * No live markdown: links and images (`](`, `![`) are broken up, and `owner/repo#N`, `#N` and
 * `GH-N` cross-references get a zero-width joiner after `#` (or `-`), so an item never links
 * to, mentions in the timeline of, or closes another issue.
 */
function neutralizeMarkdown(s: string): string {
  return (s ?? '')
    .replace(/!\[/g, '!\u200d[')
    .replace(/\]\(/g, ']\u200d(')
    .replace(/#(?=\d)/g, '#\u200d')
    .replace(/\bGH-(?=\d)/gi, (m) => `${m}\u200d`)
}

/** A follow-up issue already on GitHub blocks a new one while open, or once closed as not planned. */
const blocksRefiling = (it: IssueRow): boolean => it.state !== 'closed' || it.state_reason === 'not_planned'

/** Per GitHub call: the agent's request gives up after 15s and the route files items one by one. */
const FOLLOW_UP_FETCH_MS = 5_000

/** Explicit only when the user said it into the mic in their own words. */
export const isUserExplicit = (item: Pick<FollowUpItem, 'source' | 'origin'>): boolean =>
  item.source === 'explicit' && item.origin === 'user_mic'

const KIND_LABEL: Record<string, string> = {
  ask: 'Something you asked for',
  todo: 'Unfinished todo', todo_status: 'Unfinished todo', task: 'Unfinished task', task_status: 'Unfinished task',
  dispatch_started: 'Unfinished agent run', dispatch_severed: 'Unfinished agent run',
  question: 'Unanswered question', permission_pending: 'Approval never given', permission_settled: 'Approval never given',
  slot_refused: 'Refused background session', queued: 'Queued, not started',
  budget_denied: 'Work cut off', steward_block: 'Blocked change', plan_file: 'Plan file', tested_change: 'Tested change', open_loop: 'Open item', correction: 'Repeated correction', osborn_report: 'Osborn problem captured mid-call',
}

// A plan excerpt sits between these markers, so an update replaces only it and keeps whatever a person edited around it.
const EXCERPT_START = '<!-- osborn-excerpt -->'
const EXCERPT_END = '<!-- /osborn-excerpt -->'
// Pure: shape the inert follow-up issue.
/** One line of user text as it goes into an issue body: mentions defused, markdown neutralized, HTML escaped. */
const safeLine = (x: string): string => escapeHtml(neutralizeMarkdown(neutralizeMentions(x)))
/** The user-facing issue for a change the tester tested (#373): what you'll experience, how to check it, done when, the tests. */
function buildTestedChangeContent(repo: string, item: FollowUpItem): { title: string; body: string; labels: string[]; assignees: string[] } {
  const d = item.detail!
  const text = neutralizeMarkdown(neutralizeMentions(trim(item.text, 200))) || 'Tested change'
  const list = (xs: string[], numbered: boolean) => xs.map((x, i) => `${numbered ? `${i + 1}.` : '- [ ]'} ${safeLine(x)}`)
  const lines: string[] = ['## What you\'ll experience', '', escapeHtml(text), '']
  if (d.steps.length) lines.push('## How to reproduce / check it', '', ...list(d.steps, true), '')
  if (d.doneWhen.length) lines.push('## Done when', '', ...list(d.doneWhen, false), '')
  if (d.tests.length) lines.push('## Automated tests', '', ...d.tests.map((t) => `- [\`${t}\`](https://github.com/${repo}/blob/HEAD/${t.split('/').map(encodeURIComponent).join('/')})`), '')
  if (d.unfinished) lines.push('## Not finished', '', safeLine(d.unfinished), '', 'This issue stays open until that is done; any agent or person can pick it up.', '')
  lines.push(`Tester result: ${d.result ?? 'not stated'}. Written by Osborn's tester from the change it tested.`)
  lines.push('')
  lines.push('<sub>Filed automatically by Osborn follow-through; reply or close to dismiss.</sub>')
  lines.push(`<!-- ${fingerprintToken(item.key)} do-not-remove -->`)
  return { title: `[tested] ${trim(text, 120)}`, body: lines.join('\n'), labels: [FOLLOW_THROUGH_LABEL, NOTED_LABEL], assignees: [] }
}

/** The issue for a parked tangent (#884): the thread, then what was decided, still open and running when it was set aside. */
export function buildTangentContent(item: FollowUpItem): { title: string; body: string; labels: string[]; assignees: string[] } {
  const s = item.snapshot!
  const text = neutralizeMarkdown(neutralizeMentions(trim(item.text, 200))) || 'Parked thread'
  const list = (xs: string[], box: boolean) => (xs.length ? xs : ['Nothing recorded.']).map((x) => `${box && xs.length ? '- [ ]' : '-'} ${safeLine(x)}`)
  const lines: string[] = ['The conversation moved on from this thread:', '', escapeHtml(text), '',
    '## Decisions', '', ...list(s.decisions, false), '',
    '## Open questions', '', ...list(s.openQuestions, true), '',
    '## Running when parked', '', ...list(s.running, false), '',
    '<sub>Recorded automatically by Osborn follow-through when the thread was parked; reply or close to dismiss.</sub>',
    `<!-- ${fingerprintToken(item.key)} do-not-remove -->`]
  return { title: `[parked] ${trim(text, 120)}`, body: lines.join('\n'), labels: [FOLLOW_THROUGH_LABEL, NOTED_LABEL], assignees: [] }
}

/** The issue for an Osborn problem captured from a project session (#583): what went wrong, the evidence quoted, inert until the owner's `/agent`. */
export function buildCaptureContent(item: FollowUpItem): { title: string; body: string; labels: string[]; assignees: string[] } {
  const text = neutralizeMarkdown(neutralizeMentions(trim(item.text, 200))) || 'Osborn problem'
  const evidence = (item.body ?? '').split('\n').filter((l) => l.trim())
  const lines: string[] = [escapeHtml(text), '', '## Evidence', '', ...(evidence.length ? evidence.map((l) => `> ${safeLine(l)}`) : ['None given.']), '',
    "Captured mid-call by Osborn from a project session. Nothing was researched or fixed there; it waits for the owner's `/agent`.", '',
    '<sub>Filed automatically by Osborn follow-through; reply or close to dismiss.</sub>',
    `<!-- ${fingerprintToken(item.key)} do-not-remove -->`]
  return { title: `[captured] ${trim(text, 120)}`, body: lines.join('\n'), labels: [FOLLOW_THROUGH_LABEL, USER_REPORT_LABEL], assignees: [] }
}

function buildFollowUpContent(item: FollowUpItem): { title: string; body: string; labels: string[]; assignees: string[] } {
  const explicit = isUserExplicit(item)
  const text = neutralizeMarkdown(neutralizeMentions(trim(item.text, 200))) || 'Open item'
  const title = `[follow-up] ${trim(text, 120)}`
  const lines: string[] = []
  lines.push(`**${KIND_LABEL[item.kind] ?? 'Open item'}**`)
  lines.push('')
  lines.push(escapeHtml(text))
  lines.push('')
  lines.push(explicit
    ? 'Source: the user asked for this in their own words. Proposed, not agreed.'
    : `Source: inferred by Osborn (${item.origin === 'user_mic' ? 'from the conversation' : `from ${item.origin}`}), not asked for or agreed.`)
  if (typeof item.turn === 'number' && item.turn > 0) lines.push(`Turn ${Math.floor(item.turn)} · ${new Date().toISOString().slice(0, 10)}`)
  if (item.body) lines.push(EXCERPT_START, 'Opening of the file:', '', ...item.body.split('\n').map((l) => `> ${safeLine(l)}`), EXCERPT_END, '')
  else lines.push('')
  lines.push('<sub>Follow-up record, not a work order. Filed automatically by Osborn follow-through; reply or close to dismiss.</sub>')
  lines.push(`<!-- ${fingerprintToken(item.key)} do-not-remove -->`)
  return { title, body: lines.join('\n'), labels: [FOLLOW_THROUGH_LABEL, explicit ? PROPOSED_LABEL : NOTED_LABEL], assignees: [] }
}

/** One page of the repo's issues (`query` is the list endpoint's query string), pull requests dropped; null on any failure. */
async function listIssueRows(tok: string, repo: string, query: string): Promise<IssueRow[] | null> {
  try {
    const res = await fetch(`${GITHUB_API}/repos/${repo}/issues?${query}`, { headers: ghJson(tok), ...withTimeout(FOLLOW_UP_FETCH_MS) })
    if (!res.ok) return null
    const rows = (await res.json()) as IssueRow[]
    return Array.isArray(rows) ? rows.filter((it) => !it.pull_request) : null
  } catch {
    return null
  }
}

// Search can lag behind a just-created issue; the newest follow-through issues by label are listed directly too.
// 'open': open issues; 'open-or-dismissed': also one closed as not planned (blocks refiling); 'any': whatever its state.
async function findFollowUpByLabel(tok: string, repo: string, tokenStr: string, mode: 'open' | 'open-or-dismissed' | 'any'): Promise<IssueHit | null> {
  const rows = await listIssueRows(tok, repo, `labels=${encodeURIComponent(FOLLOW_THROUGH_LABEL)}&state=${mode === 'open' ? 'open' : 'all'}&sort=created&direction=desc&per_page=50`)
  const hit = rows?.find((it) => typeof it.body === 'string' && it.body.includes(tokenStr) && (mode !== 'open-or-dismissed' || blocksRefiling(it)))
  return hit ? hitOf(repo, hit) : null
}

/** The wire shape of POST /api/follow-through/known; the agent reads it as `KnownIssue` in follow-through-client.ts. */
export interface KnownIssue { number: number; title: string; state: 'open' | 'closed'; notPlanned?: boolean; url: string }
/** The repo's 100 most recently updated issues, open and closed (never pull requests), for the issue filer's duplicate check. */
export async function listKnownIssues(repo: string): Promise<KnownIssue[] | null> {
  const tok = await token(repo)
  if (!tok) return null
  const rows = await listIssueRows(tok, repo, 'state=all&sort=updated&direction=desc&per_page=100')
  return rows && rows
    .filter((it) => typeof it.title === 'string')
    .map((it) => ({ number: it.number, title: it.title!, state: it.state === 'closed' ? 'closed' as const : 'open' as const, ...(it.state_reason === 'not_planned' ? { notPlanned: true } : {}), url: hitOf(repo, it).url }))
}

export type FollowUpResult = { ok: true; action: 'created' | 'updated' | 'skipped'; url: string } | { ok: false; error: string }

/**
 * What the server's GitHub token may do in `repo`: push access, visibility, and whether issues are on. Unknown
 * (no token, error, not found) is no access, public and no issues, so callers fail closed.
 */
export async function repoAccess(repo: string): Promise<{ canPush: boolean; isPrivate: boolean; hasIssues: boolean }> {
  const none = { canPush: false, isPrivate: false, hasIssues: false }
  const tok = await token(repo)
  if (!tok) return none
  try {
    const res = await fetch(`${GITHUB_API}/repos/${repo}`, { headers: ghJson(tok), ...withTimeout(FOLLOW_UP_FETCH_MS) })
    if (!res.ok) return none
    const data = (await res.json()) as { private?: unknown; has_issues?: unknown; permissions?: { push?: unknown } }
    // A personal token must show push. An installation token is minted for issues:write only and GitHub's reply to
    // that mint says what was granted, so the App path trusts that, never the repo response's `permissions`.
    const canPush = explicitToken() ? data?.permissions?.push === true : appTokenPermissions(repo).issues === 'write'
    return { canPush, isPrivate: data?.private === true, hasIssues: data?.has_issues === true }
  } catch {
    return none
  }
}

export interface PushableRepo { repo: string; private: boolean }

/** Up to 100 repos the server's GitHub token can push to, most recently updated first; null when GitHub cannot be read. */
export async function listPushableRepos(): Promise<PushableRepo[] | null> {
  const tok = explicitToken() // listing and creating repos need a user token; an App installation token cannot
  if (!tok) return null
  try {
    const res = await fetch(`${GITHUB_API}/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member`, { headers: ghHeaders(tok), ...withTimeout(FOLLOW_UP_FETCH_MS) })
    if (!res.ok) return null
    const rows = (await res.json()) as Array<{ full_name?: unknown; private?: unknown; permissions?: { push?: unknown } }>
    if (!Array.isArray(rows)) return null
    return rows
      .filter((r) => typeof r?.full_name === 'string' && r.permissions?.push === true)
      .slice(0, 100)
      .map((r) => ({ repo: r.full_name as string, private: r.private === true }))
  } catch {
    return null
  }
}

export type CreateRepoResult = { ok: true; repo: string } | { ok: false; error: 'exists' | 'failed' }

/**
 * Create a PRIVATE repo named `name` under the server token's account, issues on. Visibility is fixed here and
 * never taken from a caller; a reply that is not private counts as a failure. Never throws, never returns GitHub's body.
 */
export async function createPrivateRepo(name: string): Promise<CreateRepoResult> {
  const tok = explicitToken() // listing and creating repos need a user token; an App installation token cannot
  if (!tok) return { ok: false, error: 'failed' }
  try {
    const res = await fetch(`${GITHUB_API}/user/repos`, {
      method: 'POST',
      headers: ghHeaders(tok),
      body: JSON.stringify({ name, private: true, has_issues: true }),
      ...withTimeout(FOLLOW_UP_FETCH_MS),
    })
    if (res.status === 422) return { ok: false, error: 'exists' }
    if (!res.ok) return { ok: false, error: 'failed' }
    const data = (await res.json()) as { full_name?: unknown; private?: unknown }
    if (typeof data?.full_name !== 'string' || data.private !== true) return { ok: false, error: 'failed' }
    return { ok: true, repo: data.full_name }
  } catch {
    return { ok: false, error: 'failed' }
  }
}

export const githubConfigured = (): boolean => githubTokenConfigured()

// One create per (repo, key) at a time in this server process.
const inFlight = new Map<string, Promise<FollowUpResult>>()

/**
 * File one follow-up into `repo`, skipping when an issue already carries its key and is open or
 * was closed as not planned (dismissed). A key closed as completed may be filed again. Never throws.
 */
export function fileFollowUp(repo: string, item: FollowUpItem): Promise<FollowUpResult> {
  const k = `${repo}#${item.key}`
  const running = inFlight.get(k)
  if (running) return running
  const p = fileFollowUpOnce(repo, item).finally(() => inFlight.delete(k))
  inFlight.set(k, p)
  return p
}

async function fileFollowUpOnce(repo: string, item: FollowUpItem): Promise<FollowUpResult> {
  const tok = await token(repo)
  if (!tok) return { ok: false, error: 'GitHub not configured' }
  const tokenStr = fingerprintToken(item.key)
  try {
    if (item.update) {
      // The issue filed under this key, still open: only its excerpt region is replaced. None open (closed, deleted or the
      // project re-linked): never a new issue; a closed one is answered as skipped with its url, none found is an error.
      const open = (await findFollowUpByLabel(tok, repo, tokenStr, 'open')) ?? (await findDuplicate(tok, repo, tokenStr, 'open', FOLLOW_UP_FETCH_MS))
      if (open) {
        const old = open.body ?? ''
        const a = old.indexOf(EXCERPT_START)
        const b = old.indexOf(EXCERPT_END, a)
        // No excerpt region (an older issue, or a person removed it): nothing is overwritten.
        if (a < 0 || b < 0) return { ok: true, action: 'skipped', url: open.url }
        const region = buildFollowUpContent(item).body
        const fresh = region.slice(region.indexOf(EXCERPT_START), region.indexOf(EXCERPT_END) + EXCERPT_END.length)
        const res = await fetch(`${GITHUB_API}/repos/${repo}/issues/${open.number}`, { method: 'PATCH', headers: ghHeaders(tok), body: JSON.stringify({ body: old.slice(0, a) + fresh + old.slice(b + EXCERPT_END.length) }), ...withTimeout(FOLLOW_UP_FETCH_MS) })
        if (!res.ok) return { ok: false, error: `update failed: ${res.status} ${await safeText(res)}` }
        return { ok: true, action: 'updated', url: open.url }
      }
      const gone = await findFollowUpByLabel(tok, repo, tokenStr, 'any')
      return gone ? { ok: true, action: 'skipped', url: gone.url } : { ok: false, error: 'no issue to update' }
    }
    const dup = (await findFollowUpByLabel(tok, repo, tokenStr, 'open-or-dismissed')) ?? (await findDuplicate(tok, repo, tokenStr, 'open-or-dismissed', FOLLOW_UP_FETCH_MS))
    if (dup) return { ok: true, action: 'skipped', url: dup.url }
    const { title, body, labels } = item.kind === 'tested_change' && item.detail ? buildTestedChangeContent(repo, item)
      : item.kind === 'tangent' && item.snapshot ? buildTangentContent(item)
      : item.kind === 'osborn_report' ? buildCaptureContent(item) : buildFollowUpContent(item)
    for (const name of labels) await ensureLabel(tok, repo, { name, ...LABEL_SPECS[name] }, FOLLOW_UP_FETCH_MS)
    // No `assignees` field: a follow-up is never assigned to anyone.
    const res = await fetch(`${GITHUB_API}/repos/${repo}/issues`, {
      method: 'POST',
      headers: ghJson(tok),
      body: JSON.stringify({ title, body, labels }),
      ...withTimeout(FOLLOW_UP_FETCH_MS),
    })
    if (!res.ok) return { ok: false, error: `create failed: ${res.status} ${await safeText(res)}` }
    const created = (await res.json()) as { number: number; html_url: string }
    return { ok: true, action: 'created', url: created.html_url }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'follow-up failed' }
  }
}

// ── needs:founder queue (#885) ──────────────────────────────────────────────

export const FOUNDER_LABEL = 'needs:founder'
const FOUNDER_COMMENT_MAX = 600
export const FOUNDER_ANSWER_MAX = 2000

/** The wire shape of POST /api/follow-through/founder `list`; the agent reads it as `FounderItem` in founder-queue.ts. */
export interface FounderItem {
  number: number
  kind: 'issue' | 'pr'
  title: string
  url: string
  updatedAt: string
  /** Comments posted after the caller's `since`, oldest first, at most 3 (quoted data on the agent side). */
  comments: Array<{ author: string; at: string; text: string }>
}

/** Open issues and PRs labelled needs:founder, with their comments newer than `since`. Null on any failure. */
export async function listFounderQueue(repo: string, since: string | null): Promise<FounderItem[] | null> {
  // Reading works with an App token (#949); only answering needs the explicit one (see postFounderAnswer).
  const tok = await githubToken(repo)
  if (!tok) return null
  try {
    const res = await fetch(`${GITHUB_API}/repos/${repo}/issues?labels=${encodeURIComponent(FOUNDER_LABEL)}&state=open&sort=updated&direction=desc&per_page=20`, { headers: ghJson(tok), ...withTimeout(FOLLOW_UP_FETCH_MS) })
    if (!res.ok) return null
    const rows = (await res.json()) as IssueRow[]
    if (!Array.isArray(rows)) return null
    const sinceQ = since && !Number.isNaN(Date.parse(since)) ? `&since=${encodeURIComponent(new Date(since).toISOString())}` : ''
    return await Promise.all(rows.filter((it) => typeof it.title === 'string').map(async (it): Promise<FounderItem> => {
      let comments: FounderItem['comments'] = []
      try {
        const c = await fetch(`${GITHUB_API}/repos/${repo}/issues/${it.number}/comments?per_page=100${sinceQ}`, { headers: ghJson(tok), ...withTimeout(FOLLOW_UP_FETCH_MS) })
        const list = c.ok ? ((await c.json()) as Array<{ user?: { login?: string }; created_at?: string; body?: string }>) : []
        comments = (Array.isArray(list) ? list : [])
          .filter((x) => typeof x.body === 'string' && typeof x.created_at === 'string' && (!since || Date.parse(x.created_at) > Date.parse(since)))
          .slice(-3)
          .map((x) => ({ author: String(x.user?.login ?? '').slice(0, 60), at: x.created_at!, text: redactSecrets(x.body!).replace(/\s+/g, ' ').trim().slice(0, FOUNDER_COMMENT_MAX) }))
      } catch {}
      return { number: it.number, kind: it.pull_request ? 'pr' : 'issue', title: it.title!.slice(0, 200), url: hitOf(repo, it).url, updatedAt: (it as any).updated_at ?? '', comments }
    }))
  } catch {
    return null
  }
}

export type FounderAnswerResult = { ok: true; url: string; labelRemoved: boolean; asBot: boolean } | { ok: false; error: string }

/** Posts the owner's answer as a comment (which re-triggers the worker's issue_comment run), then removes needs:founder. */
export async function postFounderAnswer(repo: string, number: number, text: string): Promise<FounderAnswerResult> {
  // An explicit token posts as the owner, whose /agent comment starts the worker (issue-agent.yml); the App token (#1003)
  // posts the same comment and removes the label, but as a bot, which starts no run.
  const explicit = explicitToken()
  const tok = explicit ?? (await githubToken(repo))
  if (!tok) return { ok: false, error: 'no GitHub token (set GITHUB_TOKEN, or LOOP_APP_CLIENT_ID and LOOP_APP_PRIVATE_KEY)' }
  try {
    const res = await fetch(`${GITHUB_API}/repos/${repo}/issues/${number}/comments`, {
      method: 'POST', headers: ghJson(tok), body: JSON.stringify({ body: `/agent ${text}` }), ...withTimeout(FOLLOW_UP_FETCH_MS),
    })
    if (!res.ok) return { ok: false, error: `github ${res.status}` }
    const posted = (await res.json()) as { html_url?: string }
    let labelRemoved = false
    try {
      const del = await fetch(`${GITHUB_API}/repos/${repo}/issues/${number}/labels/${encodeURIComponent(FOUNDER_LABEL)}`, { method: 'DELETE', headers: ghJson(tok), ...withTimeout(FOLLOW_UP_FETCH_MS) })
      labelRemoved = del.ok
    } catch {}
    return { ok: true, url: posted.html_url || `https://github.com/${repo}/issues/${number}`, labelRemoved, asBot: !explicit }
  } catch {
    return { ok: false, error: 'github unavailable' }
  }
}

// ── research findings by PR (#621, docs/design/research-findings-storage.md §4) ──

export const RESEARCH_LABEL = 'research'
export const RESEARCH_FILE_RE = /^docs\/research\/\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]{0,80}\.md$/
export const RESEARCH_MAX_BYTES = 24 * 1024
const RESEARCH_FETCH_MS = 6_000

export type ResearchPrResult = { ok: true; url: string; updated: boolean } | { ok: false; error: string }

/**
 * Open (or update) the `research` PR that adds one finding file: branch `osborn/research/<slug>` off the default
 * branch, one commit, a PR labelled `research`. Never merges, never comments, never throws. An open PR for the branch
 * is reused (the file is rewritten on it), so a rewritten finding updates its PR.
 */
export async function openResearchPr(repo: string, path: string, content: string, title: string): Promise<ResearchPrResult> {
  const tok = await token(repo)
  if (!tok) return { ok: false, error: 'GITHUB_TOKEN not configured' }
  if (!RESEARCH_FILE_RE.test(path)) return { ok: false, error: 'bad path' }
  const slug = path.slice('docs/research/'.length + 11, -3)
  const branch = `osborn/research/${slug}`
  const api = `${GITHUB_API}/repos/${repo}`
  const call = (url: string, method: string, body?: unknown) =>
    fetch(url, { method, headers: ghHeaders(tok), ...(body ? { body: JSON.stringify(body) } : {}), ...withTimeout(RESEARCH_FETCH_MS) })
  try {
    const meta = await call(api, 'GET')
    if (!meta.ok) return { ok: false, error: `repo read failed: ${meta.status}` }
    const base = ((await meta.json()) as { default_branch?: string }).default_branch
    if (!base) return { ok: false, error: 'no default branch' }

    const open = await call(`${api}/pulls?state=open&head=${encodeURIComponent(`${repo.split('/')[0]}:${branch}`)}`, 'GET')
    const existingPr = open.ok ? ((await open.json()) as Array<{ html_url: string }>)[0] : undefined

    const ref = await call(`${api}/git/ref/heads/${encodeURIComponent(base)}`, 'GET')
    if (!ref.ok) return { ok: false, error: `base ref failed: ${ref.status}` }
    const baseSha = ((await ref.json()) as { object?: { sha?: string } }).object?.sha
    if (!baseSha) return { ok: false, error: 'no base sha' }
    // 422: the branch already exists (an earlier run); the file is then committed on top of it.
    const made = await call(`${api}/git/refs`, 'POST', { ref: `refs/heads/${branch}`, sha: baseSha })
    if (!made.ok && made.status !== 422) return { ok: false, error: `branch failed: ${made.status} ${await safeText(made)}` }

    const cur = await call(`${api}/contents/${path}?ref=${encodeURIComponent(branch)}`, 'GET')
    const sha = cur.ok ? ((await cur.json()) as { sha?: string }).sha : undefined
    const put = await call(`${api}/contents/${path}`, 'PUT', {
      message: `Research: ${title}`.slice(0, 200),
      content: Buffer.from(content, 'utf8').toString('base64'),
      branch,
      ...(sha ? { sha } : {}),
    })
    if (!put.ok) return { ok: false, error: `commit failed: ${put.status} ${await safeText(put)}` }
    if (existingPr) return { ok: true, url: existingPr.html_url, updated: true }

    await ensureLabel(tok, repo, { name: RESEARCH_LABEL, color: '5319e7', description: 'A research finding added by Osborn for review' }, RESEARCH_FETCH_MS)
    const pr = await call(`${api}/pulls`, 'POST', {
      title: `Research: ${title}`.slice(0, 200),
      head: branch,
      base,
      body: `Adds \`${path}\`, a research finding saved by Osborn. Review it; the owner merges.`,
      draft: false,
    })
    if (!pr.ok) return { ok: false, error: `pr failed: ${pr.status} ${await safeText(pr)}` }
    const created = (await pr.json()) as { number: number; html_url: string }
    await call(`${api}/issues/${created.number}/labels`, 'POST', { labels: [RESEARCH_LABEL] }).catch(() => null)
    return { ok: true, url: created.html_url, updated: false }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'research pr failed' }
  }
}

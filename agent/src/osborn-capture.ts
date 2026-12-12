/**
 * osborn-capture.ts (#583): a project voice session files a problem with Osborn itself as one inert issue in
 * Osborn's own repo, in one move, and does not research it.
 *
 * The hub's `capture_issue` tool (osborn-capture-tool.ts) posts one `osborn_report` item through the follow-through
 * route to the fixed repo (`OSBORN_CAPTURE_REPO`); the route files it labelled `user-report`, so the issue agent waits
 * for the owner's `/agent`. After a capture, the rest of that user turn may not read Osborn's own source (Read/Grep/Glob,
 * or Bash naming an osborn/agent or osborn/frontend path), run gh/git against its repo, or send a Task/Agent naming either (`researchRefusal`, from the PreToolUse hook). Off unless `OSBORN_CAPTURE=on`.
 */
import { redactSecrets } from './content/secret-rules.js'
import { HIDDEN } from './founder-queue.js'
import { loopKey } from './loops-ledger.js'
import { postFollowThrough, type FollowThroughItem } from './follow-through-client.js'

export const OSBORN_CAPTURE_REPO = 'Erriccc/osborn'
/** The project id a capture posts under; the route files a capture-only batch into its own fixed repo and reads no link (#653). */
export const OSBORN_CAPTURE_PROJECT = `git:${OSBORN_CAPTURE_REPO.toLowerCase()}`
export const CAPTURE_SERVER = 'osborn'
export const CAPTURE_TOOL = `mcp__${CAPTURE_SERVER}__capture_issue`

export const captureEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => /^(on|1|true)$/i.test((env.OSBORN_CAPTURE || '').trim())

/** Why a capture call is refused for this caller, or null: sub-agents inherit every tool, only the main conversation files. */
export const captureCallRefusal = (toolName: string, agentType: unknown): string | null =>
  toolName === CAPTURE_TOOL && agentType ? 'Only the main conversation can file an Osborn issue; a sub-agent cannot. Report back to the main agent instead.' : null

const TITLE_MAX = 200
const EVIDENCE_MAX = 1200
const CAP = 5
const CAP_WINDOW_MS = 60 * 60_000
const OSBORN_REPO_RE = /erriccc\/osborn\b/i
const GIT_CMD_RE = /(^|[\s;&|(`$])(gh|git)\s/
const OSBORN_SOURCE_RE = /\/osborn\/(agent|frontend)(?![\w.-])/
const PATH_TOOLS = new Set(['Read', 'Grep', 'Glob'])
const RESEARCH_REFUSED = "Not allowed: this turn filed an Osborn issue, and it waits for the owner's /agent in Osborn's repo. Do not investigate or fix it here; carry on with the user's project."

const oneLine = (t: unknown): string => redactSecrets(String(t ?? '')).replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX)
const cleanEvidence = (t: unknown): string => redactSecrets(String(t ?? '')).replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ')
  .replace(HIDDEN, (c) => (c === '\n' ? c : '')).replace(/\n{3,}/g, '\n\n').trim().slice(0, EVIDENCE_MAX)

export interface OsbornCaptureOptions {
  frontendUrl: string
  syncToken: string | undefined | (() => string | undefined)
  fetchFn?: typeof fetch
  now?: () => number
}

export class OsbornCapture {
  #turn = 0
  #capturedTurn = -1
  #filed: number[] = []
  constructor(private readonly opts: OsbornCaptureOptions) {}

  noteUserTurn(_text: string): void { this.#turn++ }

  /** Files one Osborn problem and returns the text the model sees. */
  async capture(title: string, evidence: string): Promise<string> {
    const text = oneLine(title)
    if (!text) return 'Not filed: the title must not be empty. Say the Osborn problem in one line.'
    const now = (this.opts.now ?? Date.now)()
    this.#filed = this.#filed.filter((t) => now - t < CAP_WINDOW_MS)
    if (this.#filed.length >= CAP) return `Not filed: ${CAP} Osborn issues were filed in the last hour, the limit. Tell the user it stays local for now.`
    const token = typeof this.opts.syncToken === 'function' ? this.opts.syncToken() : this.opts.syncToken
    if (!token || !this.opts.frontendUrl) return 'Not filed: this machine has no sync token or frontend address to file with. Tell the user it stays local.'
    const body = cleanEvidence(evidence)
    const item: FollowThroughItem = { key: loopKey('osborn_report', text), kind: 'osborn_report', text, ...(body ? { body } : {}), source: 'explicit', origin: 'tool' }
    this.#filed.push(now)
    let detail = ''
    const reply = await postFollowThrough(this.opts.frontendUrl, token, OSBORN_CAPTURE_PROJECT, [item], this.opts.fetchFn ?? fetch, undefined, (d) => { detail = d })
    const r = reply === 'error' || reply === 'needs-link' ? null : reply.find((x) => x.key === item.key)
    if (r && (r.action === 'created' || r.action === 'skipped' || r.action === 'updated') && r.url) {
      this.#capturedTurn = this.#turn
      return `Filed ${r.url} in Osborn's repo. Do not investigate or fix it in this session; it waits for the owner's /agent there. Tell the user it is filed and go on with their project.`
    }
    if (r?.action === 'held') return 'Not filed: held back (it sounds security-related). Tell the user it stays local.'
    this.#filed.pop()
    return `Not filed: ${detail || 'the filing route did not file it'}. Tell the user it stays local.`
  }

  /** Why a main-agent call is refused because this turn already filed an Osborn issue, or null. */
  researchRefusal(toolName: string, toolInput: any, agentType: unknown): string | null {
    if (agentType || this.#capturedTurn !== this.#turn) return null
    const input = toolInput && typeof toolInput === 'object' ? toolInput : {}
    if (toolName === 'Bash') {
      const cmd = String(input.command ?? '')
      return (GIT_CMD_RE.test(cmd) && OSBORN_REPO_RE.test(cmd)) || OSBORN_SOURCE_RE.test(cmd) ? RESEARCH_REFUSED : null
    }
    if (toolName === 'Task' || toolName === 'Agent') {
      const text = `${input.prompt ?? ''} ${input.description ?? ''}`
      return OSBORN_REPO_RE.test(text) || OSBORN_SOURCE_RE.test(text) ? RESEARCH_REFUSED : null
    }
    if (PATH_TOOLS.has(toolName)) {
      const paths = [input.file_path, input.path, input.pattern].filter((p) => typeof p === 'string') as string[]
      return paths.some((p) => OSBORN_SOURCE_RE.test(p)) ? RESEARCH_REFUSED : null
    }
    return null
  }
}

let active: OsbornCapture | null = null
/** The process's capture, read by the PreToolUse hook. */
export function setActiveCapture(c: OsbornCapture | null): void { active = c }
export const activeCaptureRefusal = (toolName: string, toolInput: any, agentType: unknown): string | null =>
  active ? active.researchRefusal(toolName, toolInput, agentType) : null

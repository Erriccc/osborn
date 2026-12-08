// Claude usage limit in an issue-agent run (#1011): detect it, and plan the one re-dispatch on the OpenRouter fallback.
// Self-contained on purpose: issue-agent.yml copies this file out of origin/main (never the agent's own tree) and runs it
// after the agent step, so it imports nothing. A GitHub API rate limit (#980, scripts/gh-limit.ts) is a different limit and
// never counts: Claude's phrases are matched, GitHub's are not.

/** The pinned OpenRouter preset the fallback runs on (owner decision: never an unpinned model id). */
export const FALLBACK_MODEL = '@preset/ds-flex'
/** Claude Code through OpenRouter has no auto-mode classifier, so edits are accepted and never `auto`. */
export const FALLBACK_PERMISSION_MODE = 'acceptEdits'
export const FALLBACK_BASE_URL = 'https://openrouter.ai/api'

/** A run's final text longer than this is a real result, not a limit notice (a result may quote the phrases). */
const MAX_NOTICE_CHARS = 600
const CLAUDE_LIMIT = /hit your (?:\w+ )?(?:usage )?limit|usage limit (?:reached|exceeded)|Claude AI usage limit|API Error: 429|"type"\s*:\s*"rate_limit_error"|"rate_limit_error"|credit balance is too low/i

export type LimitVerdict = { limited: false } | { limited: true; reason: string; resets?: string }

/** The final text of a run says Claude's own weekly/usage/API limit stopped it. */
export function detectClaudeLimit(text: string): LimitVerdict {
  const t = String(text ?? '').trim()
  if (!t || t.length > MAX_NOTICE_CHARS || !CLAUDE_LIMIT.test(t)) return { limited: false }
  const resets = /resets?\s+(?:at\s+)?([^\n.·]{3,40}?(?:\(\w+\))?)\s*(?:$|[\n.·])/i.exec(t)?.[1]?.trim()
  return { limited: true, reason: t.replace(/\s+/g, ' ').slice(0, 300), ...(resets ? { resets } : {}) }
}

/** The last `result` entry of claude-code-action's execution file (a JSON array or one object), or ''. */
export function finalResultText(json: string): string {
  try {
    const data = JSON.parse(json)
    for (const e of (Array.isArray(data) ? data : [data]).reverse()) if (e && typeof e === 'object' && e.type === 'result') return String(e.result ?? '')
  } catch { /* an unreadable file is no verdict */ }
  return ''
}

export type RunInfo = {
  event: string // github.event_name
  mode?: string // workflow_dispatch input
  pr?: string; sha?: string; attempt?: string; reason?: string // dispatch inputs
  issue?: string; prNumber?: string; headSha?: string // target job outputs
  fallback?: string // the `limit` dispatch input: set on a fallback run
}
export type Dispatch = { mode: string; pr: string; sha: string; attempt: string; reason: string; limit: string }

/**
 * The re-dispatch for a run that ended on a Claude limit: the same run (a dispatch replays its own inputs; an issue event
 * starts the issue, a PR comment continues the PR from its head) carrying the limit text, which makes it a fallback run.
 * Null when it is not a limit, or when this run is itself the fallback (never a loop), or there is nothing to replay.
 */
export function planFallback(run: RunInfo, verdict: LimitVerdict): Dispatch | null {
  if (!verdict.limited || run.fallback) return null
  const limit = verdict.reason.replace(/[\r\n]+/g, ' ').slice(0, 400) // the notice text already names the reset time
  if (run.event === 'workflow_dispatch' && run.mode && run.pr && run.sha && run.attempt)
    return { mode: run.mode, pr: run.pr, sha: run.sha, attempt: run.attempt, reason: run.reason || '-', limit }
  if (run.prNumber && /^[0-9a-f]{40}$/.test(run.headSha ?? '')) return { mode: 'continue', pr: run.prNumber, sha: run.headSha!, attempt: '1', reason: 'Continue from the hand-off', limit }
  if (run.issue && !run.prNumber) return { mode: 'start', pr: run.issue, sha: '-', attempt: '1', reason: '-', limit }
  return null
}

// CLI (the workflow step): `tsx claude-limit.ts <execution-file>` prints `limited <reason>` or `ok`.
const isMain = typeof process !== 'undefined' && process.argv[1] && /claude-limit\.[tj]s$/.test(process.argv[1])
if (isMain) {
  const { readFileSync } = await import('node:fs')
  let raw = ''
  try { raw = readFileSync(process.argv[2], 'utf8') } catch { /* no file: no verdict */ }
  const v = detectClaudeLimit(finalResultText(raw))
  console.log(v.limited ? `limited ${JSON.stringify(v)}` : 'ok')
}

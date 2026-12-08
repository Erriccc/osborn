// Claude usage limit -> one re-dispatch on the OpenRouter Flash fallback (#1011): detection, the dispatch plan, and the
// issue-agent workflow proposal that wires them (checked as parsed YAML).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'
import { FALLBACK_MODEL, FALLBACK_PERMISSION_MODE, detectClaudeLimit, finalResultText, planFallback } from '../../scripts/claude-limit.js'
import { isRateLimited } from '../../scripts/gh-limit.js'

// Detection: the weekly-limit text of #703 (posted as a normal result) and the API forms count; GitHub's rate limit does not.
const weekly = "You've hit your weekly limit · resets Dec 7, 3am (UTC)"
let v = detectClaudeLimit(weekly)
assert.ok(v.limited && /weekly limit/.test(v.reason) && v.resets === 'Dec 7, 3am (UTC)', JSON.stringify(v))
assert.equal(detectClaudeLimit('Claude AI usage limit reached|1733400000').limited, true)
assert.equal(detectClaudeLimit('API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of requests exceeded"}}').limited, true)
for (const gh of ['gh: API rate limit exceeded for installation ID 123. (HTTP 403)', 'You have exceeded a secondary rate limit', 'HTTP 429 from gh']) {
  assert.equal(isRateLimited({ text: gh }), true)
  assert.equal(detectClaudeLimit(gh).limited, false, `GitHub limit is not a Claude limit: ${gh}`)
}
assert.equal(detectClaudeLimit('').limited, false)
assert.equal(detectClaudeLimit('Opened PR #12. Fixed the weekly limit counter in billing.').limited, false)
assert.equal(detectClaudeLimit(`Done. ${'x'.repeat(700)} It said: ${weekly}`).limited, false, 'a long real result may quote the phrase')

// The verdict reads the last result entry of the execution file.
const file = JSON.stringify([{ type: 'assistant' }, { type: 'result', result: weekly }])
assert.equal(finalResultText(file), weekly)
assert.equal(finalResultText(JSON.stringify({ type: 'result', result: 'ok' })), 'ok')
assert.equal(finalResultText('not json'), '')

// Plan: the same run goes again with the limit text; a fallback run never re-dispatches itself.
const limit = detectClaudeLimit(weekly)
const HEAD = 'a'.repeat(40)
let d = planFallback({ event: 'issues', issue: '703' }, limit)
assert.deepEqual({ mode: d?.mode, pr: d?.pr, sha: d?.sha }, { mode: 'start', pr: '703', sha: '-' })
assert.match(d!.limit, /weekly limit.*resets Dec 7, 3am \(UTC\)/)
d = planFallback({ event: 'issue_comment', issue: '12', prNumber: '40', headSha: HEAD }, limit)
assert.deepEqual({ mode: d?.mode, pr: d?.pr, sha: d?.sha }, { mode: 'continue', pr: '40', sha: HEAD })
d = planFallback({ event: 'workflow_dispatch', mode: 'ci-retry', pr: '40', sha: HEAD, attempt: '3', reason: 'typecheck failed' }, limit)
assert.deepEqual({ mode: d?.mode, pr: d?.pr, sha: d?.sha, attempt: d?.attempt, reason: d?.reason }, { mode: 'ci-retry', pr: '40', sha: HEAD, attempt: '3', reason: 'typecheck failed' })
assert.equal(planFallback({ event: 'issues', issue: '703' }, { limited: false }), null, 'no limit, no dispatch')
assert.equal(planFallback({ event: 'issues', issue: '703', fallback: 'weekly limit' }, limit), null, 'a fallback run never re-dispatches')
assert.equal(planFallback({ event: 'workflow_dispatch', mode: 'start', pr: '5', sha: '-', attempt: '1', reason: '-', fallback: 'x' }, limit), null)
assert.equal(planFallback({ event: 'issues', issue: '703' }, detectClaudeLimit('gh: API rate limit exceeded (HTTP 403)')), null, 'a GitHub API limit never falls back')

// The workflow: the fallback step has no OAuth token, uses the pinned preset and acceptEdits, and a fallback run cannot dispatch.
// Read the live workflow once it carries the change, else the pending proposal (/apply-workflows moves it).
const live = readFileSync(new URL('../../.github/workflows/issue-agent.yml', import.meta.url), 'utf8')
const wf = parseYaml(live.includes('fallback-dispatch') ? live : readFileSync(new URL('../../.github/workflow-proposals/issue-agent.yml', import.meta.url), 'utf8'))
const claude = wf.jobs.agent.steps.find((s: any) => s.id === 'claude')
const w = claude.with
assert.equal(FALLBACK_MODEL, '@preset/ds-flex'); assert.equal(FALLBACK_PERMISSION_MODE, 'acceptEdits')
assert.match(w.claude_code_oauth_token, /^\$\{\{ inputs\.limit == '' && secrets\.CLAUDE_CODE_OAUTH_TOKEN \|\| '' \}\}$/, 'OAuth token only on a Claude-first run')
assert.doesNotMatch(JSON.stringify(claude.env), /CLAUDE_CODE_OAUTH_TOKEN/)
assert.match(w.anthropic_api_key, /inputs\.limit != '' && secrets\.OPENROUTER_API_KEY/)
assert.match(claude.env.ANTHROPIC_BASE_URL, /inputs\.limit != '' && 'https:\/\/openrouter\.ai\/api'/)
assert.match(w.claude_args, /inputs\.limit != '' && 'acceptEdits' \|\| 'auto'/)
assert.ok(w.claude_args.includes(`--model "${FALLBACK_MODEL}"`), 'pinned preset')
assert.equal(wf.on.workflow_dispatch.inputs.limit.default, '')
const fb = wf.jobs['fallback-dispatch']
assert.match(fb.if, /inputs\.limit == ''/, 'never from a fallback run')
assert.match(fb.if, /needs\.agent\.outputs\.limited == 'true'/)
assert.deepEqual(fb.permissions, { actions: 'write', 'pull-requests': 'read' })
assert.match(String(fb.steps.at(-1).run), /-f limit=/)
assert.doesNotMatch(JSON.stringify(wf.jobs['fallback-dispatch']), /CLAUDE_CODE_OAUTH_TOKEN|OPENROUTER_API_KEY/)
// The detector runs from the default branch, never the agent's tree.
assert.match(String(wf.jobs.agent.steps.find((s: any) => s.id === 'limit').run), /git show "origin\/\$DEFAULT_BRANCH:scripts\/claude-limit\.ts"/)

console.log('claude-limit: ok')

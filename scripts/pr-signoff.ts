// Sign-off on every PR (#745): reads the PR body's Steward, Reviewer and Tested sections,
// keeps one `<!-- pr-signoff -->` comment and sets `steward` / `reviewer` commit statuses
// on the head. Statuses say "Claimed": they report what the body says, not a re-run.
// Run from the base branch by .github/workflows/pr-signoff.yml (never the PR's own copy).
import { fileURLToPath } from 'node:url'
import { bodySection, signedOff, stripComments, quote, upsertMarked, ghSend, ghOne, gh } from './issue-sweep.js'
import { REPO } from '../frontend/src/lib/github-issue-mirror.js'

export const SIGNOFF_MARKER = '<!-- pr-signoff -->'
// The steward's words and the pre-pr-reviewer's own (`ship | fix first | do not ship`, then `OPEN: n BLOCKER ...`).
const VERDICT = /^\W*(?:Verdict:\W*)?(CLEAN|REFACTORED|BLOCK-resolved|BLOCK|DO NOT SHIP|SHIP|FIX FIRST|OPEN)\b/i
/** A `Live check:` or `Verify:` line, bullet and checkbox prefix allowed (as in post-merge-check's parseLiveChecks). */
const LIVE_LINE = /^[ \t]*(?:[-*][ \t]+)?(?:\[[ xX]\][ \t]+)?((?:Live check|Verify):.*)$/i
/** agent-review.yml fails a PR only on an open BLOCKER or MAJOR; MINOR alone passes. */
const openBlocking = (text: string) => {
  const open = /\bOPEN:(.*)/i.exec(text)?.[1] ?? ''
  return [...open.matchAll(/(\d+)\s*(BLOCKER|MAJOR)\b/gi)].some((m) => +m[1] > 0)
}

/** A PR whose files are all under .github/ and none a workflow has no test checks to run. */
export const noTestChecks = (files: string[]) =>
  files.length > 0 && files.every((f) => f.startsWith('.github/') && !f.startsWith('.github/workflows/'))

/** First line of a section: its verdict word and the rest as the root cause or findings. */
export function verdictOf(section: string) {
  const text = section.replace(/\r/g, '').trim()
  const first = text.split('\n')[0] ?? ''
  const m = VERDICT.exec(first)
  return { verdict: m ? m[1] : '', good: !!m && (/^SHIP$/i.test(m[1]) ? !openBlocking(text) : /^OPEN$/i.test(m[1]) && !openBlocking(text)), text }
}

export function signoff({ body, files = [] as string[] }: { body: string; files?: string[] }) {
  const stewardV = verdictOf(bodySection(body, 'Steward'))
  // The steward's good words are the sweep's own rule (signedOff), applied to the verdict line.
  const steward = { ...stewardV, good: !!stewardV.verdict && signedOff(`## Steward\n${stewardV.text.split('\n')[0]}`) }
  const reviewer = verdictOf(bodySection(body, 'Reviewer'))
  const tested = bodySection(body, 'Tested').replace(/\r/g, '').trim()
  const live = [...stripComments(body).replace(/\r/g, '').matchAll(new RegExp(LIVE_LINE.source, 'gim'))].map((m) => quote(m[1], 500))
  const docsOnly = noTestChecks(files)
  const row = (name: string, v: ReturnType<typeof verdictOf>) =>
    `**${name}:** ${v.verdict ? `${v.verdict}${v.good ? '' : ' (not signed off)'}` : 'missing: the PR body has no verdict line'}${v.text.includes('\n') ? `\n${v.text.split('\n').slice(1).map((l) => quote(l, 500)).filter(Boolean).join('\n')}` : ''}`
  const lines = [
    SIGNOFF_MARKER,
    '### Sign-off (claimed in the PR body, not re-run here)',
    row('Steward', steward),
    row('Reviewer', reviewer),
    `**Tests run:** ${docsOnly ? 'none: this PR changes only `.github/` outside workflows, so no test checks apply.' : tested.split('\n').filter((l) => !LIVE_LINE.test(l)).map((l) => quote(l, 500)).filter(Boolean).join('\n') || 'not stated in the PR body'}`,
    `**Not run live:** ${live.length ? `\n${live.map((l) => `- ${l}`).join('\n')}` : 'nothing listed'}`,
  ]
  // No verdict, no status: a PR whose body carries none (an issue-agent PR relies on agent-review) must not read as red.
  const status = (v: ReturnType<typeof verdictOf>) => v.verdict ? { state: v.good ? 'success' : 'failure', description: `Claimed: ${v.verdict}`.slice(0, 140) } : null
  return { comment: lines.join('\n'), statuses: { steward: status(steward), reviewer: status(reviewer) }, docsOnly }
}

/** One marker comment per PR, edited in place; the same-repo PR's head gets both statuses. */
export function writeSignoff(pr: any, files: string[], comments: any[], send = ghSend) {
  const s = signoff({ body: pr.body ?? '', files })
  const wrote = upsertMarked(pr.number, SIGNOFF_MARKER, s.comment, comments, send)
  for (const [context, st] of Object.entries(s.statuses)) if (st) send('POST', `repos/${REPO}/statuses/${pr.head.sha}`, { ...st, context })
  return `PR #${pr.number}: comment ${wrote}, steward ${s.statuses.steward?.state ?? 'none'}, reviewer ${s.statuses.reviewer?.state ?? 'none'}`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const n = process.argv[2]
  if (!/^\d+$/.test(n ?? '')) throw new Error('usage: pr-signoff.ts <pr number>')
  const pr = ghOne(`repos/${REPO}/pulls/${n}`)
  if (pr.head?.repo?.full_name !== REPO) { console.log(`PR #${n} is from a fork: no sign-off written`); process.exit(0) }
  const files = gh(`repos/${REPO}/pulls/${n}/files?per_page=100`).map((f) => f.filename)
  console.log(writeSignoff(pr, files, gh(`repos/${REPO}/issues/${n}/comments?per_page=100`)))
}

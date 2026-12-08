// Sign-off on every PR (#745): reads the PR body's Steward, Reviewer and Tested sections,
// keeps one `<!-- pr-signoff -->` comment and sets `steward` / `reviewer` commit statuses
// on the head. Statuses say "Claimed": they report what the body says, not a re-run.
// Run from the base branch by .github/workflows/pr-signoff.yml (never the PR's own copy).
import { fileURLToPath } from 'node:url'
import { bodySection, ghSend, gh } from './issue-sweep.js'
import { REPO } from '../frontend/src/lib/github-issue-mirror.js'

export const SIGNOFF_MARKER = '<!-- pr-signoff -->'
const VERDICT = /^\W*(CLEAN|REFACTORED|BLOCK-resolved|BLOCK|APPROVED|OK|FIX FIRST|FIX-FIRST|OPEN)\b/i
const GOOD = /^(CLEAN|REFACTORED|BLOCK-resolved|APPROVED|OK)$/i

/** A PR whose files are all under .github/ and none a workflow has no test checks to run. */
export const noTestChecks = (files: string[]) =>
  files.length > 0 && files.every((f) => f.startsWith('.github/') && !f.startsWith('.github/workflows/'))

/** First line of a section: its verdict word and the rest as the root cause or findings. */
export function verdictOf(section: string) {
  const text = section.replace(/\r/g, '').trim()
  const first = text.split('\n')[0] ?? ''
  const m = VERDICT.exec(first)
  return { verdict: m ? m[1] : '', good: !!m && GOOD.test(m[1]), text }
}

export function signoff({ body, files = [] as string[] }: { body: string; files?: string[] }) {
  const steward = verdictOf(bodySection(body, 'Steward'))
  const reviewer = verdictOf(bodySection(body, 'Reviewer'))
  const tested = bodySection(body, 'Tested').replace(/\r/g, '').trim()
  const live = [...body.replace(/\r/g, '').matchAll(/^\s*(?:[-*]\s*(?:\[[ xX]\]\s*)?)?((?:Live check|Verify):.*)$/gim)].map((m) => m[1].trim())
  const docsOnly = noTestChecks(files)
  const row = (name: string, v: ReturnType<typeof verdictOf>) =>
    `**${name}:** ${v.verdict ? `${v.verdict}${v.good ? '' : ' (not signed off)'}` : 'missing: the PR body has no verdict line'}${v.text.includes('\n') ? `\n${v.text.split('\n').slice(1).join('\n').trim()}` : ''}`
  const lines = [
    SIGNOFF_MARKER,
    '### Sign-off (claimed in the PR body, not re-run here)',
    row('Steward', steward),
    row('Reviewer', reviewer),
    `**Tests run:** ${docsOnly ? 'none: this PR changes only `.github/` outside workflows, so no test checks apply.' : tested.split('\n').filter((l) => !/^(Live check|Verify):/i.test(l.trim())).join('\n').trim() || 'not stated in the PR body'}`,
    `**Not run live:** ${live.length ? `\n${live.map((l) => `- ${l}`).join('\n')}` : 'nothing listed'}`,
  ]
  const status = (v: ReturnType<typeof verdictOf>) => ({
    state: v.good ? 'success' : 'failure',
    description: (v.verdict ? `Claimed: ${v.verdict}` : 'No verdict in the PR body').slice(0, 140),
  })
  return { comment: lines.join('\n'), statuses: { steward: status(steward), reviewer: status(reviewer) }, docsOnly }
}

/** One marker comment per PR, edited in place; the same-repo PR's head gets both statuses. */
export function writeSignoff(pr: any, files: string[], comments: any[], send = ghSend) {
  const s = signoff({ body: pr.body ?? '', files })
  const own = comments.find((c) => String(c.body ?? '').startsWith(SIGNOFF_MARKER) && c.user?.type === 'Bot')
  const wrote = own && own.body === s.comment ? 'unchanged'
    : own ? (send('PATCH', `repos/${REPO}/issues/comments/${own.id}`, { body: s.comment }), 'updated')
    : (send('POST', `repos/${REPO}/issues/${pr.number}/comments`, { body: s.comment }), 'created')
  for (const [context, st] of Object.entries(s.statuses)) send('POST', `repos/${REPO}/statuses/${pr.head.sha}`, { ...st, context })
  return `PR #${pr.number}: comment ${wrote}, steward ${s.statuses.steward.state}, reviewer ${s.statuses.reviewer.state}`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const n = process.argv[2]
  if (!/^\d+$/.test(n ?? '')) throw new Error('usage: pr-signoff.ts <pr number>')
  const pr = gh(`repos/${REPO}/pulls/${n}`)[0]
  if (pr.head?.repo?.full_name !== REPO) { console.log(`PR #${n} is from a fork: no sign-off written`); process.exit(0) }
  const files = gh(`repos/${REPO}/pulls/${n}/files?per_page=100`).map((f) => f.filename)
  console.log(writeSignoff(pr, files, gh(`repos/${REPO}/issues/${n}/comments?per_page=100`)))
}

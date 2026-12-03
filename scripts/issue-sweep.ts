// Report-only issue sweep (docs/issue-flow.md). Reads GitHub; the one write is `--ledger --write`,
// which creates or edits the single "Backlog ledger" issue body (never closes, labels or triggers).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { terms } from '../agent/src/stopwords.js'
import { FOLLOW_THROUGH_LABEL, REPO } from '../frontend/src/lib/github-issue-mirror.js'

export const DAY = 864e5
const CLAIM = /^claim:\s+(\S+)\s+(\S+)\s+(\S+?)[.,;]*[ \t]*$/m
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

/** Issue numbers a text refers to: `#N` only, not hex colours (`#1e293b`) or other-repo refs (`owner/repo#10`). */
export const refs = (text: string): number[] => [...text.matchAll(/(?<![\w/])#(\d+)\b/g)].map((m) => +m[1])

/** Latest-claim line parser. ms is NaN when the expiry is not a full ISO time with Z or an offset. */
export function parseClaim(body: string) {
  const m = CLAIM.exec(body ?? '')
  if (!m) return null
  return { agent: m[1], expiry: m[3], ms: ISO.test(m[3]) ? Date.parse(m[3]) : NaN }
}

export const shared = (a: Set<string>, b: Set<string>): number => {
  let n = 0
  for (const t of a) if (b.has(t)) n++
  return n
}
const jaccard = (a, b) => {
  const n = shared(a, b)
  return a.size + b.size - n ? n / (a.size + b.size - n) : 0
}
const labelNames = (i) => (i.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name))
const claimed = (i) => labelNames(i).includes('q:claimed')

/** issues: open issues (no PRs); prs: merged PRs {number,title,body}; comments: {[issue#]: [{body,created_at}]}; branches: branch names */
export function sweep({ issues, prs, openPrs = [] as any[], branches = [] as string[], comments = {}, config = {} as { parked?: number[]; founderDecision?: number[] }, now = Date.now(), dupThreshold = 0.5 }) {
  const skip = new Set([...(config.parked ?? []), ...(config.founderDecision ?? [])])
  const open = issues.filter((i) => !skip.has(i.number))
  const age = (i) => (now - Date.parse(i.created_at)) / DAY
  const idle = (i) => (now - Date.parse(i.updated_at)) / DAY
  const pick = (f) => open.filter(f).map((i) => i.number)
  const buckets = { 'under 2d': 0, '2-7d': 0, '7-30d': 0, 'over 30d': 0 }
  for (const i of open) buckets[age(i) < 2 ? 'under 2d' : age(i) < 7 ? '2-7d' : age(i) < 30 ? '7-30d' : 'over 30d']++
  const mentioned = new Map()
  for (const p of prs) for (const n of refs(`${p.title} ${p.body ?? ''}`)) {
    if (n !== p.number && !mentioned.has(n)) mentioned.set(n, p.number)
  }
  const refd = new Set(mentioned.keys())
  const openRef = new Set<number>()
  for (const p of openPrs) for (const n of refs(`${p.title} ${p.body ?? ''}`)) if (n !== p.number) openRef.add(n)
  const note = (i) => labelNames(i).includes(FOLLOW_THROUGH_LABEL)
  // The autopilot network claims with the label plus an auto/<n>-* branch or an open PR, no comment.
  const inFlight = new Set(openRef)
  for (const b of branches) { const m = /^auto\/(\d+)-/.exec(b); if (m) inFlight.add(+m[1]) }
  const expiredClaims = []
  for (const i of open.filter(claimed)) {
    const last = [...(comments[i.number] ?? [])].reverse().map((c) => parseClaim(c.body)).find(Boolean)
    if (!last) { if (!inFlight.has(i.number)) expiredClaims.push({ number: i.number, reason: 'no claim comment' }) }
    else if (Number.isNaN(last.ms)) expiredClaims.push({ number: i.number, agent: last.agent, reason: 'bad expiry' })
    else if (last.ms < now && !inFlight.has(i.number)) expiredClaims.push({ number: i.number, agent: last.agent, expiry: last.expiry })
  }
  const tt = open.map((i) => ({ n: i.number, t: terms(i.title) }))
  const duplicates = []
  for (let a = 0; a < tt.length; a++) for (let b = a + 1; b < tt.length; b++)
    if (shared(tt[a].t, tt[b].t) >= 2 && jaccard(tt[a].t, tt[b].t) >= dupThreshold) duplicates.push([tt[a].n, tt[b].n])
  return {
    total: open.length,
    excluded: issues.length - open.length,
    expiredClaims,
    closeCandidates: pick((i) => refd.has(i.number)).map((n) => ({ number: n, pr: mentioned.get(n) })),
    unclaimed: pick((i) => !note(i) && !claimed(i) && !openRef.has(i.number)),
    claimable: pick((i) => !note(i) && !claimed(i) && !openRef.has(i.number) && age(i) > 1),
    stale7d: pick((i) => !note(i) && idle(i) >= 7),
    unlabelled: pick((i) => !labelNames(i).length),
    duplicates,
    buckets,
  }
}

export function render(r) {
  const list = (a) => (a.length ? a.map((n) => `#${n}`).join(' ') : 'none')
  return [
    `# Issue sweep (${r.total} open, ${r.excluded} parked or awaiting founder decision, excluded)`,
    `## Expired claims\n${r.expiredClaims.length ? r.expiredClaims.map((c) => `- #${c.number} ${c.agent ?? ''} ${c.expiry ?? c.reason}`).join('\n') : 'none'}`,
    `## Open but mentioned by a merged PR (candidates to close, not closed)\n${r.closeCandidates.length ? r.closeCandidates.map((c) => `- #${c.number} (PR #${c.pr})`).join('\n') : 'none'}`,
    `## Likely duplicates\n${r.duplicates.length ? r.duplicates.map((g) => `- ${list(g)}`).join('\n') : 'none'}`,
    `## Unclaimed (no q:claimed label, no open PR mentions it)\n${list(r.unclaimed)}`,
    `## Claimable by the hourly loop and Muse (no q:claimed label, open over 24h)\n${list(r.claimable)}`,
    `## Stale 7d+\n${list(r.stale7d)}`,
    `## No label\n${list(r.unlabelled)}`,
    `## By age\n${Object.entries(r.buckets).map(([k, v]) => `- ${k}: ${v}`).join('\n')}`,
  ].join('\n\n')
}

// ---- Backlog ledger (#710 digest + leftovers): derived each run, never stored. ----
export const LEDGER_TITLE = 'Backlog ledger'
export const LEDGER_MARKER = '<!-- backlog-ledger -->'
/** Who the automation posts as: the repo's own token, or the loop's GitHub App (issue-agent.yml). */
export const BOTS = ['github-actions[bot]', 'osborn-voice-native[bot]']
export const isBot = (login: unknown) => BOTS.includes(String(login))
const OWNER = (process.env.OWNER || 'Erriccc').trim()
const QUESTION = 'Question for owner:'

/** Quoted issue text is data: no @mentions (zero-width space after @), no HTML, no links, images or code spans, one line. */
export const quote = (s: string, max = 300) =>
  String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max).replace(/@/g, '@​').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`[\]!]/g, (c) => `\\${c}`)

/** Repo-wide comments (one paginated call) grouped by issue or PR number, from their issue_url. */
export const groupComments = (all: any[]): Record<number, any[]> => {
  const out: Record<number, any[]> = {}
  for (const c of all) {
    const n = Number(/\/issues\/(\d+)$/.exec(String(c.issue_url ?? ''))?.[1])
    if (n) (out[n] ??= []).push(c)
  }
  return out
}

/** `Refs #N` and `Closes on proof: #N` targets in a PR body (not Fixes/Closes/Resolves): merging leaves the issue open. */
export const refsOnly = (body: string): number[] =>
  [...String(body ?? '').matchAll(/\b(?:Refs:?|Closes on proof:)\s+#(\d+)\b/gi)].map((m) => +m[1])

/** Unticked `- [ ]` lines after the first "Not done" in a comment, up to its "Verify after deploy" list or an owner question (either may be bold or a heading) or the next `## ` heading. */
export const notDone = (body: string): string[] => {
  const s = String(body ?? '')
  const at = s.indexOf('Not done')
  if (at < 0) return []
  const lines = s.slice(at).split('\n')
  const end = lines.findIndex((l, i) => i > 0 && /^\s*(?:[#*_]+\s*)?(?:Verify after deploy|Question for owner)|^## /.test(l))
  return lines.slice(0, end < 0 ? undefined : end).map((l) => /^\s*[-*] \[ \]\s+(.+)$/.exec(l)?.[1]).filter(Boolean) as string[]
}

/** #710's rule: the newest bot "Question for owner:" comment with no later owner comment, else null. */
export const openQuestion = (comments: any[], owner = OWNER) => {
  const cs = [...comments].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  // Only the agent's own questions: anyone can comment on a public repo.
  const qi = cs.map((c) => isBot(c.user?.login) && String(c.body ?? '').includes(QUESTION)).lastIndexOf(true)
  if (qi < 0) return null
  // The agent edits its progress comment to add the question, so time it from the edit.
  const asked = Date.parse(cs[qi].updated_at ?? cs[qi].created_at)
  return cs.slice(qi + 1).some((c) => c.user?.login === owner && Date.parse(c.created_at) >= asked) ? null : cs[qi]
}

/**
 * items: open issues AND PRs (the issues API shape: number, title, created_at, labels, pull_request?);
 * openPrs: open PRs {number,title,draft,created_at}; mergedPrs: {number,title,body,merged_at};
 * comments: {[number]: [{user:{login},body,created_at}]}. Waiting on you: openQuestion(), plus `needs:founder`.
 */
export function ledger({ items, openPrs = [] as any[], mergedPrs = [] as any[], comments = {} as Record<number, any[]>, owner = OWNER, skip = [] as number[] }) {
  const own = new Set(skip)
  const live = items.filter((i) => !own.has(i.number))
  const waiting = []
  for (const i of live) {
    const q = openQuestion(comments[i.number] ?? [], owner)
    const founder = labelNames(i).includes('needs:founder')
    if (!q && !founder) continue
    const line = q ? String(q.body).split('\n').find((l) => l.includes(QUESTION))!.replace(/^.*?Question for owner:/, '') : ''
    waiting.push({ number: i.number, title: i.title, pr: !!i.pull_request, since: q?.created_at ?? i.created_at, question: line.trim() ? quote(line) : null, needsFounder: founder })
  }
  waiting.sort((a, b) => Date.parse(a.since) - Date.parse(b.since))
  const awaiting = openPrs.map((p) => ({ number: p.number, title: p.title, draft: !!p.draft, created_at: p.created_at }))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  const openIssues = new Map<number, any>(live.filter((i) => !i.pull_request).map((i) => [i.number, i]))
  const byIssue = new Map<number, number[]>()
  for (const p of [...mergedPrs].sort((a, b) => Date.parse(a.merged_at) - Date.parse(b.merged_at)))
    for (const n of new Set(refsOnly(p.body))) if (openIssues.has(n)) byIssue.set(n, [...(byIssue.get(n) ?? []), p.number])
  const leftovers = []
  for (const [n, prNums] of byIssue) {
    const c = [...(comments[n] ?? [])].filter((x) => isBot(x.user?.login) && String(x.body ?? '').includes('Not done'))
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).pop()
    const lines = c ? notDone(c.body).map((t) => quote(t, 500)) : []
    if (lines.length) leftovers.push({ number: n, title: openIssues.get(n).title, prs: prNums, items: lines })
  }
  leftovers.sort((a, b) => a.number - b.number)
  return { waiting, awaiting, leftovers }
}

export function renderLedger(l, duplicates: number[][], url = `https://github.com/${REPO}`, now = new Date()) {
  const link = (n: number, pr = false) => `[#${n}](${url}/${pr ? 'pull' : 'issues'}/${n})`
  const t = (s: string) => quote(s, 200)
  const waiting = l.waiting.map((w) => `- ${link(w.number, w.pr)} ${t(w.title)} (since ${w.since.slice(0, 10)}${w.needsFounder ? ', needs:founder' : ''})${w.question ? `\n  > ${w.question}` : ''}`)
  const prs = l.awaiting.map((p) => `- ${link(p.number, true)} ${t(p.title)}${p.draft ? ' (draft)' : ''}`)
  const left = l.leftovers.map((x) => `### ${link(x.number)} ${t(x.title)}\nMerged with Refs: ${x.prs.map((n) => link(n, true)).join(', ')}\n${x.items.map((s) => `- [ ] ${s}`).join('\n')}`)
  const dupes = duplicates.map((g) => `- ${g.map((n) => link(n)).join(' ')}`)
  const sec = (h: string, a: string[]) => `## ${h} (${a.length})\n${a.length ? a.join('\n') : 'none'}`
  return [
    LEDGER_MARKER,
    sec('Waiting on you', waiting),
    sec('PRs awaiting merge', prs),
    sec('Leftovers after merge', left),
    sec('Likely duplicates', dupes),
    `Refreshed ${now.toISOString().slice(0, 16)}Z by the backlog-ledger workflow (\`scripts/issue-sweep.ts --ledger --write\`); do not edit by hand. Report-only: it never closes, labels or starts anything.`,
  ].join('\n\n')
}

/** The one ledger issue: the bot's or owner's, by exact title or marker; lowest number wins. */
export const findLedger = (issues: any[], owner = OWNER) =>
  issues.filter((i) => (isBot(i.user?.login) || i.user?.login === owner) && (i.title === LEDGER_TITLE || String(i.body ?? '').includes(LEDGER_MARKER)))
    .sort((a, b) => a.number - b.number)[0]

/** Edits the found ledger, else creates it: never a second one. */
export function writeLedger(self: { number: number } | undefined, body: string, send = ghSend) {
  if (self) { send('PATCH', `repos/${REPO}/issues/${self.number}`, { body }); return `Updated #${self.number}` }
  return `Created #${send('POST', `repos/${REPO}/issues`, { title: LEDGER_TITLE, body }).number}`
}

// ---- Auto-continue (issue-agent.yml `continue` job): start the next run from this run's hand-off. ----
const isHandoff = (c) => {
  const b = String(c.body ?? '')
  return isBot(c.user?.login) && b.includes('Not done') && !b.startsWith('Issue agent result') && !/<!-- agent-(ci-retry|continue)/.test(b)
}
const sameSet = (a: string[], b: string[]) => {
  const x = new Set(a.map((s) => s.trim())), y = new Set(b.map((s) => s.trim()))
  return x.size === y.size && [...x].every((s) => y.has(s))
}

/**
 * comments: the issue's and its PR's comments {user:{login},body,created_at,updated_at};
 * trigger: 'owner' (owner opened the issue or commented /agent), 'continue' or 'ci-retry'; moved: the PR head moved in
 * this run; runStartedAt: this run's start; continueRuns: created_at of issue-agent runs titled "Continue pr-<pr> ".
 * No `needs:founder` check: nothing removes that label after an owner /agent (#719 unapplied), so it would stop every
 * later chain on the issue; openQuestion() is the stop. 'skip' posts nothing: only when Not done is empty or the chain is
 * not this run's (CI fix run, newer /agent: a stop note would be an open question that stops that chain); else 'stop'.
 */
export function continueDecision({ comments, trigger, moved, runStartedAt, continueRuns = [] as string[], owner = OWNER }: { comments: any[]; trigger: string; moved: boolean; runStartedAt: string; continueRuns?: string[]; owner?: string }): { action: 'dispatch'; attempt: number } | { action: 'stop' | 'skip'; reason: string } {
  if (trigger !== 'owner' && trigger !== 'continue') return { action: 'skip', reason: 'only an owner-started run or a continuation continues, never a CI fix run' }
  if (!Date.parse(runStartedAt)) return { action: 'stop', reason: "could not read this run's start time" }
  const cs = [...comments].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  const since = cs.filter((c) => c.user?.login === owner && String(c.body ?? '').startsWith('/agent')).at(-1)?.created_at
  // That /agent started its own run, queued behind this one, and its continue job carries the chain.
  if (since && !(Date.parse(since) < Date.parse(runStartedAt))) return { action: 'skip', reason: 'a newer owner /agent started its own run' }
  const hand = cs.filter(isHandoff)
  const cur = hand.at(-1)
  if (!cur || !(Date.parse(cur.updated_at ?? cur.created_at) >= Date.parse(runStartedAt))) return { action: 'stop', reason: 'this run left no hand-off' }
  const left = notDone(cur.body)
  if (!left.length) return { action: 'skip', reason: 'Not done is empty' }
  // No "Left off at:" line is fine: the next run resumes from the Not done list (issue-agent-prompt.md).
  if (openQuestion(cs, owner)) return { action: 'stop', reason: 'a question for the owner is open' }
  const prev = hand.at(-2)
  if (!moved && prev && sameSet(notDone(prev.body), left)) return { action: 'stop', reason: 'no progress: the branch did not move and Not done is unchanged' }
  // No cap (owner decision): the no-progress stop above ends a chain. The count only numbers the continuation.
  return { action: 'dispatch', attempt: continueRuns.filter((t) => !since || Date.parse(t) > Date.parse(since)).length + 1 }
}

/** `--continue --pr P [--issue N] --moved true|false --run-id ID --trigger T`: prints "dispatch <k>", "stop <reason>" or "skip <reason>". */
function continueCli(argv: string[]) {
  const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? String(argv[i + 1] ?? '') : '' }
  const pr = arg('--pr'), issue = arg('--issue'), runId = arg('--run-id')
  if (!/^\d+$/.test(pr) || !/^\d+$/.test(runId) || (issue && !/^\d+$/.test(issue))) return 'stop bad arguments to the continue decision'
  const nums = [...new Set([pr, issue].filter(Boolean))]
  const comments = nums.flatMap((n) => gh(`repos/${REPO}/issues/${n}/comments?per_page=100`))
  const runStartedAt = gh(`repos/${REPO}/actions/runs/${runId}`)[0]?.run_started_at
  const continueRuns = gh(`repos/${REPO}/actions/workflows/issue-agent.yml/runs?event=workflow_dispatch&per_page=100`)
    .flatMap((p) => p.workflow_runs ?? []).filter((r) => String(r.display_title ?? '').startsWith(`Continue pr-${pr} `)).map((r) => r.created_at)
  const d = continueDecision({ comments, trigger: arg('--trigger'), moved: arg('--moved') === 'true', runStartedAt, continueRuns })
  return d.action === 'dispatch' ? `dispatch ${d.attempt}` : `${d.action} ${d.reason}`
}

export const gh = (path) => {
  const out = execFileSync('gh', ['api', '--paginate', '--slurp', path], { encoding: 'utf8', maxBuffer: 1 << 28 })
  return JSON.parse(out).flat()
}
/** One POST/PATCH; the JSON body goes on stdin, never on the command line. */
export const ghSend = (method: string, path: string, body: object) =>
  JSON.parse(execFileSync('gh', ['api', '-X', method, path, '--input', '-'], { input: JSON.stringify(body), encoding: 'utf8', maxBuffer: 1 << 26 }))

const isMain = process.argv[1] === fileURLToPath(import.meta.url)
if (isMain && process.argv.includes('--continue')) console.log(continueCli(process.argv))
else if (isMain) {
  const config = JSON.parse(readFileSync(new URL('../docs/issue-sweep-config.json', import.meta.url), 'utf8'))
  const items = gh(`repos/${REPO}/issues?state=open&per_page=100`)
  const issues = items.filter((i) => !i.pull_request)
  const closedPrs = gh(`repos/${REPO}/pulls?state=closed&per_page=100`)
  const prs = closedPrs.filter((p) => p.merged_at)
  const openPrs = gh(`repos/${REPO}/pulls?state=open&per_page=100`)
  // A branch whose PR is closed or merged is no longer a claim (the repo does not delete branches on merge).
  const done = new Set(closedPrs.map((p) => p.head?.ref))
  const branches = gh(`repos/${REPO}/branches?per_page=100`).map((b) => b.name).filter((n) => !done.has(n))
  const ledgerMode = process.argv.includes('--ledger')
  let comments = {}
  // The ledger reads every open issue's and PR's comments (questions, Not done lists) in one paginated call since the
  // oldest open item (none can be older); the sweep only claimed issues', one call each.
  if (ledgerMode) {
    const oldest = items.map((i) => i.created_at).sort()[0]
    if (oldest) comments = groupComments(gh(`repos/${REPO}/issues/comments?since=${encodeURIComponent(oldest)}&per_page=100`))
  } else for (const i of issues.filter((x) => x.comments && claimed(x)))
    comments[i.number] = gh(`repos/${REPO}/issues/${i.number}/comments?per_page=100`)
  if (!ledgerMode) {
    const r = sweep({ issues, prs, openPrs, branches, comments, config })
    console.log(process.argv.includes('--json') ? JSON.stringify(r, null, 2) : render(r))
  } else {
    const self = findLedger(issues)
    const skip = self ? [self.number] : []
    const r = sweep({ issues: issues.filter((i) => !skip.includes(i.number)), prs, openPrs, branches, comments, config })
    const l = ledger({ items, openPrs, mergedPrs: prs, comments, skip })
    let body = renderLedger(l, r.duplicates)
    if (body.length > 65000) body = `${body.slice(0, 64000)}\n\n(truncated at GitHub's body limit: run \`npx tsx scripts/issue-sweep.ts --ledger\` for the full list)`
    if (!process.argv.includes('--write')) console.log(process.argv.includes('--json') ? JSON.stringify(l, null, 2) : body)
    else console.log(writeLedger(self, body))
  }
}

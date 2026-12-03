// Report-only issue sweep (docs/issue-flow.md). Reads GitHub; the writes are `--ledger --write`: the single
// "Backlog ledger" issue body and one merge-order comment per agent PR (never closes, labels or triggers).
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
/** Each number the PRs' titles or bodies refer to → the first PR that does (a PR's own number excluded). */
const mentionedBy = (prs: any[]) => {
  const m = new Map<number, number>()
  for (const p of prs) for (const n of refs(`${p.title} ${p.body ?? ''}`)) if (n !== p.number && !m.has(n)) m.set(n, p.number)
  return m
}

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
  const mentioned = mentionedBy(prs)
  const refd = new Set(mentioned.keys())
  const openRef = new Set(mentionedBy(openPrs).keys())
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
export const BOT = 'github-actions[bot]'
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

/** `Refs #N` targets in a PR body (not Fixes/Closes/Resolves). */
export const refsOnly = (body: string): number[] => [...String(body ?? '').matchAll(/\bRefs:?\s+#(\d+)\b/gi)].map((m) => +m[1])

/** Unticked `- [ ]` lines after the first "Not done" in a comment. */
export const notDone = (body: string): string[] => {
  const s = String(body ?? '')
  const at = s.indexOf('Not done')
  if (at < 0) return []
  return s.slice(at).split('\n').map((l) => /^\s*[-*] \[ \]\s+(.+)$/.exec(l)?.[1]).filter(Boolean) as string[]
}

/** #710's rule: the newest bot "Question for owner:" comment with no later owner comment, else null. */
export const openQuestion = (comments: any[], owner = OWNER) => {
  const cs = [...comments].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  // Only the agent's own questions: anyone can comment on a public repo.
  const qi = cs.map((c) => c.user?.login === BOT && String(c.body ?? '').includes(QUESTION)).lastIndexOf(true)
  if (qi < 0) return null
  // The agent edits its progress comment to add the question, so time it from the edit.
  const asked = Date.parse(cs[qi].updated_at ?? cs[qi].created_at)
  return cs.slice(qi + 1).some((c) => c.user?.login === owner && Date.parse(c.created_at) >= asked) ? null : cs[qi]
}

// ---- Merge order (#783): derived each run from PR links, CI and sign-off, never stored. ----
export const MERGE_MARKER = '<!-- merge-order -->'
export const stripComments = (s: string) => String(s ?? '').replace(/<!--[\s\S]*?-->/g, '')
/** Text under a `## <name>` heading of a PR body, template comments removed. */
const bodySection = (body: string, name: string): string => {
  const m = new RegExp(`^##[ \\t]*${name}[ \\t]*$([\\s\\S]*?)(?=^##[ \\t]|(?![\\s\\S]))`, 'im').exec(stripComments(body))
  return m ? m[1].trim() : ''
}
/** What the PR says it did: the bullets (else the lines) of its "## What changed" section. */
export function claimedItems(body: string): string[] {
  const lines = bodySection(body, 'What changed').split('\n').map((l) => l.trim()).filter((l) => l && !/^Live check:/i.test(l) && !/^[-*][ \t]+\[[ xX]\]/.test(l))
  const bullets = lines.filter((l) => /^([-*]|\d+\.)[ \t]+/.test(l)).map((l) => l.replace(/^([-*]|\d+\.)[ \t]+/, ''))
  return bullets.length ? bullets : lines
}
/** The issue a PR is for: its `auto/<n>-*` branch, else the first Fixes|Closes|Resolves|Refs in its body (as agent-ci-retry and the prompt). */
export function linkedIssue(pr: { head?: { ref?: string }; body?: string }): number | null {
  const b = /^auto\/(\d+)-/.exec(pr.head?.ref ?? '')
  if (b) return +b[1]
  const m = /\b(?:Fixes|Closes|Resolves|Refs):?\s+#(\d+)\b/i.exec(pr.body ?? '')
  return m ? +m[1] : null
}
/** `Fixes|Closes|Resolves #N` targets. */
const closes = (body: string): number[] => [...String(body ?? '').matchAll(/\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?):?\s+#(\d+)\b/gi)].map((m) => +m[1])
/** `Depends on|Blocked by|Based on #N` targets: the PR must merge after those. */
const dependsOn = (body: string): number[] => [...String(body ?? '').matchAll(/\b(?:depends on|blocked by|based on|stacked on|builds on):?\s+#(\d+)\b/gi)].map((m) => +m[1])
/** The steward's one-line verdict in the PR body's "## Steward" section. */
export const signedOff = (body: string): boolean => /\b(CLEAN|REFACTORED|BLOCK-resolved)\b/.test(bodySection(body, 'Steward'))
/** red | pending | green | none, from the head commit's check runs (a cancelled run, a superseded ledger job for one, is not a failure). */
export const ciState = (runs: any[] = []): 'red' | 'pending' | 'green' | 'none' => {
  if (!runs.length) return 'none'
  if (runs.some((r) => ['failure', 'timed_out', 'action_required'].includes(r.conclusion))) return 'red'
  return runs.some((r) => r.status !== 'completed') ? 'pending' : 'green'
}
/** What the PR does, in one plain line: its "What changed" first line, else the title. */
const plainLine = (p: { title: string; body?: string }, max = 140) => {
  const sentence = (claimedItems(p.body ?? '')[0] || p.title).replace(/`/g, '').split(/(?<=[.!?])\s/)[0].replace(/[.:]+$/, '')
  return quote(sentence.length > max ? `${sentence.slice(0, max).replace(/\s+\S*$/, '')}…` : sentence, max + 1)
}

/**
 * openPrs: open PRs {number,title,body,draft,created_at,head:{ref,sha},base:{ref}}; checks: {[sha]: check runs}.
 * Order: ready (not draft, CI green, steward signed off) before still-checking before the rest; inside a group, the PR that
 * unblocks more (PRs built on it, issues it closes) first, then the oldest; a PR never precedes an open PR it depends on.
 */
export function mergeOrder({ openPrs, items = [] as any[], comments = {} as Record<number, any[]>, checks = {} as Record<string, any[]>, owner = OWNER }: { openPrs: any[]; items?: any[]; comments?: Record<number, any[]>; checks?: Record<string, any[]>; owner?: string }) {
  const open = new Set(openPrs.map((p) => p.number))
  // A fork's branch names (its `main` too) are not this repo's: only a same-repo head can be stacked on or get a note.
  const same = (p) => p.head?.repo?.full_name === p.base?.repo?.full_name
  const headOf = new Map<string, number>(openPrs.filter((p) => p.head?.ref && same(p)).map((p) => [p.head.ref, p.number]))
  const entries = openPrs.map((p) => {
    const deps = new Set(dependsOn(p.body))
    const stacked = headOf.get(p.base?.ref)
    if (stacked) deps.add(stacked)
    const blockedBy = [...deps].filter((n) => n !== p.number && open.has(n)).sort((a, b) => a - b)
    const ci = ciState(checks[p.head?.sha])
    const signed = signedOff(p.body)
    const issue = linkedIssue(p)
    // The agent asks on the issue (comment and needs:founder label), not on its PR.
    const asked = [p.number, issue].some((n) => n && (openQuestion(comments[n] ?? [], owner) || [...items, ...openPrs].some((i) => i.number === n && labelNames(i).includes('needs:founder'))))
    // CI and sign-off are judged first: the issue agent opens every PR as a draft, and a draft with green CI is one click from ready.
    // No check runs at all means no CI workflow covers the PR's paths (docs, scripts), so there is nothing to wait for.
    const why = ci === 'red' ? 'CI red' : ci === 'pending' ? 'CI running' : !signed ? 'no steward sign-off' : notDone(p.body).length ? 'open findings in Not done' : ''
    const mark = blockedBy.length ? `blocked by ${blockedBy.map((n) => `#${n}`).join(', ')}`
      : asked ? 'waiting on you'
      : why ? `not ready: ${why}${p.draft ? ' (draft)' : ''}`
      : p.draft ? 'draft: CI green and steward signed off, mark it ready' : 'ready'
    const group = mark === 'ready' ? 0 : /CI red|blocked|waiting|findings/.test(mark) ? 2 : 1
    const closing = [...new Set(closes(p.body))]
    return { number: p.number, title: p.title, line: plainLine(p), draft: !!p.draft, agent: same(p) && String(p.head?.ref ?? '').startsWith('auto/'),
      created_at: p.created_at, mark, ready: mark === 'ready', group, blockedBy, closes: closing, worksOn: issue && !closing.includes(issue) ? [issue] : [], unblocks: [] as number[] }
  })
  const byNum = new Map(entries.map((e) => [e.number, e]))
  // PRs that wait on this one, directly or through others.
  for (const e of entries) for (const d of e.blockedBy) byNum.get(d)!.unblocks.push(e.number)
  const reach = (n: number, seen = new Set<number>()): Set<number> => { for (const m of byNum.get(n)!.unblocks) if (!seen.has(m)) { seen.add(m); reach(m, seen) } return seen }
  const weight = new Map(entries.map((e) => [e.number, reach(e.number).size + e.closes.length + e.worksOn.length]))
  const better = (a, b) => a.group - b.group || weight.get(b.number)! - weight.get(a.number)! || Date.parse(a.created_at) - Date.parse(b.created_at) || a.number - b.number
  const left = [...entries], order = []
  while (left.length) {
    const free = left.filter((e) => e.blockedBy.every((n) => !left.some((x) => x.number === n)))
    const next = (free.length ? free : left).sort(better)[0]
    left.splice(left.indexOf(next), 1)
    order.push(next)
  }
  return order.map((e, i) => ({ ...e, position: i + 1, total: order.length, why: whyHere(e, reach(e.number).size) }))
}
const refList = (a: number[]) => a.map((n) => `#${n}`).join(', ')
const whyHere = (e: { ready: boolean; mark: string; blockedBy: number[]; unblocks: number[]; closes: number[]; worksOn: number[] }, reach: number) => {
  const parts = [] as string[]
  if (e.blockedBy.length) parts.push(`merges after ${refList(e.blockedBy)}`)
  else if (e.ready) parts.push('CI green and steward signed off')
  else parts.push(e.mark.replace('not ready: ', ''))
  if (e.unblocks.length) parts.push(`unblocks ${refList(e.unblocks)}${reach > e.unblocks.length ? ` and ${reach - e.unblocks.length} more` : ''}`)
  if (e.closes.length) parts.push(`closes ${refList(e.closes)}`)
  if (e.worksOn.length) parts.push(`works on ${refList(e.worksOn)}`)
  return parts.join('; ')
}

/** The one marker comment on an agent PR: its place in the merge order. No timestamps, so an unchanged order edits nothing. */
const mergeNote = (e: { position: number; total: number; mark: string; why: string; blockedBy: number[]; unblocks: number[]; closes: number[]; worksOn: number[] }) => [
  MERGE_MARKER,
  `**Merge order: ${e.position} of ${e.total} open PRs. Status: ${e.mark}.**`,
  `Why here: ${e.why}.`,
  `Depends on: ${e.blockedBy.length ? refList(e.blockedBy) : 'nothing open'}. Unblocks: ${e.unblocks.length ? refList(e.unblocks) : 'nothing'}. Closes: ${e.closes.length ? refList(e.closes) : 'nothing'}. Works on: ${e.worksOn.length ? refList(e.worksOn) : 'nothing'}.`,
  'Edited in place by the backlog-ledger workflow; the full list is in the Backlog ledger issue.',
].join('\n\n')

/** One create or edit per agent PR: edits the bot's first marker comment, never adds a second; nothing when unchanged. */
export function planNotes(order: any[], comments: Record<number, any[]>) {
  const plan = [] as { pr: number; action: 'create' | 'update'; id?: number; body: string }[]
  for (const e of order.filter((x) => x.agent)) {
    const body = mergeNote(e)
    const prior = (comments[e.number] ?? []).filter((c) => c.user?.login === BOT && String(c.body ?? '').includes(MERGE_MARKER))
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0]
    if (!prior) plan.push({ pr: e.number, action: 'create', body })
    else if (prior.body !== body) plan.push({ pr: e.number, action: 'update', id: prior.id, body })
  }
  return plan
}
export function writeNotes(plan: ReturnType<typeof planNotes>, send = ghSend) {
  for (const n of plan) n.action === 'update' ? send('PATCH', `repos/${REPO}/issues/comments/${n.id}`, { body: n.body }) : send('POST', `repos/${REPO}/issues/${n.pr}/comments`, { body: n.body })
  return `Merge-order notes: ${plan.filter((n) => n.action === 'create').length} created, ${plan.filter((n) => n.action === 'update').length} updated`
}

/**
 * items: open issues AND PRs (the issues API shape: number, title, created_at, labels, pull_request?);
 * openPrs: open PRs {number,title,body,draft,created_at,head,base}; mergedPrs: {number,title,body,merged_at};
 * comments: {[number]: [{user:{login},body,created_at}]}; checks: {[head sha]: check runs}.
 * Waiting on you: openQuestion(), plus `needs:founder`.
 */
export function ledger({ items, openPrs = [] as any[], mergedPrs = [] as any[], comments = {} as Record<number, any[]>, checks = {} as Record<string, any[]>, owner = OWNER, skip = [] as number[] }) {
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
  const order = mergeOrder({ openPrs, items, comments, checks, owner })
  const inPr = new Map<number, number>()
  for (const p of openPrs) { const n = linkedIssue(p); if (n && !inPr.has(n)) inPr.set(n, p.number) }
  const openIssues = new Map<number, any>(live.filter((i) => !i.pull_request).map((i) => [i.number, i]))
  const byIssue = new Map<number, number[]>()
  for (const p of [...mergedPrs].sort((a, b) => Date.parse(a.merged_at) - Date.parse(b.merged_at)))
    for (const n of new Set(refsOnly(p.body))) if (openIssues.has(n)) byIssue.set(n, [...(byIssue.get(n) ?? []), p.number])
  const leftovers = []
  for (const [n, prNums] of byIssue) {
    const c = [...(comments[n] ?? [])].filter((x) => x.user?.login === BOT && String(x.body ?? '').includes('Not done'))
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).pop()
    const lines = c ? notDone(c.body).map((t) => quote(t, 500)) : []
    if (lines.length) leftovers.push({ number: n, title: openIssues.get(n).title, prs: prNums, items: lines, openPr: inPr.get(n) ?? null })
  }
  leftovers.sort((a, b) => a.number - b.number)
  return { waiting, order, leftovers }
}

export function renderLedger(l, duplicates: number[][], url = `https://github.com/${REPO}`, now = new Date()) {
  const link = (n: number, pr = false) => `[#${n}](${url}/${pr ? 'pull' : 'issues'}/${n})`
  const t = (s: string) => quote(s, 200)
  const merge = l.order.map((e) => `${e.position}. ${link(e.number, true)} ${e.line}: **${e.mark}**${e.draft && !e.mark.includes('draft') ? ' (draft)' : ''}.\n   Why here: ${e.why}.`)
  const waiting = l.waiting.map((w) => `- ${link(w.number, w.pr)} ${t(w.title)}: **waiting on you** (since ${w.since.slice(0, 10)}${w.needsFounder ? ', needs:founder' : ''})${w.question ? `\n  > ${w.question}` : ''}`)
  const left = l.leftovers.map((x) => `### ${link(x.number)} ${t(x.title)}\n${x.openPr ? `**blocked by ${link(x.openPr, true)}** (open PR)` : '**waiting on you**: comment `/agent` on the issue to continue'}. Merged with Refs: ${x.prs.map((n) => link(n, true)).join(', ')}\n${x.items.map((s) => `- [ ] ${s}`).join('\n')}`)
  const dupes = duplicates.map((g) => `- ${g.map((n) => link(n)).join(' ')}`)
  // A long section folds so the issue reads on a phone; the count stays in its header.
  const sec = (h: string, a: string[]) => a.length > 3
    ? `<details>\n<summary><b>${h} (${a.length})</b></summary>\n\n${a.join('\n')}\n\n</details>`
    : `## ${h} (${a.length})\n${a.length ? a.join('\n') : 'none'}`
  return [
    LEDGER_MARKER,
    `## Merge next (${merge.length})`,
    ...(merge.length ? ['In the order to merge them (ready ones first, then those that unblock the most):', merge.join('\n')] : ['none']),
    sec('Waiting on you', waiting),
    sec('Leftovers after merge', left),
    sec('Likely duplicates', dupes),
    `Refreshed ${now.toISOString().slice(0, 16)}Z by the backlog-ledger workflow (\`scripts/issue-sweep.ts --ledger --write\`); do not edit by hand. Report-only: it never closes, labels or starts anything, and each agent PR carries one merge-order comment it edits in place.`,
  ].join('\n\n')
}

/** The one ledger issue: the bot's or owner's, by exact title or marker; lowest number wins. */
export const findLedger = (issues: any[], owner = OWNER) =>
  issues.filter((i) => [BOT, owner].includes(i.user?.login) && (i.title === LEDGER_TITLE || String(i.body ?? '').includes(LEDGER_MARKER)))
    .sort((a, b) => a.number - b.number)[0]

/** Edits the found ledger, else creates it: never a second one. */
export function writeLedger(self: { number: number } | undefined, body: string, send = ghSend) {
  if (self) { send('PATCH', `repos/${REPO}/issues/${self.number}`, { body }); return `Updated #${self.number}` }
  return `Created #${send('POST', `repos/${REPO}/issues`, { title: LEDGER_TITLE, body }).number}`
}

// ---- Auto-continue (issue-agent.yml `continue` job): start the next run from this run's hand-off. ----
/** Continuations per owner `/agent` (each up to 60 min). A judgement, not a measurement: revise from real runs. */
export const MAX_CONTINUES = 5
const isHandoff = (c) => {
  const b = String(c.body ?? '')
  return c.user?.login === BOT && b.includes('Not done') && !b.startsWith('Issue agent result') && !/<!-- agent-(ci-retry|continue)/.test(b)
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
 * later chain on the issue; openQuestion() is the stop.
 */
export function continueDecision({ comments, trigger, moved, runStartedAt, continueRuns = [] as string[], owner = OWNER, max = MAX_CONTINUES }: { comments: any[]; trigger: string; moved: boolean; runStartedAt: string; continueRuns?: string[]; owner?: string; max?: number }): { action: 'dispatch'; attempt: number } | { action: 'stop' | 'skip'; reason: string } {
  if (trigger !== 'owner' && trigger !== 'continue') return { action: 'skip', reason: 'only an owner-started run or a continuation continues, never a CI fix run' }
  const cs = [...comments].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  const since = cs.filter((c) => c.user?.login === owner && String(c.body ?? '').startsWith('/agent')).at(-1)?.created_at
  // That /agent started its own run, queued behind this one, and its continue job carries the chain.
  if (since && !(Date.parse(since) < Date.parse(runStartedAt))) return { action: 'skip', reason: 'a newer owner /agent started its own run' }
  const hand = cs.filter(isHandoff)
  const cur = hand.at(-1)
  if (!cur || !(Date.parse(cur.updated_at ?? cur.created_at) >= Date.parse(runStartedAt))) return { action: 'skip', reason: 'this run left no hand-off' }
  const left = notDone(cur.body)
  if (!left.length) return { action: 'skip', reason: 'Not done is empty' }
  if (!String(cur.body).includes('Left off at:')) return { action: 'skip', reason: 'no "Left off at:" line' }
  if (openQuestion(cs, owner)) return { action: 'skip', reason: 'a question for the owner is open' }
  const prev = hand.at(-2)
  if (!moved && prev && sameSet(notDone(prev.body), left)) return { action: 'stop', reason: 'no progress: the branch did not move and Not done is unchanged' }
  const used = continueRuns.filter((t) => !since || Date.parse(t) > Date.parse(since)).length
  if (used >= max) return { action: 'stop', reason: `${max} automatic continuations since the last /agent` }
  return { action: 'dispatch', attempt: used + 1 }
}

/** `--continue --pr P [--issue N] --moved true|false --run-id ID --trigger T`: prints "dispatch <k>", "stop <reason>" or "skip <reason>". */
function continueCli(argv: string[]) {
  const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? String(argv[i + 1] ?? '') : '' }
  const pr = arg('--pr'), issue = arg('--issue'), runId = arg('--run-id')
  if (!/^\d+$/.test(pr) || !/^\d+$/.test(runId) || (issue && !/^\d+$/.test(issue))) return 'skip bad arguments'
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
    const checks = {}
    for (const p of openPrs) checks[p.head?.sha] = (() => { try { return gh(`repos/${REPO}/commits/${p.head?.sha}/check-runs?per_page=100`).flatMap((x) => x.check_runs ?? []) } catch { return [{ status: 'unread' }] } })() // unreadable is not green: show it as running
    const l = ledger({ items, openPrs, mergedPrs: prs, comments, checks, skip })
    let body = renderLedger(l, r.duplicates)
    if (body.length > 65000) body = `${body.slice(0, 64000)}${(body.slice(0, 64000).match(/<details>/g) ?? []).length > (body.slice(0, 64000).match(/<\/details>/g) ?? []).length ? '\n\n</details>' : ''}\n\n(truncated at GitHub's body limit: run \`npx tsx scripts/issue-sweep.ts --ledger\` for the full list)`
    if (!process.argv.includes('--write')) console.log(process.argv.includes('--json') ? JSON.stringify(l, null, 2) : body)
    else {
      console.log(writeLedger(self, body))
      // The ledger is written; one refused comment (a locked PR) must not fail the run or skip the rest.
      for (const n of planNotes(l.order, comments)) try { console.log(writeNotes([n])) } catch (e) { console.log(`PR #${n.pr}: merge-order note not written (${(e as Error).message.split('\n')[0].slice(0, 120)})`) }
    }
  }
}

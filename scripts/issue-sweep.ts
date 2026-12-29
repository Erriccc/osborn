// Issue sweep (docs/issue-flow.md). Reads GitHub; `--ledger --write` edits the single "Backlog ledger" issue body and
// one merge-order comment per agent PR, and `--act` also writes the stale-PR actions the backlog-ledger workflow's stale-act job carries out.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { terms } from '../agent/src/stopwords.js'
import { CLAIMED_LABEL, claimState, refs, branchIssue, labelNames, openPrRefs, liveBranchIssues, mentionedBy } from '../agent/src/claim.js'
import { CLAIMED_STATUSES } from '../frontend/src/lib/work-queue.js'
import { FOLLOW_THROUGH_LABEL, REPO } from '../frontend/src/lib/github-issue-mirror.js'
import { APP_BOT, BOTS, isBot, isLocalMarker, openQuestion as openQuestionFor, isNotice, decidedByDocs, answeredElsewhere, questionLine, newest } from '../frontend/src/lib/owner-questions.js'
import { planReads, readSeen, seenMarker, recordSeen, countCall, callsSpent, overCap, batchLine } from './batch-window.js'
import { fromNode, readPrFacts, etagGet, fileStore, ghExec, jsonMarker, readJsonMarker, restFiles, type PrFile } from './gh-batch.js'
import { planReady, planMergeMain, FROZEN_NOTE, readMergeMainMarker, mergeMainMarker, migrationClashes, planRenumber, orderAfter, sharedFiles, addedMigrations, MIGRATION_DIR } from './merge-loop.js'
import { RateLimitError, isLimitError, isRateLimited, withBackoff, readBudget, budgetLine, lowBudget, floorBudget, MAX_STALE_DISPATCH } from './gh-limit.js'

/** True when the checked-out issue-agent.yml accepts `-f mode=merge-main`. */
function hasMergeMainMode(): boolean {
  try { return /options:\s*\[[^\]]*\bmerge-main\b/.test(readFileSync(new URL('../.github/workflows/issue-agent.yml', import.meta.url), 'utf8')) } catch { return false }
}

export const DAY = 864e5
/** A merged PR with no linked issue keeps its own Leftovers after merge row this many days after its merge. */
const LEFTOVER_DAYS = 14
/** docs/issue-sweep-config.json, and the issues it parks or leaves for a founder decision (no sweep entry, no fan-out run). */
export const readConfig = () => JSON.parse(readFileSync(new URL('../docs/issue-sweep-config.json', import.meta.url), 'utf8'))
export const skipSet = (config: { parked?: number[]; founderDecision?: number[] } = {}) => new Set<number>([...(config.parked ?? []), ...(config.founderDecision ?? [])])

export { refs }
export const shared = (a: Set<string>, b: Set<string>): number => {
  let n = 0
  for (const t of a) if (b.has(t)) n++
  return n
}
const jaccard = (a, b) => {
  const n = shared(a, b)
  return a.size + b.size - n ? n / (a.size + b.size - n) : 0
}
const claimed = (i) => labelNames(i).includes(CLAIMED_LABEL)

/** issues: open issues (no PRs); prs: merged PRs {number,title,body}; comments: {[issue#]: [{body,created_at}]}; branches: branch names */
export function sweep({ issues, prs, openPrs = [] as any[], branches = [] as string[], closedRefs = [] as (string | undefined)[], comments = {}, config = {} as { parked?: number[]; founderDecision?: number[] }, now = Date.now(), dupThreshold = 0.5 }) {
  const skip = skipSet(config)
  const open = issues.filter((i) => !skip.has(i.number))
  const age = (i) => (now - Date.parse(i.created_at)) / DAY
  const idle = (i) => (now - Date.parse(i.updated_at)) / DAY
  const pick = (f) => open.filter(f).map((i) => i.number)
  const buckets = { 'under 2d': 0, '2-7d': 0, '7-30d': 0, 'over 30d': 0 }
  for (const i of open) buckets[age(i) < 2 ? 'under 2d' : age(i) < 7 ? '2-7d' : age(i) < 30 ? '7-30d' : 'over 30d']++
  const mentioned = mentionedBy(prs)
  const refd = new Set(mentioned.keys())
  const openRef = openPrRefs(openPrs)
  const note = (i) => labelNames(i).includes(FOLLOW_THROUGH_LABEL)
  // The autopilot network claims with the label plus an auto/<n>-* branch or an open PR, no comment.
  const onBranch = liveBranchIssues(branches, closedRefs)
  const expiredClaims = []
  for (const i of open.filter(claimed)) {
    const { expired } = claimState({ bodies: (comments[i.number] ?? []).map((c) => c.body), labelled: true, openPr: openRef.has(i.number), branch: onBranch.has(i.number), now })
    if (expired) expiredClaims.push({ number: i.number, ...expired })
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
    `## Unclaimed (no q:claimed label, no open PR mentions it or branches from it)\n${list(r.unclaimed)}`,
    `## Claimable by the hourly loop and Muse (no q:claimed label, open over 24h)\n${list(r.claimable)}`,
    `## Stale 7d+\n${list(r.stale7d)}`,
    `## No label\n${list(r.unlabelled)}`,
    `## By age\n${Object.entries(r.buckets).map(([k, v]) => `- ${k}: ${v}`).join('\n')}`,
  ].join('\n\n')
}

// ---- Backlog ledger (#710 digest + leftovers): derived each run, never stored. ----
export const LEDGER_TITLE = 'Backlog ledger'
export const LEDGER_MARKER = '<!-- backlog-ledger -->'
export { APP_BOT, BOTS, isBot, isNotice, decidedByDocs }
export const OWNER = (process.env.OWNER || 'Erriccc').trim()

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

/** The `#N` keyword lists, one place: what names an issue, what orders PRs, what names an epic. */
const ISSUE_KEYS = 'fixes|closes(?: on proof)?|resolves|refs'
const DEPENDS_KEYS = 'depends on|blocked by|based on|stacked on|builds on'
const EPIC_KEYS = 'part of|parent|epic|child of'
/** The issue a PR works on: its auto/<n>-* branch, else the first Fixes|Closes|Resolves|Refs|Closes on proof: #n (as agent-ci-retry, the prompt and issue-agent.yml's target job). */
export function linkedIssue(pr: { head?: { ref?: string }; body?: string }): number | null {
  const b = branchIssue(pr.head?.ref ?? '')
  if (b) return b
  return targets(pr.body ?? '', ISSUE_KEYS)[0] ?? null
}

/** The owner's `/agent` comments: each starts a run and answers any stop. */
export const ownerAgents = (cs: any[], owner: string) => cs.filter((c) => c.user?.login === owner && String(c.body ?? '').startsWith('/agent'))
/** A PR the issue agent can act on: an auto/* branch, or one an owner /agent comment started it on. */
const agentWorked = (branch: unknown, ownerAsked: boolean) => String(branch ?? '').startsWith('auto/') || ownerAsked

/** `Refs #N` and `Closes on proof: #N` targets in a PR body (not Fixes/Closes/Resolves): merging leaves the issue open. */
export const refsOnly = (body: string): number[] => targets(body, 'refs|closes on proof(?=:)')

/** A "Not done" section header line: the words alone on their line (heading or bold markup, a trailing colon, a "(carried from ...)" note or "nothing" allowed); a prose mention is not one. */
const NOT_DONE_HEADER = /^[ \t]*(?:#+[ \t]*|[>*_]+[ \t]*)?Not done(?:[ \t]*\([^)\n]*\))?[*_]*[ \t]*:?[*_]*[ \t]*(?:nothing\b.*)?$/i
/** Unticked `- [ ]` lines under the first "Not done" header line of a comment or body, up to its "Verify after deploy" list (bold or heading) or the next `## ` heading, or an owner question once items were read (a question line before the first item is skipped, not an end). */
export const notDone = (body: string): string[] => {
  const lines = String(body ?? '').split('\n')
  const at = lines.findIndex((l) => NOT_DONE_HEADER.test(l))
  if (at < 0) return []
  const items: string[] = []
  for (const l of lines.slice(at + 1)) {
    if (/^\s*(?:[#*_]+\s*)?Verify after deploy|^## /.test(l)) break
    if (/^\s*(?:[#*_]+\s*)?Question for owner/.test(l)) { if (items.length) break; continue }
    const m = /^\s*[-*] \[ \]\s+(.+)$/.exec(l)
    if (m) items.push(m[1])
  }
  return items
}

/** #710's rule (shared with the live call, lib/owner-questions.ts): the newest bot "Question for owner:" comment with no later owner comment, else null. */
export const openQuestion = (comments: any[], owner = OWNER) => openQuestionFor(comments, owner)

/** The PR's head is in this repo (a fork's branch names, its `main` too, are not this repo's; a deleted head repo is not same). */
export const sameRepo = (p: { head?: { repo?: any }; base?: { repo?: any } }) => p.head?.repo?.full_name === p.base?.repo?.full_name
/** An agent PR: its head is an `auto/<n>-*` branch of this repo. */
export const isAgentPr = (p: { head?: { ref?: string; repo?: any }; base?: { repo?: any } }) =>
  sameRepo(p) && /^auto\/\d+-/.test(p.head?.ref ?? '')

/** A bot comment with a Not done list; the merge-order note and agent-review's comment say "Not done" themselves and are not one. */
const botNotDone = (c: any) => isBot(c.user?.login) && String(c.body ?? '').includes('Not done') && !String(c.body).includes(MERGE_MARKER) && !String(c.body).includes('<!-- agent-review -->') && !String(c.body).trimStart().startsWith('<!-- pr-signoff -->')
/** The newest such comment: where the agent keeps its Not done list. */
const newestNotDone = (cs: any[] = []) => newest(cs, botNotDone)
/** The owner's own carry-over of a merged PR's leftovers onto the issue, headed "Not done (carried from merged PR #N)": the newest one. */
const CARRIED = /^\s*(?:[#*_]+\s*)?Not done \(carried from merged PR #\d+\)/m
const newestCarried = (cs: any[] = [], owner = OWNER) => newest(cs, (c) => c.user?.login === owner && CARRIED.test(String(c.body ?? '')))
/** Lists of Not done items as one, first wording kept: case, whitespace, backticks, markdown emphasis marks and trailing punctuation do not make an item new. */
export const mergeItems = (...lists: string[][]): string[] => {
  const key = (s: string) => String(s).replace(/`/g, '').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase().replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/~~|(?<![\w*])\*+(?=[^\s*])|(?<=[^\s*])\*+(?![\w*])/g, '').replace(/\s+/g, ' ').replace(/^(?:#+\s+|[-*+]\s+|\d+[.)]\s+|[>\[_\s“"'])+/, '').replace(/[.,;:!?)\]*_'"”…]+$/, '').trim().replace(/^[#>*~-]+(?: [#>*~-]+)*$/, '')
  // A link folds onto its bare-text twin, but two items whose link text matches and whose URLs differ stay apart.
  const url = (s: string) => [...String(s).matchAll(/\]\(([^)]*)\)/g)].map((m) => m[1].trim()).join(' ')
  const seen = new Map<string, Set<string>>()
  return lists.flat().filter((s) => {
    const k = key(s)
    if (!k || ciPending(s)) return false
    const u = url(s), urls = seen.get(k)
    if (urls && (!u || !urls.size || urls.has(u))) return false
    if (!urls) seen.set(k, new Set(u ? [u] : []))
    else urls.add(u)
    return true
  })
}
/** What a merged PR left undone: unticked Not done items in its body and in its newest hand-off comment (botNotDone). */
export const prLeftovers = (p: { number: number; body?: string }, comments: Record<number, any[]> = {}): string[] => {
  const h = newestNotDone(comments[p.number])
  return mergeItems(notDone(stripComments(p.body ?? '')), h ? notDone(stripComments(h.body)) : [])
}

// ---- Merge order (#783): derived each run from PR links, CI and sign-off, never stored. ----
export const MERGE_MARKER = '<!-- merge-order -->'
export const stripComments = (s: string) => String(s ?? '').replace(/<!--[\s\S]*?-->/g, '')
/** Text under a `## <name>` (or `###`) heading of a PR body, template comments removed. */
export const bodySection = (body: string, name: string, level: '##' | '###' = '##'): string => {
  const m = new RegExp(`^${level}[ \\t]*${name}[ \\t]*$([\\s\\S]*?)(?=^#{2,${level.length}}[ \\t]|(?![\\s\\S]))`, 'im').exec(stripComments(body))
  return m ? m[1].trim() : ''
}
/** What the PR says it did: the bullets (else the lines) of its "## What changed" section. */
export function claimedItems(body: string): string[] {
  const lines = bodySection(body, 'What changed').split('\n').map((l) => l.trim()).filter((l) => l && !/^Live check:/i.test(l) && !/^[-*][ \t]+\[[ xX]\]/.test(l))
  const bullets = lines.filter((l) => /^([-*]|\d+\.)[ \t]+/.test(l)).map((l) => l.replace(/^([-*]|\d+\.)[ \t]+/, ''))
  return bullets.length ? bullets : lines
}
/** `<keyword> #N` targets in a PR body (comments removed): `Depends on|Blocked by|...` order PRs; `Refs`, `Fixes`... name its issue. */
const targets = (body: string, keywords: string): number[] => [...stripComments(body).matchAll(new RegExp(`\\b(?:${keywords}):?\\s+#(\\d+)\\b`, 'gi'))].map((m) => +m[1])
/** `Depends on|Blocked by|Based on #N` targets: the PR must merge after those. */
const dependsOn = (body: string) => targets(body, DEPENDS_KEYS)
/** The steward's verdict word: the first word of a section's first line (`Verdict:` allowed). `BLOCK: not clean yet` is a BLOCK. */
export const stewardWord = (section: string) => /^\W*(?:Verdict:\W*)?(CLEAN|REFACTORED|BLOCK-resolved|BLOCK)\b/i.exec(section.replace(/\r/g, '').trim().split('\n')[0] ?? '')?.[1] ?? ''
export const stewardSigned = (section: string) => /^(CLEAN|REFACTORED|BLOCK-resolved)$/i.test(stewardWord(section))
/** The verdict text in the PR body's "## Steward" section (the author's word, not read from the head commit). `agent` is an `auto/<n>-*` PR (`isAgentPr`); a same-repo PR on another branch, such as an owner `/agent` one, needs the verdict in its body. For an agent PR a passing agent-review check on the head counts too: it is the steward and reviewer run fresh in CI, and the issue agent need not copy its verdict into the body. */
export const signedOff = (body: string, st?: Record<string, string> | null, agent = false): boolean =>
  stewardSigned(bodySection(body, 'Steward')) || (agent && st?.['agent-review'] === 'pass')
/** The backlog-ledger workflow's own jobs: its `backlog-ledger` concurrency group does not cancel a running pass but replaces a waiting one (cancel-in-progress: false), so a replaced run's jobs on the same head end cancelled; a cancelled one of these is not a failure. */
const LEDGER_JOBS = ['proof', 'ledger', 'stale-act', 'live-check']
/** red | pending | green | none, from a head's check states (checkStates: runs and commit statuses, agent-review included). Unreadable (null) is pending, never green; a cancelled check, other than a superseded ledger job, is red. */
export const ciState = (st: Record<string, string> | null | undefined): 'red' | 'pending' | 'green' | 'none' => {
  if (st === null) return 'pending'
  const f = withoutLedgerJobs(st ?? {})
  return !Object.keys(f).length ? 'none' : failingChecks(f).length ? 'red' : checksGreen(f) ? 'green' : 'pending'
}
const withoutLedgerJobs = (st: Record<string, string>) => Object.fromEntries(Object.entries(st).filter(([k]) => !LEDGER_JOBS.includes(k)))
/** What the PR does, in one plain line: its "What changed" first line, else the title. Raw: quote it where it is shown. */
const plainLine = (p: { title: string; body?: string }, max = 140) => {
  const sentence = (claimedItems(p.body ?? '')[0] || p.title).replace(/`/g, '').split(/(?<=[.!?])\s/)[0].replace(/[.:]+$/, '')
  return sentence.length > max ? `${sentence.slice(0, max).replace(/\s+\S*$/, '')}…` : sentence
}

/**
 * openPrs: open PRs {number,title,body,draft,created_at,head:{ref,sha},base:{ref}}; checks: {[sha]: checkStates, null when unreadable};
 * after: orderAfter (older open PRs that touch the same files); conflicts: PRs GitHub reports as conflicting with main.
 * Order: ready (not draft, CI green, steward signed off) before still-checking before the rest; inside a group, the PR that
 * unblocks more (PRs built on it, issues it closes) first, then the oldest; a PR never precedes an open PR it depends on.
 * Shared files sequence PRs inside a group only (the older first), so they never pull a PR out of ready-first order; a
 * conflicting PR always goes after the PRs it shares files with.
 */
export function mergeOrder({ openPrs, items = [] as any[], comments = {} as Record<number, any[]>, checks = {} as Record<string, Record<string, string> | null>, closing = new Map<number, number[]>(), owner = OWNER, files = {} as Record<number, string[]>, mergedPrs = [] as any[], after = {} as Record<number, number[]>, closedNums = [] as number[], conflicts = new Set<number>() }: { closedNums?: number[]; openPrs: any[]; items?: any[]; comments?: Record<number, any[]>; checks?: Record<string, Record<string, string> | null>; closing?: Map<number, number[]>; owner?: string; files?: Record<number, string[]>; mergedPrs?: any[]; after?: Record<number, number[]>; conflicts?: Set<number> }) {
  const open = new Set(openPrs.map((p) => p.number))
  // A fork's branch names (its `main` too) are not this repo's: only a same-repo head can be stacked on or get a note.
  const headOf = new Map<string, number>(openPrs.filter((p) => p.head?.ref && sameRepo(p)).map((p) => [p.head.ref, p.number]))
  const entries = openPrs.map((p) => {
    const deps = new Set(dependsOn(p.body))
    const stacked = headOf.get(p.base?.ref)
    if (stacked) deps.add(stacked)
    const blockedBy = [...deps].filter((n) => n !== p.number && open.has(n)).sort((a, b) => a - b)
    const agent = isAgentPr(p)
    // Shared files (#999): an ordering rule, applied below once every PR's group is known.
    const goesAfter = (after[p.number] ?? []).filter((n) => n !== p.number && open.has(n) && !blockedBy.includes(n))
    const conflict = conflicts.has(p.number)
    // No checks at all on a non-agent PR means no CI workflow covers its paths; on an agent PR the head was just pushed and CI has not started.
    const ci = ((s) => s === 'none' && agent ? 'pending' : s)(ciState(checks[p.head?.sha]))
    // A fork's own description is not a sign-off: it always needs the owner's review.
    const signed = sameRepo(p) && signedOff(p.body, checks[p.head?.sha], agent)
    // The agent keeps its Not done list in its progress comment (the newest workflow bot comment that has one), the PR body copy may lag.
    const progress = newestNotDone(comments[p.number])
    const findings = notDone(p.body).length || (progress ? notDone(progress.body).length : 0)
    const issue = linkedIssue(p)
    // The agent asks on the issue (comment and needs:founder label), not on its PR.
    const asked = [p.number, issue].some((n) => n && (openQuestion(comments[n] ?? [], owner) || [...items, ...openPrs].some((i) => i.number === n && labelNames(i).includes('needs:founder'))))
    // CI and sign-off are judged first: the issue agent opens every PR as a draft, and a draft with green CI is one click from ready.
    const why = ci === 'red' ? 'CI red' : !sameRepo(p) ? 'fork, needs your review' : conflict ? 'conflicts with main' : ci === 'pending' ? 'CI running' : !signed ? 'no steward sign-off' : findings ? 'open findings in Not done' : ''
    const mark = blockedBy.length ? `blocked by ${refList(blockedBy)}`
      : asked ? 'waiting on you'
      : why ? `not ready: ${why}${p.draft ? ' (draft)' : ''}`
      : p.draft ? 'draft: CI green and steward signed off, mark it ready' : 'ready'
    const group = mark === 'ready' ? 0 : /CI red|blocked|waiting|findings/.test(mark) ? 2 : 1
    const closes = [...new Set(closing.get(p.number) ?? [])]
    return { number: p.number, title: p.title, line: plainLine(p), draft: !!p.draft, agent, ci, conflict,
      created_at: p.created_at, mark, ready: mark === 'ready', group, blockedBy, goesAfter, closes, worksOn: issue && !closes.includes(issue) ? [issue] : [], unblocks: [] as number[], related: relatedOf(p.number, { openPrs, items, files, closes, mergedPrs, closedNums }) }
  })
  const byNum = new Map(entries.map((e) => [e.number, e]))
  for (const e of entries) e.goesAfter = e.goesAfter.filter((n) => e.conflict || byNum.get(n)!.group === e.group)
  // PRs that wait on this one, directly or through others.
  for (const e of entries) for (const d of e.blockedBy) byNum.get(d)!.unblocks.push(e.number)
  const reach = (n: number, seen = new Set<number>()): Set<number> => { for (const m of byNum.get(n)!.unblocks) if (!seen.has(m)) { seen.add(m); reach(m, seen) } return seen }
  const weight = new Map(entries.map((e) => [e.number, reach(e.number).size + e.closes.length + e.worksOn.length]))
  const better = (a, b) => a.group - b.group || weight.get(b.number)! - weight.get(a.number)! || Date.parse(a.created_at) - Date.parse(b.created_at) || a.number - b.number
  const left = [...entries], order = []
  while (left.length) {
    const free = left.filter((e) => [...e.blockedBy, ...e.goesAfter].every((n) => !left.some((x) => x.number === n)))
    const next = (free.length ? free : left).sort(better)[0]
    left.splice(left.indexOf(next), 1)
    order.push(next)
  }
  return order.map((e, i) => ({ ...e, position: i + 1, total: order.length, why: whyHere(e, reach(e.number).size) }))
}
/** `a, b and N more`: the first `max` of `a`; `total` when more exist than were passed. */
const more = (a: string[], max = 6, total = a.length) => { const shown = a.slice(0, max); return `${shown.join(', ')}${total > shown.length ? ` and ${total - shown.length} more` : ''}` }
const refList = (a: number[], max = Infinity, total = a.length) => more(a.map((n) => `#${n}`), max, total)
const whyHere = (e: { ci?: string; ready: boolean; mark: string; conflict?: boolean; blockedBy: number[]; goesAfter?: number[]; unblocks: number[]; closes: number[]; worksOn: number[] }, reach: number) => {
  const parts = [] as string[]
  if (e.blockedBy.length) parts.push(`merges after ${refList(e.blockedBy)}`)
  else if (e.ready) parts.push(`${e.ci === 'green' ? 'CI green' : 'no CI ran'} and steward verdict in the PR body or agent-review passed`)
  else parts.push(e.mark.replace('not ready: ', ''))
  if (e.goesAfter?.length) parts.push(`after ${refList(e.goesAfter)} (same files${e.conflict ? '; it conflicts with main, so it waits for them' : ''})`)
  if (e.unblocks.length) parts.push(`unblocks ${refList(e.unblocks, Infinity, reach)}`)
  if (e.closes.length) parts.push(`closes ${refList(e.closes)}`)
  if (e.worksOn.length) parts.push(`works on ${refList(e.worksOn)}`)
  return parts.join('; ')
}

/** The one marker comment on an agent PR: its place in the merge order. No timestamps, so an unchanged order edits nothing. */
const mergeNote = (e: { position: number; total: number; mark: string; why: string; blockedBy: number[]; unblocks: number[]; closes: number[]; worksOn: number[]; related?: ReturnType<typeof relatedOf>; asks?: { number: number; text: string }[] }, carried?: { pr: number; text: string }[]) => [
  MERGE_MARKER,
  `**Merge order: ${e.position} of ${e.total} open PRs. Status: ${e.mark}.**`,
  `Why here: ${e.why}.`,
  ...(e.related ? [relatedLine(e.related, carried)] : []).filter(Boolean),
  ...(e.asks?.length ? [asksLine(e.asks)] : []),
  'Edited in place by the backlog-ledger workflow; the full list is in the Backlog ledger issue.',
].join('\n\n')

/** The oldest bot comment that starts with `marker` (a hand-off that only quotes it does not count). */
const markedPrior = (comments: any[], marker: string) =>
  comments.filter((c) => isBot(c.user?.login) && String(c.body ?? '').trimStart().startsWith(marker)).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0]
/** One create or edit per agent PR: edits the bot's first marker comment, never adds a second; nothing when unchanged. */
export function planNotes(order: any[], comments: Record<number, any[]>) {
  const plan = [] as { pr: number; action: 'create' | 'update'; id?: number; body: string }[]
  for (const e of order.filter((x) => x.agent)) {
    const prior = markedPrior(comments[e.number] ?? [], MERGE_MARKER)
    // A PR whose file list was not read says nothing about shared files: the note keeps its old "same files" entry for it, the rest is rebuilt.
    const old = e.related?.unread?.length ? /^Related: .*?same files as .*$/m.exec(String(prior?.body))?.[0].replace(/^.*?same files as /, '') ?? '' : ''
    const kept = [...old.matchAll(/`#(\d+)` \((?:`[^`]*`|, | and \d+ more)*\)/g)].map((m) => ({ pr: +m[1], text: m[0] })).filter((x) => e.related.unread.includes(x.pr) && !e.related.sameFiles.some((y) => y.pr === x.pr))
    const body = mergeNote(e, kept)
    if (!prior) plan.push({ pr: e.number, action: 'create', body })
    else if (prior.body !== body) plan.push({ pr: e.number, action: 'update', id: prior.id, body })
  }
  return plan
}
/** One bot comment per PR holding `marker`, created or edited in place (the oldest one), nothing when unchanged. */
const putComment = (send: typeof ghSend, pr: number, id: number | undefined, body: string) =>
  id ? send('PATCH', `repos/${REPO}/issues/comments/${id}`, { body }) : send('POST', `repos/${REPO}/issues/${pr}/comments`, { body })
export function upsertMarked(pr: number, marker: string, body: string, comments: any[], send = ghSend): 'created' | 'updated' | 'unchanged' {
  const prior = markedPrior(comments, marker)
  if (prior?.body === body) return 'unchanged'
  putComment(send, pr, prior?.id, body)
  return prior ? 'updated' : 'created'
}
export function writeNotes(plan: ReturnType<typeof planNotes>, send = ghSend) {
  for (const n of plan) putComment(send, n.pr, n.action === 'update' ? n.id : undefined, n.body)
  return `Merge-order notes: ${plan.filter((n) => n.action === 'create').length} created, ${plan.filter((n) => n.action === 'update').length} updated`
}

// ---- What an answer unlocks (#783): derived each run from links, never stored. ----
/** What only a person at a keyboard or an account can do (a workflow patch, a secret, an advisory, a sign-up), by the ask's own words. */
const PHYSICAL = /\/apply-workflows|apply[- ]workflows|workflow (?:patch|proposal)|security advisor|\badvisory\b|\bapi key\b|\bsecrets?\b|account (?:setup|creation)|sign ?up for|\bdns\b|\b2fa\b|pin the issue|install the (?:github )?app/i
export const askKind = (w: { title?: string; question?: string | null; note?: string }): 'physical' | 'decision' =>
  PHYSICAL.test(`${w.question ?? ''} ${w.note ?? ''} ${w.title ?? ''}`) ? 'physical' : 'decision'
/** Open PRs and issues that move once `n` is answered: PRs working on, closing or stacked on it, PRs and issues that say they depend on it. */
export function unlocksOf(n: number, { order = [] as any[], openPrs = [] as any[], items = [] as any[] }) {
  const prs = new Set<number>(), issues = new Set<number>()
  for (const e of order) if (e.number !== n && [...e.closes, ...e.worksOn, ...e.blockedBy].includes(n)) prs.add(e.number)
  for (const p of openPrs) if (p.number !== n && (linkedIssue(p) === n || dependsOn(p.body ?? '').includes(n))) prs.add(p.number)
  for (const i of items) if (!i.pull_request && i.number !== n && dependsOn(i.body ?? '').includes(n)) issues.add(i.number)
  return { prs: [...prs].sort((a, b) => a - b), issues: [...issues].sort((a, b) => a - b) }
}
const unlockCount = (w: { unlocks?: { prs: number[]; issues: number[] } }) => (w.unlocks?.prs.length ?? 0) + (w.unlocks?.issues.length ?? 0)
/** The answer that moves the most first, then the oldest. */
export const byUnlock = (a, b) => unlockCount(b) - unlockCount(a) || Date.parse(a.since) - Date.parse(b.since)
/** Merge now: a ready PR (not a draft, CI green on its head, no open owner question or finding). The owner still merges. */
export const mergeNow = (order: any[]) => order.filter((e) => e.ready && !e.draft && e.ci === 'green')
/** Open PRs that look like one piece of work: the same issue, or titles that share most key terms (same rule as Likely duplicates). */
export function overlappingPrs(openPrs: any[], threshold = 0.5): number[][] {
  const ps = openPrs.filter((p) => sameRepo(p)).map((p) => ({ n: p.number, issue: linkedIssue(p), t: terms(p.title) }))
  const parent = new Map(ps.map((p) => [p.n, p.n]))
  const find = (x: number): number => (parent.get(x) === x ? x : find(parent.get(x)!))
  for (let a = 0; a < ps.length; a++) for (let b = a + 1; b < ps.length; b++)
    if ((ps[a].issue && ps[a].issue === ps[b].issue) || (shared(ps[a].t, ps[b].t) >= 2 && jaccard(ps[a].t, ps[b].t) >= threshold)) parent.set(find(ps[b].n), find(ps[a].n))
  const groups = new Map<number, number[]>()
  for (const p of ps) groups.set(find(p.n), [...(groups.get(find(p.n)) ?? []), p.n])
  return [...groups.values()].filter((g) => g.length > 1).map((g) => g.sort((a, b) => a - b)).sort((a, b) => a[0] - b[0])
}
/** Close now: an issue a merged PR closes with nothing left over (no unticked Not done line, no open PR on it). Evidence stays on the row; the owner closes. */
export const closeNow = (close: any[] = [], leftovers: any[] = [], order: any[] = []) =>
  close.filter((c) => !leftovers.some((x) => x.number === c.number) && !order.some((e) => [...e.closes, ...e.worksOn].includes(c.number)))

// ---- Related (#783): derived each run from #N links, closing references, branch names and shared changed files; nothing stored. ----
const RELATED_KEYS = `${ISSUE_KEYS}|${EPIC_KEYS}|found while working on`
/** The epic an issue or PR belongs to: `Part of|Parent|Epic|Child of #E` in its body. */
export const epicOf = (x: { body?: string } | undefined): number | null => targets(x?.body ?? '', EPIC_KEYS)[0] ?? null
/** Open same-repo PRs on epic `e`, except `skip`. */
const prsOnEpic = (e: number, openPrs: any[], items: any[], skip = -1) => openPrs.filter((q) => q.number !== skip && sameRepo(q) && prEpic(q, items) === e)
/** A PR's epic: its own body, else its issue's. */
const prEpic = (p: any, items: any[]) => { const i = linkedIssue(p); return epicOf(p) ?? (i ? epicOf(items.find((x) => x.number === i)) : null) }
/** Every PR number known: open, merged and closed (a number in a link that is one of these is a PR, not an issue). */
const prNumbers = (openPrs: any[], mergedPrs: any[], closedNums: number[]) => new Set([...openPrs, ...mergedPrs].map((x) => x.number).concat(closedNums))
/** What a PR is connected to: issues it names or closes, its epic, open sibling PRs on the same epic or issue, open PRs changing the same files. `files`: {[pr]: changed paths}. */
export function relatedOf(n: number, { openPrs = [] as any[], items = [] as any[], files = {} as Record<number, string[]>, closes = [] as number[], mergedPrs = [] as any[], closedNums = [] as number[] }) {
  const p = openPrs.find((x) => x.number === n)
  if (!p) return { issues: [], epic: null, siblings: [], sameFiles: [], unread: [] as number[] }
  const prNums = prNumbers(openPrs, mergedPrs, closedNums)
  const issue = linkedIssue(p), epic = prEpic(p, items)
  const issues = [...new Set([...targets(p.body ?? '', RELATED_KEYS), ...(issue ? [issue] : []), ...closes])].filter((x) => x !== n && x !== epic && !prNums.has(x)).sort((a, b) => a - b)
  const others = openPrs.filter((q) => q.number !== n && sameRepo(q))
  const onEpic = new Set(epic ? prsOnEpic(epic, openPrs, items, n).map((q) => q.number) : [])
  const siblings = others.filter((q) => onEpic.has(q.number) || (!!issue && linkedIssue(q) === issue)).map((q) => q.number).sort((a, b) => a - b)
  const sameFiles = others.map((q) => ({ pr: q.number, files: sharedFiles(files[n] ?? [], files[q.number] ?? []).sort() })).filter((x) => x.files.length).sort((a, b) => a.pr - b.pr)
  // PRs whose shared files are unknown: every other PR when this one's list is unread, else only those whose own list is.
  const unread = others.filter((q) => !files[n] || !files[q.number]).map((q) => q.number).sort((a, b) => a - b)
  return { issues, epic, siblings, sameFiles, unread }
}
/** One line for the merge-order note; '' when the PR is connected to nothing. */
export function relatedLine(r: ReturnType<typeof relatedOf>, carried: { pr: number; text: string }[] = []): string {
  const same = [...r.sameFiles.map((x) => ({ pr: x.pr, text: `\`#${x.pr}\` (${more(x.files.map((f) => `\`${f}\``), 2)})` })), ...carried].sort((a, b) => a.pr - b.pr)
  const parts = [
    r.issues.length ? `issues ${more(r.issues.map((x) => `#${x}`))}` : '',
    r.epic ? `epic #${r.epic}` : '',
    r.siblings.length ? `sibling PRs ${more(r.siblings.map((x) => `\`#${x}\``))}` : '',
    same.length ? `same files as ${more(same.map((x) => x.text), 4)}` : '',
  ].filter(Boolean)
  return parts.length ? `Related: ${parts.join('; ')}.` : ''
}
/** Open owner questions on the issues a PR is related to (#783): quoted in one line each; an answered one is already retired from the waiting rows, so it never shows. */
const asksLine = (a: { number: number; text: string }[]) => `Open on issues: ${more(a.map((x) => `#${x.number}${x.text ? ` "${x.text}"` : ' (needs:founder)'}`), 3)}.`

/**
 * items: open issues AND PRs (the issues API shape: number, title, created_at, labels, pull_request?);
 * openPrs: open PRs {number,title,body,draft,created_at,head,base}; mergedPrs: {number,title,body,merged_at,head?};
 * comments: {[number]: [{user:{login},body,created_at}]}; checks: {[head sha]: checkStates}.
 * Waiting on you: openQuestion(), plus `needs:founder`.
 * Leftovers after merge: per open issue a merged PR names with Refs, the unticked Not done items of the issue's newest bot
 * comment, the owner's newest "Not done (carried from merged PR #N)" comment and each such PR (prLeftovers), as one list;
 * a merged PR with no linked issue (merged at or after `orphanSince`, when given) is its own row, by PR number.
 */
export function ledger({ items, openPrs = [] as any[], mergedPrs = [] as any[], comments = {} as Record<number, any[]>, checks = {} as Record<string, Record<string, string> | null>, closing = new Map<number, number[]>(), owner = OWNER, skip = [] as number[], decided = new Set<number>(), files = {} as Record<number, string[]>, after = {} as Record<number, number[]>, closedNums = [] as number[], conflicts = new Set<number>(), orphanSince = '' }) {
  const own = new Set(skip)
  const live = items.filter((i) => !own.has(i.number))
  const waiting = []
  const notices = []
  const retired: number[] = []
  for (const i of live) {
    const q = openQuestion(comments[i.number] ?? [], owner)
    // Answered (#946): a design doc chose, or the owner commented on another item, after the question was asked, naming this issue.
    const answered = !!q && answeredElsewhere(i.number, q, { comments, decided, own, owner })
    if (answered) retired.push(i.number)
    const founder = labelNames(i).includes('needs:founder')
    const open = q && !answered
    if (!open && !founder) continue
    const line = open ? questionLine(q) : ''
    const openPr = i.pull_request ? openPrs.find((p) => p.number === i.number) : null
    const row = { number: i.number, title: openPr ? plainLine(openPr) : i.title, pr: !!i.pull_request, since: open ? q.created_at : i.created_at, question: line.trim() ? quote(line) : null, ask: line.trim() ? quote(line, 120).replace(/"/g, "'") : '', needsFounder: founder }
    if (open && isNotice(q) && !founder) { notices.push(row); continue }
    waiting.push(row)
  }
  const bySince = (a, b) => Date.parse(a.since) - Date.parse(b.since)
  notices.sort(bySince)
  const order = mergeOrder({ openPrs, items, comments, checks, closing, owner, files, mergedPrs, after, closedNums, conflicts })
  for (const w of waiting) {
    w.kind = askKind(w); w.unlocks = unlocksOf(w.number, { order, openPrs, items: live })
    // Group by epic (#783): the issue's own `Part of #E`, and the other open PRs on that epic beside what the answer unlocks.
    const item = live.find((x) => x.number === w.number)
    w.epic = epicOf(item) ?? null
    w.epicTitle = w.epic ? (items.find((x) => x.number === w.epic)?.title ?? '') : ''
    w.sameEpic = w.epic ? prsOnEpic(w.epic, openPrs, items, w.number).filter((p) => !w.unlocks.prs.includes(p.number)).map((p) => p.number).sort((a, b) => a - b) : []
  }
  waiting.sort(byUnlock)
  // Two-way (#783): the PR's note carries the open questions on its related issues (built from the rows above, no extra reads); the issue's row carries each PR's status (renderLedger).
  const askOn = new Map<number, string>(waiting.filter((w) => !w.pr).map((w) => [w.number, w.ask]))
  for (const e of order) e.asks = [...new Set([...e.related.issues, ...(e.related.epic ? [e.related.epic] : [])])].filter((x) => askOn.has(x)).map((x) => ({ number: x, text: askOn.get(x)! }))
  const inPr = new Map<number, number>()
  for (const p of openPrs) { const n = linkedIssue(p); if (n && !inPr.has(n)) inPr.set(n, p.number) }
  const openIssues = new Map<number, any>(live.filter((i) => !i.pull_request).map((i) => [i.number, i]))
  const byIssue = new Map<number, number[]>()
  for (const p of [...mergedPrs].sort((a, b) => Date.parse(a.merged_at) - Date.parse(b.merged_at)))
    for (const n of new Set(refsOnly(p.body))) if (openIssues.has(n)) byIssue.set(n, [...(byIssue.get(n) ?? []), p.number])
  const leftovers = []
  const byNum = new Map<number, any>(mergedPrs.map((p) => [p.number, p]))
  const fromComment = (c: any) => (c ? notDone(c.body) : [])
  const inWindow = (p: any) => !orphanSince || Date.parse(p.merged_at) >= Date.parse(orphanSince)
  for (const [n, prNums] of byIssue) {
    // Only the newest merged PR speaks for the PR side: its Not done list says what is still open after the earlier ones.
    const latest = prNums.filter((m) => inWindow(byNum.get(m))).slice(-1)
    const lines = mergeItems(fromComment(newestNotDone(comments[n])), fromComment(newestCarried(comments[n], owner)), ...latest.map((m) => prLeftovers(byNum.get(m), comments)))
      .map((t) => quote(t, 500))
    if (lines.length) leftovers.push({ number: n, title: openIssues.get(n).title, prs: prNums, items: lines, openPr: inPr.get(n) ?? null })
  }
  for (const p of mergedPrs) {
    if (linkedIssue(p) != null || !inWindow(p)) continue
    const lines = prLeftovers(p, comments).map((t) => quote(t, 500))
    if (lines.length) leftovers.push({ number: p.number, title: p.title ?? `PR #${p.number}`, prs: [p.number], items: lines, openPr: null, pr: true })
  }
  leftovers.sort((a, b) => a.number - b.number)
  return { waiting, notices, retired, order, leftovers, overlaps: overlappingPrs(openPrs) }
}

export function renderLedger(l, duplicates: number[][], url = `https://github.com/${REPO}`, now = new Date()) {
  const link = (n: number, pr = false) => `[#${n}](${url}/${pr ? 'pull' : 'issues'}/${n})`
  const t = (s: string) => quote(s, 200)
  const merge = (l.order ?? []).map((e) => `${e.position}. ${link(e.number, true)} ${t(e.line)}: **${e.mark}**${e.draft && !e.mark.includes('draft') ? ' (draft)' : ''}.\n   Why here: ${e.why}.`)
  const st = new Map<number, string>((l.order ?? []).map((e) => [e.number, e.mark]))
  const prLink = (x: number) => `${link(x, true)}${st.has(x) ? ` (${st.get(x)})` : ''}`
  const unlock = (w) => {
    const u = w.unlocks, n = (u?.prs.length ?? 0) + (u?.issues.length ?? 0)
    return n ? `\n  Unlocks ${n}: ${[...u.prs.map(prLink), ...u.issues.map((x) => link(x))].join(', ')}` : ''
  }
  const row = (w) => `- ${link(w.number, w.pr)} ${t(w.title)}: **waiting on you** (since ${w.since.slice(0, 10)}${w.needsFounder ? ', needs:founder' : ''})${w.question ? `\n  > ${w.question}` : ''}${w.note ? `\n  > ${quote(w.note)}` : ''}${unlock(w)}${w.sameEpic?.length ? `\n  Same epic, open PRs: ${w.sameEpic.map(prLink).join(', ')}` : ''}`
  // One epic's rows sit together under its name (at the place of its first row), so one answer shows everything it unblocks.
  const byEpic = (ws: any[]) => {
    const seen = new Set<number>()
    return ws.flatMap((w) => {
      if (!w.epic) return [row(w)]
      if (seen.has(w.epic)) return []
      seen.add(w.epic)
      const g = ws.filter((x) => x.epic === w.epic)
      return [`**Epic ${link(w.epic)}${w.epicTitle ? ` ${t(w.epicTitle)}` : ''}** (${g.length} waiting)\n${g.map(row).join('\n')}`]
    })
  }
  const waiting = byEpic(l.waiting.filter((w) => w.kind !== 'physical'))
  const physical = byEpic(l.waiting.filter((w) => w.kind === 'physical'))
  const now_ = (l.mergeNow ?? []).map((e) => `- ${link(e.number, true)} ${t(e.line)}${e.unblocks.length ? ` (unblocks ${refList(e.unblocks)})` : ''}`)
  const closeNowRows = (l.closeNow ?? []).map((c) => `- ${link(c.number)} ${t(c.title)}: ${[...c.prs.map((p) => `${p.how} in ${link(p.pr, true)}`), ...(c.proof ? ['proof posted'] : []), 'no unchecked leftovers, no open PR on it'].join(', ')}`)
  const overlaps = (l.overlaps ?? []).map((g) => `- ${g.map((n) => link(n, true)).join(' ')}: one piece of work, pick one or merge them in order`)
  const notices = (l.notices ?? []).map((w) => row(w).replace(': **waiting on you**', ':'))
  const close = (l.close ?? []).map((c) => `- ${link(c.number)} ${t(c.title)}: ${[...c.prs.map((p) => `${p.how} in ${link(p.pr, true)}`), ...(c.proof ? ['proof posted'] : [])].join(', ')}`)
  const verb = { restart: 'restarted', rework: 'sent to redo on fresh main', update: 'updated from main', supersede: 'closed' }
  const acted = (l.acted ?? []).map((a) => `- ${link(a.number, true)} ${t(a.title)}: ${verb[a.action] ?? a.action} (${quote(a.sig)})`)
  // A PR the sweep would restart but did not, because the installation's API budget is low or this run's dispatch cap was used: its own state, not stalled.
  const limited = (l.rateLimited ?? []).map((a) => `- ${link(a.number, true)} ${t(a.title)}: **deferred** (this run's cap of ${MAX_STALE_DISPATCH} restarts was used; ${verb[a.action] ?? a.action} next run, ${quote(a.sig)})`)
  const left = l.leftovers.map((x) => `${x.pr
    ? `### ${link(x.number, true)} ${t(x.title)}\n**merged with no linked issue**: open an issue for what is left.`
    : `### ${link(x.number)} ${t(x.title)}\n${x.openPr ? `**blocked by ${link(x.openPr, true)}** (open PR${st.has(x.openPr) ? `, ${st.get(x.openPr)}` : ''})` : '**no open PR**: comment `/agent` on the issue to continue'}. Merged with Refs: ${x.prs.map((n) => link(n, true)).join(', ')}`}\n${x.items.map((s) => `- [ ] ${s}`).join('\n')}`)
  const dupes = duplicates.map((g) => `- ${g.map((n) => link(n)).join(' ')}`)
  // A long section folds so the issue reads on a phone; the count stays in its header.
  const sec = (h: string, a: string[], n = a.length) => n > 3
    ? `<details>\n<summary><b>${h} (${n})</b></summary>\n\n${a.join('\n')}\n\n</details>`
    : `## ${h} (${n})\n${a.length ? a.join('\n') : 'none'}`
  return [
    l.staleMarker ? `${LEDGER_MARKER}\n${l.staleMarker}${l.staleAtMarker ? `\n${l.staleAtMarker}` : ''}${l.seenMarker ? `\n${l.seenMarker}` : ''}${l.mergeMainMarker ? `\n${l.mergeMainMarker}` : ''}` : LEDGER_MARKER,
    ...(l.budget ? [l.budget] : []),
    ...(l.batch ? [l.batch] : []),
    ...(l.mergeStuck?.length ? [`**Merge-main stuck**: ${l.mergeStuck.map((n) => link(n, true)).join(', ')} still ${l.mergeStuck.length > 1 ? 'have runs' : 'has a run'} live over 2 hours after the merge-main dispatch; ${l.mergeStuck.length > 1 ? 'they' : 'it'} no longer hold${l.mergeStuck.length > 1 ? '' : 's'} the other conflicting PRs. Check or cancel ${l.mergeStuck.length > 1 ? 'them' : 'it'}.`] : []),
    sec('Merge now', now_),
    `## Merge next (${merge.length})`,
    ...(merge.length ? ['In the order to merge them (ready ones first, then those that unblock the most):', merge.join('\n')] : ['none']),
    sec('Needs you physically', physical, l.waiting.filter((w) => w.kind === 'physical').length),
    sec('Waiting on you', waiting, l.waiting.filter((w) => w.kind !== 'physical').length),
    sec('Workflow notices', notices),
    sec('Close now', closeNowRows),
    sec('Close?', close),
    sec('Overlapping PRs', overlaps),
    sec('Stale PRs acted on this run', acted),
    ...(limited.length ? [sec('Deferred to the next sweep', limited)] : []),
    sec('Leftovers after merge', left),
    sec('Likely duplicates', dupes),
    `Refreshed ${now.toISOString().slice(0, 16)}Z by the backlog-ledger workflow (\`scripts/issue-sweep.ts --ledger --write\`); do not edit by hand. It never closes issues or labels; Close? is for you to check, and each agent PR carries one merge-order comment it edits in place. Each full pass (hourly: the first pass 55 minutes after the last stale pass) restarts, redoes or updates agent PRs idle for 24h (planStale), closes one its redo superseded, and stops when the last try made no progress; with the merge loop on, any pass that finds a conflicting agent PR or a clashing migration is a full one too: it sends one conflicting PR a merge-main run per head, in merge order, and renumbers the clash.`,
  ].join('\n\n')
}

/** The one ledger issue: the bot's or owner's, by exact title or marker; lowest number wins. */
export const findLedger = (issues: any[], owner = OWNER) =>
  issues.filter((i) => (isBot(i.user?.login) || i.user?.login === owner) && (i.title === LEDGER_TITLE || String(i.body ?? '').includes(LEDGER_MARKER)))
    .sort((a, b) => a.number - b.number)[0]

/** Edits the found ledger, else creates it: never a second one. */
const noStamp = (b: string) => String(b ?? '').replace(/^(GitHub API budget:) \d+ of \d+ left, resets \d\d:\d\dZ/gm, '$1').replace(/^(?:Refreshed \S+ by the backlog-ledger|Batch \(5-minute window\):).*$/gm, '')
export function writeLedger(self: { number: number; body?: string } | undefined, body: string, send = ghSend) {
  // A rerun rewrites nothing when only the Refreshed timestamp moved.
  if (self?.body != null && noStamp(self.body) === noStamp(body)) return `Unchanged #${self.number}`
  if (self) { send('PATCH', `repos/${REPO}/issues/${self.number}`, { body }); return `Updated #${self.number}` }
  return `Created #${send('POST', `repos/${REPO}/issues`, { title: LEDGER_TITLE, body }).number}`
}

// ---- Auto-continue (issue-agent.yml `continue` job): start the next run from this run's hand-off. ----
const isHandoff = (c) => {
  const b = String(c.body ?? '')
  return botNotDone(c) && !b.startsWith('Issue agent result') && !/<!-- agent-(ci-retry|continue)/.test(b)
}
/** A Not done item that only waits on CI ("checks pending on <sha>", "agent-review pending on <sha>"): the CI sweep (planCi)
 * follows the checks (a fix run when one goes red, a wrap-up when all are green), so it starts no continuation. */
export const ciPending = (item: string) =>
  /^`?[\w.-]+`?(?:(?:, | and |, and )`?[\w.-]+`?)* pending on `?[0-9a-f]{7,40}`?(?: \([^()]*\))?\.?$/.test(String(item ?? '').trim())
const sameSet = (a: string[], b: string[]) => {
  const x = new Set(a.map((s) => s.trim())), y = new Set(b.map((s) => s.trim()))
  return x.size === y.size && [...x].every((s) => y.has(s))
}

/**
 * comments: the issue's and its PR's comments {user:{login},body,created_at,updated_at};
 * trigger: 'owner' (owner opened the issue or commented /agent), 'continue', 'rework' (the sweep's redo, in its new PR), 'ci-retry', 'merge-main' (the sweep's merge loop) or 'wrapup'; moved: the PR head moved in
 * this run; runStartedAt: this run's start; continueRuns: created_at of issue-agent runs titled "Continue pr-<pr> ";
 * ciGreen: agent-review and every other check passed on the head; wrapupRan: a "Wrap-up pr-<pr> <head>" run exists.
 * A CI fix run, merge-main run or wrap-up that pushed is followed by CI (the CI sweep (planCi)), never continued, or wrapped up here when its
 * head is already green; one that pushed nothing stops
 * (a fix run: CI is still red; a merge-main run: the PR still conflicts; a wrap-up: only when Not done has items). A Not done list of only pending checks waits for
 * the CI sweep (planCi), or starts the wrap-up here when the checks already went green while this run was live.
 * No `needs:founder` check: nothing removes that label after an owner /agent (#719 unapplied), so it would stop every
 * later chain on the issue; openQuestion() is the stop. 'skip' posts nothing: only when Not done is empty or the chain is
 * not this run's (CI fix run, newer /agent: a stop note would be an open question that stops that chain); else 'stop'.
 */
export function continueDecision({ comments, trigger, moved, runStartedAt, continueRuns = [] as string[], ciGreen = false, wrapupRan = false, owner = OWNER }: { comments: any[]; trigger: string; moved: boolean; runStartedAt: string; continueRuns?: string[]; ciGreen?: boolean; wrapupRan?: boolean; owner?: string }): { action: 'dispatch'; attempt: number } | { action: 'wrapup' } | { action: 'stop' | 'skip'; reason: string } {
  const followsCi = trigger === 'ci-retry' || trigger === 'merge-main' || trigger === 'wrapup'
  if (!['owner', 'continue', 'rework'].includes(trigger) && !followsCi) return { action: 'skip', reason: 'only an owner-started run, a continuation, a rework, a CI fix run, a merge-main run or a wrap-up continues' }
  // A pushed head that went green while this run was live got no wrap-up from the CI sweep (planCi) (it skips a live run).
  if (followsCi && moved) return ciGreen && !wrapupRan ? { action: 'wrapup' }
    : { action: 'skip', reason: 'CI on the pushed commit starts the next run (a fix run or the wrap-up)' }
  if (!Date.parse(runStartedAt)) return { action: 'stop', reason: "could not read this run's start time" }
  const cs = [...comments].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  const since = ownerAgents(cs, owner).at(-1)?.created_at
  // That /agent started its own run, queued behind this one, and its continue job carries the chain.
  if (since && !(Date.parse(since) < Date.parse(runStartedAt))) return { action: 'skip', reason: 'a newer owner /agent started its own run' }
  if (trigger === 'ci-retry') return { action: 'stop', reason: 'the CI fix run pushed no new commit' }
  if (trigger === 'merge-main') return { action: 'stop', reason: 'the merge-main run pushed no new commit' }
  const hand = cs.filter(isHandoff)
  // #987: a run that wrote no hand-off comment but whose result comment lists Not done hands off through the result.
  const fresh = (c) => c && Date.parse(c.updated_at ?? c.created_at) >= Date.parse(runStartedAt)
  const result = cs.filter((c) => botNotDone(c) && String(c.body).startsWith('Issue agent result')).at(-1)
  const cur = fresh(hand.at(-1)) ? hand.at(-1) : fresh(result) ? result : hand.at(-1)
  if (!cur || !(Date.parse(cur.updated_at ?? cur.created_at) >= Date.parse(runStartedAt))) return { action: 'stop', reason: 'this run left no hand-off' }
  const left = notDone(cur.body)
  if (!left.length) return { action: 'skip', reason: 'Not done is empty' }
  if (trigger === 'wrapup') return left.every(ciPending) ? { action: 'skip', reason: 'Not done has only pending checks' }
    : { action: 'stop', reason: 'the wrap-up pushed nothing and Not done has items' }
  // No "Left off at:" line is fine: the next run resumes from the Not done list (issue-agent-prompt.md).
  if (openQuestion(cs, owner)) return { action: 'stop', reason: 'a question for the owner is open' }
  if (left.every(ciPending)) return ciGreen && !wrapupRan ? { action: 'wrapup' }
    : { action: 'skip', reason: 'only checks are pending: the CI sweep (planCi) starts the wrap-up or a fix run when they finish' }
  const prev = hand.at(cur === hand.at(-1) ? -2 : -1)
  // An owner comment posted mid-run is new work for the next run, so the same Not done set is not "no progress".
  const midRun = ownerCommentsToHandle(cs, owner, runStartedAt).length > 0
  if (!moved && !midRun && prev && sameSet(notDone(prev.body), left)) return { action: 'stop', reason: 'no progress: the branch did not move and Not done is unchanged' }
  // No cap (owner decision): the no-progress stop above ends a chain. The count only numbers the continuation.
  return { action: 'dispatch', attempt: continueRuns.filter((t) => !since || Date.parse(t) > Date.parse(since)).length + 1 }
}

/**
 * Owner comments a run must treat as instructions: every owner comment after the last completed run's result comment
 * (a "Issue agent result" bot comment), not just the one that triggered the run, so a replaced pending run loses
 * nothing. With `since` (the run's start), only the ones posted after it: what a mid-run re-check finds.
 */
export function ownerCommentsToHandle(comments: any[], owner = OWNER, since?: string): any[] {
  const cs = [...comments].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  const lastResult = cs.filter((c) => isBot(c.user?.login) && String(c.body ?? '').startsWith('Issue agent result')).at(-1)?.created_at
  const from = Date.parse(since ?? lastResult ?? '') || 0
  return cs.filter((c) => c.user?.login === owner && Date.parse(c.created_at) > from && !isLocalMarker(c))
}

/** issue-agent.yml's run title for the wrap-up of one head: at most one per head. */
const wrapupTitle = (pr: number | string, sha: string) => `Wrap-up pr-${pr} ${sha}`

/**
 * agent-ci-retry.yml on a passing check: start the one wrap-up run for this head, or skip with why. Same-repo only and the
 * PR's head being `sha` are the workflow's to check. prComments/issueComments: the PR's and its auto/<n>-* issue's
 * comments; checkRuns/statuses: the head's; dispatchedTitles: issue-agent dispatch run titles (any state); liveTitles:
 * titles of the issue-agent runs not finished (liveAgentRuns); liveEventTitles: those of them an issue or comment event
 * started (titled by GitHub with the issue's or PR's title); targetTitles: the PR's and its issue's titles.
 */
export function wrapupDecision({ branch, pr, issue, sha, prComments = [] as any[], issueComments = [] as any[], checkRuns = [] as any[], statuses = [] as any[],
  dispatchedTitles = [] as string[], liveTitles = [] as string[], liveEventTitles = [] as string[], targetTitles = [] as string[], otherTitles = [] as string[], runsRead = false, now = Date.now(), owner = OWNER }: {
  branch: string; pr: number; issue?: number | null; sha: string; prComments?: any[]; issueComments?: any[]; checkRuns?: any[]; statuses?: any[];
  dispatchedTitles?: string[]; liveTitles?: string[]; liveEventTitles?: string[]; targetTitles?: string[]; otherTitles?: string[]; runsRead?: boolean; now?: number; owner?: string }): { action: 'wrapup' } | { action: 'skip'; reason: string } {
  if (!agentWorked(branch, ownerAgents(prComments, owner).length > 0)) return { action: 'skip', reason: 'not an auto/* branch and no owner /agent comment on the PR' }
  if (!reviewedGreen(checkRuns, statuses)) {
    const st = checkStates(checkRuns, statuses)
    const waiting = Object.keys(st).filter((k) => st[k] === 'pending').sort()
    const why = st['agent-review'] !== 'pass' || !reviewedAsAgentPr(statuses) ? 'agent-review is not green on it'
      : waiting.length ? `checks not done: ${waiting.join(', ')}` : `checks not green: ${failingChecks(st).join(', ')}`
    return { action: 'skip', reason: `${sha.slice(0, 7)}: ${why}` }
  }
  if (dispatchedTitles.includes(wrapupTitle(pr, sha))) return { action: 'skip', reason: `a wrap-up run already started for ${sha.slice(0, 7)}` }
  // Queued or waiting runs count too, so a wrap-up never takes an owner's queued /agent's place in the shared concurrency group.
  if (agentRunLive({ pr, issue, liveTitles, liveEventTitles, targetTitles, otherTitles, runsRead, comments: [...prComments, ...issueComments], now, owner }))
    return { action: 'skip', reason: 'an issue-agent run for this PR is live; its continue job starts the wrap-up' }
  return { action: 'wrapup' }
}

/**
 * An issue-agent run for PR `pr` is queued or running: a dispatch titled for it (any kind), its issue's fan-out start, an
 * issue or comment run titled with the PR's or issue's title (`targetTitles`), or an owner /agent in `comments` (the PR's
 * and its issue's) newer than the newest run result (an issue_comment run's title does not name the PR). liveTitles: titles
 * of the unfinished issue-agent runs; liveEventTitles: those of them an issue or comment event started. A title that
 * another open issue or PR also carries (`otherTitles`) names no run for certain and is ignored. The /agent leg is bounded
 * by run state once `runsRead` says liveTitles is the full unfinished list: with none unfinished the comment's run would
 * already be listed, so only a short grace (the run is not created yet) counts; with some, the comment's run may sit
 * queued behind them, so the window is 6 hours (the agent job's 90-minute limit, several runs deep). Unread: 150 minutes.
 * A comment whose time does not parse is ignored.
 */
export function agentRunLive({ pr, issue, liveTitles = [] as string[], liveEventTitles = [] as string[], targetTitles = [] as string[], otherTitles = [] as string[], runsRead = false, comments = [] as any[], now = Date.now(), owner = OWNER }: {
  pr: number; issue?: number | null; liveTitles?: string[]; liveEventTitles?: string[]; targetTitles?: string[]; otherTitles?: string[]; runsRead?: boolean; comments?: any[]; now?: number; owner?: string }): boolean {
  const times = (cs: any[]) => cs.map((c) => Date.parse(c.created_at)).filter(Number.isFinite)
  const asked = Math.max(0, ...times(ownerAgents(comments, owner)))
  const result = Math.max(0, ...times(comments.filter((c) => isBot(c.user?.login) && /^Issue agent (result|run ended)/.test(String(c.body ?? '')))))
  const targets = targetTitles.filter((t) => t && !otherTitles.includes(t))
  const windowMs = !runsRead ? 150 * 60e3 : liveTitles.length ? 6 * 60 * 60e3 : 15 * 60e3
  return liveTitles.some((t) => runFor(t, pr, [...RUN_KINDS, 'Wrap-up']) || (!!issue && t === `Start issue-${issue}`))
    || liveEventTitles.some((t) => targets.includes(t)) || (asked > result && now - asked < windowMs)
}

const cliArg = (argv: string[], k: string) => { const i = argv.indexOf(k); return i >= 0 ? String(argv[i + 1] ?? '') : '' }
const DISPATCHES = `repos/${REPO}/actions/workflows/issue-agent.yml/runs?event=workflow_dispatch&per_page=100`
const dispatchedRuns = () => gh(DISPATCHES).flatMap((p) => p.workflow_runs ?? [])
/** The newest 100 dispatches only, for the 5-minute CI pass: its retry count takes the larger of these runs and the PR's own retry markers, so a run off the page loses no try. */
const dispatchedPage = () => ghOne(DISPATCHES).workflow_runs ?? []

/** `--continue --pr P [--issue N] --moved true|false [--sha HEAD] --run-id ID --trigger T`: prints "dispatch <k>", "wrapup", "stop <reason>" or "skip <reason>". */
function continueCli(argv: string[]) {
  const arg = (k: string) => cliArg(argv, k)
  const pr = arg('--pr'), issue = arg('--issue'), runId = arg('--run-id')
  if (!/^\d+$/.test(pr) || !/^\d+$/.test(runId) || (issue && !/^\d+$/.test(issue))) return 'stop bad arguments to the continue decision'
  const nums = [...new Set([pr, issue].filter(Boolean))]
  const comments = nums.flatMap((n) => gh(`repos/${REPO}/issues/${n}/comments?per_page=100`))
  const runStartedAt = gh(`repos/${REPO}/actions/runs/${runId}`)[0]?.run_started_at
  const dispatched = dispatchedRuns()
  const continueRuns = dispatched.filter((r) => runFor(r.display_title, +pr, ['Continue'])).map((r) => r.created_at)
  // The head's checks, as the hourly sweep reads them.
  const sha = SHA.test(arg('--sha')) ? arg('--sha') : ''
  const h = sha ? headChecks(sha) : null
  const ciGreen = !!h && reviewedGreen(h.checkRuns, h.statuses)
  const wrapupRan = !!sha && dispatched.some((r) => r.display_title === wrapupTitle(pr, sha))
  const d = continueDecision({ comments, trigger: arg('--trigger'), moved: arg('--moved') === 'true', runStartedAt, continueRuns, ciGreen, wrapupRan })
  return d.action === 'dispatch' ? `dispatch ${d.attempt}` : d.action === 'wrapup' ? 'wrapup' : `${d.action} ${d.reason}`
}

/** `--wrapup --pr P --branch B --sha HEAD [--issue N]` (agent-ci-retry.yml, a check passed): prints "wrapup" or "skip <reason>". */
function wrapupCli(argv: string[]) {
  const arg = (k: string) => cliArg(argv, k)
  const pr = arg('--pr'), issue = arg('--issue'), sha = arg('--sha'), branch = arg('--branch')
  if (!/^\d+$/.test(pr) || !SHA.test(sha) || !branch || (issue && !/^\d+$/.test(issue))) return 'skip bad arguments to the wrap-up decision'
  const h = headChecks(sha)
  if (!h) return "skip could not read the head's checks"
  const live = liveAgentRuns()
  const d = wrapupDecision({ branch, pr: +pr, issue: issue ? +issue : null, sha, ...h,
    prComments: gh(`repos/${REPO}/issues/${pr}/comments?per_page=100`), issueComments: issue ? gh(`repos/${REPO}/issues/${issue}/comments?per_page=100`) : [],
    dispatchedTitles: dispatchedRuns().map((r) => r.display_title), liveTitles: live.map((r) => r.display_title),
    liveEventTitles: live.filter((r) => r.event !== 'workflow_dispatch' && !(r.event === 'issues' && r.conclusion === 'skipped')).map((r) => r.display_title),
    targetTitles: [pr, issue].filter(Boolean).map((n) => ghOne(`repos/${REPO}/issues/${n}`).title), runsRead: true,
    otherTitles: tryGh(() => gh(`repos/${REPO}/issues?state=open&per_page=100`).flat(), []).filter((i) => String(i.number) !== pr && String(i.number) !== issue).map((i) => i.title ?? '') })
  return d.action === 'wrapup' ? 'wrapup' : `skip ${d.reason}`
}

// ---- CI retry (#1009): the sweep decides what agent-ci-retry.yml decided per check event, from the snapshot it already loads. ----
/** The checks a red head is retried for (as agent-ci-retry.yml watched them); agent-review is retried through its own status, iOS builds never. */
const CI_WATCHED = ['typecheck', 'agent-tests', 'frontend-lint']
const RETRY_MARKER = /<!-- agent-ci-retry:(retry|stop) sha=([0-9a-f]{40})(?: n=([0-9]+))?(?: wf=([\w.-]+(?:,[\w.-]+)*))? -->/
const checkName = (s: string) => /^[\w.-]+$/.test(s)

/**
 * A red head: retry (one fix run per head, numbered), stop (a check red on the last retry's head is red again: ask the owner) or skip.
 * comments: the PR's and its issue's `{user:{login},body,created_at,on:'pr'|'issue'}` rows (markers count only on the PR);
 * failedByHead: head sha -> checks failed on it (watched ones and agent-review; the last retry's head too);
 * retryRuns: created_at of the "CI retry pr-<n> " issue-agent runs. Each retry comment ends with its hidden marker; no cap.
 */
export function retryDecision({ branch, head, failedByHead, comments, retryRuns = [] as string[], runUrl = '', first = '', owner = OWNER }: {
  branch: string; head: string; first?: string; failedByHead: Record<string, string[]>; comments: any[]; retryRuns?: string[]; runUrl?: string; owner?: string
}): { action: 'retry'; attempt: number; comment: string } | { action: 'stop'; comment: string } | { action: 'skip'; reason: string } {
  const rows = [...comments].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  const isAgent = (r: any) => ownerAgents([r], owner).length > 0
  const eligible = agentWorked(branch, rows.some((r) => r.on === 'pr' && isAgent(r)))
  const lastAgent = rows.map(isAgent).lastIndexOf(true)
  const marks: { i: number; kind: string; sha: string; wf?: string }[] = []
  rows.forEach((r, i) => {
    const m = r.on === 'pr' && isBot(r.user?.login) ? RETRY_MARKER.exec(String(r.body ?? '')) : null
    if (m) marks.push({ i, kind: m[1], sha: m[2], wf: m[4] })
  })
  const recent = marks.filter((m) => m.i > lastAgent)
  // The checks failed on the head the newest fix run started from: its wf= list plus any that failed there since (an older marker with no readable runs retries).
  const last = [...recent].reverse().find((m) => m.kind === 'retry')
  const prevFailed = new Set<string>(last ? [...(last.wf ? last.wf.split(',') : []), ...(failedByHead[last.sha] ?? [])] : [])
  const since = lastAgent >= 0 ? Date.parse(rows[lastAgent].created_at) : 0
  const tries = Math.max(recent.filter((m) => m.kind === 'retry').length, retryRuns.filter((t) => Date.parse(t) > since).length)
  const nowFailed = [...new Set((failedByHead[head] ?? []).filter(checkName))].sort().sort((a, b) => +(b === first) - +(a === first))
  const again = nowFailed.filter((n) => prevFailed.has(n))
  if (!nowFailed.length) return { action: 'skip', reason: 'no retried check failed on the head' }
  if (!eligible) return { action: 'skip', reason: 'not an auto/* branch and no owner /agent comment on the PR' }
  if (marks.some((m) => m.sha === head)) return { action: 'skip', reason: `${head.slice(0, 7)} already handled` }
  if (recent.some((m) => m.kind === 'stop')) return { action: 'skip', reason: 'stopped; waiting for an owner /agent comment' }
  const short = head.slice(0, 7)
  if (again.length) return { action: 'stop', comment: `Question for owner: ${again.join(', ')} failed again on ${short} (${runUrl}) after the automatic fix try for it. How should I proceed? Reply with \`/agent <instructions>\` to continue; that also allows new automatic tries.\n\n<!-- agent-ci-retry:stop sha=${head} -->\n` }
  const attempt = tries + 1
  return { action: 'retry', attempt, comment: `CI failed on ${short}: ${nowFailed[0]} (${runUrl}). Starting automatic fix try ${attempt}.\n\n<!-- agent-ci-retry:retry sha=${head} n=${attempt} wf=${nowFailed.join(',')} -->\n` }
}

/** The CI-retry state of one commit: the newest run of each watched workflow, failed (with its run) or not, plus agent-review through its own run title. */
function failedChecksOn(sha: string, pr: number): { names: string[]; runs: Record<string, { id: number; url: string; attempt: number; at: number }> } {
  const runs: Record<string, { id: number; url: string; attempt: number; at: number }> = {}
  const newest = new Map<string, any>()
  for (const r of ghOne(`repos/${REPO}/actions/runs?head_sha=${sha}&per_page=100`).workflow_runs ?? [])
    if (CI_WATCHED.includes(r.name) && (!newest.has(r.name) || r.id > newest.get(r.name).id)) newest.set(r.name, r)
  for (const [n, r] of newest) if (r.conclusion === 'failure') runs[n] = { id: r.id, url: r.html_url, attempt: r.run_attempt ?? 1, at: Date.parse(r.updated_at) || 0 }
  const review = (ghOne(`repos/${REPO}/actions/workflows/agent-review.yml/runs?event=workflow_dispatch&per_page=100`).workflow_runs ?? []).filter((r) => r.display_title === `agent-review pr-${pr} ${sha}`).sort((a, b) => b.id - a.id)[0]
  if (review?.conclusion === 'failure') runs['agent-review'] = { id: review.id, url: review.html_url, attempt: review.run_attempt ?? 1, at: Date.parse(review.updated_at) || 0 }
  return { names: Object.keys(runs), runs }
}
/** A failed run whose log shows only a GitHub API rate limit (#980): not a failed try. */
const rateLimited = (runId: number) => {
  try { countCall(); return isRateLimited({ text: ghExec(['run', 'view', String(runId), '--log-failed', '-R', REPO]) }) } catch { return false }
}

/** The iOS and watchOS workflows (ios-build, rn-ios-build, watchos-build) each name their one job `build`; no retried workflow does. */
const IOS_CHECK = (n: string) => /ios/i.test(n) || n === 'build'

type CiAction = { action: 'retry' | 'rerun' | 'wrapup'; pr: number; sha: string; attempt: number; run?: number; wf?: string }
/**
 * Every open same-repo PR the issue agent works on with a red head: one retry (or the stop question, or a rerun of rate-limited jobs).
 * A green head gets its one wrap-up (wrapupDecision; live and titleOf are read only once the cheap checks pass). Comment bodies in posts are written before the dispatch lines.
 */
export function planCi({ openPrs, checks, comments, dispatched, failedOn, live = () => [], titleOf = () => '', limited = rateLimited, owner = OWNER, wrapUp = process.env.OSBORN_SWEEP_WRAPUP === 'on', dispatchedAll = dispatched, openTitles = () => [] }: {
  openPrs: any[]; checks: Record<string, { checkRuns: any[]; statuses: any[] } | null>; comments: Record<number, any[]>;
  /** wrapUp: the sweep owns the wrap-up only once the ledger workflow handles `wrapup` lines and agent-ci-retry.yml's wrap-up job is retired (the proposals set OSBORN_SWEEP_WRAPUP=on); until then that job keeps it. dispatchedAll: every dispatch, so a long-green head's wrap-up title is found past the newest page. */
  wrapUp?: boolean; dispatchedAll?: () => any[]
  /** Every open issue and PR (number, title): a run title shared with one that is not this PR or its issue names no run of this PR. */
  openTitles?: () => { number: number; title?: string }[]
  dispatched: () => any[]; failedOn: (sha: string, pr: number) => ReturnType<typeof failedChecksOn>; live?: () => any[]; titleOf?: (n: number) => string; limited?: (id: number) => boolean; owner?: string
}) {
  const actions: CiAction[] = [], posts: { pr: number; body: string }[] = [], log: string[] = []
  for (const p of openPrs) {
    const sha = p.head?.sha, h = checks[sha]
    if (!sameRepo(p) || !sha || !h) continue
    const own = (n: number | null) => (n ? (comments[n] ?? []) : [])
    const issueNum = branchIssue(p.head?.ref ?? '') ?? null
    const prC = own(p.number), issueC = issueNum && issueNum !== p.number ? own(issueNum) : []
    const st = checkStates(h.checkRuns, h.statuses)
    if (!failingChecks(withoutLedgerJobs(st)).length) {
      if (!wrapUp) continue
      // Green: the wrap-up. The comment-and-checks skips first; the run lists (live runs, dispatches, titles) only once they pass.
      const wrap = (extra: object) => wrapupDecision({ branch: p.head.ref, pr: p.number, issue: issueNum, sha, ...h, prComments: prC, issueComments: issueC, owner, ...extra })
      const first = wrap({})
      if (first.action === 'skip') { if (/wrap-up|run for this PR/.test(first.reason)) log.push(`PR #${p.number}: ${first.reason}`); continue }
      const l = live()
      const d = wrap({ dispatchedTitles: dispatchedAll().map((r) => r.display_title), liveTitles: l.map((r) => r.display_title),
        liveEventTitles: l.filter((r) => r.event !== 'workflow_dispatch').map((r) => r.display_title), targetTitles: [p.number, issueNum].filter((n): n is number => !!n).map(titleOf), runsRead: true,
        otherTitles: openTitles().filter((i) => i.number !== p.number && i.number !== issueNum).map((i) => i.title ?? '') })
      if (d.action === 'wrapup') actions.push({ action: 'wrapup', pr: p.number, sha, attempt: 1 })
      else log.push(`PR #${p.number}: ${d.reason}`)
      continue
    }
    // The comment-only skips (not eligible, head already handled, stopped) come before any run list or log read.
    const cheap = retryDecision({ branch: p.head.ref, head: sha, failedByHead: { [sha]: ['x'] }, owner,
      comments: [...prC.map((c) => ({ ...c, on: 'pr' })), ...issueC.map((c) => ({ ...c, on: 'issue' }))] })
    if (cheap.action === 'skip') { log.push(`PR #${p.number}: ${cheap.reason}`); continue }
    // iOS builds are never retried: skip them before the two run-list calls failedOn makes every pass.
    if (failingChecks(withoutLedgerJobs(st)).every(IOS_CHECK)) { log.push(`PR #${p.number}: red, but only an iOS build failed: no fix run`); continue }
    const cur = failedOn(sha, p.number)
    if (!cur.names.length) { log.push(`PR #${p.number}: red, but no retried check failed (iOS build or an unreadable run): no fix run`); continue }
    // A check that failed only on a rate limit is not a failed try: its failed jobs are rerun. agent-review's log quotes findings, so it is never probed.
    const probed = cur.names.filter((n) => n !== 'agent-review' && cur.runs[n].attempt < 3)
    const limit = probed.filter((n) => limited(cur.runs[n].id))
    const real = cur.names.filter((n) => !limit.includes(n))
    if (limit.length && !real.length) {
      // Rerun after the limit has had time to reset, not at the next pass: both reruns could otherwise be used up inside the limit.
      if (limit.some((n) => Date.now() - cur.runs[n].at < 10 * 60e3)) { log.push(`PR #${p.number}: ${limit.join(', ')} failed on a rate limit under 10 minutes ago: rerun later`); continue }
      for (const n of limit) actions.push({ action: 'rerun', pr: p.number, sha, attempt: 1, run: cur.runs[n].id, wf: n })
      log.push(`PR #${p.number}: ${limit.join(', ')} failed on a GitHub API rate limit: not a failed try, rerun`)
      continue
    }
    const prev = [...prC].filter((c) => isBot(c.user?.login)).map((c) => RETRY_MARKER.exec(String(c.body ?? ''))).filter((m) => m && m[1] === 'retry').map((m) => m![2]).pop()
    const failedByHead = { [sha]: real, ...(prev && prev !== sha ? { [prev]: failedOn(prev, p.number).names } : {}) }
    const d = retryDecision({ branch: p.head.ref, head: sha, failedByHead, owner, first: real[0], runUrl: cur.runs[real[0]].url,
      comments: [...prC.map((c) => ({ ...c, on: 'pr' })), ...issueC.map((c) => ({ ...c, on: 'issue' }))],
      retryRuns: dispatched().filter((r) => runFor(r.display_title, p.number, ['CI retry'])).map((r) => r.created_at) })
    if (d.action === 'skip') { log.push(`PR #${p.number}: ${d.reason}`); continue }
    posts.push({ pr: p.number, body: d.comment })
    if (d.action === 'retry') actions.push({ action: 'retry', pr: p.number, sha, attempt: d.attempt, run: cur.runs[real[0]].id, wf: real[0] })
  }
  return { actions, posts, log }
}

// ---- Close? and stale agent PRs (hourly ledger run). The sweep decides here; backlog-ledger.yml's stale-act job,
// which runs no npm code, dispatches, calls update-branch or closes a superseded agent PR with the App token. ----
/** First line of the coordinator's proof comment on an issue it found done (issue-agent-prompt.md, Coordinator). */
export const PROOF_MARKER = '<!-- agent-proof -->'
/** The agent's proof comment when it is the newest bot comment (the workflow's own result comments aside) and no owner
 * comment came after it (any owner reply counts as an objection: the owner closes or answers), else null. */
export function proofPosted(comments: any[], owner = OWNER) {
  const cs = [...comments].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  const p = cs.filter((c) => isBot(c.user?.login) && !/^Issue agent (result|run ended)/.test(String(c.body ?? ''))).at(-1)
  if (!p || !String(p.body ?? '').startsWith(PROOF_MARKER)) return null
  const at = Date.parse(p.updated_at ?? p.created_at)
  return cs.some((c) => c.user?.login === owner && Date.parse(c.created_at) >= at && !isLocalMarker(c)) ? null : p
}

/** Open issues a merged PR closes (closingIssuesReferences) or names with `Refs #N` / `Closes on proof: #N`, and those
 * whose newest bot comment is a standing proof (proofPosted): exact links only, listed, never closed. */
export function linkedByMergedPrs(openIssues: any[], merged: { number: number; closing?: number[]; body?: string }[], comments: Record<number, any[]> = {}, owner = OWNER) {
  const open = new Map(openIssues.filter((i) => !i.pull_request).map((i) => [i.number, i]))
  const by = new Map<number, { pr: number; how: 'closes' | 'refs' }[]>()
  for (const p of [...merged].sort((a, b) => a.number - b.number)) {
    const how = new Map<number, 'closes' | 'refs'>()
    for (const n of refsOnly(p.body)) how.set(n, 'refs')
    for (const n of p.closing ?? []) how.set(n, 'closes')
    for (const [n, h] of how) if (open.has(n)) by.set(n, [...(by.get(n) ?? []), { pr: p.number, how: h }])
  }
  const proof = new Set([...open.keys()].filter((n) => proofPosted(comments[n] ?? [], owner)))
  return [...new Set([...by.keys(), ...proof])].sort((a, b) => a - b)
    .map((n) => ({ number: n, title: open.get(n).title, prs: by.get(n) ?? [], ...(proof.has(n) ? { proof: true } : {}) }))
}

const SHA = /^[0-9a-f]{40}$/
/**
 * Per-PR record of the sweep's last dispatch, kept in the ledger body: head sha, failure signature, time, action;
 * ran once its run was seen (the run list covers 3 days, the record does not expire), notStarted how many retries
 * of the same head and signature started no run.
 */
export type StaleEntry = { sha: string; sig: string; at: string; action: string; ran?: boolean; notStarted?: number }
export function readStaleMarker(body: string): Record<string, StaleEntry> {
  const o = readJsonMarker('stale-sweep', body)
  if (o == null) return {}
  const out: Record<string, StaleEntry> = {}
  if (o && typeof o === 'object') for (const [k, e] of Object.entries<any>(o))
    if (/^\d+$/.test(k) && SHA.test(String(e?.sha)) && typeof e?.sig === 'string' && Date.parse(e?.at)) {
      out[k] = { sha: e.sha, sig: e.sig, at: e.at, action: String(e.action ?? '') }
      if (typeof e.ran === 'boolean') out[k].ran = e.ran
      if (Number.isInteger(e.notStarted) && e.notStarted > 0) out[k].notStarted = e.notStarted
    }
  return out
}
/** One line, no `<` or `>`, so a check name cannot end the comment. */
export const staleMarker = (entries: Record<string, StaleEntry>) => jsonMarker('stale-sweep', entries)
/** When the last hourly stale pass acted (#1009: the sweep runs every 5 minutes, the stale restarts keep their 3-an-hour cap). A late cron run neither skips an hour nor doubles it. */
/** An absent marker is 0 (due). A future time (clock skew, a bad write) is clamped to `nowMs` and a marker present but unreadable counts as written `nowMs`, both logged: the pass waits one interval and rewrites a good marker, instead of stalling for good or acting every 5 minutes unseen. */
export const readStaleAt = (body: string, nowMs = Date.now()): number => {
  const raw = readJsonMarker('stale-at', body)
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && !Object.keys(raw).length) return 0
  const t = typeof raw === 'string' ? Date.parse(raw) : NaN
  if (!Number.isFinite(t)) { console.warn(`[stale-at] unreadable marker, treated as written now`); return nowMs }
  if (t > nowMs) { console.warn(`[stale-at] marker ${new Date(t).toISOString()} is in the future, clamped to now`); return nowMs }
  return t
}
export const staleAtMarker = (ms: number) => jsonMarker('stale-at', new Date(ms).toISOString())
export const staleDue = (lastMs: number, nowMs: number) => nowMs - lastMs >= 55 * 60e3

const PASS = new Set(['success', 'neutral', 'skipped'])
/** Newest check run per name, then commit statuses: name -> pass, fail or pending. */
export function checkStates(checkRuns: any[] = [], statuses: any[] = []): Record<string, 'pass' | 'fail' | 'pending'> {
  const out: Record<string, 'pass' | 'fail' | 'pending'> = {}
  for (const r of [...checkRuns].sort((a, b) => (a.id ?? 0) - (b.id ?? 0)))
    out[r.name] = r.status !== 'completed' ? 'pending' : PASS.has(r.conclusion) ? 'pass' : 'fail'
  for (const s of statuses) if (!CLAIMED_STATUSES.includes(s.context)) out[s.context] = s.state === 'success' ? 'pass' : s.state === 'pending' ? 'pending' : 'fail'
  return out
}
export const failingChecks = (st: Record<string, string>) => Object.keys(st).filter((k) => st[k] === 'fail').sort()
/** The main ruleset's required checks all pass; with none required, every check passes (no checks at all counts as green). */
export const checksGreen = (st: Record<string, string>, required: string[] = []) =>
  required.length ? required.every((c) => st[c] === 'pass') : Object.values(st).every((v) => v === 'pass')
/** agent-review reviewed it as an agent PR (not the "not an agent PR" pass); non-blocking findings still count, the PR stays a draft. */
const reviewedAsAgentPr = (statuses: any[] = []) => !statuses.some((s) => s.context === 'agent-review' && s.description === 'not an agent PR')
/** agent-review passed as a review on the head and every other check passed (the wrap-up's bar). */
const reviewedGreen = (checkRuns: any[] = [], statuses: any[] = []) => {
  const st = checkStates(checkRuns, statuses)
  return st['agent-review'] === 'pass' && reviewedAsAgentPr(statuses) && checksGreen(st)
}

/**
 * A person touched the PR: a commit by a GitHub user other than the bots and the owner identity the agent commits as
 * (or by an email linked to no account), or a pull_request/push run whose actor (the pusher) is not a bot. The agent's
 * own commits carry the owner's identity, so the pusher is what tells them apart. Returns the reason, else null.
 */
export function humanTouch({ commits = [] as any[], runs = [] as any[], owner = OWNER }) {
  const c = commits.find((x) => !x.author?.login || (!isBot(x.author.login) && x.author.login !== owner))
  if (c) return `a commit by ${quote(c.author?.login ?? c.commit?.author?.name ?? 'someone', 60)}`
  const r = runs.find((x) => /^(pull_request|pull_request_target|push)$/.test(x.event) && x.actor && !isBot(x.actor))
  return r ? `${quote(r.actor, 60)} pushed to it or changed it` : null
}

/** New PR -> the PR it replaced: a bot "Superseded by #N" comment on the old one, or "Supersedes #M" in the new body. */
function predecessors(prs: any[], comments: Record<number, any[]>) {
  const m = new Map<number, number>()
  for (const [n, cs] of Object.entries(comments)) for (const c of cs) {
    const x = isBot(c.user?.login) && /^Superseded by #(\d+)/m.exec(String(c.body ?? ''))
    if (x && +x[1] !== +n) m.set(+x[1], +n)
  }
  for (const p of prs) { const x = supersedes(p); if (x && x !== p.number) m.set(p.number, x) }
  return m
}
/** The PR a body names on its own `Supersedes #M` line, else null. */
const supersedes = (p: { body?: string }) => { const x = /^Supersedes #(\d+)\s*$/m.exec(String(p.body ?? '')); return x ? +x[1] : null }
/** A PR's comments plus its linked issue's. */
const threadComments = (p, comments: Record<number, any[]>) => {
  const issue = linkedIssue({ head: { ref: p.headRef }, body: p.body })
  return [...(comments[p.number] ?? []), ...(issue && issue !== p.number ? comments[issue] ?? [] : [])]
}
/** Dispatched issue-agent runs that work on a PR (issue-agent.yml run-name "<kind> pr-<n> ..."); a wrap-up is told apart. */
const RUN_KINDS = ['Continue', 'CI retry', 'Rework', 'Merge main']
/** A dispatched issue-agent run for PR n: its run-name is "<kind> pr-<n> try <attempt>", or "<kind> pr-<n> <sha>" (issue-agent.yml). */
const runFor = (title: any, n: number, kinds = RUN_KINDS) => kinds.some((k) => String(title ?? '').startsWith(`${k} pr-${n} `))
/** An issue-agent run of `kind` created after `since` and not cancelled (the dispatch reached the agent). A run whose waiting continue job was replaced by a newer decision (the 5-minute window group, #980) also ends cancelled: the sweep then retries that dispatch once, and lists it as not started if it is cancelled again. */
const ranSince = (p, kind: string, since: string) =>
  (p.runs ?? []).some((r) => runFor(r.title, p.number, [kind]) && ms(r.created_at) > ms(since) && r.conclusion !== 'cancelled')
/** The run kind a dispatch starts: a restart continues; a rework, or an update that fell back to one, reworks. */
const runKind = (action: string) => (action === 'restart' ? 'Continue' : 'Rework')

const ms = (s: any) => Date.parse(s) || 0

/** One stale-act line per action: "<action> <pr> <sha> <n>", n the run's attempt, or for supersede the new PR. */
export const staleActionLines = (actions: { action: string; pr: number; sha: string; attempt: number; run?: number; wf?: string }[]) =>
  actions.map((a) => `${a.action} ${a.pr} ${a.sha} ${a.attempt}${a.run ? ` ${a.run} ${a.wf ?? ''}`.trimEnd() : ''}`).join('\n')

/**
 * prs: every open PR {number,title,body,created_at,draft,state,agent,headSha,headRef,conflict (true, false, or null
 * while GitHub computes it),behindBy,green,failing,commits,runs,continues,reworks}; runs are {event,actor,status,conclusion,
 * created_at,updated_at} for the PR's branch and its issue-agent dispatches. Rules: merged or closed -> skipped; human
 * touch -> listed; active in the last 24h, a run in progress or an open owner question -> nothing; conflict -> rework on
 * fresh main; behind main at the head of the owner's queue (oldest non-draft PR with green required checks) ->
 * update-branch; green with nothing failing -> nothing (it waits on the merge); else restart. The same head and signature as the last dispatch (or as the PR it replaced) -> no
 * dispatch, listed under Waiting on you, once that dispatch's run exists (a run titled "<kind> pr-<n> " after it, not
 * cancelled; recorded as ran so it holds after the run list window); with no run it is dispatched once more, then
 * listed as "dispatch did not start". An owner /agent since that dispatch or a new head clears it. An agent PR whose body has a
 * `Supersedes #M` line closes M (supersede) when M is an open agent PR this sweep sent to rework, its Rework run ran
 * after that, the new PR was opened after that and works on M's issue, no owner /agent came since, and no person
 * touched M.
 * act=false plans nothing new.
 */
export function planStale({ prs, marker = {} as Record<string, StaleEntry>, comments = {} as Record<number, any[]>, waiting = new Set<number>(), now = Date.now(), owner = OWNER, act = true, max = Infinity }) {
  const live: any[] = prs.filter((p) => /^open$/i.test(String(p.state ?? 'open')))
  const queueHead = [...live].filter((p) => !p.draft && p.green).sort((a, b) => ms(a.created_at) - ms(b.created_at))[0]?.number
  const pred = predecessors(live, comments)
  const actions: { action: 'restart' | 'rework' | 'update' | 'supersede'; pr: number; sha: string; attempt: number }[] = []
  const acted: { number: number; title: string; action: string; sig: string }[] = []
  /** Restarts past `max`: left for the next sweep so a bulk restart cannot drain the API budget (#980). */
  const deferred: { number: number; title: string; action: string; sig: string }[] = []
  const waits: { number: number; title: string; pr: true; since: string; question: null; needsFounder: false; note: string }[] = []
  const open = new Set(live.map((p) => String(p.number)))
  const next: Record<string, StaleEntry> = Object.fromEntries(Object.entries(marker).filter(([k, e]) => open.has(k) || now - ms(e.at) < 30 * DAY))
  const byNum = new Map(live.map((p) => [p.number, p]))
  // Once a dispatch's run is seen it stays recorded (saved only with act), so the stop outlives the 3-day run list.
  for (const p of live) {
    const k = String(p.number), e = next[k]
    if (e && !e.ran && ranSince(p, runKind(e.action), e.at)) next[k] = { ...e, ran: true }
  }
  const replaced = new Map<number, number>()
  for (const p of live) {
    // Only the body line, never a "Superseded by" comment: the rework run must have opened p for o's own issue.
    const o = byNum.get(supersedes(p)), m = o && marker[String(o.number)]
    if (!p.agent || !o?.agent || o.unread || o.number === p.number || !m || !/^(rework|update)$/.test(m.action)) continue
    if (!(next[String(o.number)]?.ran || ranSince(o, 'Rework', m.at)) || ms(p.created_at) <= ms(m.at)) continue
    const issue = linkedIssue({ head: { ref: o.headRef }, body: o.body })
    if (!issue || linkedIssue({ head: { ref: p.headRef }, body: p.body }) !== issue) continue
    if (ownerAgents(threadComments(o, comments), owner).some((c) => ms(c.created_at) > ms(m.at))) continue
    if (!humanTouch({ commits: o.commits, runs: o.runs, owner })) replaced.set(o.number, p.number)
  }
  for (const p of live) {
    if (replaced.has(p.number)) {
      if (act) { actions.push({ action: 'supersede', pr: p.number, sha: p.headSha, attempt: replaced.get(p.number) }); acted.push({ number: p.number, title: p.title, action: 'supersede', sig: `superseded by #${replaced.get(p.number)}` }) }
      continue
    }
    const d = staleOne(p, { queueHead, pred, marker, own: next[String(p.number)], comments, waiting, now, owner })
    if (!d) continue
    if ('note' in d) { waits.push({ number: p.number, title: p.title, pr: true, since: d.since, question: null, needsFounder: false, note: d.note }); continue }
    if (!act || p.unread) continue
    if (actions.filter((a) => a.action !== 'supersede').length >= max) { deferred.push({ number: p.number, title: p.title, action: d.action, sig: d.sig }); continue }
    // An update's attempt is the rework it falls back to when update-branch fails.
    actions.push({ action: d.action, pr: p.number, sha: p.headSha, attempt: Math.min(99, (d.action === 'restart' ? p.continues ?? 0 : p.reworks ?? 0) + 1) })
    acted.push({ number: p.number, title: p.title, action: d.action, sig: d.sig })
    next[String(p.number)] = { sha: p.headSha, sig: d.sig, at: new Date(now).toISOString(), action: d.action, ...(d.notStarted ? { notStarted: d.notStarted } : {}) }
  }
  return { actions, acted, deferred, waiting: waits, marker: act ? next : marker }
}

/** One open PR: null (leave it), a note for Waiting on you, or the action with its failure signature. */
function staleOne(p, { queueHead, pred, marker, own, comments, waiting, now, owner }): null | { note: string; since: string } | { action: 'restart' | 'rework' | 'update'; sig: string; notStarted: number } {
  if (!p.agent || waiting.has(p.number)) return null
  const issue = linkedIssue({ head: { ref: p.headRef }, body: p.body })
  if (issue && waiting.has(issue)) return null
  // No runs were read for it this sweep (batch window), so its idle time, "no progress" and "dispatch did not start" cannot be judged.
  if (p.unread) return null
  const cs = threadComments(p, comments)
  const runs = p.runs ?? []
  if (runs.some((r) => r.status && r.status !== 'completed')) return null
  const last = Math.max(ms(p.created_at), ...(p.commits ?? []).map((c) => ms(c.commit?.committer?.date ?? c.commit?.author?.date)),
    ...cs.filter((c) => !String(c.body ?? '').includes(MERGE_MARKER)).map((c) => ms(c.updated_at ?? c.created_at)), ...runs.map((r) => ms(r.updated_at ?? r.created_at)))
  if (now - last < DAY) return null
  const since = new Date(last).toISOString()
  const human = humanTouch({ commits: p.commits, runs, owner })
  if (human) return { note: `stale, left alone: ${human}`, since }
  if (typeof p.conflict !== 'boolean' || p.green == null) return null
  const behindHead = !p.conflict && p.behindBy > 0 && p.number === queueHead
  const sig = p.conflict ? 'conflict' : behindHead ? 'behind main' : p.failing?.length ? `failing: ${p.failing.join(', ')}` : 'no failure, no activity'
  // Green with nothing failing is waiting on the owner's merge (listed under Merge next): no paid restart.
  if (sig === 'no failure, no activity' && p.green) return null
  const agentSince = Math.max(0, ...ownerAgents(cs, owner).map((c) => ms(c.created_at)))
  const same = !!own && own.sha === p.headSha && own.sig === sig && agentSince <= ms(own.at)
  if (same && own.ran)
    return { note: `no progress since the automatic ${own.action} on ${own.at.slice(0, 10)}: same head ${p.headSha.slice(0, 7)}, ${sig}`, since }
  // A dispatch that started no run (cancelled, failed, or an update that left the head as it was) is retried once.
  if (same && (own.notStarted ?? 0) >= 1)
    return { note: `dispatch did not start: the automatic ${own.action} on ${own.at.slice(0, 10)} was retried and no run came; same head ${p.headSha.slice(0, 7)}, ${sig}`, since }
  const old = pred.get(p.number), prev = old ? marker[String(old)] : undefined
  if (prev && prev.sig === sig && agentSince <= ms(prev.at)) return { note: `the fresh start hit the same ${sig} as #${old}, the PR it replaced`, since }
  return { action: p.conflict ? 'rework' : behindHead ? 'update' : 'restart', sig, notStarted: same ? (own.notStarted ?? 0) + 1 : 0 }
}

const tryGh = <T,>(f: () => T, fallback: T): T => { try { return f() } catch (e) { if (isLimitError(e)) throw e; console.error(`gh: ${String((e as Error)?.message).split('\n')[0]}`); return fallback } }
/** A commit's check runs and commit statuses, or null when GitHub could not be read. */
const headChecks = (sha: string): { checkRuns: any[]; statuses: any[] } | null => tryGh(() => ({
  checkRuns: gh(`repos/${REPO}/commits/${sha}/check-runs?per_page=100`).flatMap((x) => x.check_runs ?? []),
  statuses: ghOne(`repos/${REPO}/commits/${sha}/status`).statuses ?? [] }), null)
/** A commit's check states (checkStates), or null when GitHub could not be read. */
const headStates = (sha: string) => { const h = headChecks(sha); return h && checkStates(h.checkRuns, h.statuses) }
/** The issue-agent runs created in the last 3 days, any state (one paginated list). */
const recentAgentRuns = () => {
  const day3 = new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10)
  return tryGh(() => gh(`repos/${REPO}/actions/workflows/issue-agent.yml/runs?created=${encodeURIComponent(`>=${day3}`)}&per_page=100`), []).flatMap((p) => p.workflow_runs ?? [])
}
/** The issue-agent runs that have not finished (every unfinished run state). */
export const liveAgentRuns = () => ['queued', 'in_progress', 'waiting', 'pending', 'requested'].flatMap((st) =>
  gh(`repos/${REPO}/actions/workflows/issue-agent.yml/runs?status=${st}&per_page=100`).flatMap((p) => p.workflow_runs ?? []))

/** Facts planStale needs for every open PR; full detail (commits, runs, mergeability) only for agent PRs. */
export function staleFacts(openPrs: any[], states: Record<string, Record<string, string> | null>, toRead: Set<number> = new Set(openPrs.map((p) => p.number)), readDone: number[] = [], prFactsByNumber: Map<number, ReturnType<typeof fromNode>> | null = null,
  /** The two lists read from GitHub when absent: the required check names and the issue-agent runs of the last 3 days (a test passes them in). */
  lists: { required?: string[]; agentRuns?: any[] } = {}) {
  const required = lists.required ?? tryGh(() => gh(`repos/${REPO}/rules/branches/main`), [])
    .filter((r) => r.type === 'required_status_checks').flatMap((r) => (r.parameters?.required_status_checks ?? []).map((c) => c.context))
  const agentRuns = lists.agentRuns ?? recentAgentRuns()
  const run = (r) => ({ event: r.event, actor: r.actor?.login, status: r.status, conclusion: r.conclusion, title: r.display_title, created_at: r.created_at, updated_at: r.updated_at })
  return openPrs.map((p) => {
    const agent = isBot(p.user?.login) && isAgentPr(p)
    const base = { number: p.number, title: p.title, body: p.body, created_at: p.created_at, draft: !!p.draft, state: p.state, agent, headSha: p.head?.sha, headRef: p.head?.ref }
    if (p.draft && !agent) return base
    const st = states[p.head.sha]
    const row = { ...base, green: st ? checksGreen(withoutLedgerJobs(st), required) : null, failing: st ? failingChecks(withoutLedgerJobs(st)) : [] }
    if (!agent) return row
    const g = prFactsByNumber?.get(p.number)
    // A PR the batch left out (unchanged since the last read, over the per-sweep read cap, or past the call cap) keeps its checks and, from the one GraphQL read, its commits and mergeability, so its notes stay and a supersede check never sees an empty list; planStale plans no action for it (`unread`: no runs were read).
    if (!toRead.has(p.number) || overCap()) return { ...row, unread: true, ...(g ? { commits: g.commits, conflict: typeof g.mergeable === 'boolean' ? !g.mergeable : null, behindBy: 0 } : {}) }
    readDone.push(p.number)
    const full = g ? { merged: g.merged, state: g.state, mergeable: g.mergeable } : tryGh(() => ghOne(`repos/${REPO}/pulls/${p.number}`), {} as any)
    const titled = (kind: string) => agentRuns.filter((r) => runFor(r.display_title, p.number, [kind]))
    const runs = [...tryGh(() => gh(`repos/${REPO}/actions/runs?branch=${encodeURIComponent(p.head.ref)}&per_page=100`), []).flatMap((x) => x.workflow_runs ?? []),
      ...agentRuns.filter((r) => runFor(r.display_title, p.number))].map(run)
    return {
      ...row,
      state: full.merged ? 'merged' : full.state ?? p.state,
      conflict: typeof full.mergeable === 'boolean' ? !full.mergeable : null,
      behindBy: tryGh(() => ghOne(`repos/${REPO}/compare/${encodeURIComponent(p.base?.ref ?? 'main')}...${p.head.sha}`).behind_by ?? 0, 0),
      commits: g ? g.commits : tryGh(() => gh(`repos/${REPO}/pulls/${p.number}/commits?per_page=100`), []),
      runs, continues: titled('Continue').length, reworks: titled('Rework').length,
    }
  })
}

const graphql = (query: string) => withBackoff(() => {
  countCall()
  const [owner, name] = REPO.split('/')
  return JSON.parse(ghExec(['api', 'graphql', '-f', `query=${query}`, '-F', `o=${owner}`, '-F', `n=${name}`]))
})
/** Head, mergeability, commits and every check of all open PRs in one call per 25 PRs; null when it could not be read (callers fall back to REST). */
const prFacts = (numbers: number[]) => tryGh(() => readPrFacts(numbers, graphql), null)

/** closingIssuesReferences of the 100 most recently updated merged (or open) PRs (GraphQL only): GitHub's own reading of the closing keywords. */
function closingRefs(states: 'MERGED' | 'OPEN' = 'MERGED'): Map<number, number[]> {
  const q = `query($o:String!,$n:String!){repository(owner:$o,name:$n){pullRequests(states:${states},first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number closingIssuesReferences(first:25){nodes{number}}}}}}`
  const out = tryGh(() => graphql(q), null)
  const nodes = out?.data?.repository?.pullRequests?.nodes ?? []
  return new Map<number, number[]>(nodes.map((p) => [p.number, (p.closingIssuesReferences?.nodes ?? []).map((i) => i.number)]))
}

/** Conditional reads (#980): with OSBORN_ETAG_DIR set, an unchanged list or object answers 304 and costs no rate limit. */
const etags = fileStore(process.env.OSBORN_ETAG_DIR)
let notModified = 0
const notModifiedCount = () => notModified
const conditional = (path: string) => withBackoff(() => {
  const r = etagGet(path, etags, ghExec)
  if (r.cached) notModified++; else countCall()
  return JSON.parse(r.body)
})
/** Whether a first page may be cut: a bare list of a full page, or a wrapped list (`{workflow_runs}`, `{check_runs}`) that is a full page or shorter than its `total_count`. */
const hasMorePages = (first: any) => Array.isArray(first) ? first.length >= 100
  : Object.values(first ?? {}).some((v) => Array.isArray(v) && (v.length >= 100 || (typeof first.total_count === 'number' && v.length < first.total_count)))
/** A list: one conditional page when the list fits in it (a longer one is paginated, uncached: its later pages are not covered by the first page's etag). */
export const gh = (path) => {
  if (etags) { const first = conditional(path); if (!hasMorePages(first)) return Array.isArray(first) ? first : [first] }
  return withBackoff(() => {
    countCall()
    const out = ghExec(['api', '--paginate', '--slurp', path])
    const pages = JSON.parse(out)
    countCall(Math.max(0, pages.length - 1))
    return pages.flat()
  })
}
/** One page, for single-object endpoints that paginate a list inside (compare, a pull). */
export const ghOne = (path) => etags ? conditional(path) : withBackoff(() => (countCall(), JSON.parse(ghExec(['api', path]))))
/** One POST/PATCH; the JSON body goes on stdin, never on the command line. */
export const ghSend = (method: string, path: string, body: object) => withBackoff(() => (countCall(),
  JSON.parse(execFileSync('gh', ['api', '-X', method, path, '--input', '-'], { input: JSON.stringify(body), encoding: 'utf8', maxBuffer: 1 << 26 }))))

const isMain = process.argv[1] === fileURLToPath(import.meta.url)
/** The open issues, open PRs and newest 100 closed PRs every run reads. */
const readLists = () => ({ items: gh(`repos/${REPO}/issues?state=open&per_page=100`) as any[], openPrs: gh(`repos/${REPO}/pulls?state=open&per_page=100`) as any[], closedPrs: () => gh(`repos/${REPO}/pulls?state=closed&per_page=100`) as any[] })
/** A decision that hit a rate limit (after waiting for the reset) answers "limited <reset time>": never "stop", so no stop notice is posted and no try is spent. */
const decide = (f: (argv: string[]) => string, argv: string[]) => { try { return f(argv) } catch (e) { if (isLimitError(e)) return `limited ${e instanceof RateLimitError ? new Date(e.resetAt).toISOString() : 'at an unknown time'}`; throw e } }
if (isMain && process.argv.includes('--continue')) console.log(decide(continueCli, process.argv))
else if (isMain && process.argv.includes('--wrapup')) console.log(decide(wrapupCli, process.argv))
else if (isMain) try {
  const budget = readBudget()
  // A low installation budget pauses every acting pass (the CI-only pass below, the stale and CI passes of a full one).
  const paused = !!budget && lowBudget(budget)
  // Almost no budget left: skip the whole pass (a read now would only fail and burn what the running workers need).
  if (budget && floorBudget(budget) && process.argv.includes('--ledger')) { console.log(`${budgetLine(budget, true)}; the ledger pass is skipped until then.`); process.exit(0) }
  const config = readConfig()
  const { items, openPrs, closedPrs } = readLists()
  const issues = items.filter((i) => !i.pull_request)
  // #1009: the sweep runs every 5 minutes. Only the pass 55 minutes after the last (the `stale-at` marker) or one run by hand (OSBORN_STALE_NOW=on) does the rest (the ledger rewrite, the stale restarts, the merge loop: 3 restarts per pass, 3 an hour by #980); the other passes make only the CI decisions, decided here so they skip the closed-PR and branch reads.
  const selfEarly = process.argv.includes('--ledger') ? findLedger(issues) : null
  const staleAt = readStaleAt(selfEarly?.body)
  const staleAct = process.argv.includes('--act') && (process.env.OSBORN_STALE_NOW === 'on' || staleDue(staleAt, Date.now()))
  // With the merge-main mode applied a not-due pass is full only when the merge loop has a target (below).
  const mergeMode = hasMergeMainMode()
  const dueNow = () => staleAct || process.env.GITHUB_EVENT_NAME !== 'schedule'
  const quick = process.argv.includes('--act') && process.argv.includes('--write') && !staleAct && !!selfEarly
  // A not-due pass still acts for the merge loop, but only when it has a target: an agent PR in conflict, or one adding a migration, at a head not yet sent or renumbered (one GraphQL read of the open PRs' facts).
  const earlyFacts = quick && mergeMode && !paused ? prFacts(openPrs.map((p) => p.number)) : null
  const loopTarget = (() => {
    if (!earlyFacts) return false
    const m = readMergeMainMarker(selfEarly?.body)
    // The same PRs the loop acts on (a bot's agent PR), and a migration PR only until a pass has read it at this head: with no clash nothing is ever recorded for it.
    const seenEarly = readSeen(selfEarly?.body)
    return openPrs.some((p) => { const g = earlyFacts.get(p.number); return isBot(p.user?.login) && isAgentPr(p) && !!g && g.headSha === p.head?.sha && (g.mergeable === false && m.sent[p.number] !== p.head?.sha || addedMigrations(g.files ?? []).length > 0 && m.renumbered[p.number] !== p.head?.sha && seenEarly[p.number]?.sha !== p.head?.sha) })
  })()
  const ciOnly = quick && !loopTarget
  // A low budget pauses the CI decisions as it pauses the stale pass: a CI-only pass then reads and dispatches nothing more.
  if (ciOnly && paused) {
    if (process.env.STALE_ACTIONS) writeFileSync(process.env.STALE_ACTIONS, '')
    console.log(`${budgetLine(budget)}; the CI-only pass is paused until then.`)
    process.exit(0)
  }
  // Read once, and not at all on a CI-only pass (#1009): that pass looks only at its own red PRs.
  const closed = ciOnly ? [] : closedPrs()
  const prs = closed.filter((p) => p.merged_at)
  // A branch whose PR is closed or merged is no longer a claim (the repo does not delete branches on merge); sweep() applies it.
  const closedRefs = closed.map((p) => p.head?.ref)
  const branches = ciOnly ? [] : gh(`repos/${REPO}/branches?per_page=100`).map((b) => b.name)
  const ledgerMode = process.argv.includes('--ledger')
  let comments = {}
  // The ledger reads every open issue's and PR's comments (questions, Not done lists) in one paginated call since the
  // oldest open item or PR merged inside the leftovers window (its hand-off comments feed the leftovers); the sweep only claimed issues', one call each. A CI-only pass reads only its red PRs' own (ciComments).
  // Leftovers of a merged PR with no linked issue are listed for this long after its merge.
  const orphanSince = new Date(Date.now() - LEFTOVER_DAYS * DAY).toISOString()
  if (ledgerMode) {
    const oldest = [...items, ...prs.filter((p) => p.merged_at >= orphanSince)].map((i) => i.created_at).filter(Boolean).sort()[0]
    if (oldest && !ciOnly) comments = groupComments(gh(`repos/${REPO}/issues/comments?since=${encodeURIComponent(oldest)}&per_page=100`))
  } else for (const i of issues.filter((x) => x.comments && claimed(x)))
    comments[i.number] = gh(`repos/${REPO}/issues/${i.number}/comments?per_page=100`)
  if (!ledgerMode) {
    const r = sweep({ issues, prs, openPrs, branches, closedRefs, comments, config })
    console.log(process.argv.includes('--json') ? JSON.stringify(r, null, 2) : render(r))
  } else {
    const self = selfEarly
    const mmMarker = readMergeMainMarker(self?.body)
    const skip = self ? [self.number] : []
    const r = ciOnly ? null : sweep({ issues: issues.filter((i) => !skip.includes(i.number)), prs, openPrs, branches, closedRefs, comments, config })
    // One read of each head's checks feeds the merge order and the stale sweep; unreadable (null) is not green.
    const checks: Record<string, Record<string, string> | null> = {}
    // One GraphQL call per 25 open PRs gives every head's checks, plus the mergeability and commits the stale pass reads; a PR it missed falls back to REST.
    const facts = earlyFacts ?? prFacts(openPrs.map((p) => p.number))
    // The raw checks of each head, read once: the ledger's states and the CI pass (#1009) share them.
    const rawChecks: Record<string, { checkRuns: any[]; statuses: any[] } | null> = {}
    for (const p of openPrs) {
      const g = facts?.get(p.number), sha = p.head?.sha
      rawChecks[sha] = g && g.headSha === sha ? g : headChecks(sha)
      checks[sha] = rawChecks[sha] && checkStates(rawChecks[sha]!.checkRuns, rawChecks[sha]!.statuses)
    }
    // CI retry and wrap-up (#1009): the decisions agent-ci-retry.yml made per finished check, from the same snapshot. Acts only with --act, like the stale pass.
    const lazy = <T,>(f: () => T) => { let v: T | undefined, done = false; return () => (done ? v! : ((done = true), (v = f()))) }
    // A CI-only pass skipped the repo-wide comment read: it reads only each red or review-green same-repo PR's comments and its auto/<n>-* issue's, as conditional reads (an unchanged list answers 304, no rate limit).
    const ciComments = (taken: Set<number>) => {
      for (const p of openPrs) {
        if (taken.has(p.number) || !sameRepo(p) || !checks[p.head?.sha] || !(failingChecks(withoutLedgerJobs(checks[p.head?.sha]!)).length || reviewedGreen(rawChecks[p.head?.sha]!.checkRuns, rawChecks[p.head?.sha]!.statuses))) continue
        const issueNum = branchIssue(p.head?.ref ?? '')
        for (const n of [p.number, issueNum].filter((x): x is number => !!x && !(x in comments))) comments[n] = gh(`repos/${REPO}/issues/${n}/comments?per_page=100`)
      }
    }
    // The ready flip runs in this five-minute pass, not the hourly one (owner decision, 2026-12-08): a PR that goes
    // green should not wait up to an hour to leave draft. planReady is idempotent -- a PR already out of draft is
    // filtered by `p.draft` -- so repeating it every five minutes flips each head exactly once.
    const readyPass = (): { pr: number; sha: string }[] =>
      !process.argv.includes('--act') || paused ? [] : planReady(openPrs.filter((p) => p.draft).map((p) => ({
        number: p.number, draft: true, agent: isBot(p.user?.login) && isAgentPr(p), sameRepo: sameRepo(p), baseRef: p.base?.ref,
        headSha: p.head?.sha, conflict: byPr.get(p.number)?.conflict ?? null,
        behindBy: byPr.get(p.number) && !byPr.get(p.number).unread ? byPr.get(p.number).behindBy ?? -1 : -1,
        checkRuns: facts?.get(p.number)?.checkRuns ?? [], statuses: facts?.get(p.number)?.statuses ?? [],
      })))
    // Only with --act: the markers hide a head from a second pass.
    const ciPass = (taken: Set<number>): ReturnType<typeof planCi> | null => {
      if (!(process.argv.includes('--act'))) return null
      try {
        if (ciOnly) ciComments(taken)
        // Only PRs planCi can act on: same repo, an auto/* branch or an owner /agent comment.
        const eligible = openPrs.filter((p) => !taken.has(p.number) && sameRepo(p) && agentWorked(p.head?.ref, ownerAgents(comments[p.number] ?? [], OWNER).length > 0))
        return planCi({ openPrs: eligible, comments, owner: OWNER,
          checks: Object.fromEntries(eligible.map((p) => [p.head?.sha, rawChecks[p.head?.sha]])),
          dispatched: lazy(dispatchedPage), dispatchedAll: lazy(dispatchedRuns), failedOn: failedChecksOn, live: lazy(liveAgentRuns), titleOf: (n) => ghOne(`repos/${REPO}/issues/${n}`).title, openTitles: () => [...items, ...openPrs] })
      } catch (e) { console.log(`CI retry pass skipped: ${String((e as Error)?.message).split('\n')[0].slice(0, 160)}`); return null }
    }
    // The marker comments go first: a dispatch is never unrecorded, and a refused comment dispatches nothing for that PR.
    const writeCi = (ci: ReturnType<typeof planCi> | null) => {
      const posted = new Set<number>()
      for (const c of ci?.posts ?? []) try { ghSend('POST', `repos/${REPO}/issues/${c.pr}/comments`, { body: c.body }); posted.add(c.pr) } catch (e) { console.log(`PR #${c.pr}: CI retry comment not written (${(e as Error).message.split('\n')[0].slice(0, 120)})`); if (isLimitError(e)) break }
      return (ci?.actions ?? []).filter((a) => a.action !== 'retry' || posted.has(a.pr))
    }
    if (ciOnly) {
      const ci = ciPass(new Set())
      for (const line of ci?.log ?? []) console.log(line)
      const ciActions = writeCi(ci)
      if (process.env.STALE_ACTIONS) writeFileSync(process.env.STALE_ACTIONS, staleActionLines(ciActions))
      console.log(`CI-only pass: ${ciActions.length} action(s); ${batchLine({ read: 0, skipped: 0, deferred: 0, calls: callsSpent(), notModified: notModifiedCount() })}`)
      process.exit(0)
    }
    const docs = (() => { try { return readdirSync(new URL('../docs/design/', import.meta.url)).filter((f) => f.endsWith('.md')) } catch { return [] } })().map((f) => readFileSync(new URL(`../docs/design/${f}`, import.meta.url), 'utf8'))
    // The files each open PR changes: shared files order PRs, added migrations are checked for number clashes.
    // From the GraphQL read; REST (one call of up to 100 files, skipped past the call cap or a low budget) when it missed the PR, listed
    // more than 100 files (the first 100 only), or a migration was renamed (only REST names the old path). Unread: absent, never empty.
    const files: Record<number, PrFile[]> = {}
    for (const p of openPrs) if (sameRepo(p)) {
      const g = facts?.get(p.number)?.files
      if (g && !g.some((f) => f.status === 'renamed' && f.path.startsWith(MIGRATION_DIR))) files[p.number] = g
      else if (!paused && !overCap()) { const rest = tryGh(() => restFiles(gh(`repos/${REPO}/pulls/${p.number}/files?per_page=100`)), null); if (rest) files[p.number] = rest }
    }
    const paths = Object.fromEntries(Object.entries(files).map(([n, fs]) => [n, fs.map((f) => f.path)]))
    const created = Object.fromEntries(openPrs.map((p) => [p.number, p.created_at]))
    const conflicts = new Set<number>(openPrs.filter((p) => facts?.get(p.number)?.mergeable === false).map((p) => p.number))
    const l: any = ledger({ items, openPrs, mergedPrs: prs, comments, checks, closing: closingRefs('OPEN'), skip, decided: decidedByDocs(docs), files: paths, closedNums: closed.map((p) => p.number), after: orderAfter(paths, created), conflicts, orphanSince })
    const closing = closingRefs()
    l.close = linkedByMergedPrs(items.filter((i) => !skip.includes(i.number)), prs.map((p) => ({ number: p.number, body: p.body, closing: closing.get(p.number) ?? [] })), comments)
    l.mergeNow = mergeNow(l.order)
    l.closeNow = closeNow(l.close, l.leftovers, l.order)
    // --act only on the scheduled or manual run; a merge-triggered run keeps the marker and dispatches nothing.
    // A low installation budget pauses the stale-PR pass: no facts are read (about 4 calls per PR) and nothing is dispatched; the marker is kept.
    const act = process.argv.includes('--act') && !paused
    const seen = readSeen(self?.body)
    const agentPrs = openPrs.filter((p) => isBot(p.user?.login) && isAgentPr(p))
    // A pass before the hourly stale pass is due reads in full only what the merge loop needs (loopRead: PRs the loop has not yet sent, renumbered or left to a person at their head); with no target the pass ended early above, after the open PRs and their facts.
    const plan = planReads({ prs: agentPrs.map((p) => ({ number: p.number, headSha: p.head?.sha, updated_at: p.updated_at })), seen, maxReads: dueNow() ? undefined : 0 })
    const readDone: number[] = []
    const agentRuns = paused ? [] : recentAgentRuns()
    // A conflicting agent PR not yet sent at its head is always read in full: the loop's human-touch check needs its runs, which an unread PR lacks.
    const live = agentRuns.filter((x) => x.status !== 'completed')
    const titleOf = new Map<number, string>(items.map((i) => [i.number, i.title]))
    const liveRun = (p) => {
      const issue = linkedIssue(p)
      return agentRunLive({ pr: p.number, issue, liveTitles: live.map((x) => x.display_title), liveEventTitles: live.filter((x) => x.event !== 'workflow_dispatch').map((x) => x.display_title),
        targetTitles: [p.title, issue ? titleOf.get(issue) ?? '' : ''], runsRead: agentRuns.length > 0,
        otherTitles: [...items, ...openPrs].filter((i) => i.number !== p.number && i.number !== issue).map((i) => i.title ?? ''), comments: threadComments({ ...p, headRef: p.head?.ref }, comments) })
    }
    // Every open PR's added migrations decide the taken numbers; main's own are read only when some PR adds one.
    const loopAct = act && mergeMode
    const order = l.order.map((e) => e.number)
    const added = Object.fromEntries(Object.entries(files).map(([n, fs]) => [n, addedMigrations(fs)]).filter(([, fs]) => (fs as string[]).length)) as Record<number, string[]>
    const mainNumbers = loopAct && Object.keys(added).length ? tryGh(() => ghOne(`repos/${REPO}/contents/${MIGRATION_DIR}`), [] as any[]).map((f: any) => +String(f.name).split('_')[0]).filter(Number.isInteger) : []
    const clashes = loopAct ? migrationClashes({ files: added, mainNumbers, order }) : []
    const clash = new Set(clashes.map((c) => c.pr))
    // A PR whose issue-agent run is live is left out: the loop sends it nothing, so reading it would repeat every pass.
    // A PR that adds a migration is read too: a clash is renumbered on a PR that does not conflict, and its runs decide the human-touch check.
    // A dispatch recorded at this head whose run never started (no non-cancelled "Merge main pr-<n> <sha>" run in the last 3 days) is read again so the loop can send it once more (dispatchLost).
    const started = (p) => agentRuns.some((x) => x.display_title === `Merge main pr-${p.number} ${p.head?.sha}` && x.conclusion !== 'cancelled')
    const lost = (p, m: Record<string, string>) => m[p.number] === p.head?.sha && !started(p) && mmMarker.retried[p.number] !== p.head?.sha
    const loopRead = loopAct ? agentPrs.filter((p) => (conflicts.has(p.number) && (mmMarker.sent[p.number] !== p.head?.sha || lost(p, mmMarker.sent)) || clash.has(p.number) && (mmMarker.renumbered[p.number] !== p.head?.sha || lost(p, mmMarker.renumbered))) && !liveRun(p)).map((p) => p.number) : []
    const sf = paused ? [] : staleFacts(openPrs, checks, new Set([...plan.read, ...loopRead]), readDone, facts, { agentRuns })
    const s = paused
      ? { actions: [], acted: [], deferred: [], waiting: [], marker: readStaleMarker(self?.body) }
      : planStale({ prs: sf, marker: readStaleMarker(self?.body), comments, waiting: new Set([...l.waiting, ...l.notices].map((w) => w.number).concat(l.retired)), act: staleAct, max: MAX_STALE_DISPATCH })
    l.budget = budgetLine(budget, paused)
    l.batch = batchLine({ read: readDone.length, skipped: plan.skipped.length, deferred: plan.deferred.length + plan.read.length - readDone.filter((n) => plan.read.includes(n)).length, calls: callsSpent(), notModified: notModifiedCount() })
    l.seenMarker = seenMarker(paused ? seen : recordSeen({ prs: agentPrs.map((p) => ({ number: p.number, headSha: p.head?.sha, updated_at: p.updated_at })), read: readDone, seen }))
    // The merge loop (#999): merge-main into a conflicting agent PR and migration renumbers; the owner still merges. Its
    // actions need issue-agent.yml's merge-main mode, so they are planned only while the
    // checked-out issue-agent.yml lists that mode (a dispatch of an unknown mode is a 422 and the head would be recorded as
    // sent). One dispatch per PR per pass: a PR the stale pass acts on gets neither.
    const byPr = new Map<number, any>(sf.map((x) => [x.number, x]))
    // An unread PR (past the read cap) has commits but no runs, so a person's change would not show: it counts as touched.
    // Its real head still counts for the hold on a live run; nothing is recorded or targeted for it (`unread`), so the next pass tries it again.
    const unreadPr = (p) => !byPr.has(p.number) || !!byPr.get(p.number)?.unread
    const loopPrs = agentPrs.map((p) => ({ number: p.number, agent: true, headSha: p.head?.sha, unread: unreadPr(p), live: loopAct && liveRun(p), started: loopAct ? started(p) : undefined, human: loopAct && (unreadPr(p) || !!humanTouch({ commits: byPr.get(p.number)?.commits, runs: byPr.get(p.number)?.runs })),
      conflict: conflicts.has(p.number) ? true : typeof facts?.get(p.number)?.mergeable === 'boolean' ? false : byPr.get(p.number)?.conflict ?? null }))
    const taken = new Set<number>(s.actions.map((a) => a.pr))
    const mergeMain = planMergeMain({ prs: loopPrs, order, marker: mmMarker, skip: taken, act: loopAct })
    for (const a of mergeMain.actions) taken.add(a.pr)
    // A conflicting PR left to a person gets a ledger row with the reason, as a stale stop does, unless already listed.
    const listed = new Set<number>([...l.waiting, ...l.notices, ...s.waiting].map((w) => w.number))
    for (const n of mergeMain.frozen) if (!listed.has(n)) { const p = agentPrs.find((x) => x.number === n); s.waiting.push({ number: n, title: p?.title ?? '', pr: true, since: p?.updated_at ?? new Date().toISOString(), question: null, needsFounder: false, note: FROZEN_NOTE }) }
    const renumber = planRenumber({ clashes, prs: loopPrs, marker: mergeMain.marker, skip: taken })
    l.mergeMainMarker = mergeMainMarker(renumber.marker)
    l.mergeStuck = mergeMain.stuck
    // Ready flips first: a PR that is green should leave draft before anything is dispatched at it.
    l.loopActions = [...readyPass().map((r) => ({ action: 'ready', pr: r.pr, sha: r.sha, attempt: 1 })), ...mergeMain.actions, ...renumber.actions]
    l.rateLimited = s.deferred
    l.waiting = [...l.waiting, ...s.waiting].sort(byUnlock)
    l.acted = s.acted
    l.staleMarker = staleMarker(s.marker)
    // Stamped by every stale pass, a paused one too (else each later 5-minute pass would be a full one); a CI-only pass keeps the old time.
    l.staleAtMarker = staleAtMarker(staleAct ? Date.now() : staleAt)
    const ci = paused ? null : ciPass(new Set([...s.actions, ...l.loopActions].map((a) => a.pr)))
    for (const line of ci?.log ?? []) console.log(line)
    let body = renderLedger(l, r.duplicates)
    if (body.length > 65000) body = `${((cut) => cut + ((cut.match(/<details>/g) ?? []).length > (cut.match(/<\/details>/g) ?? []).length ? '\n\n</details>' : ''))(body.slice(0, 64000))}\n\n(truncated at GitHub's body limit: run \`npx tsx scripts/issue-sweep.ts --ledger\` for the full list)`
    if (!process.argv.includes('--write')) console.log(process.argv.includes('--json') ? JSON.stringify(l, null, 2) : body)
    else {
      console.log(writeLedger(self, body))
      // Written only after the ledger holds the marker, so a dispatch is never unrecorded.
      const ciActions = writeCi(ci)
      if (act && process.env.STALE_ACTIONS) writeFileSync(process.env.STALE_ACTIONS, staleActionLines([...s.actions, ...l.loopActions, ...ciActions]))
      // The ledger is written; one refused comment (a locked PR) must not fail the run or skip the rest.
      for (const n of planNotes(l.order, comments)) try { console.log(writeNotes([n])) } catch (e) { console.log(`PR #${n.pr}: merge-order note not written (${(e as Error).message.split('\n')[0].slice(0, 120)})`) }
    }
  }
} catch (e) {
  // A limit that outlasted the backoff is not a failed run: nothing was half-written, the next run looks again.
  if (!isLimitError(e)) throw e
  console.log(`${(e as Error).message}; this pass is skipped, the next window looks again.`)
}

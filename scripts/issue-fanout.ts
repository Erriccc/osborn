// Fan-out for an owner `/agent each` comment (issue-agent.yml `fanout` job). No model call and no writes: it prints the
// clusters to start, one issue-agent run per cluster, and the issues it left out with why.
//   /agent each #12 #34   those issues
//   /agent each           on the Backlog ledger issue: every open owner-authored issue; elsewhere: the umbrella's
//                         unticked task-list refs (its body and its `<!-- agent-fanout -->` checklist comment)
// Only open issues (not PRs) the owner or the loop's bots wrote run; parked and founder-decision issues
// (docs/issue-sweep-config.json) do not. Related issues share one run: issues one open PR already works on (its
// linkedIssue plus the issues its body names, so that run adopts the PR), the sweep's likely duplicates, `#N` cross-links
// in an issue's body or the owner's comments on it, and file paths both bodies name. A link or path that many issues share
// is a hub (an epic, CLAUDE.md), not a relation, so it joins nothing. Two issues that only cite the same third issue are
// not related. A cluster is at most CAP issues that are each directly related to every other (never a chain: transitive
// joins once made one run of 80 issues, #764); anything else runs alone.
// Issues a live issue-agent run already works on are left out, so a repeated `/agent each` starts only what is missing.
// After an owner `/agent` run or a fan-out start, the `Buildable:` line of the `<!-- agent-coordinator -->` comment that run
// posted is started the same way (--coordinator), re-checked by the same rules.
import { fileURLToPath } from 'node:url'
import { REPO } from '../frontend/src/lib/github-issue-mirror.js'
import { refs, sweep, isBot, findLedger, groupComments, linkedIssue, gh, readConfig, skipSet, APP_BOT } from './issue-sweep.js'

const FANOUT_MARKER = '<!-- agent-fanout -->'
const OWNER = (process.env.OWNER || 'Erriccc').trim()
/** A link target or path named by more issues than this joins none of them. A judgement, not a measurement. */
export const HUB = 4
/** Most issues one run takes: agent success drops sharply once a change spans 3 or more files. */
export const CAP = 3

export const isEach = (body: string) => /^\/agent each(\s|$)/.test(String(body ?? ''))
/** `#N` refs on unticked task-list lines. */
const taskRefs = (text: string) => String(text ?? '').split('\n').filter((l) => /^\s*[-*] \[ \]\s/.test(l)).flatMap(refs)
/** Repo file paths an issue names (`agent/src/x.ts`, `.github/workflows/y.yml`). */
export const paths = (text: string) =>
  new Set([...String(text ?? '').matchAll(/(?:^|[\s`'"(])((?:\.github|\.claude|agent|frontend|mobile|scripts|docs|tests)\/[\w./-]*\w\.\w+)/g)].map((m) => m[1]))

/** Which issues the comment asks for, before eligibility: explicit refs, else the ledger's all, else the umbrella's task list. */
export function requested({ comment, umbrella, fanoutComments = [] as string[], allOpen, ledger }: {
  comment: string; umbrella: { number: number; body?: string }; fanoutComments?: string[]; allOpen: number[]; ledger?: number
}): number[] {
  const named = refs(String(comment ?? '').replace(/^\/agent each/, ''))
  const asked = named.length ? named
    : umbrella.number === ledger ? allOpen
    : [...taskRefs(umbrella.body ?? ''), ...fanoutComments.flatMap(taskRefs)]
  return [...new Set(asked)].filter((n) => n !== umbrella.number)
}

/** Why an issue may not get a run, or null. */
export function ineligible(i: any, skip: Set<number>, owner = OWNER): string | null {
  if (!i) return 'not an open issue'
  if (i.pull_request) return 'a pull request'
  if (i.state !== 'open') return 'closed'
  if (i.user?.login !== owner && !isBot(i.user?.login)) return 'not written by the owner'
  if (skip.has(i.number)) return 'parked or awaiting a founder decision'
  return null
}

/** Issues each open same-repo PR works on: its linkedIssue and every `#N` its body names. */
export const prGroups = (prs: any[]) => prs.filter((p) => !p.head?.repo || p.head.repo.full_name === p.base?.repo?.full_name)
  .map((p) => [...new Set([linkedIssue(p), ...refs(p.body ?? '')].filter((n): n is number => !!n && n !== p.number))])

/** Groups of related issues, each sorted, oldest group first. Edges, strongest first: `dupPairs` (duplicates, PR groups),
 * an issue naming another, a shared file path. Two groups join only when every pair across them has an edge and the
 * result is at most `cap` issues; every other issue is a singleton. */
export function clusters(issues: { number: number; body?: string }[], ownerText: Record<number, string> = {}, dupPairs: number[][] = [], hub = HUB, cap = CAP): number[][] {
  const ids = new Set(issues.map((i) => i.number))
  const edges = new Map<string, number>()
  const edge = (a: number, b: number, w: number) => {
    if (a === b || !ids.has(a) || !ids.has(b)) return
    const k = a < b ? `${a} ${b}` : `${b} ${a}`
    edges.set(k, Math.max(edges.get(k) ?? 0, w))
  }
  for (const g of dupPairs) for (const a of g) for (const b of g) edge(a, b, 3)
  // Edges through a shared key (a linked issue in the set, a path); a key held by more than `hub` issues is skipped.
  const byKey = new Map<string, number[]>()
  const add = (k: string, n: number) => byKey.set(k, [...new Set([...(byKey.get(k) ?? []), n])])
  for (const i of issues) {
    const text = `${i.body ?? ''}\n${ownerText[i.number] ?? ''}`
    for (const r of refs(text)) if (r !== i.number && ids.has(r)) { add(`#${r}`, i.number); add(`#${r}`, r) }
    for (const p of paths(i.body ?? '')) add(p, i.number)
  }
  for (const [k, ns] of byKey) {
    if (ns.length < 2 || ns.length > hub) continue
    const target = k.startsWith('#') ? +k.slice(1) : NaN
    if (ids.has(target)) for (const n of ns) edge(n, target, 2)
    else for (const a of ns) for (const b of ns) edge(a, b, 1)
  }
  const parent = new Map([...ids].map((n) => [n, n]))
  const members = new Map([...ids].map((n) => [n, [n]]))
  const find = (n: number): number => (parent.get(n) === n ? n : find(parent.get(n)!))
  const linked = (a: number, b: number) => edges.has(a < b ? `${a} ${b}` : `${b} ${a}`)
  const order = [...edges].map(([k, w]) => [w, ...k.split(' ').map(Number)])
    .sort((x, y) => y[0] - x[0] || x[1] - y[1] || x[2] - y[2])
  for (const [, a, b] of order) {
    const ra = find(a), rb = find(b)
    const ma = members.get(ra)!, mb = members.get(rb)!
    if (ra === rb || ma.length + mb.length > cap || !ma.every((x) => mb.every((y) => linked(x, y)))) continue
    parent.set(ra, rb); members.set(rb, [...mb, ...ma])
  }
  const groups = new Map<number, number[]>()
  for (const n of ids) groups.set(find(n), [...(groups.get(find(n)) ?? []), n])
  return [...groups.values()].map((g) => g.sort((a, b) => a - b)).sort((a, b) => a[0] - b[0])
}

/** Issues a live issue-agent run already covers, with its link: a "Start issue-N" run's N, and every issue on a fan-out
 * checklist line that links a live run. */
export function liveIssues(runs: { id: number; display_title?: string; html_url?: string }[], fanoutComments: string[] = []): Map<number, string> {
  const live = new Map(runs.map((r) => [String(r.id), r]))
  const out = new Map<number, string>()
  for (const r of runs) { const m = /^Start issue-(\d+)$/.exec(r.display_title ?? ''); if (m) out.set(+m[1], r.html_url ?? '') }
  for (const line of fanoutComments.flatMap((c) => String(c ?? '').split('\n'))) {
    const m = /\/actions\/runs\/(\d+)/.exec(line)
    if (m && live.has(m[1])) for (const n of refs(line.split(':')[0])) if (!out.has(n)) out.set(n, live.get(m[1])!.html_url ?? '')
  }
  return out
}

// ---- Coordinator follow-through (issue-agent.yml `fanout` job after an agent run): the buildable issues a coordinator
// run listed are started through the same plan and fanout-dispatch path as `/agent each`. ----
export const COORDINATOR_MARKER = '<!-- agent-coordinator -->'
/** Only the loop App's comments count: the agent posts with its token (issue-agent.yml). */
export const COORDINATOR_BOT = APP_BOT
/** Most issues one coordinator list may name; a longer list is refused, not cut. */
export const LIST_MAX = 200

/** The issue numbers on a coordinator comment: its first line is exactly the marker and its next non-empty line is
 * `Buildable: #N #N ...` (or `Buildable: none`); anything else is null. Only the digits are kept, never other text. */
export function coordinatorList(body: string): number[] | null {
  const lines = String(body ?? '').split('\n')
  if (lines[0].trim() !== COORDINATOR_MARKER) return null
  const m = /^\s*Buildable:\s*(.*?)\s*$/.exec(lines.slice(1).find((l) => l.trim()) ?? '')
  if (!m) return null
  if (/^none\.?$/i.test(m[1])) return []
  if (!/^#\d{1,7}(?:[\s,]+#\d{1,7})*$/.test(m[1])) return null
  const ns = [...new Set(m[1].match(/\d+/g)!.map(Number))].filter((n) => n > 0)
  return ns.length > LIST_MAX ? null : ns
}

/** The newest coordinator comment on the issue, taken only when the loop App wrote it during this run (created at or
 * after the run started); an older one or anyone else's (even a newer look-alike) gives the reason and starts nothing. */
export function coordinatorComment(comments: any[], runStartedAt: string): { numbers: number[] } | { reason: string } {
  const start = Date.parse(runStartedAt)
  if (!start) return { reason: "could not read this run's start time" }
  const newest = comments.filter((c) => String(c.body ?? '').startsWith(COORDINATOR_MARKER))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).at(-1)
  if (!newest) return { reason: 'no coordinator comment' }
  if (newest.user?.login !== COORDINATOR_BOT) return { reason: "the newest coordinator comment is not the loop App's" }
  if (!(Date.parse(newest.created_at) >= start)) return { reason: 'the newest coordinator comment is from an earlier run' }
  const numbers = coordinatorList(newest.body)
  return numbers ? { numbers } : { reason: 'its Buildable line is not a list of #N' }
}

/** A child issue this run's coordinator filed: a bot's issue opened since the run started. */
export const filedThisRun = (i: any, runStartedAt: string) => isBot(i?.user?.login) && Date.parse(i?.created_at) >= Date.parse(runStartedAt)

/** The coordinator's own run: an owner `/agent` comment run, or the fan-out start for this issue (the loop App's dispatch). */
export const coordinatorRun = (run: any, issue: number, owner = OWNER) =>
  (run?.event === 'issue_comment' && run?.actor?.login === owner) ||
  (run?.event === 'workflow_dispatch' && run?.actor?.login === COORDINATOR_BOT && run?.display_title === `Start issue-${issue}`)

/** Which of `asked` may run (open, not a PR, the owner's or a bot's, not parked, not live), clustered; one JSON-ready plan. */
function plan(asked: number[], open: any[], fanoutComments: string[], extra: (i: any) => string | null = () => null) {
  const byNum = new Map<number, any>(open.map((i) => [i.number, i]))
  const skip = skipSet(readConfig())
  const skipped: { number: number; reason: string }[] = []
  const go: any[] = []
  const runs = ['queued', 'in_progress', 'waiting', 'pending', 'requested'].flatMap((st) =>
    gh(`repos/${REPO}/actions/workflows/issue-agent.yml/runs?status=${st}&per_page=100`).flatMap((p) => p.workflow_runs ?? []))
  const live = liveIssues(runs, fanoutComments)
  const running = new Map<string, number[]>()
  for (const n of asked) {
    // A named issue that is not in the open list may be closed or a PR: read it to say which.
    const i = byNum.get(n) ?? (() => { try { return gh(`repos/${REPO}/issues/${n}`)[0] } catch { return null } })()
    const why = ineligible(i, skip) ?? extra(i)
    if (why) skipped.push({ number: n, reason: why })
    else if (live.has(n)) running.set(live.get(n)!, [...(running.get(live.get(n)!) ?? []), n])
    else go.push(i)
  }
  const oldest = go.map((i) => i.created_at).sort()[0]
  const owned: Record<number, string> = {}
  if (oldest) for (const [n, cs] of Object.entries(groupComments(gh(`repos/${REPO}/issues/comments?since=${encodeURIComponent(oldest)}&per_page=100`))))
    owned[+n] = cs.filter((x) => x.user?.login === OWNER).map((x) => x.body).join('\n')
  const dups = sweep({ issues: go, prs: [] }).duplicates
  const prs = prGroups(gh(`repos/${REPO}/pulls?state=open&per_page=100`))
  return { clusters: clusters(go, owned, [...dups, ...prs]), skipped, running: [...running].map(([url, issues]) => ({ issues, url })) }
}

/** `--issue U --comment C` (`/agent each`) or `--issue U --coordinator --run-id R`: prints one JSON line
 * {source, clusters, skipped, running}; a coordinator run with nothing to start prints {quiet: true, reason}. */
function cli(argv: string[]) {
  const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? String(argv[i + 1] ?? '') : '' }
  const u = arg('--issue'), c = arg('--comment'), coord = argv.includes('--coordinator'), runId = arg('--run-id')
  if (!/^\d+$/.test(u) || !(coord ? /^\d+$/.test(runId) : /^\d+$/.test(c))) return JSON.stringify({ clusters: [], skipped: [], error: 'bad arguments' })
  const umbrellaComments = gh(`repos/${REPO}/issues/${u}/comments?per_page=100`)
  const fanoutComments = umbrellaComments.filter((x) => isBot(x.user?.login) && String(x.body ?? '').includes(FANOUT_MARKER)).map((x) => x.body)
  const open = gh(`repos/${REPO}/issues?state=open&per_page=100`)
  if (coord) {
    const run = gh(`repos/${REPO}/actions/runs/${runId}`)[0]
    if (!coordinatorRun(run, +u)) return JSON.stringify({ quiet: true, reason: 'not an owner /agent or fan-out start run' })
    const found = coordinatorComment(umbrellaComments, run.run_started_at)
    if ('reason' in found) return JSON.stringify({ quiet: true, reason: found.reason })
    const children = String(process.env.DISPATCH_CHILDREN ?? 'true').trim().toLowerCase() !== 'false'
    const asked = found.numbers.filter((n) => n !== +u)
    return JSON.stringify({ source: 'coordinator', ...plan(asked, open, fanoutComments,
      (i) => (!children && filedThisRun(i, run.run_started_at) ? 'a child the coordinator filed (AGENT_COORDINATOR_DISPATCH_CHILDREN is off)' : null)) })
  }
  const comment = gh(`repos/${REPO}/issues/comments/${c}`)[0]
  if (comment?.user?.login !== OWNER || !isEach(comment.body)) return JSON.stringify({ clusters: [], skipped: [], error: 'not an owner /agent each comment' })
  const umbrella = gh(`repos/${REPO}/issues/${u}`)[0]
  const ledger = findLedger(open.filter((i) => !i.pull_request))?.number
  const allOpen = open.filter((i) => !i.pull_request && i.number !== ledger).map((i) => i.number)
  const asked = requested({ comment: comment.body, umbrella, fanoutComments, allOpen, ledger })
  return JSON.stringify({ source: 'each', ...plan(asked, open, fanoutComments) })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(cli(process.argv))

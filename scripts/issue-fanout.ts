// Fan-out for an owner `/agent each` comment (issue-agent.yml `fanout` job). No model call and no writes: it prints the
// clusters to start, one issue-agent run per cluster, and the issues it left out with why.
//   /agent each #12 #34   those issues
//   /agent each           on the Backlog ledger issue: every open owner-authored issue; elsewhere: the umbrella's
//                         unticked task-list refs (its body and its `<!-- agent-fanout -->` checklist comment)
// Only open issues (not PRs) the owner or the loop's bots wrote run; parked and founder-decision issues
// (docs/issue-sweep-config.json) do not. Related issues share one run: issues one open PR already works on (its
// linkedIssue plus the issues its body names, so that run adopts the PR), the sweep's likely duplicates, `#N` cross-links
// in an issue's body or the owner's comments on it, and file paths both bodies name. A link or path that many issues share
// is a hub (an epic, CLAUDE.md), not a relation, so it joins nothing.
import { fileURLToPath } from 'node:url'
import { REPO } from '../frontend/src/lib/github-issue-mirror.js'
import { refs, sweep, isBot, findLedger, groupComments, linkedIssue, gh, readConfig, skipSet } from './issue-sweep.js'

const FANOUT_MARKER = '<!-- agent-fanout -->'
const OWNER = (process.env.OWNER || 'Erriccc').trim()
/** A link target or path named by more issues than this joins none of them. A judgement, not a measurement. */
export const HUB = 4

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

/** Connected groups of related issues, each sorted, oldest group first. `dupPairs` (duplicates, PR groups) always join. */
export function clusters(issues: { number: number; body?: string }[], ownerText: Record<number, string> = {}, dupPairs: number[][] = [], hub = HUB): number[][] {
  const ids = new Set(issues.map((i) => i.number))
  const parent = new Map([...ids].map((n) => [n, n]))
  const find = (n: number): number => (parent.get(n) === n ? n : find(parent.get(n)!))
  const join = (a: number, b: number) => { if (ids.has(a) && ids.has(b)) parent.set(find(a), find(b)) }
  for (const [a, ...rest] of dupPairs) for (const b of rest) join(a, b)
  // Edges through a shared key (a linked issue, a path); a key held by more than `hub` issues is skipped.
  const byKey = new Map<string, number[]>()
  const add = (k: string, n: number) => byKey.set(k, [...new Set([...(byKey.get(k) ?? []), n])])
  for (const i of issues) {
    const text = `${i.body ?? ''}\n${ownerText[i.number] ?? ''}`
    for (const r of refs(text)) if (r !== i.number) { add(`#${r}`, i.number); if (ids.has(r)) add(`#${r}`, r) }
    for (const p of paths(i.body ?? '')) add(p, i.number)
  }
  for (const ns of byKey.values()) if (ns.length > 1 && ns.length <= hub) for (const n of ns.slice(1)) join(ns[0], n)
  const groups = new Map<number, number[]>()
  for (const n of ids) groups.set(find(n), [...(groups.get(find(n)) ?? []), n])
  return [...groups.values()].map((g) => g.sort((a, b) => a - b)).sort((a, b) => a[0] - b[0])
}

/** `--issue U --comment C`: prints one JSON line {clusters, skipped}. */
function cli(argv: string[]) {
  const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? String(argv[i + 1] ?? '') : '' }
  const u = arg('--issue'), c = arg('--comment')
  if (!/^\d+$/.test(u) || !/^\d+$/.test(c)) return JSON.stringify({ clusters: [], skipped: [], error: 'bad arguments' })
  const comment = gh(`repos/${REPO}/issues/comments/${c}`)[0]
  if (comment?.user?.login !== OWNER || !isEach(comment.body)) return JSON.stringify({ clusters: [], skipped: [], error: 'not an owner /agent each comment' })
  const umbrella = gh(`repos/${REPO}/issues/${u}`)[0]
  const open = gh(`repos/${REPO}/issues?state=open&per_page=100`)
  const byNum = new Map<number, any>(open.map((i) => [i.number, i]))
  const skip = skipSet(readConfig())
  const ledger = findLedger(open.filter((i) => !i.pull_request))?.number
  const umbrellaComments = gh(`repos/${REPO}/issues/${u}/comments?per_page=100`)
  const fanoutComments = umbrellaComments.filter((x) => isBot(x.user?.login) && String(x.body ?? '').includes(FANOUT_MARKER)).map((x) => x.body)
  const allOpen = open.filter((i) => !i.pull_request && i.number !== ledger).map((i) => i.number)
  const asked = requested({ comment: comment.body, umbrella, fanoutComments, allOpen, ledger })
  const skipped: { number: number; reason: string }[] = []
  const go: any[] = []
  for (const n of asked) {
    // A named issue that is not in the open list may be closed or a PR: read it to say which.
    const i = byNum.get(n) ?? (() => { try { return gh(`repos/${REPO}/issues/${n}`)[0] } catch { return null } })()
    const why = ineligible(i, skip)
    if (why) skipped.push({ number: n, reason: why }); else go.push(i)
  }
  const oldest = go.map((i) => i.created_at).sort()[0]
  const owned: Record<number, string> = {}
  if (oldest) for (const [n, cs] of Object.entries(groupComments(gh(`repos/${REPO}/issues/comments?since=${encodeURIComponent(oldest)}&per_page=100`))))
    owned[+n] = cs.filter((x) => x.user?.login === OWNER).map((x) => x.body).join('\n')
  const dups = sweep({ issues: go, prs: [] }).duplicates
  const prs = prGroups(gh(`repos/${REPO}/pulls?state=open&per_page=100`))
  return JSON.stringify({ clusters: clusters(go, owned, [...dups, ...prs]), skipped })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(cli(process.argv))

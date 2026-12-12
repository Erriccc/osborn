// Flip check (#1010): does an agent PR reverse its own earlier commits? A commit "flips" when it re-adds lines an earlier
// commit of the same PR removed (a non-trivial overlap), or its subject says again / back / revert. Done when: over the 24h
// after the review change merged, no agent PR has more than one flip. Re-run: `npx tsx scripts/flip-check.ts [hours]`
// (needs `gh` and a checkout with origin; reads PRs on auto/* branches or with an owner /agent comment pushed in the window).
import { execFileSync } from 'node:child_process'
import { OWNER, ownerAgents } from './issue-sweep.js'

export type Commit = { sha: string; subject: string; added: string[]; removed: string[] }
export type Flip = { sha: string; subject: string; why: string }

const SUBJECT = /\b(again|revert(ed)?)\b/i
// A line counts when it carries content: not blank, not a lone brace or bracket, not a comment-only line.
const content = (l: string) => { const t = l.trim(); return t.length >= 12 && /\w{3}/.test(t) && !/^(\/\/|#|\*|\/\*)/.test(t) }

/** The commits of one PR (oldest first) that reverse an earlier commit of the same PR. */
export function flipsInPr(commits: Commit[]): Flip[] {
  const flips: Flip[] = []
  const removedBefore = new Map<string, string>() // trimmed line -> sha of the earlier commit that removed it
  for (const c of commits) {
    const hit = [...new Set(c.added.map((l) => l.trim()).filter(content))].filter((l) => removedBefore.has(l))
    const long = hit.some((l) => l.length >= 40)
    if (hit.length >= 2 || long) flips.push({ sha: c.sha, subject: c.subject, why: `re-adds ${hit.length} line(s) removed by ${removedBefore.get(hit[0])!.slice(0, 8)}: ${hit[0].slice(0, 60)}` })
    else if (SUBJECT.test(c.subject)) flips.push({ sha: c.sha, subject: c.subject, why: 'subject says again / revert' })
    for (const l of c.removed.map((x) => x.trim()).filter(content)) removedBefore.set(l, c.sha)
  }
  return flips
}

const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 })

function readCommit(sha: string): Commit {
  const out = sh('git', ['show', '--no-color', '--format=%s', '--unified=0', sha]).split('\n')
  const body = out.slice(1)
  return {
    sha, subject: out[0],
    added: body.filter((l) => /^\+[^+]/.test(l)).map((l) => l.slice(1)),
    removed: body.filter((l) => /^-[^-]/.test(l)).map((l) => l.slice(1)),
  }
}

function main() {
  const hours = Number(process.argv[2] || 24)
  const since = Date.now() - hours * 3600e3
  const prs = JSON.parse(sh('gh', ['pr', 'list', '--state', 'all', '--limit', '200', '--json', 'number,headRefName,updatedAt,isCrossRepository']))
  let flipped = 0, checked = 0
  for (const p of prs) {
    if (p.isCrossRepository || Date.parse(p.updatedAt) < since) continue
    const agent = p.headRefName.startsWith('auto/') ||
      ownerAgents(sh('gh', ['api', `repos/{owner}/{repo}/issues/${p.number}/comments?per_page=100`, '--paginate', '--jq', '.[] | {user: {login: .user.login}, body}'])
        .split('\n').filter(Boolean).map((l) => JSON.parse(l)), OWNER).length > 0
    if (!agent) continue
    let oids: string[] = []
    try {
      sh('git', ['fetch', '--no-tags', '--quiet', 'origin', `pull/${p.number}/head`])
      oids = JSON.parse(sh('gh', ['pr', 'view', String(p.number), '--json', 'commits'])).commits.map((c: any) => c.oid)
    } catch (e: any) { console.log(`#${p.number}: skipped (${String(e.message).split('\n')[0]})`); continue }
    const flips = flipsInPr(oids.map(readCommit))
    checked++
    if (flips.length > 1) flipped++
    console.log(`#${p.number} ${p.headRefName}: ${oids.length} commit(s), ${flips.length} flip(s)${flips.length > 1 ? '  <-- more than one' : ''}`)
    for (const f of flips) console.log(`    ${f.sha.slice(0, 8)} ${f.subject}: ${f.why}`)
  }
  console.log(`\n${checked} agent PR(s) pushed in the last ${hours}h; ${flipped} with more than one flip.`)
  process.exitCode = flipped ? 1 : 0
}

if (process.argv[1]?.endsWith('flip-check.ts')) main()

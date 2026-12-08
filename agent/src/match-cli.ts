// Prints the reply for a /match or /reach comment (#624): reads the issue or PR through the public GitHub
// reader and writes ONE markdown comment to stdout. It posts nothing; the workflow edits its marked comment.
// Usage: tsx src/match-cli.ts <owner/name> <number> <match|reach>
import { makeGh } from './repo-match.js'
import { matchIssue, renderComment, noMentions, type Sections } from './issue-match.js'
import { matchPr, renderPrComment } from './pr-match.js'
import { withMarker } from './match-command.js'

const REACH: Sections = [
  { kind: 'repo', head: 'Repos worth following (a person decides)' },
  { kind: 'issue', head: 'Threads where a helpful comment may fit (drafts only; a person posts)' },
]

async function main() {
  const [repo, num, cmd] = process.argv.slice(2)
  const n = Number(num)
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '') || !Number.isInteger(n) || !['match', 'reach'].includes(cmd)) throw new Error('usage: match-cli.ts <owner/name> <number> <match|reach>')
  const gh = makeGh(process.env.GITHUB_TOKEN, fetch, { conditional: true })
  const item = await gh(`/repos/${repo}/issues/${n}`)
  if (!item) throw new Error(`could not read ${repo}#${n}`)
  const input = { title: String(item.title ?? ''), body: String(item.body ?? ''), labels: (item.labels ?? []).map((l: any) => String(l.name ?? l)), repo, number: n }
  const forPr = !!item.pull_request && cmd === 'match'
  const res = forPr ? await matchPr(input, { gh }) : await matchIssue(input, { gh })
  const md = forPr ? renderPrComment(res) : noMentions(renderComment(res, cmd === 'reach' ? REACH : undefined))
  process.stdout.write(withMarker(md) + '\n')
}
main().catch((e) => { console.error(String(e?.message ?? e)); process.exit(1) })

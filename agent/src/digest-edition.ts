// Digest edition draft (#606): turns one digest-scan result (docs/digest/data/<date>.json) into a
// markdown draft in docs/digest/editions/. Projects are grouped by the topical tags of the tracked
// list and listed by name, never ordered by activity. Activity is shown as counts next to each
// project (evidence, not a score). People are named with their profile link and nothing else: no
// email, no @-mention, no per-person score. A person on the opt-out list never appears. It writes a
// draft only; a person reviews and publishes, and nothing is posted or contacted.
// Run: npx tsx agent/src/digest-edition.ts [--scan file] [--out dir] [--optout file]
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_OUT, type RepoScan, type ScanResult } from './digest-scan.js'

const here = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_EDITIONS = resolve(here, '../../docs/digest/editions')
export const DEFAULT_OPTOUT = resolve(here, '../../docs/digest/optout.txt')

const TAG_TITLES: Record<string, string> = {
  'depends-on': 'We depend on',
  'build-on': 'Projects to build on',
  'serves-same-audience': 'Same audience, same problems',
  'direct-similar': 'Similar projects to watch',
}

/** Logins to leave out, one per line (`#` comments allowed), compared without case. */
export function loadOptOut(file: string = DEFAULT_OPTOUT): Set<string> {
  if (!existsSync(file)) return new Set()
  return new Set(readFileSync(file, 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim().toLowerCase().replace(/^@/, '')).filter(Boolean))
}

const byName = (a: RepoScan, b: RepoScan) => a.repo.localeCompare(b.repo)
const evidence = (r: RepoScan) => { const c = r.counts; return `${c['30d'].commits} commits, ${c['30d'].prsMerged} PRs merged, ${c['30d'].releases} releases in 30 days; ${c['90d'].commits} commits in 90 days` }
/** A name as plain text, so a login can never become a mention in the published draft. */
const plain = (s: string) => s.replace(/@/g, '')

export function draftEdition(res: ScanResult, optedOut: Set<string> = new Set()): string {
  const ok = res.repos.filter((r) => !r.error).sort(byName)
  const people = (r: RepoScan) => r.contributors.filter((c) => !optedOut.has(c.login.toLowerCase()))
  const out: string[] = [`# Digest draft, ${res.date}`, '', '_Draft for review. Generated from public GitHub data; nothing here is posted, contacted or funded automatically. Projects are listed by name and grouped by topic; the counts are evidence, not a ranking._', '']

  out.push('## Spotlight', '')
  const lit = ok.filter((r) => r.mover === 'up' || r.counts['30d'].prsMerged > 0)
  if (!lit.length) out.push('No project shipped in the last 30 days.', '')
  for (const r of lit) {
    out.push(`### [${r.repo}](${r.url})`, '', evidence(r) + '.')
    const p = people(r)
    if (p.length) out.push('', 'Built by: ' + p.map((c) => `[${plain(c.login)}](${c.url}) (${c.counts['90d'].commits} commits, ${c.counts['90d'].prsMerged} PRs merged in 90 days)`).join(', ') + '.')
    out.push('')
  }

  out.push('## Shipped', '')
  const shipped = ok.filter((r) => r.counts['30d'].releases || r.counts['30d'].prsMerged)
  if (!shipped.length) out.push('Nothing in the last 30 days.', '')
  else out.push(...shipped.map((r) => `- [${r.repo}](${r.url}): ${r.counts['30d'].prsMerged} PRs merged, ${r.counts['30d'].releases} releases`), '')

  out.push('## Help wanted', '')
  const helped = ok.filter((r) => r.issue && r.counts['30d'].issuesOpened)
  if (!helped.length) out.push('No new issues on tracked projects in the last 30 days.', '')
  else out.push(...helped.map((r) => `- [${r.repo}](${r.url}): ${r.counts['30d'].issuesOpened} issues opened in 30 days; relates to #${r.issue}`), '')

  out.push('## Activity board', '')
  for (const tag of Object.keys(TAG_TITLES)) {
    const rs = ok.filter((r) => r.tags.includes(tag))
    if (!rs.length) continue
    out.push(`### ${TAG_TITLES[tag]}`, '', '| Project | 24h commits | 30d commits | 90d commits | 30d PRs merged | 30d releases |', '| --- | --- | --- | --- | --- | --- |')
    for (const r of rs) out.push(`| [${r.repo}](${r.url}) | ${r.counts['24h'].commits} | ${r.counts['30d'].commits} | ${r.counts['90d'].commits} | ${r.counts['30d'].prsMerged} | ${r.counts['30d'].releases} |`)
    out.push('')
  }
  const failed = res.repos.filter((r) => r.error).map((r) => r.repo).sort()
  if (failed.length || res.skipped.length) out.push('## Not read', '', ...[...failed, ...[...res.skipped].sort()].map((r) => `- ${r}`), '')
  return out.join('\n')
}

/** The same draft as a /blog post draft: front matter marks it unpublished; a person publishes it. */
export function blogDraft(res: ScanResult, optedOut: Set<string> = new Set()): string {
  const body = draftEdition(res, optedOut).replace(/^# .*\n\n/, '')
  return ['---', `title: "Open-source voice agents digest, ${res.date}"`, `slug: digest-${res.date}`, 'status: draft', '---', '', body].join('\n')
}

export async function main(argv: string[]): Promise<number> {
  const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }
  let scanFile = arg('--scan')
  if (!scanFile) {
    const files = existsSync(DEFAULT_OUT) ? readdirSync(DEFAULT_OUT).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort() : []
    if (!files.length) { console.error('no scan found: run scripts/digest-scan.mjs first'); return 1 }
    scanFile = join(DEFAULT_OUT, files.at(-1)!)
  }
  const res: ScanResult = JSON.parse(readFileSync(scanFile, 'utf8'))
  const dir = arg('--out') ?? DEFAULT_EDITIONS
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const file = join(dir, `${res.date}.md`)
  const optedOut = loadOptOut(arg('--optout') ?? DEFAULT_OPTOUT)
  writeFileSync(file, draftEdition(res, optedOut))
  const blog = join(dir, `${res.date}.blog.md`)
  writeFileSync(blog, blogDraft(res, optedOut))
  console.log(`wrote draft ${file} and blog draft ${blog}`)
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)))

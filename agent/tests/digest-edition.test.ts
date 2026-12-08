// Run: npx tsx agent/tests/digest-edition.test.ts
// Digest edition draft (#606): grouped by topic, listed by name, evidence next to each project, no score,
// no email or mention, an opted-out person never appears.
import assert from 'node:assert/strict'
import { blogDraft, draftEdition } from '../src/digest-edition.js'
import type { RepoScan, ScanResult } from '../src/digest-scan.js'

const z = { commits: 0, prsOpened: 0, prsMerged: 0, releases: 0, issuesOpened: 0 }
const repo = (name: string, tags: string[], c30: Partial<typeof z>, people: string[], extra: Partial<RepoScan> = {}): RepoScan => ({
  repo: name, tags, issue: 606, url: `https://github.com/${name}`,
  counts: { '24h': z, '30d': { ...z, ...c30 }, '90d': { ...z, commits: 40 } },
  contributors: people.map((login) => ({ login, url: `https://github.com/${login}`, counts: { '24h': z, '30d': z, '90d': { commits: 9, prsOpened: 2, prsMerged: 1 } } })),
  mover: null, capped: false, ...extra,
})
const res: ScanResult = {
  date: '2026-12-07', windows: { '24h': 1, '30d': 30, '90d': 90 },
  repos: [
    repo('zeta/voice', ['serves-same-audience'], { commits: 50, prsMerged: 9 }, ['alice', 'Optout-Person']),
    repo('alpha/agents', ['depends-on', 'build-on'], { commits: 2, prsMerged: 1, releases: 1, issuesOpened: 3 }, ['bob']),
    repo('quiet/repo', ['direct-similar'], {}, []),
    repo('bad/repo', ['build-on'], {}, [], { error: 'HTTP 500' }),
  ],
  skipped: ['later/repo'],
}
const md = draftEdition(res, new Set(['optout-person']))

assert.ok(!/optout-person/i.test(md), 'opted-out person never appears')
assert.ok(md.includes('[alice](https://github.com/alice)'))
assert.ok(!/@|mailto|score|rank(ed|ing)? \d|#1\b/i.test(md.replace(/_Draft for review[^\n]*/, '')), 'no mention, email or score')
// Listed by name, not by activity: alpha before zeta although zeta is far busier.
assert.ok(md.indexOf('[alpha/agents]') < md.indexOf('[zeta/voice]'))
// Grouped by topic; a repo with two tags appears under both.
assert.ok(md.includes('### We depend on') && md.includes('### Projects to build on') && md.includes('### Same audience, same problems'))
assert.equal(md.split('| [alpha/agents]').length - 1, 2)
// Sections, errors and unreached repos are shown.
for (const h of ['## Spotlight', '## Shipped', '## Help wanted', '## Activity board']) assert.ok(md.includes(h), h)
assert.ok(md.includes('## Not read') && md.includes('- bad/repo') && md.includes('- later/repo'))
assert.ok(!md.includes('[quiet/repo](https://github.com/quiet/repo): '), 'a quiet repo is not in Shipped or Spotlight')
// Nothing to show reads as such.
assert.ok(draftEdition({ ...res, repos: [], skipped: [] }).includes('No project shipped'))
// Blog draft: unpublished front matter, same body, same opt-out.
const blog = blogDraft(res, new Set(['optout-person']))
assert.ok(blog.startsWith('---\ntitle:') && blog.includes('status: draft') && blog.includes('slug: digest-2026-12-07'))
assert.ok(!/optout-person/i.test(blog) && blog.includes('## Spotlight') && !blog.includes('# Digest draft'))
console.log('digest-edition ok')

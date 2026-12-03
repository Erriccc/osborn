// Run: npx tsx agent/tests/digest-scan.test.ts
// Digest scan (#872): counts for three windows from the seed list; a repo removed from tracked.json is not scanned.
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadTracked, moverFlag, scan, summaryLines, DEFAULT_TRACKED } from '../src/digest-scan.js'
import type { GhGet } from '../src/repo-match.js'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const ago = (d: number) => new Date(NOW - d * 86_400_000).toISOString()
const reads: string[] = []
const gh: GhGet = async (path) => {
  reads.push(path)
  const rest = /^\/repos\/[^/]+\/[^/]+(\/[a-z]+)/.exec(path.split('?')[0])![1]
  if (rest === '/commits') return [0.5, 2, 20, 40, 60, 80].map((d, i) => ({ author: { login: i < 4 ? 'dev1' : 'dev2' }, commit: { committer: { date: ago(d) } } }))
  if (rest === '/pulls') return [{ created_at: ago(0.2), merged_at: ago(0.1), user: { login: 'dev1', type: 'User' } }, { created_at: ago(10), merged_at: null, user: { login: 'dev2', type: 'User' } }, { created_at: ago(3), merged_at: ago(2), user: { login: 'bot', type: 'Bot' } }]
  if (rest === '/releases') return [{ published_at: ago(5) }, { published_at: ago(200) }]
  if (rest === '/issues') return [{ created_at: ago(0.3) }, { created_at: ago(50) }, { created_at: ago(1), pull_request: {} }]
  throw new Error('unexpected ' + path)
}

// Done when 1: the seed list gives per-repo counts for all three windows.
const seed = loadTracked(DEFAULT_TRACKED)
assert.ok(seed.length >= 5 && seed.every((e) => e.tags.length && e.repo.includes('/')))
const res = await scan(seed, gh, NOW)
assert.equal(res.repos.length, seed.length)
const r0 = res.repos[0]
assert.deepEqual(r0.counts['24h'], { commits: 1, prsOpened: 1, prsMerged: 1, releases: 0, issuesOpened: 1 })
assert.deepEqual(r0.counts['30d'], { commits: 3, prsOpened: 2, prsMerged: 1, releases: 1, issuesOpened: 1 })
assert.deepEqual(r0.counts['90d'], { commits: 6, prsOpened: 2, prsMerged: 1, releases: 1, issuesOpened: 2 })
assert.equal(r0.contributors[0].login, 'dev1')
assert.equal(r0.contributors[0].counts['90d'].commits, 4)
const lines = summaryLines(res)
assert.equal(lines.length, seed.length)
for (const l of lines) for (const w of ['24h', '30d', '90d']) assert.ok(l.includes(`${w} commits`), l)

// Mover flag.
const c = (c30: number, c90: number) => ({ '24h': { commits: 0 }, '30d': { commits: c30 }, '90d': { commits: c90 } }) as any
assert.equal(moverFlag(c(20, 30)), 'up')
assert.equal(moverFlag(c(1, 30)), 'down')
assert.equal(moverFlag(c(10, 30)), null)

// Done when 2: a repo removed from tracked.json is not scanned.
const dir = mkdtempSync(join(tmpdir(), 'digest-'))
const file = join(dir, 'tracked.json')
const doc = JSON.parse(readFileSync(DEFAULT_TRACKED, 'utf8'))
const removed = doc.entries[0].repo
doc.entries = doc.entries.slice(1)
writeFileSync(file, JSON.stringify(doc))
reads.length = 0
const res2 = await scan(loadTracked(file), gh, NOW)
assert.ok(!res2.repos.some((r) => r.repo === removed))
assert.ok(!reads.some((p) => p.startsWith(`/repos/${removed}/`)), 'no read for the removed repo')
assert.equal(res2.repos.length, seed.length - 1)

// Only reads: the module has no write call, and a rate limit stops the run with the rest listed.
const src = readFileSync(join(import.meta.dirname, '..', 'src', 'digest-scan.ts'), 'utf8')
assert.ok(!/method\s*:|\.post\(|createComment|\/comments/i.test(src))
const { RateLimited } = await import('../src/repo-match.js')
let n = 0
const limited = await scan(seed.slice(0, 3), async (p) => { if (++n > 4) throw new RateLimited(); return gh(p) }, NOW)
assert.equal(limited.repos.length, 1)
assert.equal(limited.skipped.length, 2)
console.log('digest-scan ok')

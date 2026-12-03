// Run: npx tsx agent/tests/dep-talent.test.ts
// Dependency contributor pool (#871): top dependencies of agent/package-lock.json with contributors,
// recency metrics and source links; a suppressed user id never appears; the module only reads.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dependencyPool, parseLockDeps, recencyOf, withoutSuppressed, type DepsDevGet } from '../src/dep-talent.js'
import { makeGh, type GhGet } from '../src/repo-match.js'

const here = dirname(fileURLToPath(import.meta.url))
const lock = JSON.parse(readFileSync(join(here, '..', 'package-lock.json'), 'utf8'))
const NOW = Date.parse('2026-12-01T00:00:00Z')
const WEEK = 7 * 86_400_000
const deps = parseLockDeps(lock)
assert.ok(deps.length > 10 && deps.every((d) => d.version))

// Fakes: stars follow the dependency's position so the expected top three are known.
const order = deps.map((d) => d.name)
const repoOf = (name: string) => `org/${name.replace(/[@/]/g, '-')}`
const depsDev: DepsDevGet = async (path) => {
  const v = /^\/v3\/systems\/npm\/packages\/([^/]+)\/versions\//.exec(path)
  if (v) { const n = decodeURIComponent(v[1]); return { links: [{ label: 'SOURCE_REPO', url: `https://github.com/${repoOf(n)}` }] } }
  const p = /^\/v3\/projects\/(.+)$/.exec(path)!
  const repo = decodeURIComponent(p[1]).replace('github.com/', '')
  const name = order.find((n) => repoOf(n) === repo)!
  return { starsCount: 1000 - order.indexOf(name), forksCount: 5, scorecard: { overallScore: 7.5 } }
}
const weeks = (active: number[]) => Array.from({ length: 20 }, (_, i) => ({ w: Math.floor((NOW - (19 - i) * WEEK) / 1000), c: active.includes(i) ? 2 : 0 }))
const people = [
  { login: 'alice', id: 11, w: weeks([8, 10, 12, 14, 16, 18, 19]) },
  { login: 'bob', id: 22, w: weeks([19]) },
  { login: 'carol', id: 33, w: weeks([0, 1, 2]) }, // nothing in the last 12 weeks
  { login: 'dependabot[bot]', id: 44, w: weeks([15, 16, 17, 18, 19]), type: 'Bot' },
]
const calls: string[] = []
const gh: GhGet = async (path) => {
  calls.push(path)
  if (/\/stats\/contributors$/.test(path)) return people.map((p) => ({ author: { login: p.login, id: p.id, type: p.type ?? 'User' }, weeks: p.w }))
  if (path.startsWith('/search/issues')) return { total_count: path.includes('reviewed-by') ? 4 : 3 }
  throw new Error('unexpected ' + path)
}

// Recency numbers.
const r = recencyOf(weeks([8, 10, 12, 14, 16, 18, 19]), NOW)
assert.equal(r.weeksActive, 7)
assert.equal(r.medianGapWeeks, 2)
assert.deepEqual(recencyOf(weeks([19]), NOW), { weeksActive: 1, medianGapWeeks: null })

// Done when 1: the top three, with contributors, metrics and source links.
const pool = await dependencyPool(lock, { gh, depsDev, now: NOW })
assert.deepEqual(pool.map((d) => d.name), order.slice(0, 3))
for (const d of pool) {
  assert.ok(d.repoUrl && d.stars && d.sources.depsDev.startsWith('https://deps.dev/npm/'))
  assert.deepEqual(d.contributors.map((c) => c.login), ['alice', 'bob'])
  for (const c of d.contributors) {
    assert.equal(c.mergedPrs90d, 3); assert.equal(c.reviews90d, 4); assert.equal(c.fetchedAt, NOW)
    for (const link of [c.profileUrl, ...Object.values(c.sources)]) assert.ok(link.startsWith('https://github.com/'), link)
    assert.deepEqual(Object.keys(c).sort(), ['fetchedAt', 'id', 'login', 'medianGapWeeks', 'mergedPrs90d', 'profileUrl', 'reviews90d', 'sources', 'weeksActive'], 'no emails, bio or inferred traits')
  }
}
assert.equal(pool[0].contributors[0].weeksActive, 7)

// Done when 2: a suppressed id never appears, even if it comes in from a reader.
const sup = await dependencyPool(lock, { gh, depsDev, now: NOW, suppressed: [11, '22'] })
assert.ok(sup.every((d) => d.contributors.length === 0))
assert.ok(!JSON.stringify(sup).includes('alice'))
const leaked = withoutSuppressed(pool, [11])
assert.ok(leaked.every((d) => d.contributors.every((c) => c.id !== 11)))
const noSearchForSuppressed: string[] = []
await dependencyPool(lock, { gh: async (p) => { noSearchForSuppressed.push(p); return gh(p) }, depsDev, now: NOW, suppressed: [11] })
assert.ok(!noSearchForSuppressed.some((p) => decodeURIComponent(p).includes('alice')), 'a suppressed user is not even looked up')

// Done when 3: the module only reads. No write verb, no comment, mention or message call in its source.
const src = readFileSync(join(here, '..', 'src', 'dep-talent.ts'), 'utf8')
assert.ok(!/method\s*:|\.post\(|\bPOST\b|\bPUT\b|\bPATCH\b|\bDELETE\b|createComment|sendMessage|\/comments|\/dispatches/i.test(src), 'no send/post/comment call')
assert.ok(calls.every((p) => p.startsWith('/repos/') || p.startsWith('/search/issues?')), 'only GitHub reads')

// The shared reader: ETag revalidation and the 202 retry.
const seen: Record<string, string>[] = []
let n = 0
const fakeFetch = (async (_u: string, init: any) => {
  seen.push(init.headers); n++
  const h = (s: number, extra: Record<string, string> = {}) => new Response(s === 304 ? null : JSON.stringify([n]), { status: s, headers: extra })
  if (n === 1) return h(202)
  if (n === 2) return h(200, { etag: '"abc"' })
  return h(304)
}) as unknown as typeof fetch
const reader = makeGh('t', fakeFetch, { conditional: true, retry202: 2, sleep: async () => {} })
assert.deepEqual(await reader('/repos/o/r/stats/contributors'), [2])
assert.deepEqual(await reader('/repos/o/r/stats/contributors'), [2])
assert.equal(seen[2]['If-None-Match'], '"abc"')
assert.equal(seen[0]['If-None-Match'], undefined)
console.log('dep-talent ok')

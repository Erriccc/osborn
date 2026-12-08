// discover-peers skill (#967): read-only, opt-outs never appear, no score or rank, no emails. npx tsx agent/tests/discover-peers.test.ts
import assert from 'node:assert/strict'
import { discoverPeers as discover, parseOptOut, readPeerOptOut } from '../src/discover-peers.js'
import { makeGh } from '../src/repo-match.js'

const repo = (login: string, name: string, extra: any = {}) => ({
  full_name: `${login}/${name}`, html_url: `https://github.com/${login}/${name}`, description: 'voice agent', pushed_at: '2026-12-01T00:00:00Z',
  stargazers_count: 5, forks_count: 1, open_issues_count: 2, license: { spdx_id: 'MIT' }, owner: { login, html_url: `https://github.com/${login}`, email: 'x@y.z' },
  score: 99, ...extra,
})
const pr = (login: string, n: number) => ({ title: `pr ${n}`, html_url: `https://github.com/o/r/pull/${n}`, repository_url: 'https://api.github.com/repos/o/r', pull_request: {}, user: { login, html_url: `https://github.com/${login}` }, updated_at: '2026-12-02T00:00:00Z', comments: 1, state: 'open' })

const calls: string[] = []
const get = async (path: string) => {
  calls.push(path)
  if (path.startsWith('/search/repositories')) return { items: [repo('zed', 'z'), repo('Optout-Person', 'p'), repo('abe', 'a'), repo('dependabot[bot]', 'b'), repo('me', 'osborn')] }
  return { items: [pr('mid', 1), pr('opt-out-person', 2)] }
}

const optOut = parseOptOut('# removed on request\n@Optout-Person\n\nopt-out-person # asked by email\n')
assert.deepEqual([...optOut].sort(), ['opt-out-person', 'optout-person'])

const out = await discover([{ theme: 'voice', queries: ['voice agent'] }], { optOut, self: 'me/osborn', gh: get, sleep: async () => {} })
const people = out.groups[0].matches.map((m: any) => m.person)
assert.deepEqual(people, ['abe', 'mid', 'zed'], 'opted-out, bots and the candidate itself are gone; order is by name')
const text = JSON.stringify(out)
for (const bad of ['email', 'x@y.z', '"score"', 'rank', '99']) assert.ok(!text.includes(bad), `no ${bad} in output`)
assert.ok(out.groups[0].matches.every((m: any) => m.evidence && m.url && m.personUrl), 'link and evidence on every match')

// At least ten distinct matches from a wider mocked result.
const many = async (p: string) => ({ items: Array.from({ length: 8 }, (_, i) => (p.startsWith('/search/repositories') ? repo(`u${i}`, `r${i}`) : pr(`v${i}`, i))) })
const wide = await discover([{ theme: 'a', queries: ['q1'] }, { theme: 'b', queries: ['q2'] }], { gh: many, sleep: async () => {} })
assert.ok(wide.groups.flatMap((g: any) => g.matches).length >= 10)

// Nothing is contacted: every search is a GET to api.github.com (makeGh).
assert.ok(calls.every((c) => c.startsWith('/search/')))
assert.ok(calls.some((c) => c.includes('is%3Aissue')) && calls.some((c) => c.includes('is%3Apr')))
const seen: any[] = []
await makeGh('', (async (u: string, init: any) => { seen.push([new URL(u).origin, init.method ?? 'GET', init.body]); return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) } }) as any)('/search/repositories?q=x')
assert.deepEqual(seen, [['https://api.github.com', 'GET', undefined]])

// A rate limit keeps what was found and notes the rest; a missing opt-out file is empty.
const { RateLimited } = await import('../src/repo-match.js')
let n = 0
const limited = async (p: string) => { if (++n > 3) throw new RateLimited(); return p.startsWith('/search/repositories') ? { items: [repo('abe', 'a')] } : { items: [] } }
const part = await discover([{ theme: 'a', queries: ['q1', 'q2'] }, { theme: 'b', queries: ['q3'] }], { gh: limited, sleep: async () => {} })
assert.equal(part.groups[0].matches.length, 1)
assert.equal(part.notes.length, 1)
assert.equal(readPeerOptOut('/nonexistent/optout.txt').size, 0)
console.log('discover-peers tests passed')

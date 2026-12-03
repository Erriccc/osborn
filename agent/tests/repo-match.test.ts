// Run: npx tsx agent/tests/repo-match.test.ts
// Matching (#564): maintained repos for a topic, scored with evidence; dead repos and "no outside contributions" never appear.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { matchRepos, noOutsideNotice, exclusion, rank, readFacts, RateLimited, WINDOW_DAYS, type GhGet, type RepoFacts } from '../src/repo-match.js'

const NOW = Date.parse('2026-12-01T00:00:00Z')
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString()
const H = 3_600_000

// A fake GitHub: each repo spec drives every endpoint the module reads.
interface Spec { name: string; desc: string; topics?: string[]; lang?: string; pushedDays?: number; archived?: boolean; fork?: boolean; readme?: string; optFile?: string; healthy?: boolean; labels?: string[] }
function fakeGh(specs: Spec[], calls: string[] = []): GhGet {
  const by = new Map(specs.map((s) => [s.name, s]))
  return async (path, raw) => {
    calls.push(path)
    const [p] = path.split('?')
    if (p === '/search/repositories') {
      return { items: specs.map((s) => ({ full_name: s.name, html_url: `https://github.com/${s.name}`, description: s.desc, topics: s.topics || [], language: s.lang || 'TypeScript', stargazers_count: 100, archived: !!s.archived, fork: !!s.fork, has_issues: true, pushed_at: ago(s.pushedDays ?? 2) })) }
    }
    const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(p)!
    const s = by.get(m[1])!
    const rest = m[2] || ''
    const good = s.healthy !== false
    if (rest === '/issues') return [1, 2, 3].map((n) => ({ number: n, created_at: ago(10 + n), comments: 1, author_association: 'NONE', user: { login: `u${n}`, type: 'User' } }))
    if (/^\/issues\/\d+\/comments$/.test(rest)) { const n = Number(rest.split('/')[2]); return good ? [{ created_at: new Date(NOW - (10 + n) * 86_400_000 + 5 * H).toISOString(), user: { login: 'maint', type: 'User' } }] : [{ created_at: new Date(NOW - (10 + n) * 86_400_000 + 30 * 24 * H).toISOString(), user: { login: 'maint', type: 'User' } }] }
    if (rest === '/pulls') return [1, 2, 3, 4].map((n) => ({ created_at: ago(20 + n), closed_at: ago(15), merged_at: good || n === 1 ? new Date(NOW - (20 + n) * 86_400_000 + 6 * H).toISOString() : null, author_association: 'FIRST_TIME_CONTRIBUTOR', user: { type: 'User' } }))
    if (rest === '/commits') return Array.from({ length: good ? 40 : 3 }, (_, i) => ({ committer: { login: `dev${i % (good ? 5 : 1)}` }, author: { login: 'x' } }))
    if (rest === '/releases') return good ? [{ published_at: ago(20) }] : []
    if (rest === '/contents/') return good ? [{ name: 'CONTRIBUTING.md' }, { name: 'AGENTS.md' }, { name: '.devcontainer' }] : [{ name: 'README.md' }]
    if (rest === '/contents/.github') return good ? [{ name: 'ISSUE_TEMPLATE' }, { name: 'workflows' }] : null
    if (rest === '/labels') return [...(good ? ['good first issue', 'help wanted'] : []), ...(s.labels || [])].map((name) => ({ name }))
    if (rest === '/readme') return raw ? s.readme || '# project' : null
    if (rest === '/contents/CONTRIBUTING.md') return null
    if (/^\/contents\/(\.osborn|\.github\/osborn)/.test(rest)) return s.optFile && rest.includes('.osborn/contributions.yml') ? s.optFile : null
    throw new Error('unexpected ' + path)
  }
}
const repos = (topic: string, n: number, extra: Spec[] = []): Spec[] => [...Array.from({ length: n }, (_, i) => ({ name: `org/${topic}-lib${i}`, desc: `A ${topic} toolkit number ${i}`, topics: [topic] })), ...extra]
const dir = () => mkdtempSync(join(tmpdir(), 'repo-match-'))

// Notice detection: real phrasings match, nearby ordinary text does not.
for (const l of ['We are not accepting outside contributions.', 'This project does not accept external pull requests.', 'No external contributions, please.', 'Pull requests are not accepted.', 'AI-generated contributions are not accepted.', 'We no longer accept contributions']) assert.ok(noOutsideNotice(l), l)
for (const l of ['We welcome outside contributions!', 'Contributions are welcome', 'Please accept our apologies for the delay']) assert.equal(noOutsideNotice(l), null, l)

// Done when 1: three topics, at least five repos each, with signals and a link to the evidence.
for (const topic of ['rust', 'database', 'compiler']) {
  const r = await matchRepos(topic, { gh: fakeGh(repos(topic, 7)), dir: dir(), now: NOW })
  assert.ok(r.matches.length >= 5, `${topic}: ${r.matches.length} repos`)
  for (const m of r.matches) {
    const names = m.parts.map((p) => p.signal)
    for (const s of ['First response', 'External PRs merged', 'Commits', 'People who merge', 'Onboarding', 'Agent-friendly', 'Topic fit']) assert.ok(names.includes(s), `${m.repo} lacks ${s}`)
    for (const p of m.parts) { assert.ok(p.link.startsWith(m.url), p.signal); assert.ok(p.value.length > 0) }
    assert.equal(Math.round(m.parts.reduce((s, p) => s + p.points, 0) * 10) / 10, m.score, 'score is exactly the sum of its shown parts')
  }
  assert.ok(r.matches.every((m, i, a) => !i || a[i - 1].score >= m.score), 'ranked')
}

// Done when 2: no activity in 90 days, archived, forks and no-outside notices never appear.
const bad: Spec[] = [
  { name: 'org/stale', desc: 'a rust toolkit', topics: ['rust'], pushedDays: WINDOW_DAYS + 5 },
  { name: 'org/archived', desc: 'a rust toolkit', topics: ['rust'], archived: true },
  { name: 'org/fork', desc: 'a rust toolkit', topics: ['rust'], fork: true },
  { name: 'org/closed', desc: 'a rust toolkit', topics: ['rust'], readme: '# Closed\nWe are not accepting outside contributions.' },
  { name: 'org/optout', desc: 'a rust toolkit', topics: ['rust'], optFile: 'allow: false\n' },
  { name: 'org/labelout', desc: 'a rust toolkit', topics: ['rust'], labels: ['osborn:no'] },
]
const r2 = await matchRepos('rust', { gh: fakeGh(repos('rust', 6, bad)), dir: dir(), now: NOW })
const shown = new Set(r2.matches.map((m) => m.repo))
for (const b of bad) { assert.ok(!shown.has(b.name), `${b.name} must not appear`); assert.ok(r2.excluded.some((e) => e.repo === b.name), `${b.name} is explained`) }
assert.match(r2.excluded.find((e) => e.repo === 'org/closed')!.reason, /not accepting outside contributions/)
assert.match(r2.excluded.find((e) => e.repo === 'org/stale')!.reason, /no activity in 90 days/)

// A project with quiet commits but a recent push still needs commits in the window.
const f0: RepoFacts = (await readFacts(fakeGh(repos('rust', 1)), { full_name: 'org/rust-lib0', pushed_at: ago(1) }, NOW))
assert.equal(exclusion({ ...f0, commits: 0 }, NOW), `no activity in ${WINDOW_DAYS} days`)

// Opt-in outranks a healthier repo; opt-out beats opt-in on the same repo.
const ranked = await matchRepos('rust', { gh: fakeGh([...repos('rust', 5), { name: 'org/rust-optin', desc: 'rust', topics: ['rust'], healthy: false, optFile: 'allow: true\n' }]), dir: dir(), now: NOW })
assert.equal(ranked.matches[0].repo, 'org/rust-optin'); assert.ok(ranked.matches[0].optIn)
assert.ok(ranked.matches[0].score < ranked.matches[1].score, 'ranked first by opt-in alone')
const both = await matchRepos('rust', { gh: fakeGh([...repos('rust', 5), { name: 'org/both', desc: 'rust', optFile: 'allow: true\n', labels: ['osborn:no'] }]), dir: dir(), now: NOW })
assert.ok(!both.matches.some((m) => m.repo === 'org/both'))

// Health separates repos: a slow, mostly-closed repo scores below a responsive one.
const mix = rank('rust', '', [await readFacts(fakeGh([{ name: 'a/good', desc: 'rust' }]), { full_name: 'a/good', description: 'rust', pushed_at: ago(1) }, NOW), await readFacts(fakeGh([{ name: 'a/slow', desc: 'rust', healthy: false }]), { full_name: 'a/slow', description: 'rust', pushed_at: ago(1) }, NOW)], NOW)
assert.deepEqual(mix.matches.map((m) => m.repo), ['a/good', 'a/slow'])

// Cache: a second request reads no repo again; the topic is required; a rate limit gives a partial result with a note.
const cdir = dir(); const calls: string[] = []
await matchRepos('rust', { gh: fakeGh(repos('rust', 5), calls), dir: cdir, now: NOW })
const first = calls.length
await matchRepos('rust', { gh: fakeGh(repos('rust', 5), calls), dir: cdir, now: NOW })
assert.ok(calls.length - first <= 3, `second run only searches (${calls.length - first} calls)`)
assert.equal((await matchRepos('the and', { gh: fakeGh([]), dir: dir(), now: NOW })).matches.length, 0)
const limited: GhGet = async (p) => { if (p.startsWith('/search')) return { items: repos('rust', 3).map((s) => ({ full_name: s.name, description: s.desc, pushed_at: ago(1) })) }; throw new RateLimited() }
const rl = await matchRepos('rust', { gh: limited, dir: dir(), now: NOW })
assert.equal(rl.matches.length, 0); assert.ok(rl.notes.some((n) => /rate limit/i.test(n)))

console.log('repo-match: ok')

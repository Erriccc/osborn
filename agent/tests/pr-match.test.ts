// Run: npx tsx agent/tests/pr-match.test.ts
// PR matcher (#624): 5+ matches with a URL and a reason; issues the PR may solve and similar PRs elsewhere;
// own PR never listed; opted-out repos never appear; no @mention in output; read-only.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { matchPr, renderPrComment } from '../src/pr-match.js'
import type { GhGet } from '../src/repo-match.js'

const NOW = Date.parse('2026-12-01T00:00:00Z')
const ago = (d: number) => new Date(NOW - d * 86_400_000).toISOString()
const calls: string[] = []
const api = (r: string) => `https://api.github.com/repos/${r}`
const iss = (repo: string, n: number, title: string) => ({ number: n, title, state: 'open', html_url: `https://github.com/${repo}/issues/${n}`, repository_url: api(repo), user: { login: `rep${n}`, type: 'User' }, created_at: ago(5), updated_at: ago(2), labels: [{ name: 'bug' }], body: 'borrow checker lifetimes panic' })
const pr = (repo: string, n: number, title: string, login: string) => ({ number: n, title, state: 'open', html_url: `https://github.com/${repo}/pull/${n}`, repository_url: api(repo), pull_request: { url: `${api(repo)}/pulls/${n}` }, user: { login, type: 'User' }, created_at: ago(5), updated_at: ago(2), labels: [], body: 'fix borrow checker lifetimes panic' })
const searchItems = [
  iss('own/repo', 5, 'Borrow checker lifetimes panic'), // the PR's own number: never listed
  { ...pr('own/repo', 5, 'Fix borrow checker lifetimes panic', 'me') },
  iss('own/repo', 20, 'Borrow checker panic on lifetimes'),
  iss('own/repo', 21, 'Lifetimes borrow checker crash'),
  iss('upstream/core', 30, 'Borrow checker lifetimes panic in core'),
  iss('upstream/core', 31, 'Panic from borrow checker lifetimes'),
  iss('upstream/core', 32, 'Lifetimes panic checker borrow'),
  pr('other/rustc-tools', 7, 'Fix borrow checker lifetimes panic', 'carol'),
  pr('third/lint', 8, 'Handle borrow checker lifetimes panic', 'dave'),
  iss('closed/rust-shut', 9, 'Borrow checker lifetimes panic'),
  pr('closed/rust-shut', 10, 'Borrow checker lifetimes panic fix', 'erin'),
]
const gh: GhGet = async (path, raw) => {
  calls.push(path)
  const [p] = path.split('?')
  if (p === '/search/issues') return { items: searchItems }
  if (p === '/search/repositories') return { items: [] }
  const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(p)!
  const rest = m[2] || ''
  if (rest === '/readme') return raw ? (m[1].startsWith('closed/') ? 'We are not accepting outside contributions.' : '# project') : null
  if (/^\/(issues|pulls)\/\d+$/.test(rest)) return null
  if (rest === '/issues' || rest === '/pulls' || rest === '/commits' || rest === '/releases' || rest === '/labels') return []
  if (rest.startsWith('/contents')) return []
  return null
}

const prIn = { title: 'Fix borrow checker lifetimes panic', body: 'Fixes the panic on nested lifetimes. cc @alice, uses @scope/pkg.', labels: ['bug'], repo: 'own/repo', number: 5 }
const res = await matchPr(prIn, { gh, dir: mkdtempSync(join(tmpdir(), 'pr-match-')), now: NOW, limit: 10 })
assert.ok(res.matches.length >= 5, `${res.matches.length} matches`)
for (const m of res.matches) {
  assert.match(m.url, /^https:\/\/github\.com\//, m.url)
  assert.ok(m.reason.trim().length > 5, `reason for ${m.url}`)
  assert.ok(m.kind === 'issue' || m.kind === 'pr', m.kind)
}
assert.ok(res.matches.some((m) => m.kind === 'issue'), 'has an issue the PR may solve')
assert.ok(res.matches.some((m) => m.kind === 'pr'), 'has a similar PR')

// Own PR number is never listed, in its own repo.
assert.ok(!res.matches.some((m) => m.url === 'https://github.com/own/repo/issues/5' || m.url === 'https://github.com/own/repo/pull/5'))
// Issues come from the PR's repo and upstream; similar PRs only from other repos.
assert.ok(res.matches.some((m) => m.url.includes('upstream/core/issues/')))
for (const m of res.matches.filter((x) => x.kind === 'pr')) assert.ok(!m.url.includes('own/repo'), 'similar PRs are in other repos')
// Opted-out repos never appear.
assert.ok(!res.matches.some((m) => m.url.includes('closed/rust-shut')))
// A similar PR's reason names the author's profile URL.
const similar = res.matches.find((m) => m.url.includes('other/rustc-tools'))
assert.ok(similar && similar.reason.includes('https://github.com/carol'), similar?.reason)

// Rendered comment: links, reasons, no @ followed by a name.
const md = renderPrComment(res)
assert.ok(!/@[A-Za-z0-9_-]/.test(md), md)
for (const m of res.matches) assert.ok(md.includes(m.url), m.url)
assert.ok(!/@[A-Za-z0-9_-]/.test(renderPrComment({ matches: [{ kind: 'pr', title: '@bob/lib#1 @carol hi', url: 'https://github.com/bob/lib/pull/1', reason: 'cc @dave' }], notes: ['@erin'] })))

// Read-only: only GET-style reads through the reader; no write or comment call in the source.
assert.ok(calls.length > 0 && calls.every((p) => p.startsWith('/search/') || p.startsWith('/repos/')), calls.join('\n'))
const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'pr-match.ts'), 'utf8')
assert.ok(!/method\s*:\s*['"](POST|PUT|PATCH|DELETE)|\.post\(|createComment|\/stargazers|\/following|\/starred/i.test(src), 'no write call')

assert.deepEqual((await matchPr({ title: 'a the', body: '', repo: 'own/repo', number: 5 }, { gh, now: NOW })).matches, [])
console.log('pr-match ok')

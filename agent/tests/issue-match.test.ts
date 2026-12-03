// Run: npx tsx agent/tests/issue-match.test.ts
// Issue matcher core (#874): 5+ matches with a URL and a reason; an opted-out repo is never proposed;
// the rendered comment has no @mention; nothing is written to GitHub.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { matchIssue, renderComment, noMentions, topicWords } from '../src/issue-match.js'
import type { GhGet } from '../src/repo-match.js'

const NOW = Date.parse('2026-12-01T00:00:00Z')
const ago = (d: number) => new Date(NOW - d * 86_400_000).toISOString()
const H = 3_600_000
const names = [...Array.from({ length: 7 }, (_, i) => `org/rust-lib${i}`), 'closed/rust-shut']
const calls: string[] = []
const gh: GhGet = async (path, raw) => {
  calls.push(path)
  const [p] = path.split('?')
  if (p === '/search/repositories') return { items: names.map((n) => ({ full_name: n, html_url: `https://github.com/${n}`, description: 'A rust compiler toolkit', topics: ['rust'], language: 'Rust', stargazers_count: 50, archived: false, fork: false, has_issues: true, pushed_at: ago(2) })) }
  if (p === '/search/issues') return { items: [
    { number: 7, title: 'Compiler borrow checker panic on nested lifetimes', html_url: 'https://github.com/other/rustc-tools/issues/7', repository_url: 'https://api.github.com/repos/other/rustc-tools' },
    { number: 9, title: 'Compiler borrow checker lifetimes crash', html_url: 'https://github.com/closed/rust-shut/issues/9', repository_url: 'https://api.github.com/repos/closed/rust-shut' },
    { number: 11, title: 'Compiler borrow checker lifetimes', html_url: 'https://github.com/own/repo/issues/11', repository_url: 'https://api.github.com/repos/own/repo' },
  ] }
  const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(p)!
  const rest = m[2] || ''
  if (rest === '/issues') return [1, 2, 3].map((n) => ({ number: n, created_at: ago(10 + n), comments: 1, author_association: 'NONE', user: { login: `u${n}`, type: 'User' } }))
  if (/^\/issues\/\d+\/comments$/.test(rest)) { const n = Number(rest.split('/')[2]); return [{ created_at: new Date(NOW - (10 + n) * 86_400_000 + 5 * H).toISOString(), user: { login: 'maint', type: 'User' } }] }
  if (rest === '/pulls') return [1, 2].map((n) => ({ created_at: ago(20 + n), closed_at: ago(15), merged_at: ago(15), author_association: 'CONTRIBUTOR', user: { type: 'User' } }))
  if (rest === '/commits') return Array.from({ length: 12 }, (_, i) => ({ committer: { login: `dev${i % 3}` }, author: { login: `dev${i % 3}`, type: 'User' } }))
  if (rest === '/releases') return [{ published_at: ago(20) }]
  if (rest === '/contents/') return [{ name: 'CONTRIBUTING.md' }, { name: 'AGENTS.md' }]
  if (rest === '/contents/.github') return [{ name: 'workflows' }]
  if (rest === '/labels') return [{ name: 'good first issue' }]
  if (rest === '/readme') return raw ? (m[1].startsWith('closed/') ? 'We are not accepting outside contributions.' : '# project') : null
  return null
}

const issue = { title: 'Rust compiler crashes on borrow checker lifetimes', body: 'The rust compiler panics when the borrow checker handles nested lifetimes. @alice please look. Using @scope/pkg 1.2.', labels: ['bug'], repo: 'own/repo' }
assert.deepEqual(topicWords(issue), ['rust', 'compiler', 'borrow', 'checker'], 'five title words tie; the earliest win')

const res = await matchIssue(issue, { gh, dir: mkdtempSync(join(tmpdir(), 'issue-match-')), now: NOW })
assert.ok(res.matches.length >= 5, `${res.matches.length} matches`)
for (const m of res.matches) { assert.match(m.url, /^https:\/\/github\.com\//); assert.ok(m.reason.length > 5, m.title) }
for (const k of ['issue', 'repo', 'maintainer']) assert.ok(res.matches.some((m) => m.kind === k), `has a ${k} match`)

// Opted-out and own repos are never proposed.
assert.ok(!res.matches.some((m) => m.url.includes('closed/rust-shut') || m.url.includes('own/repo')))

// The comment: links and reasons, profiles as URLs, no @ followed by a login.
const md = renderComment(res)
assert.ok(!/@[A-Za-z0-9_-]/.test(md), md)
assert.ok(md.includes('https://github.com/dev0'))
assert.equal(noMentions('ping @alice and @scope/pkg'), 'ping alice and scope/pkg')
assert.ok(!/@[A-Za-z0-9_-]/.test(renderComment({ matches: [{ kind: 'issue', title: '@bob/lib#1 @carol hi', url: 'https://github.com/bob/lib/issues/1', reason: 'cc @dave' }], notes: ['@erin'] })))

// Read-only: only GET-style reads through the reader, and no write or comment call in the source.
assert.ok(calls.every((p) => p.startsWith('/search/') || p.startsWith('/repos/')))
const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'issue-match.ts'), 'utf8')
assert.ok(!/method\s*:|\.post\(|createComment|sendMessage|\/comments|\/stargazers|\/following|\/starred/i.test(src), 'no write call')
assert.deepEqual((await matchIssue({ title: 'a the', body: '' }, { gh, now: NOW })).matches, [])
console.log('issue-match ok')

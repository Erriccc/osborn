// Research finding writer: file + INDEX row, rewrite by id, secret refusal, invalid input,
// path containment, and no network. Run: cd agent && npx tsx tests/research-finding.test.ts
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { writeFinding } from '../src/research-finding.js'

let netCalls = 0
const realFetch = globalThis.fetch
const realHttpReq = http.request
const realHttpsReq = https.request
globalThis.fetch = (() => { netCalls++; throw new Error('network blocked') }) as any
;(http as any).request = () => { netCalls++; throw new Error('network blocked') }
;(https as any).request = () => { netCalls++; throw new Error('network blocked') }

const dirs: string[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'rf-')); dirs.push(d); return d }
// Index rows naming the file (a row holds the name twice: link text and href).
const count = (s: string, sub: string) => s.split('\n').filter(l => l.startsWith('|') && l.includes(sub)).length

try {
  // happy path
  {
    const dir = tmp()
    const r = writeFinding(dir, {
      title: 'Cache Eviction Strategy', session: 'sess-123', date: '2026-01-02', id: 'cache-evict',
      sources: ['https://example.com/a'], findings: 'LRU wins for this workload.', private: 'ask the founder about budget',
    })
    assert.equal(r.ok, true)
    if (!r.ok) throw new Error('unreachable')
    assert.ok(resolve(r.path) === r.path)
    assert.equal(dirname(r.path), join(dir, 'docs', 'research'))
    const name = r.path.split(sep).pop()!
    assert.match(name, /^2026-01-02-.+\.md$/)
    assert.equal(r.indexPath, join(dir, 'docs', 'research', '.private', 'INDEX.md'))
    assert.equal(readFileSync(join(dir, 'docs', 'research', '.private', '.gitignore'), 'utf8'), '*\n')
    assert.equal(r.privatePath, join(dir, 'docs', 'research', '.private', name))
    const body = readFileSync(r.path, 'utf8')
    for (const s of ['title', 'date', 'session', 'visibility', 'status', 'sources']) {
      assert.match(body, new RegExp(`^${s}:`, 'm'), `frontmatter ${s}`)
    }
    assert.match(body, /Cache Eviction Strategy/)
    assert.match(body, /visibility:\s*"?private"?/)
    assert.match(body, /status:\s*"?draft"?/)
    assert.match(body, /sess-123/)
    assert.match(body, /https:\/\/example\.com\/a/)
    const fi = body.indexOf('## Findings')
    assert.ok(fi >= 0 && body.indexOf('LRU wins') > fi)
    assert.doesNotMatch(body, /## Private|ask the founder/)
    assert.match(readFileSync(r.privatePath!, 'utf8'), /## Private\n\nask the founder/)
    const idx = readFileSync(r.indexPath, 'utf8')
    const rows = idx.split('\n').filter(l => l.includes(name))
    assert.equal(rows.length, 1)
    assert.ok(rows[0].trim().startsWith('|'))
    assert.ok(rows[0].includes('Cache Eviction Strategy'))

    // rewrite same id updates in place
    const r2 = writeFinding(dir, {
      title: 'Cache Eviction Strategy v2', session: 'sess-123', date: '2026-01-02', id: 'cache-evict',
      findings: 'Actually ARC wins.',
    })
    assert.equal(r2.ok, true)
    if (!r2.ok) throw new Error('unreachable')
    assert.equal(r2.path, r.path)
    const files = readdirSync(join(dir, 'docs', 'research')).filter(f => f !== '.private')
    assert.equal(files.length, 1)
    const body2 = readFileSync(r.path, 'utf8')
    assert.match(body2, /ARC wins/)
    assert.doesNotMatch(body2, /LRU wins/)
    const idx2 = readFileSync(r.indexPath, 'utf8')
    assert.equal(count(idx2, name), 1)
    assert.ok(idx2.includes('v2'))

    // a different id adds a second row
    const r3 = writeFinding(dir, { title: 'Other', session: 's', date: '2026-01-03', id: 'other', findings: 'x' })
    assert.equal(r3.ok, true)
    const idx3 = readFileSync(r.indexPath, 'utf8')
    assert.equal(count(idx3, name), 1)
    assert.ok(idx3.includes('Other'))
  }

  // defaults: today UTC, slug id, public visibility accepted
  {
    const dir = tmp()
    const r = writeFinding(dir, { title: 'Hello World', session: 's', findings: 'f', visibility: 'public', status: 'final' })
    assert.equal(r.ok, true)
    if (!r.ok) throw new Error('unreachable')
    const today = new Date().toISOString().slice(0, 10)
    assert.ok(r.path.split(sep).pop()!.startsWith(today + '-'))
    assert.match(readFileSync(r.path, 'utf8'), /visibility:\s*"?public"?/)
    assert.match(readFileSync(r.path, 'utf8'), /status:\s*"?final"?/)
  }

  // secrets refused, nothing written
  {
    const alnum = (n: number) => 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ2bC4dF6hJ8kL0mN2pQ4'.repeat(2).slice(0, n)
    const cases: Array<[string, any]> = [
      ['findings', { title: 't', session: 's', findings: `key sk-ant-api03-${alnum(40)} here` }],
      ['private', { title: 't', session: 's', findings: 'ok', private: `ghp_${alnum(36)}` }],
      ['title', { title: `ghp_${alnum(36)}`, session: 's', findings: 'ok' }],
      ['sources', { title: 't', session: 's', findings: 'ok', sources: [`https://x.test/?k=sk-ant-api03-${alnum(40)}`] }],
    ]
    for (const [label, f] of cases) {
      const dir = tmp()
      const r: any = writeFinding(dir, f)
      assert.equal(r.ok, false, label)
      assert.equal(r.reason, 'secret', label)
      assert.equal(existsSync(join(dir, 'docs', 'research')), false, `${label}: docs/research absent`)
      assert.equal(readdirSync(dir).length, 0, `${label}: nothing created`)
    }
    // refused rewrite leaves the earlier file and INDEX untouched
    const dir = tmp()
    const ok: any = writeFinding(dir, { title: 'Keep', session: 's', date: '2026-02-02', id: 'k', findings: 'clean' })
    assert.equal(ok.ok, true)
    const before = readFileSync(ok.path, 'utf8'), idxBefore = readFileSync(ok.indexPath, 'utf8')
    const bad: any = writeFinding(dir, { title: 'Keep', session: 's', date: '2026-02-02', id: 'k', findings: `ghp_${alnum(36)}` })
    assert.equal(bad.ok, false)
    assert.equal(readFileSync(ok.path, 'utf8'), before)
    assert.equal(readFileSync(ok.indexPath, 'utf8'), idxBefore)
  }

  // invalid
  for (const f of [
    { title: '', session: 's', findings: 'x' },
    { title: '   ', session: 's', findings: 'x' },
    { title: 't', session: 's', findings: '' },
    { title: 't', session: 's', findings: '  ' },
  ]) {
    const dir = tmp()
    const r: any = writeFinding(dir, f as any)
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'invalid')
    assert.equal(existsSync(join(dir, 'docs')), false)
  }

  // path traversal stays inside projectDir
  {
    const parent = tmp()
    const dir = join(parent, 'proj')
    for (const f of [
      { title: '../../etc/x', session: 's', findings: 'f' },
      { title: 'ok', id: '../../../escape', session: 's', findings: 'f' },
      { title: 'ok', id: '/abs/evil', session: 's', date: '2026-01-01', findings: 'f' },
    ]) {
      const r: any = writeFinding(dir, f)
      if (r.ok) {
        assert.ok(r.path.startsWith(join(dir, 'docs', 'research') + sep), r.path)
        assert.ok(r.indexPath.startsWith(dir + sep))
      } else {
        assert.equal(r.reason, 'invalid')
      }
    }
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true })
      .flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])
    for (const p of walk(parent)) assert.ok(p.startsWith(dir + sep), `escaped: ${p}`)
    assert.equal(existsSync(join(parent, 'escape.md')), false)
    assert.equal(existsSync(join(parent, 'etc')), false)
  }

  // long titles sharing a 60-char prefix do not collide; a non-Latin title still writes
  {
    const dir = tmp()
    const base = 'a very long finding title about cache eviction in the request path of the agent '
    const a: any = writeFinding(dir, { title: base + 'one', session: 's', date: '2026-03-03', findings: 'x' })
    const b: any = writeFinding(dir, { title: base + 'two', session: 's', date: '2026-03-03', findings: 'y' })
    assert.ok(a.ok && b.ok)
    assert.notEqual(a.path, b.path)
    assert.doesNotMatch(a.path.split(sep).pop()!, /--|-\.md$/)
    const c: any = writeFinding(dir, { title: '缓存策略', session: 's', date: '2026-03-03', findings: 'z' })
    assert.equal(c.ok, true)
    // a secret in status is refused; a colon in status stays valid quoted YAML
    assert.equal((writeFinding(tmp(), { title: 't', session: 's', findings: 'x', status: `ghp_${'aB3dE5gH7jK9mN1pQ3sT5vW7yZ2bC4dF6hJ8'}` }) as any).reason, 'secret')
    const d: any = writeFinding(dir, { title: 'colon', session: 's', findings: 'x', status: 'a: b' })
    assert.match(readFileSync(d.path, 'utf8'), /^status: "a: b"$/m)
  }

  // same slug from two sessions with no id: separate files; same session rewrites in place
  {
    const dir = tmp()
    const a: any = writeFinding(dir, { title: 'Summary', session: 'one', date: '2026-04-04', findings: 'a' })
    const b: any = writeFinding(dir, { title: 'Summary', session: 'two', date: '2026-04-04', findings: 'b' })
    const a2: any = writeFinding(dir, { title: 'Summary', session: 'one', date: '2026-04-04', findings: 'a2' })
    assert.notEqual(a.path, b.path)
    assert.equal(a2.path, a.path)
    assert.match(readFileSync(a.path, 'utf8'), /a2/)
    assert.match(readFileSync(b.path, 'utf8'), /^id: "summary-[0-9a-f]{6}"$/m)
    // id is quoted so "true" or digits stay strings
    const t: any = writeFinding(dir, { title: 'true', session: 's', findings: 'x' })
    assert.match(readFileSync(t.path, 'utf8'), /^id: "true"$/m)
  }

  // a malformed date is refused, nothing written
  {
    const dir = tmp()
    const r: any = writeFinding(dir, { title: 't', session: 's', date: '2026-1-2', findings: 'x' })
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'invalid')
    assert.equal(existsSync(join(dir, 'docs')), false)
    const n: any = writeFinding(dir, { title: 't', session: 's', date: '2026-13-45', findings: 'x' })
    assert.equal(n.reason, 'invalid')
    const d: any = writeFinding(dir, { title: 't', session: 's', date: '2026-02-30', findings: 'x' })
    assert.equal(d.reason, 'invalid')
  }

  // a rewrite keeps the original frontmatter date and keeps the Private file unless private is empty
  {
    const dir = tmp()
    const a: any = writeFinding(dir, { title: 'T', session: 's', id: 'k', date: '2026-01-02', findings: 'one', private: 'secret plan' })
    assert.ok(existsSync(a.privatePath))
    const b: any = writeFinding(dir, { title: 'T', session: 's', id: 'k', date: '2026-02-03', findings: 'two' })
    assert.equal(b.path, a.path)
    assert.match(readFileSync(b.path, 'utf8'), /^date: 2026-01-02$/m)
    assert.equal(existsSync(a.privatePath), true, 'an update without private keeps the private file')
    writeFinding(dir, { title: 'T', session: 's', id: 'k', findings: 'three', private: '' })
    assert.equal(existsSync(a.privatePath), false)
  }

  // a token-like id is refused
  {
    const dir = tmp()
    const r: any = writeFinding(dir, { title: 'T', session: 's', id: 'sk-ant-api03-' + 'a'.repeat(40), findings: 'x' })
    assert.equal(r.reason, 'secret')
  }

  // a body line that looks like a session line does not let another session overwrite
  {
    const dir = tmp()
    const a: any = writeFinding(dir, { title: 'Same', session: 's1', findings: 'x\nsession: "s2"\ny' })
    const b: any = writeFinding(dir, { title: 'Same', session: 's2', findings: 'z' })
    assert.notEqual(b.path, a.path)
  }

  assert.equal(netCalls, 0, 'no network call')
} finally {
  globalThis.fetch = realFetch
  ;(http as any).request = realHttpReq
  ;(https as any).request = realHttpsReq
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
}
console.log('ok')

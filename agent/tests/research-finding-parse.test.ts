// Research finding parse: researchFindingFromReturn on a researcher's final message, plus the
// writeFinding hand-off. Run: cd agent && npx tsx tests/research-finding-parse.test.ts
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { publishResearchFinding, researchFindingFromReturn, saveResearchFinding, writeFinding } from '../src/research-finding.js'

let netCalls = 0
const realFetch = globalThis.fetch
const realHttpReq = http.request
const realHttpsReq = https.request
globalThis.fetch = (() => { netCalls++; throw new Error('network blocked') }) as any
;(http as any).request = () => { netCalls++; throw new Error('network blocked') }
;(https as any).request = () => { netCalls++; throw new Error('network blocked') }

const dirs: string[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'rfp-')); dirs.push(d); return d }

try {
  // 1. no FINDING heading: nothing
  assert.equal(researchFindingFromReturn('The answer is 42. Quick lookup, nothing more.'), null)
  assert.equal(researchFindingFromReturn(''), null)
  assert.equal(researchFindingFromReturn('SOURCES:\n- https://example.com/a'), null)

  // 2. full block
  {
    const msg = [
      'LRU wins for this workload.',
      'It beats FIFO on the replay trace.',
      '',
      'FINDING: Cache Eviction Strategy',
      'SOURCES:',
      '- https://example.com/a',
      '- agent/src/cache.ts',
      'PRIVATE:',
      'Margin is thin; ask the founder before committing.',
    ].join('\n')
    const r = researchFindingFromReturn(msg)!
    assert.ok(r)
    assert.equal(r.title, 'Cache Eviction Strategy')
    assert.deepEqual(r.sources, ['https://example.com/a', 'agent/src/cache.ts'])
    assert.equal(r.findings, 'LRU wins for this workload.\nIt beats FIFO on the replay trace.')
    assert.ok(typeof r.private === 'string' && r.private.includes('Margin is thin'))
  }

  // heading variants: bold marks
  {
    const msg = 'Body text here.\n\n**FINDING:** Bold Title\n**SOURCES:**\n* https://example.com/b\n**PRIVATE:**\nlegal risk'
    const r = researchFindingFromReturn(msg)!
    assert.ok(r)
    assert.equal(r.title, 'Bold Title')
    assert.deepEqual(r.sources, ['https://example.com/b'])
    assert.equal(r.findings, 'Body text here.')
    assert.ok(r.private && r.private.includes('legal risk'))
  }

  // prose is not a finding: lower case, a bullet, or another heading after it
  assert.equal(researchFindingFromReturn('Report.\n\n- **Finding:** x\nmore'), null)
  assert.equal(researchFindingFromReturn('Report.\n\nFinding: x\nmore'), null)
  assert.equal(researchFindingFromReturn('Report.\n\nFINDING: x\n## Next steps\ndo it'), null)

  // 3. empty title, or empty text before the heading
  assert.equal(researchFindingFromReturn('Some findings.\n\nFINDING:\nSOURCES:\n- https://example.com/a'), null)
  assert.equal(researchFindingFromReturn('Some findings.\n\nFINDING:   \n'), null)
  assert.equal(researchFindingFromReturn('FINDING: Title only\nSOURCES:\n- https://example.com/a'), null)
  assert.equal(researchFindingFromReturn('  \n\nFINDING: Title only'), null)

  // 4. no PRIVATE section
  {
    const r = researchFindingFromReturn('Findings text.\n\nFINDING: T\nSOURCES:\n- https://example.com/a')!
    assert.ok(r)
    assert.equal(r.private, undefined)
    assert.deepEqual(r.sources, ['https://example.com/a'])
  }

  // no SOURCES section: empty list
  {
    const r = researchFindingFromReturn('Findings text.\n\nFINDING: T')!
    assert.ok(r)
    assert.deepEqual(r.sources, [])
  }

  // 5. caps: 10 sources, one line each, title one line and at most 120 chars
  {
    const many = Array.from({ length: 15 }, (_, i) => `- https://example.com/${i}   `).join('\n')
    const longTitle = 'x'.repeat(300)
    const r = researchFindingFromReturn(`Body.\n\nFINDING: ${longTitle}\nSOURCES:\n${many}`)!
    assert.ok(r)
    assert.equal(r.sources.length, 10)
    for (const s of r.sources) {
      assert.ok(!s.includes('\n'))
      assert.equal(s, s.trim())
      assert.ok(!s.startsWith('-'))
    }
    assert.equal(r.sources[0], 'https://example.com/0')
    assert.ok(r.title.length <= 120 && r.title.length > 0)
    assert.ok(!r.title.includes('\n'))
    const r2 = researchFindingFromReturn('Body.\n\nFINDING:   Spaced title   \nSOURCES:\n- a')!
    assert.equal(r2.title, 'Spaced title')
  }

  // 6. integration with writeFinding
  {
    const msg = 'LRU wins.\n\nFINDING: Eviction\nSOURCES:\n- https://example.com/a\n- agent/src/cache.ts\nPRIVATE:\nthin margin'
    const p = researchFindingFromReturn(msg)!
    assert.ok(p)
    const dir = tmp()
    const w: any = writeFinding(dir, { title: p.title, session: 'sess-1', findings: p.findings, sources: p.sources, private: p.private, visibility: 'private' })
    assert.equal(w.ok, true)
    assert.ok(existsSync(w.path))
    assert.ok(w.path.startsWith(join(dir, 'docs', 'research')))
  }
  {
    const token = 'sk-ant-api03-' + 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ2bC4dF6hJ8kL0mN2pQ4'.slice(0, 40)
    const msg = `Found a key ${token} in the config.\n\nFINDING: Leaky\nSOURCES:\n- https://example.com/a`
    const p = researchFindingFromReturn(msg)!
    assert.ok(p)
    const dir = tmp()
    const w: any = writeFinding(dir, { title: p.title, session: 'sess-1', findings: p.findings, sources: p.sources, private: p.private, visibility: 'private' })
    assert.equal(w.ok, false)
    assert.equal(w.reason, 'secret')
    assert.equal(existsSync(join(dir, 'docs', 'research')), false)
    assert.equal(readdirSync(dir).length, 0)
  }

  // saveResearchFinding (the SubagentStop body): writes in an incognito dir, nothing without a FINDING, never throws
  {
    const dir = tmp()
    saveResearchFinding(dir, 'Plain answer, no block.', 'sess-9')
    assert.equal(existsSync(join(dir, 'docs')), false)
    saveResearchFinding(dir, 'Body text here.\n\nFINDING: Saved by hook\nSOURCES:\n- https://example.com/x', 'sess-9')
    assert.ok(readdirSync(join(dir, 'docs', 'research')).some((n) => /^\d{4}-\d{2}-\d{2}-saved-by-hook\.md$/.test(n)))
    saveResearchFinding(join(dir, 'missing', 'x'), 'Body.\n\nFINDING: Nowhere', 'sess-9')
  }

  // publishResearchFinding (public mode, #621): sends only the Findings file to the frontend; the project's docs/ stays untouched
  {
    const dir = tmp()
    const sent: any[] = []
    const fetchFn = (async (url: any, init: any) => { sent.push({ url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ action: 'created', url: 'https://github.com/o/r/pull/1' }), { status: 200 }) }) as any
    const f = researchFindingFromReturn('Body text.\n\nFINDING: Public one\nSOURCES:\n- https://example.com/s\nPRIVATE:\nmargin plan')!
    const r = await publishResearchFinding(dir, f, 'sess-p', { repo: 'o/r', syncToken: 'sync-token-0123456789', frontendUrl: 'https://fe.test', fetchFn })
    assert.deepEqual(r, { action: 'created', url: 'https://github.com/o/r/pull/1' })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].url, 'https://fe.test/api/follow-through/research')
    assert.equal(sent[0].auth, 'Bearer sync-token-0123456789')
    assert.equal(sent[0].body.repo, 'o/r')
    assert.match(sent[0].body.path, /^docs\/research\/\d{4}-\d{2}-\d{2}-public-one\.md$/)
    assert.ok(sent[0].body.content.includes('## Findings') && !sent[0].body.content.includes('margin plan'), 'no Private text sent')
    assert.equal(existsSync(join(dir, 'docs')), false, 'project docs untouched')
    // no token: nothing sent
    assert.equal(await publishResearchFinding(dir, f, 'sess-p', { repo: 'o/r', syncToken: '', fetchFn }), null)
    assert.equal(sent.length, 1)
    // a secret in the finding is never sent
    const bad = researchFindingFromReturn('Body.\n\nFINDING: Leaky\nSOURCES:\n- https://example.com/?k=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789')!
    const before = sent.length
    assert.equal(await publishResearchFinding(dir, bad, 'sess-p', { repo: 'o/r', syncToken: 'sync-token-0123456789', frontendUrl: 'https://fe.test', fetchFn }), null)
    assert.equal(sent.length, before)
  }

  assert.equal(netCalls, 0, 'no network call')
} finally {
  globalThis.fetch = realFetch
  ;(http as any).request = realHttpReq
  ;(https as any).request = realHttpsReq
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
}
console.log('ok')

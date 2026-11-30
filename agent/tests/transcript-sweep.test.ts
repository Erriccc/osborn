import assert from 'node:assert/strict'
import { sweepTranscripts, render, clean, judge } from '../../scripts/transcript-sweep.js'

const now = Date.parse('2026-11-30T00:00:00Z')
const at = (d: number) => new Date(now - d * 864e5).toISOString()
const item = (text: string, d: number, extra: any = {}) =>
  ({ id: text, kind: 'ask', text, source: 'explicit', origin: 'user_mic', fg: true, at: at(d), open: true, ...extra })
const ev = [
  { kind: 'pr' as const, ref: '#9', text: 'Add retry backoff to the webhook sender', at: now - 1 * 864e5, url: 'https://x/9' },
  { kind: 'commit' as const, ref: 'abc12345', text: 'Tweak webhook docs', at: now - 1 * 864e5 },
]
const r = sweepTranscripts({
  now,
  ledgers: [
    { sessionId: 'aaaaaaaa-1', cwd: '/home/u/proj', evidence: ev, items: [
      item('add retry backoff to the webhook sender', 3),
      item('webhook docs need a pass', 3),
      item('rename the settings page', 3),
      item('old thing nobody did', 40),
      item('delegated', 2, { kind: 'work_opened' }),
    ] },
    { sessionId: 'bbbbbbbb-2', cwd: '/home/u/other', evidence: [], items: [item('add retry backoff to the webhook sender', 3)] },
  ],
})
const fs = r.themes.proj
assert.deepEqual(fs.map((f) => f.verdict), ['done', 'not done', 'not done'].map((v, i) => i === 1 ? 'partly' : v))
assert.match(fs[0].evidence!, /pr #9 https:\/\/x\/9/)
assert.equal(r.themes.other[0].verdict, 'not done') // evidence is per project
assert.deepEqual(r.counts, { done: 1, partly: 1, 'not done': 2 })
assert.equal(judge(item('x', 1), []).verdict, 'not done')
// A row older than the item is no evidence.
assert.equal(judge(item('add retry backoff webhook', 0), [{ ...ev[0], at: now - 5 * 864e5 }]).verdict, 'not done')
const out = render(r)
assert.match(out, /^## proj$/m)
assert.ok(out.indexOf('[not done] ask: rename') < out.indexOf('[done]'))
assert.ok(!out.includes('/home/u'))
assert.equal(clean('see /home/runner/work/x/y.ts and ~/a/b.md'), 'see <path> and <path>')
assert.match(clean('k sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'), /REDACTED/)
console.log('transcript-sweep ok')

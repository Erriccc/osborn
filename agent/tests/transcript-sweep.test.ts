import assert from 'node:assert/strict'
import { sweepTranscripts, render, judge } from '../../scripts/transcript-sweep.js'
import { scrubText } from '../../frontend/src/lib/follow-through.js'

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
const fs = r.themes['u/proj']
assert.deepEqual(fs.map((f) => f.verdict), ['done', 'partly', 'not done'])
assert.match(fs[0].evidence!, /pr #9 https:\/\/x\/9/)
assert.equal(r.themes['u/other'][0].verdict, 'not done') // evidence is per project
assert.deepEqual(r.counts, { done: 1, partly: 1, 'not done': 2 })
assert.equal(judge(item('x', 1), []).verdict, 'not done')
// A row older than the item is no evidence.
assert.equal(judge(item('add retry backoff webhook', 0), [{ ...ev[0], at: now - 5 * 864e5 }]).verdict, 'not done')
const out = render(r)
assert.match(out, /^## u\/proj$/m)
assert.ok(out.indexOf('[not done] ask: rename') < out.indexOf('[done]'))
assert.ok(!out.includes('/home/u'))
assert.equal(scrubText('see /home/runner/work/x/y.ts and ~/a/b.md'), 'see <path> and <path>')
assert.ok(!scrubText('k sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 a@b.co').match(/abcdefghij|a@b\.co/))
// Item text in the report goes through the same scrubber as follow-through.
assert.equal(sweepTranscripts({ now, ledgers: [{ sessionId: 's', cwd: '/p/q', evidence: [], items: [item('mail a@b.co about /home/u/x.ts', 1)] }] }).themes['p/q'][0].text, 'mail <email> about <path>')
console.log('transcript-sweep ok')

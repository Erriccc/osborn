import assert from 'node:assert/strict'
import { replayRows, stepMoment, deriveMoments, momentsMarkdown, momentsPost, postIntentUrl, thinForRail, checkpointAt } from '../src/lib/key-moments'
import type { ChatMessage } from '../src/components/voice/shared'

const row = (id: string, extra: Partial<ChatMessage>, t = 0): ChatMessage =>
  ({ id, role: 'assistant', content: '', timestamp: new Date(Date.UTC(2026, 0, 1, 10, t)), category: 'chat', ...extra })

const msgs: ChatMessage[] = [
  row('a', { role: 'user', content: 'hello there' }),
  row('b', { role: 'user', content: "ok let's go with option B" }, 1),
  row('c', { steward: { verdict: 'CLEAN', summary: 'nothing duplicated' } as any }, 2),
  row('d', { role: 'system', stewardGate: { gate: 'deny', message: 'no' } as any, content: 'Steward gate refused: no' }, 3),
  row('e', { role: 'system', stewardGate: { gate: 'advise', message: 'hm' } as any, content: 'warned' }, 4),
  row('f', { fileRef: { filePath: '/x/plan.md', fileName: 'plan.md' } }, 5),
  row('g', { role: 'system', content: 'writer: done\n  it', agentResult: { agent: 'writer', result: 'done\n  it', at: '' } as any }, 6),
  row('h', { role: 'user', content: 'how is it going' }, 7),
  row('i', { role: 'user', content: "let's go with " + 'word '.repeat(40) }, 8),
]
const m = deriveMoments(msgs)
assert.deepEqual(m.map(x => [x.rowId, x.kind]), [['b', 'decision'], ['c', 'verdict'], ['d', 'blocked'], ['f', 'file'], ['g', 'result']])
assert.equal(m[1].label, 'CLEAN: nothing duplicated')
assert.equal(m[4].label, 'writer: done it')
assert.ok(m.every((x, i) => i === 0 || x.pos >= m[i - 1].pos) && m.every(x => x.pos >= 0 && x.pos <= 1))
assert.deepEqual(deriveMoments([]), [])
assert.equal(momentsMarkdown([]), '')
assert.match(momentsMarkdown(m), /^# Key moments\n\n- .*\*\*Decision\*\* ok let's go with option B/)
for (const t of ["don't do it", 'should we go with Redis?', 'how do I do it?']) assert.deepEqual(deriveMoments([row('n', { role: 'user', content: t })]), [], t)
const crowd = deriveMoments([row('x', { fileRef: { filePath: '/a', fileName: 'a' } }), row('y', { steward: { verdict: 'BLOCK', summary: 's' } as any }), ...Array.from({ length: 100 }, (_, i) => row('z' + i, {}))])
assert.equal(crowd.length, 2)
assert.deepEqual(thinForRail(crowd).map(x => [x.rowId, x.kind]), [['y', 'blocked']])
assert.equal(m[2].label, 'no')
const post = momentsPost(m)
assert.ok(post.length > 0 && post.length <= 280 && post.includes('Verdict: CLEAN'))
assert.equal(momentsPost([]), '')
const many = deriveMoments(Array.from({ length: 30 }, (_, i) => row('v' + i, { steward: { verdict: 'CLEAN', summary: 'x'.repeat(80) + i } as any }, i)))
assert.ok(momentsPost(many).length <= 280 && momentsPost(many).length > 0)
assert.ok(postIntentUrl('a b\nc').startsWith('https://x.com/intent/post?text=a%20b%0Ac'))
assert.ok(!deriveMoments([row('s', { role: 'user', content: "let's go with key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" })])[0].label.includes('abcdefghijkl'))
for (const t of ["No problem, let's go with B", "I'm not sure about A; let's go with B"]) assert.equal(deriveMoments([row('p', { role: 'user', content: t })]).length, 1, t)
console.log('key-moments: ok')

assert.deepEqual(replayRows(msgs, 'c').map(x => x.id), ['a', 'b', 'c'])
assert.equal(replayRows(msgs, 'zz').length, msgs.length)
assert.equal(stepMoment(m, msgs, 'c', -1)?.rowId, 'b')
assert.equal(stepMoment(m, msgs, 'c', 1)?.rowId, 'd')
assert.equal(stepMoment(m, msgs, 'a', -1), null)
assert.equal(stepMoment(m, msgs, 'h', 1), null)
assert.equal(stepMoment(m, msgs, 'e', -1)?.rowId, 'd')
const ur = (id: string, content: string) => ({ id, role: 'user', content })
const rs = [ur('u1', 'fix the bug'), { id: 'a1', role: 'assistant', content: 'done' }, ur('u2', 'now add a test'), { id: 'a2', role: 'assistant', content: 'ok' }]
const cps = [{ id: 'c1', text: 'fix the bug' }, { id: 'c2', text: 'now add  a test' }]
assert.deepEqual(checkpointAt(rs, 'a2', cps), { rowId: 'u2', checkpointId: 'c2' })
assert.deepEqual(checkpointAt(rs, 'a1', cps), { rowId: 'u1', checkpointId: 'c1' })
assert.equal(checkpointAt(rs, 'a2', []), null)
assert.equal(checkpointAt(rs, 'a2', [{ id: 'x', text: 'unrelated' }]), null)
assert.equal(checkpointAt([ur('y1', 'yes')], 'y1', [{ id: 'p', text: 'yes' }, { id: 'q', text: 'yes' }]), null)
const dup = [ur('d1', 'run the tests'), { id: 'da', role: 'assistant', content: 'ok' }, ur('d2', 'fix it'), ur('d3', 'run the tests')]
assert.equal(checkpointAt(dup, 'da', [{ id: 'cp3', text: 'run the tests' }]), null)
const long = 'a'.repeat(299) + ' tail of a long prompt'
assert.deepEqual(checkpointAt([ur('l1', long)], 'l1', [{ id: 'cl', text: long.slice(0, 300), clipped: true }]), { rowId: 'l1', checkpointId: 'cl' })
assert.equal(checkpointAt([ur('l2', 'fix the bug please')], 'l2', [{ id: 'cs', text: 'fix the bug' }]), null)
assert.deepEqual(checkpointAt([ur('f1', 'fix this\n\n[File: a.txt]\nhello')], 'f1', [{ id: 'cf', text: 'fix this' }]), { rowId: 'f1', checkpointId: 'cf' }, 'a prompt with an attachment pairs')
const two = [ur('t1', 'fix this'), ur('t2', 'fix this test too')]
assert.deepEqual(checkpointAt(two, 't2', [{ id: 'k1', text: 'fix this' }, { id: 'k2', text: 'fix this test too' }]), { rowId: 't2', checkpointId: 'k2' }, 'an exact prompt is not a prefix of the next')
console.log('key-moments replay: ok')
assert.deepEqual(checkpointAt(two, 't2', [{ id: 'k1', text: 'fix this', clipped: true }, { id: 'k2', text: 'fix this test too' }]), { rowId: 't2', checkpointId: 'k2' }, 'an exact hit beats a clipped prefix')

// Clip link: moments ride in the fragment; the fragment is untrusted on the way back.
import { encodeClip, decodeClip, clipUrl, shareOrigin, MAX_CLIP_MOMENTS } from '../src/lib/moment-clip'
const enc = encodeClip(m)
assert.deepEqual(decodeClip(enc).map(x => [x.kind, x.label]), m.map(x => [x.kind, x.label]))
assert.deepEqual(decodeClip('#' + enc), decodeClip(enc))
assert.equal(encodeClip([]), '')
assert.equal(clipUrl('https://x.test', []), '')
assert.ok(clipUrl('https://x.test', m).startsWith('https://x.test/clip#'))
const clipMany = Array.from({ length: 50 }, (_, i) => ({ rowId: 'r' + i, kind: 'result' as const, label: 'n' + i, at: 0, pos: i / 50 }))
assert.equal(decodeClip(encodeClip(clipMany)).length, MAX_CLIP_MOMENTS)
assert.equal(decodeClip(encodeClip(clipMany))[MAX_CLIP_MOMENTS - 1].label, 'n49')
const secret = 'sk-ant-api03-' + 'a'.repeat(40)
assert.ok(!decodeClip(encodeClip([{ rowId: 's', kind: 'decision', label: "let's go with " + secret, at: 0, pos: 0 }]))[0].label.includes(secret))
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
for (const bad of ['', '%%%', 'not-base64!!', b64({ a: 1 }), b64('x'), b64([['nope', 'x', 0]]), b64([['file', 5, 0]]), b64([null, 3, ['file']])]) assert.deepEqual(decodeClip(bad), [], bad)
assert.deepEqual(decodeClip(b64([['file', 'ok', 'NaN'], ['bogus', 'x', 0]])), [{ kind: 'file', label: 'ok', at: 0 }])
assert.equal(decodeClip(b64([['result', 'x', 9e15]]))[0].at, 0)
assert.equal(decodeClip(b64([['result', 'pay\u202e now\u0000\u200bhere', 0]]))[0].label, 'pay now here')
assert.equal(decodeClip(b64([['result', 'a\u{E0041}b\u061cc\u00add', 0]]))[0].label, 'a b c d')
for (const o of ['http://localhost:3000', 'http://0.0.0.0:3000', 'http://mac.local:3000', 'http://100.64.1.2:3000', 'http://[fd00::1]:3000', 'http://192.168.1.5']) assert.equal(shareOrigin(o, 'https://site.test'), 'https://site.test', o)
assert.equal(shareOrigin('https://www.voice-native.com', 'https://site.test'), 'https://www.voice-native.com')
console.log('key-moments clip: ok')

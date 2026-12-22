// Run: cd frontend && npx --yes tsx tests/live-relay.test.ts
import assert from 'node:assert'
import { isSafeRtmpUrl, joinIngest, relayPath, signPublishToken, verifyPublishToken } from '../src/lib/live-relay'

// isSafeRtmpUrl is the only barrier between a pasted stream key and an ffmpeg
// argv, so the cases that matter are the ones that would end an argument early.
for (const good of [
  'rtmp://push.live.example.com/live/abc-123_XY=',
  'rtmps://host:443/app/key',
  'rtmp://1.2.3.4/live/k',
]) assert.strictEqual(isSafeRtmpUrl(good), true, `should accept ${good}`)

for (const bad of [
  "rtmp://h/live/k' -f mp4 /tmp/x '",   // argument injection
  'rtmp://h/live/k with space',
  'rtmp://h/live/k"q',
  'rtmp://h/live/$(id)',
  'rtmp://h/live/k`id`',
  'rtmp://h/live/k;id',
  'rtmp://h/live/k|id',
  'rtmp://h/live/k\nrtmp://evil/x',
  'http://h/live/k',                     // wrong scheme
  'file:///etc/passwd',
  '',
  `rtmp://h/live/${'k'.repeat(600)}`,    // over the length cap
]) assert.strictEqual(isSafeRtmpUrl(bad), false, `should reject ${JSON.stringify(bad)}`)

assert.strictEqual(joinIngest('rtmp://h/live/', ' key '), 'rtmp://h/live/key', 'trims and joins once')
assert.strictEqual(joinIngest('rtmp://h/live', 'key'), 'rtmp://h/live/key')

assert.strictEqual(relayPath('a1b2-c3d4'), 'u_a1b2c3d4', 'path charset is restricted')
assert.strictEqual(relayPath('!!!'), 'u_', 'nothing unsafe survives')

const now = Math.floor(Date.now() / 1000)
const tok = signPublishToken('s3cret', 'u_abc', now + 60)
assert.strictEqual(verifyPublishToken('s3cret', tok), 'u_abc', 'round-trips')
assert.strictEqual(verifyPublishToken('wrong', tok), null, 'wrong secret fails')
assert.strictEqual(verifyPublishToken('s3cret', signPublishToken('s3cret', 'u_abc', now - 1)), null, 'expired fails')
assert.strictEqual(verifyPublishToken('s3cret', 'u_abc.' + (now + 60) + '.forged'), null, 'forged mac fails')
assert.strictEqual(verifyPublishToken('s3cret', 'nonsense'), null, 'malformed fails')
// A token for one path must never authorise another.
assert.notStrictEqual(verifyPublishToken('s3cret', tok), 'u_other')

console.log('PASS live-relay')

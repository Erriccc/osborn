import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dir = mkdtempSync(join(tmpdir(), 'rec-'))
process.env.OSBORN_RECORDINGS_DIR = dir
const { parseCapMb, recordingBase, prune } = await import('../src/session-recorder.js')

// 1. cap parsing: 0 and malformed are never "uncapped"
assert.deepEqual(parseCapMb(undefined), { mb: 512, warning: null })
assert.deepEqual(parseCapMb('64'), { mb: 64, warning: null })
assert.deepEqual(parseCapMb('1048576'), { mb: 1048576, warning: null })
for (const bad of ['0', '512MB', '-1', '1.5', '1048577', '9'.repeat(20), '9'.repeat(400)]) {
  const r = parseCapMb(bad)
  assert.equal(r.mb, 512, bad)
  assert.ok(r.warning, `${bad} warns`)
}

// 4. file base matches lens-audio's reader rule and cannot escape
const t = Date.parse('2026-01-01T00:00:00Z')
assert.equal(recordingBase('abc-123_DEF.x', 'r', t), 'abc-123_DEF.x')
for (const bad of ['../x', 'a/b', '..', 'a b', 'x'.repeat(129), '']) {
  const b = recordingBase(bad, 'my/room', t)
  assert.match(b, /^[A-Za-z0-9._-]{1,128}$/, bad)
  assert.ok(b.startsWith('my_room-2026-01-01'), bad)
}

// 2. recovered bytes count against the cap in the same pass; the newest file is not exempt
process.env.OSBORN_RECORD_CAP_MB = '1'
const mb = 1024 * 1024
writeFileSync(join(dir, 'old.ogg'), Buffer.alloc(mb * 0.6)); writeFileSync(join(dir, 'old.json'), '{}')
mkdirSync(join(dir, '.take-2026-01-01T00-00-00-000Z'))
writeFileSync(join(dir, '.take-2026-01-01T00-00-00-000Z', 'audio.ogg'), Buffer.alloc(mb * 0.6))
// Pin the order: equal mtimes (a fast filesystem) would make the pruned take arbitrary.
utimesSync(join(dir, 'old.ogg'), 1_000_000_000, 1_000_000_000)
utimesSync(join(dir, '.take-2026-01-01T00-00-00-000Z', 'audio.ogg'), 1_100_000_000, 1_100_000_000)
await Promise.all([prune(), prune()]) // concurrent passes must not throw or double-recover
const left = readdirSync(dir).filter((n) => n.endsWith('.ogg'))
assert.equal(left.length, 1, `one take fits: ${left}`)
assert.ok(!existsSync(join(dir, 'old.json')), 'sidecar removed with its take')
writeFileSync(join(dir, 'huge.ogg'), Buffer.alloc(mb * 3))
await prune()
assert.ok(!existsSync(join(dir, 'huge.ogg')), 'a single take over the cap is pruned')
console.log('session-recorder ok')

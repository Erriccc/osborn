// Archive round trip against the mock store. Run: npx tsx agent/tests/r2-archive.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveFile, archiveAndRemove, restoreFile, memoryStore, hashFile } from '../src/r2-archive.js'

const dir = mkdtempSync(join(tmpdir(), 'r2a-'))
const f = join(dir, 'session.db'); writeFileSync(f, 'hello world')

// Round trip: archive, remove locally, restore, bytes and hash match.
const store = memoryStore()
const res = await archiveAndRemove(store, 'u1/session.db', f)
assert.ok(res && res.bytes === 11)
assert.equal(existsSync(f), false)
const dest = join(dir, 'back', 'session.db')
await restoreFile(store, 'u1/session.db', dest, res!.sha256)
assert.equal(readFileSync(dest, 'utf8'), 'hello world')
assert.equal(await hashFile(dest), res!.sha256)

// A store that corrupts bytes: archive throws, local file stays, nothing is left in the store.
const g = join(dir, 'keep.db'); writeFileSync(g, 'precious')
const bad = memoryStore(); const put = bad.put.bind(bad)
const junk = join(dir, 'junk.bin'); writeFileSync(junk, 'corrupt')
bad.put = async (k, _p, m) => put(k, junk, m)
await assert.rejects(archiveAndRemove(bad, 'u1/keep.db', g), /verification/)
assert.equal(readFileSync(g, 'utf8'), 'precious')
assert.equal(bad.objects.size, 0)

// Restore refuses a wrong hash and leaves no partial file.
const h = join(dir, 'x.db'); writeFileSync(h, 'abc')
const r = await archiveFile(store, 'u1/x.db', h)
const out = join(dir, 'out', 'x.db')
await assert.rejects(restoreFile(store, 'u1/x.db', out, 'deadbeef'), /does not match/)
assert.equal(existsSync(out), false)
await assert.rejects(restoreFile(store, 'u1/missing', out, r.sha256), /not found/)
assert.deepEqual(readdirSync(dir).filter((n) => n.includes('.restore-')), [])

console.log('r2-archive: ok')

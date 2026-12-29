import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'r2tar-'))
process.env.HOME = dir
process.env.USERPROFILE = dir
process.env.PATH = dir // no tar binary: spawn fails with ENOENT
const { tarStream, tarDone } = await import('../src/r2-state.ts')

const p = tarStream(['projects'])
for await (const _ of p.stdout!) { /* drains to end */ }
await assert.rejects(tarDone(p), /ENOENT/, 'a missing tar rejects instead of crashing the process')
console.log('r2-state-tar-spawn ok')

// Disk cleanup unit tests. Run: npx tsx agent/tests/disk-cleanup.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runDiskCleanup, keepReason } from '../src/disk-cleanup.js'

const DAY = 86_400_000
const root = mkdtempSync(join(tmpdir(), 'dc-'))
const wt = join(root, 'wt'); mkdirSync(wt)
const old = (p: string, days: number) => { const t = new Date(Date.now() - days * DAY); utimesSync(p, t, t) }
const checkout = (name: string, days: number) => {
  const d = join(wt, name); mkdirSync(join(d, '.git'), { recursive: true })
  writeFileSync(join(d, '.git', 'HEAD'), 'x'); old(join(d, '.git', 'HEAD'), days); old(join(d, '.git'), days); old(d, days)
  return d
}
const clean = (cwd: string, args: string[]) => args[0] === 'worktree' ? 'worktree /a\n' : ''
const idle = checkout('idle', 20), fresh = checkout('fresh', 1), dirty = checkout('dirty', 20)
const git = (cwd: string, args: string[]) => (cwd === dirty && args[0] === 'status' && args.length === 3) ? ' M a.ts\n' : clean(cwd, args)

assert.equal(await keepReason(fresh, Date.now(), git as any), 'used recently')
assert.equal(await keepReason(idle, Date.now(), git as any), null)
assert.equal(await keepReason(dirty, Date.now(), git as any), 'uncommitted or untracked files')
assert.equal(await keepReason(idle, Date.now(), ((c: string, a: string[]) => a[0] === 'log' ? 'abc commit' : clean(c, a)) as any), 'unpushed commits')
assert.equal(await keepReason(idle, Date.now(), ((c: string, a: string[]) => a.includes('--ignored') ? '!! .env\n' : clean(c, a)) as any), 'ignored file .env')
// status.showUntrackedFiles=no hides ignored files too unless the ignored check also asks for untracked files.
assert.equal(await keepReason(idle, Date.now(), ((c: string, a: string[]) => a.includes('--ignored') && a.includes('--untracked-files=normal') ? '!! .env\n' : clean(c, a)) as any), 'ignored file .env')
assert.equal(await keepReason(idle, Date.now(), ((c: string, a: string[]) => a.includes('--ignored') ? '!! node_modules/\n' : clean(c, a)) as any), null)
assert.equal(await keepReason(idle, Date.now(), (() => { throw new Error('x') }) as any), 'git could not be read')
assert.equal(await keepReason(idle, Date.now(), ((c: string, a: string[]) => a.includes('--ignored') ? '!! agent/node_modules/\n!! frontend/.next/\n' : clean(c, a)) as any), null)
assert.equal(await keepReason(idle, Date.now(), ((c: string, a: string[]) => a.includes('--ignored') ? '!! agent/.env\n' : clean(c, a)) as any), 'ignored file agent/.env')
assert.equal(await keepReason(idle, Date.now(), ((c: string, a: string[]) => a[0] === 'log' && a.includes('HEAD') ? 'abc detached' : clean(c, a)) as any), 'unpushed commits')
writeFileSync(join(idle, '.gitmodules'), ''); old(join(idle, '.gitmodules'), 20)
assert.equal(await keepReason(idle, Date.now(), git as any), 'has submodules')
rmSync(join(idle, '.gitmodules')); old(idle, 20)

const inUse = await runDiskCleanup({ apply: true, git: git as any, checkoutRoots: [wt], busyDirs: [join(idle, 'src')] })
assert.deepEqual(inUse.deleted, []); assert.ok(inUse.kept.some((k) => k.path === idle && k.reason === 'in use by a running process'))
const dry = await runDiskCleanup({ apply: false, git: git as any, checkoutRoots: [wt] })
assert.deepEqual(dry.wouldDelete, [idle]); assert.ok(existsSync(idle))
const real = await runDiskCleanup({ apply: true, git: git as any, checkoutRoots: [wt] })
assert.deepEqual(real.deleted, [idle]); assert.ok(!existsSync(idle)); assert.ok(existsSync(dirty) && existsSync(fresh))
console.log('disk-cleanup: ok')

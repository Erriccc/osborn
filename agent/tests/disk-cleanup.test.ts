// Disk cleanup unit tests. Run: npx tsx agent/tests/disk-cleanup.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runDiskCleanup, keepReason } from '../src/disk-cleanup.js'
import { projectPathToSlug } from '../src/session-access.js'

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
writeFileSync(join(idle, '.gitmodules'), ''); old(join(idle, '.gitmodules'), 20); old(idle, 20)
assert.equal(await keepReason(idle, Date.now(), git as any), 'has submodules')
rmSync(join(idle, '.gitmodules')); old(idle, 20)

// A recent saved session in the folder counts as use, even when every file in it is old.
const claude = join(root, 'claude'); const sess = join(claude, 'projects', projectPathToSlug(idle)); mkdirSync(sess, { recursive: true })
writeFileSync(join(sess, 'a.jsonl'), '{}')
assert.equal(await keepReason(idle, Date.now(), git as any, claude), 'used recently')
old(join(sess, 'a.jsonl'), 20)
assert.equal(await keepReason(idle, Date.now(), git as any, claude), null)
// A folder name with punctuation: Claude Code's own slug (every non-alphanumeric is '-') must find its session.
const dotted = checkout('my.repo_x', 20); const dsess = join(claude, 'projects', dotted.replace(/[^a-zA-Z0-9]/g, '-')); mkdirSync(dsess, { recursive: true })
writeFileSync(join(dsess, 'b.jsonl'), '{}')
assert.equal(await keepReason(dotted, Date.now(), git as any, claude), 'used recently')
// A session started in a subfolder of the checkout keeps it too.
const sub = checkout('subproj', 20); const ssess = join(claude, 'projects', `${sub.replace(/[^a-zA-Z0-9]/g, '-')}-agent`); mkdirSync(ssess, { recursive: true })
writeFileSync(join(ssess, 'c.jsonl'), '{}')
assert.equal(await keepReason(sub, Date.now(), git as any, claude), 'used recently')
// A linked worktree lists its siblings; that alone must not keep it, and it is unregistered from its main checkout.
const linked = checkout('linked', 20); rmSync(join(linked, '.git'), { recursive: true })
writeFileSync(join(linked, '.git'), `gitdir: ${join(root, 'main', '.git', 'worktrees', 'linked')}\n`); old(join(linked, '.git'), 20); old(linked, 20)
// Recent activity in the worktree's own gitdir (under the main checkout) counts as use.
const gd = join(root, 'main', '.git', 'worktrees', 'linked'); mkdirSync(gd, { recursive: true }); writeFileSync(join(gd, 'HEAD'), 'x')
assert.equal(await keepReason(linked, Date.now(), clean as any, claude), 'used recently')
old(join(gd, 'HEAD'), 20); old(gd, 20)
const sib = (c: string, a: string[]) => a[0] === 'worktree' && a[1] === 'list' ? 'worktree /a\n\nworktree /b\n' : clean(c, a)
assert.equal(await keepReason(linked, Date.now(), sib as any, claude), null)
assert.equal(await keepReason(idle, Date.now(), sib as any, claude), 'has linked worktrees')
const calls: string[] = []
const rec = (c: string, a: string[]) => { if (a[0] === 'worktree' && a[1] === 'remove') calls.push(`${c} ${a.join(' ')}`); return sib(c, a) }
const lr = await runDiskCleanup({ apply: true, git: rec as any, checkoutRoots: [wt], busyDirs: [], claudeDir: claude })
assert.ok(lr.deleted.includes(linked)); assert.deepEqual(calls, [`${join(root, 'main')} worktree remove --force ${linked}`])
const inUse = await runDiskCleanup({ apply: true, git: git as any, checkoutRoots: [wt], busyDirs: [join(idle, 'src')], claudeDir: claude })
assert.deepEqual(inUse.deleted, []); assert.ok(inUse.kept.some((k) => k.path === idle && k.reason === 'in use by a running process'))
const dry = await runDiskCleanup({ apply: false, git: git as any, checkoutRoots: [wt], claudeDir: claude })
assert.deepEqual(dry.wouldDelete, [idle]); assert.ok(existsSync(idle))
const real = await runDiskCleanup({ apply: true, git: git as any, checkoutRoots: [wt], claudeDir: claude })
assert.deepEqual(real.deleted, [idle]); assert.ok(!existsSync(idle)); assert.ok(existsSync(dirty) && existsSync(fresh))
console.log('disk-cleanup: ok')

// Daily cleanup of idle checkouts and caches on a cloud volume (#429). Dry run unless OSBORN_DISK_CLEANUP=on.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const DAY = 86_400_000
export const CHECKOUT_IDLE_MS = 14 * DAY
export const CACHE_IDLE_MS = 30 * DAY
const CHECKOUT_ROOTS = ['/workspace/wt', '/workspace/lanes']
const CACHE_ROOT = '/workspace/.cache'
// Ignored paths that a build recreates; anything else ignored (.env, local data) may be the only copy.
const REGENERABLE = new Set(['node_modules', '.next', 'dist', 'build', '.turbo', 'target', '.cache', '__pycache__'])

type Git = (cwd: string, args: string[]) => string
const realGit: Git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] })

const mtime = (p: string) => { try { return statSync(p).mtimeMs } catch { return 0 } }

/** Newest sign of use: the folder, its .git state files, or any top-level entry. */
function lastTouched(dir: string): number {
  let newest = mtime(dir)
  for (const base of [dir, join(dir, '.git')]) {
    try { for (const e of readdirSync(base)) newest = Math.max(newest, mtime(join(base, e))) } catch {}
  }
  return newest
}

/** Why a checkout must be kept, or null when nothing in it is lost by deleting it. */
export function keepReason(dir: string, now: number, git: Git = realGit): string | null {
  if (!existsSync(join(dir, '.git'))) return 'not a git checkout'
  if (now - lastTouched(dir) < CHECKOUT_IDLE_MS) return 'used recently'
  if (existsSync(join(dir, '.gitmodules'))) return 'has submodules'
  try {
    if (git(dir, ['status', '--porcelain']).trim()) return 'uncommitted or untracked files'
    if (git(dir, ['stash', 'list']).trim()) return 'has a stash'
    if (git(dir, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).length > 1) return 'has linked worktrees'
    if (git(dir, ['log', '--branches', '--not', '--remotes', '--oneline', '-1']).trim()) return 'unpushed commits'
    for (const line of git(dir, ['status', '--porcelain', '--ignored']).split('\n')) {
      if (!line.startsWith('!! ')) continue
      const top = line.slice(3).replace(/\/$/, '').split('/')[0]
      if (!REGENERABLE.has(top)) return `ignored file ${top}`
    }
  } catch {
    return 'git could not be read'
  }
  return null
}

export interface CleanupReport { deleted: string[]; wouldDelete: string[]; kept: { path: string; reason: string }[] }

export function runDiskCleanup(opts: { apply: boolean; now?: number; git?: Git; checkoutRoots?: string[]; cacheRoot?: string }): CleanupReport {
  const now = opts.now ?? Date.now()
  const report: CleanupReport = { deleted: [], wouldDelete: [], kept: [] }
  const remove = (p: string) => {
    if (!opts.apply) { report.wouldDelete.push(p); return }
    try { rmSync(p, { recursive: true, force: true }); report.deleted.push(p) } catch (e: any) { report.kept.push({ path: p, reason: `delete failed: ${e?.code || 'error'}` }) }
  }
  for (const root of opts.checkoutRoots ?? CHECKOUT_ROOTS) {
    let names: string[] = []
    try { names = readdirSync(root) } catch { continue }
    for (const name of names) {
      const dir = join(root, name)
      const why = keepReason(dir, now, opts.git)
      if (why) report.kept.push({ path: dir, reason: why }); else remove(dir)
    }
  }
  const cacheRoot = opts.cacheRoot ?? CACHE_ROOT
  try {
    for (const name of readdirSync(cacheRoot)) {
      const p = join(cacheRoot, name)
      if (now - mtime(p) >= CACHE_IDLE_MS) remove(p)
    }
  } catch {}
  return report
}

/** Entry point for index.ts: Fly only; logs what it did or would do. */
export function scheduleDiskCleanup(): void {
  if (!process.env.FLY_APP_NAME) return
  const run = () => {
    const apply = /^(on|1|true)$/i.test(process.env.OSBORN_DISK_CLEANUP || '')
    const r = runDiskCleanup({ apply })
    if (r.deleted.length || r.wouldDelete.length) {
      console.log(`[disk-cleanup] ${apply ? 'deleted' : 'would delete (OSBORN_DISK_CLEANUP unset)'}: ${[...r.deleted, ...r.wouldDelete].join(', ')}`)
    }
  }
  setTimeout(run, 5 * 60_000).unref()
  setInterval(run, DAY).unref()
}

// Daily cleanup of idle checkouts and caches on a cloud volume (#429). Dry run unless OSBORN_DISK_CLEANUP=on.
// Async throughout: git status on a large checkout and a recursive delete take seconds, and a blocked
// event loop drops the live voice session's audio.
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readlinkSync, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { envFlagOn } from './env-keys.js'
import { DAY_MS } from './housekeeping.js'

const CHECKOUT_IDLE_MS = 14 * DAY_MS
const CACHE_IDLE_MS = 30 * DAY_MS
const CHECKOUT_ROOTS = ['/workspace/wt', '/workspace/lanes']
const CACHE_ROOT = '/workspace/.cache'
// Ignored paths that a build recreates; anything else ignored (.env, local data) may be the only copy.
const REGENERABLE = new Set(['node_modules', '.next', 'dist', 'build', '.turbo', 'target', '.cache', '__pycache__'])

type Git = (cwd: string, args: string[]) => string | Promise<string>
const execFileP = promisify(execFile)
// GIT_OPTIONAL_LOCKS=0: our own status check must not rewrite .git/index, which would read as "used recently".
const realGit: Git = async (cwd, args) => (await execFileP('git', args, { cwd, encoding: 'utf8', timeout: 20_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })).stdout

const mtime = (p: string) => { try { return statSync(p).mtimeMs } catch { return 0 } }

/** Working folders of running processes (Linux /proc): a live session or dev server inside a checkout keeps it. */
function processCwds(): string[] {
  const cwds: string[] = []
  let pids: string[] = []
  try { pids = readdirSync('/proc').filter((p) => /^\d+$/.test(p)) } catch {}
  for (const pid of pids) { try { cwds.push(readlinkSync(`/proc/${pid}/cwd`)) } catch {} }
  return cwds
}

/** Newest sign of use: the folder, its .git state files, or any top-level entry. */
function lastTouched(dir: string): number {
  let newest = mtime(dir)
  for (const base of [dir, join(dir, '.git')]) {
    try { for (const e of readdirSync(base)) newest = Math.max(newest, mtime(join(base, e))) } catch {}
  }
  return newest
}

/** Why a checkout must be kept, or null when nothing in it is lost by deleting it. */
export async function keepReason(dir: string, now: number, git: Git = realGit): Promise<string | null> {
  if (!existsSync(join(dir, '.git'))) return 'not a git checkout'
  if (now - lastTouched(dir) < CHECKOUT_IDLE_MS) return 'used recently'
  if (existsSync(join(dir, '.gitmodules'))) return 'has submodules'
  try {
    if ((await git(dir, ['status', '--porcelain'])).trim()) return 'uncommitted or untracked files'
    if ((await git(dir, ['stash', 'list'])).trim()) return 'has a stash'
    if ((await git(dir, ['worktree', 'list', '--porcelain'])).split('\n').filter((l) => l.startsWith('worktree ')).length > 1) return 'has linked worktrees'
    // HEAD too: commits on a detached HEAD are on no branch.
    if ((await git(dir, ['log', '--branches', 'HEAD', '--not', '--remotes', '--oneline', '-1'])).trim()) return 'unpushed commits'
    for (const line of (await git(dir, ['status', '--porcelain', '--ignored'])).split('\n')) {
      if (!line.startsWith('!! ')) continue
      const path = line.slice(3).replace(/\/$/, '')
      // Any build-output folder on the path (agent/node_modules in a monorepo), not only at the top.
      if (!path.split('/').some((seg) => REGENERABLE.has(seg))) return `ignored file ${path}`
    }
  } catch {
    return 'git could not be read'
  }
  return null
}

export interface CleanupReport { deleted: string[]; wouldDelete: string[]; kept: { path: string; reason: string }[] }

export async function runDiskCleanup(opts: { apply: boolean; now?: number; git?: Git; checkoutRoots?: string[]; cacheRoot?: string; busyDirs?: string[] }): Promise<CleanupReport> {
  const now = opts.now ?? Date.now()
  const report: CleanupReport = { deleted: [], wouldDelete: [], kept: [] }
  const busy = opts.busyDirs ?? processCwds()
  const remove = async (p: string) => {
    if (!opts.apply) { report.wouldDelete.push(p); return }
    try { await rm(p, { recursive: true, force: true }); report.deleted.push(p) } catch (e: any) { report.kept.push({ path: p, reason: `delete failed: ${e?.code || 'error'}` }) }
  }
  for (const root of opts.checkoutRoots ?? CHECKOUT_ROOTS) {
    let names: string[] = []
    try { names = readdirSync(root) } catch { continue }
    for (const name of names) {
      const dir = join(root, name)
      const why = busy.some((c) => c === dir || c.startsWith(`${dir}/`)) ? 'in use by a running process' : await keepReason(dir, now, opts.git)
      if (why) report.kept.push({ path: dir, reason: why }); else await remove(dir)
    }
  }
  const cacheRoot = opts.cacheRoot ?? CACHE_ROOT
  let cached: string[] = []
  try { cached = readdirSync(cacheRoot) } catch {}
  for (const name of cached) {
    const p = join(cacheRoot, name)
    if (now - mtime(p) >= CACHE_IDLE_MS) await remove(p)
  }
  return report
}

/** Entry point for index.ts: Fly only; logs what it did or would do. */
export function scheduleDiskCleanup(): void {
  if (!process.env.FLY_APP_NAME) return
  const run = async () => {
    const apply = envFlagOn(process.env.OSBORN_DISK_CLEANUP)
    const r = await runDiskCleanup({ apply })
    if (r.deleted.length || r.wouldDelete.length) {
      console.log(`[disk-cleanup] ${apply ? 'deleted' : 'would delete (OSBORN_DISK_CLEANUP unset)'}: ${[...r.deleted, ...r.wouldDelete].join(', ')}`)
    }
    if (r.kept.length) console.log(`[disk-cleanup] kept: ${r.kept.map((k) => `${k.path} (${k.reason})`).join(', ')}`)
  }
  const safeRun = () => { run().catch((e) => console.warn('[disk-cleanup] failed:', e?.message || e)) }
  setTimeout(safeRun, 5 * 60_000).unref()
  setInterval(safeRun, DAY_MS).unref()
}

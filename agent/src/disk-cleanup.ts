// Cleanup of idle checkouts on a cloud volume (#429). Dry run unless OSBORN_DISK_CLEANUP=on.
// Async throughout: git status on a large checkout and a recursive delete take seconds, and a blocked
// event loop drops the live voice session's audio.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, readlinkSync, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { envFlagOn } from './env-keys.js'
import { DAY_MS } from './housekeeping.js'
import { projectPathToSlug, resolveClaudeDir } from './session-access.js'

const CHECKOUT_IDLE_MS = 14 * DAY_MS
const CHECKOUT_ROOTS = ['/workspace/wt', '/workspace/lanes']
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

/** Newest sign of use: the folder, its .git state files, any top-level entry, or a saved session run in it. */
function lastTouched(dir: string, claudeDir: string): number {
  let newest = mtime(dir)
  // A linked worktree's HEAD and index live in its gitdir under the main checkout, not in <dir>/.git.
  for (const base of [dir, join(dir, '.git'), linkedGit(dir)?.gitdir ?? '']) {
    try { for (const e of readdirSync(base)) newest = Math.max(newest, mtime(join(base, e))) } catch {}
  }
  // A session resumed later needs the folder: its history counts as use.
  // Claude Code's folder name turns every non-alphanumeric into '-'; projectPathToSlug handles '/' only, so check both.
  // A session started in a subfolder (<dir>/agent) has the longer slug; matching the prefix over-keeps, never under-keeps.
  const slugs = new Set([projectPathToSlug(dir), dir.replace(/[^a-zA-Z0-9]/g, '-')])
  const projects = join(claudeDir, 'projects')
  let names: string[] = []
  try { names = readdirSync(projects) } catch {}
  for (const name of names) {
    if (![...slugs].some((s) => name === s || name.startsWith(`${s}-`))) continue
    const sessions = join(projects, name)
    try { for (const e of readdirSync(sessions)) if (e.endsWith('.jsonl')) newest = Math.max(newest, mtime(join(sessions, e))) } catch {}
  }
  return newest
}

/** A linked worktree has a .git file naming <main>/.git/worktrees/<name>; returns that gitdir and the main checkout. */
function linkedGit(dir: string): { gitdir: string; main: string } | null {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(dir, '.git'), 'utf8'))
    if (!m) return null
    const gitdir = resolve(dir, m[1].trim()) // relative with worktree.useRelativePaths
    return { gitdir, main: dirname(dirname(dirname(gitdir))) }
  } catch { return null }
}

/** Why a checkout must be kept, or null when nothing in it is lost by deleting it. */
export async function keepReason(dir: string, now: number, git: Git = realGit, claudeDir = resolveClaudeDir()): Promise<string | null> {
  if (!existsSync(join(dir, '.git'))) return 'not a git checkout'
  if (now - lastTouched(dir, claudeDir) < CHECKOUT_IDLE_MS) return 'used recently'
  if (existsSync(join(dir, '.gitmodules'))) return 'has submodules'
  try {
    if ((await git(dir, ['status', '--porcelain', '--untracked-files=normal'])).trim()) return 'uncommitted or untracked files'
    if ((await git(dir, ['stash', 'list'])).trim()) return 'has a stash'
    // A linked worktree itself lists its siblings; only a main checkout with linked ones is kept.
    if (!linkedGit(dir) && (await git(dir, ['worktree', 'list', '--porcelain'])).split('\n').filter((l) => l.startsWith('worktree ')).length > 1) return 'has linked worktrees'
    // HEAD too: commits on a detached HEAD are on no branch.
    if ((await git(dir, ['log', '--branches', 'HEAD', '--not', '--remotes', '--oneline', '-1'])).trim()) return 'unpushed commits'
    // --untracked-files here too: with status.showUntrackedFiles=no git lists no ignored files either.
    for (const line of (await git(dir, ['status', '--porcelain', '--untracked-files=normal', '--ignored'])).split('\n')) {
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

export async function runDiskCleanup(opts: { apply: boolean; now?: number; git?: Git; checkoutRoots?: string[]; busyDirs?: string[]; claudeDir?: string }): Promise<CleanupReport> {
  const now = opts.now ?? Date.now()
  const report: CleanupReport = { deleted: [], wouldDelete: [], kept: [] }
  const busy = opts.busyDirs ?? processCwds()
  const remove = async (p: string) => {
    if (!opts.apply) { report.wouldDelete.push(p); return }
    try {
      // A linked worktree is unregistered from its main checkout first, so that checkout keeps no dangling entry.
      const main = linkedGit(p)?.main
      if (main) { try { await (opts.git ?? realGit)(main, ['worktree', 'remove', '--force', p]) } catch {} }
      await rm(p, { recursive: true, force: true }); report.deleted.push(p)
    } catch (e: any) { report.kept.push({ path: p, reason: `delete failed: ${e?.code || 'error'}` }) }
  }
  for (const root of opts.checkoutRoots ?? CHECKOUT_ROOTS) {
    let names: string[] = []
    try { names = readdirSync(root) } catch { continue }
    for (const name of names) {
      const dir = join(root, name)
      const why = busy.some((c) => c === dir || c.startsWith(`${dir}/`)) ? 'in use by a running process' : await keepReason(dir, now, opts.git, opts.claudeDir)
      if (why) report.kept.push({ path: dir, reason: why }); else await remove(dir)
    }
  }
  return report
}

/** Called from the housekeeping timer in index.ts: Fly only; logs what it did or would do. */
export async function runDiskCleanupLogged(opts: { sessionActive: boolean }): Promise<void> {
  if (!process.env.FLY_APP_NAME) return
  try {
    // Like housekeeping's boot run: with no live session the running-process check has nothing to see, so only log.
    const on = envFlagOn(process.env.OSBORN_DISK_CLEANUP)
    const apply = on && opts.sessionActive
    const r = await runDiskCleanup({ apply })
    if (r.deleted.length || r.wouldDelete.length) {
      console.log(`[disk-cleanup] ${apply ? 'deleted' : `would delete (${on ? 'no active session' : 'OSBORN_DISK_CLEANUP unset'})`}: ${[...r.deleted, ...r.wouldDelete].join(', ')}`)
    }
    if (r.kept.length) console.log(`[disk-cleanup] kept: ${r.kept.map((k) => `${k.path} (${k.reason})`).join(', ')}`)
  } catch (e: any) { console.warn('[disk-cleanup] failed:', e?.message || e) }
}

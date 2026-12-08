#!/usr/bin/env node
// Loads Osborn's roles and the packaged plugin (agents, skills, manifest) into a worker repo
// at a pinned commit of Erriccc/osborn, before Claude Code starts (#883).
//
//   node worker-sync.mjs <40-hex-sha> [destRepoDir]
//
// Files only: regular files under SYNC_PATHS; symlinks and anything else are skipped and
// counted. Most .claude/agents roles are pointers to agent/plugin/agents/<role>.md, so the
// plugin is synced too and the worker passes `--plugin-dir agent/plugin`. Each synced folder
// is replaced; a worker that tracks any of these paths, or reaches one through a symlink, is
// refused, and the copies go to .git/info/exclude. Hooks are never copied. Nothing from an
// issue or PR is read. The pin is the caller's choice: the worker workflow resolves it (a repo
// variable, else the newest agent-v* release tag that has this script) and passes a full sha;
// a branch or tag name is refused here.
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_REPO = 'Erriccc/osborn'
const SYNC_PATHS = ['.claude/agents', 'agent/plugin/agents', 'agent/plugin/skills', 'agent/plugin/.claude-plugin']
export const isPin = (s) => /^[0-9a-f]{40}$/.test(s ?? '')

/** Copy regular files from src to dest, recursively. Returns { copied, skipped }. */
function copyTree(src, dest) {
  let copied = 0
  let skipped = 0
  for (const entry of readdirSync(src)) {
    const from = join(src, entry)
    const st = lstatSync(from)
    if (st.isDirectory()) {
      const r = copyTree(from, join(dest, entry))
      copied += r.copied
      skipped += r.skipped
    } else if (st.isFile()) {
      mkdirSync(dest, { recursive: true })
      cpSync(from, join(dest, entry))
      copied++
    } else skipped++
  }
  return { copied, skipped }
}

/** Replace destRoot/<path> with srcRoot/<path> for each synced path. Returns { copied, skipped, agents }. */
export function syncPaths(srcRoot, destRoot) {
  const total = { copied: 0, skipped: 0 }
  for (const p of SYNC_PATHS) {
    const from = join(srcRoot, p)
    if (!existsSync(from) || !lstatSync(from).isDirectory()) continue
    rmSync(join(destRoot, p), { recursive: true, force: true })
    const r = copyTree(from, join(destRoot, p))
    total.copied += r.copied
    total.skipped += r.skipped
  }
  const names = (d) => (existsSync(join(destRoot, d)) ? readdirSync(join(destRoot, d)).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)) : [])
  return { ...total, agents: [...new Set([...names('.claude/agents'), ...names('agent/plugin/agents')])].sort() }
}

/** Refuse when the worker tracks a synced path or reaches one through a symlink; else keep the copies out of git. */
export function protectWorker(destRoot) {
  const ls = spawnSync('git', ['-C', destRoot, 'ls-files', '--', ...SYNC_PATHS], { encoding: 'utf8' })
  if (ls.status !== 0) throw new Error('the worker folder is not a git checkout')
  if (ls.stdout.trim()) {
    throw new Error(`the worker repo already tracks ${ls.stdout.trim().split('\n')[0]} (and maybe more); refusing to replace tracked files`)
  }
  for (const p of SYNC_PATHS) {
    let cur = destRoot
    for (const part of p.split('/')) {
      cur = join(cur, part)
      if (existsSync(cur) && lstatSync(cur).isSymbolicLink()) throw new Error(`${p} goes through a symlink; refusing`)
    }
  }
  const gd = spawnSync('git', ['-C', destRoot, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' })
  if (gd.status !== 0) throw new Error('cannot find the worker git exclude file')
  const file = resolve(destRoot, gd.stdout.trim())
  mkdirSync(dirname(file), { recursive: true })
  const have = existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []
  const add = SYNC_PATHS.map((x) => `/${x}/`).filter((l) => !have.includes(l))
  if (add.length) appendFileSync(file, add.join('\n') + '\n')
}

function main() {
  const [pin, destArg] = process.argv.slice(2)
  if (!isPin(pin)) {
    console.error('worker-sync: first argument must be a full 40-character commit sha')
    process.exit(2)
  }
  const dest = resolve(destArg ?? '.')
  const work = mkdtempSync(join(tmpdir(), 'worker-sync-'))
  try {
    const tgz = join(work, 'src.tar.gz')
    const out = join(work, 'src')
    mkdirSync(out)
    const dl = spawnSync('curl', ['-fsSL', '--max-time', '120', '-o', tgz, `https://codeload.github.com/${SOURCE_REPO}/tar.gz/${pin}`], { stdio: 'inherit' })
    if (dl.status !== 0) throw new Error('download failed')
    const ex = spawnSync('tar', ['-xzf', tgz, '-C', out, '--strip-components=1', '--no-same-owner', '--no-same-permissions'], { stdio: 'inherit' })
    if (ex.status !== 0) throw new Error('extract failed')
    protectWorker(dest)
    const r = syncPaths(out, dest)
    console.log(`worker-sync: pin ${pin}`)
    console.log(`worker-sync: ${r.copied} files copied, ${r.skipped} entries skipped`)
    console.log(`worker-sync: roles loaded: ${r.agents.join(', ')}`)
  } catch (e) {
    console.error(`worker-sync: ${e.message}`)
    process.exit(1)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()

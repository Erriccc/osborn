#!/usr/bin/env node
// Loads Osborn's roles, skills and the prompts the roles read into a worker repo at a
// pinned commit of Erriccc/osborn, before Claude Code starts (#883).
//
//   node worker-sync.mjs <40-hex-sha> [destRepoDir]
//
// Files only: regular files under .claude/{agents,skills} and agent/src/prompts/*.md
// (the roles say to read those); symlinks and anything else are skipped and counted.
// Each synced folder is replaced, so untracked copies of them are removed on purpose;
// a worker that tracks any of these paths is refused, and the copies are added to .git/info/exclude; hooks are never copied. Nothing from an issue or PR is read.
// The pin is the caller's choice (the worker workflow's OSBORN_PIN); a branch or
// tag name is refused so a bump is always a deliberate commit change.
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_REPO = 'Erriccc/osborn'
const SYNC_DIRS = ['agents', 'skills']
export const isPin = (s) => /^[0-9a-f]{40}$/.test(s ?? '')

/** Copy regular files from srcClaude/<dir> to destClaude/<dir>. Returns { copied, skipped }. */
function copyTree(src, dest, keep = () => true) {
  let copied = 0
  let skipped = 0
  for (const entry of readdirSync(src)) {
    const from = join(src, entry)
    const st = lstatSync(from)
    if (st.isDirectory()) {
      const r = copyTree(from, join(dest, entry), keep)
      copied += r.copied
      skipped += r.skipped
    } else if (st.isFile() && keep(entry)) {
      mkdirSync(dest, { recursive: true })
      cpSync(from, join(dest, entry))
      copied++
    } else skipped++
  }
  return { copied, skipped }
}

/** Replace destClaude/<dir> with the source's, for each synced dir. Returns the agent names loaded. */
export function syncClaude(srcClaude, destClaude) {
  const total = { copied: 0, skipped: 0 }
  for (const d of SYNC_DIRS) {
    const from = join(srcClaude, d)
    if (!existsSync(from) || !lstatSync(from).isDirectory()) continue
    rmSync(join(destClaude, d), { recursive: true, force: true })
    const r = copyTree(from, join(destClaude, d))
    total.copied += r.copied
    total.skipped += r.skipped
  }
  const agentsDir = join(destClaude, 'agents')
  const agents = existsSync(agentsDir)
    ? readdirSync(agentsDir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort()
    : []
  return { ...total, agents }
}

/** Replace destRoot/agent/src/prompts with the source's *.md files. */
export function syncPrompts(srcRoot, destRoot) {
  const from = join(srcRoot, 'agent', 'src', 'prompts')
  if (!existsSync(from) || !lstatSync(from).isDirectory()) return { copied: 0, skipped: 0 }
  const to = join(destRoot, 'agent', 'src', 'prompts')
  rmSync(to, { recursive: true, force: true })
  return copyTree(from, to, (f) => f.endsWith('.md'))
}

/** Refuse when the worker tracks any synced path (the sync would delete its files); else keep the copies out of git. */
export function protectWorker(destRoot) {
  const paths = ['.claude/agents', '.claude/skills', 'agent/src/prompts']
  const ls = spawnSync('git', ['-C', destRoot, 'ls-files', '--', ...paths], { encoding: 'utf8' })
  if (ls.status === 0 && ls.stdout.trim()) {
    throw new Error(`the worker repo already tracks ${ls.stdout.trim().split('\n')[0]} (and maybe more); refusing to replace tracked files`)
  }
  const gd = spawnSync('git', ['-C', destRoot, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' })
  if (gd.status !== 0) return
  const file = resolve(destRoot, gd.stdout.trim())
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, paths.map((x) => `/${x}/\n`).join(''))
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
    const r = syncClaude(join(out, '.claude'), join(dest, '.claude'))
    const p = syncPrompts(out, dest)
    r.copied += p.copied
    r.skipped += p.skipped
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

#!/usr/bin/env node
// Loads Osborn's roles, skills and workflows into a worker repo's .claude/ at a
// pinned commit of Erriccc/osborn, before Claude Code starts (#883).
//
//   node worker-sync.mjs <40-hex-sha> [destRepoDir]
//
// Files only: regular files under .claude/{agents,skills,workflows}; symlinks and
// anything else are skipped and counted. Nothing from an issue or PR is read.
// The pin is the caller's choice (the worker workflow's WORKER_PIN); a branch or
// tag name is refused so a bump is always a deliberate commit change.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SOURCE_REPO = 'Erriccc/osborn'
export const SYNC_DIRS = ['agents', 'skills', 'workflows']
export const isPin = (s) => /^[0-9a-f]{40}$/.test(s ?? '')

/** Copy regular files from srcClaude/<dir> to destClaude/<dir>. Returns { copied, skipped }. */
export function copyTree(src, dest) {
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
    const r = syncClaude(join(out, '.claude'), join(dest, '.claude'))
    console.log(`worker-sync: pin ${pin}`)
    console.log(`worker-sync: ${r.copied} files copied, ${r.skipped} non-regular entries skipped`)
    console.log(`worker-sync: roles loaded: ${r.agents.join(', ')}`)
  } catch (e) {
    console.error(`worker-sync: ${e.message}`)
    process.exit(1)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()

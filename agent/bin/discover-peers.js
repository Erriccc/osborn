#!/usr/bin/env node

// osborn-discover-peers — thin shim. Runs src/discover-peers.ts via tsx in dev, or the
// compiled dist/discover-peers.js after `npm install`. Mirrors bin/cli.js.

import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { existsSync, lstatSync, symlinkSync } from 'fs'
import os from 'os'
import { superviseChild } from './child-exit.js'

// Same /workspace/.claude symlink guard as cli.js so stores resolve on Fly machines.
try {
  const home = os.homedir()
  const target = '/workspace/.claude'
  const link = join(home, '.claude')
  if (existsSync(target) && home !== '/workspace') {
    let needsLink = true
    try { needsLink = !lstatSync(link).isSymbolicLink() } catch {}
    if (needsLink) symlinkSync(target, link)
  }
} catch {}

const __dirname = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)

const srcPath = join(__dirname, '..', 'src', 'discover-peers.ts')
const distPath = join(__dirname, '..', 'dist', 'discover-peers.js')

let child
if (existsSync(srcPath)) {
  const tsxPath = join(__dirname, '..', 'node_modules', '.bin', 'tsx')
  child = spawn(tsxPath, [srcPath, ...args], { stdio: 'inherit', cwd: join(__dirname, '..'), env: process.env })
} else if (existsSync(distPath)) {
  child = spawn('node', [distPath, ...args], { stdio: 'inherit', cwd: join(__dirname, '..'), env: process.env })
} else {
  console.error('Error: neither src/discover-peers.ts nor dist/discover-peers.js found')
  process.exit(1)
}

superviseChild(child, { name: 'osborn-discover-peers' })

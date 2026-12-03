#!/usr/bin/env node
// Read-only digest scan (#872): runs agent/src/digest-scan.ts with the agent's own tsx.
// Usage: node scripts/digest-scan.mjs [--dry-run] [--tracked file] [--out dir] [--only owner/name]
// Set GITHUB_TOKEN for a higher rate limit; it is sent to api.github.com only.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const agent = join(dirname(fileURLToPath(import.meta.url)), '..', 'agent')
const tsx = join(agent, 'node_modules', '.bin', 'tsx')
if (!existsSync(tsx)) { console.error('tsx not found: run `npm install` in agent/ first'); process.exit(1) }
const r = spawnSync(tsx, [join(agent, 'src', 'digest-scan.ts'), ...process.argv.slice(2)], { stdio: 'inherit' })
process.exit(r.status ?? 1)

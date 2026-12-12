/**
 * project-id.ts — the id a project's server-side repo link is stored under (#653).
 *
 * `git:<owner/repo>` (lowercased) when the folder has a github.com origin, else `dir:<16 hex>` of the folder's
 * real absolute path (symlinks followed, so two paths to one folder share an id). The frontend checks the same shape (`PROJECT_ID_RE` in frontend/src/lib/project-repo.ts).
 * Cached per cwd for the process (the origin read is a git call).
 */
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { githubIssueBase } from './steward-verdict.js'

/** `owner/name` of the working repo's github.com origin, else undefined. */
export function repoFromCwd(cwd: string): string | undefined {
  const base = cwd ? githubIssueBase(cwd) : undefined
  const m = base?.match(/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/?$/)
  return m ? `${m[1]}/${m[2]}` : undefined
}

const byCwd = new Map<string, string>()

export function projectIdFor(cwd: string): string {
  const hit = byCwd.get(cwd)
  if (hit) return hit
  const repo = repoFromCwd(cwd)
  const id = repo ? `git:${repo.toLowerCase()}` : `dir:${createHash('sha256').update(realDir(cwd)).digest('hex').slice(0, 16)}`
  byCwd.set(cwd, id)
  return id
}

function realDir(cwd: string): string {
  try { return realpathSync(cwd) } catch { return resolve(cwd) }
}

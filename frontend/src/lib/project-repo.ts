// The project-to-repo link (#653): one GitHub repo per (account, project), stored in `project_repos`
// (migration 028) and written only after the user's explicit confirmation. The agent sends a project id,
// never a repo; the server looks the repo up here. Pure rules plus the two table calls (the client is passed in).
import { validRepo } from './follow-through'
import type { PushableRepo } from './github-issue-mirror'

/** `git:<owner/repo>` (lowercased github.com origin) or `dir:<16 hex>` (hash of the folder path); see agent/src/project-id.ts. */
export const PROJECT_ID_RE = /^(?:git:[a-z0-9_.-]{1,100}\/[a-z0-9_.-]{1,100}|dir:[0-9a-f]{16})$/
export const validProjectId = (id: unknown): id is string => typeof id === 'string' && PROJECT_ID_RE.test(id)

/** A new repo's name: GitHub's name characters only. */
export const REPO_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/
export const validRepoName = (name: unknown): name is string => typeof name === 'string' && REPO_NAME_RE.test(name) && name !== '.' && name !== '..'

export type CandidateReason = 'origin' | 'name' | 'other'
export interface RepoCandidate { repo: string; private: boolean; reason: CandidateReason }
export const MAX_CANDIDATES = 5

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Which pushable repos to offer for a project, best first, at most 5: the repo equal to a valid `originRepo`
 * (a suggestion only), then repos whose name equals the project name, then those whose name contains it
 * (case-insensitive, punctuation ignored). Anything else is not offered.
 */
export function rankCandidates(repos: PushableRepo[], name?: string, originRepo?: string): RepoCandidate[] {
  const out: RepoCandidate[] = []
  const seen = new Set<string>()
  const add = (r: PushableRepo, reason: CandidateReason) => {
    const k = r.repo.toLowerCase()
    if (seen.has(k) || out.length >= MAX_CANDIDATES) return
    seen.add(k)
    out.push({ repo: r.repo, private: r.private, reason })
  }
  if (typeof originRepo === 'string' && validRepo(originRepo)) {
    const hit = repos.find((r) => r.repo.toLowerCase() === originRepo.toLowerCase())
    if (hit) add(hit, 'origin')
  }
  const want = typeof name === 'string' ? norm(name) : ''
  if (want) {
    const short = (r: PushableRepo) => norm(r.repo.split('/').pop() ?? '')
    for (const r of repos) if (short(r) === want) add(r, 'name')
    for (const r of repos) if (short(r).includes(want)) add(r, 'name')
  }
  return out
}

/** The linked repo for (user, project); `undefined` when none; null when the table cannot be read. */
export async function linkedRepo(admin: any, userId: string, projectId: string): Promise<string | undefined | null> {
  try {
    const { data, error } = await admin.from('project_repos').select('github_repo').eq('user_id', userId).eq('project_id', projectId).limit(1)
    if (error) return null
    const repo = Array.isArray(data) ? data[0]?.github_repo : undefined
    return typeof repo === 'string' && repo ? repo : undefined
  } catch {
    return null
  }
}

/**
 * Write the link once. Never replaces another repo: a row that already exists (a race) is re-read, and the result is
 * `linked` only when it names the same repo.
 */
export async function insertLink(admin: any, userId: string, projectId: string, repo: string): Promise<'linked' | 'conflict' | 'failed'> {
  try {
    const { error } = await admin.from('project_repos').insert({ user_id: userId, project_id: projectId, github_repo: repo })
    if (!error) return 'linked'
    if (error.code !== '23505') return 'failed'
  } catch {
    return 'failed'
  }
  const now = await linkedRepo(admin, userId, projectId)
  if (now === null || now === undefined) return 'failed'
  return now.toLowerCase() === repo.toLowerCase() ? 'linked' : 'conflict'
}

/** Points an existing link at another repo; the caller has checked access to it. */
export async function replaceLink(admin: any, userId: string, projectId: string, repo: string): Promise<boolean> {
  try {
    const { error } = await admin.from('project_repos').update({ github_repo: repo, confirmed_at: new Date().toISOString() }).eq('user_id', userId).eq('project_id', projectId)
    return !error
  } catch {
    return false
  }
}

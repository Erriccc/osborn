// Fewer API calls per ledger run (#980). A sweep used to read each open PR's checks with 2 REST calls and each agent PR
// with 2 more (pull, commits): about 4 to 6 per PR. `prFactsQuery` reads head, mergeability, commits, the first 100 changed files and every check and
// status of up to PR_CHUNK PRs in one GraphQL call; `fromNode` gives back the REST shapes the planners already take.
// `etagGet` makes a repeat read of an unchanged list or object free: a 304 answer does not count against the rate limit.
// The same 304 rule as agent/src/repo-match.ts `makeGh`, over the `gh` CLI (its transport is `fetch`, so the code is not shared).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'

export const PR_CHUNK = 25

/** `<!-- <name> {json} -->`: one line with no `<` or `>` inside, so a value cannot end the comment. The ledger body keeps its state in these. */
export const jsonMarker = (name: string, value: unknown) => `<!-- ${name} ${JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')} -->`
/** The parsed JSON of the first `<!-- <name> {json} -->` in `body`; null when absent or not JSON. */
export function readJsonMarker(name: string, body: unknown): any {
  const m = new RegExp(`<!-- ${name} (.*?) -->`).exec(String(body ?? ''))
  try { return JSON.parse(m?.[1] ?? '{}') } catch { return null }
}

/** One GraphQL query for these PRs: `p<number>` aliases, each with head, mergeability, last 100 commits, up to 100 checks and the first 100 changed files. */
export function prFactsQuery(numbers: number[]): string {
  const one = (n: number) => `p${n}:pullRequest(number:${Number(n)}){number state merged mergeable headRefOid changedFiles files(first:100){nodes{path changeType}} ` +
    `commits(last:100){nodes{commit{committedDate authoredDate author{user{login} name email}}}} ` +
    `headCommit:commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{__typename ` +
    `...on CheckRun{name status conclusion databaseId} ...on StatusContext{context state description}}}}}}}}`
  return `query($o:String!,$n:String!){repository(owner:$o,name:$n){${numbers.map(one).join(' ')}}}`
}

/** A commit author's login: a user's own, else a GitHub App's `<app>[bot]` (GraphQL gives a bot no `user`; REST names it by login, and `humanTouch` must not count it as a person). */
const authorLogin = (a: any): string | null => a?.user?.login ?? (/\[bot\]$/.test(String(a?.name ?? '')) ? String(a.name) : null)

/** A changed file of a PR, with REST's status words (`added`, `removed`, `modified`, `renamed`...); `previous` only from REST. */
export type PrFile = { path: string; status: string; previous?: string }
/** REST `pulls/<n>/files` entries as PrFile. */
export const restFiles = (fs: any[]): PrFile[] => fs.map((f) => ({ path: String(f.filename), status: String(f.status), ...(f.previous_filename ? { previous: String(f.previous_filename) } : {}) }))
const CHANGE_TYPE: Record<string, string> = { ADDED: 'added', DELETED: 'removed', MODIFIED: 'modified', RENAMED: 'renamed', COPIED: 'copied', CHANGED: 'changed' }

/** A GraphQL pull node as the REST pieces the sweep reads: check runs, statuses, the pull's state, mergeable, commits and files (null when the node has none, has no changedFiles count, or lists fewer than it). */
export function fromNode(node: any) {
  const contexts: any[] = node?.headCommit?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []
  const lower = (s: any) => (typeof s === 'string' ? s.toLowerCase() : s)
  const checkRuns = contexts.filter((c) => c?.__typename === 'CheckRun')
    .map((c) => ({ id: c.databaseId, name: c.name, status: lower(c.status), conclusion: lower(c.conclusion) }))
  const statuses = contexts.filter((c) => c?.__typename === 'StatusContext')
    .map((c) => ({ context: c.context, state: lower(c.state) === 'expected' ? 'pending' : lower(c.state), description: c.description ?? '' }))
  const commits = (node?.commits?.nodes ?? []).map(({ commit: c }: any) => ({
    author: authorLogin(c?.author) ? { login: authorLogin(c.author) } : null,
    commit: { author: { name: c?.author?.name, date: c?.authoredDate }, committer: { date: c?.committedDate } } }))
  const merged = !!node?.merged
  const fileNodes: any[] | undefined = node?.files?.nodes
  const files: PrFile[] | null = Array.isArray(fileNodes) && typeof node?.changedFiles === 'number' && fileNodes.length >= node.changedFiles
    ? fileNodes.map((f) => ({ path: String(f?.path), status: CHANGE_TYPE[f?.changeType] ?? lower(f?.changeType) })) : null
  return { checkRuns, statuses, commits, merged, files, state: merged ? 'merged' : lower(node?.state),
    mergeable: node?.mergeable === 'MERGEABLE' ? true : node?.mergeable === 'CONFLICTING' ? false : null, headSha: node?.headRefOid as string }
}

/** Read every PR's facts in chunks of PR_CHUNK. `run` sends one query and returns its parsed answer. Map: number -> fromNode. */
export function readPrFacts(numbers: number[], run: (query: string) => any) {
  const out = new Map<number, ReturnType<typeof fromNode>>()
  for (let i = 0; i < numbers.length; i += PR_CHUNK) {
    const repo = run(prFactsQuery(numbers.slice(i, i + PR_CHUNK)))?.data?.repository ?? {}
    for (const n of numbers.slice(i, i + PR_CHUNK)) if (repo[`p${n}`]) out.set(n, fromNode(repo[`p${n}`]))
  }
  return out
}

/** `gh api -i` output -> status, etag and body. */
export function parseResponse(raw: string): { status: number; etag: string | null; body: string } {
  const at = raw.search(/\r?\n\r?\n/)
  const head = at < 0 ? raw : raw.slice(0, at)
  return { status: Number(/^HTTP\/[\d.]+ (\d{3})/.exec(head)?.[1] ?? 0), etag: /^etag:\s*(.+?)\s*$/im.exec(head)?.[1] ?? null,
    body: at < 0 ? '' : raw.slice(at).replace(/^\r?\n\r?\n/, '') }
}

export type EtagStore = { get(key: string): { etag: string; body: string } | undefined; set(key: string, v: { etag: string; body: string }): void }
/** An etag file older than this is deleted when the store opens (a key such as `issues/comments?since=` is new every run, so the folder would only grow); an unchanged entry that old is just read once more. */
export const ETAG_MAX_AGE_MS = 3 * 864e5
/** A file-backed store under `dir` (the workflow restores and saves it with actions/cache); no dir, no store. */
export function fileStore(dir: string | undefined, now = Date.now()): EtagStore | null {
  if (!dir) return null
  try { for (const f of readdirSync(dir)) { const p = `${dir}/${f}`; if (now - statSync(p).mtimeMs > ETAG_MAX_AGE_MS) unlinkSync(p) } } catch { /* no folder yet, or a file already gone */ }
  const file = (k: string) => `${dir}/${createHash('sha256').update(k).digest('hex').slice(0, 40)}.json`
  return {
    get(k) { try { return JSON.parse(readFileSync(file(k), 'utf8')) } catch { return undefined } },
    set(k, v) { try { if (!existsSync(dir)) mkdirSync(dir, { recursive: true }); writeFileSync(file(k), JSON.stringify(v)) } catch { /* a cache that cannot be written is only a miss */ } },
  }
}

/**
 * One conditional GET. With a cached etag it sends If-None-Match; a 304 returns the cached body (`cached: true`, no rate
 * limit cost). `exec(args)` runs `gh` and returns its stdout, and may throw an error that carries `stdout` (gh exits non-zero on 304).
 */
export function etagGet(path: string, store: EtagStore | null, exec: (args: string[]) => string): { body: string; cached: boolean } {
  const prior = store?.get(path)
  const args = ['api', '-i', ...(prior ? ['-H', `If-None-Match: ${prior.etag}`] : []), path]
  let raw: string
  try { raw = exec(args) } catch (e: any) { raw = String(e?.stdout ?? ''); if (!/^HTTP\/[\d.]+ 304/.test(raw)) throw e }
  const r = parseResponse(raw)
  if (r.status === 304 && prior) return { body: prior.body, cached: true }
  if (store && r.etag && r.status === 200) store.set(path, { etag: r.etag, body: r.body })
  return { body: r.body, cached: false }
}

export const ghExec = (args: string[]) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 28 })

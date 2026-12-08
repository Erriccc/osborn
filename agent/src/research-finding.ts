// Local write of one research finding as docs/research/YYYY-MM-DD-<slug>.md plus an INDEX.md row
// (#842, slice 1 of docs/design/research-findings-storage.md). Pure file I/O inside the project
// folder: no GitHub or network call. Incognito and no-repo projects use only this. Caller: a researcher's
// return ending in a FINDING: block (researchFindingFromReturn), written at SubagentStop in claude-llm.ts.
// Only the Findings file is in the tracked folder. The Private text and INDEX.md go to
// docs/research/.private/, which holds a `*` .gitignore, so a `git add -A` never publishes them.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { detectSecrets } from './content/secret-rules.js'
import { normalizeWs as oneLine } from './content/lens-quotes.js'
import { cell, INDEX_FILE } from './content/lens-library-index.js'
import { writeAtomic } from './content/content-manifest.js'
import { isRepoSlug, readPublicSince } from './config.js'
import { bullet, sections } from './tested-change.js'
import { postResearchPr, projectRepoCall } from './follow-through-client.js'
import { projectIdFor } from './project-id.js'
import { osbornFrontendUrl } from './pushover.js'

export interface ResearchFinding {
  title: string
  session: string
  /** YYYY-MM-DD, default today (UTC). Anything else is refused as invalid. */
  date?: string
  /** Stable key: a rewritten finding with the same id updates its file. Default: slug of the title. */
  id?: string
  visibility?: 'private' | 'public'
  status?: string
  sources?: string[]
  findings: string
  private?: string
}

export type WriteFindingResult =
  | { ok: true; path: string; indexPath: string; privatePath?: string }
  | { ok: false; reason: 'secret' | 'invalid'; kinds?: string[] }

const INDEX_HEAD = '# Research index\n\n| File | Title | Date | Status |\n|---|---|---|---|\n'

const trimDashes = (s: string) => s.replace(/^-+|-+$/g, '')
const hash = (s: string, n: number) => createHash('sha256').update(s).digest('hex').slice(0, n)
const q = (s: string) => JSON.stringify(s)
const today = () => new Date().toISOString().slice(0, 10)

// A short hash of the full text keeps a long or non-Latin title from colliding or going empty.
function slugify(s: string): string {
  const full = trimDashes(s.toLowerCase().replace(/[^a-z0-9]+/g, '-'))
  const cut = trimDashes(full.slice(0, 60))
  if (!cut) return hash(s, 12)
  return cut === full ? cut : `${cut}-${hash(s, 6)}`
}

export function writeFinding(projectDir: string, f: ResearchFinding): WriteFindingResult {
  const title = oneLine(f.title || '')
  const body = (f.findings || '').trim()
  const status = oneLine(f.status || 'draft')
  const baseSlug = slugify(oneLine(f.id || title))
  if (!title || !body || !f.session) return { ok: false, reason: 'invalid' }
  if (f.date && (!/^\d{4}-\d{2}-\d{2}$/.test(f.date) || isNaN(Date.parse(f.date)) || new Date(f.date).toISOString().slice(0, 10) !== f.date)) return { ok: false, reason: 'invalid' }
  const date = f.date || today()

  const sources = (f.sources || []).map(oneLine).filter(Boolean)
  const kinds = [...new Set(detectSecrets([title, baseSlug, f.id || '', status, f.session, body, f.private || '', ...sources].join('\n'), { assistant: true }).map((h) => h.kind))]
  if (kinds.length) return { ok: false, reason: 'secret', kinds }

  const dir = join(projectDir, 'docs', 'research')
  // A symlinked docs/research or .private would send the writes outside the project.
  for (const d of [join(projectDir, 'docs'), dir, join(dir, '.private')]) {
    try { if (lstatSync(d).isSymbolicLink()) return { ok: false, reason: 'invalid' } } catch {}
  }
  // Without an id, a title whose slug another session's finding already holds gets its own file.
  let slug = baseSlug
  const held = f.id ? null : existingFile(dir, slug)
  if (held && !readFileSync(join(dir, held), 'utf8').split('\n---\n')[0].includes(`\nsession: ${q(f.session)}`)) {
    slug = `${slug}-${hash(`${title}\n${f.session}`, 6)}`
  }

  const priv = (f.private || '').trim()
  // A rewritten finding (same id) keeps its original date and file.
  const existing = existingFile(dir, slug)
  const text =
    `---\ntitle: ${q(title)}\ndate: ${existing ? existing.slice(0, 10) : date}\nsession: ${q(f.session)}\nid: ${q(slug)}\n` +
    `visibility: ${f.visibility === 'public' ? 'public' : 'private'}\nstatus: ${q(status)}\n` +
    `sources:${sources.length ? '' : ' []'}\n${sources.map((s) => `  - ${q(s)}`).join('\n')}${sources.length ? '\n' : ''}---\n\n` +
    `## Findings\n\n${body}\n`

  const privDir = join(dir, '.private')
  mkdirSync(privDir, { recursive: true })
  const file = existing || `${date}-${slug}.md`
  const path = join(dir, file)
  writeAtomic(path, text)

  writeAtomic(join(privDir, '.gitignore'), '*\n')
  const privatePath = priv ? join(privDir, file) : undefined
  if (privatePath) writeAtomic(privatePath, `# ${title}\n\n## Private\n\n${priv}\n`)
  else if (f.private !== undefined) rmSync(join(privDir, file), { force: true })

  const indexPath = join(privDir, INDEX_FILE)
  const row = `| [${file}](../${file}) | ${cell(title)} | ${existing ? existing.slice(0, 10) : date} | ${cell(status)} |`
  const old = existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : INDEX_HEAD
  const lines = old.split('\n')
  const at = lines.findIndex((l) => l.startsWith(`| [${file}]`))
  if (at >= 0) lines[at] = row
  else {
    while (lines.length && lines[lines.length - 1] === '') lines.pop()
    lines.push(row, '')
  }
  writeAtomic(indexPath, lines.join('\n'))
  return { ok: true, path, indexPath, privatePath }
}

const FINDING_HEADING_RE = /^(?:\*\*)?(FINDING|SOURCES|PRIVATE)(?:\*\*)?\s*:\s*(?:\*\*)?(.*)$/
const MAX_TITLE = 120
const MAX_SOURCES = 10

/**
 * A researcher's return ending in `FINDING: <title>` (then `SOURCES:`, `PRIVATE:`), as writeFinding input without the
 * session; null when there is no FINDING heading, title or findings text. Not redacted: writeFinding refuses secrets.
 */
export function researchFindingFromReturn(msg: string): { title: string; sources: string[]; findings: string; private?: string } | null {
  const lines = String(msg || '').split('\n')
  // Upper-case only, the last one, and only as the trailing block: another heading after it means it is prose.
  const at = lines.map((l) => FINDING_HEADING_RE.exec(l)?.[1]).lastIndexOf('FINDING')
  if (at < 0 || lines.slice(at + 1).some((l) => /^\s*#{1,6}\s/.test(l))) return null
  const title = oneLine(FINDING_HEADING_RE.exec(lines[at])![2].replace(/\*\*/g, '')).slice(0, MAX_TITLE).trim()
  const findings = lines.slice(0, at).join('\n').trim()
  if (!title || !findings) return null
  const sec = sections(lines.slice(at).join('\n'), FINDING_HEADING_RE)
  const sources = (sec.get('SOURCES') ?? []).map((l) => oneLine(bullet(l))).filter(Boolean).slice(0, MAX_SOURCES)
  const priv = (sec.get('PRIVATE') ?? []).join('\n').trim()
  return { title, sources, findings, ...(priv ? { private: priv } : {}) }
}

function existingFile(dir: string, slug: string): string | null {
  try {
    return readdirSync(dir).find((n) => /^\d{4}-\d{2}-\d{2}-/.test(n) && n.slice(11, -3) === slug) || null
  } catch {
    return null
  }
}

export interface PublishDeps {
  repo?: string
  syncToken?: string
  frontendUrl?: string
  fetchFn?: typeof fetch
}

/**
 * Public-mode project with a filing repo: render the finding in a scratch folder (same checks as the local write), send
 * only the Findings file to the frontend, which opens the `research` PR. The project's own docs/ is never touched and
 * the Private text never leaves the scratch folder. Returns the frontend's answer, or null when nothing was sent.
 */
export async function publishResearchFinding(cwd: string, finding: NonNullable<ReturnType<typeof researchFindingFromReturn>>, session: string, deps: PublishDeps = {}) {
  const syncToken = deps.syncToken ?? process.env.OSBORN_SYNC_TOKEN
  if (!syncToken) return null
  // The repo is the one the user confirmed for this project on the server (#653), never one derived from the folder.
  let repo = deps.repo
  if (!repo) {
    const st = await projectRepoCall(deps.frontendUrl ?? osbornFrontendUrl(), syncToken, { action: 'status', projectId: projectIdFor(cwd) }, deps.fetchFn, 3000)
    if (st.ok && st.data.linked === true && typeof st.data.repo === 'string' && isRepoSlug(st.data.repo)) repo = st.data.repo
  }
  if (!repo) return null
  const scratch = mkdtempSync(join(tmpdir(), 'osborn-research-'))
  try {
    const w = writeFinding(scratch, { ...finding, private: undefined, session })
    if (!('path' in w)) { console.log(`[research-finding] not sent: ${w.reason} ${(w.kinds ?? []).join(',')}`); return null }
    const r = await postResearchPr(deps.frontendUrl ?? osbornFrontendUrl(), syncToken, repo, { path: `docs/research/${basename(w.path)}`, title: finding.title, content: readFileSync(w.path, 'utf8') }, deps.fetchFn, undefined, (d) => console.log(`[research-finding] pr refused: ${d}`))
    if (r) console.log(`[research-finding] ${r.action}${r.url ? ` ${r.url}` : ''}`)
    return r
  } catch (e: any) {
    console.log(`[research-finding] not sent: ${e?.message ?? e}`)
    return null
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** SubagentStop hook body (#621): save a researcher's FINDING block. Incognito: a local file. Public mode: a `research` PR through the frontend (fire and forget). Never throws. */
export function saveResearchFinding(cwd: string, msg: string, session: string): void {
  const finding = researchFindingFromReturn(msg)
  if (!finding) return
  if (readPublicSince(cwd)) { void publishResearchFinding(cwd, finding, session).catch(() => {}); return }
  try {
    const w = writeFinding(cwd, { ...finding, session })
    console.log('path' in w ? `[research-finding] wrote ${w.path}` : `[research-finding] refused: ${w.reason} ${(w.kinds ?? []).join(',')}`)
  } catch (e: any) {
    console.log(`[research-finding] refused: ${e?.message ?? e}`)
  }
}

// Local write of one research finding as docs/research/YYYY-MM-DD-<slug>.md plus an INDEX.md row
// (#842, slice 1 of docs/design/research-findings-storage.md). Pure file I/O inside the project
// folder: no GitHub or network call. Incognito and no-repo projects use only this.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { detectSecrets } from './content/secret-rules.js'

export interface ResearchFinding {
  title: string
  session: string
  /** YYYY-MM-DD, default today (UTC). */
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
  | { ok: true; path: string; indexPath: string }
  | { ok: false; reason: 'secret' | 'invalid'; kinds?: string[] }

const INDEX_HEAD = '# Research index\n\n| File | Title | Date | Status |\n|---|---|---|---|\n'

const trimDashes = (s: string) => s.replace(/^-+|-+$/g, '')
const hash = (s: string, n: number) => createHash('sha256').update(s).digest('hex').slice(0, n)

// A short hash of the full text keeps a long or non-Latin title from colliding or going empty.
function slugify(s: string): string {
  const full = trimDashes(s.toLowerCase().replace(/[^a-z0-9]+/g, '-'))
  const cut = trimDashes(full.slice(0, 60))
  if (!cut) return hash(s, 12)
  return cut === full ? cut : `${cut}-${hash(s, 6)}`
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const cell = (s: string) => oneLine(s).replace(/\|/g, '\\|')

export function writeFinding(projectDir: string, f: ResearchFinding): WriteFindingResult {
  const title = oneLine(f.title || '')
  const body = (f.findings || '').trim()
  const status = oneLine(f.status || 'draft')
  const slug = slugify(oneLine(f.id || title))
  const date = f.date && /^\d{4}-\d{2}-\d{2}$/.test(f.date) ? f.date : new Date().toISOString().slice(0, 10)
  if (!title || !body || !f.session) return { ok: false, reason: 'invalid' }

  const sources = (f.sources || []).map(oneLine).filter(Boolean)
  const kinds = [...new Set(detectSecrets([title, slug, status, f.session, body, f.private || '', ...sources].join('\n'), { assistant: true }).map((h) => h.kind))]
  if (kinds.length) return { ok: false, reason: 'secret', kinds }

  const fingerprint = createHash('sha256').update(`${title}\n${body}\n${f.private || ''}`).digest('hex').slice(0, 12)
  const q = (s: string) => JSON.stringify(s)
  const text =
    `---\ntitle: ${q(title)}\ndate: ${date}\nsession: ${q(f.session)}\nid: ${slug}\nfingerprint: ${fingerprint}\n` +
    `visibility: ${f.visibility === 'public' ? 'public' : 'private'}\nstatus: ${q(status)}\n` +
    `sources:${sources.length ? '' : ' []'}\n${sources.map((s) => `  - ${q(s)}`).join('\n')}${sources.length ? '\n' : ''}---\n\n` +
    `## Findings\n\n${body}\n\n## Private\n\n${(f.private || '').trim()}\n`

  const dir = join(projectDir, 'docs', 'research')
  mkdirSync(dir, { recursive: true })
  // A rewritten finding (same id) keeps its original date and file.
  const existing = existingFile(dir, slug)
  const file = existing || `${date}-${slug}.md`
  const path = join(dir, file)
  writeFileSync(path, text)

  const indexPath = join(dir, 'INDEX.md')
  const row = `| [${file}](${file}) | ${cell(title)} | ${existing ? existing.slice(0, 10) : date} | ${cell(status)} |`
  const old = existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : INDEX_HEAD
  const lines = old.split('\n')
  const at = lines.findIndex((l) => l.startsWith(`| [${file}]`))
  if (at >= 0) lines[at] = row
  else {
    while (lines.length && lines[lines.length - 1] === '') lines.pop()
    lines.push(row, '')
  }
  writeFileSync(indexPath, lines.join('\n'))
  return { ok: true, path, indexPath }
}

function existingFile(dir: string, slug: string): string | null {
  try {
    return readdirSync(dir).find((n) => n.endsWith(`-${slug}.md`) && /^\d{4}-\d{2}-\d{2}-/.test(n) && n.slice(11, -3) === slug) || null
  } catch {
    return null
  }
}

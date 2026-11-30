// Report-only transcript sweep (#452). Reads the per-session loop ledgers on this machine
// and checks repo evidence (commit subjects, PR and issue titles) for each open item.
// Writes nothing, files nothing, posts nothing: it prints one summary per theme (project).
// Run daily or weekly: `npx tsx scripts/transcript-sweep.ts [--json] [--days 14]`.
import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { terms } from '../agent/src/stopwords.js'
import { fileableLoops, listLedgers, readLoopRecordsAt, repoFromCwd, type LoopItem } from '../agent/src/loops-ledger.js'
import { scrubText } from '../frontend/src/lib/follow-through.js'
import { DAY, shared } from './issue-sweep.js'

const DEFAULT_DAYS = 14

export interface EvidenceRow { kind: 'commit' | 'pr' | 'issue'; ref: string; text: string; at: number; url?: string }
export interface Ledger { sessionId: string; cwd?: string; items: LoopItem[]; evidence: EvidenceRow[] }
export type Verdict = 'done' | 'partly' | 'not done'
export interface Finding { sessionId: string; text: string; kind: string; verdict: Verdict; evidence?: string }

/** done: an evidence row from after the item shares 3+ terms (or most of a short item's); partly: 2 shared; else not done. */
export function judge(item: LoopItem, evidence: EvidenceRow[]): { verdict: Verdict; row?: EvidenceRow } {
  const want = terms(item.text)
  const since = Date.parse(item.at)
  let best: { n: number; row?: EvidenceRow } = { n: 0 }
  for (const row of evidence) {
    if (row.at < since) continue
    const n = shared(terms(row.text), want)
    if (n > best.n) best = { n, row }
  }
  const need = Math.min(3, Math.max(2, want.size))
  if (best.n >= need) return { verdict: 'done', row: best.row }
  if (best.n >= 2 || (best.n >= 1 && want.size <= 1)) return { verdict: 'partly', row: best.row }
  return { verdict: 'not done' }
}

/** One theme per repo (else folder name). Items are the ledger's fileable ones: no delegated-work rows, no inferred points. */
export function sweepTranscripts({ ledgers, now = Date.now(), days = DEFAULT_DAYS }: { ledgers: Ledger[]; now?: number; days?: number }) {
  const themes: Record<string, Finding[]> = {}
  for (const l of ledgers) {
    const theme = l.cwd ? repoFromCwd(l.cwd) ?? basename(l.cwd) : 'unknown project'
    for (const item of l.items) {
      const age = now - Date.parse(item.at)
      if (!(age >= 0 && age <= days * DAY)) continue
      const { verdict, row } = judge(item, l.evidence)
      ;(themes[theme] ??= []).push({
        sessionId: l.sessionId.slice(0, 8), kind: item.kind, text: scrubText(item.text), verdict,
        ...(row ? { evidence: `${row.kind} ${row.ref}${row.url ? ` ${row.url}` : ''}` } : {}),
      })
    }
  }
  const counts = { done: 0, partly: 0, 'not done': 0 }
  for (const f of Object.values(themes).flat()) counts[f.verdict]++
  return { themes, counts }
}

export function render(r: ReturnType<typeof sweepTranscripts>): string {
  const out = [`# Transcript sweep (report only)`, '', `done ${r.counts.done}, partly ${r.counts.partly}, not done ${r.counts['not done']}`]
  for (const [theme, fs] of Object.entries(r.themes)) {
    out.push('', `## ${theme}`)
    for (const v of ['not done', 'partly', 'done'] as Verdict[]) {
      for (const f of fs.filter((x) => x.verdict === v))
        out.push(`- [${v}] ${f.kind}: ${f.text} (session ${f.sessionId})${f.evidence ? ` — ${f.evidence}` : ''}`)
    }
  }
  if (!Object.keys(r.themes).length) out.push('', 'Nothing open in the window.')
  return out.join('\n')
}

function sh(cmd: string, args: string[], cwd?: string): string {
  try { return execFileSync(cmd, args, { encoding: 'utf8', cwd, maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return '' }
}

/** Commit subjects (default branch) since `sinceMs` in `cwd`, and (when `gh` works there) PR and issue titles. */
export function gatherEvidence(cwd: string, sinceMs: number): EvidenceRow[] {
  const rows: EvidenceRow[] = []
  const since = new Date(sinceMs).toISOString()
  const day = since.slice(0, 10)
  // Default branch only (local refs, not fetched): unmerged branch commits are not evidence.
  const base = ['origin/HEAD', 'origin/main'].find((r) => sh('git', ['rev-parse', '--verify', '-q', r], cwd).trim())
  for (const line of (base ? sh('git', ['log', base, `--since=${since}`, '--format=%H%x09%ct%x09%s'], cwd) : '').split('\n')) {
    const [sha, ct, ...s] = line.split('\t')
    if (sha && ct) rows.push({ kind: 'commit', ref: sha.slice(0, 8), text: s.join('\t'), at: +ct * 1000 })
  }
  // Only completion counts: merged PRs and issues closed as completed, at their merge or close time.
  const lists = [
    ['pr', ['pr', 'list', '--state', 'merged', '--search', `merged:>=${day}`, '--limit', '200', '--json', 'number,title,mergedAt,url'], 'mergedAt'],
    ['issue', ['issue', 'list', '--state', 'closed', '--search', `closed:>=${day} reason:completed`, '--limit', '200', '--json', 'number,title,closedAt,stateReason,url'], 'closedAt'],
  ] as const
  for (const [kind, args, when] of lists) {
    try {
      for (const p of JSON.parse(sh('gh', [...args], cwd) || '[]'))
        if (p[when] && (kind === 'pr' || p.stateReason === 'COMPLETED'))
          rows.push({ kind, ref: `#${p.number}`, text: p.title, at: Date.parse(p[when]), url: p.url })
    } catch {}
  }
  return rows
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const di = process.argv.indexOf('--days')
  const days = di > 0 ? Math.max(1, +process.argv[di + 1] || DEFAULT_DAYS) : DEFAULT_DAYS
  const now = Date.now()
  const cache = new Map<string, EvidenceRow[]>()
  const ledgers: Ledger[] = []
  for (const l of listLedgers()) {
    if (l.cwd && !cache.has(l.cwd)) cache.set(l.cwd, gatherEvidence(l.cwd, now - days * DAY))
    ledgers.push({ sessionId: l.sessionId, cwd: l.cwd, items: fileableLoops(readLoopRecordsAt(l.path)), evidence: cache.get(l.cwd ?? '') ?? [] })
  }
  const r = sweepTranscripts({ ledgers, now, days })
  console.log(process.argv.includes('--json') ? JSON.stringify(r, null, 2) : render(r))
}

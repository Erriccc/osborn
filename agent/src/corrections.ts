/**
 * corrections.ts — structured user corrections, counted across sessions (#845, part of #379).
 *
 * PostCompact asks for one line per correction (`CORRECTION: WRONG: … | WANTED: …`, turn=<n> optional);
 * each parsed line is appended to `$OSBORN_HOME/corrections.jsonl`. A correction is promoted to a
 * follow-through item (filed through the existing issue dedup, keyed by `loopKey`) only when it
 * was made in at least `MIN_REPEAT_SESSIONS` distinct sessions; a one-off is never proposed.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { loopKey } from './loops-ledger.js'
import { osbornHomeDir } from './lib/safe-artifact-path.js'
import type { FollowThroughItem, FollowThroughResult } from './follow-through-client.js'

export const MIN_REPEAT_SESSIONS = 2
const MAX_FIELD = 200

export interface ParsedCorrection { turn: number | null; wrong: string; wanted: string }

export const correctionsFile = (): string => join(osbornHomeDir(), 'corrections.jsonl')

const LINE_RE = /^\s*(?:[-*]\s*)?CORRECTION:\s*(?:turn=(\d{1,6})\s*\|\s*)?WRONG:\s*(.+?)\s*\|\s*WANTED:\s*(.+?)\s*$/

/** Well-formed lines only; anything else in the section is skipped. */
export function parseCorrectionLines(section: string): ParsedCorrection[] {
  const out: ParsedCorrection[] = []
  for (const line of String(section || '').split('\n')) {
    const m = LINE_RE.exec(line)
    if (!m) continue
    const wrong = m[2].trim().slice(0, MAX_FIELD)
    const wanted = m[3].trim().slice(0, MAX_FIELD)
    if (!wrong || !wanted) continue
    out.push({ turn: m[1] ? Number(m[1]) : null, wrong, wanted })
  }
  return out
}

export const correctionKey = (wrong: string, wanted: string): string => loopKey('correction', `${wrong} => ${wanted}`)

interface Row { kind: 'correction' | 'promoted'; key: string; at: number; sessionId?: string; cwd?: string; turn?: number | null; wrong?: string; wanted?: string; url?: string }

function readRows(file: string, cwd?: string, since = 0): Row[] {
  if (!existsSync(file)) return []
  const rows: Row[] = []
  for (const line of readFileSync(file, 'utf-8').split('\n')) {
    if (!line) continue
    try {
      const r = JSON.parse(line)
      if (!r || (r.kind !== 'correction' && r.kind !== 'promoted') || typeof r.key !== 'string') continue
      if (cwd !== undefined && (r.cwd !== cwd || !(r.at >= since))) continue
      rows.push(r)
    } catch { /* a torn line is skipped */ }
  }
  return rows
}

const append = (file: string, row: Row): void => {
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, JSON.stringify(row) + '\n', 'utf-8')
}

/** Appends each correction once per session and key. */
export function recordCorrections(file: string, sessionId: string, parsed: ParsedCorrection[], now: number = Date.now(), cwd?: string): number {
  if (!sessionId || sessionId === 'unknown') return 0
  const seen = new Set(readRows(file).filter((r) => r.kind === 'correction').map((r) => `${r.sessionId}:${r.key}`))
  let n = 0
  for (const c of parsed) {
    const key = correctionKey(c.wrong, c.wanted)
    const id = `${sessionId}:${key}`
    if (seen.has(id)) continue
    seen.add(id)
    append(file, { kind: 'correction', key, at: now, sessionId, ...(cwd ? { cwd } : {}), turn: c.turn, wrong: c.wrong, wanted: c.wanted })
    n++
  }
  return n
}

/** Per key: the number of distinct sessions that made the correction. */
export function correctionCounts(file: string, cwd?: string, since = 0): Map<string, { count: number; wrong: string; wanted: string }> {
  const sessions = new Map<string, Set<string>>()
  const text = new Map<string, { wrong: string; wanted: string }>()
  for (const r of readRows(file, cwd, since)) {
    if (r.kind !== 'correction') continue
    if (!sessions.has(r.key)) sessions.set(r.key, new Set())
    sessions.get(r.key)!.add(String(r.sessionId))
    text.set(r.key, { wrong: r.wrong ?? '', wanted: r.wanted ?? '' })
  }
  const out = new Map<string, { count: number; wrong: string; wanted: string }>()
  for (const [key, s] of sessions) out.set(key, { count: s.size, ...text.get(key)! })
  return out
}

/** Keys repeated in at least `min` sessions and not yet promoted. */
export function promotable(file: string, min: number = MIN_REPEAT_SESSIONS, cwd?: string, since = 0): string[] {
  const done = new Set(readRows(file, cwd, since).filter((r) => r.kind === 'promoted').map((r) => r.key))
  return [...correctionCounts(file, cwd, since)].filter(([key, v]) => v.count >= min && !done.has(key)).map(([key]) => key)
}

export type PostFn = (items: FollowThroughItem[]) => Promise<FollowThroughResult[] | 'error'>

/**
 * Posts each promotable correction once. `post` is the follow-through route (its issue dedup is the
 * second guard); a created or already-filed result is recorded, anything else retries next time.
 */
export async function promoteCorrections(file: string, post: PostFn, min: number = MIN_REPEAT_SESSIONS, now: number = Date.now(), cwd?: string, since = 0): Promise<{ filed: number }> {
  const counts = correctionCounts(file, cwd, since)
  const items: FollowThroughItem[] = promotable(file, min, cwd, since).map((key) => {
    const c = counts.get(key)!
    return {
      key, kind: 'correction', source: 'inferred', origin: 'system',
      text: `The user corrected this in ${c.count} sessions. Osborn did: ${c.wrong}. They wanted: ${c.wanted}`,
    }
  })
  if (!items.length) return { filed: 0 }
  const results = await post(items)
  if (results === 'error') return { filed: 0 }
  let filed = 0
  for (const r of results) {
    if (!items.some((i) => i.key === r.key)) continue
    // A held item stays local; recording it stops it being re-posted after every compaction.
    if (r.action === 'held') { append(file, { kind: 'promoted', key: r.key, at: now, ...(cwd ? { cwd } : {}) }); continue }
    if (!r.url || (r.action !== 'created' && r.action !== 'skipped')) continue
    append(file, { kind: 'promoted', key: r.key, at: now, url: r.url, ...(cwd ? { cwd } : {}) })
    filed++
  }
  return { filed }
}

/** Files repeated corrections to the project's repo, under the same gates as `flushSession`: public mode, a repo, a sync token. */
export async function promoteForProject(cwd: string, deps: { file?: string; fetchFn?: typeof fetch } = {}): Promise<{ filed: number }> {
  const { readPublicSince } = await import('./config.js')
  const { filingRepo } = await import('./loops-flush.js')
  const { postFollowThrough } = await import('./follow-through-client.js')
  const { osbornFrontendUrl } = await import('./pushover.js')
  const syncToken = process.env.OSBORN_SYNC_TOKEN
  const since = readPublicSince(cwd)
  if (!since || !syncToken) return { filed: 0 }
  const { repo } = filingRepo(cwd)
  if (!repo) return { filed: 0 }
  return promoteCorrections(deps.file ?? correctionsFile(), (items) => postFollowThrough(osbornFrontendUrl(), syncToken, repo, items, deps.fetchFn), MIN_REPEAT_SESSIONS, Date.now(), cwd, Date.parse(since))
}

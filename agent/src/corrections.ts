/**
 * corrections.ts — structured user corrections, counted across sessions (#845, part of #379).
 *
 * PostCompact asks for one line per correction (`CORRECTION: WRONG: … | WANTED: …`, `turn=<n> |` optional);
 * each parsed line is appended to `$OSBORN_HOME/corrections.jsonl`. A correction made in at least
 * `MIN_REPEAT_SESSIONS` distinct sessions of one project becomes a `correction` ledger item, which the
 * normal follow-through flush files (`flushSession`: public mode, repo, token, issue filer, cap, dedup);
 * a one-off is never proposed.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { appendLoopRecord, loopIds, loopKey } from './loops-ledger.js'
import { osbornHomeDir } from './lib/safe-artifact-path.js'
import { getCorrectionSkillLine } from './prompts.js'

const MIN_REPEAT_SESSIONS = 2
const MAX_FIELD = 200

export interface ParsedCorrection { wrong: string; wanted: string }

export const correctionsFile = (): string => join(osbornHomeDir(), 'corrections.jsonl')

const LINE_SRC = String.raw`^(\s*(?:[-*]\s*)?)CORRECTION:\s*(?:turn=\d{1,6}\s*\|\s*)?WRONG:\s*(.+?)\s*\|\s*WANTED:\s*(.+?)\s*$`

/** Well-formed lines only; anything else in the section is skipped. */
export function parseCorrectionLines(section: string): ParsedCorrection[] {
  const out: ParsedCorrection[] = []
  for (const line of String(section || '').split('\n')) {
    const m = new RegExp(LINE_SRC).exec(line)
    if (!m) continue
    const wrong = m[2].trim().slice(0, MAX_FIELD)
    const wanted = m[3].trim().slice(0, MAX_FIELD)
    if (wrong && wanted) out.push({ wrong, wanted })
  }
  return out
}

/** The section as saved in the learned-behaviors skill: CORRECTION lines are reworded so a later compaction cannot echo them back as new ones. */
export const stripCorrectionsForSkill = (text: string): string =>
  text.replace(new RegExp(LINE_SRC, 'gm'), (_m, lead: string, wrong: string, wanted: string) => lead + getCorrectionSkillLine(wrong.trim(), wanted.trim()))

export const correctionKey = (wrong: string, wanted: string): string => loopKey('correction', `${wrong} => ${wanted}`)

interface Row { key: string; at: number; sessionId: string; cwd?: string; wrong: string; wanted: string }

const realDir = (p: string): string => { try { return realpathSync(p) } catch { return p } }

function readRows(file: string): Row[] {
  if (!existsSync(file)) return []
  const rows: Row[] = []
  for (const line of readFileSync(file, 'utf-8').split('\n')) {
    if (!line) continue
    try {
      const r = JSON.parse(line)
      if (r && r.kind === 'correction' && typeof r.key === 'string') rows.push(r)
    } catch { /* a torn line is skipped */ }
  }
  return rows
}

/** Appends each correction once per session and key. */
export function recordCorrections(file: string, sessionId: string, parsed: ParsedCorrection[], now: number = Date.now(), cwd?: string): number {
  if (!sessionId || sessionId === 'unknown') return 0
  const dir = cwd ? realDir(cwd) : undefined
  const seen = new Set(readRows(file).map((r) => `${r.sessionId}:${r.key}`))
  let n = 0
  mkdirSync(dirname(file), { recursive: true })
  for (const c of parsed) {
    const key = correctionKey(c.wrong, c.wanted)
    const id = `${sessionId}:${key}`
    if (seen.has(id)) continue
    seen.add(id)
    appendFileSync(file, JSON.stringify({ kind: 'correction', key, at: now, sessionId, ...(dir ? { cwd: dir } : {}), wrong: c.wrong, wanted: c.wanted }) + '\n', 'utf-8')
    n++
  }
  return n
}

/** Per key: the number of distinct sessions of this project (rows at or after `since`) that made the correction. */
export function correctionCounts(file: string, cwd?: string, since = 0): Map<string, { count: number; wrong: string; wanted: string }> {
  const dir = cwd ? realDir(cwd) : undefined
  const sessions = new Map<string, Set<string>>()
  const text = new Map<string, { wrong: string; wanted: string }>()
  for (const r of readRows(file)) {
    if (dir !== undefined && (r.cwd !== dir || !(r.at >= since))) continue
    if (!sessions.has(r.key)) sessions.set(r.key, new Set())
    sessions.get(r.key)!.add(String(r.sessionId))
    text.set(r.key, { wrong: r.wrong ?? '', wanted: r.wanted ?? '' })
  }
  const out = new Map<string, { count: number; wrong: string; wanted: string }>()
  for (const [key, s] of sessions) out.set(key, { count: s.size, ...text.get(key)! })
  return out
}

/** The ledger text of a repeated correction; stable across counts so every session folds onto one item. */
export const correctionItemText = (wrong: string, wanted: string): string =>
  `The user corrected this in more than one session. Osborn did: ${wrong}. They wanted: ${wanted}`

/**
 * Records this compaction's corrections, then opens a `correction` ledger item in the session for each one
 * now repeated in `MIN_REPEAT_SESSIONS`+ sessions of this project. Filing is `flushSession`'s. Never throws.
 */
export function noteCorrections(learnings: string, sessionId: string, projectDir: string, file: string = correctionsFile(), now: number = Date.now()): number {
  try {
    const parsed = parseCorrectionLines(learnings)
    if (!parsed.length) return 0
    recordCorrections(file, sessionId, parsed, now, projectDir)
    const counts = correctionCounts(file, projectDir)
    let opened = 0
    for (const c of parsed) {
      const key = correctionKey(c.wrong, c.wanted)
      if ((counts.get(key)?.count ?? 0) < MIN_REPEAT_SESSIONS) continue
      if (appendLoopRecord(sessionId, projectDir, { kind: 'correction', id: loopIds.correction(key), text: correctionItemText(c.wrong, c.wanted), source: 'inferred', origin: 'system' })) opened++
    }
    return opened
  } catch (e) {
    console.error('⚠️ PostCompact: corrections record failed:', e instanceof Error ? e.message : e)
    return 0
  }
}

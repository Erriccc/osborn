/**
 * corrections.ts — structured user corrections, counted across sessions (#845, part of #379).
 *
 * PostCompact asks for one line per correction (`CORRECTION: WRONG: … | WANTED: …`, `turn=<n> |` accepted);
 * each parsed line is appended to `$OSBORN_HOME/corrections.jsonl`. A correction made in at least
 * `MIN_REPEAT_SESSIONS` distinct sessions of one project becomes a `correction` ledger item, which the
 * normal follow-through flush files (`flushSession`: public mode, repo, token, issue filer, cap, dedup);
 * a one-off is never proposed.
 */
import { join } from 'node:path'
import { loopIds, loopKey, type LoopRecordInput } from './loops-ledger.js'
import { readProjectBacklog } from './project-backlog.js'
import { appendJsonlLine, readJsonlLines } from './jsonl-sidecar.js'
import { canonicalize, osbornHomeDir } from './lib/safe-artifact-path.js'
import { redactSecrets } from './content/secret-rules.js'
import { getCorrectionSkillLine } from './prompts.js'

const MIN_REPEAT_SESSIONS = 2
const MAX_FIELD = 85 // two fields plus the fixed text of `correctionItemText` stay under the 200 characters a filed item keeps

interface ParsedCorrection { wrong: string; wanted: string }

const correctionsFile = (): string => join(osbornHomeDir(), 'corrections.jsonl')

const LINE_SRC = String.raw`^([ \t]*(?:[-*][ \t]*)?)CORRECTION:[ \t]*(?:turn=\d{1,6}[ \t]*\|[ \t]*)?WRONG:[ \t]*(.+?)[ \t]*\|[ \t]*WANTED:[ \t]*(.+?)[ \t]*$`

/** Well-formed lines only; anything else in the section is skipped. */
export function parseCorrectionLines(section: string): ParsedCorrection[] {
  const out: ParsedCorrection[] = []
  for (const line of String(section || '').split('\n')) {
    const m = new RegExp(LINE_SRC).exec(line)
    if (!m) continue
    const wrong = redactSecrets(m[2].trim()).slice(0, MAX_FIELD)
    const wanted = redactSecrets(m[3].trim()).slice(0, MAX_FIELD)
    if (wrong && wanted) out.push({ wrong, wanted })
  }
  return out
}

/** The section as saved in the learned-behaviors skill: CORRECTION lines are reworded so a later compaction cannot echo them back as new ones. */
export const stripCorrectionsForSkill = (text: string): string =>
  text.replace(new RegExp(LINE_SRC, 'gm'), (_m, lead: string, wrong: string, wanted: string) => lead + getCorrectionSkillLine(wrong.trim(), wanted.trim()))

export const correctionKey = (wrong: string, wanted: string): string => loopKey('correction', `${wrong} => ${wanted}`)

interface Row { kind?: string; key: string; at: number; sessionId: string; cwd?: string; wrong: string; wanted: string }

function readRows(file: string): Row[] {
  return readJsonlLines(file).filter((r): r is Row => !!r && (r as Row).kind === 'correction' && typeof (r as Row).key === 'string')
}

/** Appends each correction once per session and key. */
function recordCorrections(file: string, sessionId: string, parsed: ParsedCorrection[], now: number = Date.now(), cwd?: string): number {
  if (!sessionId || sessionId === 'unknown') return 0
  const dir = cwd ? canonicalize(cwd) : undefined
  const seen = new Set(readRows(file).map((r) => `${r.sessionId}:${r.key}`))
  let n = 0
  for (const c of parsed) {
    const key = correctionKey(c.wrong, c.wanted)
    const id = `${sessionId}:${key}`
    if (seen.has(id)) continue
    seen.add(id)
    appendJsonlLine(file, JSON.stringify({ kind: 'correction', key, at: now, sessionId, ...(dir ? { cwd: dir } : {}), wrong: c.wrong, wanted: c.wanted }))
    n++
  }
  return n
}

/** Per key: the number of distinct sessions of this project that made the correction. */
function correctionCounts(file: string, cwd?: string): Map<string, { count: number; wrong: string; wanted: string }> {
  const dir = cwd ? canonicalize(cwd) : undefined
  const sessions = new Map<string, Set<string>>()
  const text = new Map<string, { wrong: string; wanted: string }>()
  for (const r of readRows(file)) {
    if (dir !== undefined && r.cwd !== dir) continue
    if (!sessions.has(r.key)) sessions.set(r.key, new Set())
    sessions.get(r.key)!.add(String(r.sessionId))
    text.set(r.key, { wrong: r.wrong ?? '', wanted: r.wanted ?? '' })
  }
  const out = new Map<string, { count: number; wrong: string; wanted: string }>()
  for (const [key, s] of sessions) out.set(key, { count: s.size, ...text.get(key)! })
  return out
}

/** The ledger text of a repeated correction; stable across counts so every session folds onto one item. */
const correctionItemText = (wrong: string, wanted: string): string => `Repeated correction: ${wrong} → ${wanted}`

/**
 * Records this compaction's corrections and returns a `correction` ledger record for each one now repeated in
 * `MIN_REPEAT_SESSIONS`+ sessions of this project; the caller writes them with `recordLoop` (so they carry the
 * foreground flag) and the follow-through flush files them. Never throws.
 */
export function noteCorrections(learnings: string, sessionId: string, projectDir: string, file: string = correctionsFile(), now: number = Date.now()): LoopRecordInput[] {
  try {
    const parsed = parseCorrectionLines(learnings)
    if (!parsed.length) return []
    recordCorrections(file, sessionId, parsed, now, projectDir)
    const counts = correctionCounts(file, projectDir)
    const out: LoopRecordInput[] = []
    // A correction the user dismissed or finished, or that is filed, in any session of this project stays closed.
    const settled = new Set(readProjectBacklog(projectDir, true).filter((i) => i.kind === 'correction' && (i.state === 'dismissed' || i.state === 'done' || i.issueUrl)).map((i) => i.key))
    for (const c of parsed) {
      const key = correctionKey(c.wrong, c.wanted)
      if ((counts.get(key)?.count ?? 0) < MIN_REPEAT_SESSIONS) continue
      const text = correctionItemText(c.wrong, c.wanted)
      if (settled.has(loopKey('correction', text))) continue
      out.push({ kind: 'correction', id: loopIds.correction(key), text, source: 'inferred', origin: 'system' })
    }
    return out
  } catch (e) {
    console.error('⚠️ PostCompact: corrections record failed:', e instanceof Error ? e.message : e)
    return []
  }
}

/**
 * outcomes.ts — one local record per user request, derived after a session ends
 * from the session JSONL (#843, part of the learning loop #379).
 *
 * Nothing is uploaded and no transcript text is kept: a record holds timestamps,
 * counts, flags, sub-agent names and the model. `deriveOutcomes` is pure (raw JSONL
 * objects in, records out); `writeOutcomes` writes `<osb dir>/outcomes.jsonl`
 * (rebuilt whole each time, since it is derived and the JSONL is the source).
 *
 * A request is a user entry carrying text that no tool result, meta line, sidechain
 * or injected turn (`cleanTurnText`'s rules: `[NOTIFICATION]`, `[MEETING —`, `[SYSTEM —` / `[SYSTEM note`) made;
 * a typed `[SYSTEM design]` counts. An image-only turn is a request. The flags describe what
 * happened to that request, read from what the user said next:
 *  - interruptions: `[Request interrupted by user…]` entries inside it, plus a next
 *    request that opens with `[INTERRUPTED]` (the voice path's marker) when the
 *    request has no marker of its own.
 *  - correction: the next request opens with a correction ("no,", "that's wrong", "I meant").
 *  - rephrase: the next request repeats most of this one's words, or opens "I said"/"again".
 *  - rework: the next request asks to redo or undo it.
 */
import { existsSync, mkdirSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { writeAtomic } from './content/content-manifest.js'
import { cleanTurnText, stripLeadTags } from './content/transcript-sanitizer.js'
import { readRefusal } from './jsonl-sidecar.js'
import { getSessionPaths, readRawJsonl } from './session-access.js'
import { getSidecarPath } from './session-store.js'

/** Sessions of hundreds of MB exist; larger files are skipped. The read is still synchronous, so the cap is kept small. */
const MAX_JSONL_BYTES = 16 * 1024 * 1024

export interface OutcomeRecord {
  v: 1
  sessionId: string | null
  /** ISO time of the request. */
  requestAt: string | null
  /** ISO time of the last entry before the next request (or the session's last entry); null if nothing followed. */
  doneAt: string | null
  interruptions: number
  correction: boolean
  rephrase: boolean
  rework: boolean
  /** `subagent_type` of each Task/Agent call, in order. */
  subAgents: string[]
  /** Model of the last assistant reply to this request. */
  model: string | null
}

const INTERRUPT_MARK = /^\[Request interrupted by user/
const VOICE_INTERRUPT = /^\[INTERRUPTED\]/
const CORRECTION = /^\s*(no[\s,.!]|no$|nope|wrong|that'?s (not|wrong|incorrect)|not what i|i meant|i didn'?t (ask|say|mean|want)|actually[\s,])/i
const REWORK = /\b(redo|re-do|try again|do it again|start over|undo|revert|roll ?back|rework)\b/i
const ASK_AGAIN = /^\s*(i said|again[\s,.!]|as i said|like i said)/i

function textOf(entry: any): string | null {
  const c = entry?.message?.content
  if (typeof c === 'string') return c
  if (!Array.isArray(c)) return null
  if (c.some((b: any) => b?.type === 'tool_result')) return null
  const parts = c.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text)
  return parts.length ? parts.join('\n') : null
}

function words(s: string): Set<string> {
  return new Set(s.toLowerCase().match(/[a-z0-9']{3,}/g) ?? [])
}

function similar(a: string, b: string): boolean {
  const x = words(a), y = words(b)
  if (x.size < 3 || y.size < 3) return false
  let both = 0
  for (const w of x) if (y.has(w)) both++
  return both / (x.size + y.size - both) >= 0.6
}

/** Records for every request in `entries` (parsed session JSONL lines, file order). */
export function deriveOutcomes(entries: any[], sessionId: string | null = null): OutcomeRecord[] {
  const recs: OutcomeRecord[] = []
  const texts: string[] = []
  const stamp = (e: any) => (typeof e?.timestamp === 'string' ? e.timestamp : null)

  for (const e of entries) {
    if (!e || e.isSidechain) continue
    const at = stamp(e)
    if (e.type === 'user' && !e.isMeta) {
      const raw = textOf(e)
      const head = raw === null ? '' : stripLeadTags(raw)
      if (raw !== null && INTERRUPT_MARK.test(head)) {
        const cur = recs[recs.length - 1]
        if (cur) { cur.interruptions++; cur.doneAt = at ?? cur.doneAt }
        continue
      }
      // cleanTurnText is the shared rule for what counts as the person's words (null: injected or system turn).
      // An image-only turn cleans to null (the marker is a trailing attachment) but is still a request.
      const body = raw === null ? null : cleanTurnText(raw, 'user') ?? (/^\[(?:Image|File)/.test(head) ? '' : null)
      if (body !== null) {
        const prev = recs[recs.length - 1]
        if (prev) {
          const p = texts[texts.length - 1]
          if (VOICE_INTERRUPT.test(head) && prev.interruptions === 0) prev.interruptions = 1
          if (CORRECTION.test(body)) prev.correction = true
          if (REWORK.test(body)) prev.rework = true
          if (ASK_AGAIN.test(body) || similar(p, body)) prev.rephrase = true
        }
        recs.push({ v: 1, sessionId, requestAt: at, doneAt: null, interruptions: 0, correction: false, rephrase: false, rework: false, subAgents: [], model: null })
        texts.push(body)
        continue
      }
    }
    const cur = recs[recs.length - 1]
    if (!cur) continue
    if (at) cur.doneAt = at
    if (e.type === 'assistant') {
      const m = e.message?.model
      if (typeof m === 'string' && m && m !== '<synthetic>') cur.model = m
      const c = e.message?.content
      if (Array.isArray(c)) {
        for (const b of c) {
          if (b?.type === 'tool_use' && (b.name === 'Task' || b.name === 'Agent') && typeof b.input?.subagent_type === 'string') {
            cur.subAgents.push(b.input.subagent_type)
          }
        }
      }
    }
  }
  // A request nothing followed has no done time.
  for (const r of recs) if (r.doneAt === r.requestAt) r.doneAt = null
  return recs
}

/** Derive and write `outcomes.jsonl` for a session; returns the path, or null with no conversation. */
export function writeOutcomes(sessionId: string, projectDir: string): string | null {
  const paths = getSessionPaths(sessionId, projectDir)
  if (!paths.exists) return null
  const out = getSidecarPath(sessionId, projectDir, 'outcomes.jsonl')
  // A sidecar from an earlier build would go stale if the file is now too big to read.
  if (readRefusal(paths.conversation, MAX_JSONL_BYTES)) { if (existsSync(out)) unlinkSync(out); return null }
  const recs = deriveOutcomes(readRawJsonl(paths.conversation), sessionId)
  if (!recs.length) return null
  mkdirSync(dirname(out), { recursive: true })
  writeAtomic(out, recs.map(r => JSON.stringify(r)).join('\n') + '\n')
  return out
}

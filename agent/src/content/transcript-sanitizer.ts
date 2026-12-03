/**
 * transcript-sanitizer.ts
 * ------------------------------------------------------------------------
 * THE shared transcript sanitizer. Started as the offline sanitizer for the
 * Osborn content pipeline; it is now also the ONE place the live agent cleans
 * pipeline wrapper text before it reaches titles, chat or the dashboard
 * (`cleanTurnText`, used by config.ts getSessionPreview and the
 * pipeline-direct-llm.ts session tail). It reads a saved transcript (session
 * JSONL today; arbitrary text / media later) and emits clean, per-utterance
 * USER-speech records with live credentials masked out. The frontend keeps a
 * display port of the same rules in frontend/src/lib/transcript-clean.ts.
 *
 * It only *references* the live agent's marker formats (read-only) to stay
 * faithful to what the runtime actually writes:
 *   - [INTERRUPTED] / [CONTEXT] templates ....... prompts.ts (getInterruptedNote / getSuppressedNote)
 *   - <session_tail> post-compaction block ...... pipeline-direct-llm.ts (buildSessionTail)
 * Do NOT import from the live agent here — the anchors are inlined as
 * verified string constants so this module stays self-contained.
 *
 * ========================= ARCHITECTURE =========================
 * Two cleanly separated layers:
 *
 *   (1) INPUT ADAPTERS  — format-specific. Their ONLY job is to parse a
 *       source and YIELD normalized raw records: { text, timestamp, speaker? }.
 *       The core never sees JSONL / text / media specifics.
 *         - sessionJsonlAdapter(path)   -> reads a Claude session .jsonl
 *         - plainTextAdapter(text, ...)  -> reads a raw pasted transcript
 *         - mediaAdapter (STUB)          -> would TRANSCRIBE audio/video first
 *
 *   (2) CLEANING CORE   — fully source-independent and PURE. Runs identically
 *       whether the text came from JSONL, a pasted string, or a future STT
 *       transcript of an MP4. Applies the verified drop/unwrap/strip ruleset
 *       and the secret-redaction mask list, and returns SanitizedRecord[].
 * ================================================================
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { stripInjected } from './lens-strip.js'
import { redactSecrets } from './secret-rules.js'

// ============================================================================
// Shared types (the contract between adapters and the core)
// ============================================================================

/** Normalized raw record produced by ANY adapter and consumed by the core. */
export interface RawRecord {
  /** Raw utterance text, exactly as stored/transcribed (may still be wrapped in a template). */
  text: string
  /** ISO-8601 timestamp for the utterance. */
  timestamp: string
  /** Optional speaker label (e.g. "user"). Informational only; the core keeps all real utterances. */
  speaker?: string
}

/** A cleaned, per-utterance speech record emitted by the core. */
export interface SanitizedRecord {
  /** Cleaned utterance text (unwrapped, stripped, secret-masked). */
  text: string
  /** ISO-8601 timestamp carried through from the source entry. */
  timestamp: string
  /**
   * Who produced the utterance. Carried through from the adapter so downstream
   * knows who said what. Defaults to 'user' when the adapter did not label it.
   */
  speaker: 'user' | 'assistant'
  /** True if the text was unwrapped from an [INTERRUPTED] / [CONTEXT] template. */
  wrapped: boolean
  /**
   * Placeholder flag for downstream rendering. Original audio is treated as
   * OPTIONAL — renderers fall back to text when it's absent. We only CARRY the
   * flag here; no audio logic is implemented in this module. Defaults to false.
   */
  audioAvailable?: boolean
}

export type SanitizeAction = 'clean' | 'unwrap' | 'drop'

/** Per-record result, exposing WHY a record was kept/dropped (for stats/tests). */
export interface SanitizeOutcome {
  record: SanitizedRecord | null
  action: SanitizeAction
}

export interface SanitizeStats {
  /** Raw records handed to the core (text-bearing utterances). */
  input: number
  dropped: number
  unwrapped: number
  /** Kept with no template unwrap (plain passthrough after strip/redact). */
  clean: number
}

/**
 * Adapter contract. Every input format — JSONL, plain text, and (future)
 * transcribed audio/video — resolves to the SAME normalized record stream.
 */
export type TranscriptAdapter = () => RawRecord[]

// Secret redaction lives in ./secret-rules.ts (no node imports, so the frontend's
// parity test can load it); re-exported here for existing callers.
export { redactSecrets, detectSecrets } from './secret-rules.js'

// ============================================================================
// VERIFIED STRIP / UNWRAP RULESET (source-independent, pure)
// Grounded in real analysis of session c97588f4. Anchors confirmed against
// pipeline-direct-llm.ts (read-only) and against the live JSONL.
// ============================================================================

/** The inner ClaudeLLM's steer check: a push with priority 'now' aborts the live turn, so meeting chunks, any
 *  [SYSTEM note and spoke reports ([NOTIFICATION]) never carry it. */
export const steersTurn = (userText: string): boolean =>
  !(userText.startsWith('[MEETING') || userText.startsWith('[SYSTEM') || /^\[NOTIFICATION\]/.test(userText))

/** The pipeline wrapper's guards (no voice action, no session tail, no interruption enrichment, no fast brain):
 *  meeting chunks and spoke reports. A typed "[SYSTEM design] fix login" is still an ordinary turn there. */
export const isAmbientTurn = (userText: string): boolean => userText.startsWith('[MEETING') || /^\[NOTIFICATION\]/.test(userText)

/** Rule 1 — leading markers whose entries are DROPPED whole. */
const DROP_PREFIXES: RegExp[] = [
  /^<task-notification>/,
  /^\[Request interrupted by user/, // includes the "... for tool use]" variant
  /^<local-command-/,
  /^<command-name>/,
  /^\[EMERGENCY STOP\]/,
  /^\[BACKGROUND_INIT\]/,
  /^\[liked\]/,
  // Client notices sent as user_text by the frontend (VoiceRoom.tsx), never speech.
  /^\[favorited\]/,
  /^\[welcome-back\]/,
  // Voice-queue injections (index.ts filters these from the echo too).
  /^\[(?:SCRIPT|PROACTIVE|NOTIFICATION)\]/,
  // [SYSTEM], [SYSTEM — SILENT CONTROL MESSAGE …], [SYSTEM: …], [SYSTEM - …], [SYSTEM note — …];
  // NOT a real message that merely starts with "[SYSTEM design] …".
  /^\[SYSTEM(?:\]|\s*[—:-]|\s+note\b)/,
  /^\[MEETING —/,
  /^This session is being continued/,
  /^<system-reminder>/,
  // Pasted "[hh:mm] System:/You:/Osborn:" transcript blocks.
  /^\[\d{1,2}:\d{2}\]\s+(System|You|Osborn):/,
]

// Rule 2 anchors — [INTERRUPTED] template (prompts.ts getInterruptedNote).
const INTERRUPTED_PREFIX = '[INTERRUPTED]'
// Rule 3 anchors — [CONTEXT] template (prompts.ts getSuppressedNote).
const CONTEXT_PREFIX = '[CONTEXT]'

/** Rule 4 — leading "[time: YYYY-MM-DD HH:MM local] " prefix. */
const TIME_PREFIX_RE = /^\[time:[^\]]*\]\s*/

/**
 * Rule 5b (CONFIRMED). The source analysis flagged the post-compaction session
 * tail as UNVERIFIED. We confirmed the exact anchor in pipeline-direct-llm.ts:
 * buildSessionTail() wraps the block as `<session_tail> ... </session_tail>` and
 * PREPENDS it (+ "\n\n") to the next real user turn. So we strip a LEADING
 * <session_tail>...</session_tail> block and re-process the remainder (which may
 * itself be an [INTERRUPTED]/[CONTEXT] template or a plain utterance).
 */
const SESSION_TAIL_RE = /^<session_tail>[\s\S]*?<\/session_tail>\s*/

/** Strips leading [time: …] tags and <session_tail> blocks, in any order. */
export function stripLeadTags(text: string): string {
  let t = text.trimStart(), prev: string
  do { prev = t; t = t.replace(SESSION_TAIL_RE, '').replace(TIME_PREFIX_RE, '').trimStart() } while (t !== prev)
  return t
}

/** Rule 2 — unwrap [INTERRUPTED]: keep only the quoted `User's message: "…"`. */
function unwrapInterrupted(text: string): string | null {
  // User's message line sits just before the CONTEXT PRESERVATION line.
  const m = text.match(/User's message:\s*"([\s\S]*?)"\s*(?:\n\s*)*CONTEXT PRESERVATION \(READ THIS\):/)
  if (m) return m[1]
  // Defensive fallback: quote with no trailing CONTEXT PRESERVATION anchor.
  const m2 = text.match(/User's message:\s*"([\s\S]*?)"\s*$/)
  return m2 ? m2[1] : null
}

/**
 * Rule 3 — unwrap [CONTEXT] (suppressed-text template): keep only the text after
 * `What the user is saying now:\n"` up to the closing quote that precedes
 * `Text you produced that the user did NOT hear:`. Everything else in the
 * template is AGENT speech and is discarded.
 */
function unwrapContext(text: string): string | null {
  const m = text.match(
    /What the user is saying now:\s*\n\s*"([\s\S]*?)"\s*(?:\n\s*)*Text you produced that the user did NOT hear:/
  )
  if (m) return m[1]
  const m2 = text.match(/What the user is saying now:\s*\n\s*"([\s\S]*?)"\s*$/)
  return m2 ? m2[1] : null
}

/** Rule 5 — strip trailing attachment blocks. Loops until stable. Pure. */
function stripTrailingAttachments(text: string): string {
  let prev: string
  let out = text
  const patterns: RegExp[] = [
    // [File: ...], [Image: ...], [Image attached: ...] possibly with a (url) tail.
    /\s*\n*\[(?:File|Image)(?: attached)?:[^\]\n]*\](?:\([^)\n]*\))?\s*$/,
    /\s*\[(?:File|Image)(?: attached)?:[^\]\n]*\](?:\([^)\n]*\))?\s*$/,
    // [Image #N]
    /\s*\n*\[Image #\d+\]\s*$/,
    // "… [full content in attached file]" tail
    /\s*(?:…|\.\.\.)?\s*\[full content in attached file\]\s*$/,
  ]
  do {
    prev = out
    for (const re of patterns) out = out.replace(re, '')
  } while (out !== prev)
  return out
}

/**
 * CORE per-record sanitizer. Pure and source-independent: identical behavior
 * whether `raw.text` came from JSONL, pasted text, or a future STT transcript.
 *
 * Pipeline order:
 *   A. strip leading <session_tail> block (5b)         -> reprocess remainder
 *   B. strip leading [time: …] prefix (4)
 *   C. DROP whole entry if it leads with a drop marker (1)
 *   D. UNWRAP [INTERRUPTED] (2) / [CONTEXT] (3)         -> wrapped=true
 *   E. strip trailing attachment blocks (5)
 *   F. redact secrets (6)
 *   G. trim; drop if empty
 * Rule 7: filler words ("um", "uh", stutters) are NEVER normalized.
 * Rule 7b: nothing in the source cleanly marks voice-vs-typed, so we do NOT
 *          filter on that — every real utterance is included.
 */
export function sanitizeRecord(raw: RawRecord): SanitizeOutcome {
  let text = raw.text ?? ''
  let wrapped = false

  // A+B. Leading post-compaction session tail (confirmed anchor) and leading
  // [time: …] prefix, in either order (the frontend tags typed text before the
  // agent prepends the tail, but older rows can carry the tag first). Repeat
  // until stable.
  for (let prev = ''; prev !== text; ) {
    prev = text
    text = text.replace(SESSION_TAIL_RE, '').replace(TIME_PREFIX_RE, '')
  }

  const lead = text.trimStart()

  // C. Drop markers.
  for (const re of DROP_PREFIXES) {
    if (re.test(lead)) return { record: null, action: 'drop' }
  }

  // D. Unwrap templates.
  if (lead.startsWith(INTERRUPTED_PREFIX)) {
    const inner = unwrapInterrupted(lead)
    if (inner === null) return { record: null, action: 'drop' } // malformed template, no user text
    text = inner
    wrapped = true
  } else if (lead.startsWith(CONTEXT_PREFIX)) {
    const inner = unwrapContext(lead)
    if (inner === null) return { record: null, action: 'drop' }
    text = inner
    wrapped = true
  }
  // The quoted user words inside a template still carry the frontend's
  // [time: …] tag (typed turns); strip it, then re-check the drop markers
  // (an interrupted [favorited] notice is still a notice).
  if (wrapped) {
    text = text.trimStart().replace(TIME_PREFIX_RE, '')
    for (const re of DROP_PREFIXES) {
      if (re.test(text)) return { record: null, action: 'drop' }
    }
  }

  // E. Trailing attachments.
  text = stripTrailingAttachments(text)

  // F. Secret redaction (on the final kept text). Assistant records also get
  // the high-entropy fallback (they echo tool output).
  text = redactSecrets(text, { assistant: raw.speaker === 'assistant' })

  // G. Trim; drop if nothing real remains.
  text = text.trim()
  if (!text) return { record: null, action: 'drop' }

  const speaker: 'user' | 'assistant' = raw.speaker === 'assistant' ? 'assistant' : 'user'
  return {
    record: { text, timestamp: raw.timestamp, speaker, wrapped, audioAvailable: false },
    action: wrapped ? 'unwrap' : 'clean',
  }
}

/**
 * ONE-CALL cleaner for a single turn's text, used by the live agent data path
 * (session titles / previews, the post-compaction session tail). Composes the
 * injected-block stripper (lens-strip.ts: <session_tail>, <recalled_context>,
 * <system-reminder>, <task-notification>, hook context, compaction summaries,
 * silent-control lines; user turns only) with `sanitizeRecord` ([time:] tags,
 * drop markers, [INTERRUPTED]/[CONTEXT] unwrap, attachments, secret redaction).
 * Returns the cleaned text, or null when nothing the person/assistant actually
 * said remains. Pure. ALWAYS sanitize before truncating: the [INTERRUPTED]
 * template puts the user's words last, past any short preview window.
 */
export function cleanTurnText(text: string, speaker: 'user' | 'assistant' = 'user'): string | null {
  const raw = typeof text === 'string' ? text : ''
  if (!raw.trim()) return null
  let body: string | null = raw
  if (speaker === 'user') {
    // Injected blocks can sit anywhere in a user row (lens-strip tolerates a
    // leading [time:] before a line-start block).
    body = stripInjected(raw, 'user').text
    if (body === null) return null
  }
  const { record } = sanitizeRecord({ text: body, timestamp: '', speaker })
  if (!record) return null
  // A tail stripped mid-text can leave the next template's bare marker behind
  // ("words\n\n[INTERRUPTED]"); it is never the person's words.
  const out = record.text.replace(/\s*\[INTERRUPTED\]\s*$/, '').trim()
  return out || null
}

/** The person's own words in a user turn: index.ts user_text appends each attached file or image after a blank line and a [File:/[Image header. */
export const cutAttachments = (text: string): string => text.split(/\n\n\[(?:File|Image)/)[0]

/** Run the core over a record stream and return kept SanitizedRecords. Pure. */
export function sanitizeTranscript(records: Iterable<RawRecord>): SanitizedRecord[] {
  const out: SanitizedRecord[] = []
  for (const r of records) {
    const { record } = sanitizeRecord(r)
    if (record) out.push(record)
  }
  return out
}

/** Like sanitizeTranscript but also returns drop/unwrap/clean counts. Pure. */
export function sanitizeTranscriptDetailed(
  records: Iterable<RawRecord>
): { records: SanitizedRecord[]; stats: SanitizeStats } {
  const out: SanitizedRecord[] = []
  const stats: SanitizeStats = { input: 0, dropped: 0, unwrapped: 0, clean: 0 }
  for (const r of records) {
    stats.input++
    const { record, action } = sanitizeRecord(r)
    if (action === 'drop') stats.dropped++
    else if (action === 'unwrap') stats.unwrapped++
    else stats.clean++
    if (record) out.push(record)
  }
  return { records: out, stats }
}

// ============================================================================
// INPUT ADAPTERS — format-specific parsing, quarantined from the core.
// ============================================================================

/**
 * Extract an utterance's text from a Claude session JSONL `message.content`,
 * which is either a string OR an array of content parts.
 *   - string           -> the utterance itself
 *   - array w/ text     -> concatenation of its "text" parts (a real utterance)
 *   - array w/o text    -> tool_result / image / document only -> SKIP (null)
 */
function extractJsonlText(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const texts = content
      .filter((p: any) => p && p.type === 'text' && typeof p.text === 'string')
      .map((p: any) => p.text as string)
    return texts.length ? texts.join('\n') : null
  }
  return null
}

/** Options controlling which speaker turns the JSONL adapter emits. */
export interface SessionJsonlAdapterOptions {
  /**
   * Also emit the assistant's TEXT turns (the sharpest findings often live in
   * assistant replies). Only `type:"text"` parts are extracted — tool_use,
   * tool_result, and thinking blocks are stripped as noise by `extractJsonlText`.
   * Assistant text is still run through the SAME secret-redaction core (it can
   * contain commands it ran / tokens in pasted output). Defaults to true.
   * Set false for the user-only path (keeps the original behavior, backward compatible).
   */
  includeAssistant?: boolean
}

/**
 * sessionJsonlAdapter — reads a Claude session .jsonl and yields normalized
 * raw records. By default it emits text-bearing `type:"user"` AND `type:"assistant"`
 * entries, each tagged with `speaker`. tool_result / image-only / tool_use-only /
 * thinking-only entries are skipped (they carry no spoken utterance).
 *
 * Pass `{ includeAssistant: false }` for the original user-only behavior.
 */
export function sessionJsonlAdapter(
  filePath: string,
  opts: SessionJsonlAdapterOptions = {}
): RawRecord[] {
  const includeAssistant = opts.includeAssistant !== false
  const raw = readFileSync(filePath, 'utf8')
  const lines = raw.split('\n')
  const out: RawRecord[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let obj: any
    try {
      obj = JSON.parse(trimmed)
    } catch {
      continue
    }
    const type = obj?.type
    const isUser = type === 'user'
    const isAssistant = type === 'assistant'
    if (!isUser && !(isAssistant && includeAssistant)) continue
    // Same text extractor for both: keeps only `type:"text"` parts, which
    // discards tool_use / tool_result / thinking blocks as noise.
    const text = extractJsonlText(obj?.message?.content)
    if (text === null) continue
    out.push({
      text,
      timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : '',
      speaker: isAssistant ? 'assistant' : 'user',
    })
  }
  return out
}

/**
 * plainTextAdapter — reads an arbitrary pasted transcript / .txt. Utterances
 * are split on blank lines (one normalized record per paragraph). There are no
 * per-utterance timestamps in raw text, so a single `baseTimestamp` (default:
 * now) is carried on every record. The cleaning core treats these identically
 * to JSONL-sourced records.
 */
export function plainTextAdapter(
  text: string,
  opts: { baseTimestamp?: string; speaker?: string } = {}
): RawRecord[] {
  const ts = opts.baseTimestamp ?? new Date().toISOString()
  return text
    .split(/\n\s*\n/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => ({ text: chunk, timestamp: ts, speaker: opts.speaker }))
}

/**
 * mediaAdapter — STUB. The processor's input is format-agnostic: raw text, an
 * audio file, or a video (MP4) must all resolve to the SAME normalized record
 * stream the core consumes. A media adapter's job is to TRANSCRIBE the media to
 * text FIRST, then emit `{ text, timestamp, speaker? }` records.
 *
 * Transcription is intentionally NOT implemented in this first cut — it is a
 * separate unit that needs an STT call. The platform already uses
 * Soniox/Deepgram (see agent/src/voice-io.ts); wire that in here later.
 */
export interface MediaAdapterOptions {
  /** Path to an audio or video (e.g. .mp4/.wav/.m4a) file to transcribe. */
  filePath: string
  /** Future: STT provider selection, diarization toggle, language, etc. */
  provider?: 'soniox' | 'deepgram'
}

export function mediaAdapter(_opts: MediaAdapterOptions): RawRecord[] {
  // TODO(media): transcribe audio/video -> text via STT (reuse Soniox/Deepgram
  // from agent/src/voice-io.ts), diarize into speaker turns, then return
  // normalized RawRecord[] with per-segment timestamps. The cleaning core and
  // secret-redaction below consume the result UNCHANGED.
  throw new Error(
    'mediaAdapter is not implemented yet: audio/video transcription (STT) is a separate unit. ' +
      'Use sessionJsonlAdapter or plainTextAdapter for now.'
  )
}

// ============================================================================
// CLI
//   tsx transcript-sanitizer.ts <session.jsonl> [--count] [--json] [--text FILE]
//     (no flag) -> prints cleaned records (timestamp · [wrapped] · text)
//     --count   -> prints a drop/unwrap/clean summary only
//     --json    -> prints the SanitizedRecord[] as JSON
//     --text    -> treat the path as a plain-text transcript, not JSONL
// ============================================================================

function runCli(argv: string[]): number {
  const args = argv.slice(2)
  const flags = new Set(args.filter((a) => a.startsWith('--')))
  const positional = args.filter((a) => !a.startsWith('--'))
  const path = positional[0]

  if (!path) {
    console.error(
      'Usage: tsx transcript-sanitizer.ts <session.jsonl> [--count] [--json] [--text]'
    )
    return 2
  }

  let raws: RawRecord[]
  try {
    if (flags.has('--text')) {
      const fs = require('node:fs') as typeof import('node:fs')
      raws = plainTextAdapter(fs.readFileSync(path, 'utf8'))
    } else {
      raws = sessionJsonlAdapter(path)
    }
  } catch (err) {
    console.error(`Failed to read "${path}": ${(err as Error).message}`)
    return 1
  }

  const { records, stats } = sanitizeTranscriptDetailed(raws)

  if (flags.has('--count')) {
    console.log(`input (text-bearing utterances): ${stats.input}`)
    console.log(`dropped:                         ${stats.dropped}`)
    console.log(`unwrapped (from template):       ${stats.unwrapped}`)
    console.log(`clean passthrough:               ${stats.clean}`)
    console.log(`kept total:                      ${records.length}`)
    return 0
  }

  if (flags.has('--json')) {
    console.log(JSON.stringify(records, null, 2))
    return 0
  }

  for (const r of records) {
    const tag = r.wrapped ? '[wrapped] ' : ''
    console.log(`${r.timestamp} · ${tag}${r.text.replace(/\n/g, ' ')}`)
  }
  return 0
}

// ESM "run as script" guard — only fires when executed directly (tsx/node),
// never when imported.
const isMain = (() => {
  try {
    const { fileURLToPath } = require('node:url')
    return process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
  } catch {
    return false
  }
})()

if (isMain) {
  process.exit(runCli(process.argv))
}

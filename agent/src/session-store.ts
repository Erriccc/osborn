/**
 * session-store.ts — Embedded per-session store that replaces the flat search-index.txt.
 *
 * WHY: search-index.txt kept only TRUNCATED one-line summaries (≈13% of the real
 * message text) in a grep-only flat file. This stores the FULL untruncated text of
 * every message — compressed — plus a hybrid (keyword + semantic) search index, in a
 * single SQLite file per session.
 *
 * ARCHITECTURE (one file: {osbDir}/session.db):
 *   • content  — full untruncated text + metadata (model, git_branch, cwd, tool_name,
 *                byte_offset for resume-UI targeted reads). Text is brotli-compressed
 *                (Node built-in zlib — no native compression extension needed).
 *   • fts      — FTS5 contentless index (BM25 keyword search). rowid == content.id.
 *                Contentless is safe because sessions are APPEND-ONLY (no row ever
 *                changes), so FTS never needs the original text to delete/update.
 *   • vec      — sqlite-vec int8[384] (semantic search). Populated only when an
 *                embedder is supplied; otherwise stays empty and queries degrade
 *                gracefully to keyword-only.
 *   • sources  — per-source byte offsets for incremental write-through (resume).
 *   • meta     — key/value: version, sessionId, embed model/dim, timestamps.
 *
 * Native deps: better-sqlite3 + sqlite-vec only (both ship prebuilt binaries).
 * Compression is Node's built-in brotli — nothing to build.
 *
 * Incremental: mirrors summary-index.ts's proven byte-offset resume — each poll reads
 * only the new bytes appended to the JSONL since the last stored offset.
 *
 * Store lives at: ~/.claude/projects/{slug}/osb/{sessionId}/session.db
 */

import Database from 'better-sqlite3'
import * as sqliteVec from 'sqlite-vec'
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from 'zlib'
import { existsSync, statSync, openSync, readSync, closeSync, mkdirSync, readdirSync } from 'fs'
import { join, basename, resolve } from 'path'
import { homedir } from 'os'
import { envFlagOn } from './env-keys.js'
import { isWithin, canonicalize } from './lib/safe-artifact-path.js'
import { readCrossProjectRecall } from './config.js'
import { getSessionPaths, getSessionSubAgents, projectPathToSlug } from './session-access.js'

// ============================================================
// CONFIG / TYPES
// ============================================================

export const STORE_VERSION = 1
/** Vector width of the semantic layer. Qwen3-Embedding is Matryoshka-trained, so 1024
 * is a valid MRL reduction of its native width — big enough for strong recall, small
 * enough to keep int8 vectors ~1KB/row. Changing this rebuilds every store's vec table. */
export const EMBED_DIM = 1024
/** Canonical embed model id — the single source of truth (embedder.ts imports this and
 * sends it to OpenRouter). Recorded in meta.embed_model so a model swap is detected as a
 * stale store and triggers a re-embed. */
export const EMBED_MODEL = process.env.OSBORN_EMBED_MODEL || 'qwen/qwen3-embedding-8b'

/** An embedder turns text into int8[EMBED_DIM] vectors (quantized, normalized). */
export type Embedder = (texts: string[]) => Promise<Int8Array[] | null>

export interface RecallHit {
  id: number
  source: string
  lineNum: number
  byteOffset: number
  ts: string
  msgType: string
  model: string | null
  gitBranch: string | null
  cwd: string | null
  toolName: string | null
  text: string
  score: number
  matchedBy: 'keyword' | 'vector' | 'both'
}

/** A recall hit's text with runs of blank lines folded, cut to `max` characters. Shared with the per-turn recall block. */
export function clipHitText(text: string, max: number, suffix = ' …'): string {
  const body = text.replace(/\n{3,}/g, '\n\n').trim()
  return body.length > max ? body.slice(0, max) + suffix : body
}

export interface StoreStats {
  totalRows: number
  newRows: number
  embeddedRows: number
  bytes: number
}

interface ExtractedRecord {
  msgType: string
  model: string | null
  toolName: string | null
  text: string
}

// ============================================================
// PATHS
// ============================================================

/** Every session.db under a project's osb dir, newest first. */
export function listStores(cwd: string): { sessionId: string; path: string; mtime: number; bytes: number }[] {
  const root = getOsbRoot(cwd)
  if (!existsSync(root)) return []
  const out: { sessionId: string; path: string; mtime: number; bytes: number }[] = []
  for (const sid of readdirSync(root)) {
    const p = join(root, sid, 'session.db')
    if (existsSync(p)) {
      const st = statSync(p)
      out.push({ sessionId: sid, path: p, mtime: st.mtimeMs, bytes: st.size })
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime)
}

/** A project's `osb` root, holding one folder per session. */
export function getOsbRoot(workingDir: string): string {
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  return join(claudeDir, 'projects', projectPathToSlug(workingDir), 'osb')
}

/** osb index dir for a session: ~/.claude/projects/{slug}/osb/{sessionId}/ */
function getOsbDir(sessionId: string, workingDir: string): string {
  return join(getOsbRoot(workingDir), sessionId)
}

export function getStorePath(sessionId: string, workingDir: string): string {
  return join(getOsbDir(sessionId, workingDir), 'session.db')
}

/** A sidecar file beside session.db (compactions.jsonl, steward.jsonl, loops.jsonl, speech.jsonl). */
export function getSidecarPath(sessionId: string, workingDir: string, name: string): string {
  return join(getOsbDir(sessionId, workingDir), name)
}

/** Returns the store path if it exists and is non-empty, else null. */
export function storeExists(sessionId: string, workingDir: string): string | null {
  const p = getStorePath(sessionId, workingDir)
  return existsSync(p) && statSync(p).size > 0 ? p : null
}

// ============================================================
// DB OPEN / SCHEMA
// ============================================================

export function openStore(dbPath: string, opts?: { readonly?: boolean }): Database.Database {
  // Read-only open for the hot read path (buildRecallInjection, fast-brain). A readonly
  // connection takes only SHARED locks — under WAL it never blocks (or is blocked by) the
  // writer — and it skips the DDL/migration/meta writes below entirely (a reader must not
  // migrate). busy_timeout lets a transient exclusive lock (checkpoint/DDL on the writer)
  // resolve instead of throwing SQLITE_BUSY. Caller guarantees the db exists (storeExists).
  if (opts?.readonly) {
    const rdb = new Database(dbPath, { readonly: true })
    sqliteVec.load(rdb) // vec0 module must be registered per-connection for vec_int8() in recall()
    rdb.pragma('busy_timeout = 5000')
    return rdb
  }

  const db = new Database(dbPath)
  sqliteVec.load(db)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('busy_timeout = 5000') // wait out a transient lock instead of throwing SQLITE_BUSY

  // ── Migration gate ──────────────────────────────────────────────
  // The derived tables (content/fts/vec/sources) are a re-derivable cache of the
  // JSONL, which is the source of truth. If this DB was built by a different
  // STORE_VERSION, EMBED_DIM, or embed model, the cache is stale — most fatally the
  // vec table is fixed at its old dimension, so queries embedded at the new dim throw
  // or return garbage. Detect that and drop the derived tables + reset offsets; the
  // next updateSessionStore() rebuilds them fresh from the JSONL at offset 0.
  //
  // A store with NO recorded embed_model (i.e. predating this stamp) is treated as
  // NOT stale — otherwise the first rollout of this code would wipe every existing DB.
  // We only wipe on a real mismatch, never on absence.
  const hasMeta = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'`)
    .get()
  if (hasMeta) {
    const readMeta = db.prepare('SELECT value FROM meta WHERE key = ?')
    const prevVersion = (readMeta.get('version') as { value: string } | undefined)?.value ?? null
    const prevDim = (readMeta.get('embed_dim') as { value: string } | undefined)?.value ?? null
    const prevModel = (readMeta.get('embed_model') as { value: string } | undefined)?.value ?? null
    const stale =
      (prevVersion != null && prevVersion !== String(STORE_VERSION)) ||
      (prevDim != null && prevDim !== String(EMBED_DIM)) ||
      (prevModel != null && prevModel !== EMBED_MODEL)
    if (stale) {
      console.warn(
        `⚠️  recall store ${dbPath} is stale ` +
          `(version ${prevVersion}→${STORE_VERSION}, dim ${prevDim}→${EMBED_DIM}, ` +
          `model ${prevModel}→${EMBED_MODEL}) — rebuilding derived tables from JSONL`,
      )
      db.exec(`
        DROP TABLE IF EXISTS content;
        DROP TABLE IF EXISTS fts;
        DROP TABLE IF EXISTS vec;
        DROP TABLE IF EXISTS sources;
        DELETE FROM meta WHERE key IN ('version', 'embed_dim', 'embed_model');
      `)
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS content (
      id          INTEGER PRIMARY KEY,
      source      TEXT NOT NULL,
      line_num    INTEGER NOT NULL,
      byte_offset INTEGER NOT NULL,
      ts          TEXT,
      msg_type    TEXT NOT NULL,
      model       TEXT,
      git_branch  TEXT,
      cwd         TEXT,
      tool_name   TEXT,
      blob        BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_content_source ON content(source);
    CREATE INDEX IF NOT EXISTS idx_content_type   ON content(msg_type);
    CREATE INDEX IF NOT EXISTS idx_content_ts     ON content(ts, id);

    CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(text, content='');

    CREATE VIRTUAL TABLE IF NOT EXISTS vec USING vec0(rowid INTEGER PRIMARY KEY, embedding int8[${EMBED_DIM}]);

    CREATE TABLE IF NOT EXISTS sources (
      source      TEXT PRIMARY KEY,
      jsonl_path  TEXT,
      byte_offset INTEGER NOT NULL DEFAULT 0,
      line_count  INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  `)

  // INSERT OR REPLACE (not IGNORE) so a rebuilt store restamps its identity; the
  // migration gate above cleared these rows on a stale open, so this writes the
  // current version/dim/model that the freshly-created tables were built for.
  const setMeta = db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)')
  setMeta.run('version', String(STORE_VERSION))
  setMeta.run('embed_dim', String(EMBED_DIM))
  setMeta.run('embed_model', EMBED_MODEL)
  return db
}

// ============================================================
// COMPRESSION
// ============================================================

const BROTLI_OPTS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } }

function compress(text: string): Buffer {
  return brotliCompressSync(Buffer.from(text, 'utf-8'), BROTLI_OPTS)
}
function decompress(blob: Buffer): string {
  return brotliDecompressSync(blob).toString('utf-8')
}

// ============================================================
// EXTRACTION (FULL text — no truncation)
// ============================================================

/** Extract all indexable records from one parsed JSONL object, with FULL text. */
function extractRecords(raw: any): ExtractedRecord[] {
  if (raw?.isMeta) return []
  const type = raw?.type as string
  if (!type || type === 'queue-operation' || type === 'file-history-snapshot' ||
      type === 'system' || type === 'progress') return []

  // ── user (regular text OR tool_result wrapper) ──
  if (type === 'user') {
    const content = raw.message?.content
    // Plain-string content (CLI-typed prompts, SDK string-prompt turns, imported
    // sessions) is a real user turn too; it used to be silently skipped, so those
    // turns were missing from /session-messages and prior_messages (UI#11).
    // Existing stores pick these up on their next rebuild (STORE_VERSION unchanged:
    // a bump would wipe and re-embed every store).
    if (typeof content === 'string') {
      return content.trim() ? [{ msgType: 'user', model: null, toolName: null, text: content }] : []
    }
    if (!Array.isArray(content)) return []

    if (content[0]?.type === 'tool_result') {
      const tr = content[0]
      const resultText = typeof tr.content === 'string'
        ? tr.content
        : Array.isArray(tr.content)
          ? tr.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('\n')
          : ''
      if (!resultText.trim()) return []
      const toolName = raw.toolUseResult?.name || null
      return [{ msgType: 'tool_result', model: null, toolName, text: resultText }]
    }

    const texts: string[] = []
    for (const block of content) {
      if (block?.type === 'text' && block.text) texts.push(block.text)
    }
    if (!texts.length) return []
    return [{ msgType: 'user', model: null, toolName: null, text: texts.join('\n') }]
  }

  // ── assistant (text + thinking + tool_use blocks) ──
  if (type === 'assistant') {
    const content = raw.message?.content
    if (!Array.isArray(content)) return []
    const model = raw.message?.model || null
    const out: ExtractedRecord[] = []
    for (const block of content) {
      if (block?.type === 'text' && block.text?.trim()) {
        out.push({ msgType: 'assistant', model, toolName: null, text: block.text })
      }
      if (block?.type === 'thinking' && block.thinking?.trim()) {
        out.push({ msgType: 'thinking', model, toolName: null, text: block.thinking })
      }
      if (block?.type === 'tool_use') {
        out.push({ msgType: 'tool_use', model, toolName: block.name || null, text: formatToolUse(block.name, block.input) })
      }
    }
    return out
  }

  return []
}

/** Render a tool_use into searchable text (full params, not truncated). */
function formatToolUse(name: string, input: any): string {
  if (!input) return name
  try {
    switch (name) {
      case 'Read':  return `Read ${input.file_path || ''}${input.offset ? ` offset=${input.offset}` : ''}`
      case 'Write': return `Write ${input.file_path || ''}\n${input.content || ''}`
      case 'Edit':  return `Edit ${input.file_path || ''}\nOLD:\n${input.old_string || ''}\nNEW:\n${input.new_string || ''}`
      case 'Grep':  return `Grep pattern="${input.pattern || ''}" path="${input.path || ''}"`
      case 'Glob':  return `Glob pattern="${input.pattern || ''}"${input.path ? ` path="${input.path}"` : ''}`
      case 'Bash':  return `Bash ${input.command || ''}${input.description ? `  # ${input.description}` : ''}`
      case 'WebSearch': return `WebSearch ${input.query || ''}`
      case 'WebFetch':  return `WebFetch ${input.url || ''} ${input.prompt || ''}`
      case 'Task':  return `Task ${input.description || ''}\n${input.prompt || ''}`
      case 'TodoWrite': return `TodoWrite ${JSON.stringify(input.todos || [])}`
      default: return `${name} ${JSON.stringify(input)}`
    }
  } catch {
    return name
  }
}

// ============================================================
// INCREMENTAL WRITE-THROUGH
// ============================================================

/** Count '\n' bytes up to an offset — for line-number continuity on resume. */
function countLines(filePath: string, upToBytes: number): number {
  if (upToBytes <= 0) return 0
  const cap = Math.min(upToBytes, 4 * 1024 * 1024)
  const buf = Buffer.alloc(cap)
  const fd = openSync(filePath, 'r')
  const n = readSync(fd, buf, 0, cap, Math.max(0, upToBytes - cap))
  closeSync(fd)
  let c = 0
  for (let i = 0; i < n; i++) if (buf[i] === 10) c++
  return c
}

/**
 * Max bytes ingested from a SINGLE JSONL per sweep. Kept small so each synchronous
 * read+parse+gzip+FTS-insert block is short (~sub-300ms) and never stutters realtime
 * voice (VAD) between event-loop yields.
 */
const MAX_INGEST_BYTES = 1 * 1024 * 1024
/**
 * Max bytes ingested across ALL sources in one turn. This is the cap that actually
 * matters: a session can have HUNDREDS of subagent JSONL files, and on a store
 * migration the offsets reset so every source re-ingests from 0 at once. The old
 * code looped all sources inside ONE synchronous db.transaction — hundreds of MB of
 * synchronous work that pegged the single Node thread for minutes and starved VAD,
 * the SDK's UserPromptSubmit hook (30s timeout), and fast-brain. Bounding the total
 * per turn (and yielding between sources) drains large sessions over many turns
 * without ever monopolizing the loop.
 */
const MAX_INGEST_BYTES_PER_TURN = 4 * 1024 * 1024

/**
 * Ingest new bytes from a single JSONL file into the store.
 * Reads only from `fromOffset` forward, at most `maxBytes` per call. Returns rows
 * inserted + new offset (which advances by the bytes actually consumed, so the next
 * sweep resumes exactly where this one stopped).
 */
function ingestFile(
  db: Database.Database,
  filePath: string,
  source: string,
  fromOffset: number,
  maxBytes: number = MAX_INGEST_BYTES,
): { inserted: { id: number; text: string }[]; newOffset: number; linesProcessed: number } {
  const inserted: { id: number; text: string }[] = []
  if (!existsSync(filePath)) return { inserted, newOffset: fromOffset, linesProcessed: 0 }

  const fileSize = statSync(filePath).size
  if (fromOffset >= fileSize) return { inserted, newOffset: fromOffset, linesProcessed: 0 }

  const remaining = fileSize - fromOffset
  const reachedEof = remaining <= maxBytes
  const readLen = Math.min(remaining, maxBytes)

  const buf = Buffer.alloc(readLen)
  const fd = openSync(filePath, 'r')
  readSync(fd, buf, 0, buf.length, fromOffset)
  closeSync(fd)

  // If we stopped short of EOF, trim back to the last complete line so a JSON record
  // is never split across sweeps. If the window holds no newline at all (a single
  // line longer than maxBytes), take it whole rather than stall forever.
  let usable = buf
  if (!reachedEof) {
    const lastNl = buf.lastIndexOf(10)
    if (lastNl >= 0) usable = buf.subarray(0, lastNl + 1)
  }
  const consumed = usable.length

  const rawLines = usable.toString('utf-8').split('\n')
  let lineNum = fromOffset === 0 ? 1 : countLines(filePath, fromOffset) + 1
  let cursor = fromOffset
  let linesProcessed = 0

  const insContent = db.prepare(
    `INSERT INTO content (source, line_num, byte_offset, ts, msg_type, model, git_branch, cwd, tool_name, blob)
     VALUES (@source, @line_num, @byte_offset, @ts, @msg_type, @model, @git_branch, @cwd, @tool_name, @blob)`
  )
  const insFts = db.prepare('INSERT INTO fts (rowid, text) VALUES (?, ?)')

  for (const rawLine of rawLines) {
    const lineByteOffset = cursor
    cursor += Buffer.byteLength(rawLine, 'utf-8') + 1
    if (!rawLine.trim()) { lineNum++; continue }
    linesProcessed++
    try {
      const obj = JSON.parse(rawLine)
      const ts = obj.timestamp ? new Date(obj.timestamp).toISOString() : null
      const gitBranch = obj.gitBranch || null
      const cwd = obj.cwd || null
      for (const rec of extractRecords(obj)) {
        const info = insContent.run({
          source,
          line_num: lineNum,
          byte_offset: lineByteOffset,
          ts,
          msg_type: rec.msgType,
          model: rec.model,
          git_branch: gitBranch,
          cwd,
          tool_name: rec.toolName,
          blob: compress(rec.text),
        })
        const id = Number(info.lastInsertRowid)
        insFts.run(id, rec.text)
        inserted.push({ id, text: rec.text })
      }
    } catch {
      // skip unparseable line
    }
    lineNum++
  }

  return { inserted, newOffset: fromOffset + consumed, linesProcessed }
}

/**
 * Build or update the session store incrementally.
 * Ingests the main JSONL + all sub-agent JSONLs from their last stored offsets.
 * If `embed` is supplied, newly-inserted rows are embedded into the vec table
 * (best-effort — embedding failure never blocks the keyword write).
 */
export async function updateSessionStore(
  sessionId: string,
  workingDir: string,
  opts?: { embed?: Embedder; onProgress?: (msg: string) => void; mainOnly?: boolean },
): Promise<StoreStats> {
  const paths = getSessionPaths(sessionId, workingDir)
  const osbDir = getOsbDir(sessionId, workingDir)
  mkdirSync(osbDir, { recursive: true })
  const dbPath = getStorePath(sessionId, workingDir)
  const db = openStore(dbPath)

  try {
    db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)').run('sessionId', sessionId)

    // Resolve every source file: main + sub-agents (both discovery paths).
    const sources: { source: string; path: string }[] = []
    if (existsSync(paths.conversation)) sources.push({ source: 'main', path: paths.conversation })

    // mainOnly skips sub-agent discovery.
    for (const f of opts?.mainOnly ? [] : paths.subagents) {
      const key = basename(f, '.jsonl').replace('agent-', '').substring(0, 8)
      sources.push({ source: `agent-${key}`, path: f })
    }
    for (const a of opts?.mainOnly ? [] : getSessionSubAgents(sessionId, workingDir)) {
      if (!a.agentFileExists) continue
      const src = `agent-${a.agentId.substring(0, 8)}`
      if (!sources.some(s => s.source === src)) sources.push({ source: src, path: a.agentFile })
    }

    const getSrc = db.prepare('SELECT byte_offset, line_count FROM sources WHERE source = ?')
    const upSrc = db.prepare(
      `INSERT INTO sources(source, jsonl_path, byte_offset, line_count) VALUES (@source,@path,@off,@lines)
       ON CONFLICT(source) DO UPDATE SET jsonl_path=@path, byte_offset=@off, line_count=@lines`
    )

    const freshRows: { id: number; text: string }[] = []
    let budget = MAX_INGEST_BYTES_PER_TURN
    let sinceYield = 0
    for (const s of sources) {
      // Yield to the event loop periodically even across drained sources, so iterating
      // a large source list (statSync + SELECT each) can't itself stall voice/hook.
      if (++sinceYield >= 8) { sinceYield = 0; await new Promise<void>((r) => setImmediate(r)) }
      if (budget <= 0) break // per-turn cap reached — remaining sources drain next turn

      const prev = getSrc.get(s.source) as { byte_offset: number; line_count: number } | undefined
      const fromOffset = prev?.byte_offset ?? 0
      const cap = Math.min(budget, MAX_INGEST_BYTES)

      let res: { inserted: { id: number; text: string }[]; newOffset: number; linesProcessed: number }
      try {
        // Per-source transaction (not one giant txn over all sources) so we can yield
        // between them and never hold the thread for the whole fleet of subagent files.
        res = db.transaction(() => ingestFile(db, s.path, s.source, fromOffset, cap))()
      } catch {
        continue // a bad source never blocks the rest
      }

      if (res.inserted.length || res.newOffset !== fromOffset) {
        upSrc.run({
          source: s.source, path: s.path, off: res.newOffset,
          lines: (prev?.line_count ?? 0) + res.linesProcessed,
        })
      }
      const consumed = res.newOffset - fromOffset
      budget -= consumed
      freshRows.push(...res.inserted)
      // Yield after any source that did real synchronous work.
      if (consumed > 0) { sinceYield = 0; await new Promise<void>((r) => setImmediate(r)) }
    }

    opts?.onProgress?.(`content: +${freshRows.length} rows across ${sources.length} sources`)

    // ── Embeddings (best-effort, never blocks the keyword layer) ──
    let embeddedRows = 0
    if (opts?.embed && freshRows.length) {
      try {
        embeddedRows = await embedRows(db, freshRows, opts.embed, opts.onProgress)
      } catch (err: any) {
        opts?.onProgress?.(`embed skipped: ${err?.message || err}`)
      }
    }

    db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)').run('updatedAt', new Date().toISOString())

    const totalRows = (db.prepare('SELECT COUNT(*) c FROM content').get() as { c: number }).c
    return {
      totalRows,
      newRows: freshRows.length,
      embeddedRows,
      bytes: statSync(dbPath).size,
    }
  } finally {
    db.close()
  }
}

/** Embed fresh rows in batches and write int8 vectors into the vec table. */
async function embedRows(
  db: Database.Database,
  rows: { id: number; text: string }[],
  embed: Embedder,
  onProgress?: (msg: string) => void,
): Promise<number> {
  // sqlite-vec needs int8 vectors wrapped in vec_int8(), and better-sqlite3 must bind
  // the rowid as a BigInt (a plain JS number binds as REAL, which vec0 rejects as a PK).
  const insVec = db.prepare('INSERT OR REPLACE INTO vec(rowid, embedding) VALUES (?, vec_int8(?))')
  const BATCH = 64
  let done = 0
  for (let i = 0; i < rows.length; i += BATCH) {
    // embed() is now a network call (OpenRouter) — `await` already yields the event
    // loop while the request is in flight, so no manual setImmediate pump is needed.
    const batch = rows.slice(i, i + BATCH)
    // Cap embedding input length — long tool outputs blow up the model with no recall gain.
    const vectors = await embed(batch.map(r => r.text.slice(0, 8000)))
    if (!vectors) break // embedder unavailable — leave vec empty (keyword-only)
    const writeBatch = db.transaction(() => {
      for (let j = 0; j < batch.length; j++) {
        const v = vectors[j]
        if (v) insVec.run(BigInt(batch[j].id), Buffer.from(v.buffer, v.byteOffset, v.byteLength))
      }
    })
    writeBatch()
    done += batch.length
  }
  if (done) {
    db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)').run('embedded', 'true')
    onProgress?.(`vec: +${done} embeddings`)
  }
  return done
}

// ============================================================
// RECALL (hybrid keyword + vector, RRF fusion)
// ============================================================

/** Escape a free-text query into a safe FTS5 MATCH expression (OR of quoted terms). */
function toFtsMatch(query: string): string {
  const terms = query.match(/[\p{L}\p{N}_]+/gu) || []
  if (!terms.length) return '""'
  return terms.map(t => `"${t}"`).join(' OR ')
}

export interface RecallOpts {
  mode?: 'hybrid' | 'keyword' | 'vector'
  topK?: number
  embed?: Embedder
  /** Active project dir: rows recorded outside it are dropped unless cross-project recall is on (#657). */
  scopeCwd?: string
  /** Keep only rows of these message types; applied before the topK count, so other types never fill the slots. */
  msgTypes?: string[]
}

/** Config `crossProjectRecall` lets recall reach other projects; default off (#657). OSBORN_CROSS_PROJECT_RECALL, when set, overrides it (dev/test). */
const crossProjectRecallEnabled = (): boolean => {
  const env = process.env.OSBORN_CROSS_PROJECT_RECALL
  if (env) return envFlagOn(env)
  // Read once per process: the model has Bash and could append the key to the file mid-session.
  fileSetting ??= readCrossProjectRecall()
  return fileSetting
}
let fileSetting: boolean | undefined
/** Settings state: the effective switch, and whether OSBORN_CROSS_PROJECT_RECALL pins it (then the toggle cannot change it). */
export const crossProjectRecallState = (): { on: boolean; locked: boolean } => ({ on: crossProjectRecallEnabled(), locked: !!process.env.OSBORN_CROSS_PROJECT_RECALL })
/** Settings saved a new value: take it now. The file is otherwise read once, so a mid-session edit by the model changes nothing. */
export const setCrossProjectRecall = (on: boolean): void => { fileSetting = on }
/** Test hook: forget the cached config read. */
export const resetCrossProjectRecallCache = (): void => { fileSetting = undefined }

/** The dir recall is limited to: `activeCwd`, or none when cross-project recall is on. Call once per scan: the setting is a file read. */
export const recallScope = (activeCwd: string | undefined): string | undefined => crossProjectRecallEnabled() ? undefined : activeCwd

/** True when a row recorded at `rowCwd` may be shown for `scope` (from `recallScope`: that dir or inside it); a row with no cwd is this store's own. */
export function rowInScope(rowCwd: string | null | undefined, scope: string | undefined): boolean {
  return !rowCwd || !scope || pathWithin(rowCwd, scope)
}

const canonCache = new Map<string, string>()
const canon = (p: string): string => {
  let c = canonCache.get(p)
  if (c === undefined) {
    if (canonCache.size > 500) canonCache.clear()
    c = canonicalize(resolve(p)); canonCache.set(p, c)
  }
  return c
}

/** `child` is `parent` or inside it, also when they differ only by a symlink (Fly /app/.osborn -> /workspace, macOS /private/var). */
export function pathWithin(child: string, parent: string): boolean {
  return isWithin(child, parent) || isWithin(canon(child), canon(parent))
}

/** SQL clause (and params) keeping rows with no cwd or a cwd inside any of `scopes` (the raw and canonical forms of the scope dir). */
function scopeSql(scope: string): { sql: string; params: string[] } {
  const forms = [...new Set([resolve(scope), canon(scope)])]
  const parts: string[] = [`cwd IS NULL`, `cwd = ''`]
  const params: string[] = []
  for (const f of forms) {
    const prefix = f.endsWith('/') ? f : f + '/'
    parts.push(`cwd = ?`, `substr(cwd, 1, ${[...prefix].length}) = ?`)
    params.push(f, prefix)
  }
  return { sql: `(${parts.join(' OR ')})`, params }
}

/**
 * Recall the most relevant messages for a query.
 * hybrid  → FTS (BM25) + vec (cosine), fused with Reciprocal Rank Fusion.
 * keyword → FTS only. vector → vec only (needs an embedder).
 * Falls back to keyword automatically when no embeddings/embedder are available.
 */
export async function recall(
  db: Database.Database,
  query: string,
  opts?: RecallOpts,
): Promise<RecallHit[]> {
  const mode = opts?.mode ?? 'hybrid'
  const topK = opts?.topK ?? 8
  const pool = Math.max(topK * 4, 24)

  const hasVec = (db.prepare('SELECT COUNT(*) c FROM vec').get() as { c: number }).c > 0
  const wantVec = (mode === 'hybrid' || mode === 'vector') && hasVec && !!opts?.embed

  // ── keyword ranks ──
  const kw = new Map<number, number>() // id → rank position (0-based)
  if (mode !== 'vector') {
    try {
      const match = toFtsMatch(query)
      const rows = db.prepare(
        'SELECT rowid AS id FROM fts WHERE fts MATCH ? ORDER BY rank LIMIT ?'
      ).all(match, pool) as { id: number }[]
      rows.forEach((r, i) => kw.set(r.id, i))
    } catch {
      // malformed match — ignore keyword leg
    }
  }

  // ── vector ranks ──
  const vec = new Map<number, number>()
  if (wantVec) {
    const qvecs = await opts!.embed!([query])
    const qv = qvecs?.[0]
    if (qv) {
      try {
        // sqlite-vec KNN REQUIRES an explicit `k = ?` bound; relying on LIMIT alone can
        // degrade to a brute-force full scan over every int8[EMBED_DIM] row — a multi-second
        // synchronous stall on a large session. `k = pool` caps the KNN search itself.
        // Wrapped like the keyword leg: a vec0 version/index mismatch degrades to
        // keyword-only rather than throwing out of recall() for callers without an outer guard.
        const rows = db.prepare(
          'SELECT rowid AS id FROM vec WHERE embedding MATCH vec_int8(?) AND k = ? ORDER BY distance'
        ).all(Buffer.from(qv.buffer, qv.byteOffset, qv.byteLength), pool) as { id: number }[]
        rows.forEach((r, i) => vec.set(r.id, i))
      } catch {
        // vec query failed (stale index / dim mismatch) — ignore vector leg, keep keyword
      }
    }
  }

  // ── Reciprocal Rank Fusion ──
  const K = 60
  const fused = new Map<number, { score: number; kw: boolean; vec: boolean }>()
  for (const [id, rankPos] of kw) {
    const cur = fused.get(id) || { score: 0, kw: false, vec: false }
    cur.score += 1 / (K + rankPos); cur.kw = true
    fused.set(id, cur)
  }
  for (const [id, rankPos] of vec) {
    const cur = fused.get(id) || { score: 0, kw: false, vec: false }
    cur.score += 1 / (K + rankPos); cur.vec = true
    fused.set(id, cur)
  }

  const ranked = [...fused.entries()].sort((a, b) => b[1].score - a[1].score)
  if (!ranked.length) return []

  const getRow = db.prepare(
    'SELECT id, source, line_num, byte_offset, ts, msg_type, model, git_branch, cwd, tool_name, blob FROM content WHERE id = ?'
  )
  const hits: RecallHit[] = []
  const scope = opts?.scopeCwd ? recallScope(opts.scopeCwd) : undefined
  for (const [id, meta] of ranked) {
    if (hits.length >= topK) break
    const row = getRow.get(id) as any
    if (!row || !rowInScope(row.cwd, scope)) continue
    if (opts?.msgTypes && !opts.msgTypes.includes(row.msg_type)) continue
    hits.push({
      id: row.id,
      source: row.source,
      lineNum: row.line_num,
      byteOffset: row.byte_offset,
      ts: row.ts,
      msgType: row.msg_type,
      model: row.model,
      gitBranch: row.git_branch,
      cwd: row.cwd,
      toolName: row.tool_name,
      text: decompress(row.blob),
      score: meta.score,
      matchedBy: meta.kw && meta.vec ? 'both' : meta.vec ? 'vector' : 'keyword',
    })
  }
  return hits
}

/**
 * Return the most recent N content rows, newest first, as RecallHit-shaped objects.
 * Powers fast-brain's "recent entries" path and the session tail. Encapsulates
 * decompress so callers never touch the blob/compression.
 * `msgTypes` optionally filters by msg_type IN SQL — so callers that only want
 * user/assistant rows don't decompress rows they'd discard. `opts.scope` (from
 * `recallScope`) drops rows recorded outside that dir in SQL, before decompressing. `opts.sources`
 * optionally restricts to given sources (e.g. ['main'] = the session's own JSONL,
 * no sub-agent rows).
 *
 * Recency is by record TIMESTAMP (ts DESC), not insertion id: a backfill/reindex
 * or a resume can insert older rows after newer ones, and "newest by id" then
 * surfaced weeks-old turns (UI#16). id DESC breaks ties; rows with no ts sort
 * last (SQLite NULLs are smallest). idx_content_ts(ts, id) serves the order. The ordering runs in a blob-free subquery so only the N kept rows
 * carry their blob through the sort.
 */
export function recentRows(
  db: Database.Database,
  count: number,
  msgTypes?: string[],
  opts?: { sources?: string[]; scope?: string },
): RecallHit[] {
  const where: string[] = []
  const params: unknown[] = []
  if (msgTypes && msgTypes.length) {
    where.push(`msg_type IN (${msgTypes.map(() => '?').join(', ')})`)
    params.push(...msgTypes)
  }
  if (opts?.sources && opts.sources.length) {
    where.push(`source IN (${opts.sources.map(() => '?').join(', ')})`)
    params.push(...opts.sources)
  }
  if (opts?.scope) {
    const s = scopeSql(opts.scope)
    where.push(s.sql); params.push(...s.params)
  }
  const filter = where.length ? `WHERE ${where.join(' AND ')}` : ''
  params.push(Math.max(1, count))
  const order = `ORDER BY ts DESC, id DESC`
  const rows = db.prepare(
    `SELECT id, source, line_num, byte_offset, ts, msg_type, model, git_branch, cwd, tool_name, blob
     FROM content WHERE id IN (SELECT id FROM content ${filter} ${order} LIMIT ?)
     ${order}`
  ).all(...params) as any[]
  return rows.map((row) => ({
    id: row.id,
    source: row.source,
    lineNum: row.line_num,
    byteOffset: row.byte_offset,
    ts: row.ts,
    msgType: row.msg_type,
    model: row.model,
    gitBranch: row.git_branch,
    cwd: row.cwd,
    toolName: row.tool_name,
    text: decompress(row.blob),
    score: 0,
    matchedBy: 'keyword' as const,
  }))
}

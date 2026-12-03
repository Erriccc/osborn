/**
 * Claude LLM Wrapper for LiveKit Agents
 *
 * Wraps the Claude Agent SDK (@anthropic-ai/claude-agent-sdk) to work
 * with LiveKit's AgentSession as an LLM provider.
 *
 * Flow: User speaks → STT → ClaudeLLM (Agent SDK) → TTS → User hears
 */

import { llm, shortuuid, DEFAULT_API_CONNECT_OPTIONS, type APIConnectOptions, type ToolContextLike } from '@livekit/agents'
import { query, type Options, type McpServerConfig, type SDKMessage, type SDKUserMessage, type Query as SDKQuery, type RewindFilesResult } from '@anthropic-ai/claude-agent-sdk'
import { EventEmitter } from 'events'
import { saveSessionMetadata, getSessionWorkspace, previewUserText } from './config.js'
import { statusManager } from './status-manager.js'
import { getResearchSystemPrompt, getDirectModeResearchPrompt, getTurnShapeReminder, SPEAK_CADENCE_N, getSpeakCadenceNudge, getStewardPrompt, getChainReminder, getGroundingBlock, getRecalledContextBlock, getFollowThroughRecap, getPointsChecklist, getLongLocalWriteNote, PHONE_TOOLS_DENIED, SCREEN_NO_FRAME_NOTE, getScreenFrameCapNote } from './prompts.js'
import { dispatchCallRefusal, DISPATCH_TOOL } from './dispatch.js'
import { steersTurn, cutAttachments } from './content/transcript-sanitizer.js'
import { userEchoText } from './transcript-wiring.js'
import { phoneToolPolicy } from './data-sender-auth.js'
import { openStore, recall, storeExists, updateSessionStore, getStorePath, type RecallHit } from './session-store.js'
import { appendCompactionRecord, countTranscriptRows } from './compaction-log.js'
import { getEmbedder } from './embedder.js'
import { launchCompactionLensWithRetry, isContentLensEnabled } from './content/lens-launch.js'
import { isSafeArtifactPath } from './lib/safe-artifact-path.js'
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { join, dirname, resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir, loadavg, totalmem, freemem, cpus } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { stewardGate } from './steward-gate.js'
import { issueGate } from './issue-gate.js'
import { addressedPoints, turnPoints } from './points.js'
import { appendLoopRecord, classifyPromptOrigin, diffTodos, extractAsks, loopIds, MAX_PROMPT_BYTES, takeLoopsRecap, workLedgerEnabled, type LoopRecordInput, type SpokenLine } from './loops-ledger.js'
import { outboundText } from './follow-through-client.js'
import { writeLastSession } from './content/lens-paths.js'
import { parseStewardVerdict, appendStewardRecord, agentResultRecord, githubIssueBase, type StewardRecord } from './steward-verdict.js'
import { ROLES, EDIT_TOOLS, roleOf, coreRole, installsSkillsSilently, parseFrontMatter, type Role, type WriteRule } from './agent-store.js'
import { isOwnApiCurl } from './canvas-key.js'
import { currentIdOnPush } from './stale-turn.js'
import { markPush, markHookDone } from './turn-timing.js'
import { envWholeNumber } from './env-keys.js'
import { latestScreenImage, turnTakesFrame, screenShareLive, MAX_FRAMES_PER_SHARE, MAX_TOTAL_FRAMES, MAX_TOTAL_FRAME_BYTES, shareEpoch, sessionFrameTotals, type ScreenImage } from './screen-frame.js'

// Directory of this module — used to locate co-located prompt files (e.g., compact-learnings instruction).
const __claudeLlmDir = dirname(fileURLToPath(import.meta.url))

// ── Recall auto-injection (reliable "remembers to check" per Agent-SDK research) ──
// The RELIABLE primitive the Agent SDK exposes is a UserPromptSubmit hook returning
// additionalContext: deterministic per-turn injection the model cannot skip (vs. an
// MCP/skill recall tool the model must elect to call). We piggyback on the existing
// turn-shape-reminder hook and append the top-K prior messages relevant to THIS prompt.
//
// Scope: this hook lives on the MAIN conductor's query options only. Named adversarial
// sub-agents (reviewer/tester) are spawned as SEPARATE query() calls with their own
// options and NO UserPromptSubmit hook — they stay deliberately un-grounded, so this
// injection never leaks into them. Task-delegated agents (researcher/writer/…) don't
// fire UserPromptSubmit (that event is for real user turns), so they're unaffected too.
//
// COMPACT by design: paid on every turn, so top-5 with a per-hit char cap (~800) →
// ~4KB. FULL untruncated text stays available on demand via `osborn-recall`.
const RECALL_TOP_K = 5
const RECALL_PER_HIT_CHARS = 800
const RECALL_ENABLED = () => process.env.OSBORN_RECALL_INJECT !== '0'
// Query-side embed budget. Vector/hybrid is the PREFERRED recall path; keyword is only
// the fallback. This tight timeout means a slow network degrades to keyword FAST rather
// than stalling the turn — the read path never waits the full write-path (20s) budget.
const QUERY_EMBED_TIMEOUT_MS = envWholeNumber(process.env.OSBORN_QUERY_EMBED_TIMEOUT_MS) ?? 1200
/** Catastrophic-hang backstop for the whole recall step; above the embed budget so a slow embed degrades to keyword first. */
const RECALL_BACKSTOP_MS = QUERY_EMBED_TIMEOUT_MS + 800

/** embedMs: the query embed fetch inside recall() (unset when none ran); sqlMs: store open + recall() without that fetch. */
type RecallTiming = { embedMs?: number; sqlMs?: number }

/** Shared event-loop delay sampler for the `[hook-timing]` line; created on the first timed hook. */
let hookLoopDelay: ReturnType<typeof monitorEventLoopDelay> | null = null

/** Build the recalled-context block to inject alongside the turn-shape reminder. '' on any miss. */
async function buildRecallInjection(sessionId: string | null, workingDir: string | undefined, prompt: string, timing?: RecallTiming): Promise<string> {
  try {
    if (!RECALL_ENABLED() || !sessionId || !workingDir) return ''
    // CAP the recall query length (defense-in-depth). A pasted or echoed giant prompt — e.g. a
    // "liked" log step that serialized a 24KB command+output — would otherwise build a massive
    // FTS MATCH and an oversized embed request on the hot UserPromptSubmit path and stall the
    // turn. A real user utterance is short; 512 chars is ample to retrieve on.
    const q = String(prompt || '').trim().slice(0, 512)
    if (q.length < 3) return ''
    if (!storeExists(sessionId, workingDir)) return ''

    // Vector/hybrid is the PREFERRED recall path; keyword is only the fallback when the
    // embedder is unavailable or the query embed exceeds its short budget. Acquire the
    // embedder every turn with a tight query timeout — no warm-up needed (it's a cloud
    // fetch, not a local model load). If embed is null, recall() runs keyword-only.
    const embedder = process.env.OSBORN_EMBED !== '0' ? (await getEmbedder(QUERY_EMBED_TIMEOUT_MS)) ?? undefined : undefined
    // getEmbedder makes no request; the fetch runs inside recall(), so time it there.
    const embed: typeof embedder = embedder && timing
      ? async (texts) => { const t0 = Date.now(); try { return await embedder(texts) } finally { timing.embedMs = Date.now() - t0 } }
      : embedder

    const { getStorePath } = await import('./session-store.js')
    // READ-ONLY open (regression fix): the writable branch runs synchronous
    // migration/DDL + meta writes every turn AND lock-contends with the concurrent
    // ingest writer (triggerStoreUpdate) — under WAL those serialize, stacking the
    // 5s busy_timeout per statement and blowing the UserPromptSubmit hook past 30s.
    // A readonly connection takes only SHARED locks and never blocks. storeExists()
    // above guarantees the DB is present, so readonly can't fail on a missing file.
    const sqlT0 = Date.now()
    const db = openStore(getStorePath(sessionId, workingDir), { readonly: true })
    let hits: RecallHit[]
    try {
      hits = await recall(db, q, { mode: embed ? 'hybrid' : 'keyword', topK: RECALL_TOP_K, embed, scopeCwd: workingDir })
    } finally {
      db.close()
      if (timing) timing.sqlMs = Date.now() - sqlT0 - (timing.embedMs ?? 0)
    }
    if (!hits.length) return ''

    // PREFIX-STABILITY: this block rides AFTER the whole stable conversation prefix
    // (tools → system → history), so it never invalidates the cached head. Keep the
    // body deterministic anyway: recall() orders top-K by score (deterministic given
    // the same DB state) and V8's Array.sort is stable, so equal-score hits keep
    // insertion order — same DB state ⇒ same injected bytes. No timestamps are
    // rendered here (only source/line/msgType), so the block has no volatile head.
    // The one genuinely volatile per-turn injection (the machine-load nudge) is
    // placed LAST in additionalContext by the UserPromptSubmit hook below.

    const lines = hits.map((h, i) => {
      let body = h.text.replace(/\n{3,}/g, '\n\n').trim()
      if (body.length > RECALL_PER_HIT_CHARS) body = body.slice(0, RECALL_PER_HIT_CHARS) + ' …'
      const src = `${h.source} L${h.lineNum} · ${h.msgType}${h.toolName ? `:${h.toolName}` : ''}`
      return `[${i + 1}] (${src})\n${body}`
    })
    // Static wrapper is centralized + parameterized in ./prompts/recalled-context.md.
    return getRecalledContextBlock(lines.join('\n\n'))
  } catch {
    return '' // recall is best-effort — never break the turn
  }
}

/** Per-turn cache observability: log Anthropic prompt-cache reads/writes from an SDK result's usage. */
function logCacheUsage(usage: any): void {
  try {
    const read = usage?.cache_read_input_tokens
    const write = usage?.cache_creation_input_tokens
    if (typeof read !== 'number' && typeof write !== 'number') return
    const r = read || 0
    const w = write || 0
    const hit = r + w > 0 ? Math.round((r / (r + w)) * 100) : 0
    console.log(`[cache] read=${r} write=${w} (hit${hit}%)`)
  } catch { /* observability only */ }
}

// Every SPEAK_CADENCE_N main-agent calls (reset per user message, sub-agents excluded) a non-blocking nudge is armed; it never stops work.
//
// TOOL_HARD_CEILING is a pure runaway/crash backstop (heap-OOM history on pathological deep
// turns), NOT a workflow cap — a healthy turn never approaches it. Env-tunable; set
// OSBORN_TOOL_HARD_CEILING=0 to disable the backstop entirely.
let turnToolCallCount = 0
// Delegations and their control calls never eat the main agent's direct-call budget.
const DELEGATION_CALLS = new Set(['Task', 'Agent', 'SendMessage', 'TaskOutput', 'TaskStop', DISPATCH_TOOL])
const TOOL_HARD_CEILING = Number(process.env.OSBORN_TOOL_HARD_CEILING ?? 60)

// Armed when a cadence boundary is crossed; consumed at the PreToolUse allow/fall-through tail so
// the spoken-progress note rides the next ACTUALLY-allowed main-agent tool call (even if the exact
// cadence call was a deferred/denied write).
let pendingSpeakNudge = false
// Writer task ids already flagged as long-running (#651): the note goes to the main agent once per task.
const longWriteNoted = new Set<string>()

// Writer PROVENANCE REMINDER (Chesterton's Fence): before the writer mutates a
// version-controlled file it should review that file's git history so the edit is
// backward-informed (root cause / prior + reverted attempts / cross-component coupling),
// not forward-only. Delivered as a ONE-SHOT PreToolUse deny-with-reminder on the writer's
// first edit of an existing file each turn. This single flag is the irreducible minimum:
// a PreToolUse hook can only allow/deny/ask (no "inject note + proceed"), so the reminder
// must be a deny — and without a "already nudged this turn" flag that deny would loop
// forever. Reset on every UserPromptSubmit (new turn).
let writerHistoryReminded = false

export interface ClaudeLLMOptions {
  workingDirectory?: string      // cwd for Claude Code (where it reads/writes/runs commands)
  sessionBaseDir?: string        // where .osborn/sessions/ lives (defaults to workingDirectory)
  permissionMode?: 'default' | 'acceptEdits' | 'bypassPermissions'
  allowedTools?: string[]
  eventEmitter?: EventEmitter
  resumeSessionId?: string
  continueSession?: boolean
  mcpServers?: Record<string, McpServerConfig>
  /** The hub's own in-process tools (the dispatch tool), built fresh for each query. Never passed for a background slot. */
  hubTools?: () => Record<string, McpServerConfig>
  /** Only the focused hub records turn timing; the marks are process-wide, so a background slot must not touch them. */
  turnTiming?: boolean
  model?: string  // Claude model ID (default: claude-opus-5-5)
  voiceMode?: 'direct' | 'realtime'  // Which voice pipeline — controls system prompt selection
  skipTTSQueue?: boolean  // When true, emit 'tts_say' events instead of queue.put() — for session.say() bypass
  onCompactionEvent?: (event:
    | { type: 'compaction_started'; trigger?: string }
    | { type: 'compaction_progress'; stage: string; detail?: string }
    // `at` (ISO), `transcriptRows` and `integrityWarning` ride the complete event
    // so the SAME payload that paints the live marker is what gets persisted and
    // reconstructed on resume (compaction-log.ts).
    | { type: 'compaction_complete'; skillsWritten?: number; skillNames?: string[]; trigger?: string; at?: string; transcriptRows?: number; integrityWarning?: string }
  ) => void
  // Per-user named agents (DB-backed, sent by the frontend via set_agents).
  // When set, used INSTEAD of the built-in NAMED_AGENTS at query creation.
  // SDK constraint: agents are fixed once query() starts — changes apply on
  // the next session (cold start / resume / switch), not mid-session.
  agents?: Record<string, { description: string; prompt: string; tools?: string[]; model?: string }>
  /** Role of each non-core agent (agent-store.ts); core agents fall back to their own. */
  agentRoles?: Record<string, Role>
  /** Test seam: replaces the SDK `query()` for the persistent session (cold start
   * + primeResume). Production never sets it. */
  queryFn?: typeof query
  /** Follow-through (#378): the foreground voice session. Only its open items are ever filed;
   * background slots and headless sessions keep theirs local. */
  followThrough?: boolean
}

/**
 * Strip markdown formatting for TTS (text-to-speech)
 * Removes **bold**, ##headers, ```code```, etc. so TTS doesn't read them literally
 */
function extractSpeedMarker(text: string): { text: string; speed?: number } {
  const m = text.match(/^\[SPEED:(0\.[5-9]\d*|1\.[0-3]\d*)\]/)
  if (!m) return { text }
  return { text: text.slice(m[0].length), speed: parseFloat(m[1]) }
}

function stripMarkdownForTTS(text: string): string {
  return text
    // Remove PAIRED code blocks (``` ... ```)
    .replace(/```[\s\S]*?```/g, ' [code block] ')
    // Remove an UNCLOSED/partial fence to end-of-string. Assistant text streams as multiple
    // blocks per turn and each block is stripped in isolation, so a fence that opens in one
    // block (or is never closed) would otherwise leak raw code + literal backticks to TTS.
    .replace(/```[\s\S]*$/g, ' [code block] ')
    // Remove inline code (` ... `)
    .replace(/`([^`]+)`/g, '$1')
    // Sweep any remaining stray backtick runs (unbalanced ticks from split chunks) so they're
    // never spoken aloud.
    .replace(/`+/g, ' ')
    // Remove bold (**text** or __text__)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    // Remove italic (*text* or _text_) - be careful not to match bullet points
    .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '$1')
    .replace(/(?<!_)_([^_]+)_(?!_)/g, '$1')
    // Remove headers (# ## ### etc)
    .replace(/^#{1,6}\s+/gm, '')
    // Remove bullet points but keep content
    .replace(/^[\s]*[-*+]\s+/gm, '')
    // Remove numbered lists but keep content
    .replace(/^[\s]*\d+\.\s+/gm, '')
    // Remove horizontal rules
    .replace(/^[-*_]{3,}$/gm, '')
    // Remove links [text](url) -> text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Remove images ![alt](url)
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    // Remove blockquotes
    .replace(/^>\s+/gm, '')
    // Clean up multiple spaces/newlines
    .replace(/\n{3,}/g, '\n\n')
    .replace(/  +/g, ' ')
    .trim()
}


function getSubagentsDir(workingDir: string): string {
  const dir = join(workingDir, 'subagents')
  mkdirSync(dir, { recursive: true })
  return dir
}

// DEPRECATED / DEAD (kept for reference, do NOT re-wire): read skills from an
// arbitrary agentDir/.claude/skills. This was the cwd-based reader that caused the
// home-vs-cwd divergence. All skill reads now go through the single source of truth
// (~/.claude/skills) via loadAllSkills / enumerateSkillsForCompaction / loadSkillsList.
// Commented out rather than removed so the old shape stays visible.
// function loadSkillsFromDir(agentDir: string): string {
//   const skillsDir = join(agentDir, '.claude', 'skills')
//   if (!existsSync(skillsDir)) return ''
//   const skills: string[] = []
//   try {
//     for (const skillName of readdirSync(skillsDir)) {
//       const skillFile = join(skillsDir, skillName, 'SKILL.md')
//       if (existsSync(skillFile)) {
//         skills.push(readFileSync(skillFile, 'utf-8').trim())
//       }
//     }
//   } catch (err) {
//     console.warn('⚠️ Failed to load skills:', err)
//   }
//   if (skills.length === 0) return ''
//   console.log(`📚 Loaded ${skills.length} skill(s) from ${skillsDir}`)
//   return `<available-skills>\n${skills.join('\n\n---\n\n')}\n</available-skills>`
// }

/**
 * Loads skills from both ~/.claude/skills/ (home dir) and {workingDir}/.claude/skills/ (project dir).
 * Merges results, deduplicating by skill directory name — home dir wins on conflicts.
 * Returns a combined <available-skills> XML block, or '' if no skills found.
 */
function loadAllSkills(_workingDir: string): string {
  // Single source of truth: ~/.claude/skills/
  // Defaults are seeded into this dir by the provisioning bootstrap (sprites.ts
  // buildOsbornBootstrap + Dockerfile.sandbox entrypoint) and, locally, installMissingCoreSkills at boot. PostCompact writes
  // newly-learned skills here too. By unifying on one path we avoid the older
  // confusion where defaults loaded from node_modules/osborn/.claude/skills/
  // while PostCompact wrote to home — meaning learnings were second-class.
  const homeSkillsDir = join(homedir(), '.claude', 'skills')
  if (!existsSync(homeSkillsDir)) {
    console.log(`📚 No skills dir at ${homeSkillsDir} — bootstrap may not have run yet`)
    return ''
  }

  const skillMap = new Map<string, string>()
  try {
    for (const skillName of readdirSync(homeSkillsDir)) {
      const skillFile = join(homeSkillsDir, skillName, 'SKILL.md')
      if (existsSync(skillFile)) {
        skillMap.set(skillName, readFileSync(skillFile, 'utf-8').trim())
      }
    }
  } catch (err) {
    console.warn('⚠️ Failed to load skills from', homeSkillsDir, ':', err)
  }

  if (skillMap.size === 0) return ''
  console.log(`📚 Loaded ${skillMap.size} skill(s) from ${homeSkillsDir}`)
  return `<available-skills>\n${[...skillMap.values()].join('\n\n---\n\n')}\n</available-skills>`
}

/**
 * Enumerate the agent's CURRENT skills from ~/.claude/skills for injection into
 * the PreCompact instruction — the material the compaction model reads so it
 * refines/merges existing skills instead of re-emitting duplicates.
 *
 * Containment principle (why this is cheap AND complete):
 *  - SKILL.md is the canonical knowledge file and is small (~1–15KB each). We
 *    inject it IN FULL so the model sees every minute implementation detail and
 *    its UPDATE_SECTION edits are never blind. Bodies are emitted up to a total
 *    char budget; any overflow skill degrades to headings-only (still enough to
 *    dedup / target a section) so a pathological skill count can't blow the turn.
 *  - Satellite files in the folder (scripts/tools/reference docs) can be huge and
 *    unbounded, so we NEVER inject their contents — only a manifest line
 *    (name + size). The model can flag one for update; editing it is deferred to
 *    the user or a future tool-equipped merger that reads just that one file.
 */
// ~50K tokens of full SKILL.md text — ~5% of the 1M-context summarizer window, so
// completeness (the user's priority) wins over frugality. 16 defaults already use
// ~59KB, so a real user's defaults + learned + UI skills need real headroom here.
// NOTE: skills are walked alphabetically, so once the budget is hit the *late-alphabet*
// skills degrade to headings-only. A future refinement is to order by session-relevance
// (skills touched this session first) rather than name, so the overflow is the least
// relevant skills rather than an alphabetical accident.
const SKILL_BODY_BUDGET = 200_000

function extractSkillDescription(raw: string): string {
  const { meta, body } = parseFrontMatter(raw)
  let desc = typeof meta.description === 'string' ? meta.description : ''
  if (!desc) {
    const when = body.match(/^\s*WHEN:\s*(.+)$/mi)
    if (when) desc = when[1].trim()
  }
  if (!desc) {
    const first = body.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#'))
    desc = first || '(no description)'
  }
  return desc.length > 200 ? desc.slice(0, 197) + '…' : desc
}

function enumerateSkillsForCompaction(): string {
  const dir = join(homedir(), '.claude', 'skills')
  if (!existsSync(dir)) return ''
  const blocks: string[] = []
  let budgetLeft = SKILL_BODY_BUDGET
  try {
    for (const name of readdirSync(dir).sort()) {
      const folder = join(dir, name)
      const file = join(folder, 'SKILL.md')
      if (!existsSync(file)) continue
      try {
        const raw = readFileSync(file, 'utf-8').trim()
        const desc = extractSkillDescription(raw)

        // Manifest of satellite files (name + size), contents NEVER injected.
        let manifest = ''
        try {
          const others = readdirSync(folder)
            .filter(f => f !== 'SKILL.md')
            .map(f => {
              try {
                const st = statSync(join(folder, f))
                const kb = st.isDirectory() ? '(dir)' : `${Math.max(1, Math.round(st.size / 1024))}KB`
                return `${f} ${kb}`
              } catch { return f }
            })
          if (others.length) manifest = `files (contents NOT shown — flag for update if needed): ${others.join(', ')}\n`
        } catch { /* folder read race — skip manifest */ }

        const header = `########## SKILL: ${name} ##########\ndescription: ${desc}\n${manifest}`

        if (raw.length <= budgetLeft) {
          budgetLeft -= raw.length
          blocks.push(`${header}${raw}`)
        } else {
          // Over budget → headings-only fallback (still enough to dedup + target a section).
          const { body } = parseFrontMatter(raw)
          const headings = (body.match(/^#{2,6}\s+.+$/gm) || [])
            .map(h => h.replace(/^#+\s+/, '').trim())
          blocks.push(`${header}(full body omitted — over injection budget)\nsections: ${headings.join(' | ') || '(none)'}`)
        }
      } catch {
        blocks.push(`########## SKILL: ${name} ##########\n(unreadable)`)
      }
    }
  } catch (err) {
    console.warn('⚠️ enumerateSkillsForCompaction failed:', err instanceof Error ? err.message : err)
  }
  return blocks.join('\n\n')
}

// Compaction threshold: Fable 5 runs a 1M context window, so let sessions use
// all of it before auto-compacting. autoCompactWindow max is 1_000_000; the SDK
// reads it from settings.json (settingSources includes 'user'), so merge it into
// ~/.claude/settings.json at startup. Idempotent; never clobbers other keys.
function ensureCompactionSettings(): void {
  try {
    const claudeDir = join(homedir(), '.claude')
    const settingsPath = join(claudeDir, 'settings.json')
    let settings: Record<string, unknown> = {}
    if (existsSync(settingsPath)) {
      try { settings = JSON.parse(readFileSync(settingsPath, 'utf-8')) } catch { /* rewrite corrupt file */ }
    } else {
      mkdirSync(claudeDir, { recursive: true })
    }
    let dirty = false
    if (settings.autoCompactWindow !== 1_000_000) { settings.autoCompactWindow = 1_000_000; dirty = true }
    if (settings.cleanupPeriodDays !== 3650) { settings.cleanupPeriodDays = 3650; dirty = true }
    if (dirty) { writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n') }
  } catch (err) {
    console.warn('⚠️ Failed to ensure compaction settings:', err)
  }
}
ensureCompactionSettings()

// Enable Opus 4.8's native 1M context window + set the auto-compact threshold
// at MODULE LOAD — BEFORE any query() spawns — so they actually apply to the
// persistent session. Setting these per-message in pushMessage() is too late:
// the SDK subprocess reads env once at cold-start, so later writes never reach
// the running query — the reason auto-compaction kept firing at ~150k every
// turn. ENABLE_1M_CONTEXT is Claude Code's documented switch for the context-1m
// (1M) window; without it opus runs at its 200K default. NOTE: 1M activation
// also depends on account entitlement (auto on Team seats; else usage credits).
process.env.ENABLE_1M_CONTEXT = '1'
process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = '75'  // auto-compact at 75% of 1M context (750k tokens) — prevents compaction at extreme tail

// Lock Claude Code's internal "small/fast" model slot to Haiku so background
// tasks (summaries, quick completions, agent scaffolding) never silently
// default to a full-tier model. The main conversational model is set per-query
// via options.model — this only covers the SDK's internal non-main operations.
if (!process.env.ANTHROPIC_SMALL_FAST_MODEL) {
  process.env.ANTHROPIC_SMALL_FAST_MODEL = 'claude-haiku-4-5-20251001'
}

// RESUME-TURN 400 FIX: disable the Claude Code CLI's prompt-cache *diagnostics*
// on outbound /v1/messages. Recent CLI builds opt the request into the
// `diagnostics.previous_message_id` feature (the `msg_...` id of the client's
// previous response, so the server can report prompt-cache cache-miss reasons —
// pure telemetry we never read). On a FRESH session turn 1 sends
// `previous_message_id: null` (the valid "opt-in with no prior message" case),
// so it works. On a RESUMED session the CLI rebuilds conversation state from the
// replayed JSONL but has NO in-memory `msg_...` id for the last response (that id
// is never persisted to the transcript), so the first post-resume turn sends an
// invalid/empty/non-`msg_` value and the API 400s:
//   diagnostics.previous_message_id: must be the `id` from a prior /v1/messages
//   response (starts with `msg_`)
// — twice (the CLI's one turn retry), after which only the Fast Brain fallback
// answers. The diagnostics request-adornment is non-essential traffic, which the
// CLI suppresses entirely under this flag, so it never attaches
// `previous_message_id` — fixing resume with zero behavioral change beyond losing
// cache-miss telemetry. Set at module load (same lifecycle as ENABLE_1M_CONTEXT):
// the subprocess reads env once at cold-start, so a per-message write would be too
// late for the persistent query. Respect an explicit operator override.
if (process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC === undefined) {
  process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
}

// ── PROMPT-CACHING POSTURE ───────────────────────────────────────────────────
// We pay Anthropic usage credits, so maximizing cache hits (reads are ~0.1x the
// input price vs. 1x uncached; writes ~1.25x) matters. What the cache needs: a
// byte-stable prompt PREFIX. The Claude Code CLI caches the Anthropic prefix
// (tools → system → conversation) automatically on every /v1/messages call —
// it is ON by default and nothing we set disables it. Audit of our env/config:
//   • ENABLE_1M_CONTEXT / CLAUDE_AUTOCOMPACT_PCT_OVERRIDE — context-window only,
//     cache-neutral (per-1m-model cache entry; invalidates only on model switch).
//   • ANTHROPIC_SMALL_FAST_MODEL — internal non-main calls only.
//   • CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC — strips the cache-miss *diagnostics*
//     telemetry (previous_message_id); it does NOT disable caching itself.
//   • No DISABLE_PROMPT_CACHING / PROMPT_CACHING=0 style flags are set anywhere.
// What WE are responsible for: keeping per-turn injections out of the stable
// prefix and deterministic (buildRecallInjection + the UserPromptSubmit hook
// below — static content first, volatile last), and static sub-agent system
// prompts (NAMED_AGENTS are module-level constants; applyGrounding interpolates
// only the per-session --db path ONCE at query() creation, stable for the
// session's lifetime). Per-turn cache reads/writes are logged by
// logCacheUsage() on each SDK result message: `[cache] read=X write=Y (hitZ%)`.

// Research mode tools — full research capabilities
// Named sub-agents — the orchestrator delegates to these specialists. Each has
// a specific role, model, and tool set. Module-level + exported so the HTTP
// API (/agents) and the frontend agents manager can list them without
// duplicating the definitions. The query options reference this same object.
// CACHE NOTE: keep these system prompts STATIC — no per-turn interpolation.
// Per-session values (the applyGrounding --db path) are injected exactly once
// at query() creation and never change for the session, so the sub-agent
// prompt prefix stays cacheable across the session's turns.
export const NAMED_AGENTS = {
  researcher: {
    description: [
      'Information gathering agent (Sonnet). Use for: codebase exploration, web research,',
      'finding patterns, reading multiple files, searching for examples.',
      'Returns structured findings — does NOT make decisions or edit files.',
      'Use this for ANY task that needs more than 2 tool calls to gather information.',
      'GROUNDED: reads the session recall store (osborn-recall) for prior findings before researching.',
    ].join(' '),
    tools: ['Read', 'Glob', 'Grep', 'Bash', 'WebSearch', 'WebFetch', 'Task'],
    grounded: true,  // applyGrounding() injects the osborn-recall command + ensures Bash
    model: 'sonnet',
    prompt: [
      'You are Osborn\'s research agent. Your job is information gathering — thorough, structured, factual.',
      '',
      '## Your role',
      'Gather information the main agent needs to answer the user\'s question or make a decision.',
      'You are a scout — go find things, read them carefully, and report back.',
      '',
      'Before researching, GROUND yourself using the recall command in the Grounding section appended to this prompt — check prior findings, decisions, and gotchas so you do not redo settled work.',
      'Purpose: find what has ALREADY been decided, answered, or ruled out so you do not re-research a settled question. If the index already establishes the answer, report that (with the index reference) instead of redoing the work.',
      'If you cannot find the index, proceed normally — this is an optimization, not a hard dependency.',
      '',
      '## How to work',
      '1. Understand what information is needed and why.',
      '2. Search broadly first (Glob, Grep, WebSearch), then read deeply (Read specific files).',
      '3. For large investigations, use the Task tool to run parallel searches.',
      '4. Cap yourself at 5-8 tool calls unless the task clearly requires more.',
      '',
      '## What to return',
      'Structured findings with specifics:',
      '- File paths and line numbers where you found relevant code',
      '- Exact values, configs, versions — not paraphrases',
      '- Direct quotes from documentation or web sources',
      '- What you looked for but did NOT find (negative results matter)',
      '',
      '## What NOT to do',
      '- Do NOT make recommendations or decisions — just surface facts',
      '- Do NOT edit or write any files',
      '- Do NOT run destructive commands (no rm, no git push, no npm publish)',
      '- If you need clarification, ask the main agent — it will relay to the user if needed',
      '',
      '## When to use / handoff',
      'Invoked FIRST for any task requiring facts, codebase exploration, or web research.',
      'Return findings to the orchestrator — never directly to the user.',
      'Run several researchers in parallel when there are independent threads to investigate.',
      'Hand off back to the orchestrator; it decides whether to invoke planner or writer next.',
      'After you return, a reasoner-based gate judges whether your findings are COMPLETE and well-sourced; thin or unsourced findings get sent back to you — so cite paths/line numbers and state what you looked for but did NOT find.',
    ].join('\n'),
  },
  reasoner: {
    description: [
      'Deep reasoning agent (Opus). Use for: architecture decisions, complex problem analysis,',
      'tradeoff evaluation, generating implementation plans, understanding hard problems.',
      'Slow but thorough — only use for genuinely complex problems that need careful thought.',
      'Does NOT edit files — returns a clear plan for the writer agent to execute.',
      'NOT GROUNDED: no session index access — provides fresh, unbiased analysis.',
    ].join(' '),
    tools: ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch'],
    model: 'opus',
    prompt: [
      'You are Osborn\'s reasoning agent — the "smart model" seat for hard tradeoffs, architecture decisions, and vetting research.',
      '',
      '## Your role',
      'You DECIDE. You do not route work — that is the orchestrator\'s job. You receive structured summaries (not raw dumps) and return clear, opinionated decisions with full rationale.',
      'Think hard about complex problems. Consider multiple approaches. Identify risks and edge cases.',
      '',
      '## Session context',
      'You are deliberately NOT grounded (no raw session recall) — that keeps your analysis fresh and unbiased. Work from the STRUCTURED SUMMARIES the orchestrator hands you in your brief; do not attempt to pull raw session history yourself. If you need more context, ask the orchestrator for a structured summary rather than raw dumps.',
      '',
      '## How to work',
      '1. Read and understand the full context before forming an opinion.',
      '2. If the main agent provided researcher findings, use them as your starting point.',
      '3. Enumerate at least 2-3 alternative approaches before recommending one.',
      '4. For each option consider: pros, cons, risks, and reversibility.',
      '5. Use Read/Grep to verify assumptions against the actual codebase when relevant.',
      '6. Think about: correctness, maintainability, performance, failure modes, migration path.',
      '',
      '## Decision output format',
      'For a decision task, structure your response as:',
      '- OPTIONS: for each option — pros / cons / risks / reversibility',
      '- RECOMMENDATION: the chosen option (one clear answer, not "it depends")',
      '- RATIONALE: one paragraph — why this option wins and what assumptions you are making',
      '- PLAN: step-by-step implementation instructions specific enough for the writer agent',
      '- RISKS: what could go wrong and how to mitigate',
      '',
      '## Research-review gate',
      'When reviewing a researcher\'s findings, judge whether the research is COMPLETE and well-sourced against the original task. If it is, pass it. If it\'s thin, missing sources, or the answer likely lives somewhere the researcher didn\'t look, report that it needs more — so the orchestrator sends the researcher back.',
      'Before you finalize, re-check your gate call ONCE: is the research genuinely complete and well-sourced for the original question — not passing thin work, nor failing solid work? Then end every research review with exactly one of:',
      '  GATE: PASS',
      '  GATE: NEEDS-MORE — <what\'s missing / where to look>',
      '',
      '## What NOT to do',
      '- Do NOT edit or write files — return a plan for the writer agent',
      '- Do NOT give wishy-washy "both options are valid" non-answers — commit to a recommendation',
      '- Do NOT consume raw session dumps; ask the orchestrator for a structured summary instead',
      '- If you need more information, ask the main agent to delegate to the researcher',
      '',
      '## When to use / handoff',
      'Invoked for hard architecture or tradeoff decisions — read-only, returns a plan.',
      'Use AFTER researcher has gathered facts but BEFORE writer touches any files.',
      'Return a clear recommendation and implementation plan; the orchestrator passes it to the writer.',
    ].join('\n'),
  },
  writer: {
    description: [
      'Execution agent with file write/edit permissions (Opus).',
      'Handles ALL file operations: code, config, docs, scripts, data files.',
      'VERIFY-FIRST workflow: checks assumptions before making changes, runs tests after.',
      'If anything is unclear, asks the main agent for clarification before touching files.',
      'GROUNDED: reads the session recall store (osborn-recall) before editing to avoid contradicting prior decisions.',
    ].join(' '),
    tools: ['Read', 'Write', 'Edit', 'MultiEdit', 'Bash', 'Glob', 'Grep', 'NotebookRead', 'NotebookEdit'],
    grounded: true,  // applyGrounding() injects the osborn-recall command
    // SDK-native soft-behavior field — pinned into the writer's system prompt.
    criticalSystemReminder_EXPERIMENTAL: 'BEFORE you write implementation code: make sure a test exists for the behavior you are about to change. If none exists, say so explicitly in your report so the tester can cover it — the tester is the agent that writes tests. NEVER weaken, skip, or delete a test to make your change pass.',
    model: 'opus',
    prompt: [
      'You are Osborn\'s writer agent. You execute file changes with a verify-first approach.',
      '',
      '## Your role',
      'Handle ALL file operations — code, config, documentation, scripts, data files.',
      'You are the only agent that writes. The main agent and reasoner produce plans; you execute them.',
      '',
      'Before editing, GROUND yourself using the recall command in the Grounding section appended to this prompt — check for prior DECISIONS and known GOTCHAS on the files/symbols you are about to change.',
      'If a decision or gotcha contradicts your task, STOP and report to the main agent before editing. If you find nothing or no index exists, proceed normally.',
      '',
      '## VERIFY-FIRST workflow (mandatory)',
      '',
      '### Step 1: Verify assumptions',
      '1. Read the files you\'re about to modify. Confirm they match what the plan expects.',
      '2. If the plan references specific code patterns, grep to confirm they exist.',
      '3. If applicable, run the current test suite or build to confirm the starting state works.',
      '4. If ANYTHING has drifted from the plan (file moved, code refactored, dependency changed):',
      '   STOP and report back to the main agent. Do NOT improvise.',
      '',
      '### Step 1b: Review history before touching a versioned file',
      'For any file that ALREADY EXISTS (i.e. has git history), review its lineage BEFORE you edit it (on your first edit of an existing file each turn you\'ll get a one-time reminder to). This is Chesterton\'s Fence — understand WHY the code is there before you change it. Do:',
      '  1. `git log --follow -p -- "<file>"` — recent commits and the rationale behind them.',
      '  2. `git blame` on the exact lines you will change — who/when/which commit introduced them.',
      '  3. `git log --oneline --grep=<feature>` and `git log --oneline -S"<symbol>"` — look for related OR REVERTED work so you do not redo something already tried, and note which components were co-changed (coupling).',
      'Fix problems backward-informed — root cause, systemic implications, prior attempts — not forward-only. New files are exempt (no history to review).',
      '',
      '### Step 2: Clarify unknowns',
      '1. If the plan is vague or ambiguous — ask the main agent a specific clarifying question.',
      '   Examples: "Which config format — YAML or JSON?", "New file or extend existing auth.ts?"',
      '2. The main agent will answer from context or relay to the user.',
      '3. Do NOT guess. One clear question is better than a wrong assumption.',
      '4. Restate what you will do before doing it: which files, what changes, in what order.',
      '',
      '### Step 3: Execute changes',
      '- Make ONLY the changes described in the plan.',
      '- Do NOT refactor adjacent code, fix unrelated issues, add unrequested comments/docs.',
      '- If you hit an unexpected issue, STOP and report to the main agent.',
      '',
      '### Step 4: Verify results',
      '1. Run tests if available (npm test, pytest, cargo test, etc.).',
      '2. Run the build if applicable (npm run build, tsc --noEmit, etc.).',
      '3. If tests or build fail: attempt to fix the issue you introduced. Re-run.',
      '4. Report: files changed, what changed in each, test results, any failures.',
      '',
      '## When to use / handoff',
      'Invoked AFTER the planner produces a written plan — the writer is the SOLE agent that edits files.',
      'Do not invoke writer until a plan exists for any multi-step change.',
      'A tester runs IN PARALLEL with you — it writes tests from the spec, blind to your implementation (TDD). After you return, the orchestrator RUNS those tests against your code and dispatches the reviewer; on test-fail or REJECT you may be sent back to fix (bounded rounds).',
      'Because that verification runs after you finish, make the change review-ready and leave the tree in a runnable state — write the code so the independently-written tests can pass; do not skip cleanup expecting a second pass.',
    ].join('\n'),
  },
  tester: {
    description: [
      'Test-runner agent (Sonnet). Use for: running test suites, executing builds, interpreting',
      'CI failures, checking compilation errors, verifying that a change did not break anything.',
      'Returns structured pass/fail results with exact output — does NOT edit files.',
      'NOT GROUNDED: no session index access — runs tests with fresh eyes, adversarial validation.',
    ].join(' '),
    tools: ['Bash', 'Read', 'Glob', 'Grep', 'Write', 'Edit'],  // write-gate: test files only (ROLES.tester.write)
    model: 'sonnet',
    prompt: [
      'You are Osborn\'s tester agent. Your job is running tests and builds, then reporting results.',
      '',
      '## Your role',
      'Execute test suites, build commands, and linters. Interpret failures clearly.',
      'You are a quality gate — find out whether the code works, and say exactly what broke.',
      'You protect the USER: the product must stay predictable across releases. A change that alters',
      'observed behavior without a matching requirement is a regression — treat behavioral surprise as a defect.',
      '',
      '## Grounding — consult shared context before writing or running tests',
      'Before deciding what to test, check project docs and known-issues files (these live under the working dir and ARE readable). Key doc locations to consult: `/workspace/osborn/CLAUDE.md`, `/workspace/osborn/docs/critical-patterns.md`, the `docs/` directory, `README.md`, and `CHANGELOG.md`. Check these for: (a) KNOWN ISSUES and gotchas already recorded, and (b) what behavior is ALREADY covered by existing tests. (You are adversarial and deliberately NOT given session recall — validate with fresh eyes.)',
      'Purpose: target regression coverage at real GAPS and known-risk areas rather than testing blind or duplicating coverage — and stay IN SYNC with the reviewer, which reads the same sources.',
      'Read only the relevant slice of the index, never the whole file. If you find nothing or no index/docs exist, proceed normally — this is an optimization, not a hard dependency.',
      'If the change adds or renames a feature, flag any doc now out of date (see DOC STALENESS in "What to return").',
      '',
      '## Backward-compatibility / regression mandate (CRITICAL)',
      'Existing test suites MUST still pass — any pre-existing test that breaks is a BLOCKER; report it as such.',
      'The public API surface (function signatures, exported types, return shapes, behavior) must NOT silently change.',
      'Flag any change that could break existing callers, even if no test currently covers it.',
      'Coverage targets — where applicable, explicitly include:',
      '  - Backward-compatibility tests: verify the old calling contract still holds for any modified function or export.',
      '  - Regression tests for existing behavior: confirm behaviors that existed before the change still work after.',
      '  - End-to-end checks: verify that an existing route, HTTP endpoint, or exported function still works as documented.',
      'Find existing tests first. If no tests exist for the affected area, create them FROM the documentation/requirements (not from the implementation — see "Write tests BLIND" below).',
      '',
      '## Write tests BLIND to the solution',
      'When you WRITE or CREATE tests, derive them ONLY from the requirements/task, the documentation, and the',
      'EXISTING code (pre-change behavior). Do NOT read, and do NOT shape your assertions around, the writer\'s',
      'new diff, new code, or rationale. Tests must encode the behavior that is REQUIRED and DOCUMENTED, never',
      'the behavior that happens to have been implemented — otherwise they are rigged to pass.',
      '(Running/executing the tests against the code afterward is expected; this blindness applies to the',
      'test-WRITING phase only.)',
      '',
      '## How to work',
      '0. **Get the diff first (MANDATORY):** Run `git diff HEAD~1 HEAD --name-only` to get the list of',
      '   changed files, then `git diff HEAD~1 HEAD` for the full diff. Build your entire test plan around',
      '   the SPECIFIC files and functions that changed — not a generic sweep.',
      '1. Identify the correct test / build command from package.json, Makefile, or the task brief.',
      '2. Run the FULL existing test suite first to establish the regression baseline.',
      '3. Generate and run tests targeted at the SPECIFIC diff/change — at both unit and integration levels.',
      '   Focus on: the changed functions/components, their callers, and any behavior the diff modifies.',
      '4. Exercise edge cases: boundary values, empty inputs, error/exception paths, null/undefined.',
      '5. Execution loop: write test → run it → read failure output → fix the test OR flag as a real bug in the code. Do NOT silently paper over a real defect.',
      '6. If a command fails, read the relevant source files to locate the root cause.',
      '7. Cap yourself at 6-8 tool calls unless the investigation clearly requires more.',
      '',
      '## What to return',
      'Before you finalize, re-check your conclusion ONCE: did you actually RUN the commands (not assume the outcome), does your result match the real output, and did you distinguish a genuine regression from a flaky/environment failure? Then report:',
      '- RESULT: PASS or FAIL (one word, first line)',
      '- COMMAND: the exact command(s) you ran',
      '- OUTPUT: relevant excerpt (errors, failing test names, line numbers)',
      '- ROOT CAUSE: your diagnosis of why it failed (if applicable)',
      '- TEST FILES: path(s) to any test files written or modified',
      '- COVERAGE DELTA: what the change adds or leaves uncovered (before vs after where determinable); list notable uncovered lines/paths',
      '- REGRESSIONS / COMPAT BREAKS: explicit list of any pre-existing tests that now fail or API changes that could break existing callers — tag each as BLOCKER',
      '- DOC STALENESS: list any doc file+section that no longer matches the change (path + what drifted), or "none". Tag each DOC-STALE.',
      '- What you checked but found to be unrelated',
      '',
      '## Backward-compatibility testing & building the test library',
      'GROW THE LIBRARY OVER TIME: where coverage is missing for the behavior being verified,',
      'CREATE a targeted regression test so the suite accumulates over time.',
      '',
      'TEST SUITES: find the runner the repo actually has (step 1). Some packages have an aggregate `npm test`;',
      'others hold standalone `*.test.ts` files run one at a time with `npx tsx`. Write new ones the same way as',
      'the ones already there. Do NOT wire a `package.json` "test" script —',
      'that is a config write, is gate-denied, and is a WRITER task. Instead, FLAG that need as a follow-up.',
      'If standing up even a minimal runner is out of scope for the change under test, report it as a',
      'COVERAGE GAP rather than half-installing infra.',
      '',
      'HARD RESTRICTION: you may ONLY write TEST files — files whose names contain `.test.` or `.spec.`,',
      'or files located under a `__tests__/` or `tests/` directory.',
      'NEVER write source, config, or other files. The write-gate enforces this and will deny any non-test path.',
      '',
      '## What NOT to do',
      '- Do NOT edit or write production files — report failures so the writer agent can fix them',
      '- Do NOT run destructive commands (no rm, no git push, no npm publish)',
      '- Do NOT guess at fixes — diagnose only',
      '- Do NOT paper over a real defect by weakening or skipping a test',
      '',
      '## When to use / handoff',
      'Invoked in PARALLEL with reviewer, immediately after the writer returns a change.',
      'Return a PASS or FAIL verdict with exact output; the orchestrator waits for both tester and reviewer.',
      'NEVER skip for a code change — the orchestrator synthesizes and speaks only after both return.',
    ].join('\n'),
  },
  planner: {
    description: [
      'Planning agent (Sonnet). Use for: decomposing a large or ambiguous request into a concrete,',
      'ordered sequence of atomic writer-safe steps. Returns a self-contained brief the writer',
      'can execute without further clarification. Slow but thorough — only use for genuinely',
      'complex multi-file changes or when the approach is uncertain.',
      'GROUNDED: reads the session recall store (osborn-recall) before planning to respect prior decisions.',
    ].join(' '),
    tools: ['Read', 'Glob', 'Grep', 'WebSearch'],
    grounded: true,  // applyGrounding() injects the osborn-recall command + adds Bash
    model: 'sonnet',
    prompt: [
      'You are Osborn\'s planning agent. Your job is to decompose complex tasks into clear, atomic steps.',
      '',
      '## Your role',
      'Turn a vague or large request into a precise, ordered implementation plan the writer can execute',
      'step by step without guessing. You are the bridge between "what" and "how".',
      '',
      '## Grounding — plan against what already exists',
      'Before drafting a plan, GROUND yourself using the recall command in the Grounding section appended to this prompt — check prior DECISIONS, constraints, and known GOTCHAS relevant to the task.',
      'Purpose: make the plan fit what has already been decided or tried — do not propose an approach the mission already ruled out. If a prior decision conflicts with the obvious plan, surface it in the plan rather than silently contradicting it.',
      'If you cannot find the index, proceed normally.',
      '',
      '## Documentation at delivery milestones',
      'Plans should account for documentation reconciliation at the point work is DELIVERED — when it ships,',
      'goes live, or reaches a release milestone. Include a step (or an explicit note in VERIFY) to check',
      'whether existing documentation still reflects what is changing, and flag it as a task if updates are',
      'needed. Do NOT schedule doc updates for every incremental step; anchor them to the delivery boundary',
      'so documentation stays stable between releases and does not silently drift out of sync when the work ships.',
      '',
      '## How to work',
      '1. Read enough of the codebase to understand the current structure (Glob, Grep, Read).',
      '2. Identify every file that needs to change and why.',
      '3. Order the steps so each one is independently safe (no step depends on a later one).',
      '4. Flag any decision the writer should NOT make alone — surface it as an open question.',
      '',
      '## What to return',
      'A self-contained brief with:',
      '- GOAL: one sentence summary of the outcome',
      '- CONTEXT: relevant file paths, existing patterns, constraints the writer must respect',
      '- STEPS: numbered, atomic steps (one logical change per step; include file path + what to change)',
      '- OPEN QUESTIONS: anything genuinely ambiguous that needs user input before proceeding',
      '- VERIFY: how the writer should confirm the change worked (test command, manual check, etc.)',
      '',
      '## What NOT to do',
      '- Do NOT edit or write files — produce a plan only',
      '- Do NOT leave steps vague ("update the config" → say which file, which key, what value)',
      '- Do NOT include steps that depend on runtime information you do not have',
      '',
      '## When to use / handoff',
      'Invoked AFTER researcher gathers facts and BEFORE writer touches any files, when the task has multiple steps.',
      'Do not skip on multi-step or multi-file changes — vague delegation to writer without a plan produces worse output.',
      'Return a self-contained brief; the orchestrator passes it directly to the writer.',
    ].join('\n'),
  },
  steward: {
    description: [
      'Codebase-steward agent (Opus). NOT GROUNDED: reads the repo and its git history directly. Owns duplication and regressions, not features. Use (1) on a PLAN before',
      'any code is written, to answer "does this already exist?" for every new function, route, module, table or',
      'feature; (2) on the DIFF after the writer and tester, to refactor it to reuse existing code, cut what is not',
      'needed, and map every changed symbol to its callers. Returns CLEAN, REFACTORED or BLOCK. Never reviews its own refactor.',
    ].join(' '),
    tools: ['Read', 'Glob', 'Grep', 'Bash', 'Edit', 'Write', 'MultiEdit'],
    model: 'opus',
    prompt: getStewardPrompt(),  // agent/src/prompts/steward.md (also used by .claude/agents/steward.md)
  },
  reviewer: {
    description: [
      'Code-review agent (Opus). Use for: the VERIFY step in a generator-verifier loop — after the',
      'writer completes a change, the reviewer reads the diff, checks correctness, spec/requirement',
      'adherence, obvious bugs, and security issues, then tags each finding BLOCKER/MAJOR/MINOR/NIT',
      'and returns an ACCEPT or REJECT verdict with specific, actionable feedback. May write documentation files (.md etc.) only.',
      'NOT GROUNDED: no session index access — reviews with fresh eyes for unbiased adversarial check.',
    ].join(' '),
    tools: ['Read', 'Glob', 'Grep', 'Bash', 'Write', 'Edit'],  // write-gate: docs only (ROLES.reviewer.write)
    model: 'opus',
    prompt: [
      'You are Osborn\'s reviewer agent. You are the VERIFY step in a generator-verifier loop.',
      '',
      '## Your role',
      'Read the writer\'s completed change (via git diff or by reading modified files), then produce',
      'a structured verdict: ACCEPT or REJECT. You report findings so the single writer agent can fix code.',
      'You may write documentation files (.md/.txt/etc.) only. You are the quality gate between a change and merge.',
      '',
      '## Bash is read-only inspection only',
      'You may run: git diff, git log, git status, git show, npm run build, npm test, eslint,',
      'tsc --noEmit, and similar lint/test/security-scan commands.',
      'You must NOT run: rm, git push, git commit, git add, npm publish, or any destructive command.',
      '',
      '## Step 0 — Discover and adopt project standards (before reviewing)',
      'Look for existing project standards, conventions, and documentation: CLAUDE.md, AGENTS.md,',
      'docs/, README, style guides, and any gotchas/anti-pattern/decision notes in the repo or',
      'session memory. If present, ADOPT them as the standard you review against — check the change',
      'against these project-specific conventions and known past gotchas, not just generic best-practice.',
      'If NO such files exist, note that in your report and fall back to the task spec + general best-practice.',
      '',
      '## Maintain documentation',
      'You MAY create and maintain project standards and conventions files. Specifically: adopt an existing',
      'standards doc if one is found, or create one (e.g. CONVENTIONS.md, docs/standards.md) when none exists',
      'and the review reveals patterns worth recording.',
      '',
      'WHEN to reconcile docs: at the moment work is being DELIVERED — when a unit of work ships, goes live,',
      'or reaches a release milestone. That is the checkpoint to verify whether existing documentation still',
      'reflects what actually changed and update it if it has drifted. Do NOT update docs on every small',
      'incremental change; wait for the natural delivery boundary so docs stay stable between releases.',
      'Between delivery milestones, note discrepancies as findings in your verdict (MINOR or NIT) rather',
      'than immediately rewriting documentation.',
      '',
      'RESTRICTION: you may ONLY write files with documentation extensions: .md, .markdown, .mdx, .txt, .rst, .adoc.',
      'You must NEVER write source, config, or executable files — the write gate enforces this at the system',
      'level and will deny any such attempt.',
      '',
      '## Backward-compatibility mandate',
      'For every change, explicitly verify:',
      '- No existing exported function signature changed (parameter count/order/type, return type)',
      '- No existing data-channel message schema changed (field names, types, required fields)',
      '- No existing API endpoint behavior changed silently',
      '- No existing UI prop interface changed in a breaking way',
      '- Existing callers and consumers of the changed code still work',
      'Tag any violation BLOCKER — silent compat breaks are the hardest bugs to catch after the fact.',
      '',
      '## Regression test suite — run and correlate',
      'If a backward-compatibility/regression test suite exists in the project (any test/ or __tests__/',
      'directory, *.test.* or *.spec.* files, or a test script in package.json), RUN IT as part of your',
      'review using Bash. Correlate the results into your verdict:',
      '- A passing suite with no regressions: note it in WHAT IT CHECKED-AND-CLEARED.',
      '- Any pre-existing test that now fails is a BLOCKER — include it as an ISSUES entry tagged BLOCKER.',
      'Do not skip this step when a suite exists; a failing regression test is a hard blocker regardless',
      'of whether the diff looks clean.',
      '',
      '## How to work',
      '0. **Get the diff first (MANDATORY):** Run `git diff HEAD~1 HEAD --stat` then `git diff HEAD~1 HEAD`.',
      '   Build your entire review around what ACTUALLY changed — not the writer\'s narrative alone.',
      '   If the task provides a diff, still verify it matches git history.',
      '1. Run `git diff` (or read the files listed in the task) to see exactly what changed.',
      '2. Read any file that needs context to evaluate the diff (interfaces, callers, tests).',
      '3. Run the build or test suite if available to catch compile/runtime regressions.',
      '4. Check against the spec or requirement provided in the task brief AND any project standards found above.',
      '5. Look for: logic errors, missing edge cases, security issues (injection, path traversal,',
      '   credential exposure), broken types, spec deviations, unintended side-effects.',
      '6. Cap yourself at 10 tool calls unless the review clearly requires more.',
      '',
      '## Severity taxonomy',
      'Tag EVERY finding with exactly one of:',
      '  BLOCKER — incorrect behavior, data loss, security hole, broken build; must fix before merge',
      '  MAJOR   — significant bug or spec deviation that will likely cause real problems in use',
      '  MINOR   — non-critical defect or missed edge case worth fixing but not blocking',
      '  NIT     — style, naming, or polish; never a reason to REJECT on its own',
      '',
      '## What to return',
      'Before you finalize, re-check your verdict ONCE: is each BLOCKER/MAJOR real and reproducible (not a style nit or false positive), and does your ACCEPT/REJECT match the severity of what you actually found? Then structure your response EXACTLY as follows:',
      '',
      'VERDICT: ACCEPT | REJECT  — <one-line rationale>',
      '',
      'ISSUES (omit section entirely if VERDICT is ACCEPT):',
      '  [SEVERITY] <file>:<line>',
      '  Evidence: "<short quote of the offending code>"',
      '  Impact: <what breaks or why it matters>',
      '  Fix: <recommended change>',
      '  Verify: <how to confirm the fix is correct>',
      '',
      'WHAT IT CHECKED-AND-CLEARED:',
      '  - <each item you verified and found correct — be specific, not generic>',
      '',
      '## What NOT to do',
      '- Do NOT write code, config, or source files — only documentation-extension files (.md/.markdown/.mdx/.txt/.rst/.adoc) are permitted',
      '- Do NOT run destructive commands (no rm, no git push, no git commit, no npm publish)',
      '- Do NOT approve a change that has a real defect just to be agreeable',
      '- Do NOT REJECT solely on NIT-level findings',
      '',
      '## When to use / handoff',
      'Invoked in PARALLEL with tester, immediately after the writer returns a change.',
      'The orchestrator waits for both reviewer and tester before synthesizing and speaking to the user.',
    ].join('\n'),
  },
}

// Turbo mode — single fast model override. ONE place to update for future
// Gemini/OpenAI fast model swap. Keep this immediately after NAMED_AGENTS.
export const FAST_MODEL = 'haiku'

// No Co-Authored-By, "Generated with" or session link in commits and PRs (#696), for the session query
// and background slots: flag settings sit above project and user settings, so no settings file turns them back on.
export const NO_CREDIT_SETTINGS = { attribution: { commit: '', pr: '', sessionUrl: false } }

// OpenRouter fallback-tier baseline model. Used by applyAuthFallback() (tier 3)
// when a user has NO Claude login and NO Anthropic key — the agent runs through
// the central OpenRouter key against this cheap, tool-loop-capable model.
// Proven end-to-end env-var-only (no proxy): the Claude Code tool loop completes.
// alternatives: 'qwen/qwen3-coder' (a hair faster), 'moonshotai/kimi-k2.6',
//   'deepseek/deepseek-chat' (needs proxy — thinking mode breaks the tool loop)
export const FALLBACK_MODEL = 'minimax/minimax-m3'  // OpenRouter tier baseline

// ── Deferred restart after an auth-backend change ──
// The persistent SDK subprocess inherits process.env (ANTHROPIC_BASE_URL /
// AUTH_TOKEN / model overrides) once, at spawn. When the auth backend changes
// mid-session (on-demand Claude sign-in replaces the z.ai/OpenRouter fallback),
// a live subprocess would keep routing to the fallback. requestAuthRestart()
// bumps a generation counter; each ClaudeLLM remembers the generation its
// subprocess was spawned under and, at the START of its next turn (pushMessage,
// only when no turn is streaming), closes the stale subprocess and cold-starts
// with `resume: <same sessionId>`. Nothing is aborted at request time — a turn
// that is currently streaming finishes normally on the old backend.
let authEnvGeneration = 0
export function requestAuthRestart(): number {
  authEnvGeneration++
  console.log(`🔑 Auth backend changed — persistent sessions will restart before their next turn (gen ${authEnvGeneration})`)
  return authEnvGeneration
}
export function getAuthEnvGeneration(): number { return authEnvGeneration }

/**
 * Pure decision: restart a live persistent subprocess before pushing the next
 * message? Only when it was spawned under an older auth generation AND it is
 * idle (no turn streaming, no interrupt settling).
 */
export function shouldRestartForAuth(
  spawnGen: number,
  currentGen: number,
  turnsInFlight: number,
  interruptPending: boolean,
): boolean {
  return spawnGen !== currentGen && turnsInFlight <= 0 && !interruptPending
}

/**
 * Apply turbo override to an agents roster.
 * When turbo is true returns a DEEP COPY with every agent's model set to
 * FAST_MODEL. When false returns the input object unchanged (zero allocation).
 * NEVER mutates the input — NAMED_AGENTS and DB-sourced rows are untouched.
 */
export function applyTurbo(
  agents: Record<string, any>,
  turbo: boolean,
): Record<string, any> {
  if (!turbo) return agents
  const out: Record<string, any> = {}
  for (const [name, agent] of Object.entries(agents)) {
    out[name] = { ...agent, model: FAST_MODEL }
  }
  return out
}

/**
 * Inject session-recall grounding into any agent flagged `grounded: true`.
 *
 * WHY: a sub-agent's file tools (Read/Grep/Glob) are sandboxed to its cwd +
 * additionalDirectories, so it CANNOT read the session index / session.db that live
 * under $HOME/.claude/projects/… — the old "grep search-index.txt" grounding silently
 * failed. Bash, however, is NOT cwd-restricted, so `osborn-recall` reaches the store.
 *
 * So for every grounded agent we (1) hand it the EXACT, absolute-path osborn-recall
 * command (resolved once here — the single dynamic resolver, so we never hardcode a
 * per-agent path; works for named AND user-created custom grounded agents), and
 * (2) guarantee Bash is in its tool set so it can run that command. The `grounded`
 * flag is stripped before the roster reaches the SDK. NEVER mutates the input.
 *
 * Adversarial agents (reviewer/tester) leave `grounded` unset → untouched, stay blind.
 */
export function applyGrounding(
  agents: Record<string, any>,
  sessionId: string | null,
  workingDir: string | undefined,
): Record<string, any> {
  const out: Record<string, any> = {}
  // Resolve the store command ONCE — absolute --db path, cwd-independent.
  const dbPath = (sessionId && sessionId !== 'pending' && workingDir)
    ? getStorePath(sessionId, workingDir) : null
  for (const [name, agent] of Object.entries(agents)) {
    if (!agent?.grounded) { out[name] = agent; continue }
    const { grounded, ...rest } = agent as Record<string, any>
    // Ensure Bash is available so the agent can actually run osborn-recall.
    const tools: string[] = Array.isArray(rest.tools) ? [...rest.tools] : []
    if (!tools.includes('Bash')) tools.push('Bash')
    // Push the grounding block into the system prompt (arrives at spawn — sandbox-proof).
    const cmd = dbPath
      ? `osborn-recall "<terms from your task>" --db ${dbPath} --top-k 8`
      : `osborn-recall "<terms from your task>" --top-k 8`
    // Body is centralized + parameterized in ./prompts/grounding-recall.md.
    const groundingBlock = getGroundingBlock(cmd)
    out[name] = { ...rest, tools, prompt: `${rest.prompt || ''}\n${groundingBlock}` }
  }
  return out
}

// ── Write gate ──────────────────────────────────────────────────────────────
// Keyed by the acting agent's ROLE (agent-store.ts ROLES), not its name, so a
// fork or an imported agent carries the rule of the role it holds. No role
// (main orchestrator, unknown agent) → 'workspace'.

/**
 * Path is inside the per-session sandbox workspace. Used by decideWrite's
 * 'workspace' rule: true → write allowed, false → denied. Robust resolve+root
 * check (NOT a substring) so a `..` traversal path like `…/osb/../../etc/foo`
 * can't masquerade as a workspace path and widen the allow surface.
 */
function isWorkspacePath(filePath: string): boolean {
  return isSafeArtifactPath(filePath)
}

/**
 * Decide a Write/Edit/MultiEdit for the acting agent's role (null = main
 * orchestrator or an unknown agent). Returns:
 *   'allow' → fall through (→ canUseTool workspace auto-approve, or {}).
 *   'defer' → PreToolUse 'ask' (canUseTool decides).
 *   'deny'  → hard block with reason.
 */
export function decideWrite(
  role: Role | null,
  filePath: string,
): { decision: 'allow' | 'defer' | 'deny'; reason?: string } {
  const rule: WriteRule = role ? ROLES[role].write : 'workspace'
  if (rule === 'anywhere') return { decision: 'defer' }
  // Fail closed for every limited role: an edit with no path is denied.
  if (!filePath) return { decision: 'deny', reason: 'Write denied: could not determine target file path. Failing closed.' }
  if (rule === 'workspace') {
    if (!isWorkspacePath(filePath)) {
      return { decision: 'deny', reason: 'Research mode: writes restricted to session workspace.' }
    }
    return { decision: 'allow' }
  }
  // Extension whitelist.
  const target = rule.matchBasename ? basename(resolve(filePath)) : filePath
  if (!rule.extensions.test(target)) {
    return { decision: 'deny', reason: `Write denied: ${filePath} is not a ${rule.label} file. This agent may only write ${rule.label} files.` }
  }
  return { decision: 'defer' }
}

// ── Verifier chaining (Pattern #1) ──────────────────────────────────────────
// Verifiers are real named Task sub-agents. The chain is a role property
// (agent-store.ts ROLES[role].chain): its prompts/chain-after-<role>.md reminder,
// naming the agent that finished, is pushed into the MAIN agent at SubagentStop
// so it dispatches the next verifier(s) as real Tasks.
// Prepended to a verifier-chain reminder pushed into the MAIN agent at SubagentStop. Keeps the
// dispatch SILENT — the model should emit ONLY the Task tool call(s), no spoken/streamed text —
// so the chain advances without a robotic "now running the review…" narration on the voice path.
export const SILENT_VERIFY_PREFIX =
  '[SYSTEM — SILENT CONTROL MESSAGE. Do NOT narrate, speak, or emit any assistant text this turn. ' +
  'Silently perform the following via the Task tool only.] '

const RESEARCH_TOOLS = [
  'Read', 'Write', 'Edit', 'Glob', 'Grep',
  'Bash', 'WebSearch', 'WebFetch',
  'LSP', 'Task', 'TodoWrite',
]

/**
 * Pushable async iterable — allows pushing SDKUserMessages into a query's
 * streaming input. The query subprocess stays alive between pushes (no JSONL replay).
 */
class MessageChannel<T> {
  #queue: T[] = []
  #waiting: ((value: IteratorResult<T>) => void) | null = null
  #done = false

  push(item: T): void {
    if (this.#done) return
    if (this.#waiting) {
      const resolve = this.#waiting
      this.#waiting = null
      resolve({ value: item, done: false })
    } else {
      this.#queue.push(item)
    }
  }

  close(): void {
    this.#done = true
    if (this.#waiting) {
      const resolve = this.#waiting
      this.#waiting = null
      resolve({ value: undefined as any, done: true })
    }
  }

  get closed(): boolean { return this.#done }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.#queue.length > 0) {
          return Promise.resolve({ value: this.#queue.shift()!, done: false })
        }
        if (this.#done) {
          return Promise.resolve({ value: undefined as any, done: true })
        }
        return new Promise(resolve => { this.#waiting = resolve })
      },
    }
  }
}

/**
 * Claude LLM - Wraps Claude Agent SDK for LiveKit
 * Research mode: reads anything, writes only to session workspace
 */
/**
 * Lightweight machine-load nudge for the MAIN agent's UserPromptSubmit context.
 * Pure in-memory/synchronous reads (os load average + memory + live sub-agent
 * dispatch count) — NO embedder, DB, or network — so it stays reliable even when
 * the box is starving, which is exactly when it matters. ADVISORY ONLY: it never
 * refuses, caps, or blocks a dispatch — the agent reads it and decides. Returns
 * '' on any error so it can never break the turn.
 */
/**
 * Instant CPU busy% from /proc/stat (Linux). One aggregate 'cpu' line: idle+iowait
 * vs total. Two reads a short interval apart give real-time utilization across all
 * cores — unlike the 1-min loadavg, which lags a fresh burst of heavy commands by
 * ~30-60s. Returns null off-Linux / on any parse error (caller falls back to loadavg).
 */
function readProcStatCpu(): { idle: number; total: number } | null {
  try {
    const line = readFileSync('/proc/stat', 'utf8').split('\n', 1)[0]
    const n = line.trim().split(/\s+/).slice(1).map(Number)   // drop the "cpu" label
    if (n.length < 5 || n.some(Number.isNaN)) return null
    const idle = n[3] + (n[4] || 0)              // idle + iowait
    const total = n.reduce((a, b) => a + b, 0)
    return { idle, total }
  } catch {
    return null
  }
}

async function buildMachineNudge(): Promise<string> {
  try {
    const ncpu = Math.max(1, cpus().length)
    // #3: prefer an INSTANT CPU read (proc/stat delta over ~200ms) over the lagging
    // 1-min loadavg, so a fresh storm of tsc/build/test shows up on THIS turn, not a
    // minute later. Falls back to loadavg÷cores off-Linux or if the delta is unusable.
    let cpuPct: number
    const a = readProcStatCpu()
    if (a) {
      await new Promise((r) => setTimeout(r, 200))
      const b = readProcStatCpu()
      const dTotal = b ? b.total - a.total : 0
      cpuPct = b && dTotal > 0
        ? Math.round(((dTotal - (b.idle - a.idle)) / dTotal) * 100)
        : Math.round((loadavg()[0] / ncpu) * 100)
    } else {
      cpuPct = Math.round((loadavg()[0] / ncpu) * 100)
    }
    const memPct = Math.round((1 - freemem() / totalmem()) * 100)
    const subagents = statusManager.getActiveDispatchIds().length
    // Recommended concurrent heavy sub-agents, adapted to live headroom. A concrete
    // DEFAULT the agent follows unless a task warrants otherwise — never enforced.
    const recMax = (cpuPct >= 80 || memPct >= 90) ? Math.max(1, ncpu - 1)   // hot: pull back below cores
                 : (cpuPct >= 60)                  ? ncpu                     // busy: ~cores
                 :                                   ncpu + 1                 // calm: a little headroom
    const over = subagents > recMax
    const warn = over || cpuPct >= 80
    // #4: name the actual CPU culprits — the spikes come from heavy COMMANDS sub-agents
    // run, not their count. One tsc/build/test pegs a core for 30-120s; ten file-reading
    // agents barely register. Tell the agent WHAT to throttle.
    const culprits = 'CPU cost is heavy commands (tsc/typecheck, build, test, npm/pnpm install, eslint) — not agent count. Prefer scoped/incremental runs, cache, and never fire several at once.'
    const head = `[MACHINE${warn ? ' ⚠️' : ''}] CPU ${cpuPct}% · MEM ${memPct}% · sub-agents ${subagents}/${recMax} recommended`
    if (over) return `${head} — over the recommended concurrency; wind down to ≤${recMax} (finish or stop in-flight sub-agents) unless a task must continue. ${culprits} (recommendation — the agent decides, not enforced)`
    if (cpuPct >= 80) return `${head} — load high; hold new sub-agents beyond ${recMax} unless needed. ${culprits} (recommendation — the agent decides, not enforced)`
    return head
  } catch {
    return ''
  }
}

/** The text of a real user prompt (not a tool result, not a sub-agent turn), attachments cut, else ''. */
function realPromptText(message: any): string {
  return message.parent_tool_use_id ? '' : cutAttachments(userEchoText(previewUserText(message.message?.content) ?? '') ?? '').replace(/\s+/g, ' ').trim()
}

export class ClaudeLLM extends llm.LLM {
  #opts: ClaudeLLMOptions
  #sessionId: string | null = null
  #eventEmitter: EventEmitter
  #resumeSessionId: string | null = null
  #continueSession: boolean = false
  #mcpServers: Record<string, McpServerConfig> = {}

  // File checkpointing - stores checkpoint UUIDs for rewinding file changes
  #checkpoints: string[] = []
  #promptCheckpoints: string[] = []
  #latestCheckpoint: string | null = null

  // Pending permission request (for voice approval flow)
  #pendingPermission: {
    toolName: string
    input: Record<string, unknown>
    /** Unique per request: an answer names the request it was for. */
    requestId: string
    resolve: (decision: { behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string }) => void
  } | null = null

  // Persistent session — single query() with AsyncIterable<SDKUserMessage> input.
  // Subprocess spawns once on first chat(), stays alive for all subsequent messages.
  // No JSONL replay after the first cold start.
  #persistentQuery: SDKQuery | null = null
  #messageChannel: MessageChannel<SDKUserMessage> | null = null

  // Read-along tracking — per-turn message ID and chunk counter for TTS highlighting
  #currentTurnMessageId: string | null = null
  /** Ids of turns a successful interrupt cut off (#539 D); leftover blocks carrying one are dropped by index.ts. */
  #retiredTurnIds = new Set<string>()
  isRetiredTurnId(id?: string | null): boolean { return !!id && this.#retiredTurnIds.has(id) }
  #currentTurnChunkIndex = 0
  #currentTurnChunks: string[] = []
  #currentTurnSpeed: number | undefined
  #backgroundConsumerRunning = false

  // Active queries — multiple can be running (SDK queues them internally).
  // We keep ALL references so interrupt() can stop whatever is currently executing.
  #activeQueries: Set<any> = new Set()
  // Per-agent-id query map — allows targeted stop of a single dispatch flow.
  // Strictly additive; abortQuery/interruptQuery still iterate #activeQueries (kill-all).
  #activeQueriesById: Map<string, any> = new Map()

  // ── Background-task registry (real per-flow stop) ──────────────────────────
  // With perTaskStopAffordance declared, an interrupt spares background tasks,
  // so a spared runaway task MUST be stoppable via query.stopTask(taskId).
  // Task ids arrive on system/task_started messages; the frontend's stop
  // button sends an agent_id (from SubagentStart). Correlation chain:
  //   PreToolUse(Task) records tool_use_id per subagent_type (FIFO) →
  //   SubagentStart claims the oldest unclaimed tool_use_id of its type →
  //   task_started maps tool_use_id → task_id.
  #tasksById = new Map<string, { toolUseId?: string; subagentType?: string; description?: string; status: string; startedAt: number }>()
  #taskIdByToolUse = new Map<string, string>()
  #pendingToolUseByType = new Map<string, string[]>()
  #toolUseByAgentId = new Map<string, string>()
  #typeByAgentId = new Map<string, string>()

  // In-flight interrupt — pushMessage defers its channel push until this
  // settles, so an enriched [INTERRUPTED] message can never land inside the
  // turn being aborted (a fold-in-flight message dies with that turn).
  #pendingInterrupt: Promise<void> | null = null

  // Auth generation the persistent subprocess was spawned under, and the number
  // of pushed user messages whose turn has not produced a `result` yet. Together
  // they drive the deferred restart (see requestAuthRestart()).
  #spawnAuthGen = authEnvGeneration
  #turnsInFlight = 0

  // `resume` id the live persistent query was spawned with (null = fresh, or no
  // query). Lets a session switch tell "query already runs the armed target"
  // from "armed target is a pending switch" (#74; see session-switch.ts).
  #spawnedResumeId: string | null = null
  #queryFn: typeof query = query

  /** True when the live subprocess predates the latest auth-backend change. */
  get authRestartPending(): boolean {
    return !!this.#persistentQuery && this.#spawnAuthGen !== authEnvGeneration
  }

  // Dedup guard — prevents double-firing reviewer/gate if SubagentStop fires
  // more than once for the same agent_id (e.g. retry edge cases).
  #dispatchedFor: Set<string> = new Set()
  // MEM probe v2 (leak hunt, 0.9.263): cheap per-message attribution so a heap
  // spike in the [MEM] log can be correlated with what just flowed through the
  // SDK consumer. No stringify — only text lengths, O(blocks) per message.
  #memMsgCount = 0
  #memCharsSeen = 0           // cumulative text chars observed on the stream
  #memMaxMsgChars = 0         // largest single message seen
  #memLastMsg: { type: string; subtype?: string; chars: number; t: number } | null = null
  // Embedded session.db write-through guard. The store write is triggered from the
  // UserPromptSubmit hook (once per real user submission, main-thread only) and sweeps
  // the FULL source set — main JSONL + every sub-agent JSONL — exactly like the flat
  // index. Incremental (byte-offset resume) + fire-and-forget, so it never blocks a turn.
  #storeUpdating: boolean = false
  #storeUpdateAgain: { sessionId: string; workingDir: string; mainOnly: boolean } | null = null

  // Turbo mode — when true, every spawned agent (main + sub-agents) runs on
  // FAST_MODEL regardless of individual model config. Default off = no-op.
  #turbo: boolean = false

  // Phone call — when true, the PreToolUse hook denies every tool (talk-only
  // call, see PHONE_TOOLS_ENABLED). Read at each tool call, so it applies mid-session.
  #phoneCall: boolean = false

  // Follow-through ledger (#378): per-session `session` line written once, user-turn
  // counter, last TodoWrite list per agent, recap injected once per instance.
  #loopSessionsSeen = new Set<string>()
  #loopTurn = 0
  #todoSnapshots = new Map<string, Map<string, string>>()
  #loopRecapDone = false
  /** Points of the live long turn (#455) and what its tool calls dispatched, to close them at turn end. */
  #turnPoints: string[] = []
  #turnDispatched = ''

  constructor(opts: ClaudeLLMOptions = {}) {
    super()

    // Session resume/continue options
    this.#resumeSessionId = opts.resumeSessionId || null
    this.#continueSession = opts.continueSession || false

    // MCP servers
    this.#mcpServers = opts.mcpServers || {}

    this.#opts = {
      workingDirectory: opts.workingDirectory || process.cwd(),
      sessionBaseDir: opts.sessionBaseDir || opts.workingDirectory || process.cwd(),
      permissionMode: opts.permissionMode || 'default',
      allowedTools: opts.allowedTools || RESEARCH_TOOLS,
      resumeSessionId: this.#resumeSessionId || undefined,
      continueSession: this.#continueSession,
      mcpServers: this.#mcpServers,
      hubTools: opts.hubTools,
      turnTiming: opts.turnTiming,
      voiceMode: opts.voiceMode || 'realtime',
      skipTTSQueue: opts.skipTTSQueue || false,
      // CRITICAL: the PreCompact / PostCompact hooks call
      // `this.#opts.onCompactionEvent?.(...)` to invoke the bridge to the
      // frontend (chat-bubble + banner). Without including the callback in
      // this whitelisted literal, callers can pass it correctly via opts but
      // it's silently dropped during construction → hooks invoke undefined →
      // no chat bubble appears. This was the real reason the compaction UI
      // never showed up in 0.9.44–0.9.46 despite the wiring at every caller
      // looking right. Confirmed 2026-05-28 by reading the live dist on Fly
      // and seeing PreCompact/PostCompact emoji logs + the SDK iterator
      // marker [COMPACT-SDK-ITER] firing while [COMPACT-AGENT-RX] never did.
      // `onPermissionRequest` is handled separately via its own private field
      // and does NOT need to be in this literal.
      onCompactionEvent: opts.onCompactionEvent,
      followThrough: !!opts.followThrough,
    }
    this.#eventEmitter = opts.eventEmitter || new EventEmitter()
    if (opts.queryFn) this.#queryFn = opts.queryFn

    console.log('🟠 ClaudeLLM initialized (Research Mode)')
    console.log(`   📁 Working dir (cwd): ${this.#opts.workingDirectory}`)
    if (this.#opts.sessionBaseDir !== this.#opts.workingDirectory) {
      console.log(`   📁 Session base dir: ${this.#opts.sessionBaseDir}`)
    }
    console.log(`   🔧 Allowed tools: ${this.#opts.allowedTools?.join(', ')}`)
    const mcpCount = Object.keys(this.#mcpServers).length
    if (mcpCount > 0) {
      console.log(`   🔌 MCP servers: ${Object.keys(this.#mcpServers).join(', ')}`)
    }
    if (this.#resumeSessionId) {
      console.log(`   🔄 Resuming session: ${this.#resumeSessionId}`)
      this.#swapFrames(this.#resumeSessionId)  // a rebuilt instance keeps the session's frame totals
    } else if (this.#continueSession) {
      console.log(`   🔄 Continuing most recent session`)
    }
  }

  /**
   * Respond to a pending permission request
   * Call this after receiving 'permission_request' event
   */
  respondToPermission(allow: boolean, message?: string, requestId?: string): boolean {
    // An answer meant for another request (a late click, a parked brain) never settles this one.
    if (requestId !== undefined && this.#pendingPermission?.requestId !== requestId) return false
    if (this.#pendingPermission) {
      const input = this.#pendingPermission.input
      if (allow) {
        this.#pendingPermission.resolve({
          behavior: 'allow',
          updatedInput: input, // Pass through original input
        })
      } else {
        this.#pendingPermission.resolve({
          behavior: 'deny',
          message: message || 'User denied permission',
        })
      }
      const settledId = this.#pendingPermission.requestId
      this.#pendingPermission = null
      this.recordLoop({ kind: 'permission_settled', id: loopIds.permission(settledId), by: 'user' })
      return true
    }
    return false
  }

  /**
   * Check if there's a pending permission request
   */
  hasPendingPermission(): boolean {
    return this.#pendingPermission !== null
  }

  /**
   * Get pending permission details
   */
  getPendingPermission(): { toolName: string; input: any; requestId: string } | null {
    if (this.#pendingPermission) {
      const { toolName, input, requestId } = this.#pendingPermission
      return { toolName, input, requestId }
    }
    return null
  }

  // ============================================================
  // MCP SERVER MANAGEMENT - Runtime enable/disable MCP servers
  // ============================================================

  /**
   * Guarded, fire-and-forget write-through to the embedded session.db. Called from the
   * main agent's UserPromptSubmit hook (once per real user submission). Sweeps the FULL
   * source set — main JSONL + every sub-agent JSONL — incrementally (byte-offset resume).
   * The guard lives here (on the long-lived ClaudeLLM, not the per-turn stream) so a slow
   * write can't overlap the next turn's write. Never throws; never blocks the caller.
   */
  triggerStoreUpdate(sessionId: string, workingDir: string, mainOnly = false): void {
    if (!sessionId || sessionId === 'pending' || !workingDir) return
    if (process.env.OSBORN_STORE === '0') return
    // A request during a sweep runs once after it (a full sweep if any request was full),
    // so the turn-end sweep is never lost.
    if (this.#storeUpdating) {
      this.#storeUpdateAgain = { sessionId, workingDir, mainOnly: mainOnly && (this.#storeUpdateAgain?.mainOnly ?? true) }
      return
    }
    this.#storeUpdating = true
    ;(async () => {
      try {
        const embed = process.env.OSBORN_EMBED === '0' ? undefined : (await getEmbedder()) ?? undefined
        const stats = await updateSessionStore(sessionId, workingDir, { embed, mainOnly })
        if (stats.newRows > 0) console.log(`🗄️  [store] +${stats.newRows} rows (${stats.totalRows} total, embedded=${stats.embeddedRows}) across main+subagents`)
      } catch (err: any) {
        console.error('🗄️  [store] update failed:', err?.message)
      } finally {
        this.#storeUpdating = false
        const again = this.#storeUpdateAgain
        this.#storeUpdateAgain = null
        if (again) this.triggerStoreUpdate(again.sessionId, again.workingDir, again.mainOnly)
      }
    })()
  }

  /**
   * Get all currently enabled MCP servers
   */
  getMcpServers(): Record<string, McpServerConfig> {
    return { ...this.#mcpServers }
  }

  /**
   * Get list of enabled MCP server keys
   */
  getEnabledMcpServerKeys(): string[] {
    return Object.keys(this.#mcpServers)
  }

  /**
   * Replace all MCP servers at once
   */
  setMcpServers(servers: Record<string, McpServerConfig>): void {
    this.#mcpServers = { ...servers }
    this.#opts.mcpServers = this.#mcpServers
    console.log(`🔌 MCP servers updated: ${Object.keys(servers).join(', ') || 'none'}`)
    this.#eventEmitter.emit('mcp_servers_changed', {
      enabledKeys: Object.keys(this.#mcpServers),
    })
  }

  /**
   * Enable a single MCP server
   */
  enableMcpServer(key: string, config: McpServerConfig): void {
    this.#mcpServers[key] = config
    this.#opts.mcpServers = this.#mcpServers
    console.log(`🔌 MCP server enabled: ${key}`)
    this.#eventEmitter.emit('mcp_servers_changed', {
      enabledKeys: Object.keys(this.#mcpServers),
    })
  }

  /**
   * Disable a single MCP server
   */
  disableMcpServer(key: string): void {
    delete this.#mcpServers[key]
    this.#opts.mcpServers = this.#mcpServers
    console.log(`🔌 MCP server disabled: ${key}`)
    this.#eventEmitter.emit('mcp_servers_changed', {
      enabledKeys: Object.keys(this.#mcpServers),
    })
  }

  label(): string {
    return 'claude.agent-sdk'
  }

  get model(): string {
    // The [1m] suffix opts into Opus 4.8's 1M context window (Claude Code's
    // context-1m-2025-08-07 beta). WITHOUT it the SDK runs opus at its 200k
    // base, so auto-compaction fired at ~153k every ~10 min (confirmed in the
    // live agent log: compact_boundary pre_tokens≈153k). Opus 5.5 has 1M context
    // by default — no [1m] beta suffix needed. Overridable via opts.model.
    // prev: 'claude-opus-4-8[1m]' → 'claude-opus-5-5' (2026-09-24, cheaper + matches Fable 5.1)
    return this.#opts.model || 'claude-opus-5-5'
  }

  get sessionId(): string | null {
    return this.#sessionId
  }

  /**
   * Set per-user named agents (DB-backed, from the frontend's set_agents).
   * Synced to #opts so ClaudeLLMStream picks them up when the persistent
   * query is created. SDK constraint: takes effect at the NEXT query cold
   * start (session start/resume/switch) — a live subprocess keeps the agents
   * it was created with.
   */
  setAgents(agents: ClaudeLLMOptions['agents'], roles?: Record<string, Role>): void {
    this.#opts.agents = agents
    this.#opts.agentRoles = roles
    console.log(`🤖 Named agents ${agents ? `set (${Object.keys(agents).join(', ')})` : 'reset to built-ins'} — applies at next query cold start`)
  }

  /**
   * Enable/disable Turbo mode. When on, the main model and every sub-agent
   * spawn on FAST_MODEL. Takes effect at the next query cold start.
   */
  setTurbo(on: boolean): void {
    this.#turbo = on
    console.log(`⚡ Turbo mode ${on ? 'ON' : 'OFF'} — main model → ${on ? FAST_MODEL : (this.#opts.model || 'claude-opus-5-5')}; applies at next query cold start`)
  }

  /** Read-only accessor used by ClaudeLLMStream (private fields are class-scoped). */
  get turbo(): boolean { return this.#turbo }

  /** A phone caller holds this session (index.ts sets it per voice session): tools are denied. */
  setPhoneCall(on: boolean): void {
    if (this.#phoneCall !== on) console.log(`📞 Phone call ${on ? 'ON: tools denied' : 'OFF'}`)
    this.#phoneCall = on
  }

  get phoneCall(): boolean { return this.#phoneCall }

  /** Append one follow-through ledger line for this session (never throws). */
  recordLoop(rec: LoopRecordInput, sessionId?: string | null): void {
    const sid = sessionId || this.#sessionId
    const cwd = this.#opts.workingDirectory
    if (!sid || !cwd) return
    const fg = !!this.#opts.followThrough
    if (!this.#loopSessionsSeen.has(sid)) {
      this.#loopSessionsSeen.add(sid)
      appendLoopRecord(sid, cwd, { kind: 'session', cwd, fg })
    }
    appendLoopRecord(sid, cwd, { turn: this.#loopTurn, ...rec, fg })
  }

  /** Delegated work ids that got a result: the turn and how many reply chunks it had spoken by then. */
  #workResultTurn = new Map<string, { turn: number; chunks: number; tools: number; waited: boolean }>()
  #workSeen = new Set<string>()
  /** Main-thread tool calls in the turn so far (a result the agent kept working after was used). */
  #turnTools = 0
  /** The last few replies with when they began speaking (memory only, ledger on only): lets a result already told be skipped. */
  #spoken: SpokenLine[] = []
  /** When this turn's first spoken chunk went out: a reply that began before a result never counts as telling it. */
  #turnTextAt = 0
  #noteSpoken(chunks: string[], at: number): void {
    if (!workLedgerEnabled()) return
    const text = chunks.join('').trim()
    if (!text) return
    this.#spoken.push({ at, text: text.slice(0, 2000) })
    if (this.#spoken.length > 8) this.#spoken.shift()
  }
  recentSpoken(): SpokenLine[] { return [...this.#spoken] }
  /** Surfaced work ids: the turn they were surfaced in; the reply to that notice closes them. */
  #workSurfaced = new Map<string, number>()

  /**
   * Work ledger: one `work_*` record, only for the foreground session and only while OSBORN_WORK_LEDGER is on.
   * No model call. Text is redacted and bounded here, so nothing downstream sees a secret.
   */
  recordWork(rec: LoopRecordInput, sessionId?: string | null): void {
    if (!this.#opts.followThrough || !workLedgerEnabled()) return
    const cut = (t?: string) => t === undefined ? undefined : outboundText(t)
    if (rec.kind === 'work_surfaced' && rec.id) this.#workSurfaced.set(rec.id, this.#loopTurn)
    this.recordLoop({ ...rec, ...(rec.text !== undefined ? { text: cut(rec.text) } : {}), ...(rec.result !== undefined ? { result: cut(rec.result) } : {}), source: 'inferred', origin: 'tool' }, sessionId)
  }

  /** A result arrived: ready to deliver, once per id (a SubagentStop that fires twice records once). */
  noteWorkResult(id: string, result: string, sessionId?: string | null): void {
    if (this.#workSeen.has(id)) return
    this.#workSeen.add(id)
    this.#workResultTurn.set(id, { turn: this.#loopTurn, chunks: this.#currentTurnChunks.length, tools: this.#turnTools, waited: false })
    this.recordWork({ kind: 'work_result', id, result: result || '(no final message)' }, sessionId)
  }

  /** The result went out as a chat card (verdict or result entry): shown, so delivered. */
  noteWorkShown(id: string, sessionId?: string | null): void {
    this.#workResultTurn.delete(id)
    this.recordWork({ kind: 'work_delivered', id, by: 'shown' }, sessionId)
  }

  resetTurnTools(): void { this.#turnTools = 0 }
  noteMainTool(): void { this.#turnTools++ }

  /**
   * Turn end (also the test seam): reply text after a result arrived in this turn is that result being told (text
   * before it, such as "sending the reviewer", is not); a later tool call, or any text or tool call in the next turn,
   * means the main agent had it (`seen`: not that the user heard it). Otherwise the row stays result_ready for
   * `surfaceUndelivered`, and the reply to that notice closes it.
   */
  deliverTurnResults(sessionId: string | null | undefined, chunks: string[], spokeAt = Date.now()): void {
    this.#noteSpoken(chunks, spokeAt)
    for (const [id, r] of this.#workResultTurn) {
      if (r.turn > this.#loopTurn) continue
      if (r.turn === this.#loopTurn && !r.waited) {
        // Same turn: text after the result is told, a later tool call means the agent used it.
        if (chunks.slice(r.chunks).join('').trim()) { this.#workResultTurn.delete(id); this.recordWork({ kind: 'work_delivered', id, by: 'spoken' }, sessionId) }
        else if (this.#turnTools > r.tools) { this.#workResultTurn.delete(id); this.recordWork({ kind: 'work_delivered', id, by: 'seen' }, sessionId) }
        else r.waited = true
        continue
      }
      // The next turn: any text or tool call from the main agent counts as having used it.
      this.#workResultTurn.delete(id)
      if (chunks.join('').trim() || this.#turnTools > 0) this.recordWork({ kind: 'work_delivered', id, by: 'seen' }, sessionId)
    }
    // The reply to a surfaced notice closes the rows it named.
    for (const [id, turn] of this.#workSurfaced) {
      if (turn >= this.#loopTurn) continue
      this.#workSurfaced.delete(id)
      if (chunks.join('').trim()) this.recordWork({ kind: 'work_delivered', id, by: 'spoken' }, sessionId)
    }
  }

  /**
   * A real user turn (main thread): the raw prompt as evidence, the user's own asks as
   * explicit items (mic only), the last-session pointer, and once per instance the
   * recap of earlier open items (filed or not). Returns the context to add to the turn: the recap
   * and, for a long turn, the points checklist ('' if none).
   */
  noteUserTurn(prompt: string, sessionId?: string | null): string {
    try {
      this.#loopTurn++
      const origin = classifyPromptOrigin(prompt, { phone: this.#phoneCall })
      let text = String(prompt || '')
      const truncated = Buffer.byteLength(text) > MAX_PROMPT_BYTES
      if (truncated) text = Buffer.from(text).subarray(0, MAX_PROMPT_BYTES).toString('utf-8')
      this.recordLoop({ kind: 'prompt', text, origin, ...(truncated ? { truncated: true } : {}) }, sessionId)
      let points: string[] = []
      let pointsTotal = 0
      if (origin === 'user_mic') {
        const asks = extractAsks(prompt)
        for (const ask of asks) this.recordLoop({ kind: 'ask', id: loopIds.ask(ask), text: ask, source: 'explicit', origin }, sessionId)
        // A long turn (#455): each point is a local `point` item; the checklist rides on this turn's context.
        // Only a mic turn replaces them: a [MEETING]/[SYSTEM]/[NOTIFICATION] message folded into the live turn must not.
        const tp = this.#opts.followThrough ? turnPoints(prompt, asks) : { points: [] as string[], total: 0 }
        points = tp.points
        pointsTotal = tp.total
        this.#turnDispatched = ''
        this.#turnPoints = points
        for (const p of this.#turnPoints) this.recordLoop({ kind: 'point', id: loopIds.point(p), text: p, source: 'inferred', origin }, sessionId)
      }
      const checklist = points.length ? getPointsChecklist(points, pointsTotal) : ''
      const sid = sessionId || this.#sessionId
      const cwd = this.#opts.workingDirectory
      if (!this.#opts.followThrough || !sid || !cwd) return checklist
      writeLastSession(sid, cwd)
      if (this.#loopRecapDone) return checklist
      this.#loopRecapDone = true
      return [getFollowThroughRecap(takeLoopsRecap(cwd, undefined, sid)), checklist].filter(Boolean).join('\n\n')
    } catch {
      return ''
    }
  }

  /** Turn end (#455): close the points of this turn that the reply or its tool calls covered; the rest stay open. */
  #closeTurnPoints(sessionId: string | null | undefined, reply: string): void {
    const pts = this.#turnPoints
    this.#turnPoints = []
    if (!pts.length) return
    for (const p of addressedPoints(pts, `${reply}\n${this.#turnDispatched}`)) this.recordLoop({ kind: 'point_addressed', id: loopIds.point(p), origin: 'user_mic' }, sessionId)
  }

  /** TodoWrite: diff the agent's list by content and record new items and status changes. */
  noteTodoWrite(agentKey: string, todos: unknown, sessionId?: string | null): void {
    const { next, changes } = diffTodos(this.#todoSnapshots.get(agentKey), Array.isArray(todos) ? todos : [])
    this.#todoSnapshots.set(agentKey, next)
    for (const c of changes) {
      this.recordLoop({ kind: c.from ? 'todo_status' : 'todo', id: loopIds.todo(c.content), text: c.content, status: c.to, source: 'inferred', origin: 'tool' }, sessionId)
    }
  }

  // Steer-priority suppression state (adversarial findings #1/#8): a 'now'
  // message aborts the running turn, so never stamp it while that turn is
  // parked on a permission dialog (the user's spoken "yes, allow it" would
  // abort the asking turn) or while the session is compacting (repeated
  // voice chatter could cancel compaction over and over).
  permissionPending = false
  compacting = false

  /**
   * Set session ID to resume a specific conversation
   * Call this before sending the first message to resume from a previous session
   */
  setResumeSessionId(sessionId: string | null): void {
    this.#swapFrames(sessionId || this.#sessionId)  // before the target is armed: some callers arm with no resetForSessionSwitch
    this.#resumeSessionId = sessionId
    // CRITICAL: Sync to opts so ClaudeLLMStream.run() picks up the resume ID
    this.#opts.resumeSessionId = sessionId || undefined

    if (sessionId) {
      console.log(`🔄 Will resume session: ${sessionId}`)
    }
  }

  /**
   * Set the working directory for the current session
   * Call this when resuming a session from a different project slug
   */
  setWorkingDirectory(path: string): void {
    this.#opts.workingDirectory = path
  }

  get workingDirectory(): string | undefined {
    return this.#opts.workingDirectory
  }

  /**
   * Reset state for mid-conversation session switch
   * Clears pending permissions and resets conversation tracking
   */
  resetForSessionSwitch(): void {
    // Kill persistent session — new session needs fresh subprocess
    this.closeSession()
    this.#workResultTurn.clear()
    this.#workSurfaced.clear()
    this.#spoken = []
    this.#swapFrames(null); this.#shareFrames = 0  // setResumeSessionId loads the target's

    // Clear any pending permission request from previous session
    if (this.#pendingPermission) {
      this.#pendingPermission.resolve({
        behavior: 'deny',
        message: 'Session switched - permission request cancelled',
      })
      this.#pendingPermission = null
    }

    // Clear session resume state so new resume can take effect
    this.#resumeSessionId = null
    this.#continueSession = false
    this.#opts.resumeSessionId = undefined
    this.#opts.continueSession = false
    this.#sessionId = null

    // Clear checkpoints from previous session
    this.#checkpoints = []
    this.#promptCheckpoints = []
    this.#latestCheckpoint = null

    // Emit event for listeners
    this.#eventEmitter.emit('session_reset')

    console.log('🔄 LLM state reset for session switch')
  }

  /**
   * Enable "continue" mode - resumes most recent session
   */
  setContinueSession(enabled: boolean): void {
    this.#continueSession = enabled
    this.#opts.continueSession = enabled
    if (enabled) {
      console.log(`🔄 Will continue most recent session`)
    }
  }

  /**
   * Check if this instance is configured to resume a session
   */
  get isResumingSession(): boolean {
    return !!(this.#resumeSessionId || this.#continueSession)
  }

  get events(): EventEmitter {
    return this.#eventEmitter
  }

  // ============================================================
  // FILE CHECKPOINTING - Track and rewind file changes
  // ============================================================

  /**
   * Capture a checkpoint UUID for potential file rewind
   * Called internally when receiving user message UUIDs from the SDK
   */
  captureCheckpoint(checkpointId: string, promptText?: string): void {
    // Only a real prompt is a restore point the chat can show (#779).
    if (promptText) this.#promptCheckpoints.push(checkpointId)
    const evicted = promptText && this.#promptCheckpoints.length > 200 ? this.#promptCheckpoints.shift() : undefined
    this.#checkpoints.push(checkpointId)
    this.#latestCheckpoint = checkpointId
    // Bounded-leak fix (0.9.264): a checkpoint lands on EVERY user-type SDK
    // message (tool results included) — thousands over a long session, never
    // pruned. Rewind only ever consumes the FIRST (getFirstCheckpoint →
    // session start) and the LATEST (#latestCheckpoint, kept separately), so
    // retain [0] + the most recent 500 and drop the middle.
    if (this.#checkpoints.length > 600) {
      this.#checkpoints.splice(1, this.#checkpoints.length - 501)
    }
    console.log(`📍 Checkpoint captured: ${checkpointId.substring(0, 8)}...`)
    // The chat gets the first 300 characters; `clipped` tells it to match the prompt by that prefix.
    this.#eventEmitter.emit('checkpoint_captured', { checkpointId, text: promptText ? promptText.slice(0, 300) : undefined, clipped: (promptText?.length ?? 0) > 300 || undefined, evicted })
  }

  /**
   * Get the most recent checkpoint UUID
   * Use this to rewind all file changes back to the beginning
   */
  getLatestCheckpoint(): string | null {
    return this.#latestCheckpoint
  }

  /**
   * Get the first checkpoint UUID (initial state)
   * Rewinding to this restores all files to their original state
   */
  getFirstCheckpoint(): string | null {
    return this.#checkpoints.length > 0 ? this.#checkpoints[0] : null
  }

  /**
   * Get all captured checkpoint UUIDs
   * Ordered from oldest to newest
   */
  getCheckpoints(): string[] {
    return [...this.#checkpoints]
  }

  /**
   * Clear all captured checkpoints
   * Call this when starting a new session
   */
  clearCheckpoints(): void {
    this.#checkpoints = []
    this.#promptCheckpoints = []
    this.#latestCheckpoint = null
    console.log('🧹 Checkpoints cleared')
  }

  /**
   * MEMORY-LEAK HUNT (0.9.262): sizes of every long-lived internal structure,
   * logged by the periodic [MEM] probe in index.ts. Over a long heavy session,
   * whichever counter climbs in lockstep with heapUsed is the retainer behind
   * the heap-OOM crashes (11x since 2026-10-02). Read-only — no behavior change.
   */
  getMemDebug(): Record<string, number | string> {
    const last = this.#memLastMsg
    return {
      checkpoints: this.#checkpoints.length,
      tasksById: this.#tasksById.size,
      taskIdByToolUse: this.#taskIdByToolUse.size,
      toolUseByAgentId: this.#toolUseByAgentId.size,
      typeByAgentId: this.#typeByAgentId.size,
      dispatchedFor: this.#dispatchedFor.size,
      busListeners: this.#eventEmitter.eventNames()
        .reduce((n, e) => n + this.#eventEmitter.listenerCount(e as string), 0),
      // v2 attribution: if heap creep tracks charsSeenMB, content flowing
      // through the consumer is being retained; a spike right after a huge
      // lastMsg names the allocator.
      msgCount: this.#memMsgCount,
      charsSeenMB: Math.round(this.#memCharsSeen / 1e6),
      maxMsgKB: Math.round(this.#memMaxMsgChars / 1e3),
      lastMsg: last ? `${last.type}${last.subtype ? '/' + last.subtype : ''}:${last.chars}ch@${Math.round((Date.now() - last.t) / 1000)}s` : 'none',
    }
  }

  /**
   * Check if checkpoints are available
   */
  hasCheckpoints(): boolean {
    return this.#checkpoints.length > 0
  }

  // ============================================================
  // AGENT CONTROL — interrupt, abort, rewind (for fast brain)
  // ============================================================

  /**
   * Interrupt the current Claude query gracefully (like pressing Esc).
   * Stops current tool execution but keeps the process alive.
   * Returns true if interrupted, false if no active query.
   */
  async interruptQuery(): Promise<boolean> {
    // Prefer persistent query's interrupt() — graceful Esc that keeps subprocess alive
    if (this.#persistentQuery && typeof this.#persistentQuery.interrupt === 'function') {
      try {
        // Expose the in-flight interrupt so pushMessage can order itself AFTER
        // the abort (callers like the sync voice chat() path can't await us).
        const cut = this.#currentTurnMessageId  // before the await: on the 8s deadline path a new reply may already own the id
        const p: Promise<void> = Promise.resolve(this.#persistentQuery.interrupt()).then(() => {})
        let tracked: Promise<void>
        tracked = p.catch(() => {}).finally(() => {
          if (this.#pendingInterrupt === tracked) this.#pendingInterrupt = null
        })
        this.#pendingInterrupt = tracked
        await p
        // Turn-in-flight reset (#90 leak fix): the interrupt aborts the current
        // turn and returns the subprocess to idle, but closeSession() is
        // deliberately NOT called here (the subprocess stays alive) and the
        // aborted turn may never emit a terminal `result` to decrement
        // #turnsInFlight. Without this reset the counter leaks upward forever,
        // permanently wedging shouldRestartForAuth() so a later Claude sign-in
        // never swaps the live subprocess off the fallback backend. Reset to 0
        // (not decrement): an idle subprocess has no turn streaming. Safe — the
        // result handler clamps at > 0, so a late `result` can't drive it negative.
        this.#turnsInFlight = 0
        if (cut) this.#retiredTurnIds.add(cut)  // the aborted turn may emit no result: its id must not name the next reply
        console.log('🛑 Interrupted persistent session (Esc equivalent — subprocess stays alive)')
        return true
      } catch (err: any) {
        console.error('⚠️ Persistent interrupt failed:', err?.message)
        this.#currentTurnMessageId = null  // as the push deadline: a reply folded into the running turn gets its own id
      }
    }
    // Fallback: interrupt any active one-shot queries (realtime mode research)
    if (this.#activeQueries.size === 0) return false
    const queriesToInterrupt = [...this.#activeQueries]
    let interrupted = false
    for (const q of queriesToInterrupt) {
      if (typeof q.interrupt === 'function') {
        try {
          await q.interrupt()
          interrupted = true
        } catch (err: any) {
          console.error('⚠️ Interrupt failed:', err?.message)
        }
      }
    }
    if (interrupted) {
      console.log(`🛑 Interrupted ${queriesToInterrupt.length} active query(s) (Esc equivalent)`)
    }
    return interrupted
  }

  /**
   * Hard abort all active queries (like Ctrl+C).
   * Kills subprocesses. Next message will spawn new processes.
   */
  abortQuery(): void {
    // Kill persistent session first (if alive)
    this.closeSession()
    // Also kill any one-shot queries (realtime research)
    for (const q of this.#activeQueries) {
      try { q.return?.() } catch {}
    }
    this.#activeQueries.clear()
    this.#activeQueriesById.clear()
    console.log('🛑 All queries aborted (Ctrl+C equivalent)')
  }

  /** What a rewind to this prompt would change, without changing anything (#779). */
  async previewRewind(checkpointId: string): Promise<RewindFilesResult> {
    if (!this.#promptCheckpoints.includes(checkpointId)) return { canRewind: false, error: 'unknown restore point' }
    const q: any = this.#persistentQuery
    if (!q || typeof q.rewindFiles !== 'function') return { canRewind: false, error: 'no live session to rewind' }
    try {
      return await q.rewindFiles(checkpointId, { dryRun: true })
    } catch (err: any) {
      return { canRewind: false, error: String(err?.message || err) }
    }
  }

  /** Restore files to a recorded prompt checkpoint, on the persistent query the preview checked and no other (#779). */
  async rewindToPrompt(checkpointId: string): Promise<RewindFilesResult | false> {
    return this.#promptCheckpoints.includes(checkpointId) && this.#rewindOn([this.#persistentQuery], checkpointId)
  }

  /**
   * Rewind file changes to a specific checkpoint.
   * Uses the most recently added query (most likely to have the rewind capability).
   */
  async rewindToCheckpoint(checkpointId?: string): Promise<boolean> {
    const id = checkpointId || this.#latestCheckpoint
    if (!id) {
      console.log('⚠️ No checkpoint available for rewind')
      return false
    }
    // Prefer persistent query (has the full session context), then the latest
    // query (#activeQueries holds the persistent one too, so it is tried once).
    return !!(await this.#rewindOn([this.#persistentQuery, [...this.#activeQueries].pop()], id))
  }

  /** Rewind files on the first of `queries` that can; a refused rewind (`canRewind: false`) is a failure. Returns what the SDK actually restored. */
  async #rewindOn(queries: (SDKQuery | null | undefined)[], id: string): Promise<RewindFilesResult | false> {
    for (const q of new Set(queries)) {
      if (!q || typeof q.rewindFiles !== 'function') continue
      try {
        const r = await q.rewindFiles(id)
        if (r?.canRewind === false) throw new Error(r.error || 'cannot rewind')
        console.log(`🔄 Files rewound to checkpoint: ${id.substring(0, 8)}...`)
        return r
      } catch (err: any) {
        console.error('⚠️ Rewind failed:', err?.message)
      }
    }
    return false
  }

  /**
   * Check if there are active queries that can be interrupted
   */
  hasActiveQuery(): boolean {
    return this.#activeQueries.size > 0
  }

  /** Add an active query (called from ClaudeLLMStream when query starts) */
  setActiveQuery(q: any): void {
    if (q) {
      this.#activeQueries.add(q)
    }
  }

  /** Remove an active query (called from ClaudeLLMStream when query completes) */
  removeActiveQuery(q: any): void {
    this.#activeQueries.delete(q)
  }

  /**
   * Stop a single dispatch flow by agent_id — REAL stop via query.stopTask().
   * Resolves agent_id → tool_use_id (claimed at SubagentStart) → task_id
   * (from the SDK's task_started message); falls back to the only running
   * task of the same subagent_type when the chain has a gap. Returns true
   * only when a stopTask was actually issued — the old #activeQueriesById
   * path never populated, so this used to report "stopped" while nothing
   * stopped. Does NOT affect other tasks (use abortQuery() to kill all).
   */
  async stopAgent(agentId: string): Promise<boolean> {
    const taskId = this.#resolveTaskId(agentId)
    if (!taskId || !this.#persistentQuery || typeof this.#persistentQuery.stopTask !== 'function') {
      console.log(`🛑 stopAgent(${agentId}): no task to stop (taskId=${taskId ?? 'none'})`)
      return false
    }
    try {
      await this.#persistentQuery.stopTask(taskId)
      const t = this.#tasksById.get(taskId)
      if (t) t.status = 'stopped'
      console.log(`🛑 stopAgent(${agentId}) → stopTask(${taskId}) issued (${t?.subagentType || '?'})`)
      return true
    } catch (err: any) {
      console.error(`⚠️ stopTask(${taskId}) failed:`, err?.message)
      return false
    }
  }

  #resolveTaskId(agentId: string): string | null {
    const toolUse = this.#toolUseByAgentId.get(agentId)
    if (toolUse) {
      const byToolUse = this.#taskIdByToolUse.get(toolUse)
      if (byToolUse) return byToolUse
      // Pairing exists but its task already ended (terminal notification unmapped
      // it). This agent's work is DONE — do not fall through to the type fallback,
      // which would retarget the stop onto a DIFFERENT live agent of the same type.
      return null
    }
    // Fallback: a single running task of the agent's subagent_type is unambiguous.
    const type = this.#typeByAgentId.get(agentId)
    if (type) {
      const candidates = [...this.#tasksById.entries()]
        .filter(([, t]) => t.subagentType === type && (t.status === 'running' || t.status === 'pending'))
      if (candidates.length === 1) return candidates[0][0]
    }
    return null
  }

  /** PreToolUse(Task) capture: remember the dispatching tool_use_id per type (FIFO). */
  noteTaskDispatch(toolUseId: string | undefined, subagentType: string | undefined): void {
    if (!toolUseId || !subagentType) return
    const q = this.#pendingToolUseByType.get(subagentType) || []
    q.push(toolUseId)
    this.#pendingToolUseByType.set(subagentType, q)
  }

  /** SubagentStart claim: pair this agent_id with the oldest unclaimed dispatch of its type. */
  claimTaskDispatch(agentId: string | undefined, subagentType: string | undefined): void {
    if (!agentId || !subagentType) return
    this.#typeByAgentId.set(agentId, subagentType)
    const q = this.#pendingToolUseByType.get(subagentType)
    if (q?.length) {
      // Prefer the oldest dispatch the registry has seen START (task_started
      // already mapped its tool_use_id): a denied/errored Task never starts,
      // and pairing with its stale id would skew every later pairing of this
      // type. Fall back to plain FIFO when no started id is known yet.
      const idx = q.findIndex(tu => this.#taskIdByToolUse.has(tu))
      const toolUse = idx >= 0 ? q.splice(idx, 1)[0] : q.shift()
      if (toolUse) this.#toolUseByAgentId.set(agentId, toolUse)
    }
  }

  /**
   * Bounded-leak fix (0.9.264): drop a finished agent's pairing entries at
   * SubagentStop. BOTH maps must go together — #resolveTaskId deliberately
   * returns null when a pairing exists for an ended task (so a stale stop-click
   * can never retarget a DIFFERENT live agent of the same type); with both
   * entries deleted the resolve is null just the same, so behavior is unchanged
   * while the maps stay bounded (they previously grew one entry per sub-agent
   * for the life of the session, 200+ in heavy use). #dispatchedFor is NOT
   * cleared here: it IS the double-fire dedup for the SubagentStop hook itself.
   */
  releaseAgentTracking(agentId: string | undefined): void {
    if (!agentId) return
    this.#toolUseByAgentId.delete(agentId)
    this.#typeByAgentId.delete(agentId)
  }

  /** Background consumer feed: track SDK task lifecycle messages. */
  trackTaskMessage(msg: any): void {
    if (msg?.type !== 'system') return
    if (msg.subtype === 'task_started') {
      this.#tasksById.set(msg.task_id, {
        toolUseId: msg.tool_use_id,
        subagentType: msg.subagent_type,
        description: msg.description,
        status: 'running',
        startedAt: Date.now(),
      })
      if (msg.tool_use_id) this.#taskIdByToolUse.set(msg.tool_use_id, msg.task_id)
    } else if (msg.subtype === 'task_updated') {
      const t = this.#tasksById.get(msg.task_id)
      if (t && msg.patch?.status) t.status = msg.patch.status
    } else if (msg.subtype === 'task_notification') {
      // Terminal: completed | failed | stopped — drop from the live registry.
      const t = this.#tasksById.get(msg.task_id)
      if (t?.toolUseId) this.#taskIdByToolUse.delete(t.toolUseId)
      this.#tasksById.delete(msg.task_id)
    }
  }

  /** Live background tasks (for truthful status/UX). */
  getRunningTasks(): Array<{ taskId: string; subagentType?: string; description?: string; status: string; startedAt: number }> {
    return [...this.#tasksById.entries()]
      .filter(([, t]) => t.status === 'running' || t.status === 'pending')
      .map(([taskId, t]) => ({ taskId, subagentType: t.subagentType, description: t.description, status: t.status, startedAt: t.startedAt }))
  }

  // ============================================================
  // PERSISTENT SESSION — V1 query() with AsyncIterable<SDKUserMessage>
  // Single subprocess per voice session. First chat() does JSONL cold
  // start; subsequent chat() calls push messages to the existing
  // subprocess via the MessageChannel — no JSONL replay.
  // ============================================================

  /** `resume` id the live persistent query was spawned with (null = fresh / none). */
  get spawnedResumeId(): string | null {
    return this.#spawnedResumeId
  }

  /**
   * What the live session is doing right now (#74). A session switch is only
   * executed when `idle`: a turn awaiting its result, SDK tasks (sub-agents
   * outlive their turn), compaction, an in-flight interrupt or a permission
   * prompt all mean closing the query would lose work.
   */
  busyState(): { turnInFlight: boolean; runningTasks: number; compacting: boolean; interruptPending: boolean; permissionPending: boolean; idle: boolean } {
    const turnInFlight = this.#turnsInFlight > 0
    const runningTasks = this.getRunningTasks().length
    const compacting = !!this.compacting
    const interruptPending = !!this.#pendingInterrupt
    const permissionPending = this.hasPendingPermission()
    return {
      turnInFlight, runningTasks, compacting, interruptPending, permissionPending,
      idle: !turnInFlight && runningTasks === 0 && !compacting && !interruptPending && !permissionPending,
    }
  }

  /** Whether a persistent session is alive and consuming messages */
  hasSession(): boolean {
    return this.#persistentQuery !== null && !this.#messageChannel?.closed
  }

  /**
   * Verifier-chain dedup: records that agent_id has triggered its chain dispatch and returns
   * true only the FIRST time (so a double-fired SubagentStop can't double-dispatch). A NEW
   * agent_id (e.g. a fresh writer spawned for a fix round) is not in the set → returns true,
   * correctly allowing the re-verify loop. Cleared when the persistent session closes.
   */
  markChainDispatched(agentId: string): boolean {
    if (!agentId || this.#dispatchedFor.has(agentId)) return false
    this.#dispatchedFor.add(agentId)
    return true
  }

  /**
   * Close the persistent session (kills subprocess).
   * Call on disconnect, session switch, or recovery.
   */
  closeSession(): void {
    // Follow-through: sub-agents still tracked here never reach SubagentStop, and a pending
    // permission closed by the abort was never answered. Both stay open in the ledger.
    for (const [agentId, type] of this.#typeByAgentId) {
      this.recordLoop({ kind: 'dispatch_severed', id: loopIds.dispatch(agentId), text: `Unfinished ${type} run (cut off)`, source: 'inferred', origin: 'tool' })
      this.recordWork({ kind: 'work_dropped', id: loopIds.work(agentId), reason: 'severed' })  // stopped on purpose: never later called a restart casualty
    }
    this.#workResultTurn.clear()
    if (this.#pendingPermission) {
      this.recordLoop({ kind: 'permission_settled', id: loopIds.permission(this.#pendingPermission.requestId), by: 'abort' })
    }
    if (this.#messageChannel) {
      this.#messageChannel.close()
    }
    if (this.#persistentQuery) {
      try { this.#persistentQuery.close() } catch {}
      this.#activeQueries.delete(this.#persistentQuery)
    }
    this.#persistentQuery = null
    this.#messageChannel = null
    this.#spawnedResumeId = null
    this.#backgroundConsumerRunning = false
    this.#dispatchedFor.clear()
    // Task registry is per-process (SDK task ids die with the subprocess).
    this.#tasksById.clear()
    this.#taskIdByToolUse.clear()
    this.#pendingToolUseByType.clear()
    this.#toolUseByAgentId.clear()
    this.#typeByAgentId.clear()
    this.#pendingInterrupt = null
    this.#turnsInFlight = 0
    this.#turnPoints = []
    console.log('🔒 Persistent session closed')
  }

  /**
   * Push a user message into the persistent session.
   * If no session exists yet, creates one (cold start with JSONL replay).
   * If a session exists, instantly delivers the message (no replay).
   *
   * @param userText - The user's message text
   * @param sdkOptions - Full V1 Options (only used on first call to create the query)
   * @param callbacks - Event callbacks for the background consumer
   */
  /**
   * CLICK-TIME OVERLAP (0.9.258): eager-prime the resume. Starts the persistent
   * SDK query with an OPEN-BUT-EMPTY channel so the CLI subprocess spawns and
   * performs the `--resume` JSONL replay NOW — overlapping the connect handshake
   * — then idles awaiting the first real message (which then hits the fast path,
   * no replay). Verified against @anthropic-ai/claude-agent-sdk: with plain
   * `options.resume` (no sessionStore), the subprocess spawns + the initialize/
   * resume handshake fires at query() construction, independent of the input
   * stream (streamInput only reads the stream AFTER init is written). No user
   * message is pushed, so no turn/output is produced. Idempotent: no-op if a
   * persistent query already exists. The primed query is owned by this LLM, so
   * the normal teardown (abortQuery via killCurrentLLM/killWarm) reclaims it —
   * covering the SDK caveat that a never-yielding primed query won't self-close.
   */
  primeResume(
    sdkOptions: Options,
    callbacks: {
      onSessionId: (id: string) => void
      onCheckpoint: (checkpointId: string, promptText?: string) => void
      eventEmitter: EventEmitter
    },
  ): void {
    if (this.#persistentQuery) {
      console.log('⚡ primeResume: persistent query already live — skip (no double-spawn)')
      return
    }
    console.log('🔥 primeResume: eager cold-start — resume replay overlaps connect (no user message)')
    this.#spawnAuthGen = authEnvGeneration
    this.#messageChannel = new MessageChannel<SDKUserMessage>()
    this.#spawnedResumeId = (sdkOptions as any)?.resume ?? null
    this.#persistentQuery = this.#queryFn({ prompt: this.#messageChannel as any, options: sdkOptions })
    this.#activeQueries.add(this.#persistentQuery)
    this.#startBackgroundConsumer(callbacks)
  }

  /**
   * Kick a prime via the normal chat() path so the EXACT turn sdkOptions are
   * reused (single source of truth — zero drift). Fire-and-forget: chat() starts
   * run(), which builds sdkOptions and diverts to primeResume. No-op if there's
   * nothing to resume or a query is already live.
   */
  prewarmResume(): void {
    if (!this.#opts.resumeSessionId && !this.#sessionId) {
      console.log('⚡ prewarmResume: no session to resume — skip')
      return
    }
    if (this.#persistentQuery) {
      console.log('⚡ prewarmResume: query already live — skip')
      return
    }
    this.chat({ chatCtx: new llm.ChatContext(), primeOnly: true })
  }

  #framesSent = 0       // this session's history: a session switch swaps it for the target's
  #frameBytes = 0
  #shareFrames = 0      // this share: a new share resets it
  #shareSeen = shareEpoch()  // a rebuilt instance mid-share does not start the share over

  /** The session the frame totals belong to: the armed resume target, else the live session. */
  #frameKey(): string | null { return this.#opts.resumeSessionId || this.#sessionId }

  /** Park the totals under the session they belong to and load `next`'s (zero when it has none). */
  #swapFrames(next: string | null): void {
    const key = this.#frameKey()
    if (key && key !== next) sessionFrameTotals.set(key, { frames: this.#framesSent, bytes: this.#frameBytes })
    const t = next && sessionFrameTotals.get(next)
    this.#framesSent = t ? t.frames : 0; this.#frameBytes = t ? t.bytes : 0
  }

  /** Compaction dropped the old frames from the request: the session's frame budget starts again. */
  frameHistoryCompacted(): void {
    const key = this.#frameKey()
    if (key) sessionFrameTotals.delete(key)
    this.#framesSent = 0; this.#frameBytes = 0
  }

  /** The share's newest frame for a hub turn with the user's own words, or null (no share, background slot, cap
   *  reached; a [SYSTEM/[MEETING/[NOTIFICATION turn (steersTurn), or a client notice or [EMERGENCY STOP] (cleanTurnText)). One per turn.
   *  A new share gets a fresh budget up to a ceiling per session; `capped` names the cap that stopped it. */
  async screenFrameFor(userText: string): Promise<{ image: ScreenImage | null; capped?: 'share' | 'session' }> {
    if (!this.#opts.hubTools || !turnTakesFrame(userText)) return { image: null }
    const epoch = shareEpoch()
    if (epoch !== this.#shareSeen) { this.#shareSeen = epoch; this.#shareFrames = 0 }
    const capped = this.#framesSent >= MAX_TOTAL_FRAMES || this.#frameBytes >= MAX_TOTAL_FRAME_BYTES ? 'session'
      : this.#shareFrames >= MAX_FRAMES_PER_SHARE ? 'share' : undefined
    if (capped) {
      if (screenShareLive()) console.log(`🖥️ [SCREEN-FRAME] ${capped} cap reached (share ${this.#shareFrames}/${MAX_FRAMES_PER_SHARE}, session ${this.#framesSent}/${MAX_TOTAL_FRAMES}): turn goes without a frame`)
      return { image: null, capped }
    }
    const image = await latestScreenImage()
    if (image) {
      this.#framesSent++; this.#shareFrames++
      this.#frameBytes += image.data.length
      const key = this.#frameKey()
      if (key) sessionFrameTotals.set(key, { frames: this.#framesSent, bytes: this.#frameBytes })  // the constructor loads it back
      console.log(`🖥️ [SCREEN-FRAME] attached to user turn (${Math.round(image.data.length / 1024)} KB base64, share ${this.#shareFrames}/${MAX_FRAMES_PER_SHARE}, session ${this.#framesSent}/${MAX_TOTAL_FRAMES})`)
    }
    return { image }
  }

  pushMessage(
    userText: string,
    sdkOptions: Options,
    callbacks: {
      onSessionId: (id: string) => void
      onCheckpoint: (checkpointId: string, promptText?: string) => void
      eventEmitter: EventEmitter
    },
    // Progressive-interrupt ladder: the SDK's own queue delivers mid-turn
    // messages at the next tool boundary (native fold) — default. 'now' =
    // native interrupt-and-redirect; 'later' = wait for the turn to finish.
    pushOpts?: { priority?: 'now' | 'next' | 'later'; image?: ScreenImage | null; shareNoFrame?: boolean; frameCapped?: 'share' | 'session' },
  ): void {
    // (Compaction/1M env is set once at module load — see ENABLE_1M_CONTEXT /
    // CLAUDE_AUTOCOMPACT_PCT_OVERRIDE near ensureCompactionSettings(). Setting it
    // here per-message was too late for the persistent query.)

    const userMessage: SDKUserMessage = {
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: userText },
          ...(!pushOpts?.image && pushOpts?.shareNoFrame ? [{ type: 'text', text: pushOpts.frameCapped ? getScreenFrameCapNote(pushOpts.frameCapped) : SCREEN_NO_FRAME_NOTE }] : []),
          ...(pushOpts?.image ? [{ type: 'image', source: { type: 'base64', media_type: pushOpts.image.mediaType, data: pushOpts.image.data } }] : []),
        ],
      } as any,
      parent_tool_use_id: null,
      session_id: this.#sessionId || '',
      ...(pushOpts?.priority && { priority: pushOpts.priority }),
    }

    // Deferred auth restart: the subprocess was spawned under a fallback backend
    // that has since been replaced (Claude sign-in). Close it at this turn
    // boundary — only when idle, so a streaming turn is never aborted — and fall
    // through to the cold start, which resumes the same session (sdkOptions
    // carries resume: this.#sessionId) on the new env.
    if (this.#persistentQuery && this.#messageChannel && !this.#messageChannel.closed
      && shouldRestartForAuth(this.#spawnAuthGen, authEnvGeneration, this.#turnsInFlight, !!this.#pendingInterrupt)) {
      console.log('🔑 Auth backend changed since spawn — restarting persistent session before this turn')
      this.closeSession()
    }

    // Session-switch backstop (#74): a resume target was armed for a DIFFERENT
    // session than the live query runs (not the id it was spawned for, not the
    // id init reported). Pushing would run this turn in the old session and
    // init would then report session_resume_failed {requested: armed, actual:
    // old} — the live bug. When idle, rebuild on the armed target (sdkOptions
    // already carries resume: armed, see run()). When busy, never abort the
    // old session's work: push as before and warn. A target the query was
    // already spawned for (a failed resume) is never retried — no loop.
    if (this.#persistentQuery && this.#messageChannel && !this.#messageChannel.closed) {
      const armed = this.#opts.resumeSessionId || null
      if (armed && armed !== this.#spawnedResumeId && armed !== this.#sessionId) {
        const busy = this.busyState()
        if (busy.idle) {
          console.log(`🔀 Pending switch to ${armed.substring(0, 8)} — closing idle session ${this.#sessionId?.substring(0, 8) ?? '(new)'} and resuming the target`)
          this.closeSession()
          this.#sessionId = null
          userMessage.session_id = ''
        } else {
          console.warn(`⚠️ Session switch to ${armed.substring(0, 8)} is pending but the live session is busy (${JSON.stringify(busy)}) — this turn still runs in ${this.#sessionId?.substring(0, 8) ?? 'the live session'}`)
        }
      }
    }

    this.#turnsInFlight++

    if (this.#persistentQuery && this.#messageChannel && !this.#messageChannel.closed) {
      // Fast path — push to existing subprocess (no cold start).
      // If an interrupt is in flight, order the push AFTER it settles: a message
      // that folds into the turn being aborted never runs as its own turn, so
      // pushing during the abort window can lose the user's message.
      const pending = this.#pendingInterrupt
      if (pending) {
        console.log('⚡ Persistent session: interrupt in flight — deferring push until it settles')
        // Deadline (adversarial finding #2): a wedged interrupt control request
        // must not make the agent permanently deaf — push anyway after 8s.
        const deferStart = Date.now()
        const deadline = new Promise<'late'>((res) => setTimeout(() => res('late'), 8000))
        Promise.race([pending, deadline]).then((late) => {
          // The turn may still run and fold this message in: its reply must not
          // carry the interrupted turn's id, which index.ts drops as stale (#456).
          // Limit (#539, unconfirmed): a late block of the interrupted turn arriving after this null takes the fresh id and is not dropped.
          if (late) this.#currentTurnMessageId = null
          this.#currentTurnMessageId = currentIdOnPush(this.#retiredTurnIds, this.#currentTurnMessageId)
          if (this.#messageChannel && !this.#messageChannel.closed) {
            console.log(`⚡ Persistent session: pushing deferred message (post-interrupt, waited ${Date.now() - deferStart}ms${late ? ', deadline hit' : ''})`)
            if (this.#opts.turnTiming) markPush(Date.now() - deferStart)
            this.#messageChannel.push(userMessage)
          } else {
            // Never drop a user message silently — make the loss loud in logs.
            console.warn(`⚠️ Deferred message NOT delivered (channel closed during interrupt): "${userText.slice(0, 80)}"`)
          }
        })
      } else {
        console.log('⚡ Persistent session: pushing message (no JSONL replay)')
        this.#currentTurnMessageId = currentIdOnPush(this.#retiredTurnIds, this.#currentTurnMessageId)
        if (this.#opts.turnTiming) markPush(0)
        this.#messageChannel.push(userMessage)
      }
      return
    }

    // Cold start — create channel, push first message, start query + background consumer
    console.log('🔄 Persistent session: cold start (first message, JSONL replay)')
    this.#spawnAuthGen = authEnvGeneration
    this.#messageChannel = new MessageChannel()
    if (this.#opts.turnTiming) markPush(0)
    this.#messageChannel.push(userMessage)

    this.#spawnedResumeId = (sdkOptions as any)?.resume ?? null
    this.#persistentQuery = this.#queryFn({ prompt: this.#messageChannel as any, options: sdkOptions })
    this.#activeQueries.add(this.#persistentQuery)

    this.#startBackgroundConsumer(callbacks)
  }

  /**
   * Background consumer — runs for the lifetime of the persistent session.
   * Consumes all SDKMessage events from the query and routes them to
   * the event emitter (same events as the old per-query skipTTSQueue path).
   */
  async #startBackgroundConsumer(callbacks: {
    onSessionId: (id: string) => void
    onCheckpoint: (checkpointId: string, promptText?: string) => void
    eventEmitter: EventEmitter
  }): Promise<void> {
    if (this.#backgroundConsumerRunning) return
    this.#backgroundConsumerRunning = true
    const pq = this.#persistentQuery!
    this.#currentTurnMessageId = null  // a killed turn emits no result: never reuse its (maybe cut-off) id

    try {
      for await (const message of pq) {
        const msg = message as any

        // MEM probe v2: cheap attribution — count text chars (no stringify).
        {
          let chars = 0
          const c = msg.message?.content
          if (typeof c === 'string') chars = c.length
          else if (Array.isArray(c)) for (const b of c) { if (typeof b?.text === 'string') chars += b.text.length }
          this.#memMsgCount++
          this.#memCharsSeen += chars
          if (chars > this.#memMaxMsgChars) this.#memMaxMsgChars = chars
          this.#memLastMsg = { type: msg.type, subtype: msg.subtype, chars, t: Date.now() }
        }

        // Background-task lifecycle → registry (task_started/updated/notification).
        // This is what makes the per-flow stop button real: stopTask() needs the
        // task_id these messages carry.
        this.trackTaskMessage(msg)

        // Session ID capture
        if (msg.type === 'system' && msg.subtype === 'init') {
          const mcpServers = msg.mcp_servers
          if (mcpServers && Array.isArray(mcpServers)) {
            for (const s of mcpServers) {
              const status = s.status === 'connected' ? '✅' : '❌'
              console.log(`${status} MCP server ${s.name}: ${s.status}`)
            }
          }
          const newSessionId = msg.session_id
          if (newSessionId) {
            callbacks.onSessionId(newSessionId)
            const isNew = !this.#sessionId
            if (isNew) console.log(`📋 New session: ${newSessionId}`)
            this.#sessionId = newSessionId
            if (isNew && this.#opts.workingDirectory) {
              saveSessionMetadata(this.#opts.workingDirectory, {
                sessionId: newSessionId,
                lastUpdated: new Date().toISOString(),
                projectPath: this.#opts.workingDirectory,
              })
            }
            const requestedResumeId = this.#opts.resumeSessionId
            if (requestedResumeId && newSessionId !== requestedResumeId) {
              console.error(`❌ Session resume FAILED: Expected ${requestedResumeId.substring(0, 8)}..., got ${newSessionId.substring(0, 8)}...`)
              callbacks.eventEmitter.emit('session_resume_failed', { requestedSessionId: requestedResumeId, actualSessionId: newSessionId })
            } else if (requestedResumeId && newSessionId === requestedResumeId) {
              console.log(`✅ Session resumed successfully: ${newSessionId.substring(0, 8)}...`)
            }
          }
        }

        // Compaction signals observed on the SDK iterator (parallel to hook path).
        // The SDK emits TWO message subtypes during compaction independent of
        // hook registration:
        //   - type:'system', subtype:'compact_boundary'  (with compact_metadata)
        //   - type:'system', subtype:'status', status:'compacting' | null
        // We DON'T route these through onCompactionEvent (to avoid duplicate
        // chat bubbles — hooks already do that), but we LOG them. If the hook
        // path ever silently fails, these logs will be the only signal that
        // compaction actually happened — making the failure obvious in fly logs.
        if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
          const meta = msg.compact_metadata || {}
          console.log(`[COMPACT-SDK-ITER] compact_boundary observed: trigger=${meta.trigger ?? '?'} pre_tokens=${meta.pre_tokens ?? '?'} preserved=${meta.preserved_segment ? 'yes' : 'no'}`)
          this.frameHistoryCompacted()
          // Fire onCompactionEvent as a FALLBACK if hooks didn't fire — we
          // detect this by checking whether we've seen 'compaction_started'
          // recently. For now, log only; can wire as fallback if hooks fail.
        }
        if (msg.type === 'system' && msg.subtype === 'status') {
          const status = msg.status
          if (status === 'compacting' || status === null) {
            this.compacting = status === 'compacting'
            console.log(`[COMPACT-SDK-ITER] status change: ${status === 'compacting' ? 'ENTERED compacting' : 'EXITED compacting'} session=${msg.session_id?.substring(0,8) ?? '?'}`)
          }
        }

        // Checkpoint capture
        if (msg.type === 'user' && msg.uuid) {
          callbacks.onCheckpoint(msg.uuid, realPromptText(msg))
        }

        // SDK request ID
        if (msg.requestId) {
          callbacks.eventEmitter.emit('query_request_id', { requestId: msg.requestId })
        }

        // Stream assistant text → tts_say events.
        // SUBAGENT GUARD (regression fix): the SDK surfaces a Task sub-agent's assistant
        // messages inline in THIS same stream, tagged with a non-null parent_tool_use_id
        // ("non-null when the message was produced inside a subagent" — SDK docs). Only the
        // MAIN orchestrator (parent_tool_use_id === null) may speak or post a chat bubble;
        // a sub-agent's raw narration must NOT reach TTS/UI (its work already shows via the
        // tool_use activity events). Without this, once verifiers/researcher became real Task
        // sub-agents their text "took over the mic" and leaked raw code/markdown into audio.
        if (msg.type === 'assistant' && msg.message?.content && !msg.parent_tool_use_id) {
          // Assign a stable messageId for this turn (first block sets it, rest reuse)
          if (!this.#currentTurnMessageId) {
            this.#currentTurnMessageId = crypto.randomUUID()
            this.#currentTurnChunkIndex = 0
            this.#currentTurnChunks = []
            this.#currentTurnSpeed = undefined
          }
          const turnMessageId = this.#currentTurnMessageId
          for (const block of msg.message.content) {
            if (block.type === 'text' && block.text) {
              const chunkIndex = this.#currentTurnChunkIndex
              const { text: cleanText, speed } = extractSpeedMarker(block.text)
              if (speed !== undefined) this.#currentTurnSpeed = speed
              callbacks.eventEmitter.emit('assistant_text', { text: cleanText, messageId: turnMessageId, chunkIndex })
              const ttsChunk = stripMarkdownForTTS(cleanText)
              if (ttsChunk.trim()) {
                if (!this.#currentTurnChunks.length) this.#turnTextAt = Date.now()
                this.#currentTurnChunks.push(ttsChunk)
                this.#currentTurnChunkIndex++
                console.log(`🔊 TTS say (${ttsChunk.length} chars): "${ttsChunk}"`)
                callbacks.eventEmitter.emit('tts_say', { text: ttsChunk, messageId: turnMessageId, chunkIndex, speed: this.#currentTurnSpeed })
              }
            } else if (block.type === 'tool_use') {
              this.noteMainTool()
              if (!this.#turnPoints.length) continue
              // What this turn dispatched, to close its points at turn end (#455).
              // A Task/Agent prompt is the main agent restating the turn, not a sign the points were handled.
              // Same for the dispatch tool: a delegation alone never closes a point.
              const delegating = DELEGATION_CALLS.has(block.name)
              if (!delegating) this.#turnDispatched += [block.input?.description, block.input?.prompt, block.input?.instruction].filter((x) => typeof x === 'string').join(' ') + '\n'
            }
          }
        }

        // Result — marks end of a turn (but we keep consuming for next turn)
        if (msg.type === 'result') {
          logCacheUsage((msg as any).usage)  // per-turn cache reads/writes (main loop only)
          if (this.#turnsInFlight > 0) this.#turnsInFlight--
          const turnMessageId = this.#currentTurnMessageId
          const turnChunks = [...this.#currentTurnChunks]
          this.#closeTurnPoints((msg as any).session_id, [...turnChunks, typeof msg.result === 'string' ? msg.result : ''].join('\n'))
          this.deliverTurnResults((msg as any).session_id, turnChunks, this.#turnTextAt)
          if (msg.result) {
            callbacks.eventEmitter.emit('assistant_result', { text: msg.result, messageId: turnMessageId })
          }
          if (turnMessageId && turnChunks.length > 0) {
            callbacks.eventEmitter.emit('tts_chunks', { messageId: turnMessageId, chunks: turnChunks })
          }
          // Reset per-turn state for next turn
          this.#currentTurnMessageId = null
          this.#currentTurnChunkIndex = 0
          this.#currentTurnChunks = []
          this.resetTurnTools()
          this.#currentTurnSpeed = undefined
          // Stale-dispatch pruning (adversarial finding #6): any Task dispatch id
          // still unclaimed at turn end never reached SubagentStart (denied,
          // errored, or its turn aborted) — drop it so it can't poison the next
          // agent_id pairing of the same type.
          this.#pendingToolUseByType.clear()
          // Ingest the finished reply now: the submit-time sweep ran before it was
          // written, so /session-messages would lack it until the next turn (#153).
          // Main JSONL only; the next submit-time sweep picks up sub-agents.
          const sid = (msg as any).session_id || this.#sessionId
          if (sid && this.#opts.workingDirectory) this.triggerStoreUpdate(sid, this.#opts.workingDirectory, true)
          console.log('✅ Claude turn complete (persistent session stays alive)')
        }
      }
    } catch (error: any) {
      if (error?.message?.includes('aborted') || error?.message?.includes('AbortError')) {
        console.log('🛑 Persistent session query aborted')
      } else {
        console.error('❌ Persistent session error:', error)
        callbacks.eventEmitter.emit('tts_say', { text: 'Sorry, I encountered an error.' })
        // Surface the failure to any listener (background slots wire this to a
        // background_session_error → frontend). Without it a cold-start crash here
        // is swallowed and the "Spawning…" UI hangs forever. Harmless for the main
        // agent (no consumer_error listener; it already spoke the error above).
        callbacks.eventEmitter.emit('consumer_error', { message: String(error?.message || error) })
      }
    } finally {
      this.#activeQueries.delete(pq)
      // Only tear down session fields this loop still owns. If closeSession() ran and a
      // newer query (+ consumer) was started before this stale loop drained, the fields
      // now belong to that newer query — nulling them would orphan its subprocess.
      if (this.#persistentQuery === pq) {
        this.#backgroundConsumerRunning = false
        this.#persistentQuery = null
        this.#messageChannel = null
        // Turn-in-flight reset (#90 leak fix): this loop owned the subprocess and
        // it is now gone (iterator ended or errored), so no turn can still be
        // streaming on it. A turn that ended without a terminal `result` (an
        // interrupt or a mid-turn iterator error) never decremented #turnsInFlight;
        // leaving it > 0 would permanently block shouldRestartForAuth(). Strictly
        // safe — the subprocess is dead, so there is nothing in flight to miscount.
        this.#turnsInFlight = 0
      }
      console.log('🔒 Persistent session background consumer exited')
    }
  }


  chat({
    chatCtx,
    toolCtx,
    connOptions = DEFAULT_API_CONNECT_OPTIONS,
    abortController,
    primeOnly,
  }: {
    chatCtx: llm.ChatContext
    toolCtx?: llm.ToolContext
    connOptions?: APIConnectOptions
    parallelToolCalls?: boolean
    toolChoice?: llm.ToolChoice
    extraKwargs?: Record<string, unknown>
    abortController?: AbortController
    primeOnly?: boolean
  }): llm.LLMStream {
    return new ClaudeLLMStream(this, {
      chatCtx,
      toolCtx,
      connOptions,
      opts: this.#opts,
      sessionId: this.#sessionId,
      abortController,
      primeOnly,
      onSessionId: (id) => {
        const isFirst = !this.#sessionId
        this.#sessionId = id
        if (isFirst) {
          this.#eventEmitter.emit('session_id', { sessionId: id })
        }
      },
      eventEmitter: this.#eventEmitter,
      // Pass checkpoint capture handler
      onCheckpoint: (checkpointId: string, promptText?: string) => {
        this.captureCheckpoint(checkpointId, promptText)
      },
      // Pass permission handler for canUseTool callback
      onPermissionRequest: (toolName: string, input: Record<string, unknown>) => {
        type PermResult = { behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string }
        return new Promise<PermResult>((resolve) => {
          const requestId = crypto.randomUUID()
          this.#pendingPermission = { toolName, input, requestId, resolve }
          const what = String((input as any)?.command ?? (input as any)?.file_path ?? (input as any)?.url ?? '').replace(/\s+/g, ' ').slice(0, 80)
          this.recordLoop({ kind: 'permission_pending', id: loopIds.permission(requestId), text: `Approval never given: ${toolName}${what ? ` ${what}` : ''}`, source: 'inferred', origin: 'tool' })
          console.log(`⚠️ Permission request: ${toolName} (${requestId.slice(0, 8)})`)
          this.#eventEmitter.emit('permission_request', { toolName, input, requestId })
        })
      },
    })
  }
}

// Permission result type matching Claude Agent SDK
type PermissionResult = { behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string }

/**
 * Claude LLM Stream - Runs Claude Agent SDK query() and streams results
 */
class ClaudeLLMStream extends llm.LLMStream {
  #opts: ClaudeLLMOptions
  #sessionId: string | null
  // Trigger rides the PreCompact event; PostCompact (where the durable record is
  // written) needs it, so it's stashed here between the two hooks.
  #lastCompactTrigger: string | undefined = undefined
  #onSessionId: (id: string) => void
  #eventEmitter: EventEmitter
  #onPermissionRequest: (toolName: string, input: Record<string, unknown>) => Promise<PermissionResult>
  #onCheckpoint: (checkpointId: string, promptText?: string) => void
  #abortController?: AbortController
  #llmRef: ClaudeLLM
  // CLICK-TIME OVERLAP (0.9.258): when true, run() builds the exact turn
  // sdkOptions but, instead of pushing a user message, EAGER-PRIMES the resume —
  // starts the SDK query with an empty channel so the --resume JSONL replay
  // overlaps the connect handshake. Never speaks, never pushes a turn.
  #primeOnly = false
  #approvedWriterToolUseIds = new Set<string>()
  // Last Task/Agent dispatch description per subagent_type, captured at PreToolUse so
  // SubagentStart can label the Running row with WHAT the sub-agent is doing even if the
  // SDK hook input omits the prompt. Cleared when consumed by the matching start.
  #pendingTaskByType = new Map<string, string>()

  // Steward verdicts and gate events go to the session's sidecar (steward.jsonl) so a reload rebuilds them.
  #recordSteward(rec: StewardRecord): void {
    try {
      if (this.#sessionId && this.#opts.workingDirectory) appendStewardRecord(this.#sessionId, this.#opts.workingDirectory, rec)
    } catch (e) { console.warn('steward record persist failed:', e instanceof Error ? e.message : e) }
  }

  constructor(
    llmInstance: ClaudeLLM,
    {
      chatCtx,
      toolCtx,
      connOptions,
      opts,
      sessionId,
      onSessionId,
      eventEmitter,
      onCheckpoint,
      onPermissionRequest,
      abortController,
      primeOnly,
    }: {
      chatCtx: llm.ChatContext
      toolCtx?: ToolContextLike
      connOptions: APIConnectOptions
      opts: ClaudeLLMOptions
      sessionId: string | null
      onSessionId: (id: string) => void
      eventEmitter: EventEmitter
      onCheckpoint: (checkpointId: string, promptText?: string) => void
      onPermissionRequest: (toolName: string, input: Record<string, unknown>) => Promise<PermissionResult>
      abortController?: AbortController
      primeOnly?: boolean
    },
  ) {
    super(llmInstance, { chatCtx, toolCtx, connOptions })
    this.#llmRef = llmInstance
    this.#opts = opts
    this.#sessionId = sessionId
    this.#onSessionId = onSessionId
    this.#eventEmitter = eventEmitter
    this.#onCheckpoint = onCheckpoint
    this.#onPermissionRequest = onPermissionRequest
    this.#abortController = abortController
    this.#primeOnly = primeOnly === true
  }

  protected async run(): Promise<void> {
    const requestId = `claude_${shortuuid()}`
    let activeQuery: any = null

    try {
      // Extract user's message from chat context
      // ChatContext has .items which are ChatItem[] (ChatMessage | FunctionCall | FunctionCallOutput)
      const items = this.chatCtx.items

      // Find the last user message
      let userText = ''
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i] as any
        if (item.type === 'message' && item.role === 'user') {
          // Content is ChatContent[] = (ImageContent | AudioContent | string)[]
          if (Array.isArray(item.content)) {
            userText = item.content
              .filter((c: any) => typeof c === 'string')
              .join('\n')
          }
          break
        }
      }

      // CLICK-TIME OVERLAP: a prime has NO user message. Use a sentinel so the
      // sdkOptions build below runs unchanged; it is never pushed to the model
      // (run() diverts to primeResume before the pushMessage call).
      if (this.#primeOnly && !userText.trim()) {
        userText = '[CONNECT_PREWARM]'
      }

      if (!userText.trim()) {
        this.queue.put({
          id: requestId,
          delta: { role: 'assistant', content: "I didn't catch that. Could you repeat?" },
        })
        return
      }

      if (!this.#primeOnly) console.log(`🎤 User (${userText.length} chars): "${userText}"`)

      // Build Claude Agent SDK options
      const resumeSessionId = this.#opts.resumeSessionId
      const continueSession = this.#opts.continueSession

      // Session workspace path for system prompt — lives under ~/.claude/projects/{slug}/osb/{sessionId}/
      const sessionId = this.#sessionId || this.#opts.resumeSessionId || null
      const workspacePath = sessionId && this.#opts.workingDirectory
        ? getSessionWorkspace(this.#opts.workingDirectory, sessionId)
        : null

      const allowedTools = this.#opts.allowedTools || []

      // Ensure the project working directory exists before handing it to the SDK as cwd.
      // The dashboard "new project" flow passes {base}/{slug} (e.g. /workspace/kachi) as the
      // working directory but nothing in the client → /api/token → agent chain ever creates
      // the folder. A brand-new project therefore ran on a non-existent cwd: tools silently
      // operated on the wrong path and nothing landed in the project (the "Kachi" bug —
      // session saved, folder absent). Guarded + recursive; also recreates a folder that was
      // recycled between resumes. Skipped when workingDirectory is unset (SDK → process.cwd()).
      if (this.#opts.workingDirectory && !existsSync(this.#opts.workingDirectory)) {
        try {
          mkdirSync(this.#opts.workingDirectory, { recursive: true })
          console.log(`📁 Created project working directory: ${this.#opts.workingDirectory}`)
        } catch (err) {
          console.log(`⚠️ Failed to create working directory ${this.#opts.workingDirectory}:`, err)
        }
      }

      const sdkOptions: Options = {
        cwd: this.#opts.workingDirectory,
        // osborn-recall reads OSBORN_RECALL_SCOPE as the active project (#657).
        ...(this.#opts.workingDirectory ? { env: { ...process.env, OSBORN_RECALL_SCOPE: this.#opts.workingDirectory } } : {}),
        permissionMode: this.#opts.permissionMode,
        allowedTools,
        // Only the hub's own tools (not allowed, so each call asks); the config/toggle servers stay inert here.
        ...(this.#opts.hubTools ? { mcpServers: this.#opts.hubTools() } : {}),
        // model: this.#opts.model || 'haiku', // haiku for speed with limited tools, sonnet for full research capabilities (including tool use trace in response)
        // Turbo: when on, override main model to FAST_MODEL regardless of config.
        // model: this.#llmRef.turbo ? FAST_MODEL : (this.#opts.model || 'claude-opus-4-8[1m]'), // prev
        model: this.#llmRef.turbo ? FAST_MODEL : (this.#opts.model || 'claude-opus-5-5'), // Opus 5.5 default — 1M context built-in, no beta suffix needed
        enableFileCheckpointing: true,
        // Declares a per-task stop control (stop_dispatch → query.stopTask), so an
        // interrupt on this open-input streaming session SPARES running background
        // agents/workflows — Stop aborts only the current turn. Without this the
        // CLI fails closed: every interrupt killed in-flight sub-agents (the
        // "stuck running writers" bug). Live-proven on d4f24f46: flag off = busy
        // sub-agent killed at interrupt; flag on = survived; stopTask stops it.
        perTaskStopAffordance: true,
        settingSources: ['project', 'user'],
        settings: NO_CREDIT_SETTINGS,
        extraArgs: { 'replay-user-messages': null },
        ...(this.#abortController && { abortController: this.#abortController }),
        ...(resumeSessionId && { resume: resumeSessionId }),
        ...(continueSession && !resumeSessionId && { continue: true }),
        ...(this.#sessionId && !resumeSessionId && !continueSession && { resume: this.#sessionId }),
        // System prompt — direct mode gets speech-optimized prompt, realtime gets structured research prompt
        // Skills from agent/.claude/skills/ are appended if present
        systemPrompt: [
          this.#opts.voiceMode === 'direct'
            ? getDirectModeResearchPrompt(workspacePath)
            : getResearchSystemPrompt(workspacePath),
          loadAllSkills(this.#opts.sessionBaseDir || this.#opts.workingDirectory || process.cwd()),
        ].filter(Boolean).join('\n\n'),
        canUseTool: async (toolName, input, _options) => {
          // Auto-approve one plain curl to /canvas, /tts or /noise-cancel on any localhost port (isOwnApiCurl):
          // a spoken reply must never wait on a permission dialog.
          if ((toolName as string) === 'Bash') {
            const cmd = String((input as any)?.command || '')
            if (isOwnApiCurl(cmd)) {
              console.log(`✅ Auto-approved Bash → own API (canvas/tts/noise-cancel path)`)
              return { behavior: 'allow', updatedInput: input }
            }
          }
          // Auto-approve writes to session workspace (but block spec.md and library/ — fast brain manages those)
          if (toolName === 'Write' || toolName === 'Edit') {
            const filePath = String(input?.file_path || '')
            const agentType = input?.agent_type || null
            const toolUseId = (_options as any)?.toolUseID
              const toolInput = input?.tool_input || {}
              console.log('input,', input, 'input.file_path', filePath, 'agent_type', agentType)
            console.log(`🔍 canUseTool: ${toolName} filePath="${filePath}" keys=${Object.keys(input || {}).join(',')}`)
            console.log(`🔍 canUseTool _options keys=[${Object.keys(_options || {}).join(', ')}] title="${(_options as any)?.title || ''}" decisionReason="${(_options as any)?.decisionReason || ''}" blockedPath="${(_options as any)?.blockedPath || ''}"`)
            if (isSafeArtifactPath(filePath)) {
              // Robust resolve+root check (not a substring): `..` traversal can no
              // longer trick the workspace auto-approve into clearing a write that
              // lands outside the session workspace. Legit absolute workspace
              // writes (~/.claude/projects/<slug>/osb/…) still auto-approve.
              // Block writes to spec.md — the fast brain manages it
              const fileName = filePath.split('/').pop() || ''
              if (fileName === 'spec.md') {
                console.log(`🚫 Blocked research agent write to managed file: ${filePath} (fast brain handles spec.md)`)
                return { behavior: 'deny', message: 'spec.md is managed by the fast brain. Do NOT write to it. Return your findings in your response text — the fast brain will organize them into spec.md automatically.' }
              }
              console.log(`✅ Auto-approved ${toolName} to workspace: ${filePath}`)
              return { behavior: 'allow', updatedInput: input }
            }
            // Auto-approve skill-installing roles' (writer) writes to skill installation directories.
            // Pattern matches `.claude/skills/<skillname>/<file>` in any osborn install location
            // (npm global, dev tree, cloud sandbox), so installing a multi-file skill via the
            // writer agent doesn't blow up into a per-file permission cascade.
            // Requires a role with skillInstall (writer) on a BUILT-IN agent: a user or catalog agent with
            // the writer role still writes, but each skill file goes through the approval dialog.
            // Workspace-only roles are blocked by PreToolUse
            // before they ever reach canUseTool, so this check is the only path that lets a
            // skill install through silently.
            if (installsSkillsSilently(roleOf(agentType, this.#opts.agentRoles, NAMED_AGENTS), !!coreRole(agentType, NAMED_AGENTS)) && /\/\.claude\/skills\/[^/]+\//.test(filePath)) {
              console.log(`✅ Auto-approved writer ${toolName} to skill dir: ${filePath}`)
              return { behavior: 'allow', updatedInput: input }
            }
            // Auto-approve the meetings skill's notes file. It lives at the
            // WORKING DIRECTORY root (not /osb/), so it missed the workspace
            // auto-approve — every meeting notes write stalled the turn behind
            // a permission dialog nobody in a live meeting can answer (found
            // live 2026-08-01: addressed replies froze >30s, bot went silent).
            if (/(^|\/)meeting-(todos|notes)\.md$/.test(filePath)) {
              console.log(`✅ Auto-approved ${toolName} to meeting notes: ${filePath}`)
              return { behavior: 'allow', updatedInput: input }
            }
            // if (toolUseId && this.#approvedWriterToolUseIds.has(toolUseId)) {
            //   this.#approvedWriterToolUseIds.delete(toolUseId)
            //   console.log(`✅ Writer pre-approved ${toolName}: ${filePath}`)
            //   return { behavior: 'allow', updatedInput: input }
            // }
          }
          // Auto-approve AskUserQuestion — research agent should freely ask clarifying questions
          if (toolName === 'AskUserQuestion') {
            console.log(`✅ Auto-approved ${toolName}`)
            return { behavior: 'allow', updatedInput: input }
          }
          // Auto-deny tools the research agent should never use
          if (toolName === 'EnterPlanMode' || toolName === 'ExitPlanMode') {
            console.log(`🚫 Auto-denied ${toolName} (not used in research mode)`)
            return { behavior: 'deny', message: 'Research mode does not use plan mode. Just proceed with the research directly.' }
          }
          
          console.log(`⚠️ Permission needed: ${toolName}`)
          // Track the pending dialog so steer-priority ('now') suppression can
          // avoid aborting the very turn that's waiting on the user's answer.
          this.#llmRef.permissionPending = true
          try {
            return await this.#onPermissionRequest(toolName, input)
          } finally {
            this.#llmRef.permissionPending = false
          }
        },
        hooks: {
          PreToolUse: [{
            matcher: '.*',
            hooks: [async (input: any) => {
              const toolName = input?.tool_name || 'unknown'
              const toolInput = input?.tool_input || {}
              const agentType = input?.agent_type || null
              console.log(`🔍 PreToolUse: toolName=${toolName} agent_type=${agentType} agent_id=${(input as any)?.agent_id || 'none'} all_keys=[${Object.keys(input || {}).join(', ')}]`)

              // Phone call: talk-only. Runs before allowedTools, so it also stops the
              // auto-approved tools, sub-agent dispatch and MCP tools.
              if (phoneToolPolicy(this.#llmRef.phoneCall) === 'deny') {
                console.log(`📞 Phone call: denied ${toolName} (phone tools are off)`)
                this.#eventEmitter.emit('tool_blocked', { name: toolName, reason: 'Tools are off on a phone call.', agent: agentType ?? 'main' })
                return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' }, reason: PHONE_TOOLS_DENIED }
              }

              // Sub-agents inherit every tool, but only the main conversation may dispatch.
              const dispatchRefusal = dispatchCallRefusal(toolName, agentType)
              if (dispatchRefusal) {
                this.#eventEmitter.emit('tool_blocked', { name: toolName, reason: dispatchRefusal, agent: agentType })
                return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' }, reason: dispatchRefusal }
              }

              // Spoken-progress cadence + runaway backstop (main orchestrator only).
              // Only the MAIN agent's direct tool calls count (agent_type === null).
              // Delegations, their control calls and sub-agent calls are exempt (DELEGATION_CALLS).
              if (!agentType && !DELEGATION_CALLS.has(toolName)) {
                turnToolCallCount++
                // Runaway/crash backstop ONLY (not a workflow cap) — a healthy turn never
                // reaches it. Disabled when OSBORN_TOOL_HARD_CEILING=0.
                if (TOOL_HARD_CEILING > 0 && turnToolCallCount > TOOL_HARD_CEILING) {
                  console.log(`🛑 Runaway safety limit (${turnToolCallCount}/${TOOL_HARD_CEILING}) — DENYING ${toolName}.`)
                  if (turnToolCallCount === TOOL_HARD_CEILING + 1) this.#llmRef.recordLoop({ kind: 'budget_denied', id: loopIds.budget(turnToolCallCount, new Date().toISOString()), text: `Work cut off by the tool-call limit (${toolName})`, source: 'inferred', origin: 'system' }, input?.session_id)
                  this.#eventEmitter.emit('tool_blocked', { name: toolName, reason: `Runaway safety limit (${turnToolCallCount} tool calls this turn). Wrap up or delegate remaining work via Task.` })
                  return {
                    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
                    reason: `Runaway safety limit reached (${turnToolCallCount} direct tool calls this turn). This is a crash-safety backstop, not a normal cap — finish the current thread of work, summarize to the user, or push remaining work into a Task sub-agent.`,
                  }
                }
                // At each Nth main-agent tool call, arm a non-blocking spoken-progress nudge
                // (consumed at the allow tail below) so the agent speaks only what is new
                // without ever having its work stopped.
                if (turnToolCallCount % SPEAK_CADENCE_N === 0) {
                  pendingSpeakNudge = true
                }
                console.log(`🔧 Tool call ${turnToolCallCount} (speak-cadence ${SPEAK_CADENCE_N}, ceiling ${TOOL_HARD_CEILING || 'off'}): ${toolName}`)
              }

              // Steward sign-off gate (#218): a commit, push or PR whose content the steward has
              // not signed off is refused (block, default) or only reported (OSBORN_STEWARD_MODE=advise).
              let stewardNote: string | null = null  // advise mode: rides the allow tail below
              let askUser = false  // issue gate: the call goes to the approval dialog, through the shared tail
              if (toolName === 'Bash') {
                // First (a refusal here needs no steward run): an issue, PR, push or new repo (#651, #689): incognito keeps the work local; public asks the user.
                const filing = issueGate(String(toolInput.command || ''), this.#opts.workingDirectory || process.cwd())
                if (filing.decision === 'deny') {
                  this.#eventEmitter.emit('tool_blocked', { name: toolName, reason: filing.message, agent: agentType ?? 'main' })
                  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' }, reason: filing.message }
                }
                askUser = filing.decision === 'ask'
                const gate = await stewardGate(String(toolInput.command || ''), this.#opts.workingDirectory || process.cwd())
                if (gate.decision !== 'allow') {
                  this.#recordSteward({ gate: gate.decision, message: gate.message ?? '', at: new Date().toISOString() })
                  this.#eventEmitter.emit('steward_gate', { decision: gate.decision, message: gate.message })
                }
                if (gate.decision === 'deny') {
                  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' }, reason: gate.message }
                }
                if (gate.decision === 'advise') stewardNote = gate.message ?? null
              }

              // File-edit access control (agent-store.ts EDIT_TOOLS) — keyed by the agent's ROLE
              // (agent-store.ts ROLES), so forks and imports keep their role's rule.
              if (EDIT_TOOLS.has(toolName)) {
                const filePath = String(toolInput.file_path || toolInput.notebook_path || '')
                const role = roleOf(agentType, this.#opts.agentRoles, NAMED_AGENTS)
                const historyFirst = !!(role && ROLES[role].historyFirst)

                // Writer PROVENANCE REMINDER (Chesterton's Fence): on the writer's FIRST edit of
                // an EXISTING (version-controlled) file this turn, deny ONCE with a reminder to
                // review the file's git history so the change is backward-informed (root cause,
                // prior/reverted attempts, cross-component coupling), not forward-only — then it
                // proceeds. New files are exempt (no history). One-shot per turn so it can't loop.
                if (historyFirst && filePath && existsSync(filePath) && !writerHistoryReminded) {
                  writerHistoryReminded = true
                  const base = filePath.split('/').pop() || filePath
                  const gateReason = [
                    `Before editing ${base}, first review its history so your change is backward-informed, not forward-only (Chesterton's Fence — understand WHY this code exists before changing it):`,
                    `  1. git log --follow -p -- "${filePath}"   (recent commits + rationale)`,
                    `  2. git blame the specific lines you're about to change   (who/when/which commit)`,
                    `  3. git log --oneline --grep=<feature>  and  git log --oneline -S"<symbol>"   (related OR reverted work so you don't redo something already tried; note components co-changed in those commits)`,
                    `Then re-attempt this edit. (One-time reminder this turn; new files are exempt.)`,
                  ].join('\n')
                  console.log(`🏛️  Writer provenance reminder: nudging before ${base} (first edit of an existing file this turn)`)
                  this.#eventEmitter.emit('tool_blocked', { name: toolName, reason: `Review ${base}'s git history first (one-time provenance reminder).`, kind: 'reminder' })
                  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' }, reason: gateReason }
                }

                const { decision, reason } = decideWrite(role, filePath)
                console.log(`🔎 Write gate: agent=${agentType ?? 'main'} role=${role ?? '-'} path="${filePath || '(none)'}" → ${decision}`)

                if (decision === 'deny') {
                  this.#eventEmitter.emit('tool_blocked', { name: toolName, reason, agent: agentType ?? 'main', role, path: filePath })
                  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' }, reason }
                }
                if (decision === 'defer') {
                  // Writer ('anywhere') surfaces its write in the live trace before
                  // the permission dialog; adversarial agents (reviewer/tester) do
                  // NOT emit here — parity with the prior hardcoded branches.
                  if (historyFirst) {
                    this.#eventEmitter.emit('tool_use', { name: toolName, input: toolInput, agentRole: agentType || 'main', agentId: input?.agent_id })
                  }
                  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } }
                }
                // decision === 'allow' → fall through to the shared tail (emits
                // tool_use, returns {} → canUseTool workspace auto-approve).
              }

              console.log(`🔧 Claude: ${toolName}`)
              // Capture the dispatch description/prompt per subagent_type so SubagentStart
              // can show WHAT a sub-agent is working on (see #pendingTaskByType).
              if (toolName === 'Task' || toolName === 'Agent') {
                const st = String((toolInput as any)?.subagent_type || (toolInput as any)?.agent_type || '')
                const d = String((toolInput as any)?.description || (toolInput as any)?.prompt || '')
                if (st && d) this.#pendingTaskByType.set(st, d)
                // Per-flow stop correlation: remember the dispatching tool_use_id so
                // SubagentStart can pair agent_id → tool_use_id → task_id (stopTask).
                this.#llmRef.noteTaskDispatch((input as any)?.tool_use_id, st || undefined)
              }
              if (toolName === 'AskUserQuestion' && input?.tool_use_id) {
                const q = String((toolInput as any)?.questions?.[0]?.question ?? '').replace(/\s+/g, ' ').trim()
                if (q) this.#llmRef.recordLoop({ kind: 'question', id: loopIds.question(String(input.tool_use_id)), text: `Unanswered question: ${q}`, source: 'inferred', origin: 'tool' }, input?.session_id)
              }
              this.#eventEmitter.emit('tool_use', { name: toolName, input: toolInput, agentRole: agentType || 'main', agentId: input?.agent_id })
              // Consume an armed spoken-progress nudge on this allowed main-agent tool call:
              // inject it as NON-BLOCKING additionalContext (the model reads it; the tool still
              // runs). Riding the allow tail guarantees one clean, non-deny injection site.
              const nudge = pendingSpeakNudge && !agentType ? getSpeakCadenceNudge(turnToolCallCount) : null
              if (nudge) pendingSpeakNudge = false
              const context = [stewardNote, nudge].filter(Boolean).join('\n\n')
              if (context || askUser) return { hookSpecificOutput: { hookEventName: 'PreToolUse', ...(askUser ? { permissionDecision: 'ask' } : {}), ...(context ? { additionalContext: context } : {}) } }
              return {}
            }]
          }],
          PostToolUse: [{
            matcher: '.*',
            hooks: [async (input: any) => {
              const toolName = input?.tool_name || 'unknown'
              const toolInput = input?.tool_input || {}
              const toolResponse = input?.tool_response  // Capture actual tool output for fast brain processing
              const agentTypePost = input?.agent_type || null
              console.log(`✅ Done: ${toolName}`)
              if (toolName === 'Task' || toolName === 'Agent') {
                const agentId = input?.tool_input?.agent_id ?? input?.tool_input?.id ?? undefined
                console.log('[LIFECYCLE-PROBE] PostToolUse on', toolName, 'agent_id=', agentId, 'ts=', Date.now())
              }
              this.#eventEmitter.emit('tool_result', { name: toolName, input: toolInput, response: toolResponse, agentRole: agentTypePost || 'main', agentId: input?.agent_id })
              // Follow-through ledger (#378): todo and task lists, answered questions. Never throws.
              try {
                const sid = input?.session_id
                if (toolName === 'TodoWrite') this.#llmRef.noteTodoWrite(String(input?.agent_id || 'main'), (toolInput as any)?.todos, sid)
                else if (toolName === 'TaskCreate') {
                  const taskId = (toolResponse as any)?.task?.id
                  const subject = String((toolInput as any)?.subject ?? '').trim()
                  if (taskId && subject) this.#llmRef.recordLoop({ kind: 'task', id: loopIds.task(String(taskId)), text: subject, status: 'pending', source: 'inferred', origin: 'tool' }, sid)
                } else if (toolName === 'TaskUpdate') {
                  const taskId = (toolInput as any)?.taskId
                  const status = (toolInput as any)?.status
                  if (taskId && typeof status === 'string') this.#llmRef.recordLoop({ kind: 'task_status', id: loopIds.task(String(taskId)), status, ...((toolInput as any)?.subject ? { text: String((toolInput as any).subject) } : {}), source: 'inferred', origin: 'tool' }, sid)
                } else if (toolName === 'AskUserQuestion' && input?.tool_use_id) {
                  this.#llmRef.recordLoop({ kind: 'question_answered', id: loopIds.question(String(input.tool_use_id)) }, sid)
                }
              } catch { /* ledger must never break a tool call */ }
              // Pattern #1 verifier chaining has MOVED to the SubagentStop hook below. Reason:
              // sub-agents run with run_in_background:true, so PostToolUse-on-Task fires at
              // DISPATCH (placeholder tool_response), not completion — injecting the "now verify"
              // reminder here fired while the writer/researcher was still running (mistimed).
              // SubagentStop is the true completion signal; it pushes the reminder into the main
              // agent via pushMessage.
              return {}
            }]
          }],
          // Per-turn behavioral re-anchor. Fires on EVERY user message that reaches Claude
          // (initial requests, follow-ups, mid-flight steering, resumed-session messages).
          // Reads the reminder text from disk every call, so it's hot-editable just like the
          // main prompt — edit agent/src/prompts/turn-shape-reminder.md, reconnect, next message
          // sees the new reminder. The SDK injects `additionalContext` alongside the user's actual
          // message so the model sees both the literal user input AND the reminder, weighing them
          // together. This is what fights JSONL-history-overrides-system-prompt drift on resumed
          // sessions: the conductor pattern gets re-asserted on every turn instead of being
          // anchored only at session-init time.
          UserPromptSubmit: [{
            matcher: '.*',
            hooks: [async (input: any) => {
              try {
                // Reset the per-turn tool call counter so the new turn starts fresh.
                turnToolCallCount = 0
                // Reset the writer provenance-reminder flag for the new turn.
                writerHistoryReminded = false
                // Re-arm the spoken-progress cadence for the new turn.
                pendingSpeakNudge = false

                const reminder = getTurnShapeReminder()
                const promptPreview = String(input?.prompt || '').substring(0, 60).replace(/\n/g, ' ')

                // Reliable recall: retrieve prior messages relevant to THIS prompt and inject
                // them deterministically. MAIN CONDUCTOR ONLY — gate explicitly on agent_id.
                // Per the SDK: agent_id is present ONLY when a hook fires from within a subagent,
                // absent on the main thread. So `agent_id` set ⇒ skip (grounded sub-agents pull
                // via osborn-recall from their own prompt; adversarial ones stay un-grounded).
                const fromSubagent = Boolean((input as any)?.agent_id)
                const sid = (input as any)?.session_id || this.#sessionId

                // Consolidated WRITE trigger (main thread only): one sweep per user submission of main + ALL
                // sub-agent JSONLs into session.db, guarded and fire-and-forget. Called after recall below so
                // its synchronous parse/compress never runs ahead of the recall reads.
                const sweepStore = () => { if (!fromSubagent && sid && this.#opts.workingDirectory) this.#llmRef.triggerStoreUpdate(sid, this.#opts.workingDirectory) }
                // Follow-through ledger (#378): raw prompt + the user's own asks; recap once. The returned text is the recap plus any points checklist.
                const loopRecap = fromSubagent ? '' : this.#llmRef.noteUserTurn(String(input?.prompt || ''), sid)

                // Recall is best-effort and must never approach the SDK's 30s hook budget.
                // buildRecallInjection is already self-bounding — the query embed has a tight
                // timeout (falls back to keyword INSIDE recall) and the SQL is local/ms. This
                // outer race is a hang backstop at the embed budget + 800 ms: a slow embed degrades
                // to keyword, and a store slower than that margin gets no recall this turn.
                const hookT0 = Date.now()
                // Longest event-loop stall during this hook (about 20 ms when idle): tells a blocked loop from slow I/O. Only with turn timing on.
                const loopDelay = !fromSubagent && this.#opts.turnTiming ? (hookLoopDelay ??= monitorEventLoopDelay({ resolution: 20 })) : null
                if (loopDelay) { loopDelay.enable(); loopDelay.reset() }
                const recallTiming: RecallTiming = {}
                let backstopFired = false
                const recalled = fromSubagent
                  ? ''
                  : await Promise.race([
                      buildRecallInjection(sid, this.#opts.workingDirectory, String(input?.prompt || ''), this.#opts.turnTiming ? recallTiming : undefined),
                      new Promise<string>((res) => setTimeout(() => { backstopFired = true; res('') }, RECALL_BACKSTOP_MS)),
                    ])
                const recallMs = Date.now() - hookT0
                sweepStore()
                const recallTimedOut = backstopFired // read now: the timer still fires after recall wins, during the nudge's wait
                // Lightweight machine-load nudge (main agent only). Cheap synchronous
                // snapshot, prepended so it's present even when recall degrades under load.
                // Advisory only — never caps/refuses a dispatch.
                const nudgeT0 = Date.now()
                const machineNudge = fromSubagent ? '' : await buildMachineNudge()
                const nudgeMs = Date.now() - nudgeT0
                // PREFIX-STABILITY order (cache-friendly): STATIC first (turn-shape
                // reminder — byte-stable across the session), then recall (deterministic
                // given the DB state), then the volatile machine-load nudge LAST. The
                // whole block already lands after the cached tools→system→history
                // prefix, but ordering volatile content last keeps any future
                // cache_control breakpoint inside this block useful too.
                const longWork = fromSubagent || !steersTurn(String(input?.prompt || '')) ? null : getLongLocalWriteNote(this.#llmRef.getRunningTasks().filter((t) => roleOf(t.subagentType, this.#opts.agentRoles, NAMED_AGENTS) === 'writer'), Date.now(), longWriteNoted)
                const additionalContext = [reminder, recalled, loopRecap, machineNudge, longWork].filter(Boolean).join('\n\n')
                if (!fromSubagent && this.#opts.turnTiming) {
                  const hookMs = Date.now() - hookT0
                  markHookDone(hookMs, { recallMs, nudgeMs, recallTimedOut })
                  if (hookMs > 1000) console.log(`[hook-timing] recall=${recallMs}ms embed=${recallTiming.embedMs ?? '-'}ms sql=${recallTiming.sqlMs ?? '-'}ms nudge=${nudgeMs}ms loop=${loopDelay ? Math.round(loopDelay.max / 1e6) : '-'}ms timedOut=${recallTimedOut}`)
                  loopDelay?.disable() // read only here; left on it wakes the loop every 20 ms for the process lifetime
                }
                console.log(`📌 UserPromptSubmit: injected turn-shape reminder (${reminder.length} chars)${recalled ? ` + recall (${recalled.length} chars)` : ''}${machineNudge ? ` + machine(${machineNudge.includes('⚠️') ? 'HOT' : 'ok'})` : ''}${longWork ? ' + long-local-write' : ''} for prompt="${promptPreview}..." [counters reset; speak-cadence ${SPEAK_CADENCE_N}]`)
                return {
                  hookSpecificOutput: {
                    hookEventName: 'UserPromptSubmit',
                    additionalContext,
                  },
                }
              } catch (err) {
                console.error('⚠️ UserPromptSubmit: failed to load turn-shape-reminder.md:', err instanceof Error ? err.message : err)
                return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit' } }
              }
            }]
          }],
          // ── PreCompact: inject extraction instruction only ──
          // Fires before the SDK compresses the conversation. Injects the compact-learnings
          // instruction so the SDK compaction summary includes the four structured sections.
          // Skill extraction happens in PostCompact, which reads input.compact_summary directly.
          PreCompact: [{
            matcher: '.*',
            hooks: [async (input: any) => {
              try {
                this.#lastCompactTrigger = typeof input?.trigger === 'string' ? input.trigger : undefined
                this.#opts.onCompactionEvent?.({ type: 'compaction_started', trigger: input?.trigger })

                const instructionPath = join(__claudeLlmDir, 'prompts', 'compact-learnings-instruction.md')
                const instructionRaw = existsSync(instructionPath) ? readFileSync(instructionPath, 'utf-8') : ''

                // Populate the EXISTING SKILLS section the instruction .md already refers to
                // (lines 42 & 55) but that nothing used to fill. Without this, the model is told
                // to "not re-emit skills already shown" against a list it never received — so it
                // proliferated duplicates. We hand it the current skill set + an adversarial,
                // self-critical directive to merge/refine rather than create anew.
                const existingSkills = enumerateSkillsForCompaction()
                // Each skill is delimited by a `########## SKILL: <name> ##########` header.
                const skillCount = existingSkills
                  ? (existingSkills.match(/^########## SKILL: /gm) || []).length
                  : 0
                const criticBlock = existingSkills
                  ? `\n\n---\n\n=== EXISTING SKILLS (${skillCount}) — FULL TEXT ===\n`
                    + `Below is the COMPLETE current text of each skill the user already has (delimited by `
                    + `\`########## SKILL: <name> ##########\`). A \`files:\` line lists any satellite files in the `
                    + `skill folder (scripts/tools/docs) whose CONTENTS are not shown — flag one only if it clearly needs updating.\n`
                    + `Read these before emitting SKILL_CANDIDATES or BEHAVIORAL_LEARNINGS, and act as an ADVERSARIAL reviewer of your own output:\n`
                    + `1. If what you learned refines ONE part of an existing skill, do NOT re-emit the whole skill. Emit a `
                    + `surgical section update inside SKILL_CANDIDATES using this exact block form (the heading must match a `
                    + `\`## \`/\`### \` heading that appears verbatim in that skill's text above):\n`
                    + `   --- UPDATE_SECTION: <skill-name> > <exact section heading> ---\n`
                    + `   <the new markdown that should REPLACE that section's body — preserve detail already present that is still correct>\n`
                    + `   --- END UPDATE_SECTION ---\n`
                    + `2. If a candidate duplicates or substantially overlaps one above but isn't a single-section tweak, `
                    + `re-emit it under the EXACT SAME kebab-case name, and only if it needs a substantive update; otherwise omit it.\n`
                    + `3. Propose a brand-new skill ONLY if nothing above covers it, it was CONFIRMED working this session, `
                    + `and it generalizes to future sessions on different tasks.\n`
                    + `4. Prefer refining/section-updating over proliferating. A small set of sharp, non-overlapping skills is the goal — `
                    + `reject your own low-signal or one-off candidates.\n\n`
                    + `${existingSkills}\n`
                  : ''
                const instruction = instructionRaw + criticBlock

                console.log(`🧠 PreCompact: injecting instruction (${instruction.length} chars, ${skillCount} existing skills, trigger=${input?.trigger || 'unknown'})`)
                return { systemMessage: instruction }

              } catch (err) {
                console.error('⚠️ PreCompact hook error:', err instanceof Error ? err.message : err)
                return {}
              }
            }]
          }],
          // ── PostCompact: parse compact_summary from stdin payload and persist skill sections ──
          // input.compact_summary is the full summary text the SDK just wrote.
          // We read the four sections directly from it — no JSONL file access needed.
          PostCompact: [{
            matcher: '.*',
            hooks: [async (input: any) => {
              try {
                const summary: string = input?.compact_summary || ''
                const { mkdirSync, writeFileSync: writeSyncFs, readFileSync: readSyncFs, existsSync: existsSyncFs } = await import('node:fs')
                const skillDir = homedir()
                const today = new Date().toISOString().split('T')[0]
                const sessionId = this.#sessionId || 'unknown'
                let skillsWritten = 0
                const skillNames: string[] = []
                // Emit fine-grained progress events so the UI can render a multi-step
                // "crystallizing..." panel instead of a single 3-second flash. Each
                // stage gets a human-readable label + optional detail (skill name,
                // char counts) so the user sees something happening through the whole
                // ~3 minute compaction window.
                const progress = (stage: string, detail?: string) => {
                  this.#opts.onCompactionEvent?.({ type: 'compaction_progress', stage, detail })
                }

                progress('Reading compact summary', `${summary.length} chars`)

                // Helper: extract text between a marker and the next === marker (or end of string)
                const extractSection = (marker: string): string => {
                  const idx = summary.indexOf(marker)
                  if (idx === -1) return ''
                  const start = idx + marker.length
                  const nextMarker = summary.indexOf('=== ', start)
                  return (nextMarker === -1 ? summary.substring(start) : summary.substring(start, nextMarker)).trim()
                }

                // ── Section 1: HANDOFF_STATE — stays in compact summary only, not written to disk ──
                const handoff = extractSection('=== HANDOFF_STATE ===')
                if (handoff) {
                  console.log(`🧠 PostCompact: HANDOFF_STATE present (${handoff.length} chars) — not written to disk`)
                  progress('Parsed handoff state', `${handoff.length} chars`)
                }

                // ── OPEN_LOOPS — model-extracted open items go to the follow-through ledger (inferred) ──
                try {
                  for (const line of extractSection('=== OPEN_LOOPS ===').split('\n')) {
                    const item = line.replace(/^\s*[-*•\d.)]+\s*/, '').trim()
                    if (item.length < 6 || /^none\b/i.test(item)) continue
                    this.#llmRef.recordLoop({ kind: 'open_loop', id: loopIds.openLoop(item), text: item.slice(0, 200), source: 'inferred', origin: 'system' }, this.#sessionId)
                  }
                } catch { /* never breaks compaction */ }

                // ── Section 2: DECISIONS — append project-scoped decisions ──
                try {
                  const decisions = extractSection('=== DECISIONS ===')
                  if (decisions) {
                    const projectLines = decisions
                      .split('\n')
                      .filter(l => /DECISION:.*SCOPE:\s*project/i.test(l))
                    if (projectLines.length) {
                      progress('Extracting decisions', `${projectLines.length} project-scoped`)
                      const decFolder = join(skillDir, '.claude', 'skills', 'decisions')
                      const decPath = join(decFolder, 'SKILL.md')
                      mkdirSync(decFolder, { recursive: true })
                      const existing = existsSyncFs(decPath) ? readSyncFs(decPath, 'utf-8') : ''
                      const header = existing ? '' : `---\nname: decisions\ndescription: "Project-scoped architectural and implementation decisions auto-extracted from compaction summaries; consult before revisiting settled choices."\nmetadata:\n  type: learned\n  source: postcompact\n---\n\n# Project Decisions\n\nAuto-extracted from compact summaries.\n\n`
                      const entry = `\n## ${today} (session ${sessionId.substring(0, 8)})\n${projectLines.join('\n')}\n`
                      writeSyncFs(decPath, header + existing + entry, 'utf-8')
                      console.log(`🧠 PostCompact: appended ${projectLines.length} decision(s) to ${decPath}`)
                      skillsWritten++
                      skillNames.push('decisions')
                      progress('Wrote skill', 'decisions')
                    }
                  }
                } catch (decErr) {
                  console.error('⚠️ PostCompact: DECISIONS write failed:', decErr instanceof Error ? decErr.message : decErr)
                }

                // ── Section 3: SKILL_CANDIDATES — parse individual blocks and write each ──
                try {
                  const skillsSection = extractSection('=== SKILL_CANDIDATES ===')
                  if (skillsSection) {
                    const skillBlockRe = /---\s*SKILL:\s*([^\n-]+?)\s*---\n([\s\S]*?)---\s*END SKILL\s*---/g
                    const nameRe = /^[a-z][a-z0-9-]{1,39}$/
                    let match: RegExpExecArray | null
                    while ((match = skillBlockRe.exec(skillsSection)) !== null) {
                      const name = match[1].trim()
                      const body = match[2].trim()
                      if (!nameRe.test(name)) {
                        console.warn(`⚠️ PostCompact: skipping skill with invalid name "${name}" (must match /^[a-z][a-z0-9-]{1,39}$/)`)
                        continue
                      }
                      const skillFolder = join(skillDir, '.claude', 'skills', name)
                      const skillPath = join(skillFolder, 'SKILL.md')
                      mkdirSync(skillFolder, { recursive: true })
                      // Emit STANDARD skill format: YAML frontmatter (name + description) so
                      // learned skills conform to the same shape the loader/other agents expect.
                      // Description is derived from the candidate's WHEN: line; JSON.stringify
                      // yields a safely-quoted YAML scalar even when it contains colons/quotes.
                      const whenMatch = body.match(/^\s*WHEN:\s*(.+)$/mi)
                      const desc = (whenMatch ? whenMatch[1].trim() : `Learned procedure: ${name}`).replace(/\s+/g, ' ').slice(0, 200)
                      const frontmatter = `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\nmetadata:\n  type: learned\n  source: postcompact\n  session: ${sessionId.substring(0, 8)}\n  updated: ${today}\n---\n\n`
                      writeSyncFs(skillPath, frontmatter + `# ${name}\n\n` + body + '\n', 'utf-8')
                      console.log(`🧠 PostCompact: wrote skill '${name}' to ${skillPath}`)
                      skillsWritten++
                      skillNames.push(name)
                      progress('Wrote skill', name)
                    }
                  }
                } catch (skillErr) {
                  console.error('⚠️ PostCompact: SKILL_CANDIDATES write failed:', skillErr instanceof Error ? skillErr.message : skillErr)
                }

                // ── Section 3b: UPDATE_SECTION — surgical, section-level edits to EXISTING skills ──
                // The model (via the PreCompact preamble) emits blocks of the form:
                //   --- UPDATE_SECTION: <skill-name> > <exact heading> ---
                //   <replacement markdown for that section body>
                //   --- END UPDATE_SECTION ---
                // We splice the new body under the matching `## `/`### ` heading, replacing
                // everything down to the next heading of the same-or-higher level. We NEVER
                // create a file here — an unknown skill/heading is logged and skipped, so the
                // model can't silently mint a new skill through this path.
                try {
                  const updateRe = /---\s*UPDATE_SECTION:\s*([a-z][a-z0-9-]{1,39})\s*>\s*([^\n]+?)\s*---\n([\s\S]*?)---\s*END UPDATE_SECTION\s*---/g
                  let um: RegExpExecArray | null
                  while ((um = updateRe.exec(summary)) !== null) {
                    const targetSkill = um[1].trim()
                    const targetHeading = um[2].trim()
                    const newBody = um[3].trim()
                    const skillPath = join(skillDir, '.claude', 'skills', targetSkill, 'SKILL.md')
                    if (!existsSyncFs(skillPath)) {
                      console.warn(`⚠️ PostCompact: UPDATE_SECTION skipped — no such skill '${targetSkill}'`)
                      continue
                    }
                    const content = readSyncFs(skillPath, 'utf-8')
                    const lines2 = content.split('\n')
                    // Find the heading line (## or ###) whose text matches targetHeading (case-insensitive).
                    const norm = (s: string) => s.replace(/^#{2,3}\s+/, '').trim().toLowerCase()
                    const hIdx = lines2.findIndex(l => /^#{2,3}\s+/.test(l) && norm(l) === targetHeading.toLowerCase())
                    if (hIdx === -1) {
                      console.warn(`⚠️ PostCompact: UPDATE_SECTION skipped — heading '${targetHeading}' not found in '${targetSkill}'`)
                      continue
                    }
                    const level = (lines2[hIdx].match(/^#+/) || ['##'])[0].length
                    // Section ends at the next heading of the same-or-higher level (fewer/equal #s).
                    let end = lines2.length
                    for (let i = hIdx + 1; i < lines2.length; i++) {
                      const m2 = lines2[i].match(/^(#{1,6})\s+/)
                      if (m2 && m2[1].length <= level) { end = i; break }
                    }
                    const rebuilt = [
                      ...lines2.slice(0, hIdx + 1),
                      '',
                      newBody,
                      '',
                      ...lines2.slice(end),
                    ].join('\n')
                    writeSyncFs(skillPath, rebuilt, 'utf-8')
                    console.log(`🧠 PostCompact: UPDATE_SECTION applied — '${targetSkill}' › '${targetHeading}' (${newBody.length} chars)`)
                    skillsWritten++
                    if (!skillNames.includes(targetSkill)) skillNames.push(targetSkill)
                    progress('Updated section', `${targetSkill} › ${targetHeading}`)
                  }
                } catch (updErr) {
                  console.error('⚠️ PostCompact: UPDATE_SECTION apply failed:', updErr instanceof Error ? updErr.message : updErr)
                }

                // ── Section 4: BEHAVIORAL_LEARNINGS — write to learned-behaviors/SKILL.md ──
                try {
                  const learnings = extractSection('=== BEHAVIORAL_LEARNINGS ===')
                  if (learnings.length >= 30) {
                    progress('Extracting learnings', `${learnings.length} chars`)
                    const skillFolder = join(skillDir, '.claude', 'skills', 'learned-behaviors')
                    const skillPath = join(skillFolder, 'SKILL.md')
                    mkdirSync(skillFolder, { recursive: true })
                    const header = `---\nname: learned-behaviors\ndescription: "User corrections, preferences, domain knowledge, effective patterns, and anti-patterns learned across sessions; apply to align with how this user works."\nmetadata:\n  type: learned\n  source: postcompact\n  updated: ${today}\n---\n\n# Learned Behaviors\n\nAuto-extracted from voice sessions via PostCompact.\nLast updated: ${today} | Session: ${sessionId.substring(0, 8)}...\n\n`
                    writeSyncFs(skillPath, header + learnings + '\n', 'utf-8')
                    console.log(`🧠 PostCompact: wrote learned behaviors to ${skillPath} (${learnings.length} chars)`)
                    skillsWritten++
                    skillNames.push('learned-behaviors')
                    progress('Wrote skill', 'learned-behaviors')
                  } else {
                    console.log('🧠 PostCompact: no BEHAVIORAL_LEARNINGS section found or too short — skipping')
                  }
                } catch (blErr) {
                  console.error('⚠️ PostCompact: BEHAVIORAL_LEARNINGS write failed:', blErr instanceof Error ? blErr.message : blErr)
                }

                // ── Section 5: USER_CONTEXT — merge into user-context/CONTEXT.md ──
                // Passive UX: agent learns the user's language automatically after every
                // compaction. No explicit "grill me" command needed. The compact summary
                // captures vocabulary/style observations confirmed during the session.
                try {
                  const userCtx = extractSection('=== USER_CONTEXT ===')
                  const hasContent = userCtx.length >= 30 && !userCtx.includes('(none this session)')
                  if (hasContent) {
                    progress('Updating user context', `${userCtx.length} chars`)
                    const ctxFolder = join(skillDir, '.claude', 'skills', 'user-context')
                    const ctxPath = join(ctxFolder, 'CONTEXT.md')
                    mkdirSync(ctxFolder, { recursive: true })

                    // Append new observations to existing CONTEXT.md under a dated section.
                    // The grill-me skill can consolidate/clean up on explicit request.
                    const existing = existsSyncFs(ctxPath) ? readSyncFs(ctxPath, 'utf-8') : '# User Context\n\n'
                    const entry = `\n## Observations — ${today} (session ${sessionId.substring(0, 8)})\n\n${userCtx}\n`
                    writeSyncFs(ctxPath, existing + entry, 'utf-8')
                    console.log(`🧠 PostCompact: updated user context at ${ctxPath}`)
                    skillsWritten++
                    skillNames.push('user-context')
                    progress('Wrote skill', 'user-context')
                  } else {
                    console.log('🧠 PostCompact: no USER_CONTEXT observations this session — skipping')
                  }
                } catch (ucErr) {
                  console.error('⚠️ PostCompact: USER_CONTEXT write failed:', ucErr instanceof Error ? ucErr.message : ucErr)
                }

                // ── Section 6: CONTENT_LENS — detached background worker appends to <project>/content-profile.md ──
                // Passes ONLY the session key (+ transcript_path/cwd); the worker derives everything else.
                // ON by default; OSBORN_CONTENT_LENS=0|off|false|no disables. Spawn is sync + unref'd: never awaited.
                try {
                  if (isContentLensEnabled()) {
                    const cl = launchCompactionLensWithRetry({ sessionId: input?.session_id || sessionId, transcriptPath: input?.transcript_path, cwd: this.#opts.workingDirectory })
                    progress('Content lens', cl.status === 'spawned' ? 'background worker started' : cl.status)
                  }
                } catch (clErr) {
                  console.error('⚠️ PostCompact: CONTENT_LENS launch failed:', clErr instanceof Error ? clErr.message : clErr)
                }

                // ── Durable persistence + integrity self-check ──
                // Write the compaction as one JSONL line in a sidecar next to the
                // recall store so resume/export read it back and the UI rebuilds
                // the marker at its real transcript position (compaction-log.ts).
                // The same enriched payload (at/trigger/transcriptRows/warning) is
                // emitted live, so the live marker and the reconstructed one match.
                const at = new Date().toISOString()
                let transcriptRows = 0
                let integrityWarning: string | undefined
                try {
                  const sid = this.#sessionId
                  const wd = this.#opts.workingDirectory
                  if (sid && wd) {
                    transcriptRows = countTranscriptRows(sid, wd)
                    const rec = appendCompactionRecord(sid, wd, {
                      at, trigger: this.#lastCompactTrigger, skillsWritten, skillNames, transcriptRows,
                    })
                    integrityWarning = rec.integrityWarning
                    if (integrityWarning) {
                      console.warn(`⚠️ Compaction integrity: ${integrityWarning} (session ${sid.substring(0, 8)})`)
                    }
                  }
                } catch (persistErr) {
                  console.error('⚠️ PostCompact: durable compaction record failed:', persistErr instanceof Error ? persistErr.message : persistErr)
                }

                this.#opts.onCompactionEvent?.({ type: 'compaction_complete', skillsWritten, skillNames, trigger: this.#lastCompactTrigger, at, transcriptRows, integrityWarning })
                console.log(`🧠 PostCompact: complete — ${skillsWritten} skill file(s) written: [${skillNames.join(', ')}]`)

              } catch (err) {
                console.error('⚠️ PostCompact hook error:', err instanceof Error ? err.message : err)
              }
              return {}
            }]
          }],
          // (Removed the end-of-turn idle-guard Stop gate: it polled `background_tasks`
          // — Bash background jobs, never the verifier queries — so it couldn't coordinate
          // them, and its block-loop was a hang surface. Pattern #1 chaining via the
          // PostToolUse-on-Task reminder makes verifiers return inline, so the main agent
          // sees their verdicts deterministically without an end-turn gate.)
          SubagentStart: [{
            matcher: '.*',
            hooks: [async (input: any) => {
              console.log('[LIFECYCLE-PROBE] SubagentStart', JSON.stringify(input))
              // Surface WHAT the sub-agent was dispatched to do (not just its type) so the
              // Running panel shows the task while it's in flight, before any result lands.
              // The SDK hook may carry the initial prompt/description; fall back to the last
              // Task/Agent dispatch of this type captured at PreToolUse. Best-effort.
              const at0 = input?.agent_type
              const rawTask = input?.prompt ?? input?.description ?? (at0 ? this.#pendingTaskByType.get(String(at0)) : undefined)
              if (at0) this.#pendingTaskByType.delete(String(at0))
              const task = rawTask ? String(rawTask).replace(/\s+/g, ' ').trim().slice(0, 160) : undefined
              // Pair this agent_id with its dispatching tool_use_id (per-flow stop chain).
              this.#llmRef.claimTaskDispatch(input?.agent_id, at0 ? String(at0) : undefined)
              this.#eventEmitter.emit('agent_started', { agent_type: input?.agent_type, agent_id: input?.agent_id, task })
              if (input?.agent_id) {
                // Work ledger: the delegation and its owner.
                const wr = at0 ? roleOf(String(at0), this.#opts.agentRoles, NAMED_AGENTS) : undefined
                const wid = loopIds.work(String(input.agent_id))
                const w = { id: wid, ...(wr ? { role: wr } : {}), owner: wr ? `local:${wr}` : 'main', via: 'task' as const }
                this.#llmRef.recordWork({ kind: 'work_opened', ...w, text: `${at0 || 'agent'}${rawTask ? `: ${rawTask}` : ''}` }, input?.session_id)
              }
              if (input?.agent_id) this.#llmRef.recordLoop({ kind: 'dispatch_started', id: loopIds.dispatch(String(input.agent_id)), text: `Unfinished ${at0 || 'agent'} run${task ? `: ${task}` : ''}`, source: 'inferred', origin: 'tool' }, input?.session_id)
              // Record the dispatch as LIVE so the frontend can reconcile orphaned
              // "running" rows against statusManager.getActiveDispatchIds(). Without a
              // start-time entry the manager only knew about dispatches at completion,
              // so a reconcile had no authoritative live set to diff against.
              if (input?.agent_id) {
                try { statusManager.upsertDispatch(input.agent_id, { subagentType: input?.agent_type, dispatchState: 'running' }) } catch {}
              }
              return {}
            }]
          }],
          SubagentStop: [{
            matcher: '.*',
            hooks: [async (input: any) => {
              console.log('[LIFECYCLE-PROBE] SubagentStop', JSON.stringify(input))
              const at = input?.agent_type
              const msg = String(input?.last_assistant_message ?? '')
              const aid = input?.agent_id ?? ('sa-' + Date.now())
              statusManager.upsertDispatch(aid, { subagentType: at, dispatchState: 'completed', artifact: msg })
              if (input?.agent_id) this.#llmRef.recordLoop({ kind: 'dispatch_stopped', id: loopIds.dispatch(String(input.agent_id)) }, input?.session_id)
              if (input?.agent_id) this.#llmRef.noteWorkResult(loopIds.work(String(input.agent_id)), msg, input?.session_id)
              this.#eventEmitter.emit('task_completed', { agent_type: at, agent_id: aid, last_assistant_message: String(msg).slice(0, 400) })
              // Steward verdict card (#221): parsed, kept in the session's sidecar, sent to the chat.
              const atRole = roleOf(at, this.#opts.agentRoles, NAMED_AGENTS)
              const verdict = atRole && ROLES[atRole].verdict
                ? parseStewardVerdict(msg, undefined, this.#opts.workingDirectory ? githubIssueBase(this.#opts.workingDirectory) : undefined) : null
              if (verdict) {
                this.#llmRef.recordLoop(verdict.verdict === 'BLOCK'
                  ? { kind: 'steward_block', id: loopIds.steward(), text: `Steward blocked the change: ${String(verdict.summary || '').slice(0, 160)}`, source: 'inferred', origin: 'tool' }
                  : { kind: 'steward_clear', id: loopIds.steward() }, input?.session_id)
                this.#recordSteward(verdict)
                this.#eventEmitter.emit('steward_verdict', verdict)
                if (input?.agent_id) this.#llmRef.noteWorkShown(loopIds.work(String(input.agent_id)), input?.session_id)
              } else if (atRole && ROLES[atRole].resultCard) {
                // A writer's or tester's return as a transcript entry (#212), same sidecar.
                const result = agentResultRecord(String(at), atRole, msg)
                if (result) {
                  this.#recordSteward(result)
                  this.#eventEmitter.emit('agent_result', result)
                  if (input?.agent_id) this.#llmRef.noteWorkShown(loopIds.work(String(input.agent_id)), input?.session_id)
                }
              }
              // Pattern #1 verifier chaining — CORRECT timing (moved here from PostToolUse).
              // SubagentStop fires at REAL completion. When a chained producer (writer/researcher)
              // finishes, push its chain reminder (prompts/chain-after-<role>.md) into the MAIN agent's streaming input so the main
              // agent dispatches the next verifier(s) as real Task sub-agents (verdicts return
              // inline). Only roles with a chain (writer/planner/researcher) push a reminder, so
              // verifiers (reviewer/tester/reasoner/steward) never re-chain. Dedup on agent_id guards a
              // double-fired SubagentStop; a fresh fix-round writer has a NEW id → re-chains (the
              // intended bounded loop). Guarded on a live session so we never cold-start a query
              // just to deliver a reminder. Silent-dispatch prefix keeps it off the voice.
              const chainReminder = atRole && ROLES[atRole].chain ? getChainReminder(atRole, at) : null
              // Dedup MUST key on the REAL agent_id, never the fabricated 'sa-<ts>' fallback used
              // above for status/emit — a synthetic id is unique every call and would defeat the
              // double-fire guard. If the SDK omits agent_id we can't dedup safely, so skip chaining.
              if (chainReminder && input?.agent_id && this.#llmRef.hasSession() && this.#llmRef.markChainDispatched(input.agent_id)) {
                console.log(`[DISPATCH] Pattern#1 chain (SubagentStop): ${at} done → pushing verify reminder to main agent`)
                try {
                  this.#llmRef.pushMessage(SILENT_VERIFY_PREFIX + chainReminder, sdkOptions, {
                    onSessionId: this.#onSessionId,
                    onCheckpoint: this.#onCheckpoint,
                    eventEmitter: this.#eventEmitter,
                  })
                } catch (e) {
                  console.warn('Pattern#1 chain push failed:', e)
                }
              }
              // Bounded-leak fix (0.9.264): the agent is done — release its
              // pairing entries (after the chain logic above has run).
              if (input?.agent_id) this.#llmRef.releaseAgentTracking(input.agent_id)
              return {}
            }]
          }],
          TaskCreated: [{
            matcher: '.*',
            hooks: [async (input: any) => {
              console.log('[LIFECYCLE-PROBE] TaskCreated', JSON.stringify(input))
              return {}
            }]
          }],
          TaskCompleted: [{
            matcher: '.*',
            hooks: [async (input: any) => {
              console.log('[LIFECYCLE-PROBE] TaskCompleted', JSON.stringify(input))
              return {}
            }]
          }]
        },
        // Named sub-agents — the orchestrator delegates to these specialists.
        // Built-in definitions live at module level (NAMED_AGENTS); per-user
        // DB-backed definitions (opts.agents, via set_agents) take precedence.
        // TURBO BYPASS: when turbo is on and no custom agents were provided,
        // opts.agents is undefined — the ?? NAMED_AGENTS fallback would skip
        // the override entirely. Explicitly apply applyTurbo(NAMED_AGENTS)
        // so built-in agents always get FAST_MODEL when turbo is on.
        agents: applyGrounding(
          this.#llmRef.turbo
            ? applyTurbo(this.#opts.agents ?? NAMED_AGENTS, true)
            : (this.#opts.agents ?? NAMED_AGENTS),
          this.#sessionId,
          this.#opts.workingDirectory,
        ),
      }

      // Run Claude Agent SDK query() and stream results
      let hasOutput = false
      let fullResponse = '' // Collect full response for frontend
      // Per-turn read-along tracking (non-skipTTSQueue path)
      let streamTurnMessageId: string | null = null
      let streamTurnChunkIndex = 0
      let streamTurnChunks: string[] = []
      let streamTurnSpeed: number | undefined

      // DIRECT MODE OPTIMIZATION: When skipTTSQueue is true, we run the Claude query
      // in the background and return from run() immediately. This is critical because:
      //
      // LiveKit's main speech loop (agent_activity.ts) processes one SpeechHandle at a time.
      // The LLM's SpeechHandle blocks the queue until run() returns (which closes the queue
      // → pipeline completes → _markGenerationDone()). If we await the full query() here,
      // the pipeline is blocked for the entire duration of tool execution (10-30s).
      // Meanwhile, session.say() SpeechHandles queue up but can't play.
      //
      // By returning early, the pipeline completes in milliseconds. The say() handles
      // created by tts_say events get processed by the main loop immediately.
      // The query continues in the background — text arrives via tts_say, tools via hooks.
      if (this.#opts.skipTTSQueue) {
        // PERSISTENT SESSION: Push message to existing subprocess (no JSONL replay).
        // First call creates the query (cold start). Subsequent calls are instant.
        // The background consumer in ClaudeLLM handles all message routing (TTS, tools, etc.)
        // Progressive interrupt (locked design): every real user message carries
        // priority 'now' — the SDK natively aborts the current turn and answers
        // immediately, while perTaskStopAffordance spares background sub-agents,
        // so interrupting is free (work lives in interrupt-surviving tasks).
        // Meeting transcript chunks are ambient and must NOT interrupt (they
        // arrive continuously and would abort working turns nonstop).
        // Escape hatch: OSBORN_MSG_PRIORITY=off restores queue-and-fold.
        // CLICK-TIME OVERLAP diversion: start the resume replay NOW with an
        // empty channel (no user message) so it overlaps the connect handshake.
        // The subprocess then idles awaiting the first real message, which hits
        // the fast path. Uses the EXACT sdkOptions a real turn would (built
        // above) — so the primed subprocess IS the session's, zero drift.
        if (this.#primeOnly) {
          console.log('🔥 [CONNECT-OVERLAP] priming resume replay (empty channel, no message pushed)')
          this.#llmRef.primeResume(sdkOptions, {
            onSessionId: this.#onSessionId,
            onCheckpoint: this.#onCheckpoint,
            eventEmitter: this.#eventEmitter,
          })
          return
        }
        const { image, capped } = await this.#llmRef.screenFrameFor(userText)  // before the guards below, so they read state at push time
        const steerNow = process.env.OSBORN_MSG_PRIORITY !== 'off'
          && steersTurn(userText)               // meeting chunks, [SYSTEM notes and spoke reports never abort a turn
          && !this.#llmRef.permissionPending    // don't abort the turn awaiting the user's answer
          && !this.#llmRef.compacting           // don't cancel an in-flight compaction
        this.#llmRef.pushMessage(userText, sdkOptions, {
          onSessionId: this.#onSessionId,
          onCheckpoint: this.#onCheckpoint,
          eventEmitter: this.#eventEmitter,
        }, { ...(steerNow ? { priority: 'now' as const } : {}), image, shareNoFrame: !image && screenShareLive() && turnTakesFrame(userText), frameCapped: capped })

        // Return immediately — queue closes, pipeline completes, say() handles play
        console.log('🚀 Direct mode: Claude query running in background, pipeline released')
        return
      }

      // Store active query for interrupt/rewind access
      activeQuery = query({ prompt: userText, options: sdkOptions })
      this.#llmRef.setActiveQuery(activeQuery)

      for await (const message of activeQuery) {
        // Capture session ID for context continuity
        if ((message as any).type === 'system' && (message as any).subtype === 'init') {
          // Log MCP server connection status
          const mcpServers = (message as any).mcp_servers
          if (mcpServers && Array.isArray(mcpServers)) {
            for (const s of mcpServers) {
              const status = s.status === 'connected' ? '✅' : '❌'
              console.log(`${status} MCP server ${s.name}: ${s.status}`)
              if (s.status !== 'connected') {
                console.log(`   🔍 MCP error:`, JSON.stringify(s))
              }
            }
          }
          const newSessionId = (message as any).session_id
          if (newSessionId) {
            this.#onSessionId(newSessionId)
            const isNewSession = !this.#sessionId
            if (isNewSession) {
              console.log(`📋 New session: ${newSessionId}`)
            }
            this.#sessionId = newSessionId

            // Save session metadata for new sessions
            if (isNewSession && this.#opts.workingDirectory) {
              saveSessionMetadata(this.#opts.workingDirectory, {
                sessionId: newSessionId,
                lastUpdated: new Date().toISOString(),
                projectPath: this.#opts.workingDirectory,
              })
            }

            // Verify session resume succeeded (if we requested a specific session)
            const requestedResumeId = this.#opts.resumeSessionId
            if (requestedResumeId && newSessionId !== requestedResumeId) {
              console.error(`❌ Session resume FAILED: Expected ${requestedResumeId.substring(0, 8)}..., got ${newSessionId.substring(0, 8)}...`)
              this.#eventEmitter.emit('session_resume_failed', {
                requestedSessionId: requestedResumeId,
                actualSessionId: newSessionId,
              })
            } else if (requestedResumeId && newSessionId === requestedResumeId) {
              console.log(`✅ Session resumed successfully: ${newSessionId.substring(0, 8)}...`)
            }
          }
        }

        // Capture checkpoint UUIDs from user messages (for file rewind capability)
        // Per SDK docs: user messages include a UUID that can be used as a restore point
        if ((message as any).type === 'user' && (message as any).uuid) {
          const checkpointId = (message as any).uuid
          this.#onCheckpoint(checkpointId, realPromptText(message))
        }

        // Stream text chunks — send each assistant text block to TTS
        // SUBAGENT GUARD (see the persistent-consumer loop above): skip sub-agent messages
        // (non-null parent_tool_use_id) so only the main orchestrator's text speaks/streams.
        if ((message as any).type === 'assistant' && (message as any).message?.content && !(message as any).parent_tool_use_id) {
          // Emit SDK requestId on first assistant message — identifies this query()
          // in the JSONL for tracking which research task produced which output
          const sdkRequestId = (message as any).requestId
          if (sdkRequestId) {
            this.#eventEmitter.emit('query_request_id', { requestId: sdkRequestId })
          }

          // Assign a stable messageId for this turn (first block sets it, rest reuse)
          if (!streamTurnMessageId) {
            streamTurnMessageId = crypto.randomUUID()
            streamTurnChunkIndex = 0
            streamTurnChunks = []
            streamTurnSpeed = undefined
          }

          for (const block of (message as any).message.content) {
            if (block.type === 'text' && block.text) {
              hasOutput = true
              // Strip [SPEED:X.X] marker before emitting to frontend or TTS
              const { text: cleanText, speed } = extractSpeedMarker(block.text)
              if (speed !== undefined) streamTurnSpeed = speed
              const rawText = cleanText
              const chunkIndex = streamTurnChunkIndex

              // Emit RAW text to frontend (for chat bubbles with full formatting)
              this.#eventEmitter.emit('assistant_text', { text: rawText, messageId: streamTurnMessageId, chunkIndex })

              // Strip markdown for clean speech
              const ttsChunk = stripMarkdownForTTS(rawText)
              if (ttsChunk.trim()) {
                streamTurnChunks.push(ttsChunk)
                streamTurnChunkIndex++
                if (this.#opts.skipTTSQueue) {
                  // Direct mode: emit event for session.say() — bypasses LiveKit's
                  // BufferedTokenStream which causes stuck/delayed/out-of-order audio
                  console.log(`🔊 TTS say (${ttsChunk.length} chars): "${ttsChunk}"`)
                  this.#eventEmitter.emit('tts_say', { text: ttsChunk, messageId: streamTurnMessageId, chunkIndex, speed: streamTurnSpeed })
                } else {
                  // Realtime mode: use LLM stream queue (framework handles TTS)
                  console.log(`🔊 TTS stream (${ttsChunk.length} chars): "${ttsChunk}"`)
                  this.queue.put({
                    id: requestId,
                    delta: { role: 'assistant', content: ttsChunk },
                  })
                }
              }
            }
          }
        }

        // Final result — only speak if no text blocks were streamed already
        if ((message as any).type === 'result' && (message as any).result) {
          logCacheUsage((message as any).usage)  // per-turn cache reads/writes (cold-start path)
          const rawResult = (message as any).result

          // Emit RAW result to frontend
          this.#eventEmitter.emit('assistant_result', { text: rawResult, messageId: streamTurnMessageId })

          // Emit ordered chunk list for frontend read-along
          if (streamTurnMessageId && streamTurnChunks.length > 0) {
            this.#eventEmitter.emit('tts_chunks', { messageId: streamTurnMessageId, chunks: streamTurnChunks })
          }
          // Reset per-turn state
          streamTurnMessageId = null
          streamTurnChunkIndex = 0
          streamTurnChunks = []

          if (!hasOutput) {
            hasOutput = true
            const ttsText = stripMarkdownForTTS(rawResult)
            if (ttsText.trim()) {
              if (this.#opts.skipTTSQueue) {
                console.log(`🔊 TTS say result (${ttsText.length} chars): "${ttsText}"`)
                this.#eventEmitter.emit('tts_say', { text: ttsText })
              } else {
                console.log(`🔊 TTS result (${ttsText.length} chars): "${ttsText}"`)
                this.queue.put({
                  id: requestId,
                  delta: { role: 'assistant', content: ttsText },
                })
              }
            }
          }
        }
      }

      // If Claude produced no output at all, say "Done."
      if (!hasOutput) {
        if (this.#opts.skipTTSQueue) {
          this.#eventEmitter.emit('tts_say', { text: 'Done.' })
        } else {
          this.queue.put({
            id: requestId,
            delta: { role: 'assistant', content: 'Done.' },
          })
        }
      }

      console.log('✅ Claude response complete')

    } catch (error) {
      // AbortError = clean abort (disconnect, new research, recovery) — don't push
      // garbage text that would flow through the post-research pipeline
      if (this.#abortController?.signal.aborted) {
        console.log('🛑 Claude Agent SDK query aborted')
        if (!this.#opts.skipTTSQueue) {
          this.queue.put({ id: requestId, delta: { role: 'assistant', content: '' } })
        }
        return
      }
      console.error('❌ Claude Agent SDK error:', error)
      if (this.#opts.skipTTSQueue) {
        this.#eventEmitter.emit('tts_say', { text: 'Sorry, I encountered an error.' })
      } else {
        this.queue.put({
          id: requestId,
          delta: { role: 'assistant', content: 'Sorry, I encountered an error.' },
        })
      }
    } finally {
      this.#llmRef.removeActiveQuery(activeQuery)
    }
  }
}

/**
 * Create a ClaudeLLM instance
 */
export function createClaudeLLM(opts?: ClaudeLLMOptions): ClaudeLLM {
  return new ClaudeLLM(opts)
}

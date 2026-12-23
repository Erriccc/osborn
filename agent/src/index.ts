// Load environment variables FIRST before any other imports
import { foldMaintainer, readMaintainer, sponsorView } from './maintainer-optin.js'
import 'dotenv/config'
// Then hydrate volume-persisted user secrets into process.env, BEFORE any
// module that reads its keys at load time (recall-client's RECALL_REGION const,
// claude-auth fallback). Side-effect import — must stay right after dotenv.
import './boot-secrets.js'

import { voice, initializeLogger, type Agent } from '@livekit/agents'
import { CloudTurnDetector } from './turn-detector-shim.js'
import { SayPacer } from './say-pacer.js'
import { runTextTurn } from './text-turn.js'
import { SpeechLead, formatSpeechLead, type LeadSummary } from './speech-lead.js'
import { speechRecord, appendSpeechRecord, type SpeechOutcome, type SpeechParts } from './speech-record.js'
import { staleIdOnConsume, isStaleBlock, heardSlice, playedSeconds, expiredChars, isExpired, isHeardExpired, SUPPRESSED_MAX_AGE_MS, HEARD_MAX_AGE_MS, ReplayScheduler, takePending, settleAfterSay, expireDecision, foldsIntoCut, appendBlock, partitionForReplay, liveBlocks, joinBlocks, totalChars, UnheardGap, type SuppressedBlock } from './stale-turn.js'
import {
  Room, RoomEvent, RemoteParticipant, LocalParticipant, DisconnectReason, ParticipantKind,
} from '@livekit/rtc-node'
import { startScreenCapture, stopScreenCapture, isScreenShareVideo, trackLabel } from './screen-frame.js'
import { AccessToken, type VideoGrant } from 'livekit-server-sdk'
import { cleanupGhostRoom } from './room-ghost.js'

// Initialize logger before anything else
initializeLogger({ pretty: true, level: 'info' })

// Prevent MaxListenersExceededWarning on AbortSignal from Claude SDK query() calls
// Each resumed query() adds listeners to the shared signal; default limit is 10
import { setMaxListeners } from 'node:events'
setMaxListeners(50)

import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'http'
import { WebSocket, WebSocketServer } from 'ws'
import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync, mkdtempSync, cpSync, rmSync, renameSync, statSync, utimesSync, createWriteStream, openSync, readSync, closeSync, fstatSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { getHeapStatistics } from 'node:v8'
import { randomUUID, randomBytes, createHmac } from 'node:crypto'
import { dispatchFieldsOk, resolveDispatchTarget, spokePhoneNotice } from './dispatch.js'
import { dispatchServers } from './dispatch-tool.js'
import { founderServers } from './founder-tool.js'
import { MailDrafts, mailBackendFromEnv } from './mail.js'
import { mailServers } from './mail-tool.js'
import { reachServers } from './reach-user.js'
import { OsbornCapture, captureEnabled, setActiveCapture } from './osborn-capture.js'
import { captureServers } from './osborn-capture-tool.js'
import { FounderAnswers, WorkTaking, frontendFounderClient, unreadItems, unreadWork, workKey, getFounderQueueNote, markTold, type FounderItem } from './founder-queue.js'
import { newCanvasKey, secretMatches, withCanvasKey, canvasRouteAllowed, ttsLineSig } from './canvas-key.js'
import httpProxy from 'http-proxy'
import { createRequire } from 'node:module'

// 0.9.71: createRequire for resolving package.json versions inside ESM
const __sdkVersionRequire = createRequire(import.meta.url)
import { homedir, tmpdir, totalmem, freemem } from 'node:os'
import { readDiskHealth } from './disk-health.js'
import { runDiskCleanupLogged } from './disk-cleanup.js'
import { PassThrough } from 'node:stream'
import { createGunzip } from 'node:zlib'

// Resolve __dirname for this ESM module so we can find sibling files (e.g.
// meeting-output.html) relative to the compiled JS location, NOT process.cwd().
// In production cwd is the user's workspace; the static file lives next to dist/index.js.
const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
import { createPatch } from 'diff'
import { writeSessionSlides } from './session-slides.js'
import { loadConfig, getMcpServers, getEnabledMcpServerNames, getVoiceMode, getDirectConfig, listSessions, listAllClaudeSessions, extractCwd, slugToPath, getClaudeProjectsDir, getSessionDir, invalidateSessionListCache, getMostRecentSessionId, sessionExists, cleanupOrphanedMetadata, getSessionSummary, getConversationHistory, ensureSessionWorkspace, getSessionWorkspace, getMcpServerStatusList, buildMcpServersForKeys, listWorkspaceArtifacts, listLibraryFiles, type VoiceMode, type SessionInfo, type SessionSummary } from './config.js'
import { isSafeArtifactPath } from './lib/safe-artifact-path.js'
import { cleanupHousekeeping } from './housekeeping.js'
import { createSTT, createTTS, voiceProviderFault } from './voice-io.js'
import { listPackets } from './task-packet.js'
import { appendCredits, foldCredits, planAllocation, readCredits } from './credit-ledger.js'
import { createClaudeLLM, NAMED_AGENTS, applyTurbo, requestAuthRestart, NO_CREDIT_SETTINGS } from './claude-llm.js'
import { matchRepos, makeGh } from './repo-match.js'
import { parseFeedRepos, parseSubscription, readFeed } from './feed-fetch.js'
import { SOURCES, loadCatalog, findEntry, installSkill, agentDraft, recommend, skillProvenance, installedIds, findUpdates } from './store-catalog.js'
import { readProjectBacklog, setBacklogState } from './project-backlog.js'
import { parseUserAgents, mergeAgents, describeAgents, describeRoles, coreRole, taskTypeName, AGENT_LIMITS, storeWriteRefusal, storeWriteOriginAllowed, coreSkillNames, PLUGIN_DIR, OSBORN_PLUGINS, skillForkedFrom, forkSkill, removeUserSkill, addUserSkill, readUserSkill, parseFrontMatter, skillHeading, storeName, type AgentDef, type Role } from './agent-store.js'
import { clearPipelineFastBrainSession, prewarmBM25Index, probeFastBrain, fastBrainModelStatus } from './pipeline-fastbrain.js'
import type { FastBrainPanelResult } from './pipeline-direct-llm.js'
import { ensureClaudeAuth, applyAuthFallback, replayInFlightAuth, startClaudeAuthOnDemand, isOnDemandAuthInFlight, probeActiveProviderKey, reresolveAuthBackend, captureAuthBackend, FALLBACK_MODEL_KEY_VARS, type ActiveProvider, type AuthBackendSnapshot, type KeyHealthEntry } from './claude-auth.js'
import { statusManager } from './status-manager.js'
import { linkedRepoFor, outboundText, projectRepoCall } from './follow-through-client.js'
import { loopIds, noticeThrottled, pendingPoints, appendLoopRecord, appendQueuedLoop, markQueuedStarted, pendingDeliveries, staleWork, expiredWork, interruptedWork, readLoopRecords, workLedgerEnabled, projectLedgers, readLoopRecordsAt } from './loops-ledger.js'
import { makeOfferer } from './loops-offer.js'
import { canDemote, decideNextSession, planSwitch, resolveSessionCwd, keepNonConversationItems, recoverySessionId as pickRecoverySessionId, warmParkKey, sessionMessagesDir, createSwitchGuard, scanSlugCwd, connectWorkingDir } from './session-switch.js'
import { confirmGate, dryRunKey, REWIND_PREVIEW_TTL_MS, type RewindPreviewed } from './rewind-confirm.js'
import { createSmitheryProxy, destroySmitheryProxy, parseSmitheryUrl, isSmitheryUrl, SmitheryAuthorizationError } from './smithery-proxy.js'
import { getWorkQueueNote, getAdoptionNote, NO_OWNER_QUESTION_NOTE, DIRECT_MODE_PROMPT, PHONE_PERMISSION_DENIED, getSpokeReport, getUndeliveredNote, getInterruptedWorkNote, getNoiseCancelNote, getDroppedUnspokenNote, getUnheardGapNote, getOpenPointsNote, getTimeBoxWarningNote, getTimeBoxExpiryNote } from './prompts.js'
import { MCP_CATALOG, readApprovalMode, isProjectMode, projectModeOf, readPublicSince, writeApprovalMode, writeProjectMode, writeCrossProjectRecall, isRepoSlug, type ProjectMode } from './config.js'
import { launchLibraryOnSessionEnd, launchLibrarySweep, librarySweepHealth, setLibraryLiveSessions, isContentLensEnabled, launchLoopsFlush, flushLastSessionThenExit } from './content/lens-launch.js'
import { hasContentModelKey } from './content/content-llm.js'
import { resolveIngestConfig } from './content/lens-ingest.js'
import { storeExists, openStore, recentRows, crossProjectRecallState, setCrossProjectRecall } from './session-store.js'
import { readCompactionMarkers } from './compaction-log.js'
import { readStewardRecords, stewardPushRecords, stewardServedRecords } from './steward-verdict.js'
import { createInterimRelay, wordCount } from './interim-relay.js'
import { sessionListEntry, cleanHistoryRows, userEchoText, TypedEchoTracker, ClientNoteQueue, parseFavoriteChanged, parseLegacyFavoriteNotice } from './transcript-wiring.js'
import { getRecallClient } from './recall-client.js'
import { synthMeetingAudio, selectMeetingTtsProviders, isSonioxLimit } from './meeting-tts.js'
import { MeetingTranscriptPoller } from './meeting-transcript-poller.js'
import { envFlagOn, envFlagUnlessOff, envWholeNumber, missingRequiredEnv, parseAecWarmupMs, parseInterruptionMode } from './env-keys.js'
import { requestPhoneCall } from './phone-call-out.js'
import { suggestFromTalk, attentionCards } from './attention-source.js'
import { armPermissionPush, handleWatchAck, setWatchResultHandler, osbornFrontendUrl, notifyPhone, isWatchBridgeEnabled, phonePushPending, settlePermissionPush } from './pushover.js'
import { startWatchGateway } from './watch-gateway.js'
import { noiseGate, isShhCue } from './noise-gate.js'
import { installDuck, DUCK_LEVEL, duckRestoreMs } from './duck.js'
import { meetingAddressing, isRoutableTarget } from './meeting-addressing.js'
import { listSecretStatus, setSecrets, deleteSecret, hydrateSecretsIntoEnv } from './secrets-store.js'
import { AGENT_SELF_IDENTITY, CONNECT_ROOM_MAX_BODY, PHONE_ACTION_TYPES, PHONE_KEYPAD_APPROVALS_ENABLED, PHONE_TOOLS_ENABLED, checkControlSender, handlePhoneKeypad, isPhoneCallLive, isViewerIdentity, MEETING_CANVAS_IDENTITY, roomOccupants, VIEWER_IDENTITY_PREFIX, isPhoneRoomName, phoneAnswerAllowed, phoneRequestRoute, planConnectRoom, readBodyCapped, resolveJoin, userIdFromMetadata } from './data-sender-auth.js'
import { SlotRegistry, buildSlotEnv, cleanUpSlotOnFailure, moveListeners, type SessionSlot as SlotRecord } from './slot-manager.js'
import { PHONE_CODE_HANGUP_GRACE_MS, PHONE_CODE_TIMEOUT_MS, addCodeDigit, checkPhoneCode, heldCode, isPhoneLinePlayer as isLinePlayer, offerPhoneCode, phoneCallerAdmission, phoneCodeAction, removePhoneCaller } from './phone-code.js'
import { alwaysScope, answerPending, answerPendingWithoutId, approvalModeAnnouncement, approvalModeLabel, autoApproval, describePermission, isAlwaysAllowed, isApprovalMode, newSessionAllows, phoneApprovalPrompt, speakablePermission, type ApprovalMode, type PermissionAnswer } from './approval-policy.js'
import { filingOffer, suggestedRepo, sweepDue } from './loops-flush.js'
import { projectIdFor } from './project-id.js'
import { planLinkOffer, runLinkPending, type LinkPending } from './project-link-flow.js'
import { filerDailyCap } from './issue-filer.js'
import { filerRoute } from './filer-model.js'
import { matchTimeBoxCommand, startTimeBox, nextPhase, sayRemaining, remainingMs, sayTimeBoxSet, sayTimeBoxCleared, type TimeBox } from './time-box.js'
import { readbackEnabled } from './readback.js'
import { getReadbackNote } from './prompts.js'
import { matchFilingCommand, planFiling, filingAnswer, sayFilingChanged, noRepoNotice, heldNotice, type FilingPending } from './filing-voice.js'
import { isFilingQuestion, sayFiling, matchVoiceAction, phoneMayChangeMode, promptHeard, sayBlocked, sayModeChanged, sayOutputs, saySessions, sayStatus, saySwitchOutcome, type SessionChoice, type VoiceAction } from './phone-voice-actions.js'
import { readVolumeSyncStatus } from './volume-sync-status.js'
import { llm } from '@livekit/agents'
import { z } from 'zod'
import { closeSessionBounded } from './lib/settle-within.js'
import { markTranscript, markReplay, markUserState, markSay, markAudio } from './turn-timing.js'
import { rambleDelayMs, speechTimeline, speechTimelineHold } from './speech-timeline.js'
import { attention, parseAttention, ATTENTION_TTL_MS } from './attention.js'
import { startSession, finishRecording } from './session-recorder.js'

// ============================================================
// PIPELINE MODE: STT (Deepgram) → Claude Agent SDK → TTS
//   - Full coding capabilities via Claude Agent SDK
//   - Parallel fast brain for session memory recall
//   - Permission system flows to frontend
// ============================================================

// Build an enriched tool-use event for the frontend Logs drawer so it can
// render Claude-style review cards (Read/Edited/Ran with file names, +/- line
// counts, and an expandable diff) instead of a bare tool name. Best-effort:
// any field that can't be derived is simply omitted and the card degrades to
// the tool name. `input` is the raw tool arguments already carried on the
// tool_use/tool_result events emitted by claude-llm.
function buildToolLogEvent(
  name: string,
  input: any,
  status: 'running' | 'completed',
  agentRole: string,
  agentId?: string,
): Record<string, any> {
  // agentId is the sub-agent's id (present only for sub-agent tool calls) — lets the
  // frontend tie this activity to its Running row, not just the Log feed.
  const ev: Record<string, any> = { type: 'tool_use', tool: name, status, agentRole, agentId }
  const inp = input || {}
  const basename = (p: string) => String(p).split('/').pop() || String(p)

  const fp = inp.file_path || inp.path || inp.notebook_path
  if (fp) { ev.filePath = fp; ev.fileName = basename(fp) }
  if (typeof inp.command === 'string') ev.command = inp.command
  if (typeof inp.pattern === 'string') ev.pattern = inp.pattern
  if (typeof inp.url === 'string') ev.url = inp.url
  if (typeof inp.description === 'string') ev.description = inp.description

  try {
    if (name === 'Edit' && typeof inp.old_string === 'string' && typeof inp.new_string === 'string') {
      ev.linesRemoved = inp.old_string ? inp.old_string.split('\n').length : 0
      ev.linesAdded = inp.new_string ? inp.new_string.split('\n').length : 0
      ev.diff = createPatch(ev.fileName || 'edit', inp.old_string, inp.new_string, '', '', { context: 2 })
    } else if (name === 'MultiEdit' && Array.isArray(inp.edits)) {
      let a = 0, r = 0
      const chunks: string[] = []
      for (const e of inp.edits) {
        const o = String(e?.old_string ?? ''), n = String(e?.new_string ?? '')
        r += o ? o.split('\n').length : 0
        a += n ? n.split('\n').length : 0
        chunks.push(createPatch(ev.fileName || 'edit', o, n, '', '', { context: 2 }))
      }
      ev.editCount = inp.edits.length
      ev.linesRemoved = r
      ev.linesAdded = a
      ev.diff = chunks.join('\n')
    } else if (name === 'Write' && typeof inp.content === 'string') {
      ev.linesAdded = inp.content.split('\n').length
      ev.linesRemoved = 0
      ev.diff = inp.content.split('\n').slice(0, 60).map((l: string) => '+' + l).join('\n')
    }
  } catch { /* diff is best-effort — omit on any failure */ }

  return ev
}

// Spoken through session.say when a session resumes; matched in sendAgentTranscript.
const RESUME_GREETING = 'Welcome back! Ready to continue our previous conversation.'

// The reply each chat store request waits for (VoiceRoom askAgent).
const STORE_REPLY_TYPES: Record<string, string> = {
  skill_get: 'skill_content', skill_add: 'skill_add_result', skill_fork: 'skill_fork_result',
  skill_remove: 'skill_remove_result', get_agent_prompt: 'agent_prompt',
}
// Store routes, guarded by storeRefused: writes change the machine's skills; reads carry the
// core prompts, the user's skills and the catalog. Neither answers every site's CORS. The
// room view's token route (#383) is guarded the same way: its token hears every broadcast.
const STORE_WRITE_PATHS = new Set(['/skills/fork', '/skills/remove', '/store/install'])
const STORE_PATHS = new Set([...STORE_WRITE_PATHS, '/packets', '/credits', '/maintainer-runs', '/skills', '/skills/content', '/store/catalog', '/store/entry', '/match/repos', '/feed', '/agents', '/view-token', '/project-filing', '/recall-scope', '/backlog', '/slides'])

// Skills shipped with the package (core: maintained by Voice Native).
const PKG_SKILLS_DIR = join(PLUGIN_DIR, 'skills')
const homeSkillsDir = () => join(homedir(), '.claude', 'skills')

// Load skills list with name + description for frontend display
type SkillListing = { name: string; description: string; folder: string; core: boolean; forkedFrom?: string; installedFrom?: { source: string; repo: string; sha: string } }
function loadSkillsList(agentDir: string): SkillListing[] {
  const homeDir = join(agentDir, '.claude', 'skills')
  const core = coreSkillNames(PKG_SKILLS_DIR)
  const byFolder = new Map<string, SkillListing>()
  // Core skills load from the osborn plugin; a home skill of the same folder name wins.
  for (const skillsDir of [PKG_SKILLS_DIR, homeDir]) {
    if (!existsSync(skillsDir)) continue
    try {
      for (const skillName of readdirSync(skillsDir)) {
        const skillFile = join(skillsDir, skillName, 'SKILL.md')
        if (!existsSync(skillFile)) continue
        const { meta, body } = parseFrontMatter(readFileSync(skillFile, 'utf-8'))
        // Display name: the first # heading outside code (else the folder); description: front matter, else the paragraph after the heading
        const heading = skillHeading(body)
        const name = heading.title || skillName
        const description = typeof meta.description === 'string' && meta.description ? meta.description : heading.paragraph || ''
        const forkedFrom = skillForkedFrom(skillsDir, skillName)
        const installedFrom = skillProvenance(skillsDir, skillName)
        byFolder.set(skillName, { name, description, folder: skillName, core: core.has(skillName), ...(forkedFrom ? { forkedFrom } : {}), ...(installedFrom ? { installedFrom } : {}) })
      }
    } catch (err) {
      console.warn('⚠️ Failed to load skills list:', err)
    }
  }
  return Array.from(byFolder.values())
}

/** Adds, forks or removes a user skill (agent-store.ts rules). The one entry point for the
 *  chat's skill_* data messages (the connected agent) and Settings' /skills/* routes (no room). */
function changeSkill(op: 'add' | 'fork' | 'remove', name: unknown, arg?: unknown): { ok: true } | { error: string } {
  let out: { ok: true } | { error: string }
  try {
    out = op === 'add' ? addUserSkill(homeSkillsDir(), PKG_SKILLS_DIR, name, arg)
      : op === 'fork' ? forkSkill(homeSkillsDir(), PKG_SKILLS_DIR, name, arg)
      : removeUserSkill(homeSkillsDir(), PKG_SKILLS_DIR, name)
  } catch (err) {
    out = { error: err instanceof Error ? err.message : String(err) }
  }
  console.log(`📚 skill ${op} ${storeName(name)}: ${'ok' in out ? 'ok' : out.error}`)
  return out
}

// Generate a short, user-friendly room code
function generateRoomCode(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789'
  let code = ''
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)]
  }
  return code
}

// Parse CLI arguments
function parseArgs(): { roomCode?: string } {
  const args = process.argv.slice(2)
  let roomCode: string | undefined

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--room' && args[i + 1]) {
      roomCode = args[i + 1]
    }
    // Short code detection (e.g., `npm run dev abc123`)
    if (!args[i].startsWith('-') && args[i].length >= 4 && args[i].length <= 10 &&
        !['dev', 'start'].includes(args[i])) {
      roomCode = args[i]
    }
  }

  return { roomCode }
}

// Global error handlers
process.on('unhandledRejection', (reason: any) => {
  const msg = reason?.message || String(reason)
  if (msg.includes('aborted') || msg.includes('AbortError')) {
    console.log('⚠️ LLM request aborted (user interrupted)')
    return
  }
  // Gemini plugin intentionally supersedes generate_reply calls — safe to suppress
  if (msg.includes('Superseded')) {
    console.log('⚠️ generateReply superseded (expected during concurrent injections)')
    return
  }
  // OpenAI race: voice queue fired while server-side VAD already created a response
  if (msg.includes('conversation_already_has_active_response') || msg.includes('active_response')) {
    console.log('⚠️ OpenAI active response collision (will retry on next listening state)')
    return
  }
  // LiveKit SDK internal error after participant disconnect — safe to suppress
  if (msg.includes("reading 'source'") || msg.includes("reading 'type'")) {
    console.log('⚠️ Post-disconnect cleanup error (harmless)')
    return
  }
  // generateReply timeout — realtime LLM called a tool instead of speaking (toolChoice:'none' ignored)
  // or Superseded — new generateReply cancelled a pending one
  if (msg.includes('generateReply timed out') || msg.includes('generation_created') || msg.includes('Superseded')) {
    console.log('⚠️ generateReply failed:', msg.substring(0, 80))
    return
  }
  // AdaptiveInterruptionDetector crash — LiveKit Cloud returns string instead of JSON.
  // SDK handles this internally (retries → VAD fallback). Suppress residual noise.
  if (msg.includes('interruption prediction') || msg.includes('AdaptiveInterruptionDetector')) {
    return
  }
  console.error('❌ Unhandled Rejection:', msg)
})

process.on('uncaughtException', (error) => {
  if (error.message?.includes('aborted') || error.message?.includes('AbortError')) {
    console.log('⚠️ Operation aborted')
    return
  }
  console.error('❌ Uncaught Exception:', error)
})

// Stop signals (Fly stop, Ctrl+C; bin/cli.js forwards both): file the last session's open
// follow-through items, then exit 0. A second signal (a repeated Ctrl+C) quits at once.
let stopSignalled = false
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (stopSignalled) process.exit(sig === 'SIGINT' ? 130 : 143)
    stopSignalled = true
    console.log(`⏻ ${sig}: flushing follow-through, then exiting`)
    void flushLastSessionThenExit(`signal_${sig}`, 0, 1500)
  })
}

// ============================================================
// HTTP API SERVER - Exposes session data to cloud-deployed frontend
// ============================================================

// Module-level room code so the HTTP server can expose it via GET /room-code
let currentRoomCode: string | null = null

// Module-level LiveKit connection state. Shared between main() (which runs the
// connect-with-retry loop) and the /health handler in startApiServer (which
// reports it to the frontend so the user sees a meaningful error instead of a
// dashboard redirect when LiveKit is unreachable / out of quota / etc).
//
// We deliberately do NOT 503 /health on connect failure — Fly's machine
// health-check uses /health, and returning non-2xx triggers a restart loop
// which (a) burns the same failing LiveKit calls every 30s and (b) gets the
// machine killed after 3 failed restarts. By staying 200 OK and surfacing the
// status as a field, we keep the container alive long enough for LiveKit to
// recover (auto-retry) or for the user to read the error and upgrade quota.
const livekitState: {
  status: 'connecting' | 'connected' | 'failed' | 'retrying' | 'idle'
  error: string | null
  errorCode: string | null  // best-effort categorization ('quota_exceeded', 'auth', 'network')
  lastAttemptAt: number | null
  attemptCount: number
} = {
  status: 'connecting',
  error: null,
  errorCode: null,
  lastAttemptAt: null,
  attemptCount: 0,
}

// ── Room-presence lifecycle (2026-06-09) ──────────────────────────────────────
// The agent used to eager-connect to LiveKit on boot and hold the room for the
// machine's entire life. With 1 participant (the agent itself), LiveKit never
// considers the room empty, so it never closes — a single forgotten session
// burned 25h of connection-minutes (room osborn-jzs94j) before we caught it.
//
// Fix: the agent now LEAVES the LiveKit room when no user is present, and only
// rejoins when a user actually connects. Two triggers, both feeding room.disconnect():
//   1. Agent-side "alone" timer — armed in ParticipantDisconnected once a real
//      session has ended; if no user rejoins within ALONE_GRACE_MS, the agent
//      leaves on its own. This is tab-close-proof (does not depend on the
//      frontend's JS still running — the exact gap that let the 25h room linger).
//   2. POST /leave-room — the frontend's explicit "leave" button leaves instantly.
// Rejoin happens via POST /connect-room (frontend connect flow) which re-runs the
// connect-with-retry loop.
//
// `intentionalLeave` distinguishes a voluntary leave from an involuntary LiveKit
// eviction. The ghost-agent fix in RoomEvent.Disconnected auto-rejoins on drop;
// that must NOT fire after a voluntary leave (it would recreate the burn we just
// stopped). The hooks below are populated by main() (which owns `room` and the
// connect-with-retry loop) so the module-level HTTP server can drive them.
let intentionalLeave = false
// Native barge-in duck on the live session's audio output (see duck.ts)
let currentDuck: ReturnType<typeof installDuck> | null = null
let duckRestoreTimer: ReturnType<typeof setTimeout> | null = null
let duckBurstStart = 0 // when the user's current VAD speech began (0 = not speaking)
// phoneRoom: join this caller's room (a phone call) instead of a fresh one.
let connectRoomHook: ((phoneRoom?: string) => Promise<string>) | null = null
// Failed fast-brain lookups are kept out of the chat; the count is on /health, shown in Settings on a cloud machine.
const fastBrainErrors = { count: 0, lastAt: null as string | null }
// Mints a LISTEN-ONLY LiveKit token for the meeting canvas so it can join the
// agent's room and play the agent's REAL TTS audio track — bit-identical to
// the browser voice experience (2026-08-01 quality architecture; replaces the
// synth-file chain when connected). Set from main() where the room name lives.
let canvasTokenHook: (() => Promise<{ token: string; url: string; room: string } | null>) | null = null
// Per-meeting key the canvas page presents to /canvas-token (canvas-key.ts); null when no meeting is live.
let canvasKey: string | null = null
// The live project folder (set in main), for routes that act on the focused project (#685).
let projectDirHook: (() => string) | null = null
// GitHub webhook ping (#993): true when the live session's project files to that repo and a founder read was started.
let founderNudgeHook: ((repo: string) => boolean) | null = null
/** The /project-filing reply: `repo` is the server's confirmed link; the origin or local link is only `offer` (#653). */
async function filingReply(dir: string) {
  const { repo: suggested, via: _via, ...state } = filingState(dir)
  const linked = await linkedFilingState(dir)
  return { ...state, ...(linked.repo ? { repo: linked.repo } : {}), ...(!linked.repo && suggested && !state.offer ? { offer: suggested } : {}), dir }
}
/**
 * Whether the project files to GitHub, its project id and the repo a link would be offered for (`suggestedRepo`: the
 * origin, else the locally confirmed repo). The filing target is the server's confirmed link (#653): `linkedFilingState`.
 */
const filingState = (cwd: string) => {
  const offer = filingOffer(cwd)
  return { on: projectModeOf(cwd) === 'public', projectId: projectIdFor(cwd), ...suggestedRepo(cwd), ...(offer ? { offer } : {}), ...(filerDailyCap() && !filerRoute() ? { blocked: 'no-key' as const } : {}) }
}
/** One /api/project-repo call for a project, with this machine's sync token. */
const projectRepo = (body: Record<string, unknown>, timeoutMs?: number) => projectRepoCall(osbornFrontendUrl(), process.env.OSBORN_SYNC_TOKEN, body, fetch, timeoutMs)
/** A project-repo failure that is the server being out of reach or not for this account, not a refusal of the repo. */
const SERVER_LINK_UNAVAILABLE = /^(no sync token|no frontend url|request failed|http (401|502|503)|http 403: not allowed)/
/** For "is filing on?": the repo the server has confirmed for the project, best effort (none when it cannot be read). */
async function linkedFilingState(cwd: string): Promise<{ on: boolean; repo?: string; offer?: string; blocked?: 'no-key' }> {
  const { on, blocked, offer } = filingState(cwd)
  const repo = await linkedRepoFor(osbornFrontendUrl(), process.env.OSBORN_SYNC_TOKEN, projectIdFor(cwd), fetch, 3000)
  return { on, ...(repo ? { repo } : {}), ...(!repo && offer ? { offer } : {}), ...(blocked ? { blocked } : {}) }
}
/**
 * The one writer of a project's filing setting (Settings route, the Privacy picker, voice): a {repo} links and turns
 * filing on, a {mode} sets it, and public with no repo to file to is refused.
 */
function applyProjectFiling(dir: string, c: { mode: ProjectMode } | { repo: string }, serverLinked = false): { ok: true } | { ok: false; status: 400 | 409 | 500; error: string } {
  if ('repo' in c) {
    if (!isRepoSlug(c.repo)) return { ok: false, status: 400, error: 'repo must look like owner/name' }
    if (!writeProjectMode(dir, 'public', undefined, undefined, c.repo)) return { ok: false, status: 500, error: 'config.yaml could not be written' }
  } else {
    // Public needs a repo to file to (a local link or the origin); the server link itself is confirmed through {repo}.
    const offered = c.mode === 'public' ? filingState(dir) : undefined
    if (offered && !offered.repo && !serverLinked) return { ok: false, status: 409, error: 'no repo to file to: confirm one first' }
    if (!writeProjectMode(dir, c.mode)) return { ok: false, status: 500, error: 'config.yaml could not be written' }
  }
  console.log(`🕶️ Project filing: ${JSON.stringify(filingState(dir))}`)
  return { ok: true }
}
// Read-only room view (#383): what the live session is doing, and with
// `withToken` a hidden, subscribe-only LiveKit token (`viewer-*`) to watch its
// broadcast stream. Null when no room is live. Set from main().
let viewTokenHook: ((withToken: boolean) => Promise<Record<string, unknown> | null>) | null = null
let leaveRoomHook: ((reason: string) => Promise<void>) | null = null
// Hook for the bug-reporter skill. The /report-bug HTTP endpoint validates the
// payload + generates the reportId in the module-level handler, then delegates
// to this hook which lives in main() (where sendToFrontend, currentVoiceMode,
// and currentSession are in scope). The frontend listens for the data channel
// message type 'bug_report' and writes the row to Supabase — same architecture
// as the existing fetch-log/save-log flow so we don't ship Supabase credentials
// to the Fly machine.
let bugReportHook: ((reportId: string, payload: BugReportPayload) => void) | null = null

// Module-scope hook wired by main() once startCodeServer() is defined in its
// closure. The /editor route in startApiServer() calls this to start the IDE
// in the background without depending on main()'s closure directly.
let codeServerStartHook: (() => Promise<void>) | null = null

// ── Model-provider health (module scope — shared between startApiServer + main) ──
// #87: the tier the agent is really answering on + that tier's key self-test. Both
// ride GET /health, so the badge names the real model and a dead key surfaces as
// "No working model" instead of a silent non-reply. Null = not known yet (or an
// ambiguous probe) — never a fabricated verdict.
let agentActiveProvider: ActiveProvider | null = null
let agentKeyHealth: KeyHealthEntry[] | null = null

/**
 * House-tier key self-test (#87) for whichever tier is active, fire-and-forget so
 * it costs the connect path nothing. A user's OWN Anthropic key is skipped — the
 * SDK surfaces its failures directly. Always clears the previous tier's verdict
 * first, so a tier swap cannot leave a stale "No working model" on screen.
 */
function startKeyHealthProbe(): void {
  const provider = agentActiveProvider
  agentKeyHealth = null
  if (provider !== 'zai' && provider !== 'openrouter') return
  void probeActiveProviderKey(provider)
    .then((entry) => {
      // The tier may have changed while this 8s probe was in flight (a sign-in
      // mid-session) — a late verdict for the tier we left is not news.
      if (!entry || agentActiveProvider !== provider) return
      agentKeyHealth = [entry]
      console.log(`${entry.status === 'ok' ? '✅' : '⚠️'} [key-health] ${entry.provider} self-test: ${entry.status}`)
    })
    .catch(() => { /* probe is best-effort — never breaks the session */ })
}

/**
 * Re-resolve the model backend after a live /secrets write, and make the change
 * actually reach running sessions.
 *
 * Three things have to happen together, which is why they live in one helper:
 *   1. re-run the tier ladder, because setSecrets() only touched process.env and
 *      the base URL / model slots were resolved once at bootstrap;
 *   2. bump the auth generation, because a live SDK subprocess inherited the old
 *      env at spawn and would keep talking to the previous provider until it is
 *      cold-started (requestAuthRestart defers that to the next idle turn, so a
 *      turn that is mid-stream is never cut off);
 *   3. refresh the /health badge and re-run the key self-test, so the UI names
 *      the provider that is now answering rather than the one we left.
 *
 * `touched` is the set of keys the write actually changed; a write that touches
 * no routing key (e.g. RECALL_REGION alone) does nothing here.
 */
function applyRoutingChange(touched: string[], before: AuthBackendSnapshot): { provider: ActiveProvider | null; restartScheduled: boolean } {
  // FALLBACK_MODEL_KEY_VARS is the existing registry of keys that decide which
  // backend answers; a write to any of them needs a re-resolve. (Only the
  // /secrets-writable subset can ever appear in `touched`.)
  if (!touched.some((k) => (FALLBACK_MODEL_KEY_VARS as readonly string[]).includes(k))) {
    return { provider: agentActiveProvider, restartScheduled: false }
  }
  // Re-read the keys from the volume store FIRST. A redirect tier forces
  // ANTHROPIC_API_KEY='' into process.env (a set key bypasses ANTHROPIC_AUTH_TOKEN),
  // so without this, un-pinning a provider re-runs the ladder against that '' and
  // strands the user's own Anthropic key until the next reboot. The store is the
  // authoritative copy and setSecrets has already written any new value into it,
  // so this restores the real key without clobbering a freshly written one.
  hydrateSecretsIntoEnv()
  const { after, changed } = reresolveAuthBackend(before)
  // 'none' is an internal "no backend resolved" value, not a provider name — the
  // bootstrap normalises it to null for exactly this reason, and /health +
  // agent_ready would otherwise render a literal "none" pill.
  agentActiveProvider = after === 'none' ? null : after
  if (changed) {
    requestAuthRestart()
    startKeyHealthProbe()
  }
  // The normalised value, so this can never emit the literal 'none' where the
  // early-return branch above emits null.
  return { provider: agentActiveProvider, restartScheduled: changed }
}

// ── IDE reverse-proxy (module scope — shared between startApiServer + main) ──
// code-server runs on 127.0.0.1:8300; the agent proxies it through its own
// public HTTP server so no Cloudflare tunnel is needed.
const IDE_TARGET = 'http://127.0.0.1:8300'
const OSBORN_API_PORT = parseInt(process.env.OSBORN_API_PORT || '8741', 10)

// Dev-domain wildcard subdomain routing.
// When DEV_DOMAIN is set (e.g. "dev.voice-native.com"), requests arriving with
// Host: PORT-APPNAME.dev.voice-native.com are proxied to localhost:PORT at root.
// The fleet router (apps/dev-router) handles TLS + fly-replay to reach this machine;
// the agent only needs to detect the pattern and forward.
const DEV_DOMAIN = process.env.DEV_DOMAIN || ''

function parseDevSubdomainPort(req: { headers: { host?: string; 'fly-replay-src'?: string } }): number | null {
  if (!DEV_DOMAIN) return null

  // Primary: Host header — preserved through fly-replay by Fly
  const hostname = (req.headers.host || '').split(':')[0].toLowerCase()
  const suffix = '.' + DEV_DOMAIN
  if (hostname.endsWith(suffix)) {
    const label = hostname.slice(0, -suffix.length) // e.g. "3000-osborn-abc"
    const dashIdx = label.indexOf('-')
    if (dashIdx > 0) {
      const port = parseInt(label.slice(0, dashIdx), 10)
      if (!isNaN(port) && port > 1024 && port < 65536 && port !== 8300 && port !== OSBORN_API_PORT) {
        return port
      }
    }
  }

  // Fallback: fly-replay-src state field — fleet router encodes "state=port:PORT"
  const replaySrc = req.headers['fly-replay-src'] as string | undefined
  if (replaySrc) {
    const m = replaySrc.match(/state=port:(\d+)/)
    if (m) {
      const port = parseInt(m[1], 10)
      if (!isNaN(port) && port > 1024 && port < 65536 && port !== 8300 && port !== OSBORN_API_PORT) {
        return port
      }
    }
  }

  return null
}

// Route prefixes that belong to the agent itself. The proxy fall-through checks
// this list FIRST so it never intercepts an agent API path.
const AGENT_ROUTE_PREFIXES = [
  '/health', '/founder-nudge', '/sessions', '/skills', '/agents', '/store', '/canvas', '/canvas-token', '/view-token',
  '/canvas-stream', '/events', '/room-code', '/connect-room', '/leave-room',
  '/report-bug', '/restart', '/tts', '/noise-cancel', '/webhook', '/sessions/export',
  '/sessions/import', '/sessions/manifest',
  '/secrets',
  '/editor',
]

// Set true when code-server is confirmed ready; false when stopped/not running.
// Proxy returns 404 while this is false.
let ideProxyEnabled = false

// Bumped on every proxied HTTP request and WS upgrade so the idle watcher sees
// real editor activity rather than code-server log noise.
let ideLastProxiedActivity = 0

// WebSocket proxy for code-server upgrades. Using http-proxy instead of a raw
// net.createConnection splice: the raw byte-splice causes an immediate 1006
// disconnect because it doesn't properly handle the HTTP/1.1 101 framing that
// code-server expects (confirmed: cloudflared works, raw splice does not).
const wsProxy = httpProxy.createProxyServer({ target: IDE_TARGET, ws: true, changeOrigin: true })
wsProxy.on('error', (err, _req, socket) => {
  try { (socket as import('net').Socket)?.destroy() } catch {}
})

// Per-session cookie token minted when code-server becomes ready. The proxy
// gate checks this token via the osborn_ide cookie — only requests carrying a
// valid cookie are forwarded, so a forgotten agent route can never be silently
// swallowed by the IDE proxy. Cleared in stopIde().
let ideSessionToken: string | null = null

// ── /editor access token (closes the unauthenticated-RCE hole) ──────────────
// The agent's HTTP server is public (0.0.0.0:8741 via fly.toml). GET /editor
// used to mint the osborn_ide cookie with NO auth, and code-server runs
// --auth none — so anyone who knew a machine's fly.dev address could open the
// IDE/terminal = remote code execution on the paying owner's machine.
//
// Fix: /editor now requires a short-lived HMAC token. The token is minted with
// OSBORN_SYNC_TOKEN (the per-machine owner secret) and embedded in the ideUrl
// the agent hands back over the LiveKit data channel — which is already
// owner-gated (control commands bound to OSBORN_OWNER_USER_ID). So only the
// owner ever receives a valid token; a direct hit to /editor without it is
// refused. Local dev (no FLY_APP_NAME) is localhost-only and skips the gate.
const EDITOR_TOKEN_TTL_MS = 24 * 60 * 60 * 1000 // long-lived: the URL is owner-only; avoids breaking "open editor later"
function mintEditorToken(): string {
  const secret = process.env.OSBORN_SYNC_TOKEN
  if (!secret) return ''
  const exp = Date.now() + EDITOR_TOKEN_TTL_MS
  const sig = createHmac('sha256', secret).update(`editor:${exp}`).digest('base64url')
  return `${exp}.${sig}`
}
function verifyEditorToken(tok: string | null | undefined): boolean {
  const secret = process.env.OSBORN_SYNC_TOKEN
  if (!secret || !tok) return false // cloud with no secret → fail CLOSED
  const dot = tok.indexOf('.')
  if (dot < 0) return false
  const exp = Number(tok.slice(0, dot))
  if (!Number.isFinite(exp) || exp < Date.now()) return false
  return secretMatches(createHmac('sha256', secret).update(`editor:${exp}`).digest('base64url'), tok.slice(dot + 1))
}

// Cancellation-generation guard for startCodeServer(). Incremented by stopIde()
// every time the IDE is torn down. startCodeServer() captures myGen at entry;
// if ideStartGeneration !== myGen when the poll resolves, the start has been
// superseded (stopIde ran mid-flight) and the result is discarded instead of
// re-enabling the proxy with no participant present.
let ideStartGeneration = 0

// Helper: parse the osborn_ide cookie from a request and return true iff it
// matches the current ideSessionToken (and a token exists).
function hasValidIdeCookie(req: IncomingMessage): boolean {
  if (!ideSessionToken) return false
  const cookieHeader = req.headers.cookie || ''
  for (const part of cookieHeader.split(';')) {
    const [name, ...rest] = part.trim().split('=')
    if (name.trim() === 'osborn_ide' && rest.join('=').trim() === ideSessionToken) {
      return true
    }
  }
  return false
}

// ── Meeting canvas broadcaster ───────────────────────────────────────────────
// The "meeting canvas" is a single webpage Recall renders as the bot's camera +
// microphone (output_media). Recall streams BOTH the page's video (as camera)
// AND its audio (as mic) into the meeting, and grants the page mic access to the
// meeting audio — so ONE page is the bot's face (visuals), voice (TTS it plays),
// and ears. The page connects to GET /canvas-stream (SSE) and receives commands:
//   { kind: 'say',  text }                    → page speaks it → meeting hears it
//   { kind: 'show', mode, title?, items?, url?, text? } → page shows a visual
// Drive it via POST /canvas (director/testing) or pushCanvas() from meeting logic.
type CanvasEvent =
  | { kind: 'say'; text: string }
  | { kind: 'caption'; text: string } // show the spoken text as a caption WITHOUT playing audio (voice is via output_audio)
  | { kind: 'stop' } // interruption — stop any in-flight TTS immediately
  | { kind: 'show'; mode: 'idle' | 'notes' | 'stream' | 'link' | 'web' | 'text'; title?: string; items?: string[]; url?: string; text?: string }
const canvasClients = new Set<ServerResponse>()
let latestCanvasShow: CanvasEvent | null = null // last 'show' so a reconnecting canvas resyncs its visual
function pushCanvas(evt: CanvasEvent): void {
  if (evt.kind === 'show') latestCanvasShow = evt
  const line = `data: ${JSON.stringify(evt)}\n\n`
  for (const res of canvasClients) { try { res.write(line) } catch { canvasClients.delete(res) } }
  const desc = evt.kind === 'say' ? evt.text.slice(0, 60) : evt.kind === 'show' ? evt.mode : evt.kind
  console.log(`🖼️ canvas ${evt.kind}: ${desc} → ${canvasClients.size} client(s)`)
}

// ── Meeting interruption state (module scope — shared by the /canvas HTTP
// handler and the recall speech handler in main()) ──────────────────────────
const meetingBotName = 'Osborn' // the bot's name in the meeting; ignore its own speech_on
// True while the bot's TTS is (probably) still playing into the meeting. Set when
// a /canvas say is pushed; cleared after an estimated duration OR on interruption.
// A HUMAN's speech_on while this is true → interrupt.
let meetingAgentSpeaking = false
let meetingSpeakClearTimer: ReturnType<typeof setTimeout> | null = null
let meetingAgentSpeakingText = ''
// Prepended to the next flush: what the bot was cut off saying + who interrupted
// (same pattern as voice-native interruptions).
let meetingInterruptContext = ''
// Meeting speech QUEUE (0.9.121): serialize output_audio so replies never
// overlap — the Recall-sink equivalent of session.say's SpeechHandle queue.
// Recall's output_audio POST returns on ACCEPT, not on finish, so without this
// two replies (from two flushes, or a streamed multi-chunk reply) play ON TOP
// of each other — the "another voice over it" the user heard. Each utterance
// waits for the prior one's estimated playback before it plays; a generation
// counter (bumped on human interruption / a superseding turn) discards anything
// still queued so the bot never talks over itself or a human.
let meetingSpeakChain: Promise<void> = Promise.resolve()
let meetingSpeakGen = 0
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
// Estimated playback duration of a spoken line: ~2.5 words/sec + ~0.8s Recall
// buffer. Used to hold the speech queue so the next utterance doesn't overlap.
function estimatedSpeechMs(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length
  return Math.min(30_000, 800 + (words / 2.5) * 1000)
}
// Interrupt all meeting speech: bump the generation (drops queued + in-synth
// utterances) and stop any output_audio Recall is currently playing.
function interruptMeetingSpeech(reason: string): void {
  meetingSpeakGen++
  meetingAgentSpeaking = false
  if (meetingSpeakClearTimer) { clearTimeout(meetingSpeakClearTimer); meetingSpeakClearTimer = null }
  const recall = getRecallClient()
  const botId = recall?.getActiveBotIds?.()[0]
  if (recall && botId) void recall.stopOutputAudio(botId)
  console.log(`✋ meeting speech interrupted (${reason}) — queue cleared + output_audio stopped`)
}
// Synthesize speech as MP3 for Recall native output_audio (which requires mp3).
// Soniox REST first (same provider as the voice pipeline), OpenAI fallback only
// if OPENAI_API_KEY is set, else null. See meeting-tts.ts for provider order.
async function synthMp3(text: string): Promise<Buffer | null> {
  const r = await synthMeetingAudio(text)
  return r ? r.audio : null
}

// THE speak path for meetings (2026-08-01): Recall native output_audio FIRST
// (direct, loud, no canvas capture chain), canvas Web-Audio say as FALLBACK.
// THE meeting speak path (2026-08-01, live-verified A/B): VOICE via Recall
// output_audio (reliable, doesn't depend on the headless canvas AudioContext),
// VISUAL caption pushed to the canvas WITHOUT audio (kind:'caption') so the
// bot's camera shows what it's saying — no double-audio. output_audio +
// canvas camera coexist (confirmed: user heard output_audio while the canvas
// was showing). Falls back to canvas 'say' (audio) only if output_audio fails.
function speakIntoMeeting(text: string): Promise<void> {
  if (!text?.trim()) return Promise.resolve()
  // Capture the generation at ENQUEUE time. If an interrupt (or a superseding
  // turn) bumps the gen before this item runs — or mid-synth — we drop it, so
  // the bot never plays a reply the conversation has already moved past.
  const gen = meetingSpeakGen
  const run = meetingSpeakChain.then(async () => {
    if (gen !== meetingSpeakGen) {
      console.log(`🔇 meeting speech superseded — dropping: "${text.slice(0, 40)}"`)
      return
    }
    const recall = getRecallClient()
    const botId = recall?.getActiveBotIds?.()[0]
    if (recall && botId) {
      const mp3 = await synthMp3(text)
      if (gen !== meetingSpeakGen) { console.log(`🔇 meeting speech interrupted mid-synth — dropping: "${text.slice(0, 40)}"`); return }
      if (mp3 && await recall.outputAudio(botId, mp3)) {
        console.log(`📢 spoke via Recall output_audio (${mp3.length}b): "${text.slice(0, 60)}"`)
        pushCanvas({ kind: 'caption', text }) // visual only, no audio
        markMeetingSpeaking(text)
        // Hold the queue for the estimated playback so the NEXT utterance
        // doesn't start on top of this one (POST returns on accept, not finish).
        await sleep(estimatedSpeechMs(text))
        return
      }
    }
    console.log(`📽️ falling back to canvas say (audio): "${text.slice(0, 50)}"`)
    pushCanvas({ kind: 'say', text })
    markMeetingSpeaking(text)
    await sleep(estimatedSpeechMs(text))
  }).catch((e) => { console.warn(`⚠️ meeting speak failed: ${(e as Error).message}`) })
  meetingSpeakChain = run
  return run
}

function markMeetingSpeaking(text: string): void {
  meetingAgentSpeaking = true
  meetingAgentSpeakingText = text
  if (meetingSpeakClearTimer) clearTimeout(meetingSpeakClearTimer)
  const ms = Math.min(30_000, 3_000 + (text.split(/\s+/).length / 2.5) * 1000) // ~2.5 wps + ~3s Recall lag
  meetingSpeakClearTimer = setTimeout(() => { meetingAgentSpeaking = false; meetingAgentSpeakingText = '' }, ms)
}

interface BugReportPayload {
  type: 'bug' | 'feature'
  severity: 'low' | 'medium' | 'high' | 'critical'
  title: string
  description: string
  reproduction_notes?: string
  tags?: string[]
}

function startApiServer(workingDir: string, port: number): void {
  let feedGhCache: ReturnType<typeof makeGh> | undefined
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    // CORS headers for cloud frontend
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
    // Authorization is required for /secrets (Bearer OSBORN_SYNC_TOKEN); without it in the
    // allow-list the browser preflight fails and the dashboard can't read/manage keys.
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    // Store routes (STORE_PATHS) echo only an allowed origin, never '*'.
    if (STORE_PATHS.has((req.url || '/').split('?')[0])) {
      const origin = req.headers.origin
      if (origin && storeWriteOriginAllowed(origin, osbornFrontendUrl())) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin') }
      else res.removeHeader('Access-Control-Allow-Origin')
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const url = new URL(req.url || '/', `http://localhost:${port}`)

    const syncToken = process.env.OSBORN_SYNC_TOKEN
    const forwarded = !!(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'])
    const bearerOk = secretMatches(syncToken ? `Bearer ${syncToken}` : null, req.headers['authorization'])

    // Fail-closed auth for the sensitive session/ops routes. Requires
    // `Authorization: Bearer <OSBORN_SYNC_TOKEN>` whenever we're on a cloud
    // machine (FLY_APP_NAME set) OR a sync token is configured. Local dev with
    // no token stays open. Writes 401 and returns true when NOT authorized, so
    // a caller does `if (unauthorized()) return`. This replaces the old
    // fail-OPEN `if (syncToken) { ... }` pattern (which left these routes wide
    // open on any machine that hadn't set a token).
    const unauthorized = (): boolean => {
      const requireAuth = !!process.env.FLY_APP_NAME || !!syncToken
      if (requireAuth && !bearerOk) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Unauthorized' }))
        return true
      }
      return false
    }

    // Who may call the canvas routes, /noise-cancel and /report-bug: canvasRouteAllowed (canvas-key.ts). The meeting key opens only /canvas-stream and /tts, the two the canvas page uses.
    const canvasRefused = (): boolean => {
      const ok = canvasRouteAllowed({
        bearerOk,
        lineOk: url.pathname === '/tts' && !!syncToken && secretMatches(ttsLineSig(syncToken, url.searchParams.get('text') || ''), url.searchParams.get('sig')),
        key: canvasKey, k: url.pathname === '/canvas-stream' || url.pathname === '/tts' ? url.searchParams.get('k') : null,
        forwarded,
        host: req.headers.host, remote: req.socket.remoteAddress, origin: req.headers.origin as string | undefined,
      })
      if (!ok) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized' })) }
      return !ok
    }

    if (req.method === 'GET' && url.pathname === '/sessions') {
      // Fail-closed in cloud: session lists reach only the owner (via the
      // authenticated /api/agent proxy, which forwards Bearer OSBORN_SYNC_TOKEN).
      // A direct hit to the public fly.dev address is rejected. Local dev
      // (no FLY_APP_NAME) is localhost-only and stays open.
      if (process.env.FLY_APP_NAME && (!syncToken || req.headers['authorization'] !== `Bearer ${syncToken}`)) {
        res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized' })); return
      }
      try {
        const limit = Math.min(parseInt(url.searchParams.get('limit') || '500', 10), 1000)
        const sessions = await listAllClaudeSessions(limit, false, { countInBackground: true })
        const payload = {
          // The agent's working directory at launch — the BASE LAYER of all
          // project organization. The dashboard groups sessions relative to
          // this path: a session whose cwd === baseCwd is a "Workspace"
          // session (the base); a session at `${baseCwd}/<name>` is a
          // project called "<name>". Replaces the dashboard's previously-
          // hardcoded base-path list — agent self-describes its base so
          // the UI doesn't have to keep a sync'd copy.
          baseCwd: workingDir,
          // sessionListEntry carries the L2a preview fields too (title, firstTs,
          // lastActivityAt) so the dashboard can stop deriving them itself.
          sessions: sessions.map(sessionListEntry),
          total: sessions.length,
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(payload))
      } catch (err) {
        console.error('API /sessions error:', err)
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ sessions: [], total: 0, error: 'Failed to list sessions' }))
      }
      return
    }

    if (req.method === 'GET' && url.pathname === '/session-messages') {
      // Prior-conversation hydration for the chat page. The browser calls this at
      // MOUNT, in parallel with the LiveKit connect, so the resumed transcript
      // paints before the voice handshake finishes. Reads the per-session recall
      // store directly (readonly, no JSONL replay) — same source as the
      // data-channel prior_messages push, which remains the fallback for older
      // frontends. Rows carry real timestamps so the UI can date-stamp them.
      // Fail-closed in cloud (real transcript content; owner-only via proxy).
      if (process.env.FLY_APP_NAME && (!syncToken || req.headers['authorization'] !== `Bearer ${syncToken}`)) {
        res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized' })); return
      }
      try {
        const sessionId = url.searchParams.get('session') || ''
        const limit = Math.min(parseInt(url.searchParams.get('limit') || '50', 10), 200)
        if (!sessionId) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'session required' }))
          return
        }
        // Durable compaction markers (sidecar, not the derived store) so a
        // resumed transcript rebuilds every past "Conversation compacted" row at
        // its real position — the store rebuild can't wipe these.
        // Sessions outside the boot project (after a switch, or a reload of one)
        // pass their own cwd; honoured only if the session really lives there.
        const readDir = sessionMessagesDir(sessionId, url.searchParams.get('workingDirectory'), workingDir, sessionExists)
        const compactions = readCompactionMarkers(sessionId, readDir)
        const steward = stewardServedRecords(readStewardRecords(sessionId, readDir))
        const dbPath = storeExists(sessionId, readDir)
        if (!dbPath) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ sessionId, messages: [], compactions, steward }))
          return
        }
        const db = openStore(dbPath, { readonly: true })
        try {
          // Sanitize BEFORE truncating, over-fetching so rows the sanitizer drops
          // (notices, injected blocks) don't shrink the page (L2b).
          const messages = cleanHistoryRows(n => recentRows(db, n, ['user', 'assistant']), limit, 1200)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ sessionId, messages, compactions, steward }))
        } finally { try { db.close() } catch {} }
      } catch (err) {
        console.error('API /session-messages error:', err)
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'failed to read session messages' }))
      }
      return
    }

    if (req.method === 'GET' && url.pathname === '/canvas-token') {
      // Listen-only LiveKit credentials for the meeting canvas (see hook doc). The token hears every
      // broadcast in the room, so only the live meeting's canvas page (its per-meeting key) gets one.
      if (!secretMatches(canvasKey, url.searchParams.get('k'))) {
        res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized' })); return
      }
      const out = canvasTokenHook ? await canvasTokenHook() : null
      if (!out) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'no active room' })); return }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(out))
      return
    }

    // Agent & skill store routes: the chat and Settings both use them (through the
    // authenticated /api/agent proxy in the cloud). JSON in and out.
    const reply = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    // Called past the token gate (unauthorized()); the rules for a machine with no sync token
    // are agent-store.ts storeWriteRefusal (reads skip only the JSON check).
    const storeRefused = (read = false): boolean => {
      const refusal = storeWriteRefusal({ read,
        hasToken: !!syncToken,
        publicDeploy: !!process.env.FLY_APP_NAME || !!process.env.OSBORN_PUBLIC_HOST,
        forwarded,
        host: req.headers.host, remote: req.socket.remoteAddress, origin: req.headers.origin,
        contentType: String(req.headers['content-type'] || ''), frontendUrl: osbornFrontendUrl(),
      })
      if (refusal) reply(refusal.status, { error: refusal.error })
      return !!refusal
    }

    if (req.method === 'GET' && url.pathname === '/view-token') {
      // Owner-only: the token gate, and with no token (local) the store's who-may-ask rules,
      // since a hidden listener hears every broadcast. `?status=1` reads the snapshot without a token.
      if (unauthorized() || storeRefused(true)) return
      const out = viewTokenHook ? await viewTokenHook(url.searchParams.get('status') !== '1') : null
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(out ?? { live: false }))
      return
    }

    if (url.pathname === '/project-filing') {
      // Settings' per-project filing switch (#685): the focused project's state (GET), or on/off (POST {mode}); a first
      // "on" with no repo to file to needs the owner's confirmed {repo}, which also turns filing on.
      if (unauthorized()) return
      const dir = projectDirHook?.() ?? workingDir
      if (req.method === 'GET') {
        if (storeRefused(true)) return
        // `repo` is the server's confirmed link; the origin or local link is only `offer` (#653).
        return reply(200, await filingReply(dir))
      }
      if (req.method !== 'POST') return reply(405, { error: 'method not allowed' })
      if (storeRefused()) return
      let body: any
      try { body = JSON.parse((await readBodyCapped(req.iterator({ destroyOnReturn: false }), 4096)) ?? '') } catch { return reply(400, { error: 'bad request' }) }
      // Filing reads the server's link (#653), so a repo confirmed in Settings is confirmed there first; only then is it saved here.
      if (body?.repo !== undefined) {
        if (!isRepoSlug(body.repo)) return reply(400, { error: 'repo must look like owner/name' })
        const linked = await projectRepo({ action: 'confirm', projectId: projectIdFor(dir), repo: body.repo, confirmed: true })
        // Only a real refusal (repo access, a conflict) stops the save; no server, no token or a non-admin account keeps the local link, which is a suggestion until a server link exists.
        if ('detail' in linked && !SERVER_LINK_UNAVAILABLE.test(linked.detail)) return reply(409, { error: `could not confirm ${body.repo} on the server: ${linked.detail}` })
      }
      const applied = body?.repo !== undefined ? applyProjectFiling(dir, { repo: body.repo })
        : isProjectMode(body?.mode) ? applyProjectFiling(dir, { mode: body.mode }, body.mode === 'public' && !!(await linkedFilingState(dir)).repo) : null
      if (!applied) return reply(400, { error: 'send {mode} or {repo}' })
      if ('error' in applied) return reply(applied.status, { error: applied.error })
      return reply(200, await filingReply(dir))
    }

    if (url.pathname === '/backlog') {
      // The focused project's backlog (#462): every session's follow-through ledger merged (GET), or one item closed (POST {key, state: done|dismissed}).
      if (unauthorized()) return
      const dir = projectDirHook?.() ?? workingDir
      if (req.method === 'GET') {
        if (storeRefused(true)) return
        return reply(200, { dir, items: readProjectBacklog(dir) })
      }
      if (req.method !== 'POST') return reply(405, { error: 'method not allowed' })
      if (storeRefused()) return
      let body: any
      try { body = JSON.parse((await readBodyCapped(req.iterator({ destroyOnReturn: false }), 2048)) ?? '') } catch { return reply(400, { error: 'bad request' }) }
      if (typeof body?.key !== 'string' || (body?.state !== 'done' && body?.state !== 'dismissed')) return reply(400, { error: 'send {key, state: done|dismissed}' })
      if (!setBacklogState(dir, body.key, body.state, 'session')) return reply(409, { error: 'unknown item or no change' })
      return reply(200, { dir, items: readProjectBacklog(dir) })
    }

    if (url.pathname === '/slides') {
      // "Make slides" (#835): POST {session} writes slides.html from that session's spec.md findings into its workspace (the Outputs drawer lists it).
      if (unauthorized()) return
      if (req.method !== 'POST') return reply(405, { error: 'method not allowed' })
      if (storeRefused()) return
      let body: any
      try { body = JSON.parse((await readBodyCapped(req.iterator({ destroyOnReturn: false }), 1024)) ?? '') } catch { return reply(400, { error: 'bad request' }) }
      if (typeof body?.session !== 'string' || !/^[a-zA-Z0-9._-]{1,100}$/.test(body.session)) return reply(400, { error: 'send {session}' })
      const out = writeSessionSlides(projectDirHook?.() ?? workingDir, body.session)
      if (out.ok === false) return reply(out.reason === 'write-failed' ? 500 : 409, { error: out.reason })
      return reply(200, { path: out.path, slides: out.slides, ms: out.ms })
    }

    if (url.pathname === '/recall-scope') {
      // Settings' cross-project recall switch (#657): {on, locked} (GET), or {on} to save (POST). Off by default;
      // OSBORN_CROSS_PROJECT_RECALL, when set, pins it and the save is refused.
      if (unauthorized()) return
      if (req.method === 'GET') {
        if (storeRefused(true)) return
        return reply(200, crossProjectRecallState())
      }
      if (req.method !== 'POST') return reply(405, { error: 'method not allowed' })
      if (storeRefused()) return
      let body: any
      try { body = JSON.parse((await readBodyCapped(req.iterator({ destroyOnReturn: false }), 1024)) ?? '') } catch { return reply(400, { error: 'bad request' }) }
      if (typeof body?.on !== 'boolean') return reply(400, { error: 'send {on: true|false}' })
      if (crossProjectRecallState().locked) return reply(409, { error: 'OSBORN_CROSS_PROJECT_RECALL is set on this machine and overrides this switch' })
      if (!writeCrossProjectRecall(body.on)) return reply(500, { error: 'config.yaml could not be written' })
      setCrossProjectRecall(body.on)
      console.log(`🧠 Cross-project recall: ${body.on ? 'on' : 'off'}`)
      return reply(200, crossProjectRecallState())
    }

    if (req.method === 'GET' && url.pathname === '/skills') {
      if (unauthorized() || storeRefused(true)) return
      // Installed skills — same list the chat's get_skills data-channel message
      // returns, exposed over HTTP so the DASHBOARD (no LiveKit connection) can
      // render the skills manager too. Reads ~/.claude/skills (homedir) — the SINGLE
      // location the agent ingests from (loadAllSkills) and PostCompact writes to.
      // Previously used process.cwd()/.claude/skills, which the agent never read —
      // so UI-created skills were invisible to the agent (the "divergence").
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ skills: loadSkillsList(homedir()) }))
      return
    }

    if (url.pathname === '/skills/content' || (url.pathname.startsWith('/skills/') && STORE_WRITE_PATHS.has(url.pathname))) {
      if (unauthorized()) return
      const name = url.searchParams.get('name')
      if (req.method === 'GET' && url.pathname === '/skills/content') {
        if (storeRefused(true)) return
        const out = readUserSkill(homeSkillsDir(), name)
        return reply('error' in out ? 404 : 200, out)
      }
      if (req.method !== 'POST' || url.pathname === '/skills/content') return reply(405, { error: 'method not allowed' })
      if (storeRefused()) return
      const out = changeSkill(url.pathname === '/skills/fork' ? 'fork' : 'remove', name, url.searchParams.get('to'))
      return reply('ok' in out ? 200 : 400, { ...out, skills: loadSkillsList(homedir()) })
    }

    if (req.method === 'GET' && url.pathname === '/match/repos') {
      // Maintained open-source repos for a topic (#564): public GitHub reads, scored with evidence. Same gate as /store/catalog.
      if (unauthorized() || storeRefused(true)) return
      const topic = (url.searchParams.get('topic') || '').slice(0, 200)
      if (!topic.trim()) return reply(400, { error: 'topic is required' })
      try { return reply(200, await matchRepos(topic, { stack: (url.searchParams.get('stack') || '').slice(0, 200) })) } catch (e) { return reply(502, { error: e instanceof Error ? e.message : String(e) }) }
    }

    if (req.method === 'GET' && url.pathname === '/feed') {
      // Open issues and PRs of the focused project's repo (the server's confirmed link, else the local link, else the folder's github.com origin) plus any `repo` in the query, matching the query's subscription (#568): topic, repo, language; streamer and order=funded match nothing until #563 and #570 supply the data. Read from GitHub on each call, nothing stored. Same gate as /match/repos.
      if (unauthorized() || storeRefused(true)) return
      const feedDir = projectDirHook?.() ?? workingDir
      const repos = parseFeedRepos([(await linkedFilingState(feedDir)).repo ?? suggestedRepo(feedDir).repo ?? '', ...url.searchParams.getAll('repo')])
      if (!repos.length) return reply(200, { entries: [], repos, errors: ['this project has no GitHub repo (no github.com origin, none linked)'] })
      const sub = parseSubscription(url.searchParams)
      if (!sub.topics.length && !sub.repos.length && !sub.languages.length && !sub.streamers.length) return reply(200, { entries: [], repos, errors: [] }) // an empty subscription matches nothing: spare the GitHub calls
      try { return reply(200, await readFeed(feedGhCache ??= makeGh(process.env.GITHUB_TOKEN, fetch, { conditional: true }), repos, [sub], { order: url.searchParams.get('order') === 'funded' ? 'funded' : 'newest' })) } catch (e) { return reply(502, { error: e instanceof Error ? e.message : String(e) }) }
    }

    if (url.pathname.startsWith('/store/')) {
      // Catalog browse/install for the store (same gate as /skills/*). GitHub is
      // read here, never by the browser; installs only take entries from the
      // agent's own cached catalog, by id.
      if (unauthorized()) return
      try {
        if (req.method === 'GET' && storeRefused(true)) return
        if (req.method === 'GET' && url.pathname === '/store/catalog') {
          const src = url.searchParams.get('source')
          const caches = await loadCatalog(src && src !== 'all' ? src.split(',') : null, { refresh: url.searchParams.get('refresh') === '1' })
          const entries = caches.flatMap((c) => c.entries)
          const skills = loadSkillsList(homedir())
          const myAgents = (url.searchParams.get('agents') || '').split(',').map(storeName).filter(Boolean).slice(0, 50)
          const installed = installedIds(entries, new Set(skills.map((s) => s.folder)), url.searchParams.getAll('origin').slice(0, 50))
          // Each store agent row arrives as "<name> <forked_from>"; skills are read from their provenance.
          const rows = url.searchParams.getAll('row').slice(0, 50).map((r) => { const i = r.indexOf(' '); return i > 0 ? { name: storeName(r.slice(0, i)), origin: r.slice(i + 1) } : null }).filter((r) => r?.name && r.origin)
          // Never held up by GitHub: what is not known within 3s shows on a later load (reads are cached).
          const updates = await Promise.race([
            findUpdates(entries, homeSkillsDir(), skills.filter((s) => s.installedFrom).map((s) => s.folder), rows),
            new Promise<[]>((r) => setTimeout(() => r([]), 3000)),
          ])
          const signals = [
            ...skills.map((s) => ({ text: `${s.folder} ${s.name} ${s.description}`, reason: `because you use the ${s.folder} skill` })),
            ...myAgents.map((n) => ({ text: n, reason: `because you have the ${n} agent` })),
            ...(await listAllClaudeSessions(40)).filter((s) => s.title).map((s) => ({ text: s.title!, reason: 'related to your recent sessions' })),
          ]
          return reply(200, {
            sources: caches.map((c) => {
              const s = SOURCES.find((x) => x.id === c.source)!
              return { id: c.source, label: s.label, repo: c.repo, trust: s.trust, sha: c.sha, fetchedAt: c.fetchedAt, count: c.entries.length, ...(c.error ? { error: c.error } : {}), ...(c.note ? { note: c.note } : {}) }
            }),
            entries,
            installed: [...installed],
            updates,
            recommended: recommend(entries, signals, installed),
          })
        }
        if (req.method === 'GET' && url.pathname === '/store/entry') {
          const found = await findEntry(url.searchParams.get('id') || '')
          if (!found) return reply(404, { error: 'not in the catalog' })
          // An agent's detail carries the draft it would install as (its starting role included).
          return reply(200, { entry: found.entry, content: found.body, ...(found.entry.kind === 'agent' ? { draft: agentDraft(found.entry, found.body) } : {}) })
        }
        if (req.method === 'POST' && url.pathname === '/store/install') {
          if (storeRefused()) return
          const found = await findEntry(url.searchParams.get('id') || '')
          if (!found) return reply(404, { error: 'not in the catalog' })
          // Install what was reviewed: the card carries the entry's rev (its text and file list).
          const reviewed = url.searchParams.get('rev')
          if (reviewed && reviewed !== found.entry.rev) return reply(409, { error: 'This entry changed upstream since you viewed it. Refresh and review it again.' })
          // An agent whose prompt is over the limit is refused, never cut: what was reviewed is what installs.
          if (found.entry.kind === 'agent' && found.body.length > AGENT_LIMITS.prompt) return reply(400, { error: `this agent's prompt is ${found.body.length} characters; the limit is ${AGENT_LIMITS.prompt}` })
          if (found.entry.kind === 'agent') return reply(200, { draft: agentDraft(found.entry, found.body) })
          // update=1 replaces the copy this entry installed before (one-click update).
          const out = await installSkill(found.entry, homeSkillsDir(), coreSkillNames(PKG_SKILLS_DIR), undefined, { update: url.searchParams.get('update') === '1' })
          return reply('ok' in out ? 200 : 400, { ...out, skills: loadSkillsList(homedir()) })
        }
        return reply(404, { error: 'not found' })
      } catch (e) {
        return reply(502, { error: e instanceof Error ? e.message : 'store request failed' })
      }
    }

    if (req.method === 'GET' && url.pathname === '/packets') {
      // Task packets (#571) in the focused project's .osborn/packets: each with its refusals, a valid one with the hash an approval will bind to (not enforced yet; no client reads this).
      if (unauthorized() || storeRefused(true)) return
      return reply(200, { packets: listPackets(projectDirHook?.() ?? workingDir, NAMED_AGENTS) })
    }

    if (req.method === 'GET' && url.pathname === '/credits') {
      // Donation credits (#570): the balance and per-donation ledger folded from the focused project's log (creditsFile, under $OSBORN_HOME). GET reads; POST (below) only sets credit aside. Nothing writes `donate` yet (no payment webhook).
      if (unauthorized() || storeRefused(true)) return
      const { entries, refused } = readCredits(projectDirHook?.() ?? workingDir)
      const state = foldCredits(entries)
      return reply(200, refused ? { ...state, errors: [`credit log ${refused}`] } : state)
    }

    if (req.method === 'POST' && url.pathname === '/credits') {
      // Set a donation's unallocated credit aside for a route, or split it by percent (#565). Only `allocate` is written here: a `donate` comes from the payment webhook alone.
      if (unauthorized() || storeRefused()) return
      let body: any
      try { body = JSON.parse((await readBodyCapped(req.iterator({ destroyOnReturn: false }), 4096)) ?? '') } catch { return reply(400, { error: 'bad request' }) }
      const dir = projectDirHook?.() ?? workingDir
      const { entries, refused } = readCredits(dir)
      if (refused) return reply(409, { error: `credit log ${refused}` })
      const plan = planAllocation(entries, body ?? {})
      if ('error' in plan) return reply(400, { error: plan.error })
      try { appendCredits(dir, plan.entries) } catch { return reply(500, { error: 'credit log could not be written' }) }
      return reply(200, foldCredits([...entries, ...plan.entries]))
    }

    if (req.method === 'GET' && url.pathname === '/maintainer-runs') {
      // Maintainer top-up (#567): opt-ins, declines and funded runs folded from the focused project's log (maintainerFile, under $OSBORN_HOME). Read-only; nothing writes the log yet.
      if (unauthorized() || storeRefused(true)) return
      const { entries, refused } = readMaintainer(projectDirHook?.() ?? workingDir)
      const state = foldMaintainer(entries)
      return reply(200, { ...state, runs: sponsorView(state), errors: refused ? [`maintainer log ${refused}`] : state.errors })
    }

    if (req.method === 'GET' && url.pathname === '/agents') {
      // Core sub-agents from claude-llm.ts NAMED_AGENTS (the same object the SDK
      // query uses), with prompts so the store can show and fork them — so gated
      // like the other store routes (the chat and Settings go through /api/agent).
      if (unauthorized() || storeRefused(true)) return
      return reply(200, { agents: describeAgents(NAMED_AGENTS, null, {}, true), ...describeRoles() })
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      // Include osborn version — primary signal used by machines.readInstalledOsbornVersion()
      // to detect which agent version is running. Without this the consumer falls back to
      // parsing the Docker image tag (e.g. ":latest" → rejected) and returns null, which
      // breaks the dashboard's version badge + the upgrade-needed comparison.
      // Read once at module load? No — package.json is small and resolveFromPackage() handles
      // both `dist/` (installed) and `src/` (local dev) layouts.
      let version: string | undefined
      try {
        // Walk up from this file's dirname to find package.json. Works whether running
        // from src/ (tsx local dev) or dist/ (compiled npm install).
        const { readFileSync } = await import('node:fs')
        const { join } = await import('node:path')
        for (const rel of ['../package.json', '../../package.json']) {
          try {
            const pkg = JSON.parse(readFileSync(join(__dirname, rel), 'utf8'))
            if (pkg.name === 'osborn' && pkg.version) { version = pkg.version; break }
          } catch { /* try next */ }
        }
      } catch { /* version optional */ }

      // System memory snapshot — use os.totalmem/freemem for WHOLE-MACHINE
      // stats (the OOM killer watches these, not per-process RSS). processRssMb
      // is additive: useful for spotting leaks but never the headline number.
      const totalMb = Math.round(totalmem() / 1024 / 1024)
      const freeMb  = Math.round(freemem()  / 1024 / 1024)
      const usedMb  = totalMb - freeMb
      const availableMb = freeMb
      const usedPct = Math.round((usedMb / totalMb) * 100)
      const processRssMb = Math.round(process.memoryUsage().rss / 1024 / 1024)

      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        status: 'ok',
        workingDir,
        version,
        fastBrain: { errors: fastBrainErrors.count, lastErrorAt: fastBrainErrors.lastAt, ...fastBrainModelStatus() },
        // Library: is it on, can it call the model, does it reach /library. Public: counts, times and codes only.
        library: {
          enabled: isContentLensEnabled(),
          modelKey: hasContentModelKey(),
          ingest: (() => { const c = resolveIngestConfig(); return 'reason' in c ? (c.reason === 'no-key' ? 'no-anon-key' : c.reason) : 'on' })(),
          // Last launches, the worker's step outcome, the sweep's backlog and result, the last worker failure.
          ...librarySweepHealth(),
        },
        // WHERE this machine physically runs — Fly sets FLY_REGION (e.g. 'ord').
        // The dashboard maps it to a city ("Chicago") so the user always knows
        // the machine's location, not just their own clock. Null in local dev.
        region: process.env.FLY_REGION || null,
        // LiveKit subsystem status — frontend can use this to surface a real
        // error instead of treating the sandbox as totally broken. The HTTP
        // status code stays 200 so Fly health-check stays green and the
        // container isn't restart-looped while LiveKit is unreachable.
        livekit: {
          status: livekitState.status,
          error: livekitState.error,
          errorCode: livekitState.errorCode,
          attemptCount: livekitState.attemptCount,
          lastAttemptAt: livekitState.lastAttemptAt,
        },
        // Whole-machine memory — what the OOM killer watches. All values in MB.
        memory: { totalMb, usedMb, availableMb, usedPct, processRssMb },
        // The volume holding user data (#429); null when unreadable.
        disk: readDiskHealth(workingDir),
        // The entrypoint's boot-time volume sync to the image's osborn (null off a sandbox):
        // a failed update reads why here (disk_full / npm_failed, free vs needed MB).
        volumeSync: readVolumeSyncStatus(),
        // #87: the tier actually answering + its key self-test. `provider` is the
        // LIVE reading — agent_ready fires once, so it goes stale the moment a
        // mid-session sign-in swaps the tier.
        ...(agentActiveProvider ? { provider: agentActiveProvider } : {}),
        ...(agentKeyHealth ? { keyHealth: agentKeyHealth } : {}),
      }))
      return
    }

    // POST /webhook/recall — Recall.ai real-time transcript webhooks
    if (req.method === 'POST' && url.pathname === '/webhook/recall') {
      // Respond 200 immediately — never block or Node delays next webhooks
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{"ok":true}')

      let body = ''
      req.on('data', (chunk: Buffer) => { body += chunk.toString() })
      req.on('end', () => {
        try {
          const payload = JSON.parse(body)
          // 0.9.86: log every receipt so we can SEE what Recall streams
          // (event type + word count) — the handler was silent, making it
          // impossible to tell whether webhooks arrive or are just filtered.
          const evt = payload?.event ?? 'unknown'
          const wc = (payload?.data?.data?.words ?? []).length
          console.log(`📨 Recall webhook: event=${evt} words=${wc}`)
          const recall = getRecallClient()
          if (recall) recall.handleWebhook(payload)
        } catch (e) {
          console.error('Recall webhook parse error:', e)
        }
      })
      return
    }


    // GET /room-code — LEGACY (0.9.83). Returns the LAST-CREATED full room NAME
    // (not a short code anymore) so old frontends that fetch this before joining
    // keep working during rollout. New frontends should instead call
    // POST /connect-room and use the returned { roomName }. Kept as a fallback.
    if (req.method === 'GET' && url.pathname === '/room-code') {
      if (unauthorized() || storeRefused(true)) return
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ roomCode: currentRoomCode }))
      return
    }

    // POST /connect-room — the frontend connect flow calls this so the agent
    // joins LiveKit for an incoming user. 0.9.83: creates a FRESH, UNIQUE room
    // per session and AWAITS the join so we can return the room NAME the
    // frontend must mint its token against — eliminating the /room-code fetch
    // race. Response: { ok, roomName }. The frontend should bind to roomName
    // directly (mint its LiveKit token for it) rather than fetching /room-code.
    // The agent is in the room by the time this responds, so the user's join
    // fires ParticipantConnected (or is caught by the adopt-sweep either way).
    // Phone calls (#361): an optional JSON body { roomName } joins that caller's
    // room instead of a fresh one. Only with the sync token, only a "call-" room;
    // 409 { error: 'busy' } while a user is in another room. No body = as before,
    // except during a live phone call: 409 busy (never the caller's room).
    if (req.method === 'POST' && url.pathname === '/connect-room') {
      // Stop reading past the cap without destroying the socket, so the 413 still goes out.
      const raw = await readBodyCapped(req.iterator({ destroyOnReturn: false }), CONNECT_ROOM_MAX_BODY)
      if (raw === null) {
        res.writeHead(413, { 'Content-Type': 'application/json', Connection: 'close' })
        res.end(JSON.stringify({ ok: false, error: 'body too large' }))
        return
      }
      let phoneRoom: string | undefined
      if (raw.trim()) {
        let parsed: { roomName?: unknown } = {}
        try { parsed = JSON.parse(raw) } catch {}
        if (parsed.roomName !== undefined) {
          if (unauthorized()) return
          if (!isPhoneRoomName(parsed.roomName)) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: 'invalid roomName' }))
            return
          }
          phoneRoom = parsed.roomName
        }
      }
      if (!connectRoomHook) {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: 'agent not ready' }))
        return
      }
      connectRoomHook(phoneRoom)
        .then((roomName) => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          // callCode: the frontend emails the code this caller must type (#362).
          res.end(JSON.stringify({ ok: true, roomName, status: livekitState.status, ...(offerPhoneCode(phoneRoom, !!process.env.OSBORN_SYNC_TOKEN) ? { callCode: true } : {}) }))
        })
        .catch((e) => {
          if ((e as { code?: string })?.code === 'busy') {
            res.writeHead(409, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: 'busy', status: livekitState.status }))
            return
          }
          console.error('❌ /connect-room hook failed:', e)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e), status: livekitState.status }))
        })
      return
    }

    // POST /leave-room — the frontend's explicit "leave"/disconnect leaves the
    // LiveKit room immediately so connection-minute burn stops the instant the
    // user is done (no waiting for the agent-side alone timer). Sets
    // intentionalLeave so the Disconnected handler does NOT auto-rejoin.
    if (req.method === 'POST' && url.pathname === '/leave-room') {
      if (unauthorized() || storeRefused(true)) return
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      if (leaveRoomHook) {
        leaveRoomHook('frontend_leave').catch((e) => console.error('❌ /leave-room hook failed:', e))
      }
      return
    }

    // POST /report-bug — invoked by the bug-reporter skill (running inside Claude
    // Code on this same machine) when the user describes an Osborn bug or
    // requests a feature. We validate the payload, generate a reportId, and emit
    // a data channel message via bugReportHook → sendToFrontend. The frontend
    // owns the actual Supabase write (it already has the keys for the log-upload
    // flow, no need to ship them to the Fly machine).
    if (req.method === 'POST' && url.pathname === '/report-bug') {
      if (canvasRefused()) return
      let body = ''
      req.on('data', (chunk: Buffer) => { body += chunk.toString() })
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body || '{}') as Partial<BugReportPayload>
          const errors: string[] = []
          if (parsed.type !== 'bug' && parsed.type !== 'feature') errors.push('type must be "bug" or "feature"')
          if (!parsed.title || typeof parsed.title !== 'string' || parsed.title.length < 3) errors.push('title required (>= 3 chars)')
          if (!parsed.description || typeof parsed.description !== 'string') errors.push('description required')
          const sev = parsed.severity || 'medium'
          if (!['low', 'medium', 'high', 'critical'].includes(sev)) errors.push('severity invalid')
          if (errors.length) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'invalid payload', details: errors }))
            return
          }
          const reportId = randomUUID()
          const payload: BugReportPayload = {
            type: parsed.type as 'bug' | 'feature',
            severity: sev as BugReportPayload['severity'],
            title: parsed.title!.trim().slice(0, 200),
            description: parsed.description!.trim().slice(0, 8000),
            reproduction_notes: typeof parsed.reproduction_notes === 'string'
              ? parsed.reproduction_notes.trim().slice(0, 4000)
              : undefined,
            tags: Array.isArray(parsed.tags)
              ? parsed.tags.filter((t) => typeof t === 'string').slice(0, 20)
              : undefined,
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ reportId, status: 'submitted' }))
          if (bugReportHook) {
            try { bugReportHook(reportId, payload) } catch (e) {
              console.error('❌ bugReportHook threw:', e)
            }
          } else {
            console.warn('⚠️ /report-bug fired but no bugReportHook registered (frontend may not receive)')
          }
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'invalid JSON', details: (e as Error).message }))
        }
      })
      return
    }

    // POST /text-turn {text} -> {reply}: one read-only turn for a text channel (WhatsApp, #679). Owner's Bearer only.
    if (req.method === 'POST' && url.pathname === '/text-turn') {
      if (!syncToken || !bearerOk) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized' })); return }
      let body = ''
      req.on('data', (chunk: Buffer) => { if (body.length < 20000) body += chunk.toString() })
      req.on('end', () => {
        void (async () => {
          let text = ''
          try { text = String(JSON.parse(body || '{}').text ?? '').trim() } catch { /* below */ }
          if (!text) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'text required' })); return }
          try {
            const reply = await runTextTurn(text, projectDirHook?.() ?? workingDir)
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ reply }))
          } catch (e) {
            console.warn(`[text-turn] failed: ${(e as Error).message}`)
            res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'turn failed' }))
          }
        })()
      })
      return
    }

    // POST /founder-nudge {repo} -> {nudged}: the website's GitHub webhook says that repo changed (#993). A trigger only:
    // the agent re-reads the founder queue itself. Owner's Bearer only; no event text is accepted.
    if (req.method === 'POST' && url.pathname === '/founder-nudge') {
      if (!syncToken || !bearerOk) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized' })); return }
      let body = ''
      req.on('data', (chunk: Buffer) => { if (body.length < 2000) body += chunk.toString() })
      req.on('end', () => {
        let repo = ''
        try { repo = String(JSON.parse(body || '{}').repo ?? '') } catch { /* below */ }
        if (!isRepoSlug(repo)) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'repo required' })); return }
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ nudged: founderNudgeHook?.(repo) ?? false }))
      })
      return
    }

    // POST /restart — graceful process restart (process manager will restart)
    if (req.method === 'POST' && url.pathname === '/restart') {
      if (unauthorized()) return // was unauthenticated: anyone with the address could kill the agent
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, message: 'Agent restarting...' }))
      console.log('🔄 Restart requested via HTTP — exiting for process manager restart')
      setTimeout(() => process.exit(0), 150)
      return
    }

    // GET /events — Server-Sent Events heartbeat for cloud-sandbox keepalive.
    //
    // This endpoint is the single thing preventing Sprites' CRIU-based
    // hibernation from freezing osborn's Node.js event loop and dropping our
    // LiveKit WebSocket mid-session. Short HTTP pings don't work: Sprites'
    // warm state serves /health responses from a process snapshot without
    // actually resuming the event loop, so background timers (including
    // LiveKit heartbeats) stop firing after a few seconds. That causes the
    // LiveKit server to drop osborn's participant, delete the room, and
    // leave any future user joins stuck at "Connecting..." forever.
    //
    // An OPEN long-lived TCP connection keeps the sprite in 'running' state.
    // The frontend opens this endpoint on chat page mount and holds it open
    // for the entire voice session. While open, osborn's event loop ticks
    // continuously, LiveKit heartbeats fire, and the room stays alive.
    //
    // For local (non-cloud) dev, this endpoint is harmless — it just idles
    // on a client that may never connect. Zero cost when unused.
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        // Disable proxy buffering (nginx-style) so each ping is flushed
        // through Sprites' reverse proxy immediately rather than batched.
        'X-Accel-Buffering': 'no',
      })
      res.write(`: sprite-keepalive connected at ${new Date().toISOString()}\n\n`)
      const heartbeat = setInterval(() => {
        try { res.write(`: ping ${Date.now()}\n\n`) } catch {}
      }, 10_000)
      req.on('close', () => {
        clearInterval(heartbeat)
        console.log('[events] SSE client disconnected')
      })
      console.log('[events] SSE client connected')
      return
    }

    // ── Meeting canvas: SSE stream the Recall webpage subscribes to ──────────
    // The canvas page (frontend /meeting-canvas) opens this as an EventSource.
    // Recall renders that page as the bot's camera+mic, so whatever we push here
    // becomes what the meeting sees + hears. On connect we resync the current
    // visual so a page reload doesn't blank the bot's camera.
    if (req.method === 'GET' && url.pathname === '/canvas-stream') {
      if (canvasRefused()) return
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.write(`: canvas connected ${new Date().toISOString()}\n\n`)
      res.write(`data: ${JSON.stringify(latestCanvasShow ?? { kind: 'show', mode: 'idle' })}\n\n`)
      canvasClients.add(res)
      const hb = setInterval(() => { try { res.write(`: ping ${Date.now()}\n\n`) } catch {} }, 10_000)
      req.on('close', () => { clearInterval(hb); canvasClients.delete(res); console.log('[canvas] client disconnected') })
      console.log(`[canvas] client connected (${canvasClients.size} total)`)
      return
    }

    // ── Meeting canvas: TTS audio for speaking INTO the meeting ──────────────
    // GET /tts?text=... → mp3 (Soniox first, OpenAI fallback — meeting-tts.ts).
    // The canvas decodes it with AudioContext.decodeAudioData so Recall's
    // webpage output pipes it into the meeting — speechSynthesis is NOT
    // captured by Recall, page audio IS.
    if (req.method === 'GET' && url.pathname === '/tts') {
      if (canvasRefused()) return
      const text = (url.searchParams.get('text') || '').slice(0, 4000)
      if (!text) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'no text' })); return }
      const t0 = Date.now()
      if (selectMeetingTtsProviders().length === 0) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'no SONIOX_API_KEY or OPENAI_API_KEY' })); return }
      try {
        const out = await synthMeetingAudio(text, { voice: url.searchParams.get('voice') || undefined })
        if (!out) { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'tts failed (all providers)' })); return }
        console.log(`🗣️ /tts ${out.provider} ${out.audio.length}b in ${Date.now() - t0}ms t=${new Date().toISOString()}`)
        res.writeHead(200, { 'Content-Type': out.contentType, 'Cache-Control': 'no-store', 'Content-Length': out.audio.length })
        res.end(out.audio)
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: (e as Error).message }))
      }
      return
    }

    // ── Meeting canvas: control endpoint (director / agent tool) ─────────────
    // POST /canvas  { kind:'say', text } | { kind:'show', mode, title?, items?, url?, text? }
    if (req.method === 'POST' && url.pathname === '/canvas') {
      if (canvasRefused()) return
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        try {
          const evt = JSON.parse(body || '{}') as CanvasEvent
          if (evt.kind !== 'say' && evt.kind !== 'caption' && evt.kind !== 'show' && evt.kind !== 'stop') throw new Error("kind must be 'say', 'caption', 'show', or 'stop'")
          if (evt.kind === 'say') {
            // Native-first speak path (Recall output_audio → canvas fallback).
            void speakIntoMeeting(evt.text)
          } else {
            pushCanvas(evt)
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, clients: canvasClients.size }))
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: (e as Error).message }))
        }
      })
      return
    }

    // ── Noise cancellation: agent self-service toggle ────────────────────────
    // POST /noise-cancel { enabled: boolean }. Lets the AGENT flip the gate the
    // moment its own meeting-mode detection fires ("that sounded like it was for
    // someone near you") — the skill-based detection produces no [MEETING chunks,
    // so without this bridge the gate never engaged in real side-conversations
    // (verified in the 2026-10-21 Uber session). Auto-approved for the agent via
    // the canvas/tts localhost curl allowance in claude-llm.ts canUseTool.
    if (req.method === 'POST' && url.pathname === '/noise-cancel') {
      if (canvasRefused()) return
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        try {
          const { enabled } = JSON.parse(body || '{}') as { enabled?: boolean }
          if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean')
          noiseGate.setEnabled(enabled, 'meeting')
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, enabled: noiseGate.enabled, reason: noiseGate.reason }))
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: (e as Error).message }))
        }
      })
      return
    }

    // POST /watch/ack — landing for the Track 1 wrist bridge (Pushover ack OR
    // ntfy Approve/Deny buttons). The frontend /api/watch/ack/[qid] route
    // verifies the HMAC signature and forwards here; pushover.ts re-verifies
    // against its pending map before resolving the blocking permission.
    // Dormant unless a provider (PUSHOVER_*/NTFY_*) + WATCH_ACK_SECRET are set.
    if (req.method === 'POST' && url.pathname === '/watch/ack') {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        try {
          const { qid, receipt, allow } = JSON.parse(body || '{}') as { qid?: string; receipt?: string; allow?: boolean }
          if (!qid) throw new Error('qid required')
          // allow defaults to true (Pushover ack = approve); ntfy's Deny button sends false.
          const ok = handleWatchAck(qid, receipt, allow !== false)
          res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok }))
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: (e as Error).message }))
        }
      })
      return
    }

    // GET /sessions/export — stream a gzipped tar of ~/.claude/projects/ AND
    // ~/.claude/skills/ to the client. Both directories ship in one archive so
    // a sync covers conversations (projects/) and learned skills together —
    // e.g. PostCompact-written `decisions/SKILL.md` and `learned-behaviors/SKILL.md`
    // travel with the user's session data.
    // Optional ?workDir= query param accepted for backwards compat but ignored
    // (full export is always returned).
    if (req.method === 'GET' && url.pathname === '/sessions/export') {
      if (unauthorized()) return // fail-closed (was fail-open: no token set → open)
      const claudeDir = join(homedir(), '.claude')
      const projectsDir = join(claudeDir, 'projects')
      const skillsDir = join(claudeDir, 'skills')
      const workDir = url.searchParams.get('workDir')
      void workDir
      // Collect which top-level dirs exist — tar fails if we list one that doesn't.
      const topLevel: string[] = []
      if (existsSync(projectsDir)) topLevel.push('projects')
      if (existsSync(skillsDir)) topLevel.push('skills')
      if (topLevel.length === 0) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'No sessions or skills found' }))
        return
      }
      const tarArgs = ['-czf', '-', '-C', claudeDir, ...topLevel]
      res.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Disposition': 'attachment; filename="claude-export.tar.gz"',
        'Access-Control-Allow-Origin': '*',
      })
      // Stream tar output directly to response
      const tar = spawn('tar', tarArgs)
      tar.stdout.pipe(res)
      tar.stderr.on('data', (d: Buffer) => console.error('[export]', d.toString()))
      tar.on('close', (code: number | null) => { if (code !== 0) res.destroy() })
      return
    }

    // GET /sessions/export-one?sessionId=X — tar.gz of a SINGLE session's files
    // (the .jsonl, its sidecar dir, and its osb/ workspace), for SESSION SHARING
    // (0.9.123): the frontend fetches this from the owner's machine, uploads it
    // to Supabase Storage, and the recipient's machine imports it via the
    // existing POST /sessions/import (slug-remapped into the recipient's
    // workspace). Note: gated only by knowing the machine URL + the session UUID
    // for the MVP — a per-share access token is a follow-up (tracked in
    // shared_sessions). sessionId is regex-validated to block path traversal.
    if (req.method === 'GET' && url.pathname === '/sessions/export-one') {
      if (unauthorized()) return // fail-closed; the sharing export leg now goes through the authed /api/agent proxy
      const sessionId = (url.searchParams.get('sessionId') || '').trim()
      if (!sessionId || !/^[a-zA-Z0-9._-]+$/.test(sessionId)) {
        res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'bad or missing sessionId' })); return
      }
      const claudeDir = join(homedir(), '.claude')
      const projectsDir = join(claudeDir, 'projects')
      if (!existsSync(projectsDir)) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'no projects dir' })); return }
      // Find the project slug whose folder contains {sessionId}.jsonl.
      let foundSlug: string | null = null
      for (const slug of readdirSync(projectsDir)) {
        if (existsSync(join(projectsDir, slug, `${sessionId}.jsonl`))) { foundSlug = slug; break }
      }
      if (!foundSlug) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'session not found' })); return }
      // Only tar the paths that exist (tar errors on a missing member).
      const members: string[] = [join('projects', foundSlug, `${sessionId}.jsonl`)]
      if (existsSync(join(projectsDir, foundSlug, sessionId))) members.push(join('projects', foundSlug, sessionId))
      if (existsSync(join(projectsDir, foundSlug, 'osb', sessionId))) members.push(join('projects', foundSlug, 'osb', sessionId))
      console.log(`📤 export-one session ${sessionId} (slug ${foundSlug}, ${members.length} member(s))`)
      res.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Disposition': `attachment; filename="session-${sessionId}.tar.gz"`,
        'Access-Control-Allow-Origin': '*',
      })
      const tar = spawn('tar', ['-czf', '-', '-C', claudeDir, ...members])
      tar.stdout.pipe(res)
      tar.stderr.on('data', (d: Buffer) => console.error('[export-one]', d.toString()))
      tar.on('close', (code: number | null) => { if (code !== 0) res.destroy() })
      return
    }

    // GET /sessions/manifest — return mtime+size for all .jsonl files per slug (public, no auth)
    // Helper: merge an extracted tar directory into ~/.claude/{projects,skills}/.
    //
    // Behavior:
    //   1. Skip macOS AppleDouble entries (`._*`) that bsdtar emits
    //   2. Project slugs: apply slug remap when targetWorkDir is supplied so
    //      laptop/codespaces sessions land at the destination's slug.
    //   3. Skills: copy each <skillName>/ directory verbatim (no slug remap —
    //      skill identity is the directory name, same across all environments).
    //      PostCompact-learned skills like 'decisions' and 'learned-behaviors'
    //      from a sprite travel through to the destination this way.
    //   4. Per-file mtime-newer-wins resolves collisions in either dir (preserves
    //      whichever side has the more-recent version).
    //   5. Byte-exact copy — no content mutation in either projects/ or skills/.
    const mergeExtractedClaudeDir = async (
      sourceDir: string,
      targetWorkDir: string | undefined,
    ): Promise<{ filesWritten: number, remapped: Record<string, string>, skillsWritten: number }> => {
      const claudeDir = join(homedir(), '.claude')
      const projectsDir = join(claudeDir, 'projects')
      const skillsDir = join(claudeDir, 'skills')
      mkdirSync(projectsDir, { recursive: true })
      mkdirSync(skillsDir, { recursive: true })

      // The archive may wrap content in a 'projects' / 'skills' subdir, or be
      // a flat dir of slugs. Detect both.
      const extractedProjects = join(sourceDir, 'projects')
      const extractedSkills = join(sourceDir, 'skills')
      const hasProjectsWrapper = existsSync(extractedProjects)
      const hasSkillsWrapper = existsSync(extractedSkills)
      // If neither wrapper exists, treat the source dir as a flat slug dir
      // (back-compat with older client tar layouts).
      const effectiveSource = (hasProjectsWrapper || hasSkillsWrapper) ? null : sourceDir

      // ─── PROJECTS extraction ─────────────────────────────────────────
      const projectsSource = hasProjectsWrapper ? extractedProjects : effectiveSource
      const sourceSlugs = projectsSource
        ? readdirSync(projectsSource).filter(s => !s.startsWith('._') && !s.startsWith('.DS_Store'))
        : []

      // Build remap table: source-slug → target-slug.
      // Only remaps slugs that differ from the target (no-op if already correct).
      const remapped: Record<string, string> = {}
      const targetSlug = targetWorkDir ? targetWorkDir.replace(/\//g, '-') : ''
      if (targetSlug) {
        for (const slug of sourceSlugs) {
          if (slug !== targetSlug) remapped[slug] = targetSlug
        }
      }

      // Slug → original cwd path (reverse of slug encoding):
      //   '-Users-newupgrade-Desktop-Developer-osborn' → '/Users/newupgrade/Desktop/Developer/osborn'
      // Claude Code's slug rule: replace all '/' with '-', so reverse is replace '-' with '/'.
      // Leading '-' becomes '/'. We don't try to recover '.' (Claude uses '--' for it, but
      // dot-prefixed dirs are uncommon and a best-effort rewrite is enough for resume).
      const slugToCwd = (slug: string): string => '/' + slug.replace(/^-/, '').replace(/-/g, '/')

      let filesWritten = 0

      for (const sourceSlug of sourceSlugs) {
        const effectiveSlug = remapped[sourceSlug] ?? sourceSlug
        const destSlug = join(projectsDir, effectiveSlug)
        mkdirSync(destSlug, { recursive: true })

        const sourceSlugPath = join(projectsSource!, sourceSlug)
        // NO content mutation. Earlier versions rewrote the embedded `"cwd":"..."`
        // field inside JSONL entries to match the destination workspace. That was
        // wrong on two counts:
        //   1. The cwd field is documentary metadata, not how Claude Code resolves
        //      a session at resume time — resume uses the slug directory name.
        //   2. Mutating contents breaks roundtripability (laptop → cloud → laptop
        //      ends up with /workspace cwd on laptop), corrupting historical data
        //      across environment hops.
        // What's actually needed is just the slug rename (handled by `effectiveSlug`
        // below). File contents stay byte-exact across every transfer direction.
        void sourceSlugPath
        void targetWorkDir

        // Walk the source slug directory and copy files individually so we can:
        //   (a) skip AppleDouble per-file too (in case nested)
        //   (b) rewrite cwd inside .jsonl files when remapping across workspaces
        //   (c) merge into existing destination directories without renameSync collision
        //   (d) keep newer-by-mtime when both sides have the same file (the user's
        //       requested "overwrite based on timestamp" rule for bidirectional sync)
        const walkAndCopy = (src: string, dst: string): void => {
          const entries = readdirSync(src, { withFileTypes: true })
          for (const e of entries) {
            if (e.name.startsWith('._') || e.name === '.DS_Store') continue
            const sp = join(src, e.name)
            const dp = join(dst, e.name)
            if (e.isDirectory()) {
              mkdirSync(dp, { recursive: true })
              walkAndCopy(sp, dp)
            } else if (e.isFile()) {
              // mtime conflict resolution — when destination already has this file,
              // only overwrite when the source is strictly newer. Preserves work
              // done on the destination side when re-syncing in either direction.
              let shouldWrite = true
              try {
                const dstStat = statSync(dp)
                const srcStat = statSync(sp)
                if (dstStat.mtimeMs >= srcStat.mtimeMs) shouldWrite = false
              } catch { /* dst doesn't exist — write it */ }
              if (!shouldWrite) continue

              // Copy byte-exact — no content mutation. The slug rename above is
              // the only structural change; file contents are immutable historical
              // record and must roundtrip cleanly between environments.
              cpSync(sp, dp, { force: true })
              // 0.9.75: preserve the source mtime on the copy. cpSync stamps the
              // destination with "now", which scrambled session ordering after
              // every sync — the frontend's auto-resume picks most-recent-by-mtime,
              // so a fresh import made a random tar-order file (often a tiny
              // months-old session) look newest, and users kept "resuming" into
              // stale June sessions (confirmed in prod 2026-07-27, 3× in a row).
              // The tarball carries original mtimes; copying must not discard them.
              try {
                const srcStat = statSync(sp)
                utimesSync(dp, srcStat.atime, srcStat.mtime)
              } catch { /* best-effort — ordering degrades gracefully */ }
              filesWritten++
            }
            // skip symlinks, sockets, etc.
          }
        }

        walkAndCopy(sourceSlugPath, destSlug)

        // Best-effort: ensure the resolved workspace directory exists so Claude
        // can resume conversations whose JSONLs reference it.
        const recoveredPath = effectiveSlug.replace(/^-/, '/').replace(/--/g, '/.').replace(/-/g, '/')
        if (recoveredPath && recoveredPath !== '/') {
          try { mkdirSync(recoveredPath, { recursive: true }) } catch { /* ignore */ }
        }
      }

      // ─── SKILLS extraction ───────────────────────────────────────────
      // Skill identity is the directory name (`decisions`, `learned-behaviors`,
      // etc.) so there's no slug remap — each <skillName>/ dir copies into
      // ~/.claude/skills/<skillName>/. Mtime-newer-wins handles collisions:
      //   - Default skills seeded by Docker entrypoint have the boot mtime
      //   - Learned skills from source have whatever mtime they had on origin
      //   - Newer side wins per file
      let skillsWritten = 0
      if (hasSkillsWrapper) {
        const sourceSkillNames = readdirSync(extractedSkills)
          .filter(s => !s.startsWith('._') && !s.startsWith('.DS_Store'))
        for (const skillName of sourceSkillNames) {
          const srcSkillPath = join(extractedSkills, skillName)
          const dstSkillPath = join(skillsDir, skillName)
          mkdirSync(dstSkillPath, { recursive: true })

          // Reuse the same mtime-aware walkAndCopy from the projects loop —
          // it's still in scope from the last iteration. If sourceSlugs was
          // empty, define it inline here. (Define standalone to be safe.)
          const walkSkill = (src: string, dst: string): void => {
            const entries = readdirSync(src, { withFileTypes: true })
            for (const e of entries) {
              if (e.name.startsWith('._') || e.name === '.DS_Store') continue
              const sp = join(src, e.name)
              const dp = join(dst, e.name)
              if (e.isDirectory()) { mkdirSync(dp, { recursive: true }); walkSkill(sp, dp) }
              else if (e.isFile()) {
                let shouldWrite = true
                try {
                  const dstStat = statSync(dp)
                  const srcStat = statSync(sp)
                  if (dstStat.mtimeMs >= srcStat.mtimeMs) shouldWrite = false
                } catch {}
                if (!shouldWrite) continue
                cpSync(sp, dp, { force: true })
                skillsWritten++
              }
            }
          }
          walkSkill(srcSkillPath, dstSkillPath)
        }
      }

      return { filesWritten, remapped, skillsWritten }
    }

    if (req.method === 'GET' && url.pathname === '/sessions/manifest') {
      if (unauthorized()) return // was public/no-auth: leaked the full session+skill file tree
      // Walks BOTH ~/.claude/projects/ AND ~/.claude/skills/ — full tree per
      // top-level directory.
      //   - projects/<slug>/<...> → session JSONLs, sub-agent transcripts, tool-results, osb/
      //   - skills/<skillName>/<...> → SKILL.md + any subfiles
      // Files keyed by path RELATIVE to the slug/skill-name dir so the client
      // can preserve structure when computing diffs. mtime in ms epoch.
      const projectsRoot = join(homedir(), '.claude', 'projects')
      const skillsRoot = join(homedir(), '.claude', 'skills')

      const walkDir = (dir: string): Record<string, { mtime: number, size: number }> => {
        const files: Record<string, { mtime: number, size: number }> = {}
        const walk = (curr: string, relPrefix: string): void => {
          let entries
          try { entries = readdirSync(curr, { withFileTypes: true }) } catch { return }
          for (const e of entries) {
            if (e.name.startsWith('._') || e.name === '.DS_Store') continue
            const sub = join(curr, e.name)
            const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name
            if (e.isDirectory()) walk(sub, rel)
            else if (e.isFile()) {
              try {
                const st = statSync(sub)
                files[rel] = { mtime: st.mtimeMs, size: st.size }
              } catch { /* skip unreadable */ }
            }
          }
        }
        walk(dir, '')
        return files
      }

      const slugMap: Record<string, { files: Record<string, { mtime: number, size: number }> }> = {}
      try {
        for (const slug of readdirSync(projectsRoot, { withFileTypes: true })
          .filter(d => d.isDirectory() && !d.name.startsWith('._'))
          .map(d => d.name)) {
          slugMap[slug] = { files: walkDir(join(projectsRoot, slug)) }
        }
      } catch { /* projects dir doesn't exist yet — leave empty */ }

      const skillsMap: Record<string, { files: Record<string, { mtime: number, size: number }> }> = {}
      try {
        for (const name of readdirSync(skillsRoot, { withFileTypes: true })
          .filter(d => d.isDirectory() && !d.name.startsWith('._'))
          .map(d => d.name)) {
          skillsMap[name] = { files: walkDir(join(skillsRoot, name)) }
        }
      } catch { /* skills dir doesn't exist yet — leave empty */ }

      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ slugs: slugMap, skills: skillsMap }))
      return
    }

    // POST /sessions/import — accept a gzipped tar and extract into ~/.claude/projects/
    if (req.method === 'POST' && url.pathname === '/sessions/import') {
      if (unauthorized()) return // fail-closed (was fail-open)
      // 0.9.74: default targetWorkDir to this machine's own working directory.
      // Stale sync clients that omit the param used to get source slugs written
      // verbatim — those sessions LIST fine (the scanner walks all slugs) but
      // silently fail to RESUME (the SDK resumes at cwd=workingDir, whose slug
      // they don't match). Confirmed in prod 2026-07-27 after a stale-skill
      // upload. On a cloud machine, remapping into our own workspace is always
      // the right default; a client that genuinely wants source slugs preserved
      // (e.g. laptop→laptop mirroring) must now opt in with preserveSlugs=1.
      const targetWorkDir = url.searchParams.get('targetWorkDir')
        ?? (url.searchParams.get('preserveSlugs') === '1' ? null : workingDir)

      const tmpDir = mkdtempSync(join(tmpdir(), 'osborn-import-'))
      const tarProc = spawn('tar', ['-xf', '-', '-C', tmpDir])

      // Stream-sniff the first chunk to detect gzip magic bytes (0x1f 0x8b).
      // Then route through createGunzip() if gzip, otherwise pipe raw to tar.
      // This avoids any reliance on Content-Type or Content-Encoding headers.
      const passthrough = new PassThrough()
      let sniffDone = false
      req.once('data', (firstChunk: Buffer) => {
        sniffDone = true
        const isGzip = firstChunk[0] === 0x1f && firstChunk[1] === 0x8b
        passthrough.write(firstChunk)
        req.pipe(passthrough)
        const source = isGzip ? passthrough.pipe(createGunzip()) : passthrough
        source.pipe(tarProc.stdin)
      })
      req.once('end', () => {
        if (!sniffDone) {
          // Empty body — just end tar stdin
          passthrough.end()
          tarProc.stdin.end()
        }
      })

      tarProc.stdin.on('error', (err: Error) => {
        console.error('[import] tar stdin error', err)
        tarProc.kill('SIGTERM')
        rmSync(tmpDir, { recursive: true, force: true })
        if (!res.headersSent) {
          res.writeHead(500)
          res.end(JSON.stringify({ error: 'upload error' }))
        }
      })

      req.on('aborted', () => {
        tarProc.kill('SIGTERM')
        rmSync(tmpDir, { recursive: true, force: true })
      })

      tarProc.stderr.on('data', (d: Buffer) => console.error('[import]', d.toString()))

      tarProc.on('close', async (code: number | null) => {
        try {
          if (code !== 0) {
            res.writeHead(500)
            res.end(JSON.stringify({ error: 'tar extraction failed', code }))
            return
          }
          const { filesWritten, remapped, skillsWritten } = await mergeExtractedClaudeDir(tmpDir, targetWorkDir ?? undefined)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, filesWritten, remapped, skillsWritten }))
        } catch (err) {
          console.error('[import] merge error:', err)
          if (!res.headersSent) {
            res.writeHead(500)
            res.end(JSON.stringify({ error: 'Failed to merge sessions', detail: String(err) }))
          }
        } finally {
          rmSync(tmpDir, { recursive: true, force: true })
        }
      })
      return
    }

    // POST /sessions/import-chunk — accept a single chunk of a multi-part upload
    if (req.method === 'POST' && url.pathname === '/sessions/import-chunk') {
      if (unauthorized()) return // fail-closed (was fail-open)

      const uploadId = url.searchParams.get('uploadId')
      const chunkIndex = parseInt(url.searchParams.get('chunk') || '0')

      if (!uploadId) {
        res.writeHead(400)
        res.end(JSON.stringify({ error: 'uploadId required' }))
        return
      }

      // Chunk storage dir: /tmp/osborn-upload-<uploadId>/
      const uploadDir = join(tmpdir(), `osborn-upload-${uploadId}`)
      mkdirSync(uploadDir, { recursive: true })

      // Write chunk to padded filename for correct sort order
      const chunkPath = join(uploadDir, `chunk-${String(chunkIndex).padStart(6, '0')}`)
      const writeStream = createWriteStream(chunkPath)
      req.pipe(writeStream)

      writeStream.on('finish', () => {
        res.writeHead(200)
        res.end(JSON.stringify({ ok: true, chunk: chunkIndex }))
      })

      writeStream.on('error', (err) => {
        console.error('[import-chunk] write error', err)
        if (!res.headersSent) { res.writeHead(500); res.end(JSON.stringify({ error: 'write failed' })) }
      })

      req.on('aborted', () => { writeStream.destroy() })
      return
    }

    // POST /sessions/import-finalize — reassemble chunks, extract, apply slug merge
    if (req.method === 'POST' && url.pathname === '/sessions/import-finalize') {
      if (unauthorized()) return // fail-closed (was fail-open)

      const uploadId = url.searchParams.get('uploadId')
      const total = parseInt(url.searchParams.get('total') || '0')
      const targetWorkDir = url.searchParams.get('targetWorkDir') ?? undefined

      if (!uploadId || total === 0) {
        res.writeHead(400)
        res.end(JSON.stringify({ error: 'uploadId and total required' }))
        return
      }

      const uploadDir = join(tmpdir(), `osborn-upload-${uploadId}`)

      // Verify all chunks present
      const expectedChunks = Array.from({ length: total }, (_, i) => `chunk-${String(i).padStart(6, '0')}`)
      const presentChunks = existsSync(uploadDir) ? readdirSync(uploadDir).filter(f => f.startsWith('chunk-')).sort() : []

      const missing = expectedChunks.filter(c => !presentChunks.includes(c))
      if (missing.length > 0) {
        res.writeHead(400)
        res.end(JSON.stringify({ error: 'missing chunks', missing }))
        return
      }

      const tmpExtractDir = mkdtempSync(join(tmpdir(), 'osborn-import-'))

      try {
        // Reassemble all chunks into a combined buffer, then sniff first 2 bytes
        // to detect gzip magic (0x1f 0x8b). Route through createGunzip() if gzip,
        // otherwise pass raw bytes — always using tar -xf (no -z flag).
        const chunkBuffers: Buffer[] = []
        for (const chunkFile of expectedChunks) {
          chunkBuffers.push(readFileSync(join(uploadDir, chunkFile)))
        }
        const combined = Buffer.concat(chunkBuffers)
        const isGzip = combined[0] === 0x1f && combined[1] === 0x8b

        const tarProc = spawn('tar', ['-xf', '-', '-C', tmpExtractDir])

        // Feed combined buffer through gunzip (if needed) then into tar stdin
        const feedStream = new PassThrough()
        const tarInput = isGzip ? feedStream.pipe(createGunzip()) : feedStream
        tarInput.pipe(tarProc.stdin)
        feedStream.end(combined)

        const streamChunks = async () => {
          // feeding is already initiated above; just return a resolved promise
          await Promise.resolve()
        }

        streamChunks().catch(err => {
          console.error('[import-finalize] chunk stream error', err)
          tarProc.kill('SIGTERM')
        })

        tarProc.stderr.on('data', (d: Buffer) => console.error('[import-finalize]', d.toString()))

        tarProc.on('close', async (code: number | null) => {
          try {
            if (code !== 0) {
              res.writeHead(500); res.end(JSON.stringify({ error: 'tar extraction failed', code })); return
            }
            const { filesWritten, remapped, skillsWritten } = await mergeExtractedClaudeDir(tmpExtractDir, targetWorkDir)
            invalidateSessionListCache()  // imported sessions now on disk
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: true, filesWritten, remapped, skillsWritten }))
          } catch (err) {
            console.error('[import-finalize] merge error:', err)
            if (!res.headersSent) {
              res.writeHead(500)
              res.end(JSON.stringify({ error: 'Failed to merge sessions', detail: String(err) }))
            }
          } finally {
            rmSync(uploadDir, { recursive: true, force: true })
            rmSync(tmpExtractDir, { recursive: true, force: true })
          }
        })
      } catch (err) {
        rmSync(uploadDir, { recursive: true, force: true })
        rmSync(tmpExtractDir, { recursive: true, force: true })
        throw err
      }
      return
    }

    // DELETE /sessions/project?slug=<slug> — remove all sessions under a slug.
    // Deletes ~/.claude/projects/<slug>/ and ~/.claude/projects/osb/<slug>/
    // Used by the dashboard "delete project" button.
    if (req.method === 'DELETE' && url.pathname === '/sessions/project') {
      if (unauthorized()) return // fail-closed (was fail-open) — this DELETES a project's sessions
      const slug = url.searchParams.get('slug')
      if (!slug || slug.includes('..') || slug.includes('/')) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Invalid slug' }))
        return
      }
      const projectsDir = join(homedir(), '.claude', 'projects')
      const targetDir = join(projectsDir, slug)
      if (!targetDir.startsWith(projectsDir + '/')) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Invalid slug path' }))
        return
      }
      if (!existsSync(targetDir)) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Project not found', slug }))
        return
      }
      try {
        // Count files before deleting so we can report what was removed
        let fileCount = 0
        const countFiles = (dir: string) => {
          for (const e of readdirSync(dir, { withFileTypes: true })) {
            if (e.isDirectory()) countFiles(join(dir, e.name))
            else fileCount++
          }
        }
        countFiles(targetDir)
        rmSync(targetDir, { recursive: true, force: true })
        console.log(`🗑️ Deleted project slug ${slug} (${fileCount} files)`)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true, slug, filesDeleted: fileCount }))
      } catch (err) {
        console.error(`❌ Failed to delete project ${slug}:`, err)
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: `Delete failed: ${(err as Error).message}` }))
      }
      return
    }

    // ── /secrets ── user-manageable API keys (live, no reboot) ───────────────
    // GET  → status of each user key (set?/masked/source) — NEVER raw values.
    // POST → { KEY: value, ... } set/rotate; empty string deletes. Allowlist-
    //        filtered (USER_SECRET_KEYS); writes the volume store + process.env.
    // DELETE ?key=KEY → remove one key.
    // Auth is REQUIRED here (unlike the soft export/import gate): if the machine
    // has no OSBORN_SYNC_TOKEN we refuse rather than expose an open write path.
    if (url.pathname === '/secrets') {
      if (!syncToken) {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Secrets endpoint unavailable: no sync token configured' }))
        return
      }
      const authHeader = req.headers['authorization'] ?? ''
      if (authHeader !== `Bearer ${syncToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Unauthorized' }))
        return
      }

      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ secrets: listSecretStatus() }))
        return
      }

      if (req.method === 'POST') {
        let body = ''
        req.on('data', (chunk) => { body += chunk.toString() })
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body || '{}')
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ error: 'Body must be a JSON object of { KEY: value }' }))
              return
            }
            // Snapshot BEFORE the write — see reresolveAuthBackend.
            const before = captureAuthBackend(agentActiveProvider ?? 'none')
            const result = setSecrets(parsed as Record<string, unknown>)
            console.log(`🔑 /secrets POST — set:[${result.set.join(',')}] deleted:[${result.deleted.join(',')}] rejected:[${result.rejected.join(',')}]`)
            // setSecrets only mirrored values into process.env. The tier, base
            // URL and model slots were resolved once at bootstrap, so without
            // this a newly written provider is stored and never actually used.
            const routing = applyRoutingChange([...result.set, ...result.deleted], before)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ...result, ...routing, secrets: listSecretStatus() }))
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'Invalid JSON body' }))
          }
        })
        return
      }

      if (req.method === 'DELETE') {
        const key = url.searchParams.get('key') ?? ''
        const before = captureAuthBackend(agentActiveProvider ?? 'none')
        const existed = deleteSecret(key)
        console.log(`🔑 /secrets DELETE ${key} — ${existed ? 'removed' : 'not present / not allowed'}`)
        // Removing a key can demote the tier (e.g. dropping ANTHROPIC_API_KEY
        // hands the machine to OpenRouter), so it re-resolves exactly like a set.
        // Keyed on the key, NOT on `existed`: deleteSecret clears process.env for
        // any allowlisted key but reports only whether the VOLUME STORE held one,
        // so a key that came from the Fly machine env is deleted from the live env
        // and still reports existed=false. applyRoutingChange ignores non-routing keys.
        const routing = applyRoutingChange([key], before)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ deleted: existed, key, ...routing, secrets: listSecretStatus() }))
        return
      }

      res.writeHead(405, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Method not allowed' }))
      return
    }

    // ── /editor entry point ──────────────────────────────────────────────────
    // Explicit door into the IDE. When code-server is ready this route mints the
    // osborn_ide session cookie and 302s to / (where the proxy then forwards). If
    // code-server is not yet running, it starts it in the background and returns a
    // self-refreshing "Starting…" page so the user naturally re-hits /editor every
    // 3 s until ready.
    if (url.pathname === '/editor' && req.method === 'GET') {
      // AUTH GATE: the editor URL is minted with an owner-only signed token (see
      // mintEditorToken) and delivered over the authenticated data channel. A
      // direct hit without a valid token is refused — this is what closes the
      // unauthenticated-RCE hole. Local dev (no FLY_APP_NAME) is localhost-only.
      const editorToken = url.searchParams.get('t')
      if (process.env.FLY_APP_NAME && !verifyEditorToken(editorToken)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end('Forbidden — open the editor from inside your Voice Native session.')
        return
      }

      // Optional ?folder= param: must be an absolute path under /workspace with no
      // directory-traversal sequences. If absent or invalid, fall back to bare '/'.
      const rawFolder = url.searchParams.get('folder') ?? ''
      const folderParam = ((): string => {
        if (!rawFolder) return ''
        // Must be absolute, start with /workspace, no traversal sequences
        if (
          !rawFolder.startsWith('/workspace') ||
          rawFolder.includes('..') ||
          rawFolder.includes('\0')
        ) return ''
        // Normalise and re-check (catches encoded or doubled slashes resolving outside /workspace)
        const normalised = rawFolder.replace(/\/+/g, '/')
        if (!normalised.startsWith('/workspace')) return ''
        return normalised
      })()

      if (ideProxyEnabled && ideSessionToken) {
        // code-server is up — set cookie and redirect into the requested folder (if valid)
        // or to root if no valid folder was supplied.
        const location = folderParam ? `/?folder=${encodeURIComponent(folderParam)}` : '/'
        res.writeHead(302, {
          'Set-Cookie': `osborn_ide=${ideSessionToken}; Path=/; HttpOnly; SameSite=Lax`,
          'Location': location,
        })
        res.end()
      } else {
        // Not yet running — kick off start in the background, show "Starting…" page.
        // Preserve ?folder= in the refresh URL so it survives the polling loop.
        if (codeServerStartHook) {
          codeServerStartHook().catch((err) => {
            console.error('❌ startCodeServer() from /editor failed:', err)
          })
        }
        // Preserve BOTH folder and the access token across the 3s self-refresh,
        // or the poll loop would bounce to a tokenless /editor and 403.
        const refreshQs = new URLSearchParams()
        if (folderParam) refreshQs.set('folder', folderParam)
        if (editorToken) refreshQs.set('t', editorToken)
        const refreshTarget = refreshQs.toString() ? `/editor?${refreshQs.toString()}` : '/editor'
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store, must-revalidate',
          'Pragma': 'no-cache',
        })
        res.end(`<!DOCTYPE html><html><head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="3;url=${refreshTarget}">
<title>Starting editor…</title>
<style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#1e1e1e;color:#ccc}</style>
</head><body><p>Starting your editor…</p></body></html>`)
      }
      return
    }
    // ────────────────────────────────────────────────────────────────────────

    // ── Dev-domain subdomain proxy: PORT-slug.dev.voice-native.com → localhost:PORT/* ──
    // Fly replay routes the request here from the fleet router; the app lives at root
    // so the full path is forwarded unchanged (no basePath prefix needed).
    const devPort = parseDevSubdomainPort(req)
    if (devPort !== null) {
      ideLastProxiedActivity = Date.now()
      const devProxyOptions = {
        hostname: '127.0.0.1',
        port: devPort,
        path: url.pathname + (url.search || ''),
        method: req.method,
        headers: { ...req.headers, host: `127.0.0.1:${devPort}` },
      }
      const devProxyReq = httpRequest(devProxyOptions, (devProxyRes) => {
        res.writeHead(devProxyRes.statusCode || 502, devProxyRes.headers as any)
        devProxyRes.pipe(res)
      })
      devProxyReq.on('error', () => {
        if (!res.headersSent) { res.writeHead(502); res.end('Dev port proxy error') }
      })
      req.pipe(devProxyReq)
      return
    }

    // ── Port proxy: /proxy/PORT/* → localhost:PORT/proxy/PORT/* ─────────────
    // Forwards to a local dev server while PRESERVING the full path so that
    // basePath-aware apps (e.g. Next.js with basePath: '/proxy/3000') receive
    // the complete URL and can strip the prefix themselves. No cookie required —
    // the machine is per-user and Fly's HTTPS is the outer auth boundary.
    const portProxyMatch = url.pathname.match(/^\/proxy\/(\d+)(\/.*)?$/)
    if (portProxyMatch) {
      const targetPort = parseInt(portProxyMatch[1])
      if (targetPort > 1024 && targetPort < 65536 && targetPort !== 8300 && targetPort !== OSBORN_API_PORT) {
        const portProxyOptions = {
          hostname: '127.0.0.1',
          port: targetPort,
          path: url.pathname + (url.search || ''),
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${targetPort}` },
        }
        const portProxyReq = httpRequest(portProxyOptions, (portProxyRes) => {
          res.writeHead(portProxyRes.statusCode || 502, portProxyRes.headers as any)
          portProxyRes.pipe(res)
        })
        portProxyReq.on('error', () => {
          if (!res.headersSent) { res.writeHead(502); res.end('Port proxy error') }
        })
        req.pipe(portProxyReq)
        return
      }
    }
    // ────────────────────────────────────────────────────────────────────────

    // ── IDE reverse proxy (cookie-gated fall-through) ────────────────────────
    // Forwards to code-server ONLY when:
    //   1. ideProxyEnabled is true (code-server is confirmed ready), AND
    //   2. the request carries a valid osborn_ide session cookie (primary gate), AND
    //   3. the path is not an agent route (secondary backstop).
    // A missing/invalid cookie means the request came from somewhere other than
    // the /editor door — refuse it so a forgotten agent route is never swallowed.
    if (
      ideProxyEnabled &&
      hasValidIdeCookie(req) &&
      !AGENT_ROUTE_PREFIXES.some(p => url.pathname === p || url.pathname.startsWith(p + '/'))
    ) {
      ideLastProxiedActivity = Date.now()
      const targetUrl = new URL(req.url || '/', IDE_TARGET)
      const options = {
        hostname: '127.0.0.1',
        port: 8300,
        path: targetUrl.pathname + (targetUrl.search || ''),
        method: req.method,
        headers: { ...req.headers, host: '127.0.0.1:8300', 'x-forwarded-host': req.headers.host },
      }
      const proxyReq = httpRequest(options, (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers as any)
        proxyRes.pipe(res)
      })
      proxyReq.on('error', () => {
        if (!res.headersSent) { res.writeHead(502); res.end('IDE proxy error') }
      })
      req.pipe(proxyReq)
      return
    }
    // ────────────────────────────────────────────────────────────────────────

    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'Not found' }))
  })

  const host = process.env.HOST || '0.0.0.0'
  server.requestTimeout = 0  // no timeout — large uploads can take minutes
  {
    const c = resolveIngestConfig()
    const why = 'reason' in c ? c.reason : null
    if (!hasContentModelKey()) console.warn('⚠️ library: neither OPENROUTER_API_KEY nor a z.ai key (Z_AI_PERSONAL_API_KEY / ZAI_API_KEY) is set: no Library pages will be written')
    else if (why && why !== 'disabled') console.warn(`⚠️ library: pages stay on this machine, nothing reaches /library (${why})`)
  }
  server.listen(port, host, () => {
    console.log(`🌐 API server listening on http://${host}:${port}`)
    console.log(`   Sessions: http://${host}:${port}/sessions`)
  })

  // Stale upload-chunk cleanup: remove osborn-upload-* dirs older than 30 minutes
  const cleanStaleUploadDirs = () => {
    const tmp = tmpdir()
    const cutoff = Date.now() - 30 * 60 * 1000
    try {
      const entries = readdirSync(tmp)
      for (const entry of entries) {
        if (!entry.startsWith('osborn-upload-')) continue
        const full = `${tmp}/${entry}`
        try {
          const st = statSync(full)
          if (st.isDirectory() && st.mtimeMs < cutoff) {
            rmSync(full, { recursive: true, force: true })
            console.log(`🧹 Removed stale upload dir: ${full}`)
          }
        } catch {
          // ignore per-entry errors
        }
      }
    } catch {
      // ignore if /tmp is unreadable
    }
  }
  cleanStaleUploadDirs()
  setInterval(cleanStaleUploadDirs, 10 * 60 * 1000)



  // WebSocket upgrade handler: forward to code-server when the IDE proxy is
  // active, the request carries a valid osborn_ide session cookie, and the path
  // is not an agent route. code-server's terminal and editor are websocket-heavy
  // — this must work for the integrated terminal to connect.
  // Reject all other upgrades (meeting audio moved to polling in 0.9.xx).
  server.on('upgrade', (req: IncomingMessage, socket, head: Buffer) => {
    // Dev-domain subdomain WebSocket proxy (same pattern as HTTP handler above)
    const wsDevPort = parseDevSubdomainPort(req)
    if (wsDevPort !== null) {
      ideLastProxiedActivity = Date.now()
      wsProxy.ws(req, socket, head, { target: `http://127.0.0.1:${wsDevPort}` })
      return
    }

    const upgradePath = new URL(req.url || '/', `http://localhost`).pathname
    const isAgentRoute = AGENT_ROUTE_PREFIXES.some(p => upgradePath === p || upgradePath.startsWith(p + '/'))
    if (ideProxyEnabled && hasValidIdeCookie(req) && !isAgentRoute) {
      ideLastProxiedActivity = Date.now()
      // code-server's authenticateOrigin() compares Origin against the effective host
      // (X-Forwarded-Host first). changeOrigin:true rewrites Host→127.0.0.1:8300 while the
      // browser's Origin stays the public hostname, causing a 403 → WS 1006. Preserve the
      // real public host so the origin check matches.
      if (!req.headers['x-forwarded-host'] && req.headers.host) {
        req.headers['x-forwarded-host'] = req.headers.host
      }
      wsProxy.ws(req, socket, head, { target: IDE_TARGET })
      return
    }
    socket.destroy()
  })

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.warn(`⚠️ API port ${port} in use, trying ${port + 1}...`)
      startApiServer(workingDir, port + 1)
    } else {
      console.error('❌ API server error:', err)
    }
  })
}

// ============================================================
// SESSION CONTEXT HELPERS
// ============================================================

/**
 * Build a context briefing string for the realtime agent
 * Loads session conversation history so the model has deep context.
 * Gemini has smaller context limits — cap at 10 exchanges with 500 char content.
 * OpenAI handles full history (30 exchanges, 2000 char content).
 */

/**
 * Note to the voice agent's ChatContext on resume that prior conversation
 * history is searchable via the recall store.
 *
 * Native --resume already replays the session into the SDK, so this is not a
 * context-injection path — it just reminds the agent that the FULL prior history
 * (this + previous sessions) is queryable through the `osborn-recall` command,
 * which reads the per-session recall store (session.db). We no longer inject the
 * old flat search-index.txt path or its `lineNum|…` line format (retired).
 */
function injectSessionIndexIntoChatCtx(
  agent: voice.Agent | null,
  sessionId: string,
  _workingDir: string,
) {
  if (!agent || !sessionId) return

  try {
    const chatCtx = agent.chatCtx.copy()
    chatCtx.addMessage({
      role: 'user',
      content: `[Session resume] Prior conversation history is searchable via the \`osborn-recall\` command (hybrid keyword + semantic recall over the session store). Use it if the user asks about earlier work.`,
    })
    agent.updateChatCtx(chatCtx)
    console.log(`🗂️ Session recall note injected for ${sessionId.slice(0, 8)}`)
  } catch (err) {
    console.log('⚠️ Failed to inject session recall note:', err)
  }
}


// Main function
async function main() {
  console.log('\n🤖 Osborn Voice AI Coding Assistant\n')

  // Validate environment
  const livekitUrl = process.env.LIVEKIT_URL
  const apiKey = process.env.LIVEKIT_API_KEY
  const apiSecret = process.env.LIVEKIT_API_SECRET

  if (!livekitUrl || !apiKey || !apiSecret) {
    console.error('❌ Missing required environment variables:')
    if (!livekitUrl) console.error('   - LIVEKIT_URL')
    if (!apiKey) console.error('   - LIVEKIT_API_KEY')
    if (!apiSecret) console.error('   - LIVEKIT_API_SECRET')
    console.error('\nSet these in your .env file or environment.')
    process.exit(1)
  }

  // Parse CLI args
  const cliArgs = parseArgs()

  // Load configuration
  console.log('📁 Loading configuration...')
  const config = loadConfig()
  const mcpServers = getMcpServers(config)
  const enabledMcpNames = getEnabledMcpServerNames(config)

  if (enabledMcpNames.length > 0) {
    console.log(`🔌 Enabled MCP servers: ${enabledMcpNames.join(', ')}`)
  }

  // Two directory concepts:
  // 1. workingDir (cwd) — where Claude Code operates. Configurable per-session.
  //    Priority: OSBORN_CWD env > config.workingDirectory > process.cwd()
  // 2. sessionBaseDir — where session artifacts live (spec.md, library/).
  //    Always the Osborn agent install directory (where this process started).
  //    This ensures .osborn/sessions/ doesn't scatter across random directories.
  const sessionBaseDir = process.cwd() // Always the Osborn install dir
  // Self-healing fallback: blindly trusting OSBORN_CWD without checking that the directory
  // exists has bitten us in cloud sandboxes where the env var was set to a path that didn't
  // exist (e.g. `/root/workspace` on a daytona/* user). The Claude SDK then fails its spawn
  // call with ENOENT and reports the misleading "Claude Code executable not found" error.
  // Walk the candidate list in priority order and pick the first one that ACTUALLY exists.
  // process.cwd() is the ultimate safety net — it always exists by definition.
  const cwdCandidates: Array<{ source: string; value: string | undefined }> = [
    { source: 'OSBORN_CWD env var', value: process.env.OSBORN_CWD },
    { source: 'config.workingDirectory', value: config.workingDirectory },
    { source: 'process.cwd()', value: process.cwd() },
  ]
  let defaultWorkingDir = process.cwd()
  let cwdSource = 'process.cwd() (last-resort fallback)'
  for (const c of cwdCandidates) {
    if (c.value && existsSync(c.value)) {
      defaultWorkingDir = c.value
      cwdSource = c.source
      break
    }
    if (c.value) {
      console.log(`   ⚠️ ${c.source} = ${c.value} (does not exist, skipping)`)
    }
  }
  let workingDir = defaultWorkingDir
  console.log(`📂 Working directory (cwd): ${workingDir}`)
  console.log(`📂 Session base directory: ${sessionBaseDir}`)
  console.log(`   (cwd from ${cwdSource})`)
  console.log(`🔬 Mode: RESEARCH`)

  // Pipeline mode
  const voiceMode = getVoiceMode(config)
  const directConfig = getDirectConfig(config)
  console.log(`🎯 PIPELINE MODE: ${directConfig.stt.provider} STT → Claude Agent SDK + fast brain → ${directConfig.tts.provider} TTS`)

  // Non-fatal: the LiveKit trio above is the only hard-fail; the STT/TTS key follows the providers in use.
  const missingEnv = missingRequiredEnv(process.env, { stt: directConfig.stt.provider, tts: directConfig.tts.provider }).filter(
    (k) => !['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET'].includes(k),
  )
  if (missingEnv.length > 0) {
    console.warn(`⚠️   Missing expected env keys (non-fatal): ${missingEnv.join(', ')}`)
  }

  // Determine room code. STABLE PER MACHINE, derived from identity we
  // already have: the Fly app name (one app per user). No new storage, no
  // rotation — the same user always lands in the same room, and the room
  // name itself binds to the machine identity. Rotation previously raced
  // any client that fetched /room-code just before a restart (observed
  // 2026-07-28: tester joined osborn-bz2m8n while the rebooted agent created
  // fnz7nz — stuck "Connecting..." forever; idle-exit stop/start cycles made
  // this common). Local/dev fallback: persist a generated code so restarts
  // stay stable there too.
  const identityCode = process.env.FLY_APP_NAME?.replace(/^osborn-/, '') || null
  const roomCodeFile = join(homedir(), '.osborn', 'room-code')
  let persistedRoomCode: string | null = null
  if (!identityCode) {
    try { persistedRoomCode = readFileSync(roomCodeFile, 'utf8').trim() || null } catch { /* first boot */ }
  }
  const roomCode = cliArgs.roomCode || identityCode || persistedRoomCode || generateRoomCode()
  if (!cliArgs.roomCode && !identityCode && roomCode !== persistedRoomCode) {
    try { mkdirSync(dirname(roomCodeFile), { recursive: true }); writeFileSync(roomCodeFile, roomCode) } catch (e) {
      console.warn('⚠️ could not persist room code (rotation race protection disabled):', e instanceof Error ? e.message : e)
    }
  }
  // `roomCode` is the STABLE, identity-derived PREFIX (per machine/user). Under
  // the temporary-rooms architecture (0.9.83) we no longer join ONE fixed room
  // for the machine's life — each user session gets a FRESH, unique room name
  // built by appending a base36 timestamp to this prefix:
  //   osborn-${roomCode}-${Date.now().toString(36)}
  // The stable prefix is preserved purely for log forensics (grep by user).
  // currentRoomCode holds the LAST-CREATED full room NAME so the legacy
  // GET /room-code endpoint keeps working for old frontends during rollout
  // (see note in createRoomSession + the /room-code handler).
  const buildRoomName = () => `osborn-${roomCode}-${Date.now().toString(36)}`

  if (cliArgs.roomCode) {
    console.log(`🔗 Room code prefix: ${roomCode}`)
  } else {
    console.log(`\n✨ Room code prefix: ${roomCode} — each session mints a fresh room osborn-${roomCode}-<ts>\n`)
  }

  // Start HTTP API server for frontend session browsing
  const apiPort = parseInt(process.env.OSBORN_API_PORT || '8741', 10)
  startApiServer(workingDir, apiPort)

  // ============================================================
  // Agent access token — minted FRESH per room session (0.9.83)
  // ============================================================
  // A LiveKit JWT grant is scoped to a specific room name. Since every user
  // session now joins a UNIQUE temporary room (buildRoomName), the token must
  // be minted per room, not once at boot. mintAgentToken(roomName) returns a
  // fresh JWT grant for the given room.
  // One minting path for every token the agent issues: itself, the meeting canvas and the read-only view (#383).
  const mintRoomToken = (room: string, who: { identity: string; name: string; metadata: Record<string, unknown>; ttl?: string }, grant: Omit<VideoGrant, 'roomJoin' | 'room'>): Promise<string> => {
    const t = new AccessToken(apiKey, apiSecret, { identity: who.identity, name: who.name, metadata: JSON.stringify(who.metadata), ...(who.ttl ? { ttl: who.ttl } : {}) })
    t.addGrant({ roomJoin: true, room, ...grant })
    return t.toJwt()
  }
  const mintAgentToken = (targetRoom: string): Promise<string> =>
    mintRoomToken(targetRoom, { identity: 'osborn-agent', name: 'Osborn AI', metadata: { type: 'agent', version: '0.3.0' } }, { canPublish: true, canSubscribe: true, canPublishData: true })

  // ============================================================
  // Room session (0.9.83): FRESH Room instance per user session
  // ============================================================
  // rtc-node's Room is single-use: Room.disconnect() ends with
  // removeAllListeners() (room.js:584), wiping EVERY room.on() handler, and its
  // signal-less waitFor + hasCleanedUp reset make a reused Room deaf after any
  // leave/rejoin cycle. So we NEVER reuse a Room after disconnect — instead we
  // create a brand-new Room (with full handler wiring) per session via
  // createRoomSession(), and discard it via destroyRoomSession(). activeRoom is
  // null while the agent is idle (between sessions).
  let activeRoom: Room | null = null
  // The live AgentSession, so the room handlers can detach its audio input
  // while every microphone is muted. Null while the agent is idle.
  let activeSession: voice.AgentSession | null = null
  let activeRoomName: string | null = null  // the temporary room name currently joined
  // The caller's room the last authorised phone connect asked for. A phone call
  // is live only while the agent is in that room AND a SIP participant is in it
  // (cleared when the caller leaves or the room session ends).
  let phoneRoomName: string | null = null
  // People in the room for the leave/idle timers and connect reuse (roomOccupants says who counts).
  const peopleIn = (room: Room | null): number => room ? roomOccupants([...room.remoteParticipants.values()].map((p) => ({ identity: p.identity, ingress: p.kind === ParticipantKind.INGRESS }))) : 0
  // When the agent joined the current room (the room view shows how long the session has run).
  let roomJoinedAt: number | null = null
  const inPhoneRoom = () => isPhoneCallLive(
    activeRoomName, phoneRoomName,
    !!activeRoom && [...activeRoom.remoteParticipants.values()].some((p) => p.kind === ParticipantKind.SIP),
  )
  // Emailed code (#362, PHONE_EMAIL_CODE_ENABLED): the caller waiting to type it
  // (not adopted: no voice session, no voice actions, no tools), the digits so
  // far, and the room whose caller typed it correctly.
  let phoneCodeCaller: RemoteParticipant | null = null
  let phoneCodeBuffer = ''
  let phoneCodeChecking = false
  let phoneCodeVerifiedRoom: string | null = null
  let phoneCodeTimer: ReturnType<typeof setTimeout> | null = null
  const clearPhoneCode = () => {
    phoneCodeCaller = null; phoneCodeBuffer = ''; phoneCodeVerifiedRoom = null; phoneCodeChecking = false
    if (phoneCodeTimer) { clearTimeout(phoneCodeTimer); phoneCodeTimer = null }
  }
  // Line players (phone-code.ts isPhoneLinePlayer; also the #365 hold line, flag on or off).
  const isPhoneLinePlayer = (p: RemoteParticipant) => isLinePlayer(p.kind === ParticipantKind.INGRESS, activeRoomName, phoneRoomName)
  // Ends a call still waiting for its code, if `caller` is still the one waiting:
  // removes the caller, else leaves the room.
  const endPhoneCodeCall = (caller: RemoteParticipant, why: string) => {
    const room = activeRoomName
    if (phoneCodeCaller !== caller || !room) return
    console.log(`📞🔐 Ending the call in ${room}: ${why}`)
    removePhoneCaller(room, caller.identity).then((done) => {
      if (!done && phoneCodeCaller === caller) destroyRoomSession(`phone-code-${why}`).catch(() => {})
    })
  }
  // A participant leaving a phone room that was never adopted (a line player, or
  // anyone during the code step) ends nothing. True when the leave is handled here.
  const phoneCodeLeave = (p: RemoteParticipant): boolean => {
    if (isPhoneLinePlayer(p)) return true
    if (!phoneCodeCaller) return false
    if (p.identity === phoneCodeCaller.identity) {
      clearPhoneCode()
      phoneRoomName = null
      console.log('📞🔐 Caller left before the code was accepted; nothing ran')
      armFastLeaveTimer()
    }
    return true
  }
  // One try at the code. The frontend counts the tries and speaks the retry
  // and goodbye lines; the agent hangs up itself after a used-up code in case
  // the frontend cannot. Digits typed meanwhile are held for the next try.
  const submitPhoneCode = (code: string) => {
    const caller = phoneCodeCaller
    const room = activeRoomName
    if (!caller || !room) return
    phoneCodeChecking = true
    checkPhoneCode(osbornFrontendUrl(), process.env.OSBORN_SYNC_TOKEN, room, code).then((result) => {
      console.log(`📞🔐 Phone code for ${room}: ${result}`)
      // A check that outlived its call must not touch the next call's state (#397).
      if (phoneCodeCaller !== caller || activeRoomName !== room) return
      phoneCodeChecking = false
      const action = phoneCodeAction(result)
      if (action === 'adopt') {
        if (phoneCodeTimer) { clearTimeout(phoneCodeTimer); phoneCodeTimer = null }
        phoneCodeVerifiedRoom = room
        phoneCodeCaller = null
        participantConnectedHandler?.(caller).catch((e) => console.error('📞 adopt after code failed:', e instanceof Error ? e.message : e))
      } else if (action === 'hang-up') {
        phoneCodeBuffer = ''
        setTimeout(() => endPhoneCodeCall(caller, result), PHONE_CODE_HANGUP_GRACE_MS)
      } else {
        const held = heldCode(phoneCodeBuffer)
        phoneCodeBuffer = held.buffer
        if (held.submit) submitPhoneCode(held.submit)
      }
    })
  }
  // One keypad press during the code step: six digits make a try.
  const onPhoneCodeDigit = (digit: string) => {
    if (!phoneCodeCaller || !activeRoomName) return
    const step = addCodeDigit(phoneCodeBuffer, digit, phoneCodeChecking)
    phoneCodeBuffer = step.buffer
    if (step.submit) submitPhoneCode(step.submit)
  }

  // Watch gateway (mobile Track 2): bridges the native watchOS app's WS audio
  // + JSON into the user's LiveKit room via rtc-node. Opt-in — dormant unless
  // WATCH_GATEWAY=1 (port WATCH_GATEWAY_PORT, default 8742).
  if (process.env.WATCH_GATEWAY === '1') {
    const livekitUrl = process.env.LIVEKIT_URL || ''
    if (livekitUrl) {
      startWatchGateway({
        port: parseInt(process.env.WATCH_GATEWAY_PORT || '8742', 10),
        livekitUrl,
        getActiveRoom: () => activeRoomName,
        mintToken: mintAgentToken,
      })
    } else {
      console.log('⌚️ Watch gateway: WATCH_GATEWAY=1 but LIVEKIT_URL unset — not starting')
    }
  }

  // Track state
  let pendingSessionClose: Promise<void> | null = null  // Tracks async session close for reconnect safety
  let joinSeq = 0  // Newest join wins: joins queued behind a slow close must not all build a session
  let currentSession: voice.AgentSession | null = null
  // 0.9.81: callable handler reference — see registration site for why.
  let participantConnectedHandler: ((p: RemoteParticipant) => Promise<void>) | null = null
  // Identity of the user participant the voice session was last built for.
  // Only it may send state-changing data messages (data-sender-auth.ts).
  let controllingUserIdentity: string | null = null
  // Machine owner (Supabase user id), baked into machine env by the frontend
  // provisioning (platform-env.ts). Empty = single-tenant / local mode:
  // newest joiner becomes the controller. NOTE: machines provisioned before
  // this env existed lack it until their next create / update-osborn /
  // pool repoint re-bakes the env, and run in newest-joiner mode until then.
  const OWNER_USER_ID = (process.env.OSBORN_OWNER_USER_ID || '').trim()
  if (OWNER_USER_ID) console.log('🔐 Control bound to machine owner (OSBORN_OWNER_USER_ID set)')
  else console.log('🔓 OSBORN_OWNER_USER_ID unset: single-tenant mode, newest joiner controls the agent')
  let currentAgent: voice.Agent | null = null  // For updateChatCtx() context injection
  let currentLLM: ReturnType<typeof createClaudeLLM> | null = null

  // ============================================================
  // SLICE 1: HEADLESS BACKGROUND SESSION REGISTRY
  // Purely additive — zero changes to the focused voice path above.
  // The focused session (currentLLM / currentSession / currentAgent /
  // activeRoom) is untouched by everything below.
  // ============================================================
  type SessionSlot = SlotRecord<ReturnType<typeof createClaudeLLM>>
  // Cap: OSBORN_MAX_BG_SLOTS (default 2, at most 8). The live foreground session can never become a slot.
  const slots = new SlotRegistry<SessionSlot>({ foregroundId: () => currentLLM?.sessionId || currentResumeSessionId || null })
  let focusedSlotId: string | null = null  // reserved for future focused-slot wiring; not used yet

  // P1 host-agent anchor: the dashboard-started session that owns the room's env + keeps it alive.
  let hostActive = false
  let hostSessionId: string | null = null
  let hostWorkingDir: string | null = null

  // Agent-side "alone in room" leave timer (see Room-presence lifecycle note up
  // top). Armed in ParticipantDisconnected once a user has left; if no one
  // rejoins within the grace window the agent leaves LiveKit on its own.
  // Cancelled in ParticipantConnected. 3 min: long enough to ride out a brief
  // reconnect (page refresh, network blip), short enough that a forgotten
  // session costs ~3 min of connection-minutes instead of hours.
  let aloneTimer: ReturnType<typeof setTimeout> | null = null
  const ALONE_GRACE_MS = 3 * 60 * 1000

  // Arm (or re-arm) the alone timer: if no remote participant is present, leave
  // the LiveKit room after the grace window. Called on Connected (covers a
  // machine woken but then abandoned before the user joined) and on
  // ParticipantDisconnected (covers a finished session). Cancelled the moment a
  // user joins. Net invariant: the agent never holds an empty room beyond
  // ALONE_GRACE_MS, in any scenario — the root cause of the 25h burn.
  // P1: room stays alive while the host anchor is active or any background slot
  // is running. Teardown timers below early-return on this so a dashboard-started
  // session + its background dispatches aren't killed by the empty-room grace.
  // Work the user left running when they hung up (keep-working, below) holds the
  // machine the same way, until it finishes or hits its cap.
  let keepWorkingActive = false
  const agentsActive = (): boolean => hostActive || slots.size > 0 || keepWorkingActive
  // Release the host anchor + hard-kill background slots at a genuine session-end
  // boundary so the room can idle-exit (agentsActive → false). Idempotent. MUST be
  // called before arming idle-exit on EVERY path where the session ends, or the
  // empty-room billing burn returns — the keep-alive guard is only as safe as its
  // release sites (endMeeting / intentional-leave / destroyRoomSession / disconnect).
  // #993: the call ended: every queue item this call took is released (set once the founder queue is wired below). Not while
  // the brain is parked (a reconnect grace, or "keep working after I hang up"): it is still on the item; freeWarm releases.
  let releaseTakenWork = async (): Promise<void> => {}
  const releaseAgents = (keepDemoted = false): void => {
    hostActive = false
    hostSessionId = null
    hostWorkingDir = null
    slots.releaseAll(keepDemoted)
    if (!warmLLM) void releaseTakenWork()
  }

  const armAloneTimer = () => {
    if (agentsActive()) return
    if (aloneTimer) clearTimeout(aloneTimer)
    aloneTimer = null
    if (!activeRoom || peopleIn(activeRoom) > 0) return
    aloneTimer = setTimeout(() => {
      aloneTimer = null
      if (activeRoom && peopleIn(activeRoom) === 0 && livekitState.status === 'connected') {
        console.log(`🕊️ Alone in room ${ALONE_GRACE_MS / 1000}s — destroying room session to stop connection-minute burn`)
        intentionalLeave = true
        // Fresh-Room-per-session (0.9.83): tear down + discard the instance
        // rather than room.disconnect() on a reused Room.
        destroyRoomSession('alone-timer').catch((e) => console.error('alone-leave destroyRoomSession failed:', e))
      }
    }, ALONE_GRACE_MS)
  }

  // 0.9.83: Fast tab-close leave. When a real session ENDS (user left / closed
  // the tab), LiveKit has already dropped that participant server-side, so we
  // don't need the full 3-min alone grace — free the room in ~20s. A short
  // grace still rides out a quick refresh/rejoin. This shrinks the "ghost
  // participant" window that compounds room churn; the 3-min alone-timer
  // remains for the woken-but-never-joined case (armed on connect).
  let fastLeaveTimer: ReturnType<typeof setTimeout> | null = null
  const POST_LEAVE_GRACE_MS = 20 * 1000
  // `graceMs`: a brain parked after an abrupt drop (no hang-up, #1125) keeps the room for its reconnect grace.
  const armFastLeaveTimer = (graceMs: number = POST_LEAVE_GRACE_MS) => {
    if (agentsActive()) return
    if (fastLeaveTimer) clearTimeout(fastLeaveTimer)
    fastLeaveTimer = null
    if (!activeRoom || peopleIn(activeRoom) > 0) return
    fastLeaveTimer = setTimeout(() => {
      fastLeaveTimer = null
      if (activeRoom && peopleIn(activeRoom) === 0 && livekitState.status === 'connected') {
        console.log(`🚪 Room empty ${graceMs / 1000}s after session end (tab close / leave) — destroying room session`)
        intentionalLeave = true
        destroyRoomSession('fast-leave').catch((e) => console.error('fast-leave destroyRoomSession failed:', e))
      }
    }, graceMs)
  }
  const cancelFastLeaveTimer = () => { if (fastLeaveTimer) { clearTimeout(fastLeaveTimer); fastLeaveTimer = null } }

  // ── 0.9.73: Idle machine self-stop (the $123 Fly bill fix) ──
  // After an intentional alone-leave the agent used to sit "idle, awaiting
  // /connect-room" forever — process alive, Fly machine `started`, billing
  // performance-2x 24/7 (~$62/mo). Confirmed twice: room osborn-3h6htr held
  // a zombie WS Jun 18→22 (5,700+ min "In progress" on the LiveKit dashboard),
  // and the July invoice ($123.61) showed two 4GB machines running the whole
  // cycle. The machine's restart policy is `on-failure`, so `process.exit(0)`
  // cleanly STOPS the machine (billing stops, volume + JSONL persist) while
  // crashes still auto-restart. The frontend's startSandbox() boots a stopped
  // machine on the next Resume, so warm-idle buys nothing but cost.
  //
  // Armed when livekitState.status flips to 'idle' (intentional leave), and by
  // the zombie watchdog below. Cancelled implicitly: before exiting we re-check
  // that we're still idle/disconnected — any /connect-room in the window aborts.
  // Local dev (no FLY_APP_NAME) never exits. Override with OSBORN_IDLE_EXIT=0.
  const IDLE_EXIT_GRACE_MS = 15 * 60 * 1000  // 15 min (0.9.120, user directive): rides out setup gaps — user returning, opening the Meet, admitting the bot — before the machine self-stops. Was 10 min, which cold-stopped the test machine between sessions.
  let idleExitTimer: ReturnType<typeof setTimeout> | null = null
  const armIdleExitTimer = (reason: string) => {
    if (!process.env.FLY_APP_NAME || process.env.OSBORN_IDLE_EXIT === '0') return
    if (idleExitTimer) clearTimeout(idleExitTimer)
    console.log(`⏻ [IDLE-EXIT] armed (${IDLE_EXIT_GRACE_MS / 60000} min) — reason: ${reason}`)
    idleExitTimer = setTimeout(() => {
      idleExitTimer = null
      const idleNow = () => (livekitState.status === 'idle' || livekitState.status === 'failed') && (!activeRoom || peopleIn(activeRoom) === 0) && !agentsActive()
      if (idleNow()) {
        console.log(`⏻ [IDLE-EXIT] still idle after grace — exiting 0 so Fly stops the machine (billing stops; next Resume boots it)`)
        // File open follow-through items, give the log tee a beat to flush, then stop the machine.
        // releaseAll resolves at once when nothing is taken; re-checked after, since a call may have joined during the release.
        void Promise.race([releaseTakenWork(), new Promise((r) => setTimeout(r, 5000))]).then(() => {
          if (idleNow()) return flushLastSessionThenExit('idle_exit', 0, 2000)
          console.log(`⏻ [IDLE-EXIT] aborted after release — status=${livekitState.status} participants=${peopleIn(activeRoom)}`)
        })
      } else {
        console.log(`⏻ [IDLE-EXIT] aborted — status=${livekitState.status} participants=${peopleIn(activeRoom)}`)
      }
    }, IDLE_EXIT_GRACE_MS)
  }
  const cancelIdleExitTimer = () => {
    if (idleExitTimer) {
      clearTimeout(idleExitTimer)
      idleExitTimer = null
      console.log('⏻ [IDLE-EXIT] cancelled — activity resumed')
    }
  }

  // ── 0.9.258: KEEP-WARM RE-ATTACH (default-ON; OSBORN_KEEP_WARM=off to disable) ──
  // On a hard disconnect we normally kill the Claude subprocess (killCurrentLLM),
  // so a reconnect must cold-resume the JSONL — a 21–40s replay of the active
  // context window on a big session. Keep-warm instead PARKS the live subprocess
  // for a short grace: a reconnect to the SAME session re-attaches with ZERO
  // replay. The parked brain is independent of the LiveKit room/machine — it
  // costs only memory, and is bounded by THREE backstops so it can never leak
  // into the $123 empty-room/idle-machine bill:
  //   1. normal room teardown still runs on a network drop (releaseAgents +
  //      fast-leave) — the parked brain does NOT hold the room (it's no longer
  //      `currentLLM` nor in `slots`, so agentsActive() is false);
  //   2. a grace timer frees the parked brain if no reconnect arrives;
  //   3. an INDEPENDENT watchdog hard-kills it at a ceiling even if (2) is buggy
  //      (while keep-working runs, its cap timer replaces (2) and (3).)
  // One-owner invariant: the subprocess is owned by exactly one of
  // {currentLLM, warmLLM}, or it's aborted — never two live, never orphaned.
  // DEFAULT-ON (user, 2026-10-21): the three backstops above — not the flag —
  // are what make this safe, so it ships live. OSBORN_KEEP_WARM=off is the
  // escape hatch if a billing anomaly ever appears.
  const KEEP_WARM = process.env.OSBORN_KEEP_WARM !== 'off'
  // CLICK-TIME OVERLAP (default-ON; OSBORN_CONNECT_OVERLAP=off to disable): on a
  // resumed connect, eager-prime the JSONL replay so it overlaps the user
  // getting situated + speaking, instead of paying it serially on the first
  // message. Reuses the SAME subprocess that turn would spawn, so it only moves
  // the cost earlier — no extra subprocess, no billing delta.
  const CONNECT_OVERLAP = process.env.OSBORN_CONNECT_OVERLAP !== 'off'

  // ── CONNECT TIMING (0.9.259): physically measure every stage from the
  // dashboard button click → first REAL agent answer (excluding the hardcoded
  // "Welcome back" greeting). The frontend stamps the click (clickTs) and
  // forwards it in participant metadata; the agent stamps each server-side stage
  // and prints a single breakdown so we can see exactly what eats the seconds.
  // One live line per mark + a summary table at the first real answer.
  let connectTiming: {
    clickTs: number | null
    connectRoomTs: number
    marks: Array<{ label: string; ts: number }>
    sawUserMsg: boolean
    answered: boolean
  } | null = null
  const ctReset = () => {
    connectTiming = { clickTs: null, connectRoomTs: Date.now(), marks: [], sawUserMsg: false, answered: false }
  }
  const ctMark = (label: string) => {
    if (!connectTiming) return
    const ts = Date.now()
    connectTiming.marks.push({ label, ts })
    const prev = connectTiming.marks.length > 1 ? connectTiming.marks[connectTiming.marks.length - 2].ts : connectTiming.connectRoomTs
    const base = connectTiming.clickTs || connectTiming.connectRoomTs
    console.log(`⏱️ [CT] ${label}  +${ts - base}ms from ${connectTiming.clickTs ? 'CLICK' : 'connect-room'}  (Δ${ts - prev}ms prev)  [${new Date(ts).toISOString()}]`)
  }
  const ctSummary = () => {
    if (!connectTiming) return
    const base = connectTiming.clickTs || connectTiming.connectRoomTs
    const lines = connectTiming.marks.map((m, i) => {
      const prev = i > 0 ? connectTiming!.marks[i - 1].ts : base
      return `    ${String(m.ts - base).padStart(6)}ms  (Δ${m.ts - prev}ms)  ${m.label}`
    })
    const total = connectTiming.marks.length ? connectTiming.marks[connectTiming.marks.length - 1].ts - base : 0
    console.log(
      `\n⏱️ ═══ CONNECT TIMING BREAKDOWN ═══\n` +
      `   base = ${connectTiming.clickTs ? 'dashboard CLICK' : 'server connect-room (no clickTs from frontend)'} @ ${new Date(base).toISOString()}\n` +
      lines.join('\n') +
      `\n   ──────────────────────────────\n   TOTAL click→first-real-answer: ${total}ms (${(total / 1000).toFixed(1)}s)\n⏱️ ═══════════════════════════════\n`,
    )
  }
  const REATTACH_GRACE_MS = Number(process.env.OSBORN_REATTACH_GRACE_MS || 150_000)  // 2.5 min reconnect window (user: 2–3 min)
  const WARM_HARD_CEILING_MS = Number(process.env.OSBORN_WARM_CEILING_MS || 420_000) // 7 min absolute backstop
  // Time-boxed session (#1046): declared here so every early assignment sees it.
  let timeBox: TimeBox | null = null
  let warmLLM: ReturnType<typeof createClaudeLLM> | null = null
  let warmSessionId: string | null = null
  let warmExpiry = 0
  let warmGraceTimer: ReturnType<typeof setTimeout> | null = null
  let warmWatchdog: ReturnType<typeof setTimeout> | null = null
  const warmStats = { starts: 0, reattachHits: 0, wastedTimeouts: 0, watchdogKills: 0, mismatchKills: 0 }

  // Library catch-up sweep: never touches a session that is still running (focused, parked or background).
  const liveSessionIds = (): string[] =>
    [warmParkKey(currentLLM as any), warmSessionId, ...[...slots.values()].map(s => warmParkKey(s.llm as any))].filter((id): id is string => !!id)
  setLibraryLiveSessions(liveSessionIds)
  setTimeout(() => {
    try {
      launchLibrarySweep(liveSessionIds(), 'startup')
      void launchLoopsFlush('drain', 'startup')
    } catch { /* fail-open */ }
  }, 120_000).unref()
  // Periodic sweep (#452): ledgers the live flush missed. Ticks every 5 min; files every 25 min while a session is connected, else daily.
  let lastLoopsSweep = Date.now()
  setInterval(() => {
    try {
      if (!sweepDue(Date.now(), lastLoopsSweep, !!currentLLM)) return
      lastLoopsSweep = Date.now()
      void launchLoopsFlush({ sweep: liveSessionIds() }, 'sweep')
    } catch { /* fail-open */ }
  }, 5 * 60_000).unref()

  // The outbound events createDirectSession() OWNS the wiring for. Stripped on
  // every (re-)wire so a re-attached subprocess ends up with exactly one
  // listener per event — no double TTS, no stacked handlers. Only OUR event
  // names; PipelineDirectLLM's internal emitter wiring is never touched.
  const DIRECT_SESSION_WIRED_EVENTS = [
    'session_id', 'mcp_servers_changed', 'tool_use', 'tool_result',
    'assistant_text', 'assistant_result', 'tts_chunks', 'permission_request',
    'tts_say', 'session_resume_failed', 'checkpoint_captured',
    'dispatch_rejected', 'task_completed', 'agent_started', 'steward_verdict', 'steward_gate', 'agent_result', 'tool_blocked',
  ] as const

  // The restore point a dry run last approved, for the confirm step (#779).
  let rewindPreviewed: RewindPreviewed | null = null

  // ── KEEP WORKING AFTER HANG-UP ──
  // When the user ends the call while the agent is mid-task and chooses "Keep
  // working" (data message keep_working), the keep-warm park below drops its
  // short grace: the brain runs until its turn and tasks finish (then a phone
  // notice, and the normal re-attach grace), or until the machine's own idle
  // timeout (IDLE_EXIT_GRACE_MS, 15 min) has passed since the hang-up, when it
  // is stopped. keepWorkingActive holds the machine (idle-exit, recycle); the
  // room still tears down. A reconnect re-attaches through claimWarm.
  let keepWorkingRequested = false
  let keepWorkingPoll: ReturnType<typeof setInterval> | null = null
  let keepWorkingCap: ReturnType<typeof setTimeout> | null = null
  const stopKeepWorking = (): void => {
    if (keepWorkingPoll) { clearInterval(keepWorkingPoll); keepWorkingPoll = null }
    if (keepWorkingCap) { clearTimeout(keepWorkingCap); keepWorkingCap = null }
    keepWorkingActive = false
  }
  // Every timer that can end or free the parked brain.
  const clearWarmTimers = (): void => {
    stopKeepWorking()
    if (warmGraceTimer) { clearTimeout(warmGraceTimer); warmGraceTimer = null }
    if (warmWatchdog) { clearTimeout(warmWatchdog); warmWatchdog = null }
  }
  // A session a switch left running in a slot (#832) that is still mid-turn.
  const demotedBusy = (): boolean => slots.list().some(e => { const sl = slots.get(e.id); return !!sl?.demoted && !((sl.llm as any)?.busyState?.()?.idle ?? true) })
  // Called right after parkWarm, once the room teardown is armed.
  const keepWorkingAfterLeave = (): void => {
    if (!warmLLM) return
    clearWarmTimers()
    const started = Date.now()
    warmExpiry = started + IDLE_EXIT_GRACE_MS  // a reconnect while it works re-attaches
    keepWorkingActive = true
    console.log(`🏃 [KEEP-WORKING] user hung up mid-task — working on for up to ${IDLE_EXIT_GRACE_MS / 60000} min`)
    keepWorkingPoll = setInterval(() => {
      const busy = (warmLLM as any)?.busyState?.()
      if (busy?.permissionPending) {
        // Blocked on an approval. If a phone push is out, its answer reaches the
        // parked brain, so keep waiting (the cap still applies); otherwise nobody
        // can answer, so fall back to the grace.
        if (phonePushPending()) return
        stopKeepWorking()
        console.log('✋ [KEEP-WORKING] waiting on an approval no phone can answer — normal re-attach grace from here')
        warmExpiry = Date.now() + REATTACH_GRACE_MS
        armWarmTimers()
        return
      }
      if (!(busy?.idle ?? true) || demotedBusy()) return
      stopKeepWorking()
      const mins = Math.max(1, Math.round((Date.now() - started) / 60000))
      console.log(`🏁 [KEEP-WORKING] finished after ~${mins} min — normal re-attach grace from here`)
      void notifyPhone(`Osborn finished the work you left running (${mins} min). Open Voice Native to see the result.`)
      // Osborn rings the user (#369; the frontend checks consent and the number).
      void requestPhoneCall('done')
      warmExpiry = Date.now() + REATTACH_GRACE_MS
      armWarmTimers()
    }, 15_000)
    keepWorkingCap = setTimeout(() => {
      console.log(`⏱️ [KEEP-WORKING] cap reached (${IDLE_EXIT_GRACE_MS / 60000} min) — stopping`)
      freeWarm('keep_working_cap')
      void notifyPhone(`Osborn stopped the work you left running after ${IDLE_EXIT_GRACE_MS / 60000} minutes. Reconnect to continue it.`)
    }, IDLE_EXIT_GRACE_MS)
  }

  // Abort + clear the parked brain. Clears BOTH timers so grace/watchdog can't
  // double-fire. Used on grace expiry, watchdog, and session mismatch.
  const killWarm = (reason: string): void => {
    clearWarmTimers()
    if (warmLLM) {
      try {
        const llm = warmLLM as any
        cancelPushOf(llm)
        if (typeof llm.abortQuery === 'function') llm.abortQuery()
        else if (typeof llm.abortAgent === 'function') llm.abortAgent()
      } catch (err) {
        console.error(`❌ killWarm(${reason}) abort failed:`, err instanceof Error ? err.message : err)
      } finally {
        launchLibraryOnSessionEnd(warmSessionId, (warmLLM as any)?.workingDirectory || workingDir, `warm_${reason}`)
      }
    }
    if (warmLLM) console.log(`🧊 [KEEP-WARM] freed warm slot (${reason})`)
    warmLLM = null
    warmSessionId = null
    warmExpiry = 0
  }

  // Grace timer (free memory if no reconnect) + INDEPENDENT watchdog ceiling.
  // Both end in the SAME teardown (freeWarm, also keep-working's cap): kill warm →
  // releaseAgents → fast-leave (a room the kept slots held) → arm idle-exit, so the
  // machine always self-stops within WARM_HARD_CEILING_MS + idle-grace (keep-working:
  // its cap + the re-attach grace + idle-grace).
  const freeWarm = (reason: string): void => {
    killWarm(reason)
    releaseAgents()
    armFastLeaveTimer()
    armIdleExitTimer(`warm-${reason}`)
  }
  const armWarmTimers = (): void => {
    if (warmGraceTimer) clearTimeout(warmGraceTimer)
    if (warmWatchdog) clearTimeout(warmWatchdog)
    warmGraceTimer = setTimeout(() => {
      warmGraceTimer = null
      warmStats.wastedTimeouts++
      console.log('🧊 [KEEP-WARM] grace expired with no reconnect — freeing warm slot')
      freeWarm('grace_expired')
    }, REATTACH_GRACE_MS)
    warmWatchdog = setTimeout(() => {
      warmWatchdog = null
      warmStats.watchdogKills++
      console.warn('🧊 [KEEP-WARM] WATCHDOG ceiling hit — hard-freeing warm slot (backstop)')
      freeWarm('watchdog_ceiling')
    }, WARM_HARD_CEILING_MS)
  }

  // Move currentLLM → warm slot WITHOUT aborting it (the park). If there's no
  // session id to key re-attach on, there's nothing to reuse — abort instead so
  // we never strand an unkeyable subprocess.
  const parkWarm = (reason: string): void => {
    if (!currentLLM) return
    timeBox = null  // the hand-off sweep needs the user in the room
    // Key by the init id, else the id the live query was spawned for (a primed /
    // just-switched session has no init id yet — killing it lost the warm brain).
    const sid = warmParkKey(currentLLM as any) || undefined
    if (!sid) {
      console.log(`🔥 [KEEP-WARM] no sessionId to key re-attach — aborting instead (${reason})`)
      killCurrentLLM(reason + '_no_sessionid')
      currentLLM = null
      return
    }
    // Supersede any existing parked brain (one-owner): abort the old one first.
    if (warmLLM && warmLLM !== currentLLM) { warmStats.mismatchKills++; killWarm('superseded_by_new_park') }
    warmLLM = currentLLM
    warmSessionId = sid
    warmExpiry = Date.now() + REATTACH_GRACE_MS
    currentLLM = null
    warmStats.starts++
    armWarmTimers()
    console.log(`🔥 [KEEP-WARM] parked session ${sid.slice(0, 8)} (${reason}); grace ${REATTACH_GRACE_MS / 1000}s, ceiling ${WARM_HARD_CEILING_MS / 1000}s`)
  }

  // Detach the parked brain for reuse WITHOUT aborting it, cancelling its timers.
  // Caller takes ownership (becomes currentLLM via createDirectSession).
  const claimWarm = (): ReturnType<typeof createClaudeLLM> | null => {
    clearWarmTimers()
    const llm = warmLLM
    warmLLM = null
    warmSessionId = null
    warmExpiry = 0
    warmStats.reattachHits++
    return llm
  }

  // ── MEM PROBE v2 + GRACEFUL SELF-RECYCLE (leak hunt, 0.9.263) ──
  // v1 (0.9.262) proved the crash shape: transient 1–2.4GB allocation spikes on
  // a ~17MB/min creeping post-GC baseline; every suspect counter stayed in the
  // kilobytes — the retained content is NOT in the registries. v2 adds:
  //   • 15s sampling with SPIKE detection — a ≥200MB jump between samples logs
  //     an immediate [MEM-SPIKE] line carrying lastMsg attribution from the SDK
  //     consumer (what just flowed through names the allocator); the normal
  //     [MEM] cadence line still prints every 2 min (8 ticks).
  //   • GRACEFUL SELF-RECYCLE, two tiers, so the process never OOM-dies:
  //       SOFT (≥82% of ceiling, idle: no user in room, voice quiet, no bg
  //       agents) → exit(0): machine stops cleanly, next connect boots a fresh
  //       low-memory process and resumes the session. Same shape as idle-exit,
  //       just memory-triggered.
  //       HARD (≥95% of ceiling, even mid-session) → notify frontend, exit(1):
  //       Fly's on-failure policy restarts the process immediately; the client
  //       auto-rejoin + resume recovers in ~15s — vs an uncontrolled OOM crash
  //       mid-sentence (same outcome, but announced and at a flush boundary).
  //   Local dev (no FLY_APP_NAME) never self-exits. Ceiling read from V8 (the
  //   --max-old-space-size the launcher set). Escape hatch: OSBORN_RECYCLE=off.
  const HEAP_LIMIT_MB = Math.round(getHeapStatistics().heap_size_limit / 1048576)
  const RECYCLE_ON = process.env.OSBORN_RECYCLE !== 'off'
  const RECYCLE_SOFT_MB = Math.round(HEAP_LIMIT_MB * Number(process.env.OSBORN_RECYCLE_SOFT_FRAC || 0.82))
  const RECYCLE_HARD_MB = Math.round(HEAP_LIMIT_MB * Number(process.env.OSBORN_RECYCLE_HARD_FRAC || 0.95))
  let memHighWaterMB = 0
  let memLastSampleMB = 0
  let memTick = 0
  let recycling = false
  console.log(`🧠 [MEM] heap ceiling ${HEAP_LIMIT_MB}MB — soft recycle ≥${RECYCLE_SOFT_MB}MB (idle only), hard ≥${RECYCLE_HARD_MB}MB`)

  const memLine = (tag: string, m: NodeJS.MemoryUsage & { arrayBuffers?: number }) => {
    const mb = (b: number | undefined) => Math.round((b || 0) / 1048576)
    const s = (currentLLM as any)?.getMemDebug?.() ?? {}
    const chatCtxItems = (currentAgent as any)?.chatCtx?.items?.length ?? -1
    const structs = Object.entries(s).map(([k, v]) => `${k}=${v}`).join(' ')
    return `🧠 [${tag}] heapUsed=${mb(m.heapUsed)}MB heapTotal=${mb(m.heapTotal)}MB rss=${mb(m.rss)}MB ` +
      `external=${mb(m.external)}MB arrayBuffers=${mb(m.arrayBuffers)}MB high=${memHighWaterMB}/${HEAP_LIMIT_MB}MB ` +
      `chatCtxItems=${chatCtxItems} slots=${slots.size} warm=${warmLLM ? 1 : 0} ${structs}`
  }

  // Safe to recycle = nothing a restart would interrupt: no user in the room,
  // voice pipeline quiet, no host/background agents running.
  const safeToRecycle = (): boolean => {
    const noUser = !activeRoom || peopleIn(activeRoom) === 0
    const voiceQuiet = !currentSpeechHandle && voiceQueue.length === 0 && userState !== 'speaking'
    return noUser && voiceQuiet && !agentsActive()
  }

  setInterval(() => {
    try {
      const m = process.memoryUsage() as NodeJS.MemoryUsage & { arrayBuffers?: number }
      const usedMB = Math.round(m.heapUsed / 1048576)
      if (usedMB > memHighWaterMB) memHighWaterMB = usedMB
      memTick++
      const spiked = memLastSampleMB > 0 && usedMB - memLastSampleMB >= 200
      if (spiked) console.log(memLine('MEM-SPIKE', m) + ` Δ=+${usedMB - memLastSampleMB}MB/15s`)
      else if (memTick % 8 === 0) console.log(memLine('MEM', m))
      memLastSampleMB = usedMB

      // Self-recycle tiers (Fly only, never local dev, escape hatch honored).
      if (!RECYCLE_ON || !process.env.FLY_APP_NAME || recycling) return
      if (usedMB >= RECYCLE_HARD_MB) {
        recycling = true
        console.warn(`♻️ [MEM] HARD recycle: heapUsed ${usedMB}MB ≥ ${RECYCLE_HARD_MB}MB (95% of ${HEAP_LIMIT_MB}MB) — restarting process NOW to pre-empt an OOM crash; client auto-rejoin + resume recovers`)
        sendToFrontend({ type: 'agent_recycling', reason: 'memory_hard', heapMB: usedMB }).catch(() => {})
        // exit(1): on-failure policy RESTARTS the process (machine stays up). Best-effort flush, hard-boxed at 3s.
        void flushLastSessionThenExit('mem_hard', 1, 1500, 3000)
      } else if (usedMB >= RECYCLE_SOFT_MB && safeToRecycle()) {
        recycling = true
        console.warn(`♻️ [MEM] SOFT recycle: heapUsed ${usedMB}MB ≥ ${RECYCLE_SOFT_MB}MB and idle — stopping cleanly; next connect boots a fresh process and resumes`)
        void flushLastSessionThenExit('mem_soft', 0, 1500)   // exit(0): machine stops (same as idle-exit); next Resume boots fresh
      }
    } catch { /* probe must never break the agent */ }
  }, 15_000).unref()

  // ── 0.9.83: Zombie-presence watchdog + event-loss adopter DELETED ──
  // Both poll-based layers existed solely to compensate for Room-reuse damage:
  //   • zombie-watchdog: RoomEvent callbacks stopped firing after a leave/rejoin
  //     cycle because Room.disconnect() had already run removeAllListeners()
  //     (room.js:584), so even real disconnects went unobserved.
  //   • adopt-poll: ParticipantConnected stopped being delivered on a reused
  //     Room for the same reason.
  // Under fresh-Room-per-session (createRoomSession / destroyRoomSession) the
  // event stream is trustworthy again — every session gets a Room with freshly
  // wired handlers, and we NEVER reuse a Room after disconnect. The legitimate
  // race the adopt-poll also covered (a participant already in the room at join
  // time, who fires no ParticipantConnected event) is now handled once, at the
  // right moment, by the adopt-sweep inside createRoomSession(). The idle-exit
  // timer (above) remains as the billing backstop.

  /**
   * Hard-kill the in-flight Claude SDK query AND the persistent subprocess.
   *
   * Why this exists: the persistent ClaudeLLM session is deliberately kept alive
   * across user messages to avoid JSONL replay (see CLAUDE.md "Persistent Session
   * Architecture"). When the participant disconnects, simply nulling `currentLLM`
   * drops the JS reference but does NOT kill the underlying Claude Code subprocess
   * — the SDK keeps draining the MessageChannel, running tools, and pushing TTS
   * calls into a now-null voice session. Visible in logs as repeated:
   *   "⚠️ tts_say fired but currentSession is null — text dropped"
   * followed by orphaned `🔧 Claude: Bash` calls and `📍 Checkpoint captured` lines
   * that nobody is listening to. Wasted compute, wasted tokens, possible side effects.
   *
   * The right cleanup is `abortQuery()` (on ClaudeLLM directly) or `abortAgent()`
   * (on PipelineDirectLLM, which wraps ClaudeLLM). They both call into
   * `closeSession()` → kills the subprocess. We duck-type to handle both class
   * shapes since `currentLLM` can hold either, depending on voice mode.
   */
  function killCurrentLLM(reason: string): void {
    if (!currentLLM) return
    timeBox = null
    try {
      const llm = currentLLM as any
      cancelPushOf(llm)
      // NOTE (fast-brain migration): the old summary-index 10s setInterval watcher
      // was retired — fast-brain now reads the recall store (session.db) directly,
      // so there is no per-LLM timer holding the PipelineDirectLLM → ClaudeLLM graph
      // alive anymore. We only abort the SDK subprocess here.
      if (typeof llm.abortQuery === 'function') {
        llm.abortQuery()
      } else if (typeof llm.abortAgent === 'function') {
        llm.abortAgent()
      } else {
        console.warn(`⚠️ killCurrentLLM(${reason}): no abort method on currentLLM`)
      }
    } catch (err) {
      console.error(`❌ killCurrentLLM(${reason}) failed:`, err instanceof Error ? err.message : err)
    } finally {
      launchLibraryOnSessionEnd(warmParkKey(currentLLM as any), (currentLLM as any)?.workingDirectory || workingDir, reason)
    }
  }

  // Steward verdict card + sign-off gate line (#221) → chat. A background slot sends only a one-line
  // background_steward (#255): its card lives in that session's own sidecar, and an older frontend
  // ignores the unknown type instead of painting the slot's card into the focused chat.
  function forwardStewardEvents(events: { on(event: string, fn: (d: any) => void): unknown }, slotId?: string): void {
    events.on('steward_verdict', (v: any) => {
      sendToFrontend(slotId ? { type: 'background_steward', slotId, verdict: v.verdict, summary: v.summary } : { type: 'steward_verdict', ...v }).catch(() => {})
    })
    events.on('steward_gate', (d: any) => {
      sendToFrontend({ type: slotId ? 'background_steward' : 'steward_gate', ...(slotId ? { slotId, gate: d.decision } : { decision: d.decision }), message: d.message }).catch(() => {})
    })
    // A named sub-agent's return (#212): the focused chat only; a background slot keeps it in its own sidecar.
    if (!slotId) events.on('agent_result', (r: any) => { sendToFrontend({ type: 'agent_result', ...r }).catch(() => {}) })
  }

  // A background slot's output → the frontend, tagged with its slot id; never TTS or voice. Used by a spawned
  // slot (its own emitter) and a demoted foreground session (its ClaudeLLM's events, #832).
  function wireSlotEvents(slotId: string, emitter: import('node:events').EventEmitter): void {
    emitter.on('assistant_text', ({ text }: { text: string }) => {
      sendToFrontend({ type: 'claude_output', slotId, text }).catch(() => {})
    })
    emitter.on('tool_use', ({ name, input, agentRole }: any) => {
      sendToFrontend({ type: 'tool_use', slotId, name, input, agentRole }).catch(() => {})
    })
    emitter.on('tool_result', ({ name, response, agentRole }: any) => {
      sendToFrontend({ type: 'tool_result', slotId, name, response, agentRole }).catch(() => {})
    })
    emitter.on('tool_blocked', ({ name, reason }: any) => {
      sendToFrontend({ type: 'tool_blocked', slotId, name, reason }).catch(() => {})
    })
    emitter.on('session_id', ({ sessionId: sid }: { sessionId: string }) => {
      sendToFrontend({ type: 'background_session_ready', slotId, sessionId: sid }).catch(() => {})
    })
    // P1: a real dispatch finished — notify the frontend. The [BACKGROUND_INIT]
    // ack also fires assistant_result, so gate on dispatchInFlight to skip it.
    emitter.on('assistant_result', ({ text }: { text: string }) => {
      const slot = slots.get(slotId)
      if (!slot) return
      // The [BACKGROUND_INIT] kickoff also fires assistant_result and, on the cold-spawn
      // dispatch path, can arrive AFTER dispatchInFlight was set. Consume that first result
      // as the kickoff ack so it's never mis-reported as (and never clobbers) the dispatch's
      // real answer.
      if (!slot.kickoffDone) { slot.kickoffDone = true; return }
      if (!slot.dispatchInFlight) return  // only notify for a real dispatched instruction
      slot.dispatchInFlight = false
      sendToFrontend({ type: 'background_update', sessionId: slotId, stage: 'done', summary: (text || '').trim().slice(0, 500) }).catch(() => {})
    })
  }

  // ============================================================
  // SLICE 1: spawnBackgroundSession
  // Creates a fully headless ClaudeLLM subprocess that resumes an
  // existing session.  No AgentSession, no room, no TTS/voice.
  // Output events are forwarded to the frontend data channel only,
  // tagged with the slot id so the frontend can distinguish them.
  // ============================================================
  async function spawnBackgroundSession(sessionId: string, bgWorkingDir?: string): Promise<void> {
    // Foreground, duplicate and cap checks (slots.admit); add() below follows with no await between.
    // Never background the LIVE foreground session: two Claude processes appending to the same
    // session JSONL corrupt the transcript.
    const seat = slots.admit(sessionId)
    if (!seat.ok) {
      console.warn(`⚠️ spawnBackgroundSession: ${seat.error}`)
      ;(currentLLM as any)?.recordLoop?.({ kind: 'slot_refused', id: loopIds.slot(sessionId), text: `Background session was refused: ${sessionId.slice(0, 8)} (${seat.error})`, source: 'inferred', origin: 'system' })
      await sendToFrontend({ type: 'background_session_error', slotId: sessionId, error: seat.error })
      return
    }

    const slotWorkingDir = bgWorkingDir || workingDir
    const slotId = sessionId  // use sessionId as the slot id for traceability

    console.log(`🔲 Spawning background slot: sessionId=${slotId.substring(0, 8)} cwd=${slotWorkingDir}`)

    // Create a headless LLM instance — reuse the same factory, no voice options.
    // permissionMode bypassPermissions: no dialogs (headless — nobody to click Allow).
    // No AgentSession, no room involvement.
    const bgLLM = createClaudeLLM({
      workingDirectory: slotWorkingDir,
      sessionBaseDir: slotWorkingDir,
      resumeSessionId: sessionId,
      voiceMode: 'direct',           // picks up the research system prompt
      skipTTSQueue: false,           // not going through TTS at all
      permissionMode: 'bypassPermissions',
    })

    // Register slot BEFORE cold-starting so list_slots is accurate from the
    // first moment even if the subprocess takes a few seconds to init.
    const slot = slots.add({ id: slotId, llm: bgLLM, isFocused: false, workingDir: slotWorkingDir })

    // Dedicated EventEmitter for this background slot's SDK events.
    // Forwards every event to the frontend data channel tagged with slotId.
    // NEVER touches session.say() / TTS / voice.
    const { EventEmitter: SlotEventEmitter } = await import('node:events')
    const bgEmitter = new SlotEventEmitter()

    wireSlotEvents(slotId, bgEmitter)
    // A failed resume or a crash in the background consumer (claude-llm #startBackgroundConsumer
    // catch): abort the slot and drop it so it stops holding a cap seat, then tell the frontend so
    // its "Spawning…" clears instead of hanging forever.
    cleanUpSlotOnFailure(bgEmitter, slots, slot, ({ kind, error, data }) => {
      if (kind === 'session_resume_failed') console.error(`❌ Background slot ${slotId.substring(0, 8)}: resume failed — requested ${data?.requestedSessionId?.substring(0, 8)} got ${data?.actualSessionId?.substring(0, 8)}`)
      else console.error(`❌ Background slot ${slotId.substring(0, 8)}: consumer error — ${data?.message}`)
      sendToFrontend({ type: 'background_session_error', slotId, error }).catch(() => {})
      armAloneTimer()
    })
    // Wire up the LLM's internal EventEmitter so hook-emitted events also flow.
    bgLLM.events.on('session_id', (data: any) => bgEmitter.emit('session_id', data))
    bgLLM.events.on('tool_blocked', (data: any) => bgEmitter.emit('tool_blocked', data))
    forwardStewardEvents(bgLLM.events, slotId)

    // Build minimal sdkOptions for the headless cold start.
    // resume: sessionId brings up real prior context from JSONL.
    // env: CLAUDE_CODE_DISABLE_AUTO_MEMORY prevents concurrent subprocesses
    // from racing the shared ~/.claude/CLAUDE.md memory file.
    // CLAUDE_CONFIG_DIR is intentionally NOT overridden — shared config is fine.
    // Platform secrets (LiveKit keys, sync token, Supabase admin keys, Fly tokens, anything
    // named SECRET/PRIVATE_KEY) are stripped from the slot's copy (buildSlotEnv).
    // Claude Code refuses bypassPermissions / --dangerously-skip-permissions when the
    // process runs as root — and every Fly machine runs Osborn as root, so without this
    // EVERY headless background spawn dies on launch. IS_SANDBOX=1 is Claude Code's
    // sanctioned "this is an isolated container, root is acceptable" signal — accurate
    // for a per-user Fly VM. Set on the CHILD's env copy ONLY (bgEnv); the main voice
    // agent's process.env is never touched. Panel-spawned instances are user-initiated
    // and intentionally run on the machine's Claude subscription (Tier 1), same as the
    // foreground session — the "never use the subscription" rule is reserved for the
    // future autonomous cron/event background primitive, not these.
    const bgEnv = buildSlotEnv(process.env)

    const bgSdkOptions = {
      cwd: slotWorkingDir,
      resume: sessionId,
      permissionMode: 'bypassPermissions' as const,
      enableFileCheckpointing: false,
      settingSources: ['project', 'user'] as any,
      plugins: OSBORN_PLUGINS,
      settings: NO_CREDIT_SETTINGS,
      env: { ...bgEnv, OSBORN_RECALL_SCOPE: slotWorkingDir, OSBORN_RUNTIME: '1' },
    }

    // P1: persist the cold-start emitter + sdkOptions on the slot so a later
    // dispatch_background can reuse them. CRITICAL: pushMessage's fast path
    // ignores the callbacks/emitter arg once the subprocess exists, so a
    // dispatch MUST reuse THIS emitter — otherwise its output goes nowhere.
    slot.emitter = bgEmitter
    slot.sdkOptions = bgSdkOptions

    // Cold-start: deliver an init message so the subprocess actually spawns
    // and begins consuming the session JSONL.
    const KICKOFF_TEXT = '[BACKGROUND_INIT] You have been resumed in headless background mode. No voice session is active. Acknowledge receipt with a single brief line.'

    bgLLM.pushMessage(KICKOFF_TEXT, bgSdkOptions as any, {
      onSessionId: (sid: string) => {
        console.log(`✅ Background slot ${slotId.substring(0, 8)}: session confirmed ${sid.substring(0, 8)}`)
        bgEmitter.emit('session_id', { sessionId: sid })
      },
      onCheckpoint: (_ckpt: string) => { /* not needed for headless */ },
      eventEmitter: bgEmitter,
    })

    console.log(`✅ Background slot registered: id=${slotId.substring(0, 8)} workingDir=${slotWorkingDir}`)
    await sendToFrontend({ type: 'background_session_spawned', slotId, workingDir: slotWorkingDir })
  }

  // At the slot cap the instruction is kept in the TARGET project's own ledger (#378), so it files to that project's repo, never the hub's.
  const keepQueued = (sessionId: string, cwd: string, instruction: string, project: string, typed = false): string =>
    appendQueuedLoop(sessionId, cwd, instruction, project, { typed }) && (queuedOfferer.add(project, instruction, typed, cwd), true) ? ` It is saved as a queued item for ${project}; it has not started.` : ''
  // A freed slot offers ONE item this process queued to the hub (#378), never a ledger's; it starts one on its own only through the opt-in backlog loop below.
  const queuedOfferer = makeOfferer({
    hubIdle: () => (currentLLM as any)?.busyState?.()?.idle ?? true,
  })
  const DISPATCH_REPORT_CAP_MS = 60 * 60 * 1000  // a spoke still working after an hour is reported as timed out (it keeps running)
  // When a spoke slot we spawned was freed: its last session write is ours, not a terminal's (resolveDispatchTarget).
  const spokeFreedAt = new Map<string, number>()

  // Push an instruction into a background slot (spawning it first if needed). With `report`, the hub
  // hears the result when the slot goes idle. A cold slot first answers its kickoff, so the Instances panel path
  // now waits up to a minute for it and then fails with 'Slot did not start within a minute' (the slot stays held until hang-up).
  async function dispatchToSlot(targetSessionId: string, instruction: string, opts: { cwd?: string; report?: { project: string } } = {}): Promise<{ ok: boolean; error?: string }> {
    const fail = (error: string) => { void sendToFrontend({ type: 'background_session_error', slotId: targetSessionId, error }); return { ok: false, error } }
    const focusedId = currentLLM?.sessionId || currentResumeSessionId || null
    if (targetSessionId === focusedId) return fail('Target is the focused session — use the normal path')
    const spawned = !slots.has(targetSessionId)
    if (spawned) {
      // Full: nothing starts, and no slot_refused for the hub's repo. Text typed in the Instances panel (no `report`) is the user's own.
      const seat = slots.admit(targetSessionId)
      const capCwd = !seat.ok && seat.reason === 'cap' ? opts.cwd ?? await resolveCwdForSession(targetSessionId, null) : null
      const kept = capCwd ? keepQueued(targetSessionId, capCwd, instruction, opts.report?.project ?? basename(capCwd), !opts.report) : ''
      if (kept) return fail(`${seat.error}${kept}`)
      try { await spawnBackgroundSession(targetSessionId, opts.cwd) } catch (err) { return fail(err instanceof Error ? err.message : String(err)) }
    }
    const slot = slots.get(targetSessionId)
    if (slot?.demoted) return fail('That session was left running by a switch: switch back to it to send it work')
    if (!slot || !slot.emitter || !slot.sdkOptions) return fail('Slot not ready')
    if (opts.report) {
      if (slot.reportPending) return fail('That project is already working on an earlier dispatch')
      slot.reportPending = true  // claimed before any await, so a second call cannot slip in
    }
    // A cold slot first answers its [BACKGROUND_INIT] kickoff; the instruction waits for that, so the two cannot merge into one turn.
    for (let i = 0; !slot.kickoffDone && i < 300; i++) {
      if (slots.get(targetSessionId) !== slot) { slot.reportPending = false; return fail('Slot stopped before it started') }
      await new Promise((r) => setTimeout(r, 200))
    }
    if (!slot.kickoffDone) { slot.reportPending = false; return fail('Slot did not start within a minute') }
    slot.dispatchInFlight = true
    // Work ledger: the hub's own record of what it sent, closed only when the result is told.
    let hubLedger: { sid: string; cwd: string } | undefined
    const workId = opts.report ? loopIds.work(`dispatch:${opts.report.project}:${Date.now().toString(36)}`) : undefined
    if (workId) {
      const w = { id: workId, owner: `local:${opts.report!.project}`, via: 'dispatch' as const }
      currentLLM?.recordWork?.({ kind: 'work_opened', ...w, text: `Sent to ${opts.report!.project}: ${instruction}` })
      hubLedger = currentLLM?.sessionId && (currentLLM as any).workingDirectory ? { sid: currentLLM.sessionId, cwd: (currentLLM as any).workingDirectory as string } : undefined
    }
    if (opts.report) reportSlotWhenIdle(slot, opts.report.project, spawned, workId, hubLedger)
    // Reuse the cold-start emitter — pushMessage's fast path ignores a fresh emitter once the
    // subprocess exists (see spawnBackgroundSession). NO priority override: slot work is foreground
    // turn work, and a 'now' dispatch would abort the previous instruction mid-flight. Instructions queue/fold.
    slot.llm.pushMessage(instruction, slot.sdkOptions, { onSessionId: () => {}, onCheckpoint: () => {}, eventEmitter: slot.emitter })
    void sendToFrontend({ type: 'background_dispatched', sessionId: targetSessionId, instruction })
    // Sent, so a queued item for it (this process's offer and the target project's ledger) is closed, whichever path sent it.
    const doneCwd = opts.cwd ?? await resolveCwdForSession(targetSessionId, null)
    if (doneCwd) { const project = opts.report?.project ?? basename(doneCwd); markQueuedStarted(doneCwd, project, instruction); queuedOfferer.started(project, instruction) }
    return { ok: true }
  }

  // The slot's whole turn (writer chain included) is over when busyState().idle, as keepWorkingAfterLeave
  // reads it. The report is a hub turn when a person is in the room, else a phone notice.
  // Written to the hub's own ledger, not currentLLM: a hang-up parks the brain and nulls it.
  function hubLedgerWrite(hub: { sid: string; cwd: string } | undefined, rec: Parameters<typeof appendLoopRecord>[2]): void {
    if (hub && workLedgerEnabled()) appendLoopRecord(hub.sid, hub.cwd, { ...rec, source: 'inferred', origin: 'tool', fg: true })
  }
  function reportSlotWhenIdle(slot: SessionSlot, project: string, spawned: boolean, workId?: string, hub?: { sid: string; cwd: string }): void {
    const hubWrite = (rec: Parameters<typeof appendLoopRecord>[2]) => hubLedgerWrite(hub, rec)
    let last = ''
    slot.reportPending = true
    const onResult = ({ text }: { text: string }) => { if (text) last = text }
    slot.emitter.on('assistant_result', onResult)
    const startedAt = Date.now()
    const poll = setInterval(() => {
      const gone = slots.get(slot.id) !== slot
      const timedOut = !slot.demoted && Date.now() - startedAt > DISPATCH_REPORT_CAP_MS
      if (!gone && !timedOut && !((slot.llm as any).busyState?.()?.idle ?? true)) return
      clearInterval(poll)
      slot.emitter.off('assistant_result', onResult)
      slot.reportPending = false
      // Switched back to (#832): the work now runs in the focused session, where the user sees it; nothing to report.
      if (gone && slot.reattached) {
        console.log(`📬 [DISPATCH] ${project} re-attached to the foreground; no report`)
        if (workId) hubWrite({ kind: 'work_dropped', id: workId, reason: 'reattached' })
        return
      }
      // A demoted session that ends here never reaches the session-switch teardown: file its follow-through and library page now.
      if (slot.demoted) launchLibraryOnSessionEnd(slot.id, slot.workingDir, 'demoted_end', liveSessionIds())
      // A hang-up or stop releases the slot on purpose; only a crash is a failure.
      const status = timedOut ? 'timed_out' : !gone ? 'done' : slot.released ? 'stopped' : 'failed'
      // This dispatch made the slot, so it frees the seat (a spoke stays open only when the panel opened it).
      if (!gone && !timedOut && spawned) { slots.remove(slot.id, slot); spokeFreedAt.set(slot.id, Date.now()); if (spokeFreedAt.size > 50) spokeFreedAt.delete(spokeFreedAt.keys().next().value as string); void sendToFrontend({ type: 'background_session_stopped', slotId: slot.id }); armAloneTimer() }
      const hubUp = !!currentLLM && !!activeRoom && peopleIn(activeRoom) > 0
      console.log(`📬 [DISPATCH] ${project} ${status}; ${hubUp ? 'telling the hub' : 'notifying the phone'}`)
      // owner/text too: after a session switch this lands in the new session's ledger, where it must still read as a task.
      if (workId) hubWrite({ kind: 'work_result', id: workId, owner: `local:${project}`, text: slot.demoted ? `Left running in ${project}` : `Sent to ${project}`, result: outboundText(`${status}: ${last || '(no final message)'}`) })
      if (hubUp) {
        try {
          const ctx = new llm.ChatContext()
          // The offer rides in the same notification turn, and only when the freed seat left the hub idle beforehand.
          const offer = !gone && !timedOut && spawned ? queuedOfferer.onSlotFree() : null
          // The thread the dispatch opened under (#612): recordWork stamped it on the work_opened row.
          const thread = workId && hub && workLedgerEnabled() ? readLoopRecords(hub.sid, hub.cwd).find((r) => r.kind === 'work_opened' && r.id === workId)?.thread : undefined
          ctx.addMessage({ role: 'user', content: getSpokeReport({ project, sessionId: slot.id, status, summary: last, thread, offer }) })
          currentLLM!.chat({ chatCtx: ctx })
          if (workId) workSpoken.set(workId, Date.now())
        } catch (err) { console.warn(`⚠️ Spoke report failed: ${(err as Error).message}`) }
      } else {
        void notifyPhone(spokePhoneNotice(project, status, last)).then((ok) => { if (ok && workId) hubWrite({ kind: 'work_delivered', id: workId, by: 'phone' }) })
      }
    }, 5_000)
  }

  // Work ledger: ids handed to the hub in a notification; delivered once a reply that started after the
  // hand-off has finished speaking (a reply already playing when a spoke report arrived does not count).
  const workSpoken = new Map<string, number>()
  let speakingSince = 0
  const markSpokenWork = () => {
    for (const [id, at] of workSpoken) {
      if (at > speakingSince) continue
      currentLLM?.recordWork?.({ kind: 'work_delivered', id, by: 'spoken' })
      workSpoken.delete(id)
    }
  }

  // Work ledger: a delegated result nobody told (the turn that got it said nothing) is surfaced once the
  // agent is idle and listening and the user is quiet, as one bounded [NOTIFICATION]. Never interrupts, never
  // gates anything (busyState does not read the ledger), expired rows are dropped.
  const ledgerStartedAt = Date.now()  // a result from before this agent process started is never surfaced
  const NOTICE_GAP_MS = 20_000  // between an unprompted notice and the next
  let lastUnheardAt = 0  // the unheard-text restatement holds work notices off too
  const noticeTimes: number[] = []  // notices sent by this process, across session switches
  const inNoticeGap = (now: number): boolean =>
    (noticeTimes.length > 0 && now - noticeTimes[noticeTimes.length - 1] < NOTICE_GAP_MS) || now - lastUnheardAt < NOTICE_GAP_MS
  // A person is in the room, the agent is listening, the user is quiet, nothing is queued to speak, no meeting.
  const hubQuiet = (): boolean =>
    !!currentLLM && !!activeRoom && peopleIn(activeRoom) > 0 && !activeMeetingBotId
    && agentState === 'listening' && userState !== 'speaking' && !haikuInFlight && !isProcessingQueue && voiceQueue.length === 0
  const hubIdle = (): boolean => hubQuiet() && !attention.holding() && ((currentLLM as any).busyState?.()?.idle ?? false)
  function surfaceUndelivered(): void {
    try {
      if (!workLedgerEnabled() || !hubIdle()) return
      // An id handed over that was never followed by speech stays open (and may be surfaced again, twice at most);
      // aged out only here, once the agent is idle, so a long silent tool run does not lose it.
      for (const [id, at] of workSpoken) if (Date.now() - at > 90_000) workSpoken.delete(id)
      if (workSpoken.size > 0) return
      const sid = currentLLM.sessionId
      const cwd = (currentLLM as any).workingDirectory as string | undefined
      if (!sid || !cwd) return
      const records = readLoopRecords(sid, cwd)
      const now = Date.now()
      for (const id of expiredWork(records, now)) currentLLM.recordWork?.({ kind: 'work_dropped', id, reason: 'ttl' })
      const spoken = currentLLM.recentSpoken?.() ?? []
      for (const d of staleWork(records, now, { sinceMs: ledgerStartedAt, spoken })) currentLLM.recordWork?.({ kind: 'work_dropped', id: d.id, reason: d.reason })
      if (noticeThrottled(records, now, noticeTimes) || now - lastUnheardAt < NOTICE_GAP_MS) return
      // Work an earlier process opened with no result died with the restart: closed as interrupted and told once (first).
      const cut = interruptedWork(records, now, ledgerStartedAt)
      const rows = cut.length ? [] : pendingDeliveries(records, now, { sinceMs: ledgerStartedAt, spoken })
      if (!cut.length && !rows.length) return
      // A result notice's row is closed by the reply (ClaudeLLM.deliverTurnResults); an interrupted row is closed here, best effort. workSpoken is for spoke reports.
      noticeTimes.push(now)
      for (const r of cut) currentLLM.recordWork?.({ kind: 'work_dropped', id: r.id, reason: 'interrupted' })
      for (const r of rows) currentLLM.recordWork?.({ kind: 'work_surfaced', id: r.id })
      const ctx = new llm.ChatContext()
      ctx.addMessage({ role: 'user', content: cut.length ? getInterruptedWorkNote(cut) : getUndeliveredNote(rows) })
      currentLLM.chat({ chatCtx: ctx })
    } catch (err) { console.warn(`⚠️ Undelivered work surfacing failed: ${(err as Error).message}`) }
  }
  // Reply text that aged out unspoken (#612) is restated once in a quiet gap, never over the user, at most one per 2 minutes.
  function surfaceUnheard(): void {
    try {
      if (!speechTimelineHold() || !hubIdle()) return
      if (noticeTimes.length && Date.now() - noticeTimes[noticeTimes.length - 1] < NOTICE_GAP_MS) return
      const text = unheardGap.take(Date.now())
      if (!text) return
      lastUnheardAt = Date.now()
      droppedUnspokenChars = Math.max(0, droppedUnspokenChars - unheardGap.takenChars)  // told here: the next user turn's dropped-text note must not count it again
      const ctx = new llm.ChatContext()
      ctx.addMessage({ role: 'user', content: getUnheardGapNote(text) })
      currentLLM.chat({ chatCtx: ctx })
    } catch (err) { console.warn(`⚠️ Unheard-text surfacing failed: ${(err as Error).message}`) }
  }
  // Points of a long turn the reply never covered (#455) come back once at the next quiet pause; they stay local rows.
  function surfaceOpenPoints(): void {
    try {
      if (!hubIdle()) return
      const now = Date.now()
      if (inNoticeGap(now)) return
      const sid = currentLLM.sessionId
      const cwd = (currentLLM as any).workingDirectory as string | undefined
      if (!sid || !cwd) return
      const rows = pendingPoints(readLoopRecords(sid, cwd), now, { sinceMs: ledgerStartedAt })
      if (!rows.length) return
      noticeTimes.push(now)
      for (const r of rows) (currentLLM as any).recordLoop?.({ kind: 'point_surfaced', id: r.id, source: 'inferred', origin: 'system' }, sid)
      const ctx = new llm.ChatContext()
      ctx.addMessage({ role: 'user', content: getOpenPointsNote(rows) })
      currentLLM.chat({ chatCtx: ctx })
    } catch (err) { console.warn(`⚠️ Open-points surfacing failed: ${(err as Error).message}`) }
  }
  setInterval(() => { surfaceUndelivered(); surfaceUnheard(); surfaceOpenPoints(); void offerProjectLinkOnce(); tellHeldOnce(); tickTimeBox() }, 15_000).unref()

  // The hub's `dispatch` tool (dispatch.ts, dispatch-tool.ts): an in-process MCP tool, so a call is structured
  // input that the permission dialog describes as it will run. Not in allowedTools, so canUseTool and the
  // approval mode apply. Handed to the hub's ClaudeLLM as `hubTools` (createDirectSession); a slot gets none.
  const LOOP_WAITS = 'Waiting for a free background seat.'
  const dispatchByName = (project: string, instruction: string): Promise<string> => dispatchTo(project, instruction, false)
  // `fromLoop`: at the slot cap the item is not saved again (it is already queued): the loop gets LOOP_WAITS and gives its try back.
  async function dispatchTo(project: string, instruction: string, fromLoop: boolean): Promise<string> {
    if (!dispatchFieldsOk(project, instruction)) return 'Not sent: project and instruction must be plain text with no control characters.'
    invalidateSessionListCache()  // the cache can be minutes old and the live-elsewhere check compares mtimes
    const pick = resolveDispatchTarget(project.trim(), await listAllClaudeSessions(1000), {
      seat: (id) => slots.admit(id), slotState: targetSlotState, dirExists: existsSync, ownWriteAt: (id) => spokeFreedAt.get(id),
    })
    if (!pick.ok && pick.reason !== 'cap') return `Not sent: ${pick.error}`
    const cwd = await resolveCwdForSession(pick.sessionId, pick.cwd)
    if (!cwd) return `Not sent: the ${pick.project} session's folder is gone.`
    if (!pick.ok && fromLoop) return LOOP_WAITS
    if (!pick.ok) return `Not sent: ${pick.error}${keepQueued(pick.sessionId, cwd, instruction.trim(), pick.project)}`
    const sent = await dispatchToSlot(pick.sessionId, instruction.trim(), { cwd, report: { project: pick.project } })
    return sent.ok ? `Sent to ${pick.project}. Its result comes back as a notification.` : `Not sent: ${sent.error}`
  }
  // needs:founder queue (#885): read at a quiet pause, an answer posted only after a yes (spoken or typed) (founder-queue.ts).
  let founderItems: FounderItem[] = []
  const founderTold = new Map<number, string>()  // issue/PR number -> ISO time it was last told
  let founderRead: string | null = null  // when the queue was last read; comments after it count as new
  let founderLastAt = 0
  const FOUNDER_GAP_MS = 10 * 60_000
  // The repo is the server link, else the origin or local link (#653). The link is read over HTTP, so callers that can wait
  // call `refreshFounderRepo` first; `founderClient` itself stays synchronous and uses the last read.
  let founderRepoRead: { cwd: string; repo?: string } | null = null
  const refreshFounderRepo = async (): Promise<void> => {
    const cwd = (currentLLM as any)?.workingDirectory as string | undefined
    founderRepoRead = cwd ? { cwd, repo: (await linkedFilingState(cwd)).repo } : null
  }
  const founderRepoNow = (cwd: string): string | undefined => (founderRepoRead?.cwd === cwd ? founderRepoRead.repo : undefined) ?? suggestedRepo(cwd).repo
  const founderClient = (): ReturnType<typeof frontendFounderClient> | null => {
    const cwd = (currentLLM as any)?.workingDirectory as string | undefined
    const repo = cwd ? founderRepoNow(cwd) : undefined
    return repo ? frontendFounderClient(osbornFrontendUrl(), process.env.OSBORN_SYNC_TOKEN, repo, fetch, (d) => console.warn(`⚠️ [founder-queue] ${d}`)) : null
  }
  const founderAnswers = new FounderAnswers(
    { list: async (s) => { await refreshFounderRepo(); return founderClient()?.list(s) ?? null }, answer: async (n, t) => { await refreshFounderRepo(); return founderClient()?.answer(n, t) ?? null } },
    () => founderItems)
  // #993: items this call took locally ("taken locally" comment); posts only from a public-mode project (#663).
  const workTaking = new WorkTaking(() => {
    const cwd = (currentLLM as any)?.workingDirectory as string | undefined
    const client = cwd ? founderClient() : null
    return cwd && client ? { client, isPublic: () => projectModeOf(cwd) === 'public' } : null
  })
  releaseTakenWork = () => workTaking.releaseAll('The live call ended, so it released this. Check this thread for what was done locally.')
  const workTold = new Set<string>()
  let lastUserSpeechAt = Date.now()
  const mailDrafts = new MailDrafts(() => mailBackendFromEnv())  // #469: draft, read-back, send only on the very next yes (spoken or typed)
  // `nudged` (a webhook ping, #993) skips the 10-minute gap only; every other gate stays.
  // A ping that lands while a gate holds is remembered and retried by the 30 s tick, so it is not lost.
  let founderPings = 0, founderPingsHandled = 0  // a ping that lands during a read stays pending: only the count seen at its start is cleared
  async function surfaceFounderQueue(nudged = false): Promise<void> {
    try {
      const now = Date.now()
      if (nudged) founderPings++
      else nudged = founderPings > founderPingsHandled
      const pingsSeen = founderPings
      if (!hubIdle() || (!nudged && now - founderLastAt < FOUNDER_GAP_MS) || inPhoneRoom()) return
      if (inNoticeGap(now)) return
      if (process.env.OSBORN_FOUNDER_QUEUE === 'off') return
      founderLastAt = now  // no linked repo or a failed read waits out the gap too
      await refreshFounderRepo()
      const client = founderClient()
      if (!client) return
      // One snapshot when the client has it (#993), else the two separate reads.
      const snap = client.read ? await client.read(founderRead) : null
      const [items, queue] = snap ? [snap.items, snap.queue] : [await client.list(founderRead), null]
      if (!items) { founderPingsHandled = pingsSeen; return }
      const readAt = new Date(now).toISOString()
      founderItems = items
      const fresh = unreadItems(items, founderTold)
      const work = queue ? unreadWork(queue.filter((w) => !(w.number && workTaking.taken.has(w.number))), workTold) : []  // #993: the same pause read-out carries the work queue
      if (!hubIdle()) return  // the user started talking, or a video started, during the read: a pending ping retries, and the read cursor stays put
      founderRead = readAt
      founderPingsHandled = pingsSeen
      if (!fresh.length && !work.length) return
      // Mark only what the note names; the rest is offered at the next pause.
      markTold(fresh, work, founderTold, workTold, readAt)
      noticeTimes.push(Date.now())
      const ctx = new llm.ChatContext()
      ctx.addMessage({ role: 'user', content: [fresh.length ? getFounderQueueNote(fresh) : NO_OWNER_QUESTION_NOTE, work.length ? getWorkQueueNote(work) : ''].filter(Boolean).join('\n') })
      currentLLM.chat({ chatCtx: ctx })
    } catch (err) { console.warn(`⚠️ Founder queue surfacing failed: ${(err as Error).message}`) }
  }
  setInterval(() => { void surfaceFounderQueue() }, 30_000).unref()
  // Idle adoption (#993), on by default (OSBORN_IDLE_ADOPT=off turns it off): a call whose user has been silent for 2
  // minutes, with nothing running, takes the oldest unhandled queue item the frontend marked adoptable (a stalled run
  // first), posts "taken locally", cancels its queued issue-agent run and works it; the user speaking while nothing runs
  // for it, mcp__founder__release or the call ending releases it, and the release re-runs the cancelled run. Public-mode projects only, and only items with an issue or PR number.
  const ADOPT_SILENCE_MS = 2 * 60_000
  const ADOPT_GAP_MS = 10 * 60_000
  let lastAdoptAt = 0
  const adoptedEver = new Set<string>()
  async function adoptIdleWork(): Promise<void> {
    try {
      const now = Date.now()
      if (!envFlagUnlessOff(process.env.OSBORN_IDLE_ADOPT) || process.env.OSBORN_FOUNDER_QUEUE === 'off') return
      // The silence clock starts when someone is in the room, not when the process started.
      if (!activeRoom || peopleIn(activeRoom) === 0) { lastUserSpeechAt = now; return }
      if (!hubIdle() || inPhoneRoom() || workTaking.taken.size || now - lastUserSpeechAt < ADOPT_SILENCE_MS || now - lastAdoptAt < ADOPT_GAP_MS) return
      if (!workTaking.canPost()) return  // an incognito project posts nothing
      // The approval mode decides, as for the model's own take (an MCP call is a high tier: only allow-all approves it); never prompts.
      if (!autoApproval(approvalMode, 'mcp__founder__take', {}, (currentLLM as any)?.workingDirectory).approve) return
      lastAdoptAt = now  // a failed or empty read waits out the gap too
      await refreshFounderRepo()
      const client = founderClient()
      if (!client?.queue) return
      // Only items with an issue or PR to release on (a run with no number could be cancelled but never handed back), and
      // only ones the frontend marked adoptable (trusted author, same repo); the read-out still lists the rest.
      const queue = (await client.queue())?.filter((w) => !adoptedEver.has(workKey(w)) && w.number && w.adoptable)
      if (!queue?.length) return
      const pick = queue.find((w) => w.kind === 'stopped-run') ?? queue[0]
      if (!hubIdle() || Date.now() - lastUserSpeechAt < ADOPT_SILENCE_MS) return  // the user spoke during the read
      adoptedEver.add(workKey(pick))
      const res = await workTaking.take({ number: pick.number, runId: pick.runId }, { adopt: true })
      if (!res.startsWith('Taken')) return
      if (!hubIdle()) { await workTaking.releaseAdopted('The owner spoke before work started; released untouched.'); return }
      noticeTimes.push(Date.now())
      const ctx = new llm.ChatContext()
      ctx.addMessage({ role: 'user', content: getAdoptionNote(pick) })
      currentLLM.chat({ chatCtx: ctx })
    } catch (err) { console.warn(`⚠️ Idle adoption failed: ${(err as Error).message}`) }
  }
  setInterval(() => { void adoptIdleWork() }, 30_000).unref()
  founderNudgeHook = (repo) => {
    const cwd = (currentLLM as any)?.workingDirectory as string | undefined
    if (!cwd || process.env.OSBORN_FOUNDER_QUEUE === 'off' || founderRepoNow(cwd)?.toLowerCase() !== repo.toLowerCase()) return false
    void surfaceFounderQueue(true)
    return true
  }
  // #583: file an Osborn problem in Osborn's own repo without researching it (OSBORN_CAPTURE=on).
  const osbornCapture = captureEnabled() ? new OsbornCapture({ frontendUrl: osbornFrontendUrl(), syncToken: () => process.env.OSBORN_SYNC_TOKEN }) : null
  setActiveCapture(osbornCapture)
  // Read-back (#854): at a pause, one short question about the candidates the intent pass found; nothing is filed without a yes.
  let readbackAt = 0
  let readbackAsked = false
  let readbackQuietAt = 0  // the 25 s no-answer clock runs from the last moment the agent was still talking, not from queueing
  function surfaceReadback(): void {
    try {
      const llm_ = currentLLM as any
      if (!llm_?.nextReadback) return
      const now = Date.now()
      if (readbackAsked && !hubIdle()) readbackQuietAt = now
      if (readbackAsked && now - Math.max(readbackAt, readbackQuietAt) > 25_000) { llm_.readbackSilence(); readbackAsked = false }  // no answer: offered once more, then parked
      if (readbackAsked || !hubIdle() || inPhoneRoom() || !llm_.readbackDue(now) || now - readbackAt < 60_000) return
      if ((noticeTimes.length && now - noticeTimes[noticeTimes.length - 1] < NOTICE_GAP_MS) || now - lastUnheardAt < NOTICE_GAP_MS) return  // after a work or founder notice, wait
      const say = llm_.nextReadback()
      if (!say) return
      readbackAt = now
      readbackAsked = true
      readbackQuietAt = now
      const ctx = new llm.ChatContext()
      ctx.addMessage({ role: 'user', content: getReadbackNote(say) })
      llm_.chat({ chatCtx: ctx })
    } catch (err) { console.warn(`⚠️ Read-back failed: ${(err as Error).message}`) }
  }
  if (readbackEnabled()) setInterval(surfaceReadback, 5_000).unref()
  const hubTools = () => ({ ...dispatchServers(dispatchByName)(), ...founderServers(founderAnswers, workTaking)(), ...mailServers(mailDrafts)(), ...(osbornCapture ? captureServers(osbornCapture)() : {}), ...reachServers(undefined, undefined, () => peopleIn(activeRoom) > 0)() })

  // Backlog loop (#462), opt-in: OSBORN_BACKLOG_LOOP=on AND approval mode allow-all (the user already let tools run
  // without asking; a dispatch is an MCP call, so ask / auto-review never get here). Sends the next item this process
  // itself queued at the cap (never a ledger's: any agent can write those), user's own first (orderForDispatch), when
  // the hub is idle and the user quiet; one per 10 minutes, 3 per hour. Never during a phone call or on a brain parked
  // after one. The result comes back as the usual spoke report.
  const loopSentAt: number[] = []
  function runBacklogLoop(): void {
    try {
      if (!envFlagOn(process.env.OSBORN_BACKLOG_LOOP) || !hubQuiet()) return
      if (inPhoneRoom() || (phoneParkedBrain && currentLLM === phoneParkedBrain)) return
      const now = Date.now()
      if (noticeThrottled([], now, loopSentAt, { gapMs: 10 * 60 * 1000, perHour: 3 })) return
      // The approval mode decides, as for any tool call (an MCP call is a high tier: only allow-all approves it).
      const auto = autoApproval(approvalMode, 'mcp__dispatch__send', {}, (currentLLM as any)?.workingDirectory)
      if (!auto.approve) return
      const next = queuedOfferer.takeForLoop()
      if (!next) return
      const input = { project: next.project, instruction: next.instruction }
      loopSentAt.push(now)
      void dispatchTo(next.project, next.instruction, true).then((r) => {
        console.log(`🔁 [BACKLOG-LOOP] ${next.project}: ${r}`)
        if (r === LOOP_WAITS) { queuedOfferer.refundLoopTry(next.project, next.instruction); const at = loopSentAt.indexOf(now); if (at >= 0) loopSentAt.splice(at, 1); return }
        if (r.startsWith('Not sent')) void sendToFrontend({ type: 'system', text: `Backlog loop: ${r}` })
        else void sendToFrontend({ type: 'permission_auto_approved', requestId: `backlog-loop-${now}`, toolName: 'mcp__dispatch__send', input, description: `Backlog loop sent a queued item to ${next.project}`, diff: '', mode: approvalMode, tier: auto.tier })
      }).catch((err) => {
        console.warn(`⚠️ Backlog loop dispatch failed: ${(err as Error).message}`)
        void sendToFrontend({ type: 'system', text: `Backlog loop: not sent to ${next.project}` })
      })
    } catch (err) { console.warn(`⚠️ Backlog loop failed: ${(err as Error).message}`) }
  }
  setInterval(runBacklogLoop, 30_000).unref()

  let localParticipant: LocalParticipant | null = null
  let agentState = 'initializing'
  // Session-level always-allow list ("Always" in the browser, keypad 3 on a call): approved without prompting
  let sessionAllows = newSessionAllows()
  // The request a phone caller last heard read out: the keypad and a spoken yes/no answer only that one.
  let phonePromptedRequestId: string | null = null
  // Sessions a call's "switch to …" picks from: loaded when the call starts, refreshed by "recent sessions".
  let phoneSessions: SessionChoice[] = []
  // "Switch to <title>?" asked on a call: switched only on a yes in the next turn.
  let phoneSwitchProposal: { target: SessionChoice; expires: number } | null = null
  // A brain parked after "keep working" on a call: its requests keep the phone
  // policy (denied, or left pending) until a browser or app session re-attaches it.
  let phoneParkedBrain: unknown = null
  // Tool approval mode (#364): saved in config.yaml, set from the app, applied
  // to every permission request (browser and phone calls).
  let approvalMode: ApprovalMode = readApprovalMode()
  let userState = 'listening'  // Track user speech state for queue safety
  let endpointBaseMs = 500  // the base end-of-turn gap (OSBORN_ENDPOINT_MIN_DELAY_MS), set where the session is built; a long ramble extends it (#581)
  let currentVoiceMode: VoiceMode = voiceMode  // Track active voice mode for data handlers
  // Authenticated Supabase userId from participant metadata. Used to scope
  // workspace artifact uploads to the owner's prefix in Supabase Storage.
  // Empty string = anonymous / unauthenticated; uploads fall back to a
  // session-only path (no user prefix).
  let currentUserId: string = ''
  // Per-user named agents (DB-backed) — sent by the frontend via set_agents
  // after agent_ready. Kept here so agent-side LLM recreations (session
  // switch/resume) reuse them without waiting for a frontend resend. Added
  // beside the core NAMED_AGENTS, which they can never override or remove.
  let userNamedAgents: Record<string, AgentDef> | null = null
  let userAgentRoles: Record<string, Role> = {}
  let userAgentOrigins: Record<string, string> = {}
  const loggedDroppedAgents = new Set<string>()
  // Turbo mode — read from set_agents handshake (data.turbo). When true every
  // agent (main + sub-agents) runs on FAST_MODEL. Default false = perfect no-op.
  let turboMode = false
  // The per-user agents for the voice session's LLMs (direct, pipeline and recovery),
  // so a session switch or rebuild keeps them (headless background slots run the built-ins). applyTurbo runs after the
  // merge so custom models are overridden too. With no custom agents, undefined lets
  // ClaudeLLM use NAMED_AGENTS directly (turbo then applies inside ClaudeLLMStream).
  const userAgentOptions = () => ({
    agents: userNamedAgents ? applyTurbo(mergeAgents<any>(NAMED_AGENTS, userNamedAgents), turboMode) : undefined,
    agentRoles: userAgentRoles,
  })

  let activeMeetingBotId: string | null = null  // Recall.ai bot ID if in a meeting
  // While set (Date.now() < value), the agent's streaming tts_say output is
  // REDIRECTED into the meeting canvas instead of suppressed — the regular
  // voice pipeline reused with the meeting as the sink (latency fix).
  let meetingAddressedUntil = 0
  // True while the meeting-canvas page is connected to the LiveKit room as a
  // listener (browser-parity audio path). When set, meeting replies use the
  // NORMAL session.say pipeline — no suppression, no redirect, no synth chain.
  let meetingCanvasInRoom = false
  // Distinct human speakers seen in the current meeting. In a 1:1 (one human
  // + the bot) EVERY utterance is addressed to the bot — no name needed
  // (2026-08-01: "can you open carfax..." got observer-suppressed because
  // the fresh session's latch was never opened by the name).
  const meetingSpeakers = new Set<string>()
  let activeMeetingPoller: MeetingTranscriptPoller | null = null  // Transcript poller bound to that bot

  // ── IDE (code-server) state ──────────────────────────────────────────────
  // All fields reset together in stopIde(). Never auto-started; only spawned
  // by an explicit start_ide data-channel command from the frontend.
  // Cloudflared is gone — exposure is via the agent's own HTTP server proxy
  // (ideProxyEnabled at module scope, set/cleared by start_ide/stopIde).
  let ideCodeServerProc: ReturnType<typeof spawn> | null = null
  let ideLastActivity: number = 0  // bumped on code-server stdout/stderr
  let ideIdleWatcher: ReturnType<typeof setInterval> | null = null
  // In-flight start promise: set for the duration of startCodeServer()'s async
  // body, cleared in its finally. Concurrent callers (e.g. /editor page refreshes
  // every 3s) return early instead of killing the process that is still booting.
  let ideStartInProgress: Promise<void> | null = null
  // ────────────────────────────────────────────────────────────────────────

  // LIVE meeting transcript → LLM (buffered webhook finals). See recall.on('transcript').
  const meetingTranscriptBuffer: string[] = []
  // Phase C routing target: the Tier-2 worker the most recent addressed turn
  // named (@researcher …). Captured in recall.on('transcript') when addressing
  // is enabled, consumed (and cleared) by the next addressed flushMeetingBuffer,
  // which injects a Task-dispatch directive for it. Null = no pending routing.
  let meetingAddressedTarget: string | null = null
  let meetingFlushTimer: ReturnType<typeof setInterval> | null = null
  // Flush the buffered meeting turns to the LLM. `addressed=true` (the agent was
  // called by name / asked directly) tags the message so the agent RESPONDS by
  // speaking into the meeting; otherwise it's a silent-observer note-taking batch.
  const flushMeetingBuffer = (botId: string, addressed = false) => {
    if (!meetingTranscriptBuffer.length || !currentLLM) return
    const turns = meetingTranscriptBuffer.splice(0) // drain
    if (addressed) {
      // REUSE the regular voice pipeline (2026-08-01 latency fix): during an
      // addressed turn the agent's normal streaming tts_say output is REDIRECTED
      // to the canvas (see the tts_say handler) — same speak path as regular
      // mode, sink = meeting. The old prompt made the agent compose a Bash curl
      // (extra LLM tool roundtrip, ate the 3-call budget, sometimes lost the
      // reply entirely) — measured as most of the 5-8s reply lag.
      // ONCE ADDRESSED, STAY CONVERSATIONAL (2026-08-01 fix): the old 90s
      // window silently ATE every reply generated after it expired — the agent
      // kept "answering" into suppression while the room heard nothing
      // (user transcript full of unheard replies; direct /canvas say test WAS
      // heard). A participant who's been spoken to stays in the conversation;
      // observer restraint comes from the skill not generating chatter, not
      // from muting the audio path. Reset by endMeeting.
      meetingAddressedUntil = Date.now() + 6 * 60 * 60 * 1000
    }
    // NO meeting-specific reply coaching (user directive 2026-08-04): the reply
    // must be exactly what the main Claude Code agent would say — no brevity
    // rules, no "spoken out loud" framing. Just a bare [MEETING — id] routing
    // tag, which is all the plumbing needs: PipelineDirectLLM keys
    // suppressMeetingTTS off the `[MEETING` prefix, and whether the reply is
    // SPOKEN is decided in CODE (activeMeetingBotId + meetingAddressedUntil),
    // not by any prompt instruction. Addressed vs observer is the code boolean.
    const header = `[MEETING — ${botId}]:`
    // Prepend + consume any interruption context (bot was cut off mid-sentence).
    const interrupt = meetingInterruptContext ? `${meetingInterruptContext}\n` : ''
    meetingInterruptContext = ''
    // Phase C — route an addressed turn to a specific Tier-2 worker. When the
    // addressing layer is on and the last addressed utterance named a routable
    // worker (not the orchestrator), STEER THE SINGLE SDK SESSION by injecting a
    // directive so the orchestrator dispatches that named agent via its Task
    // tool (the existing noteTaskDispatch/claimTaskDispatch/statusManager
    // plumbing in claude-llm.ts handles the rest). No parallel query() is
    // spawned — currentLLM.chat() feeds the one persistent session. Gated on
    // live dispatch headroom (statusManager) so a busy room can't fan out
    // unboundedly. The directive goes AFTER the `[MEETING` prefix so the ambient
    // non-interrupting + suppressMeetingTTS keying on that prefix still hold.
    let routingDirective = ''
    const pendingTarget = meetingAddressedTarget
    meetingAddressedTarget = null
    if (addressed && meetingAddressing.enabled && isRoutableTarget(pendingTarget)) {
      const active = statusManager.getActiveDispatchIds().length
      const cap = Math.max(1, Number(process.env.OSBORN_MEETING_MAX_DISPATCH) || 3)
      if (active < cap) {
        routingDirective =
          `[ROUTING] A participant addressed @${pendingTarget}. Dispatch the "${pendingTarget}" ` +
          `agent via the Task tool (subagent_type "${taskTypeName(pendingTarget, NAMED_AGENTS)}") to handle this turn instead of ` +
          `answering yourself, then relay its result into the meeting.\n`
        console.log(`🎯 [meeting-addr] routing addressed turn → @${pendingTarget} via Task directive (dispatches ${active}/${cap})`)
      } else {
        console.log(`🎯 [meeting-addr] @${pendingTarget} routing skipped — at concurrency cap (${active}/${cap}); orchestrator handles it`)
      }
    }
    try {
      const ctx = new llm.ChatContext()
      ctx.addMessage({ role: 'user', content: `${interrupt}${header}\n${routingDirective}${turns.join('\n')}` })
      currentLLM.chat({ chatCtx: ctx })
      console.log(`📓 Flushed ${turns.length} meeting turn(s) to LLM${addressed ? ' (ADDRESSED — respond)' : ''}`)
    } catch (err) {
      console.warn(`⚠️ Meeting flush failed: ${(err as Error).message}`)
    }
  }
  const startMeetingFlush = (botId: string) => {
    stopMeetingFlush()
    console.log(`📓 Meeting transcript flush timer started (bot ${botId}, 20s)`)
    meetingFlushTimer = setInterval(() => flushMeetingBuffer(botId, false), 20_000)
  }
  const stopMeetingFlush = () => {
    if (meetingFlushTimer) { clearInterval(meetingFlushTimer); meetingFlushTimer = null; console.log('📓 Meeting flush timer stopped') }
    if (addressedFlushTimer) { clearTimeout(addressedFlushTimer); addressedFlushTimer = null }
    meetingTranscriptBuffer.length = 0
  }
  // TURN-DEBOUNCED addressed flush (0.9.121): Recall closes a transcript
  // segment on every pause, so flushing on each final made the bot reply to
  // FRAGMENTS mid-thought (and multiple times per utterance). Instead we
  // debounce: each new transcript final resets a short timer; we only flush
  // (= reply) after the speaker has actually paused, so one turn = one reply.
  // speech_off (a hard silence boundary) can flush sooner via a smaller delay.
  let addressedFlushTimer: ReturnType<typeof setTimeout> | null = null
  const ADDRESSED_DEBOUNCE_MS = 1400
  const scheduleAddressedFlush = (botId: string, delayMs: number = ADDRESSED_DEBOUNCE_MS) => {
    if (addressedFlushTimer) clearTimeout(addressedFlushTimer)
    addressedFlushTimer = setTimeout(() => {
      addressedFlushTimer = null
      if (!meetingTranscriptBuffer.length) return
      // A fresh human turn supersedes anything the bot was still saying about
      // the previous one — interrupt stale queued/playing speech before we reply.
      interruptMeetingSpeech('new addressed turn')
      flushMeetingBuffer(botId, true)
    }, delayMs)
  }

  // ── Meeting lifecycle (centralized teardown, 0.9.95) ──
  // The bot's lifecycle FOLLOWS the voice session (deliberate coupling — a
  // decoupled always-on bot means untracked background agents; revisit only
  // with a status/tracking UI). endMeeting() is the single teardown path,
  // fired by: (a) explicit leave_meeting, (b) user disconnect (auto-leave),
  // (c) Recall reporting a terminal bot status (call_ended/done/fatal —
  // detected on the poller's 30s tick; fixes stale bot state when the meeting
  // ends naturally), or (d) the max-duration backstop below.
  const MEETING_MAX_MS = Math.max(10, Number(process.env.OSBORN_MEETING_MAX_MIN) || 180) * 60 * 1000  // default 3h
  let meetingMaxTimer: ReturnType<typeof setTimeout> | null = null
  const endMeeting = async (reason: string, opts: { leaveBot?: boolean } = {}): Promise<void> => {
    canvasKey = null  // the canvas page's /canvas-token key dies with the meeting
    const botId = activeMeetingBotId
    if (!botId) return
    console.log(`🏁 Meeting ended (${reason}) — bot ${botId}`)
    cancelPendingSwitch('meeting_ended')
    // Stop inputs FIRST so no more chunks land mid-teardown.
    stopMeetingFlush()
    if (activeMeetingPoller) { activeMeetingPoller.stop(); activeMeetingPoller = null }
    if (meetingMaxTimer) { clearTimeout(meetingMaxTimer); meetingMaxTimer = null }
    if (meetingLeaveGraceTimer) { clearTimeout(meetingLeaveGraceTimer); meetingLeaveGraceTimer = null }
    activeMeetingBotId = null
    meetingAddressedUntil = 0
    meetingSpeakers.clear()
    meetingAddressedTarget = null
    meetingAddressing.reset() // inert when OSBORN_MEETING_ADDRESSING is unset (empty registry)
    // leaveBot=false when Recall itself reported the meeting over (bot already gone).
    if (opts.leaveBot !== false) {
      const recall = getRecallClient()
      if (recall) await recall.leaveMeeting(botId).catch((e: any) => console.warn(`⚠️ leaveMeeting failed: ${e?.message}`))
    }
    sendToFrontend({ type: 'meeting_left', botId, reason }).catch(() => {})
    // Orphan cleanup: if no user is connected, the LLM subprocess was kept alive
    // solely to serve the meeting — release it now and let idle-exit stop the
    // machine (same billing discipline as 0.9.73, deferred until meeting end).
    const userPresent = activeRoom && peopleIn(activeRoom) > 0
    if (!userPresent && currentLLM) {
      console.log('🏁 Meeting over with no user connected — releasing LLM + arming idle-exit')
      killCurrentLLM(`meeting_ended(${reason})_no_user`)
      currentLLM = null
      clearPipelineFastBrainSession()
      clearPipelineFastBrainSession()
      releaseAgents() // session over → clear host + kill slots so idle-exit can fire
      armIdleExitTimer(`meeting ended (${reason}), no user`)
    }
  }
  // WiFi-blip grace: a TRANSIENT participant drop must not kill the meeting
  // (observed 2026-08-01: LiveKit WS blip → user_disconnected → bot left
  // within seconds while the user rejoined moments later). Arm a grace timer
  // instead; a rejoin inside the window cancels it. The deliberate coupling
  // (bot follows the voice session) survives — it just tolerates blips.
  const MEETING_LEAVE_GRACE_MS = 75_000
  let meetingLeaveGraceTimer: ReturnType<typeof setTimeout> | null = null
  const armMeetingLeaveGrace = () => {
    if (!activeMeetingBotId || meetingLeaveGraceTimer) return
    console.log(`🏁 Meeting leave-grace armed (${MEETING_LEAVE_GRACE_MS / 1000}s) — bot stays unless the user is really gone`)
    meetingLeaveGraceTimer = setTimeout(() => {
      meetingLeaveGraceTimer = null
      const userPresent = activeRoom && peopleIn(activeRoom) > 0
      if (activeMeetingBotId && !userPresent) void endMeeting('user_disconnected_grace_expired')
    }, MEETING_LEAVE_GRACE_MS)
  }
  const cancelMeetingLeaveGrace = () => {
    if (meetingLeaveGraceTimer) {
      clearTimeout(meetingLeaveGraceTimer)
      meetingLeaveGraceTimer = null
      console.log('🏁 Meeting leave-grace cancelled — user is back')
    }
  }

  const armMeetingMaxTimer = (botId: string) => {
    if (meetingMaxTimer) clearTimeout(meetingMaxTimer)
    console.log(`⏲️ Meeting max-duration backstop armed: ${MEETING_MAX_MS / 60000} min (override OSBORN_MEETING_MAX_MIN)`)
    meetingMaxTimer = setTimeout(() => {
      meetingMaxTimer = null
      if (activeMeetingBotId === botId) {
        console.log('⏲️ Meeting max duration reached — auto-leaving (backstop, not Recall-reported end)')
        void endMeeting('max_duration_backstop')
      }
    }, MEETING_MAX_MS)
  }

  // ── IDE helpers ─────────────────────────────────────────────────────────

  // ensureCodeServer() — idempotent: installs code-server if missing.
  // Cloudflared is no longer downloaded here (exposure via agent's own HTTP proxy).
  // Emits ide_status:'installing' before any long download so the frontend can
  // show a spinner. (~36s + ~740MB first run, once per machine lifetime).
  const ensureCodeServer = async (): Promise<void> => {
    // Resolve code-server binary
    const which = await new Promise<string>((res) => {
      const p = spawn('which', ['code-server'])
      let out = ''
      p.stdout?.on('data', (d: Buffer) => { out += d.toString() })
      p.on('close', () => res(out.trim()))
    })
    if (!which) {
      await sendToFrontend({ type: 'ide_status', status: 'installing' })
      console.log('⬇️ Installing code-server via official script...')
      await new Promise<void>((res, rej) => {
        const install = spawn('sh', ['-c', 'curl -fsSL https://code-server.dev/install.sh | sh'], {
          env: { ...process.env },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        install.stdout?.on('data', (d: Buffer) => process.stdout.write(d))
        install.stderr?.on('data', (d: Buffer) => process.stderr.write(d))
        install.on('close', (code) => code === 0 ? res() : rej(new Error(`code-server install exited ${code}`)))
      })
    }
  }

  // Kill code-server, disable proxy, clear interval, reset IDE state.
  const stopIde = (reason?: string) => {
    // Bump the generation counter so any in-flight startCodeServer() knows it
    // has been cancelled and must not re-enable the proxy or mint a new token.
    ideStartGeneration++
    ideProxyEnabled = false
    ideSessionToken = null
    ideStartInProgress = null
    if (ideIdleWatcher) { clearInterval(ideIdleWatcher); ideIdleWatcher = null }
    if (ideCodeServerProc) {
      try { ideCodeServerProc.kill() } catch {}
      ideCodeServerProc = null
    }
    ideLastActivity = 0
    ideLastProxiedActivity = 0
    const msg: Record<string, string> = { type: 'ide_stopped' }
    if (reason) msg.reason = reason
    sendToFrontend(msg).catch(() => {})
    console.log(`🛑 IDE stopped${reason ? ` (${reason})` : ''}`)
  }

  // Idle watcher: poll every 60s; stop IDE if no proxied HTTP/WS activity
  // within the threshold. Uses ideLastProxiedActivity (real editor traffic seen
  // by the agent's proxy) as the primary signal — more reliable than log noise
  // on code-server's stdout/stderr. Falls back to ideLastActivity (process output)
  // if no proxied activity has ever been recorded (pre-first-browser-open).
  const startIdeIdleWatcher = () => {
    if (ideIdleWatcher) { clearInterval(ideIdleWatcher); ideIdleWatcher = null }
    const idleMinutes = Math.max(1, parseInt(process.env.OSBORN_IDE_IDLE_MIN || '10', 10))
    const idleMs = idleMinutes * 60 * 1000
    ideIdleWatcher = setInterval(() => {
      if (!ideCodeServerProc) { clearInterval(ideIdleWatcher!); ideIdleWatcher = null; return }
      // Prefer proxied-activity timestamp; fall back to process output timestamp.
      const lastSeen = ideLastProxiedActivity > 0 ? ideLastProxiedActivity : ideLastActivity
      const elapsed = Date.now() - lastSeen
      if (elapsed > idleMs) {
        console.log(`⏱️ IDE idle for ${Math.round(elapsed / 60000)} min — stopping`)
        stopIde('idle')
      }
    }, 60_000)
  }

  // ── startCodeServer() ───────────────────────────────────────────────────────
  // Shared helper called by both the start_ide data-channel handler and the
  // GET /editor HTTP route. Idempotent: no-op if code-server is already running
  // and the proxy is enabled. On fresh start it:
  //   1. ensureCodeServer() — installs if missing
  //   2. probes --idle-timeout-seconds flag support
  //   3. spawns code-server on 127.0.0.1:8300 with --auth none, cwd /workspace
  //   4. polls until ready (up to 20 s)
  //   5. mints ideSessionToken (the cookie marker) and sets ideProxyEnabled = true
  const startCodeServer = async (): Promise<void> => {
    // Fast path 1: already fully up — nothing to do.
    if (ideCodeServerProc && ideProxyEnabled) {
      console.log('🖥️ IDE already running — reusing existing instance')
      return
    }
    // Fast path 2: a start is already in progress — join it instead of killing
    // the process that is still booting (prevents the /editor 3s-refresh self-DoS).
    if (ideStartInProgress) {
      console.log('🖥️ IDE start already in progress — awaiting in-flight promise')
      return ideStartInProgress
    }

    // Fresh start: kill any stale proc (shouldn't normally exist here, but be safe).
    if (ideCodeServerProc) stopIde()

    // Capture the current generation AFTER any preceding stopIde() call so that
    // if stopIde() already ran (above), myGen reflects the incremented counter.
    // A concurrent stopIde() after this point will increment ideStartGeneration
    // beyond myGen, signalling cancellation to the poll loop and success branch.
    const myGen = ideStartGeneration

    let resolveFn!: () => void
    let rejectFn!: (err: unknown) => void
    ideStartInProgress = new Promise<void>((res, rej) => { resolveFn = res; rejectFn = rej })

    try {
    await ensureCodeServer()

    // Probe whether this code-server version supports --idle-timeout-seconds
    // (landed ~Oct 2025; older installs predate it). Only pass the flag if
    // the binary reports it — an unknown flag prevents code-server from starting.
    const idleMinutes = Math.max(1, parseInt(process.env.OSBORN_IDE_IDLE_MIN || '10', 10))
    const idleSeconds = idleMinutes * 60
    const supportsIdleFlag = await new Promise<boolean>((res) => {
      const h = spawn('sh', ['-c', 'code-server --help 2>&1 | grep -q idle-timeout-seconds && echo yes || echo no'], {
        env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      h.stdout?.on('data', (d: Buffer) => { out += d.toString() })
      h.on('close', () => res(out.trim() === 'yes'))
    })
    console.log(`🖥️ code-server idle-timeout-seconds flag: ${supportsIdleFlag ? 'supported' : 'absent (using watcher)'}`)

    // Spawn code-server bound to 127.0.0.1:8300 (never 8741).
    console.log('🖥️ Spawning code-server on 127.0.0.1:8300...')
    const csArgs: string[] = [
      '--bind-addr', '127.0.0.1:8300',
      '--auth', 'none',
      '/workspace',
    ]
    if (supportsIdleFlag) {
      csArgs.push('--idle-timeout-seconds', String(Math.max(60, idleSeconds)))
    }
    const codeServerProc = spawn('code-server', csArgs, {
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    ideCodeServerProc = codeServerProc
    ideLastActivity = Date.now()
    ideLastProxiedActivity = 0

    // Bump lastActivity on any output from code-server (fallback idle signal).
    codeServerProc.stdout?.on('data', () => { ideLastActivity = Date.now() })
    codeServerProc.stderr?.on('data', () => { ideLastActivity = Date.now() })
    codeServerProc.on('exit', (code) => {
      console.log(`🖥️ code-server exited (${code})`)
      if (ideCodeServerProc === codeServerProc) stopIde()
    })

    // Poll until code-server is ready (302 or 200 on the root, up to 20s).
    // Minor fix: if the process we spawned has been replaced or killed mid-poll,
    // reject immediately rather than burning the rest of the 20s timeout.
    await new Promise<void>((res, rej) => {
      let attempts = 0
      const poll = setInterval(() => {
        // Early-exit: stopIde() was called while we were waiting (generation bumped),
        // OR the proc we spawned is no longer the active one for another reason.
        // Either way, cancel the poll immediately so we don't keep hitting 8300
        // for a boot that has already been invalidated.
        if (ideStartGeneration !== myGen || ideCodeServerProc !== codeServerProc) {
          clearInterval(poll)
          rej(new Error('code-server start cancelled (stopIde ran mid-poll)'))
          return
        }
        attempts++
        const check = spawn('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1:8300'])
        let out = ''
        check.stdout?.on('data', (d: Buffer) => { out += d.toString() })
        check.on('close', () => {
          const httpCode = parseInt(out.trim(), 10)
          if (httpCode === 200 || httpCode === 302 || httpCode === 301) {
            clearInterval(poll)
            res()
          } else if (attempts >= 40) { // 40 * 500ms = 20s
            clearInterval(poll)
            rej(new Error('code-server did not become ready within 20s'))
          }
        })
      }, 500)
    })
    console.log('✅ code-server ready on 8300')

    // Generation guard: check again right before enabling the proxy. The poll
    // already checks this on each tick, but there is a narrow window between the
    // last tick resolving and reaching here. If stopIde() ran in that window,
    // ideStartGeneration will have been incremented beyond myGen — we must NOT
    // enable the proxy or mint a token, and we must kill the orphan process so
    // no zombie code-server is left running with no participant present.
    if (ideStartGeneration !== myGen) {
      console.log('🖥️ IDE start cancelled (stopIde ran while code-server was booting) — killing orphan proc')
      try { codeServerProc.kill() } catch {}
      // ideCodeServerProc may already be null (stopIde cleared it); only null it
      // if it still points to our proc to avoid clobbering a newer start.
      if (ideCodeServerProc === codeServerProc) ideCodeServerProc = null
      resolveFn()   // resolve (not reject) so the promise chain exits cleanly
      return
    }

    // Mint the session cookie token and enable the proxy. From this point the
    // /editor route will 302+Set-Cookie and the fall-through proxy will only
    // forward requests that carry the valid osborn_ide cookie.
    ideSessionToken = randomBytes(24).toString('hex')
    ideProxyEnabled = true

    // Start idle watcher only when the native idle flag is absent.
    if (!supportsIdleFlag) {
      startIdeIdleWatcher()
    }

    resolveFn()
    } catch (err) {
      rejectFn(err)
      throw err
    } finally {
      ideStartInProgress = null
    }
  }

  // Wire the module-scope hook so startApiServer()'s /editor route can call
  // startCodeServer() without reaching into main()'s closure directly.
  codeServerStartHook = startCodeServer

  // ────────────────────────────────────────────────────────────────────────

  // Track the active resume session ID across scopes (ParticipantConnected + DataReceived)
  // Updated by resume_session, session_selected, continue_session, switch_session handlers
  let currentResumeSessionId: string | undefined

  // Housekeeping: prune stale sub-agent transcripts (>24h) + empty/corrupt slug dirs. Ships
  // DRY-RUN by default (OSBORN_HOUSEKEEPING_DRYRUN != '0') so it only LOGS what it would remove
  // until we flip the env. Reads the active session live so it never touches the in-use subtree.
  const runHousekeeping = () => {
    try {
      const envDryRun = process.env.OSBORN_HOUSEKEEPING_DRYRUN !== '0'
      const activeSessionId = currentLLM?.sessionId ?? currentResumeSessionId ?? null
      // cleanupHousekeeping only: force dry-run whenever NO session is active (e.g. the boot run),
      // since its in-use-session guards are inert then. Disk cleanup below follows its own switch.
      const dryRun = envDryRun || !activeSessionId
      const res = cleanupHousekeeping({ dryRun, activeSessionId })
      if (!dryRun && (res.subagentsRemoved.length > 0 || res.corruptSlugsRemoved.length > 0)) {
        invalidateSessionListCache()
      }
    } catch (e) {
      console.warn('🧹 housekeeping failed:', e)
    }
    void runDiskCleanupLogged() // idle checkouts; its own switch is OSBORN_DISK_CLEANUP=on, not the dry-run flag above
  }
  // PERF (sub-second-connect initiative): the BOOT run of cleanupHousekeeping is forced dry-run
  // (no active session yet) — it scans thousands of artifacts purely to LOG them,
  // which blocked the listen port on every cold start. Defer it off the critical
  // path so boot reaches "ready" first; the periodic 6h runs (when a session
  // exists) do the real pruning. unref so it never holds the process open.
  const firstHousekeeping = setTimeout(runHousekeeping, 60_000)
  firstHousekeeping.unref?.()
  setInterval(runHousekeeping, 6 * 60 * 60 * 1000)

  // Claude auth code submission handler (set during OAuth flow, cleared after)
  let pendingAuthSubmitCode: ((code: string) => void) | null = null

  // Task deduplication guard - prevents Gemini re-execution loops
  let lastTaskRequest = ''
  let lastTaskTime = 0

  // Fast brain (ask_haiku) in-flight tracking — prevents ask_agent double-calling
  let haikuInFlight: { question: string, time: number } | null = null

  // Background research state - tracks async ask_agent execution
  let activeResearch: {
    researchLog: string[]
    pendingUpdates: string[] // Queue of updates waiting to be injected
    cleanup: () => void
    voiceUpdateCount: number // Track voice injection count (no cap — 8s debounce prevents flooding)
    abortController: AbortController // Abort SDK query on disconnect
  } | null = null

  // Persist last completed research context so follow-up questions can reference it
  // (activeResearch is set to null on completion — this preserves the context)
  let lastCompletedResearch: {
    task: string
    researchLog: string[]
    completedAt: number
  } | null = null

  // No manual queuing — the Claude SDK handles sequential queries internally

  // ============================================================
  // Recall.ai — Meeting Transcript Listener
  // ============================================================
  // NOTE: LLM-forwarding via Recall webhook STT was DISABLED in the Phase 2
  // LiveKit-based meeting-bot migration. Reason: Recall sends transcripts as
  // sentence-level fragments (e.g. "transcript.data" events fire ~once per
  // sentence). The old code below called currentLLM.chat() PER FRAGMENT, which
  // meant the agent fired ~10 chat() calls during a single user utterance —
  // each one prompting a separate response. The agent ended up speaking over
  // itself answering partial fragments.
  //
  // Phase 2 routes meeting audio through LiveKit instead (see
  // frontend/src/app/meeting-bot/page.tsx). The agent's existing Deepgram Flux
  // STT processes that audio via end-of-turn detection — ONE chat() call per
  // actual completed utterance, no fragment storms.
  //
  // We keep the listener registered so we have a hook for future work (e.g.
  // forwarding the live transcript to the frontend chat panel as a read-only
  // "what was said in the meeting" display, separate from the LLM input path).
  const recall = getRecallClient()
  if (recall) {
    console.log('🎥 Recall.ai client initialized — LIVE webhook finals buffered → LLM (batch poller download_url is empty mid-call, so the webhook is the only live transcript source)')
    // LIVE meeting transcript → LLM. The realtime webhook (handleWebhook) emits
    // every partial + final. We buffer FINALS (partials are too noisy) and a
    // flush timer (started on join_meeting) batches them to currentLLM.chat()
    // as [MEETING — botId]: every ~20s — so the agent actually sees the meeting
    // and can take notes / delegate to the writer. Previously this was DISABLED
    // and the poller (batch endpoint) was the only LLM path — but that endpoint
    // is empty until the meeting ENDS, so mid-call the LLM saw nothing.
    recall.on('transcript', ({ botId, speaker, text, partial }: { botId: string, speaker: string, text: string, partial?: boolean }) => {
      console.log(`📝 Meeting transcript [${speaker}]${partial ? ' (partial)' : ''}: ${text}`)
      if (!partial && text.trim()) {
        // Multi-agent meeting addressing/mute (OFF by default — set
        // OSBORN_MEETING_ADDRESSING=on to engage). When the flag is unset this
        // whole block is skipped: processUtterance() short-circuits and the
        // meeting path below behaves EXACTLY as before. When ON: a muted speaker
        // is dropped, a mute/unmute command updates the registry (and notifies
        // the frontend), and an addressed worker is captured for Phase-C routing
        // in the next addressed flush (see flushMeetingBuffer).
        if (meetingAddressing.enabled) {
          const verdict = meetingAddressing.processUtterance(speaker, text)
          if (verdict.muteChanged) {
            console.log(`🎛️ [meeting-addr] ${verdict.muteChanged.action} "${verdict.muteChanged.who}" — muted now: ${meetingAddressing.mutes.list().join(', ') || 'none'}`)
            emitMuteChanged(verdict.muteChanged.action, verdict.muteChanged.who)
          }
          if (verdict.drop) {
            console.log(`🔇 [meeting-addr] dropped utterance from muted speaker "${speaker}"`)
            return // muted participant — do not buffer or forward to the LLM
          }
          if (verdict.target) {
            // Remember the addressed worker so the next addressed flush routes to
            // it (Phase C). Store regardless of routability so the UI can show the
            // chip; flushMeetingBuffer gates actual Task dispatch on isRoutableTarget.
            meetingAddressedTarget = verdict.target
            console.log(`🎯 [meeting-addr] "${speaker}" addresses @${verdict.target}${isRoutableTarget(verdict.target) ? ' (will route to worker)' : ' (orchestrator — no worker dispatch)'}`)
            emitMeetingState(verdict.target)
          }
        }
        const isNewSpeaker = !meetingSpeakers.has(speaker)
        meetingTranscriptBuffer.push(`${speaker}: ${text.trim()}`)
        // Addressed by name → flush NOW (don't wait the 20s batch) and tag it so
        // the agent replies out loud into the meeting. This is the chat-mode path:
        // named/asked → prompt response. Un-addressed chunks stay in the silent
        // 20s batch for note-taking. That's the two-mode seam, mechanically.
        meetingSpeakers.add(speaker)
        // New participant → refresh the frontend's mute roster (flag-gated no-op).
        if (isNewSpeaker) emitMeetingState()
        // Fuzzy name match: meeting STT routinely mangles "Osborn" — observed
        // live 2026-08-01: "Osborn can you hear me" → "i was born can you hear
        // me" (name trigger missed, bot stayed silent). Accept common
        // mis-transcriptions; mild false-positive risk is acceptable in a
        // room that invited the bot. AND: in a 1:1 meeting (one human + the
        // bot) every utterance is addressed — no name needed.
        // Spoken mode switch: "interactive mode"/"go interactive" opens the
        // conversation latch; "observer mode"/"go silent" closes it.
        if (/\b(interactive mode|go interactive|start responding|talk to (me|us))\b/i.test(text)) {
          meetingAddressedUntil = Date.now() + 6 * 60 * 60 * 1000
          void speakIntoMeeting('Interactive mode on — I will respond out loud.')
        } else if (/\b(observer mode|silent mode|go silent|stop responding)\b/i.test(text)) {
          meetingAddressedUntil = 0
          void speakIntoMeeting('Going silent — just taking notes. Say interactive mode to bring me back.')
        }
        const oneOnOne = meetingSpeakers.size <= 1
        if (oneOnOne || /\b(osborne?|oz\s?born|os\s?born|was born|is born|ozborn|osbourne?|austin\b.{0,8}(hear|there|can you))/i.test(text)) {
          // DEBOUNCED (0.9.121): don't reply to this fragment — wait for the
          // speaker to actually pause. Each new final resets the timer, so one
          // continuous thought (even across Recall's mid-sentence segment splits)
          // becomes ONE reply instead of several talking over each other.
          console.log(`📓 Addressed (${oneOnOne ? '1:1 meeting' : 'by name'}) — turn debounced (~${ADDRESSED_DEBOUNCE_MS}ms)`)
          scheduleAddressedFlush(botId)
        }
      }
    })

    // Participant speech VAD → interruption + silence-boundary chunking.
    recall.on('speech', ({ botId, participant, active }: { botId: string, participant: string, isHost?: boolean, active: boolean }) => {
      const isBot = participant === meetingBotName || participant === 'Osborn' || participant === 'Unknown'
      if (active) {
        // A HUMAN started talking. If the bot is mid-speech → INTERRUPT: stop the
        // bot's audio and record what it was cut off saying so the next flush can
        // tell it what it missed (same pattern as voice-native interruptions).
        if (meetingAgentSpeaking && !isBot) {
          console.log(`✋ Interruption — ${participant} spoke while bot was talking.`)
          // Capture what got cut off BEFORE interrupting (same interruption-
          // context ledger as the website path — the next flush tells the agent
          // it was cut off + what the human likely didn't hear).
          meetingInterruptContext = `[MEETING — interrupted] You were speaking ("${meetingAgentSpeakingText.slice(0, 140)}") when ${participant} started talking and cut you off. They likely didn't hear the rest. When you respond, briefly acknowledge and adapt — don't just repeat.`
          // Actually STOP the voice: canvas stop + Recall output_audio stop +
          // queue-generation bump (drops anything still queued). Before 0.9.121
          // only the canvas was stopped — the real output_audio kept playing.
          pushCanvas({ kind: 'stop' })
          interruptMeetingSpeech(`human ${participant} barged in`)
        }
      } else {
        // speech_off — a natural silence boundary = the speaker finished their
        // utterance. When the conversation latch is open (1:1 or interactive
        // mode), that boundary IS the bot's turn — flush ADDRESSED so it
        // replies at natural pauses, VAD-driven, no name required
        // (user directive 2026-08-01).
        if (!isBot && meetingTranscriptBuffer.length) {
          const latchOpen = Date.now() < meetingAddressedUntil || meetingSpeakers.size <= 1
          if (latchOpen) {
            // Hard silence boundary → the speaker really finished. Flush sooner
            // than the transcript debounce (still debounced so back-to-back
            // speakers coalesce into one turn).
            scheduleAddressedFlush(botId, 450)
          } else {
            flushMeetingBuffer(botId, false) // silent observer note-taking batch
          }
        }
      }
    })
  }

  // ============================================================
  // Interruption Tracking (Content Ledger)
  // ============================================================
  // When user interrupts TTS, LiveKit truncates chatCtx to what was spoken.
  // We capture the spoken text (synchronizedTranscript) and on the next user
  // message, read Claude's full output from JSONL + inject context so Claude
  // knows what was heard vs lost. Claude decides: side question → answer +
  // continue, or redirect → follow new direction.

  // Current SpeechHandle from session.say() — only the latest one matters
  let currentSpeechHandle: any = null

  // All active SpeechHandles (current + queued). When a barge-in is confirmed,
  // we cancel the entire queue so the agent stops mid-queue rather than finishing
  // all pre-queued chunks before going to listen. Safe on 1.8.1 + Soniox WebSocket
  // (the 1.4.x crash path was OpenAI HTTP fetch abort → recoverable:false — gone now).
  const activeSpeechHandles = new Set<any>()
  const agentSpeaking = () => activeSpeechHandles.size > 0 || agentState === 'speaking'
  // Turns the user cut off: their later tts_say blocks are dropped (#456)
  let staleTurnId: string | null = null
  let bargeInPausedAt: number | null = null  // diagnostic (#483): an overlap paused the agent's audio; set until it resumes or the turn hard-interrupts
  const unheardGap = new UnheardGap()
  let droppedUnspokenChars = 0 // chars of buffered reply text that expired unspoken; the next turn is told once

  // Last interruption context — gathered at interrupt time, consumed when user's message arrives
  let lastInterruption: {
    spokenText: string       // synchronizedTranscript — what user heard (word-accurate)
    recentMessages: string   // last 10 assistant messages from JSONL (full untruncated)
    suppressedBlocks: SuppressedBlock[]  // agent text we did NOT play because the user was speaking (see tts_say gate below), one entry per block with its own turn id and first-buffered time (#549)
    fullBlockText?: string  // full intended TTS block text — fallback when JSONL is empty
    messageId?: string       // the turn the barge-in cut off; marked stale only once it is consumed
    heardNothing?: boolean   // cut before the first audio frame: spokenText is empty (#675)
    heardIsEstimate?: boolean  // spokenText came from a position or timer, not the SDK's synced transcript (#675)
    timestamp: number
  } | null = null

  /**
   * Called when a SpeechHandle finishes (interrupted or not).
   * If interrupted: gather spoken text + JSONL context. Does NOT send to Claude yet —
   * that happens when the user's transcribed message arrives via chat().
   */
  async function handleSpeechDone(handle: any, fullText: string, fullBlockText?: string, messageId?: string, heardIsEstimate = false) {
    if (!handle.interrupted) {
      lastInterruption = null
      return
    }

    // fullText is the synchronized (word-accurate) transcript of what was actually spoken
    // before the interruption. fullBlockText is the original full TTS segment text.
    const fullBlockLen = fullBlockText?.length ?? fullText.length
    if (bargeInPausedAt !== null) {
      console.log(`🔬 BARGE-IN OUTCOME: hard-interrupted (turn committed ${Date.now() - bargeInPausedAt}ms after the overlap paused the audio, old speech not resumed)`)
      bargeInPausedAt = null
    }
    console.log(`🔇 Speech interrupted. Heard (${fullText.length} chars): "${fullText}" [full block was ${fullBlockLen} chars]`)

    // Store at once, so a chunk flushed behind this one (or a chat() consume) sees the cut before the JSONL read ends;
    // the tail is filled in below. Preserve any already-buffered suppressed blocks (the user may have started speaking
    // BEFORE the previous TTS completed, and we may have already suppressed in-flight tts_say events during that overlap).
    dropExpired(lastInterruption?.suppressedBlocks ?? [], Date.now())
    const carriedSuppressed = liveBlocks(lastInterruption?.suppressedBlocks ?? [], Date.now())  // original ages kept
    const stored = {
      spokenText: fullText,
      recentMessages: '',
      suppressedBlocks: carriedSuppressed,
      fullBlockText: fullBlockText && fullBlockText !== fullText ? fullBlockText : undefined,
      messageId,
      heardIsEstimate,
      heardNothing: !fullText,  // an interrupted say heard nothing only when cut before its first frame (#675)
      timestamp: Date.now(),
    }
    lastInterruption = stored
    if (carriedSuppressed.length) replayTimer.arm()

    // Read last 10 assistant messages from JSONL (Claude's full untruncated output).
    // SessionMessage.text is pre-joined from all text content blocks.
    let recentMessages = ''
    const sessionId = currentLLM?.sessionId
    if (sessionId) {
      try {
        const { readSessionHistory } = await import('./session-access.js')
        const readStart = Date.now()
        const history = readSessionHistory(sessionId, workingDir, {
          lastN: 10,
          types: ['assistant', 'tool_use'],  // tool_use entries also carry Claude's spoken text
        })
        console.log(`[interrupt-ctx] tail read ${Date.now() - readStart}ms (${history.length} messages)`)
        recentMessages = history
          .filter((m: any) => m.text)
          .map((m: any) => m.text)
          .join('\n---\n')
      } catch (err) {
        console.warn('⚠️ Failed to read JSONL for interruption context:', err)
      }
    }

    // Fill the tail only into this same cut: an append replaces the object (new fields kept), a consume or clear removes it.
    if (recentMessages && lastInterruption && lastInterruption.timestamp === stored.timestamp && lastInterruption.messageId === messageId) {
      lastInterruption = { ...lastInterruption, recentMessages }
    }
    console.log(`📋 Interruption context stored (text: ${fullText.length} chars, JSONL: ${recentMessages.length} chars, block: ${fullBlockText?.length ?? 0} chars, suppressed carried: ${totalChars(carriedSuppressed)} chars)`)
  }

  /**
   * Append text the agent tried to say while the user was speaking, but which we
   * suppressed at the tts_say gate to avoid talking over them. Folded into
   * lastInterruption so it travels to Claude in the next chat() call.
   * If no interruption context exists yet (e.g. user just started speaking with no
   * prior TTS interrupt), creates a fresh entry.
   */
  function appendSuppressedText(text: string, messageId?: string) {
    const t = text.trim()
    if (!t) return
    lastInterruption = appendBlock(lastInterruption, t, messageId, Date.now())
    recordSpeech('held', { messageId, unheard: t })
    console.log(`🤐 [suppressed] BUFFERED +${t.length} chars, total ${totalChars(lastInterruption.suppressedBlocks)} (agent: ${agentState}, user: ${userState})`)
  }

  // Just-in-time speech (#694): a sentence chunk is sent to TTS only once the
  // playing one's first audio frame is out, so a barge-in wastes at most the chunk in flight.
  type SayItem = { text: string; messageId?: string; chunkIndex?: number; speed?: number; retired?: (id: string) => boolean }
  // Turns a barge-in cut off: their unsent chunks stay in the next prompt but are never replayed aloud.
  const cutTurnIds = new Set<string>()
  /** A block of a turn the user cut off or that was retired (#456): never spoken, never counted as unheard. */
  const isCutBlock = (id?: string) => (!!id && cutTurnIds.has(id)) || isStaleBlock(staleTurnId, id, (t) => !!currentLLM?.isRetiredTurnId(t))
  let currentTts: any = null
  const sayPacer = new SayPacer<SayItem>()
  const speechLead = new SpeechLead()  // #454: how far reply text runs ahead of playback
  const logLead = (s: LeadSummary | null) => { if (s) console.log(formatSpeechLead(s)) }
  let sayPumpTimer: NodeJS.Timeout | null = null
  const userTalking = () => userState === 'speaking' || speechTimeline.interimRecent()  // #720: no queued speech within 1.2 s of an interim
  function pumpSay() {
    if (sayPumpTimer) { clearTimeout(sayPumpTimer); sayPumpTimer = null }
    if (!currentSession) {
      const lost = sayPacer.clear()
      for (const d of lost) recordSpeech('stale', { messageId: d.messageId, unheard: d.text })
      if (lost.length) console.warn(`⚠️ ${lost.length} queued tts_say chunk(s) dropped: currentSession is null`)
      return
    }
    while (sayPacer.ready(activeSpeechHandles.size)) {
      // A live overlap may be a cough the SDK resumes from, or words are still arriving (#720): wait, never park already-accepted chunks for it.
      if (userTalking()) break
      if (holdSay()) break
      const next = sayPacer.take()!
      if (!staleSay(next)) issueSay(next)
    }
    if (sayPacer.size && userTalking()) sayPumpTimer = setTimeout(pumpSay, 250)
  }
  /** One line per outcome in the session's speech.jsonl (#694). */
  function recordSpeech(outcome: SpeechOutcome, p: SpeechParts) { appendSpeechRecord(currentLLM?.sessionId, currentLLM?.workingDirectory || workingDir, speechRecord(outcome, p)) }
  /** Buffered blocks past the max age will never be spoken: counted for the next turn's note and recorded as stale. */
  function dropExpired(blocks: SuppressedBlock[], now: number) {
    droppedUnspokenChars += expiredChars(blocks, now)
    const heardNever: string[] = []
    let rawChars = 0
    let oldest = now
    for (const b of blocks) {
      if (!isExpired(b.at, now)) continue
      oldest = Math.min(oldest, b.at)
      recordSpeech('stale', { messageId: b.turnId, unheard: b.text })
      if (!isCutBlock(b.turnId)) { heardNever.push(b.text); rawChars += b.text.length }
    }
    if (heardNever.length) unheardGap.add(heardNever.join(' '), oldest, rawChars)
  }
  /** A late block from a turn the user already cut off (#456): dropped, never buffered, or the 1.2s replay could still speak it. */
  function staleSay(d: SayItem): boolean {
    if (!isStaleBlock(staleTurnId, d.messageId, (id) => !!d.retired?.(id))) return false
    console.log(`🔇 tts_say dropped (turn was interrupted): "${d.text.slice(0, 60)}"`)
    recordSpeech('stale', { messageId: d.messageId, unheard: d.text })
    return true
  }
  /**
   * Suppress while the user is mid-utterance, so reply text generated in parallel never plays over them; it is folded
   * into lastInterruption so the next chat() says "you wrote this but the user did not hear it". Unless
   * OSBORN_SPEECH_TIMELINE_HOLD is off, also held when the user spoke again after this turn was committed (#581): the
   * next chunk's turn carries it, else the replay speaks it. Unsent queued chunks go first, so order is kept (#539 B).
   */
  function holdSay(d?: SayItem): boolean {
    if (userState !== 'speaking' && !speechTimeline.shouldHold() && !attention.holding()) return false
    parkUnsentSpeech()
    if (d) appendSuppressedText(d.text, d.messageId)
    if (userState !== 'speaking') replayTimer.arm()
    return true
  }
  /** Chunks never sent to TTS are unheard text, carried to the next turn. */
  function parkUnsentSpeech(promptOnly = false) {
    for (const d of sayPacer.clear()) parkCutText(d, promptOnly)
  }
  /** Unheard text carried to the next prompt; a barge-in's cut turn is never replayed aloud. */
  function parkCutText(d: SayItem, cut = true) {
    if (cut && d.messageId) {
      cutTurnIds.add(d.messageId)
      if (cutTurnIds.size > 64) cutTurnIds.delete(cutTurnIds.values().next().value)  // blocks live 5 min; only recent cuts matter
    }
    appendSuppressedText(d.text, d.messageId)
  }
  /** Teardown (switch, join, disconnect, recovery): the old session's speech is forgotten, never carried. */
  function dropSpeech() {
    currentSpeechHandle = null
    activeSpeechHandles.clear()
    logLead(speechLead.cut())
    for (const d of sayPacer.clear()) recordSpeech('stale', { messageId: d.messageId, unheard: d.text })
    cutTurnIds.clear()
  }
  function issueSay(data: SayItem) {
    const sayId = Date.now() // simple ID to correlate start/end logs
    markSay()
    console.log(`🗣️ [${sayId}] session.say START (${data.text.length} chars): "${data.text}"`)

    // Apply agent-requested speed (e.g. [SPEED:0.85] stripped from response text)
    if (data.speed !== undefined) {
      try { currentTts?.updateOptions?.({ speed: data.speed }) } catch {}
    }

    try {
      const handle = (currentSession as any).say(data.text)

      if (handle && typeof handle.addDoneCallback === 'function') {
        // SpeechHandle — track it and register interruption callback
        currentSpeechHandle = handle
        activeSpeechHandles.add(handle)
        // Wall-clock timer: capture when audio actually starts playing (first frame)
        // Used as fallback if LiveKit's playbackPosition is 0 (race condition)
        let playbackStartedAt: number | null = null
        const CHARS_PER_SEC = 14  // spoken-rate estimate: the heard cut below and the chat's word reveal (tts_chunk_playing)
        const audioOutputRef = (currentSession as any)?.output?.audio
        if (audioOutputRef && typeof audioOutputRef.on === 'function') {
          const onPlaybackStarted = () => {
            playbackStartedAt = Date.now()
            sayPacer.started()
            speechLead.audio()
            pumpSay()
            console.log(`🔊 [${sayId}] audio first frame out (playbackStarted)`)
            markAudio()
            audioOutputRef.off('playbackStarted', onPlaybackStarted)
            // Notify frontend that this TTS chunk is now audibly playing
            if (data.messageId != null && data.chunkIndex != null) {
              sendToFrontend({
                type: 'tts_chunk_playing',
                messageId: data.messageId,
                chunkIndex: data.chunkIndex,
                text: data.text,
                charsPerSec: CHARS_PER_SEC,
              })
            }
          }
          audioOutputRef.on('playbackStarted', onPlaybackStarted)
        }
        handle.addDoneCallback((sh: any) => {
          activeSpeechHandles.delete(sh)
          sayPacer.finished()
          if (!sh.interrupted) logLead(speechLead.finished(data.text.length))
          if (!sh.interrupted) pumpSay()  // before the settle below: a next chunk becomes currentSpeechHandle
          if (sh.interrupted) {
            console.log(`🔇 [${sayId}] session.say INTERRUPTED`)
            logLead(speechLead.cut())
            flushQueuedSpeech()
            const audioOutput = (currentSession as any)?.output?.audio
            const sdkTranscript = audioOutput?.lastPlaybackEvent?.synchronizedTranscript
            const sdkPlaybackSec = audioOutput?.lastPlaybackEvent?.playbackPosition ?? 0

            let spokenText: string
            let method: string
            const unplayed = playbackStartedAt === null  // never reached its first frame: not heard at all; the SDK's last playback belongs to the chunk before it (#694, #675)

            if (sdkTranscript) {
              // Best case: LiveKit gave us word-accurate transcript (requires alignedTranscript TTS); for an unplayed chunk, the heard end of the speech before it
              spokenText = sdkTranscript
              method = 'sdk-transcript'
            } else if (unplayed) {
              // No first frame and no synced anchor: the user heard none of this chunk, and a position would be the earlier speech's (#675)
              spokenText = ''
              method = 'before-first-frame'
            } else {
              // The SDK's playback position (it may be an earlier chunk's) capped by the wall clock since this chunk's first frame
              spokenText = heardSlice(data.text, (playedSeconds(sdkPlaybackSec, playbackStartedAt, Date.now()) ?? 0) * CHARS_PER_SEC)
              method = sdkPlaybackSec > 0 ? 'sdk-position' : 'wall-clock'
            }

            console.log('🔇 Interruption estimate:', JSON.stringify({
              method,
              sdkPlaybackSec,
              isSynced: !!sdkTranscript,
              syncLost: sdkTranscript ? undefined : audioOutput?.lastPlaybackEvent ? 'lastPlaybackEvent had no synchronizedTranscript (TTS gave no aligned transcript)' : 'no lastPlaybackEvent on the audio output',
              spokenChars: spokenText.length,
              fullChars: data.text.length,
              heard: spokenText.slice(0, 80) + (spokenText.length > 80 ? '...' : '')
            }))
            if (unplayed && foldsIntoCut(lastInterruption, Date.now())) {
              // The chunk that was playing already stored the cut; this one was flushed behind it. Keep that boundary and add this text as unheard, never replayed.
              parkCutText(data)
              return
            }
            if (unplayed) recordSpeech('cut', { messageId: data.messageId, unheard: data.text })
            else recordSpeech('cut', { messageId: data.messageId, heard: spokenText, unheard: data.text.startsWith(spokenText) ? data.text.slice(spokenText.length) : data.text, estimate: !sdkTranscript })
            handleSpeechDone(sh, spokenText, data.text, data.messageId, !sdkTranscript && !unplayed)
          } else {
            bargeInPausedAt = null
            console.log(`✅ [${sayId}] session.say DONE`)
            recordSpeech('heard', { messageId: data.messageId, heard: data.text })
            if (currentSpeechHandle === sh) {
              // Text buffered after this say started was never covered by it (#539 C).
              const kept = settleAfterSay(lastInterruption)
              if (kept) {
                lastInterruption = kept
                console.log(`🤐 [suppressed] KEPT ${totalChars(kept.suppressedBlocks)} chars pending after an uninterrupted say`)
                replayTimer.arm()
              } else clearInterruption('uninterrupted say finished')
            }
          }
        })
        console.log(`🗣️ [${sayId}] session.say queued (SpeechHandle tracked)`)
      } else if (handle && typeof handle.then === 'function') {
        // Promise-based fallback (older SDK path)
        handle
          .then(() => console.log(`✅ [${sayId}] session.say DONE`))
          .catch((err: any) => console.error(`❌ [${sayId}] session.say FAILED:`, err?.message || err))
      }
    } catch (err: any) {
      // Catch synchronous "AgentSession is not running" errors
      console.warn(`⚠️ [${sayId}] session.say threw — session likely dead: ${err?.message}`)
    }
  }

  /**
   * Cancel every queued handle after a barge-in: LiveKit otherwise auto-starts
   * the next one over the user, who waits for the whole queue to drain.
   */
  function flushQueuedSpeech() {
    parkUnsentSpeech(true)
    if (activeSpeechHandles.size === 0) return
    console.log(`🔇 Flushing ${activeSpeechHandles.size} queued speech handle(s) after barge-in`)
    for (const h of activeSpeechHandles) {
      try { h.interrupt?.() } catch {}
    }
    activeSpeechHandles.clear()
  }

  /** Speak buffered reply text (#539 A/B); tracked so 'agent speaking' sees it and a barge-in flushes it. */
  function speakBuffered(why: string) {
    const { blocks, rest } = takePending(lastInterruption)
    if (!blocks.length || !currentSession) return
    // Blocks of a turn the user cut off (a phone "stop that" interrupts without a new turn) are never spoken, but stay buffered so the next prompt still carries them; expired ones go.
    const now = Date.now()
    const { speak, keep, expired } = partitionForReplay(blocks, now, isCutBlock)
    lastInterruption = rest && { ...rest, suppressedBlocks: keep }
    dropExpired(blocks, now)
    if (expired) console.log(`🤐 [suppressed] REPLAY EXPIRED ${expired} block(s) older than ${SUPPRESSED_MAX_AGE_MS / 1000}s`)
    if (keep.length) console.log(`🔇 [suppressed] REPLAY DROPPED ${keep.length} block(s), ${totalChars(keep)} chars (their turn was interrupted)`)
    if (!speak.length) return
    const text = joinBlocks(speak)
    console.log(`🔁 [suppressed] REPLAY ${text.length} chars (${why})`)
    markReplay()
    bargeInPausedAt = null  // each outcome belongs to the speech it paused
    try {
      const h = (currentSession as any).say(text)
      if (h && typeof h.addDoneCallback === 'function') {
        activeSpeechHandles.add(h)
        h.addDoneCallback((sh: any) => {
          activeSpeechHandles.delete(sh)
          console.log(`🔁 [suppressed] REPLAY ${sh?.interrupted ? 'INTERRUPTED' : 'DONE'} ${text.length} chars`)
          if (sh?.interrupted) {
            flushQueuedSpeech()  // a newer block queued behind it must not start over the user
            // Cut off before it was heard (the user's own turn committed): back into the buffer so the next prompt carries it, as when it was first suppressed.
            // A replay is spoken once (#1136): the cut text is dropped for good and the next turn only learns the user did not hear it, so the model answers fresh instead of regenerating it.
            for (const b of speak) recordSpeech('stale', { messageId: b.turnId, unheard: b.text })
            droppedUnspokenChars += text.length
            console.log(`🤐 [suppressed] REPLAY CUT OFF, ${text.length} chars dropped, never replayed again`)
          } else { for (const b of speak) recordSpeech('heard', { messageId: b.turnId, heard: b.text }); pumpSay() }  // a chunk queued behind the replay goes now
          replayTimer.arm()
        })
      }
    } catch (err) {
      console.warn('⚠️ Suppressed text replay failed:', err instanceof Error ? err.message : err)
    }
  }

  let attentionLapse: ReturnType<typeof setTimeout> | null = null
  // Held text ages as if the hold had not happened (its age is shifted by the hold time), so a long video never cuts the reply short and never revives old text (#549).
  const releaseHeldText = (): void => {
    if (attentionLapse) { clearTimeout(attentionLapse); attentionLapse = null }
    if (attention.holding()) return
    const heldMs = attention.takeHeldMs()
    const now = Date.now()
    for (const b of lastInterruption?.suppressedBlocks ?? []) b.at = Math.min(now, b.at + heldMs)
    replayTimer.arm()
  }
  // Quiet for 1.2s with no new turn: speak the buffered text (#539 A).
  const replayTimer = new ReplayScheduler({
    current: () => lastInterruption,
    userListening: () => userState === 'listening',
    inputs: (captured) => ({
      hasSession: !!currentSession,
      sameInterruption: lastInterruption === captured,
      hasText: !!lastInterruption?.suppressedBlocks.length,
      agentSpeaking: agentSpeaking(),
      gateTriaging: noiseGate.triaging || speechTimeline.shouldHold() || speechTimeline.interimRecent() || attention.holding(),  // or the user's next chunk will take the text (#581)
    }),
    speak: () => speakBuffered('user quiet, no new turn'),
    expire: () => {
      if (attention.holding()) return  // a long video: releaseHeldText shifts the blocks by the hold time when it stops (#836)
      const d = expireDecision(lastInterruption, Date.now())
      if (d === 'clear') clearInterruption('expired')
      else if (d === 'drop-blocks') {
        dropExpired(lastInterruption.suppressedBlocks, Date.now())  // every block is past the max age here
        console.warn(`🤐 [suppressed] DISCARDED ${totalChars(lastInterruption.suppressedBlocks)} chars unspoken (expired ${SUPPRESSED_MAX_AGE_MS / 1000}s, heard context kept)`)
        lastInterruption = { ...lastInterruption, suppressedBlocks: [] }
      }
    },
    log: (m) => console.warn(`🤐 [suppressed] ${m} (agent: ${agentState}, user: ${userState})`),
  })

  /** Clear lastInterruption, logging any suppressed reply text that was never spoken (#539 diagnostics). */
  function clearInterruption(why: string, reset = false) {
    if (reset) {
      for (const b of lastInterruption?.suppressedBlocks ?? []) recordSpeech('stale', { messageId: b.turnId, unheard: b.text })
      droppedUnspokenChars = 0; bargeInPausedAt = null; unheardGap.clear()
      if (attentionLapse) { clearTimeout(attentionLapse); attentionLapse = null }
      attention.reset()
    }
    else if (lastInterruption?.suppressedBlocks.length) dropExpired(lastInterruption.suppressedBlocks, Date.now())
    if (lastInterruption?.suppressedBlocks.length) console.warn(`🤐 [suppressed] DISCARDED ${totalChars(lastInterruption.suppressedBlocks)} chars unspoken (${why}, agent: ${agentState}, user: ${userState})`)
    lastInterruption = null
  }

  // L2b: client notices (favorite_changed) ride the next real user turn as
  // hidden context (PipelineDirectLLM getAndConsumeClientNotes), never as a
  // user_text turn. typedEchoes carries a typed message's clientMsgId onto its
  // user_transcript echo.
  const clientNotes = new ClientNoteQueue()
  const typedEchoes = new TypedEchoTracker()
  const getAndConsumeClientNotes = () => {
    const dropped = droppedUnspokenChars
    droppedUnspokenChars = 0
    unheardGap.clear()  // this turn's note covers it
    return [clientNotes.drain(), dropped ? getDroppedUnspokenNote(dropped) : ''].filter(Boolean).join('\n')
  }

  /**
   * Callback for PipelineDirectLLM — returns pending interruption context and clears it.
   * Called in chat() when user's transcribed message arrives.
   * PipelineDirectLLM enriches the user message with this context before sending to Claude.
   */
  function getAndConsumeInterruptionContext() {
    if (!lastInterruption) return null
    // Expire per block from its first-buffered time (#549); the heard context expires from its own time.
    // Every live block is folded in, retired or stale turns too: the agent should know the user never heard them (they are never spoken, see speakBuffered).
    // While a video holds speech, time stands still by the hold length, as releaseHeldText ages the blocks (#836, #549).
    const now = Date.now() - (attention.holding() ? attention.heldMs() : 0)
    const live = liveBlocks(lastInterruption.suppressedBlocks, now)
    const heard = !isHeardExpired(lastInterruption.timestamp, now)
    if (!heard && !live.length) {
      clearInterruption(`expired ${HEARD_MAX_AGE_MS / 1000}s`)
      return null
    }
    dropExpired(lastInterruption.suppressedBlocks, now)
    const ctx = {
      spokenText: heard ? lastInterruption.spokenText : '',
      recentMessages: heard ? lastInterruption.recentMessages : '',
      suppressedText: joinBlocks(live),
      fullBlockText: heard ? lastInterruption.fullBlockText : undefined,
      heardIsEstimate: heard && !!lastInterruption.heardIsEstimate,
      heardNothing: heard && !!lastInterruption.heardNothing,
    }
    unheardGap.clear()  // the user's turn carries it now
    staleTurnId = staleIdOnConsume(heard ? lastInterruption : null, staleTurnId)
    if (ctx.suppressedText) console.log(`🤐 [suppressed] CONSUMED ${ctx.suppressedText.length} chars by chat() (may not reach the prompt if the turn text was empty)`)
    lastInterruption = null
    return ctx
  }

  // ============================================================
  // Unified Voice Injection Queue
  // ============================================================
  // ALL system injections (research updates, completions, notifications, errors)
  // go through this queue. Never call generateReply directly for injections.
  // The queue only drains when the voice model is confirmed 'listening'.
  // After draining, the model transitions to thinking/speaking, and the queue
  // naturally pauses until the next 'listening' state.

  const voiceQueue: string[] = []
  let isProcessingQueue = false

  function queueVoiceInjection(instructions: string) {
    voiceQueue.push(instructions)
    console.log(`📥 Voice queue: +1 (total: ${voiceQueue.length}): ${instructions.substring(0, 80)}...`)
    processVoiceQueue()
  }

  function processVoiceQueue() {
    if (voiceQueue.length === 0) return
    if (!currentSession) return
    if (isProcessingQueue) {
      console.log(`⏸️ Voice queue: already processing, ${voiceQueue.length} items waiting`)
      return
    }
    if (agentState !== 'listening') {
      console.log(`⏸️ Voice queue: ${voiceQueue.length} items waiting (model: ${agentState})`)
      return // Will be called again when agent_state_changed → 'listening'
    }
    // Don't inject while user is speaking — server-side VAD will auto-create a response
    if (userState === 'speaking') {
      console.log(`⏸️ Voice queue: ${voiceQueue.length} items waiting (user speaking)`)
      return
    }
    // Don't inject while fast brain tool call is in flight — the tool response will
    // race with our generateReply, causing Gemini to drop our content and only speak
    // the tool response. Wait for the tool call to complete first.
    if (haikuInFlight) {
      console.log(`⏸️ Voice queue: ${voiceQueue.length} items waiting (fast brain in flight: "${haikuInFlight.question.substring(0, 40)}...")`)
      return // Will be retried when haikuInFlight clears (see tool execute handler)
    }

    isProcessingQueue = true

    // Batch ALL queued items into one generateReply call
    const items = voiceQueue.splice(0)
    const batchedInstruction = items.length === 1
      ? items[0]
      : items.join('\n\n---\n\n')

    console.log(`📡 Voice queue: processing ${items.length} batched items (${batchedInstruction.length} chars)`)

    // Safety timeout: if agent_state_changed never fires (edge case — e.g. Gemini
    // WebSocket drops, or state machine hangs). 15s gives the model time to process.
    setTimeout(() => {
      if (isProcessingQueue) {
        console.log('⚠️ Voice queue: safety timeout — clearing guard')
        isProcessingQueue = false
        if (voiceQueue.length > 0 && agentState === 'listening') {
          processVoiceQueue()
        }
      }
    }, 15000)

    try {
      currentSession.interrupt()
      currentSession.generateReply({
        instructions: batchedInstruction,
        toolChoice: 'none' as any,
      })
      // Model transitions to thinking/speaking after this call.
      // When it returns to 'listening', agent_state_changed triggers processVoiceQueue() again.

      // Also inject into chatCtx as persistent context so the model remembers across turns
      injectIntoChatCtx(batchedInstruction)
    } catch (err) {
      console.log('⚠️ Voice queue generateReply failed:', err)
      isProcessingQueue = false
    }
    // isProcessingQueue is cleared when agent_state_changed fires
  }

  // Inject content into the agent's ChatContext as persistent memory
  // This ensures the realtime model can reference prior research in follow-up questions
  // NOTE: Gemini doesn't support updateChatCtx (crashes with "Operation not implemented" code 1008).
  // For Gemini, generateReply({ instructions }) already injects as model turns, so context persists naturally.
  function injectIntoChatCtx(content: string) {
    if (!currentAgent) return

    try {
      const chatCtx = currentAgent.chatCtx.copy()
      chatCtx.addMessage({
        role: 'assistant',
        content: content,
      })
      currentAgent.updateChatCtx(chatCtx)
      console.log(`🧠 ChatCtx updated (+${content.length} chars persistent context)`)
    } catch (err) {
      console.log('⚠️ ChatCtx injection failed:', err)
    }
  }

  // Extract recent voice conversation turns from the realtime LLM's in-memory ChatContext.
  // Replaces the internal conversationHistory array in fast-brain.ts.
  function getChatHistory(maxTurns: number = 20): { role: string; text: string }[] {
    if (!currentAgent) return []
    try {
      const items = currentAgent.chatCtx.items
      const turns: { role: string; text: string }[] = []
      for (const item of items) {
        if ((item as any).type !== 'message') continue
        const msg = item as any
        if (msg.role !== 'user' && msg.role !== 'assistant') continue
        const text = msg.textContent ?? ''
        if (!text.trim()) continue
        turns.push({ role: msg.role, text: text.trim() })
      }
      return turns.slice(-maxTurns)
    } catch (err) {
      console.log('⚠️ getChatHistory: failed to read chatCtx:', err)
      return []
    }
  }

  // Research event batching — debounce rapid-fire tool events into a single voice queue entry
  let researchBatchTimer: ReturnType<typeof setTimeout> | null = null

  function scheduleResearchBatch() {
    if (researchBatchTimer) return // Already scheduled
    researchBatchTimer = setTimeout(() => {
      researchBatchTimer = null
      if (!activeResearch || activeResearch.pendingUpdates.length === 0) return

      const updates = activeResearch.pendingUpdates.splice(0)
      const batchText = updates.slice(-10).join('. ')
      console.log(`📡 [research] Batching ${updates.length} events: ${batchText.substring(0, 80)}...`)

      // Send to frontend for visibility
      sendToFrontend({
        type: 'claude_output',
        text: `[Research Progress] ${batchText}`,
        isStreaming: true,
        agentRole: 'research-progress',
      })

      // Research batch updates are logged; pipeline uses fast brain for recall
    }, 8000) // 8s debounce: reduces voice queue flooding during research
  }

  function startProactiveLoop(_task: string, _sessionId: string) {}
  function stopProactiveLoop() {}

  // ============================================================
  // SESSION SWITCH EXECUTOR (#74)
  // One path for every in-place switch (switch_session, and resume_session /
  // continue_session / session_selected while a query is live). Decision +
  // plan are pure (session-switch.ts). A busy session is demoted to a background
  // slot (#832, canDemote / handOverInner); without demote: FINISH-THEN-SWITCH,
  // a busy session is never closed unless the user forces it ("Switch now"); the
  // switch is deferred until it goes idle.
  // ============================================================
  let pendingSwitch: {
    target: string
    cwd: string
    origin: string
    since: number
    timer: ReturnType<typeof setInterval>
  } | null = null
  const switchGuard = createSwitchGuard()
  // Set by the agent_ready retry loop; a switch must stop it so a late
  // agent_ready (preSelectedSessionId = A) doesn't reset the UI back to A.
  let stopReadyRetries: (() => void) | null = null

  // Connect AWAITS this, so keep every lookup cheap: no listAllClaudeSessions().
  function resolveCwdForSession(sessionId: string, hint?: string | null): Promise<string | null> {
    return resolveSessionCwd(sessionId, hint, workingDir, {
      exists: (id, wd) => sessionExists(id, wd),
      recordedCwd: (id, wd) => extractCwd(join(getSessionDir(wd), `${id}.jsonl`)),
      dirExists: (p) => existsSync(p),
      lookupCwd: (id) => scanSlugCwd(id, getClaudeProjectsDir(), {
        readdir: (d) => readdirSync(d), exists: (p) => existsSync(p),
        decodeSlug: (s) => slugToPath(s), readCwd: (p) => extractCwd(p),
      }),
    })
  }

  function findSlotKey(sessionId: string): string | undefined {
    return slots.findKey(sessionId)
  }

  function targetSlotState(sessionId: string): 'none' | 'idle' | 'busy' {
    const key = findSlotKey(sessionId)
    if (!key) return 'none'
    const slot = slots.get(key)!
    if (slot.dispatchInFlight || !slot.kickoffDone) return 'busy'
    const b = (slot.llm as any).busyState?.()
    return b && !b.idle ? 'busy' : 'idle'
  }

  // `reply`: where the cancel notice goes (default the room; a voice switch passes its own so it can speak it).
  function cancelPendingSwitch(reason: string, notify = true, reply: typeof sendToFrontend = publishToRoom): void {
    if (!pendingSwitch) return
    const { target, timer } = pendingSwitch
    clearInterval(timer)
    pendingSwitch = null
    console.log(`↩️ Pending switch to ${target.slice(0, 8)} cancelled (${reason})`)
    if (notify) void reply({ type: 'session_switch_cancelled', sessionId: target, reason })
  }

  const SWITCH_REJECT_COPY: Record<string, string> = {
    meeting_active: 'Leave the meeting first — the meeting is attached to this session.',
    target_busy_in_background: 'That session is busy in the background. Wait for it to finish or stop it first.',
    needs_you: 'This session is waiting on your answer to a permission prompt. Answer it, or choose Switch now.',
    not_found: 'Session not found',
  }

  // ── Demote on leave / re-attach (#832) ──
  // The voice AgentSession keeps the PipelineDirectLLM wrapper for its whole life; only its inner ClaudeLLM (the
  // live Claude subprocess) changes hands. The voice listeners createDirectSession wired move with the wrapper's
  // inner; a session left busy gets the slot wiring and keeps running in a background seat.
  const SLOT_WIRED_EVENTS: readonly string[] = [...DIRECT_SESSION_WIRED_EVENTS, 'consumer_error']

  // A demoted session's approval: the saved mode may answer it (never on a call); else it waits until the user switches back.
  function holdSlotPermission(slotId: string, inner: any, cwd: string, d: { toolName: string; input?: any; requestId: string }): void {
    // A demoted session still carries the hub's tools (dispatch, founder): never answered here, only by the user back in it.
    const hubOnly = /^mcp__(dispatch|founder|mail)__/.test(d.toolName)
    if (!hubOnly && !inPhoneRoom() && isAlwaysAllowed(sessionAllows, d.toolName, d.input || {})) {
      console.log(`✅ Background ${slotId.slice(0, 8)} session always-allow: ${d.toolName}`)
      inner.respondToPermission(true, undefined, d.requestId)
      return
    }
    const auto = hubOnly || inPhoneRoom() ? null : autoApproval(approvalMode, d.toolName, d.input || {}, cwd)
    if (auto?.approve) {
      console.log(`⚡ Background ${slotId.slice(0, 8)} auto-approved (${approvalMode}, ${auto.tier}): ${d.toolName}`)
      void sendToFrontend({ type: 'system', text: `Background session (${basename(cwd)}): ${d.toolName} approved by ${approvalMode} mode (${auto.tier})` })
      inner.respondToPermission(true, undefined, d.requestId)
      return
    }
    console.log(`✋ Background ${slotId.slice(0, 8)} waits on an approval for ${d.toolName}`)
    void sendToFrontend({ type: 'system', text: `A background session (${basename(cwd)}) is waiting on your approval for ${d.toolName}. Switch back to it to answer; an approval card already open for it no longer works.` })
  }

  // The seat a demote plan counted (a re-attach frees the target's).
  function demoteSeatHeld(target: string, plan: { reattach?: boolean }, leftId: string | null | undefined): boolean {
    return !!leftId && slots.admit(leftId, { leaving: true, freeing: plan.reattach ? findSlotKey(target) : null }).ok
  }

  /**
   * Step 3 of performSessionSwitch for a demote or a re-attach. The voice moves onto the target's demoted slot
   * (re-attach: same live subprocess, no cold start) or onto a fresh inner that cold-starts the target. The
   * session left goes to a background slot when busy (demote; its result is reported through reportSlotWhenIdle
   * and tracked in the target's work ledger), else it is closed. False = nothing changed (caller closes as before).
   */
  function handOverInner(target: string, cwd: string, plan: { reason: string; reattach?: boolean }, reply: typeof sendToFrontend): boolean {
    const wrapper = currentLLM as any
    if (typeof wrapper?.swapInner !== 'function' || typeof wrapper?.newInner !== 'function') return false
    const left = wrapper.inner
    const leftId = warmParkKey(left)
    const leftCwd: string = left.workingDirectory || workingDir
    const demote = plan.reason === 'demote'
    if (demote && !leftId) return false
    // The seat the plan counted must still be there (a re-attach frees the target's).
    if (demote && !demoteSeatHeld(target, plan, leftId)) return false
    let next: any
    if (plan.reattach) {
      const key = findSlotKey(target)
      const back = key ? slots.get(key) : undefined
      if (!back?.demoted) return false
      slots.detach(key!, back)
      for (const ev of SLOT_WIRED_EVENTS) back.llm.events.removeAllListeners(ev)
      next = back.llm
      console.log(`🔁 Re-attaching demoted session ${key!.slice(0, 8)} to the voice (no cold start)`)
    } else {
      next = wrapper.newInner({ ...userAgentOptions(), mcpServers: left.getMcpServers?.(), resumeSessionId: target, workingDirectory: cwd })
    }
    // A toggle changed while the session sat in the background applies to it now.
    next.setTurbo?.(turboMode)
    next.setAgents?.(userNamedAgents || turboMode ? applyTurbo(mergeAgents<any>(NAMED_AGENTS, userNamedAgents), turboMode) : undefined, userAgentRoles)
    next.setPhoneCall?.(inPhoneRoom())
    moveListeners(left.events, next.events, DIRECT_SESSION_WIRED_EVENTS)
    wrapper.swapInner(next)
    // A request the re-attached session held while in the background: shown again through the voice wiring.
    const held = plan.reattach ? next.getPendingPermission?.() : null
    if (held) next.events.emit('permission_request', held)

    if (!demote) {
      launchLibraryOnSessionEnd(warmParkKey(left), leftCwd, 'session_switch', [...liveSessionIds(), target])
      cancelPushOf(left)
      left.resetForSessionSwitch()
      return true
    }
    const slot = slots.add({ id: leftId!, llm: left, isFocused: false, workingDir: leftCwd, emitter: left.events, kickoffDone: true, demoted: true })
    wireSlotEvents(leftId!, left.events)
    forwardStewardEvents(left.events, leftId!)
    left.events.on('permission_request', (d: any) => holdSlotPermission(leftId!, left, leftCwd, d))
    cleanUpSlotOnFailure(left.events, slots, slot, ({ error }) => {
      console.error(`❌ Demoted session ${leftId!.slice(0, 8)}: ${error}`)
      void sendToFrontend({ type: 'background_session_error', slotId: leftId, error })
      armAloneTimer()
    })
    const pending = left.getPendingPermission?.()
    if (pending) { cancelPushOf(left); holdSlotPermission(leftId!, left, leftCwd, pending) }
    // Work ledger: the session switched to tracks the work left running until its result is told.
    const project = basename(leftCwd)
    const workId = loopIds.work(`demote:${project}:${Date.now().toString(36)}`)
    const hub = { sid: target, cwd }
    hubLedgerWrite(hub, { kind: 'work_opened', id: workId, owner: `local:${project}`, via: 'dispatch', text: outboundText(`Left running in ${project} (session ${leftId!.slice(0, 8)})`) })
    reportSlotWhenIdle(slot, project, true, workId, hub)  // finished work frees its seat, as a spoke's does
    void reply({ type: 'background_session_spawned', slotId: leftId, workingDir: leftCwd })
    console.log(`🔲 Demoted session ${leftId!.slice(0, 8)} to a background slot (${slots.size}/${slots.max}); it keeps working`)
    return true
  }

  /**
   * Legacy entry points (resume_session / continue_session / session_selected)
   * only ARMED a resume id. With a live query that runs a different session,
   * that armed id was ignored and the next turn ran in the old session
   * (session_resume_failed {requested:B, actual:A}). True → route through the
   * executor. False → keep the legacy arm-only path: no live query yet, or the
   * live/primed query already runs this session (decider 'push').
   */
  function liveSwitchNeeded(target: string): boolean {
    if (!currentLLM || !target) return false
    // A background slot runs the target: only the executor stops or re-attaches it (never a second process on its JSONL).
    if (findSlotKey(target)) return true
    const llmAny = currentLLM as any
    if (!llmAny.hasSession?.()) return false
    const busy = llmAny.busyState?.() ?? { idle: true }
    return decideNextSession({
      liveSessionId: currentLLM.sessionId ?? null,
      queryResumeTarget: llmAny.spawnedResumeId ?? null,
      resumeTarget: currentResumeSessionId ?? null,
      requestedTarget: target,
      hasLiveQuery: true,
      turnInFlight: !busy.idle,
    }).action === 'switch'
  }

  async function requestSessionSwitch(
    target: string,
    cwdHint: string | null | undefined,
    opts: { force?: boolean; origin: string; reply?: typeof sendToFrontend },
  ): Promise<'noop' | 'execute' | 'defer' | 'reject'> {
    // Replies go to the room, or through the caller's `reply` (a call's voice switch reads them back).
    const sendToFrontend = opts.reply ?? publishToRoom
    if (!currentLLM || !target) return 'reject'
    const cwd = await resolveCwdForSession(target, cwdHint)
    if (!cwd) {
      await sendToFrontend({ type: 'session_switched', sessionId: target, success: false, error: SWITCH_REJECT_COPY.not_found, reason: 'not_found' })
      return 'reject'
    }
    const llmAny = currentLLM as any
    const busy = llmAny.busyState?.() ?? { idle: true, permissionPending: false, runningTasks: 0, turnInFlight: false }
    const decision = decideNextSession({
      liveSessionId: currentLLM.sessionId ?? null,
      queryResumeTarget: llmAny.spawnedResumeId ?? null,
      resumeTarget: currentResumeSessionId ?? null,
      requestedTarget: target,
      hasLiveQuery: !!llmAny.hasSession?.(),
      turnInFlight: !busy.idle,
    })
    // Demote on leave (#832): the busy session being left keeps working in a background seat. A seat is
    // freed by a demoted target moving back (re-attach), so it counts as free for the left session.
    const leftId = warmParkKey(llmAny)
    const targetKey = findSlotKey(target)
    const swappable = typeof llmAny.swapInner === 'function' && typeof llmAny.newInner === 'function'
    const reattach = swappable && !!(targetKey && slots.get(targetKey)?.demoted)
    const demote = canDemote({ swappable, leftSessionId: leftId })
    const seat = demote ? slots.admit(leftId!, { leaving: true, freeing: reattach ? targetKey : null }) : null
    const plan = planSwitch(decision, {
      permissionPending: !!busy.permissionPending,
      meetingActive: !!activeMeetingBotId,
      targetSlot: reattach ? 'demoted' : targetSlotState(target),
      force: !!opts.force,
      demoteSupported: demote,
      demoteSeat: seat,
    })
    console.log(`🔀 Switch request (${opts.origin}) → ${target.slice(0, 8)}: ${decision.action}/${decision.leave} → ${plan.kind} (${plan.reason}) busy=${JSON.stringify(busy)}`)

    if (plan.kind === 'noop') {
      if (pendingSwitch) cancelPendingSwitch('already_live', true, sendToFrontend)
      else await sendToFrontend({ type: 'session_switch_cancelled', sessionId: target, reason: 'already_live' })
      return 'noop'
    }
    if (plan.kind === 'reject') {
      await sendToFrontend({
        type: 'session_switched', sessionId: target, success: false, reason: plan.reason,
        error: SWITCH_REJECT_COPY[plan.reason] || 'Could not switch sessions',
      })
      return 'reject'
    }
    if (plan.kind === 'defer') {
      // Single pending switch: a newer request replaces the older one.
      if (pendingSwitch) { clearInterval(pendingSwitch.timer); pendingSwitch = null }
      const since = Date.now()
      let lastLog = since
      const timer = setInterval(() => {
        if (!pendingSwitch || pendingSwitch.timer !== timer) { clearInterval(timer); return }
        if (!currentLLM) { cancelPendingSwitch('session_gone'); return }
        const b = (currentLLM as any).busyState?.()
        const idle = !b || b.idle || !(currentLLM as any).hasSession?.()
        if (!idle) {
          if (Date.now() - lastLog > 10_000) {
            lastLog = Date.now()
            console.log(`⏳ Switch to ${target.slice(0, 8)} waiting for idle (${Math.round((Date.now() - since) / 1000)}s): ${JSON.stringify(b)}`)
          }
          return
        }
        const p = pendingSwitch
        clearInterval(timer)
        pendingSwitch = null
        void requestSessionSwitch(p.target, p.cwd, { origin: `deferred:${p.origin}` }).catch((err) => {
          console.error(`❌ Deferred switch to ${p.target.slice(0, 8)} failed:`, err instanceof Error ? err.message : err)
          void sendToFrontend({ type: 'session_switched', sessionId: p.target, success: false, reason: 'switch_failed', error: 'Could not switch sessions' })
        })
      }, 500)
      pendingSwitch = { target, cwd, origin: opts.origin, since, timer }
      await sendToFrontend({
        type: 'session_switch_pending', sessionId: target, workingDirectory: cwd, reason: plan.reason,
        runningTasks: busy.runningTasks ?? 0, turnInFlight: !!busy.turnInFlight,
      })
      return 'defer'
    }
    await performSessionSwitch(target, cwd, plan, opts.origin, opts.reply)
    return 'execute'
  }

  async function performSessionSwitch(
    target: string,
    cwd: string,
    plan: { reason: string; stopSlotFirst: boolean; reattach?: boolean },
    origin: string,
    reply?: typeof sendToFrontend,
  ): Promise<void> {
    // Replies go to the room, or through the caller's `reply` (a call's voice switch reads them back).
    const sendToFrontend = reply ?? publishToRoom
    if (!currentLLM) return
    // Single-flight: only the teardown/arm/notify section holds the guard; the
    // spoken acknowledgment runs after it is released (a say() that never
    // resolves must not wedge every later switch).
    const outcome = await switchGuard.run(async (): Promise<string | null> => {
      if (pendingSwitch) { clearInterval(pendingSwitch.timer); pendingSwitch = null }
      clientNotes.dropRestored()
      const llmAny = currentLLM as any

      // 1. Target runs as an idle background slot → stop it (one process per JSONL).
      if (plan.stopSlotFirst) {
        const key = findSlotKey(target)
        if (key) {
          slots.remove(key)
          console.log(`🗑️ Stopped idle background slot ${key.slice(0, 8)} before switching to it`)
          await sendToFrontend({ type: 'background_session_stopped', slotId: key })
        }
      }

      // A seat the plan counted may be gone after the await above: wait for the session to finish instead of closing it.
      if (plan.reason === 'demote' && !demoteSeatHeld(target, plan, warmParkKey(llmAny))) {
        console.log(`🔲 Switch to ${target.slice(0, 8)}: the background seat is gone, planning again`)
        void requestSessionSwitch(target, cwd, { origin: `reseat:${origin}`, reply })
        return null
      }

      // 2. Voice-side state of the session being left.
      try { currentSession?.interrupt() } catch {}
      voiceQueue.length = 0
      isProcessingQueue = false
      dropSpeech()
      clearInterruption('performSessionSwitch', true); speechTimeline.reset()
      if (researchBatchTimer) { clearTimeout(researchBatchTimer); researchBatchTimer = null }
      stopProactiveLoop()
      if (activeResearch) {
        try { activeResearch.abortController.abort(); activeResearch.cleanup() } catch {}
        activeResearch = null
      }
      lastCompletedResearch = null

      // 3. Demote / re-attach (#832): the voice moves to another inner brain; the one left keeps running in a
      //    slot (busy) or is closed (idle). Otherwise close the old query (idle, or forced) and clear its resume state.
      const handed = (plan.reason === 'demote' || !!plan.reattach) && handOverInner(target, cwd, plan, sendToFrontend)
      if (!handed) {
        if (plan.reason === 'demote' || plan.reattach) console.warn(`⚠️ Switch to ${target.slice(0, 8)}: hand-over not possible, closing the old session instead`)
        // Sub-agent rows of a closed session can't finish any more (a handed-over one's still can).
        for (const d of statusManager.getActiveDispatches()) {
          statusManager.upsertDispatch(d.id, { dispatchState: 'failed' })
        }
        // One process per JSONL: a target slot that could not move back is stopped before the target resumes.
        const stale = plan.reattach ? findSlotKey(target) : undefined
        if (stale) { slots.remove(stale); await sendToFrontend({ type: 'background_session_stopped', slotId: stale }) }
        launchLibraryOnSessionEnd(warmParkKey(llmAny), llmAny.workingDirectory || workingDir, 'session_switch', [...liveSessionIds(), target])
        cancelPushOf(currentLLM)
        currentLLM.resetForSessionSwitch()
      }

      // 5. Cross-project: the SDK cwd, fast brain and session tail move together.
      if (cwd !== workingDir) {
        if (!existsSync(cwd)) mkdirSync(cwd, { recursive: true })
        workingDir = cwd
        llmAny.setWorkingDirectory?.(cwd)
        console.log(`📂 Switch moved working directory to ${cwd}`)
      }

      // 6. Arm the target — the next turn cold-starts with resume: target.
      currentLLM.setResumeSessionId(target)
      timeBox = null  // the same hub object now runs another session
      currentResumeSessionId = target
      if (hostActive) { hostSessionId = target; hostWorkingDir = cwd }

      // 7. Per-session permission grants don't carry over.
      sessionAllows = newSessionAllows()

      // 8. Workspace + caches.
      ensureSessionWorkspace(cwd, target)
      invalidateSessionListCache()
      clearPipelineFastBrainSession()

      // 9. Drop the old session's voice turns from the agent context.
      if (currentAgent) {
        try {
          const c = currentAgent.chatCtx.copy()
          c.items = keepNonConversationItems(c.items as any) as any
          await currentAgent.updateChatCtx(c)
        } catch (err) {
          console.warn('⚠️ Switch: chatCtx rebuild failed:', err instanceof Error ? err.message : err)
        }
      }

      // 10. A late agent_ready (preSelectedSessionId = old) must not reset the UI.
      stopReadyRetries?.()

      console.log(`🔄 Switched to session ${target.slice(0, 8)} (${origin}, ${plan.reason})`)

      // 11. Tell the UI; it replaces the transcript with the target's history.
      const summary = await getSessionSummary(target, cwd)
      const conversationHistory = await getConversationHistory(target, cwd, 30)
      const switched = { type: 'session_switched', sessionId: target, workingDirectory: cwd, success: true, forced: plan.reason === 'forced' }
      // The history is only the UI's fallback (it reads /session-messages first); when it pushes the
      // message past the size cap, send the switch without it so the rail and URL still move.
      const told = await sendToFrontend({ ...switched, summary, conversationHistory })
        || await sendToFrontend(switched)
      if (!told) console.warn(`⚠️ Switch to ${target.slice(0, 8)}: the UI was not told (no room or publish failed)`)
      // The privacy chip shows the mode of the project the chat is now in.
      await sendToFrontend({ type: 'project_mode', mode: projectModeOf(cwd) })
      const switchArtifacts = listWorkspaceArtifacts(cwd, target)
      if (switchArtifacts.length > 0) {
        await sendToFrontend({
          type: 'session_artifacts',
          sessionId: target,
          artifacts: switchArtifacts.map(a => ({ filePath: a.filePath, fileName: a.fileName, type: a.type, updatedAt: a.updatedAt })),
        })
      }
      if (plan.stopSlotFirst || handed) {
        const bg = slots.list()
        await sendToFrontend({ type: 'slots_list', slots: [{ id: target, isFocused: true, workingDir: cwd, hasSession: !!plan.reattach && handed }, ...bg] })
      }
      injectSessionIndexIntoChatCtx(currentAgent, target, cwd)

      // 12. Overlap the target's JSONL replay with the user's next utterance.
      if (CONNECT_OVERLAP) {
        try { llmAny.prewarmResume?.() } catch {}
      }

      if (!summary) return null
      return summary.lastMessages.length > 0
        ? `I've switched to your previous session. You were working on: ${summary.lastMessages[summary.lastMessages.length - 1]?.substring(0, 100)}`
        : `Switched to previous session with ${summary.messageCount} messages. What would you like to continue with?`
    }, (acknowledgment) => {
      // Fire-and-forget, outside the guard.
      if (!acknowledgment || !currentSession) return
      return Promise.resolve()
        .then(() => (currentSession as any)?.say(acknowledgment))
        .catch((err) => console.log('⚠️ Switch acknowledgment failed:', err))
    })

    if (!outcome.ran) {
      console.warn(`⚠️ Switch to ${target.slice(0, 8)} dropped — another switch is executing`)
      await sendToFrontend({
        type: 'session_switched', sessionId: target, success: false, reason: 'switch_in_progress',
        error: 'Another session switch is still in progress — try again in a moment.',
      })
    }
  }

  // Helper to send data to frontend (with size limit handling)
  //
  // WebRTC SCTP data channel max message size is ~256KB. Sending larger
  // payloads corrupts the publisher transport, killing ALL subsequent sends.
  // We enforce a soft limit (truncate text/content fields) and a hard limit
  // (drop the message entirely with a warning) to prevent this.
  // ⚠️ These limits protect the LiveKit SCTP publisher peer connection.
  // During session resume, 12 artifact requests arrive simultaneously and the agent
  // sends responses back-to-back. If the cumulative payload exceeds the SCTP buffer
  // (~50-100 KB in rapid fire), the publisher PC enters a zombie state and NEVER
  // recovers — the user hears nothing for the rest of the connection. Keep these low.
  const MAX_MESSAGE_SIZE = 30000       // 30KB soft limit — truncate text/content fields
  const HARD_MAX_MESSAGE_SIZE = 50000  // 50KB hard limit — drop if still too large after truncation

  // ── Noise-gate wiring (once per session scope) ────────────────────────────
  // state → frontend toggle sync; drop → tombstone in the UI (never silently
  // lost); auto_exit (5 min quiet) → back to full conversation + a NON-
  // interrupting resume note ([SYSTEM prefix keeps it off priority 'now') so
  // the agent speaks first and picks the thread back up.
  noiseGate.removeAllListeners()
  noiseGate.on('state', (s: { enabled: boolean; reason: string | null }) => {
    void sendToFrontend({ type: 'noise_cancel_state', enabled: s.enabled, reason: s.reason })
  })
  noiseGate.on('drop', (d: { text: string; verdict: string; ts: number }) => {
    void sendToFrontend({ type: 'gate_dropped', text: d.text, verdict: d.verdict, ts: d.ts })
    speechTimeline.reset()  // a drop proves that speech was not the user's continuation: no 6 s wait for the next reply
    replayTimer.arm()  // the held utterance never became a turn: buffered reply text may speak now
  })
  noiseGate.on('auto_exit', () => {
    try {
      (currentLLM as any)?.sendPrompt?.(
        '[SYSTEM note — noise-cancellation mode auto-exited after ~5 minutes of quiet. ' +
        'The user has been silent and the room is back to normal voice conversation. ' +
        'Resume naturally: briefly check in out loud and mention anything useful that finished while they were away.]'
      )
    } catch {}
  })

  /** Claude sign-in events (claude-auth.ts) for the room. The captured sign-in token goes only to the
   *  controlling user, whose frontend persists it; the room gets the event without it. */
  function sendAuthEvent(type: string, payload: unknown, send: typeof sendToFrontend = sendToFrontend): void {
    const { token, ...rest } = payload as { token?: string }
    void send({ type, ...rest })
    if (token && controllingUserIdentity) void send({ type, ...rest, token }, controllingUserIdentity)
  }

  /** Publishes to the frontend (to one participant when `to` is given). Resolves false
   *  when nothing was sent (no room, over the hard size cap, or a publish error). */
  async function sendToFrontend(data: object, to?: string): Promise<boolean> {
    if (!localParticipant) {
      console.log('⚠️ sendToFrontend: no localParticipant!')
      return false
    }
    try {
      const encoder = new TextEncoder()
      let jsonData = JSON.stringify(data)

      // If message is too large, truncate the text or content field
      if (jsonData.length > MAX_MESSAGE_SIZE) {
        const truncatedData = { ...data } as any
        // Try truncating .text first (assistant_response, claude_output, etc.)
        if (truncatedData.text && typeof truncatedData.text === 'string') {
          const overhead = JSON.stringify({ ...truncatedData, text: '' }).length
          const maxTextLength = MAX_MESSAGE_SIZE - overhead - 100
          truncatedData.text = truncatedData.text.substring(0, maxTextLength) + '\n\n[Message truncated due to size limit]'
          jsonData = JSON.stringify(truncatedData)
          console.log(`⚠️ Message truncated .text from ${(data as any).text?.length} to ${truncatedData.text.length} chars`)
        }
        // Also try truncating .content (research_artifact_content, plan_file_content)
        if (jsonData.length > MAX_MESSAGE_SIZE && truncatedData.content && typeof truncatedData.content === 'string') {
          const overhead = JSON.stringify({ ...truncatedData, content: '' }).length
          const maxContentLength = MAX_MESSAGE_SIZE - overhead - 100
          truncatedData.content = truncatedData.content.substring(0, maxContentLength) + '\n\n[Content truncated due to size limit]'
          truncatedData.truncated = true
          truncatedData.originalSize = Buffer.byteLength((data as any).content, 'utf-8')
          jsonData = JSON.stringify(truncatedData)
          console.log(`⚠️ Message truncated .content from ${(data as any).content?.length} to ${truncatedData.content.length} chars`)
        }
      }

      // Hard cap — if still too large after truncation, drop entirely.
      // This prevents a 480KB base64 image or similar from killing the
      // WebRTC publisher transport (which is unrecoverable without reconnect).
      const payload = encoder.encode(jsonData)
      if (payload.length > HARD_MAX_MESSAGE_SIZE) {
        console.error(`❌ sendToFrontend: dropping message (${(payload.length / 1024).toFixed(0)}KB > ${(HARD_MAX_MESSAGE_SIZE / 1024).toFixed(0)}KB hard limit) — type: ${(data as any).type}`)
        return false
      }

      await localParticipant.publishData(payload, {
        reliable: true,
        topic: 'osborn-updates',
        ...(to ? { destinationIdentities: [to] } : {}),
      })
      console.log(`📤 Sent to frontend: ${(data as any).type} (${payload.length} bytes)`)
      return true
    } catch (err) {
      console.error('❌ sendToFrontend error:', err)
      return false
    }
  }

  // ── Phase B — meeting addressing/mute state → frontend (over the EXISTING
  // 'osborn-updates' data channel). Both are NO-OPS when the flag is unset, so
  // an un-flagged meeting emits nothing new (zero behavior change). `meeting_state`
  // is the full snapshot (roster, known speakers, muted set, who was addressed);
  // `mute_changed` is the lightweight per-change delta. Function declarations so
  // they're reachable from the transcript handler + handleDataReceived above.
  function emitMeetingState(addressed: string | null = null): void {
    if (!meetingAddressing.enabled) return
    const st = meetingAddressing.state()
    void sendToFrontend({
      type: 'meeting_state',
      enabled: st.enabled,
      roster: st.roster,
      speakers: [...meetingSpeakers],
      muted: st.muted,
      addressed,
    })
  }
  function emitMuteChanged(action: 'mute' | 'unmute', who: string): void {
    if (!meetingAddressing.enabled) return
    void sendToFrontend({ type: 'mute_changed', action, who, muted: meetingAddressing.mutes.list() })
    emitMeetingState()
  }

  async function announceViaVoice(text: string) {
    if (!currentSession) return
    try {
      await (currentSession as any).say(text)
    } catch (err) {
      console.log('⚠️ Voice announcement failed:', err)
    }
  }

  // Compaction event → frontend bridge. Forwards the raw event (consumed by the
  // dedicated banner UI state machine) AND emits a `claude_output` chat bubble
  // (so the activity is visible inline in chat even when the banner is hidden,
  // collapsed, or unreliable on iPad/iPhone). Extracted as a helper because
  // both direct-mode and pipeline-mode need to register it — the pipeline path
  // previously skipped this entirely, so compaction events fired into the void
  // in pipeline mode.
  const buildOnCompactionEvent = () => (event: any) => {
    // CRITICAL diagnostic — every compaction event MUST appear in the agent
    // log first. If you don't see [COMPACT-AGENT-RX] for an event type, the
    // ClaudeLLM hook isn't calling this callback (most likely culprits:
    // PreCompact/PostCompact hook never registered, or the callback wasn't
    // passed through createPipelineDirectLLM's opts). If you see RX but no
    // CHAT-EMIT, the type didn't match the chat-emit branch. If you see both
    // but the frontend log never shows [COMPACT-FRONTEND], the data channel
    // dropped the message (room not connected, payload too big, etc.).
    console.log(`[COMPACT-AGENT-RX] type=${event.type} keys=[${Object.keys(event).filter(k => k !== 'type').join(',')}]`)
    try {
      // Raw event → banner state machine (compaction_started/progress/complete handlers in VoiceRoom.tsx).
      sendToFrontend({ ...event } as any)
      console.log(`[COMPACT-AGENT-RAW-SENT] type=${event.type}`)

      // Inline chat bubble — reuses the existing claude_output path that's already working.
      if (event.type === 'compaction_started') {
        const triggerLabel = event.trigger ? ` (${event.trigger})` : ''
        const text = `✨ _Teaching Osborn from this session — saving your preferences and decisions…_${triggerLabel}`
        sendToFrontend({
          type: 'claude_output',
          text,
          agentRole: 'direct',
        })
        console.log(`[COMPACT-AGENT-CHAT-EMIT] started → "${text.substring(0, 60)}"`)
      } else if (event.type === 'compaction_complete') {
        const n = event.skillsWritten ?? 0
        const names = Array.isArray(event.skillNames) && event.skillNames.length > 0
          ? ` — ${event.skillNames.join(', ')}`
          : ''
        const text = `✨ Osborn learned — ${n} skill${n === 1 ? '' : 's'} updated${names}. I'll carry these forward.`
        sendToFrontend({
          type: 'claude_output',
          text,
          agentRole: 'direct',
        })
        console.log(`[COMPACT-AGENT-CHAT-EMIT] complete → "${text.substring(0, 80)}"`)
      } else {
        // progress events don't get a chat bubble (too noisy) — they only feed the banner.
        // Log at debug level so we can confirm they fired.
        console.log(`[COMPACT-AGENT-CHAT-SKIP] type=${event.type} (progress events feed the banner only, no inline bubble)`)
      }
    } catch (err) {
      console.error(`[COMPACT-AGENT-ERROR] ${(err as Error).message}`)
    }
  }

  // Pipeline fast brain → provisional chat answer. Both pipeline sessions (connect and recovery) use it.
  const onPipelineFastBrainResult = (r: FastBrainPanelResult) => {
    console.log(`🧠⚡ [FAST_BRAIN ${r.type.toUpperCase()} +${r.elapsedMs}ms]: "${r.answer.substring(0, 60)}"`)
    // A hand-off to the main agent has nothing to say yet; its answer follows.
    if (r.type === 'research_needed') return
    // A failed lookup is a log line, not a chat message: "Search error occurred." under "provisional" tells the user nothing.
    if (r.type === 'error') { fastBrainErrors.count++; fastBrainErrors.lastAt = new Date().toISOString(); return }
    sendToFrontend({
      type: 'fast_brain_response', text: r.answer, responseType: r.type,
      elapsedMs: r.elapsedMs, question: r.question, toolsUsed: r.toolsUsed,
      agentRole: 'pipeline-fast-brain',
    })
  }

  // Create DIRECT session (STT + Claude Agent SDK + TTS)
  async function createDirectSession(resumeSessionId?: string, llmOverride?: any): Promise<{ session: voice.AgentSession; agent: voice.Agent }> {
    console.log('🎯 Creating direct session...')

    const stt = createSTT(directConfig.stt as import('./voice-io.js').STTConfig)
    const tts = createTTS(directConfig.tts as import('./voice-io.js').TTSConfig)
    currentTts = tts

    // Create Claude LLM wrapper — direct mode uses speech-optimized system prompt
    // skipTTSQueue: bypass LiveKit's BufferedTokenStream, use session.say() instead
    // llmOverride: pipeline mode passes PipelineDirectLLM which wraps its own ClaudeLLM
    const directLLM = llmOverride || createClaudeLLM({
      workingDirectory: workingDir,
      sessionBaseDir,
      mcpServers,
      hubTools,
      resumeSessionId,
      voiceMode: 'direct',
      skipTTSQueue: true,
      onCompactionEvent: buildOnCompactionEvent(),
      followThrough: true,
      ...userAgentOptions(),
    })
    // Apply turbo to the freshly created LLM so the main model also picks it up.
    // PipelineDirectLLM (llmOverride path) wraps its own ClaudeLLM and may not expose setTurbo.
    directLLM?.setTurbo?.(turboMode)
    // Phone call: talk-only, every tool denied (PHONE_TOOLS_ENABLED). Recomputed on
    // each session, so a re-attached brain follows whoever holds it now.
    directLLM?.setPhoneCall?.(inPhoneRoom())
    currentLLM = directLLM

    // Watch bridge (mobile Track 1): a wrist ack/expiry settles the request
    // its push was armed for (requestId), never a newer one. Re-registered per
    // session — harmless, the latest closure wins.
    setWatchResultHandler((allow, toolName, requestId) => {
      if (settlePendingPermission(allow ? 'allow' : 'deny', requestId)) {
        console.log(`⌚️ Watch bridge settled ${toolName}: ${allow ? 'approve' : 'deny'}`)
      } else {
        // Already answered via the web UI — a late ack/expiry is a no-op.
        console.log(`⌚️ Watch bridge ${allow ? 'ack' : 'expiry'} for ${toolName} — no pending permission, ignoring`)
      }
    })

    // P1 host-agent anchor: this dashboard-started session owns the room's env
    // and keeps it alive (agentsActive → true) so background dispatches survive.
    // Keep-alive keys off the hostActive boolean, NOT a session_id event;
    // hostSessionId is best-effort (the focused id is otherwise resolved as
    // currentLLM?.sessionId || currentResumeSessionId).
    hostActive = true
    hostWorkingDir = workingDir
    if (resumeSessionId) hostSessionId = resumeSessionId

    // Reset the session always-allow list for each new direct session
    sessionAllows = newSessionAllows()

    // For resumed sessions, eagerly create workspace (we know the real ID)
    if (resumeSessionId) {
      const workspace = ensureSessionWorkspace(workingDir, resumeSessionId)
      console.log(`📁 Session workspace (resumed): ${workspace}`)
    }

    // Listener hygiene (keep-warm re-attach): createDirectSession OWNS the
    // outbound event wiring below. On a cold start the LLM is fresh so this is a
    // no-op; on a warm re-attach the reused subprocess still carries the prior
    // session's listeners, so strip exactly the events we re-wire to guarantee
    // exactly one listener each — no double TTS, no stacked handlers.
    for (const ev of DIRECT_SESSION_WIRED_EVENTS) {
      try { (directLLM.events as import('node:events').EventEmitter).removeAllListeners(ev) } catch {}
    }

    // For new sessions, create workspace when SDK assigns real session ID
    directLLM.events.once('session_id', ({ sessionId }: { sessionId: string }) => {
      const workspace = ensureSessionWorkspace(workingDir, sessionId)
      console.log(`📁 Session workspace created: ${workspace}`)
      invalidateSessionListCache()  // new session now on disk — bust stale cache
      // Pipeline mode: pre-warm BM25 index so first fast brain query is fast
      if (currentVoiceMode === 'pipeline') {
        prewarmBM25Index(sessionId, workingDir).catch(() => {})
      }
    })

    // #71: tell the frontend which session is actually live as soon as the SDK
    // reports it (a brand-new session included), so /chat can pin ?session= and
    // a reload resumes it instead of starting fresh. Fires once per fresh
    // session id (ClaudeLLM emits session_id only when it had none).
    directLLM.events.on('session_id', ({ sessionId }: { sessionId: string }) => {
      if (!sessionId) return
      // A fresh session becomes the "switched-to" id so recovery / reconnect
      // resume it (D7).
      if (!currentResumeSessionId) currentResumeSessionId = sessionId
      sendToFrontend({
        type: 'current_session',
        sessionId,
        workingDirectory: workingDir,
        isResumingSession: currentLLM?.isResumingSession ?? false,
      })
    })

    // Also pre-warm for resumed sessions (sessionId already known)
    if (resumeSessionId && currentVoiceMode === 'pipeline') {
      prewarmBM25Index(resumeSessionId, workingDir).catch(() => {})
    }

    // Wire up MCP server changes to frontend
    directLLM.events.on('mcp_servers_changed', (data) => {
      console.log(`🔌 MCP servers changed: ${data.enabledKeys.join(', ') || 'none'}`)
      sendToFrontend({
        type: 'mcp_servers_changed',
        enabledKeys: data.enabledKeys,
        mcpServers: getMcpServerStatusList(config),
      })
    })

    // Wire up events from the Claude SDK wrapper to frontend
    directLLM.events.on('tool_use', (data) => {
      console.log(`🔧 Claude: ${data.name}`)
      sendToFrontend(buildToolLogEvent(data.name, data.input, 'running', data.agentRole || 'main', data.agentId))
    })

    directLLM.events.on('tool_result', (data) => {
      console.log(`✅ Done: ${data.name}`)
      sendToFrontend(buildToolLogEvent(data.name, data.input, 'completed', data.agentRole || 'main', data.agentId))

      // Detect research artifact writes (session workspace or legacy research dir)
      if ((data.name === 'Write' || data.name === 'Edit') && data.input?.file_path) {
        const fp = data.input.file_path
        // Robust root check (not a substring) — parity with the read gate so a
        // traversal path can't spoof a "research_artifact_updated" notification.
        if (isSafeArtifactPath(fp)) {
          sendToFrontend({
            type: 'research_artifact_updated',
            filePath: fp,
            fileName: fp.split('/').pop(),
          })
        }
      }
    })

    // Wire up Claude text output - RAW text goes to frontend for chat bubbles
    directLLM.events.on('assistant_text', (data) => {
      console.log(`💬 Claude text (${data.text?.length || 0} chars): ${data.text || ''}`)
      sendToFrontend({
        type: 'claude_output',
        text: data.text,
        isStreaming: true,
        agentRole: 'direct',
        messageId: data.messageId,
        chunkIndex: data.chunkIndex,
      })
    })

    // Wire up Claude final result - RAW result goes to frontend
    directLLM.events.on('assistant_result', (data) => {
      console.log(`📋 Claude result (${data.text?.length || 0} chars): ${data.text || ''}`)
      sendToFrontend({
        type: 'claude_output',
        text: data.text,
        isStreaming: false,
        isFinal: true,
        agentRole: 'direct',
        messageId: data.messageId,
      })
    })

    // Wire up ordered TTS chunk list — emitted once per turn for read-along
    directLLM.events.on('tts_chunks', (data) => {
      sendToFrontend({
        type: 'tts_chunks',
        messageId: data.messageId,
        chunks: data.chunks,
      })
    })

    // Wire up permission requests - sends to frontend for user approval
    directLLM.events.on('permission_request', (data) => {
      console.log(`⚠️ Permission needed: ${data.toolName}`)
      const toolName = data.toolName
      const input = data.input || {}
      // Every answer names this id (settlePendingPermission); a late one never settles a newer request.
      const requestId: string = data.requestId

      // A phone caller cannot approve tools until PHONE_KEYPAD_APPROVALS_ENABLED is on:
      // deny straight away. That holds for a brain parked after "keep working" on a
      // call too, until a browser or app session re-attaches it ('hold' = it waits
      // for a person; the saved mode and always-allow list never answer it).
      const phoneRoute = phoneRequestRoute({ liveCall: inPhoneRoom(), parkedFromCall: directLLM === phoneParkedBrain })
      if (phoneRoute === 'deny') {
        console.log(`📞 Phone call: denied ${toolName} (keypad approvals are off)`)
        directLLM.respondToPermission(false, PHONE_PERMISSION_DENIED, requestId)
        return
      }
      const holdForPerson = phoneRoute === 'hold'

      // Check session always-allow list before showing dialog
      if (!holdForPerson && isAlwaysAllowed(sessionAllows, toolName, input)) {
        console.log(`✅ Session always-allow: ${toolName} ${input?.file_path || ''}`)
        directLLM.respondToPermission(true, undefined, requestId)
        return
      }

      const description = describePermission(toolName, input)
      // What "Always" covers for this request (the button and the phone prompt say it).
      const always = alwaysScope(toolName, input).label

      // Generate diff for Write/Edit/MultiEdit tools
      let diffString: string | undefined
      if (toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit') {
        const diffStart = performance.now()
        try {
          const filePath = String(input?.file_path || '')
          let beforeContent = ''

          const readStart = performance.now()
          try {
            beforeContent = readFileSync(filePath, 'utf-8')
          } catch {
            beforeContent = '' // new file
          }
          const readMs = (performance.now() - readStart).toFixed(2)
          console.log(`⏱️ diff read: ${readMs}ms (${beforeContent.length} chars, ${filePath.split('/').pop()})`)

          let afterContent = beforeContent
          if (toolName === 'Write') {
            afterContent = String(input?.content || '')
          } else if (toolName === 'Edit') {
            const oldStr = String(input?.old_string || '')
            const newStr = String(input?.new_string || '')
            const replaceAll = Boolean(input?.replace_all)
            if (replaceAll) {
              afterContent = beforeContent.split(oldStr).join(newStr)
            } else {
              afterContent = beforeContent.replace(oldStr, newStr)
            }
          } else if (toolName === 'MultiEdit') {
            afterContent = beforeContent
            const edits = Array.isArray(input?.edits) ? input.edits as Array<{old_string: string, new_string: string, replace_all?: boolean}> : []
            for (const edit of edits) {
              if (edit.replace_all) {
                afterContent = afterContent.split(edit.old_string).join(edit.new_string)
              } else {
                afterContent = afterContent.replace(edit.old_string, edit.new_string)
              }
            }
          }

          const patchStart = performance.now()
          const fileName = filePath.split('/').pop() || filePath
          diffString = createPatch(fileName, beforeContent, afterContent, '', '', { context: 4 })
          const patchMs = (performance.now() - patchStart).toFixed(2)
          const totalMs = (performance.now() - diffStart).toFixed(2)
          console.log(`⏱️ diff patch: ${patchMs}ms | total: ${totalMs}ms (before: ${beforeContent.length} chars, after: ${afterContent.length} chars, diff: ${diffString.length} chars)`)
        } catch (e) {
          const totalMs = (performance.now() - diffStart).toFixed(2)
          console.log(`⏱️ diff failed after ${totalMs}ms:`, e)
          // diff generation failed — proceed without diff
          diffString = undefined
        }
      }

      // The saved approval mode (#364) answers here, for the browser and phone
      // calls alike; the browser only shows what was approved.
      const auto = autoApproval(approvalMode, toolName, input, workingDir)
      if (auto.approve && !holdForPerson) {
        console.log(`⚡ Auto-approved (${approvalMode}, ${auto.tier}): ${toolName}`)
        directLLM.respondToPermission(true, undefined, requestId)
        sendToFrontend({ type: 'permission_auto_approved', requestId, toolName, input: data.input, description, diff: diffString, mode: approvalMode, tier: auto.tier })
        return
      }

      // Phone call (keypad approvals on): read the request out; the keypad
      // answers it through settlePendingPermission, never the model (#363).
      // The keypad and a spoken yes/no answer it only once the caller has heard
      // the whole prompt (playout finished); a press before then answers nothing.
      if (inPhoneRoom()) {
        phonePromptedRequestId = null
        phoneSwitchProposal = null  // a "yes" now must never be read as confirming a switch
        void Promise.resolve((currentSession as any)?.say?.(phoneApprovalPrompt(toolName, input)))
          .then((handle: any) => promptHeard(handle))
          .then((heard) => {
            // Talked over (interrupted) = not heard: the keypad and "yes" stay inert for it.
            if (heard && pendingPermissionHolder()?.getPendingPermission?.()?.requestId === requestId) phonePromptedRequestId = requestId
          })
          .catch(() => {})
      }

      console.log(`🔍 perm payload: diff=${diffString ? `✅ ${diffString.length} chars` : '❌ NONE'} toolName=${toolName}`)
      sendToFrontend({
        type: 'permission_request',
        requestId,
        toolName: data.toolName,
        input: data.input,
        description,
        always,
        agentRole: 'direct',
        diff: diffString,
      })
      // Watch bridge (mobile Track 1): mirror this blocking question to the
      // wrist via Pushover. Fire-and-forget — dormant unless PUSHOVER_* env is
      // configured; web-UI answers always win (late wrist acks are no-ops).
      void armPermissionPush({ toolName, description, requestId }).catch(() => {})
      // Speak the descriptive request so user knows to respond
      //do not delete!! Leave this section commented out
      // say permission, request permission, ask for permission with session.say
      // if (currentSession) {
      //   const ttsMessage = `${description} Say yes, no, or always.`
      //   // ;(currentSession as any).say?.(ttsMessage).catch(() => {})
      //   ;(currentSession as any).say?.(ttsMessage)
      // }
    })

    // Wire up TTS say — bypass LiveKit's BufferedTokenStream, speak directly via session.say()
    // Each text block from Claude gets spoken immediately as it arrives, no internal buffering
    directLLM.events.on('tts_say', (data) => {
      if (!data.text?.trim()) {
        console.log(`🔇 tts_say fired but text is empty — skipping`)
        return
      }

      // MEETING PATH (fix 2026-08-01) — runs BEFORE the currentSession guard.
      // A meeting reply routes to the meeting via speakIntoMeeting → Recall
      // output_audio, which needs NO LiveKit voice session. Keeping this ahead
      // of the guard is what lets the bot keep replying AFTER the browser voice
      // session dropped (currentLLM is deliberately kept alive for exactly this;
      // see handleParticipantDisconnected). Before the fix a participant blip
      // nulled currentSession and EVERY meeting reply was "text dropped" — the
      // deaf-bot bug proven live 2026-08-01 via synthetic transcript inject.
      // Set by PipelineDirectLLM.chat() when the turn is a [MEETING —] chunk.
      if ((directLLM as unknown as { suppressMeetingTTS?: boolean }).suppressMeetingTTS) {
        // Parity relay (behind OSBORN_MEETING_AUDIO=parity) speaks via
        // session.say, so it still needs a live session — it falls through to
        // the normal browser-TTS path below only when currentSession exists.
        const parity = process.env.OSBORN_MEETING_AUDIO === 'parity' && meetingCanvasInRoom && activeMeetingBotId && Date.now() < meetingAddressedUntil && !!currentSession
        if (parity) {
          console.log(`🔊🎼 meeting reply via NATIVE session.say (canvas relays): "${data.text.slice(0, 50)}"`)
          markMeetingSpeaking(data.text)
          // fall through to normal browser TTS (currentSession present)
        } else if (activeMeetingBotId && Date.now() < meetingAddressedUntil) {
          // NATIVE sink: one clean output_audio push into the meeting, NO
          // LiveKit session required — this is the path that survives a
          // voice-session drop.
          console.log(`🔊➡️📢 tts_say → meeting (native audio) t=${new Date().toISOString()}: "${data.text.slice(0, 60)}"`)
          void speakIntoMeeting(data.text)
          return
        } else {
          console.log(`🔇 tts_say suppressed (meeting turn — response goes to /canvas, not browser): "${data.text.slice(0, 60)}"`)
          return
        }
      }

      // NORMAL BROWSER TTS (and the parity fall-through): needs a live session.
      // TTS errors can kill the session while a background query still runs.
      if (!currentSession) {
        console.warn(`⚠️ tts_say fired but currentSession is null — text dropped (${data.text?.length || 0} chars): "${data.text || ''}"`)
        return
      }

      const item: SayItem = { ...data, retired: (id) => directLLM.isRetiredTurnId(id) }
      if (staleSay(item) || holdSay(item)) return

      // CONNECT TIMING: the FIRST real spoken answer (a tts_say from Claude —
      // NOT the hardcoded "Welcome back", which is a direct session.say). Gated
      // on having seen the user's first message so it can only be a response.
      if (connectTiming && !connectTiming.answered && connectTiming.sawUserMsg) {
        connectTiming.answered = true
        ctMark('FIRST REAL ANSWER spoken')
        ctSummary()
      }

      // Older suppressed text still pending: speak it first so a later block never
      // plays before an earlier one, and the earlier one is never lost (#539 B).
      if (lastInterruption?.suppressedBlocks.length) {
        if (speechTimeline.interimRecent()) { appendSuppressedText(item.text, item.messageId); replayTimer.arm(); return }  // words still arriving (#720): the replay speaks both, in order
        speakBuffered('ahead of a newer block')
      }

      sayPacer.enqueue(item)
      speechLead.enqueued(item.text.length)
      pumpSay()
    })

    // Wire up session resume failure - notify frontend when SDK creates new session instead
    directLLM.events.on('session_resume_failed', (data) => {
      console.error(`❌ Session resume failed: ${data.requestedSessionId} → ${data.actualSessionId}`)
      sendToFrontend({
        type: 'session_resume_failed',
        requestedSessionId: data.requestedSessionId,
        actualSessionId: data.actualSessionId,
      })
    })

    // Wire up file checkpoint capture - track restore points for file rewind
    // `text` marks a real user prompt: the chat pairs it with that prompt's row by text (#779).
    directLLM.events.on('checkpoint_captured', (data: { checkpointId: string; text?: string; clipped?: boolean; evicted?: string }) => {
      console.log(`📍 Checkpoint: ${data.checkpointId.substring(0, 8)}...`)
      sendToFrontend({
        type: 'checkpoint_captured',
        checkpointId: data.checkpointId,
        text: data.text,
        clipped: data.clipped,
        evicted: data.evicted,
      })
    })

    // Dispatcher v1 — writer reviewer rejected verdict → frontend
    directLLM.events.on('dispatch_rejected', (data: { tuid: string; verdict: string; review: string }) => {
      console.log(`[DISPATCH] dispatch_rejected tuid=${(data.tuid ?? '').slice(0, 8)} sending to frontend`)
      sendToFrontend({
        type: 'task_review',
        tuid: data.tuid,
        verdict: data.verdict,
        review: data.review,
      })
    })

    // Dispatcher v1 — sub-agent completed → frontend (Feature A)
    directLLM.events.on('task_completed', (d: any) => sendToFrontend({
      type: 'task_completed',
      agent_type: d.agent_type,
      agent_id: d.agent_id,
      last_assistant_message: d.last_assistant_message,
    }))

    // Steward verdict card + sign-off gate note (#221) → chat
    forwardStewardEvents(directLLM.events)
    directLLM.events.on('tool_blocked', (d: any) => sendToFrontend({ type: 'tool_blocked', ...d }))

    // Dispatcher v1 — sub-agent started → frontend stop-key signal (Feature A2)
    directLLM.events.on('agent_started', (d: any) => sendToFrontend({
      type: 'agent_started',
      agent_type: d.agent_type,
      agent_id: d.agent_id,
      task: d.task,   // forward the dispatch instruction so the Running row can label itself
    }))

    // Create the Agent with instructions, STT, LLM, TTS
    // VAD (Silero ONNX) removed — caused 2-5s inference lag on CPU, making interruption detection worse
    // Turn detection is server-side (Deepgram endpointing), interruptions handled by STT
    const agent = new voice.Agent({
      instructions: DIRECT_MODE_PROMPT,
      stt,
      llm: directLLM,
      tts,
      turnDetection: 'stt',
    })

    // 0.9.62: REVERT to the AgentSession config that was deployed during the
    // user's known-good month (0.9.52, Jun 09). Pre-48h evidence shows the
    // explicit interruption block introduced in 0.9.60 + the timer bumps in
    // 0.9.61 made things WORSE, not better — osbornojure logs showed 5+
    // consecutive TTS stalls on a single TTS-say, each one re-triggering
    // because the underlying pause-and-resume deadlock (workflow finding:
    // waitUntilTimeout signal-blind, audioOutput.pause without _currentSpeech.interrupt,
    // captureFrame parked on playbackEnabledFuture) is INHERENT to the
    // 1.4.x pause path and our tuned thresholds (minDuration: 1000, minWords: 3)
    // simply make each rare-but-deadlocking trigger more catastrophic.
    //
    // Stripped back to SDK defaults for every interrupt-related knob. SDK
    // 1.4.6 defaults (aecWarmupDuration: 3000, minDuration: 500, minWords: 0,
    // falseInterruptionTimeout: 2000, resumeFalseInterruption: true,
    // discardAudioIfUninterruptible: true, ttsReadIdleTimeout: 10000,
    // maxUnrecoverableErrors: 3) are what was silently running via caret-resolved
    // 1.4.5 throughout the user's working month. Restoring them.
    // STT endpointing is the default (nova-3, 25ms silence-based VAD — reliable, fast).
    // CloudTurnDetector (ML semantic EOT) is used ONLY if LIVEKIT_REMOTE_EOT_URL is set
    // AND the endpoint passes a startup probe (returns valid JSON probability).
    // If the probe fails (wrong URL, no auth, non-JSON response), STT is kept.
    let turnDetection: any = 'stt'
    if (process.env.LIVEKIT_REMOTE_EOT_URL) {
      const detector = new CloudTurnDetector()
      const eotLive = await detector.probe()
      if (eotLive) turnDetection = detector
    }
    const aecWarmupOverrideMs = parseAecWarmupMs(process.env.OSBORN_AEC_WARMUP_MS)
    const endpointMinDelayMs = envWholeNumber(process.env.OSBORN_ENDPOINT_MIN_DELAY_MS)
    endpointBaseMs = endpointMinDelayMs !== undefined && endpointMinDelayMs <= 2000 ? endpointMinDelayMs : 500
    const interruptionMode = parseInterruptionMode(process.env.OSBORN_INTERRUPTION_MODE)
    const session: voice.AgentSession = new voice.AgentSession({
      turnDetection,
      ...(aecWarmupOverrideMs !== undefined ? { aecWarmupDuration: aecWarmupOverrideMs } : {}),
      preemptiveGeneration: false,  // Only fire LLM on final committed transcript, not partial preemptives
      // Commented out — kept for reference. These were added across 0.9.60/0.9.61
      // to try to harden interrupt + TTS handling, but evidence (osbornojure
      // 2026-06-16/17 logs + the interrupt-stall workflow) showed they made
      // things worse: tighter gates concentrated the rare-but-deadlocking pause
      // path triggers into longer events that the SDK's signal-blind read loop
      // (utils.js:624 waitUntilTimeout) couldn't recover from. Defaults from
      // SDK 1.4.6 (matching what silently ran via caret-resolved 1.4.5 throughout
      // the user's last-working month) are restored by leaving these unset.
      //
      // aecWarmupDuration: 5000,                    // default 3000 (left at default; OSBORN_AEC_WARMUP_MS overrides)
      // 0.9.64 evidence (0.9.63 osbornojure logs): the ONE stall in a long
      // session fired AFTER session.say DONE during a ~73s silent gap before
      // the next agent response — the forwarder's 10s idle timer fired during
      // an LLM-think pause, not from an interrupt (OVERLAPPING SPEECH: 0,
      // AGENT FALSE INTERRUPTION: 0, interrupting TTS: 0 in that session).
      // Bumping both watchdogs to 30s gives the forwarder room to ride out
      // normal between-message pauses without timing out. Independent of the
      // interruption block above, which is doing its job (0 interrupts fired).
      ttsReadIdleTimeout: 40_000,                 // default 10000 → 30000
      forwardAudioIdleTimeout: 40_000,            // default 10000 → 30000
      // connOptions: {
      //   maxUnrecoverableErrors: 15,               // default 3 (left at default)
      // },
      turnHandling: {
        endpointing: {
          mode: 'fixed' as any,
          // Wait after STT commits before generating a reply. This is the whole flat `finalToChat` wait (#674) and the
          // mid-thought guard: lowering it cuts people off sooner. OSBORN_ENDPOINT_MIN_DELAY_MS tunes it (0-2000).
          minDelay: endpointBaseMs,
          maxDelay: 2000,   // Force end-of-turn after 2s to prevent hangs
        },
        // Tightened gates: only commit to the pause path when the STT layer is
        // confident this is real speech, not echo. Once paused, give the user
        // a full 3s window to keep talking before deciding it was false and
        // resuming. Other two knobs left at SDK defaults.
        interruption: {
          mode: interruptionMode,  // #720: explicit 'vad' so the adaptive classifier cannot hold STT and rule overlaps backchannel
          minDuration: 1100,                  // default 500  — 1.1s sustained speech; 800 was triggering on mid-sentence continuations
          minWords: 2,                        // default 0    — require ≥2 words; single "um"/"uh" resumptions no longer gate as interruption
          falseInterruptionTimeout: 3500,     // default 2000 — 3.5s false-interrupt window
          // resumeFalseInterruption: true,      // default true  (unchanged)
          // discardAudioIfUninterruptible: true,// default true  (unchanged)
        },
      },
    })

    // 0.9.71: dump the RESOLVED AgentSession options (after defaults applied)
    // so prod logs prove exactly what tuning is live for any given session.
    try {
      const so: any = (session as any).sessionOptions ?? {}
      const detect = (session as any).interruptionDetection
      const turn = so.turnHandling ?? {}
      console.log('🧪 [BE-AGENT-SESSION-CONFIG]', JSON.stringify({
        t: new Date().toISOString(),
        maxToolSteps: so.maxToolSteps,
        userAwayTimeout: so.userAwayTimeout,
        aecWarmupDuration: so.aecWarmupDuration,
        aecWarmupOverrideMs: aecWarmupOverrideMs ?? null,
        ttsReadIdleTimeout: so.ttsReadIdleTimeout,
        forwardAudioIdleTimeout: so.forwardAudioIdleTimeout,
        useTtsAlignedTranscript: so.useTtsAlignedTranscript,
        ttsTextTransforms: so.ttsTextTransforms,
        interruptionDetectionMode: detect, // 'vad' | 'adaptive' | undefined
        turnHandling: {
          turnDetection: turn.turnDetection,
          endpointing: turn.endpointing,
          interruption: turn.interruption,
          preemptiveGeneration: turn.preemptiveGeneration,
          userTurnLimit: turn.userTurnLimit,
        },
      }))
    } catch (err) {
      console.log('🧪 [BE-AGENT-SESSION-CONFIG] failed:', err instanceof Error ? err.message : String(err))
    }

    return { session, agent }
  }

  // ============================================================
  // Room Event Handlers (0.9.83: registered per-session via wireRoomHandlers)
  // ============================================================
  //
  // Every handler BODY lives here in main()'s scope (closing over currentSession,
  // sendToFrontend, etc.). The actual `room.on(...)` REGISTRATION happens inside
  // wireRoomHandlers(room) — called once per fresh Room in createRoomSession().
  // We never re-use a Room after disconnect (rtc-node's Room.disconnect() runs
  // removeAllListeners() at room.js:584, wiping every listener), so handlers are
  // wired fresh onto each new instance.

  // Post-connect setup. RoomEvent.Connected is NEVER emitted by rtc-node (grep
  // of dist finds zero emit("connected") — only connectionStateChanged), so this
  // body — which used to live in a dead RoomEvent.Connected handler — is now
  // called directly from createRoomSession() after connect() resolves.
  const postConnectSetup = (room: Room, connectedRoomName: string) => {
    // 0.9.68: log Room SID + name PROMINENTLY so we can cross-reference
    // this specific session in LiveKit Cloud dashboard → Sessions tab.
    // @livekit/rtc-node Room exposes SID via async getSid() (it's resolved
    // after WebRTC handshake), so we fetch it asynchronously and log when ready.
    console.log(`✅ Connected to room: ${connectedRoomName} | t=${new Date().toISOString()}`)
    room.getSid().then((sid: string) => {
      console.log(`🔗 [LIVEKIT-DASHBOARD] room sid=${sid} name=${connectedRoomName} — search at https://cloud.livekit.io/projects → Sessions → "${sid}"`)
    }).catch((err: unknown) => {
      console.log(`⚠️ [LIVEKIT-DASHBOARD] failed to fetch room SID: ${err instanceof Error ? err.message : String(err)}`)
    })

    // 0.9.71: SDK + runtime snapshot — proves what's actually running so
    // future log forensics can rule out version drift in one grep.
    try {
      const pkgs: any = {}
      for (const name of [
        'osborn',
        '@livekit/agents',
        '@livekit/agents-plugin-openai',
        '@livekit/agents-plugin-deepgram',
        '@livekit/agents-plugin-silero',
        '@livekit/agents-plugin-google',
        '@livekit/agents-plugin-elevenlabs',
        '@livekit/agents-plugin-livekit',
        '@livekit/rtc-node',
        'livekit-server-sdk',
        '@anthropic-ai/claude-agent-sdk',
        '@google/genai',
        'openai',
      ]) {
        try { pkgs[name] = __sdkVersionRequire(`${name}/package.json`).version } catch {}
      }
      console.log('🧪 [BE-SDK-VERSIONS]', JSON.stringify({ t: new Date().toISOString(), node: process.version, pkgs }))
    } catch (err) {
      console.log('🧪 [BE-SDK-VERSIONS] failed:', err instanceof Error ? err.message : String(err))
    }

    localParticipant = room.localParticipant
    // Arm the alone timer: if we connected but no user joins within the grace
    // window (e.g. machine woken then abandoned mid-handshake), leave the room
    // rather than hold it indefinitely. Cancelled in ParticipantConnected.
    armAloneTimer()
  }

  // NOTE: previously this section also had a RoomEvent.ActiveSpeakersChanged
  // handler that interrupted TTS on any sustained audio activity (~50ms after
  // mic onset). That fired too eagerly — coughs, paper rustles, the agent's
  // own TTS bleeding through the mic, and other non-speech sounds tripped it
  // ~10-15% of the time, leaving the agent silent with no recovery path
  // (because no STT transcript would follow). Dropped in favor of the
  // user_state_changed → 'speaking' handler below, which is fed by Deepgram
  // Flux STT's speech-vs-noise classification: slower (~100-300ms) but
  // confidence-aware. The latency tradeoff is worth eliminating the false
  // interrupts at the root.

  // Disconnected handler body (0.9.83: reworked for fresh-Room-per-session).
  // The Room instance that just fired this is ALREADY dead (rtc-node ran
  // cleanupOnDisconnect + removeAllListeners). We NEVER reconnect it. If the
  // disconnect was involuntary mid-session, we create a BRAND-NEW Room joining
  // the SAME LiveKit room name so any in-flight frontend token stays valid.
  const handleRoomDisconnected = () => {
    console.log('👋 Disconnected from room')
    stopScreenCapture()
    const disconnectedRoomName = activeRoomName
    // Clean up active research and voice queue
    voiceQueue.length = 0
    isProcessingQueue = false
    dropSpeech()
    clearInterruption('room-disconnect', true); speechTimeline.reset()

    if (researchBatchTimer) { clearTimeout(researchBatchTimer); researchBatchTimer = null }
    stopProactiveLoop()
    if (activeResearch) {
      activeResearch.abortController.abort()
      activeResearch.cleanup()
      activeResearch = null
    }
    lastCompletedResearch = null
    currentSession = null
    currentAgent = null
    // Same disconnect-leak fix as the other two cleanup sites — kill the Claude SDK
    // subprocess BEFORE dropping the reference. See killCurrentLLM() for full context.
    killCurrentLLM('disconnected_cleanup')
    currentLLM = null
    clearPipelineFastBrainSession()
    clearPipelineFastBrainSession()

    // ── Voluntary-leave guard ──
    // If we left the room ON PURPOSE (user clicked leave → /leave-room, or the
    // agent-side alone timer fired), do NOT auto-rejoin — rejoining would
    // recreate the connection-minute burn we just stopped. The
    // destroyRoomSession() path already set intentionalLeave and will null out
    // activeRoom + arm idle-exit; here we just do bookkeeping and bail. Reset
    // the flag so a later involuntary drop still rejoins.
    if (intentionalLeave) {
      intentionalLeave = false
      livekitState.status = 'idle'
      livekitState.error = null
      livekitState.errorCode = null
      // The Room instance is dead. Drop our reference so nothing reuses it.
      activeRoom = null
      activeRoomName = null
      console.log('🕊️ Left LiveKit room intentionally — idle, awaiting /connect-room (no auto-rejoin)')
      // 0.9.73: idle machines must not bill forever — stop the Fly machine
      // after the grace window unless a /connect-room revives us first.
      releaseAgents() // session over → clear host + kill slots so idle-exit can fire
      armIdleExitTimer('intentional leave → idle')
      return
    }

    // ── Involuntary drop (LiveKit evicted our WS: idle, network blip, quota) ──
    // The old code called room.connect() on the SAME (now-listener-less) Room —
    // which "succeeded" but produced a deaf agent every time (no events reached
    // the wiped listeners). Fix: discard the dead instance and create a FRESH
    // Room rejoining the SAME LiveKit room name so any in-flight frontend token
    // stays valid. status='retrying' closes the lie window until reconnect.
    activeRoom = null
    activeRoomName = null
    livekitState.status = 'retrying'
    livekitState.error = 'LiveKit room disconnected; attempting to rejoin'
    livekitState.errorCode = 'disconnected'
    console.log(`🔄 Rejoining LiveKit room after involuntary disconnect (fresh Room, same name: ${disconnectedRoomName})...`)
    createRoomSession(disconnectedRoomName || buildRoomName()).catch(err => {
      console.error('❌ Reconnect createRoomSession threw:', err)
      livekitState.status = 'failed'
      livekitState.error = err instanceof Error ? err.message : String(err)
    })
  }

  /** The LLM holding a pending permission (live session first, then a parked warm brain). */
  function pendingPermissionHolder(): any {
    return currentLLM?.hasPendingPermission?.() ? currentLLM : (warmLLM as any)?.hasPendingPermission?.() ? warmLLM : null
  }

  // Settles the ONE request the answer was for (its requestId), on the live
  // session or a parked warm brain. The one answer path for the browser card,
  // the watch bridge, the phone keypad and a spoken yes/no. A late answer whose
  // request is gone settles nothing, never a newer request. 'always_allow' also
  // adds that request's scope (alwaysScope) to the session's always-allow list.
  // False when that request is not pending (already answered elsewhere).
  function settlePendingPermission(answer: PermissionAnswer, requestId: unknown): boolean {
    const settled = answerPending(pendingPermissionHolder(), answer, requestId, sessionAllows)
    if (settled && typeof requestId === 'string') settlePermissionPush(requestId)
    return settled
  }

  // An abort or session switch closes a brain's pending request unanswered: cancel its push too.
  function cancelPushOf(llm: any): void {
    try { settlePermissionPush(llm?.getPendingPermission?.()?.requestId) } catch {}
  }

  // wireRoomHandlers(room): register EVERY room.on(...) listener onto a fresh
  // Room instance. Called once per session from createRoomSession(). The bodies
  // close over main()-scope state; `room` is the fresh instance passed in.
  const wireRoomHandlers = (room: Room) => {
    // 0.9.71: Room-level audio observability — observe-only logs so we can
    // cross-reference user mic mute/quality changes against TTS cutoffs without
    // re-introducing the over-eager ActiveSpeakers interrupt.
    room.on(RoomEvent.ActiveSpeakersChanged, (speakers: any[]) => {
      try {
        const ids = (speakers || []).map((s: any) => s?.identity).filter(Boolean)
        console.log(`🎙️ [ROOM-SPEAKERS] count=${ids.length} ids=${JSON.stringify(ids)} t=${new Date().toISOString()}`)
      } catch {}
    })
    room.on(RoomEvent.ConnectionQualityChanged, (quality: any, participant: any) => {
      try {
        console.log(`📶 [ROOM-QUALITY] participant=${participant?.identity} quality=${quality} t=${new Date().toISOString()}`)
      } catch {}
    })
    // Muting should stop the meter. Nothing detached the audio input before
    // this, so STT kept transcribing an empty room: a machine sat idle for
    // minutes logging stt_metrics every second, each one billable audio.
    //
    // Recomputed from the whole room rather than the one event, because in a
    // meeting one person muting must not deafen the agent to everyone else.
    const anyMicLive = (): boolean => {
      for (const p of room.remoteParticipants.values()) {
        for (const pub of p.trackPublications.values()) {
          if (trackLabel(pub.kind, pub.source) === 'audio/microphone' && pub.muted === false) return true
        }
      }
      return false
    }
    const syncAudioInput = (why: string): void => {
      const s = activeSession
      if (!s) return
      try {
        const live = anyMicLive()
        if (s.input.audioEnabled === live) return
        s.input.setAudioEnabled(live)
        console.log(`🎚️ [STT-INPUT] ${live ? 'attached' : 'detached'} after ${why}`)
      } catch (err) {
        console.log(`🎚️ [STT-INPUT] could not sync after ${why}: ${(err as Error).message}`)
      }
    }

    room.on(RoomEvent.TrackMuted, (publication: any, participant: any) => {
      try {
        console.log(`🔇 [ROOM-TRACK-MUTED] participant=${participant?.identity} track=${trackLabel(publication?.kind, publication?.source)} kind=${publication?.kind} source=${publication?.source} sid=${publication?.sid} t=${new Date().toISOString()}`)
      } catch {}
      syncAudioInput('mute')
    })
    room.on(RoomEvent.TrackUnmuted, (publication: any, participant: any) => {
      try {
        console.log(`🔊 [ROOM-TRACK-UNMUTED] participant=${participant?.identity} track=${trackLabel(publication?.kind, publication?.source)} kind=${publication?.kind} source=${publication?.source} sid=${publication?.sid} t=${new Date().toISOString()}`)
      } catch {}
      syncAudioInput('unmute')
    })
    room.on(RoomEvent.TrackSubscribed, (track: any, publication: any, participant: any) => {
      try {
        console.log(`📥 [ROOM-TRACK-SUBSCRIBED] participant=${participant?.identity} track=${trackLabel(track?.kind, publication?.source)} kind=${track?.kind} source=${publication?.source} sid=${publication?.sid} t=${new Date().toISOString()}`)
        if (isScreenShareVideo(track, publication)) startScreenCapture(track, publication.sid)
        // Auth-prompt race fix: the "Connect Claude" prompt is published in the
        // ParticipantConnected handler ~5-6s before the browser's data channel
        // finishes subscribing, so a no-auth user never receives it (reliable
        // data isn't buffered for a not-yet-subscribed peer) and the modal never
        // shows. TrackSubscribed means this participant's WebRTC transport (incl.
        // data channel) is up — re-deliver any pending auth prompt now. No-op
        // when already authenticated. Covers BOTH resume and new-conversation
        // paths (both dispatch ensureClaudeAuth in the same participant handler).
        const pid = participant?.identity
        if (typeof pid === 'string' && pid.startsWith('user-')) {
          const replayed = replayInFlightAuth(sendAuthEvent)
          if (replayed) console.log(`🔑 Re-delivered pending Claude auth prompt to ${pid} on TrackSubscribed`)
        }
      } catch {}
    })
    room.on(RoomEvent.TrackUnsubscribed, (track: any, publication: any, participant: any) => {
      try {
        console.log(`📤 [ROOM-TRACK-UNSUBSCRIBED] participant=${participant?.identity} track=${trackLabel(track?.kind, publication?.source)} kind=${track?.kind} source=${publication?.source} sid=${publication?.sid} t=${new Date().toISOString()}`)
        if (isScreenShareVideo(track, publication)) stopScreenCapture(publication.sid)
      } catch {}
    })

    room.on(RoomEvent.Disconnected, handleRoomDisconnected)
    room.on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => { participantConnectedHandler?.(p) })
    // A read-only viewer (#383) leaving ends nothing.
    room.on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
      if (isViewerIdentity(p.identity)) return
      // The canvas leaving is not the user leaving: no user teardown. A reload evicts the old canvas
      // (DUPLICATE_IDENTITY) while the new one stays, so the flag stays on.
      if (p.identity === MEETING_CANVAS_IDENTITY) { if (p.disconnectReason === DisconnectReason.DUPLICATE_IDENTITY) return; meetingCanvasInRoom = false; console.log('📽️ meeting-canvas left the LiveKit room'); return }
      handleParticipantDisconnected(p)
    })
    room.on(RoomEvent.DataReceived, handleDataReceived)
    // Phone calls: keypad 2 denies the pending approval; 1 allows only once
    // PHONE_KEYPAD_APPROVALS_ENABLED is on. Only from the caller in an authorised phone room.
    // While the emailed code is awaited (#362), every press goes to the code, never to approvals.
    room.on(RoomEvent.DtmfReceived, (_code: number, digit: string, participant: RemoteParticipant) => {
      if (phoneCodeCaller) {
        if (participant?.kind === ParticipantKind.SIP && inPhoneRoom() && participant.identity === phoneCodeCaller?.identity) onPhoneCodeDigit(digit)
        return
      }
      const outcome = handlePhoneKeypad({ sip: participant?.kind === ParticipantKind.SIP, inPhoneRoom: inPhoneRoom(), digit }, (answer) => settlePendingPermission(answer, phonePromptedRequestId))
      if (outcome !== 'ignored') console.log(`📞 Keypad ${digit}: ${outcome}`)
    })
  }

  // 0.9.83: handler kept as a named reference so createRoomSession's adopt-sweep
  // can CALL it directly for participants already in the room at join time
  // (they fire no ParticipantConnected event — rtc-node populates them from the
  // connect callback, not via events).
  participantConnectedHandler = async (participant: RemoteParticipant) => {
    // A read-only viewer (#383) only watches: nothing is built, adopted or cancelled for it.
    if (isViewerIdentity(participant.identity)) { console.log(`👀 Viewer joined: ${participant.identity}`); return }
    console.log(`\n👤 User joined: ${participant.identity}`)
    keepWorkingRequested = false  // a request belongs to the hang-up it preceded
    // The meeting canvas joining as a listener = browser-parity audio path is
    // LIVE: the agent's normal session.say plays through the canvas into the
    // meeting, so tts_say suppression/redirect must stand down.
    if (participant.identity === MEETING_CANVAS_IDENTITY) {
      meetingCanvasInRoom = true
      console.log('📽️🔊 meeting-canvas joined the LiveKit room — native session.say relays to the meeting')
      return // not a user; skip session setup for it
    }
    // Owner binding (data-sender-auth.ts resolveJoin): with OSBORN_OWNER_USER_ID
    // set (cloud machines), only a `user-*` participant whose SIGNED token
    // metadata userId is the owner takes the session and becomes the
    // controller; other users are ignored (no voice session, gated data
    // dropped). With no owner configured (single-tenant / local), the newest
    // `user-*` joiner wins, as before. The watch gateway (our own identity)
    // never becomes the controller, so the owner's commands keep working; it
    // may still send permission_response. It gets the voice session only when
    // no controller exists (watch voice alone); joining after the owner it is
    // not adopted, so the owner's session and currentUserId stay intact.
    const joinerUserId = userIdFromMetadata(participant.metadata)
    // A phone caller (SIP) is adopted only in a room an authorised phone connect
    // asked for, and never becomes the controller (it has no data channel).
    const isPhoneCaller = participant.kind === ParticipantKind.SIP
    // While a caller is typing the emailed code (#362) nobody else is adopted.
    if (isPhoneLinePlayer(participant) || (phoneCodeCaller && participant.identity !== phoneCodeCaller.identity)) {
      console.log(`📞🔐 ${participant.identity} joined during the code step; not adopting it`)
      return
    }
    const join = resolveJoin(participant.identity, joinerUserId, OWNER_USER_ID, controllingUserIdentity, { sip: isPhoneCaller, phoneRoom: inPhoneRoom() })
    controllingUserIdentity = join.controller
    if (!join.adoptSession) {
      if (isPhoneCaller) {
        console.warn(`🚫 phone caller ${participant.identity} is not in an authorised phone room; not adopting it`)
      } else if (participant.identity === AGENT_SELF_IDENTITY) {
        console.log(`⌚ ${participant.identity} joined while ${controllingUserIdentity} controls the session; keeping the owner's voice session`)
      } else {
        console.warn(`🚫 ${participant.identity} is not the machine owner (token userId=${joinerUserId ?? 'none'}); not adopting it as the voice user`)
      }
      return
    }
    // Emailed code (#362): the caller types it before anything is built for them.
    const admission = isPhoneCaller
      ? phoneCallerAdmission({ verifiedRoom: phoneCodeVerifiedRoom, room: activeRoomName, hasSyncToken: !!process.env.OSBORN_SYNC_TOKEN })
      : 'adopt'
    if (admission === 'refuse') {
      // The code is required but this machine cannot check one (no sync token): end the call.
      console.warn('📞🔐 Emailed code required but OSBORN_SYNC_TOKEN is unset; hanging up')
      phoneCodeCaller = participant
      endPhoneCodeCall(participant, 'no-sync-token')
      return
    }
    if (admission === 'code') {
      phoneCodeCaller = participant
      phoneCodeBuffer = ''
      // Ends the call if no code has matched by the end of the window, even if the frontend is gone.
      if (phoneCodeTimer) clearTimeout(phoneCodeTimer)
      phoneCodeTimer = setTimeout(() => endPhoneCodeCall(participant, 'timeout'), PHONE_CODE_TIMEOUT_MS)
      cancelIdleExitTimer()
      console.log(`📞🔐 Phone caller ${participant.identity} must type the emailed code first; not adopted yet`)
      return
    }
    // A user (re)arriving cancels the meeting leave-grace — the bot stays.
    cancelMeetingLeaveGrace()

    // A user is present — cancel any pending agent-side "alone" leave.
    if (aloneTimer) { clearTimeout(aloneTimer); aloneTimer = null }
    // 0.9.83: and the fast tab-close leave (user rejoined within the grace).
    cancelFastLeaveTimer()
    // 0.9.73: and any pending idle machine self-stop.
    cancelIdleExitTimer()

    // Wait for previous session's byte stream handler to fully deregister.
    // Quick reconnects (< ~6s) crash with "byte stream handler already set" without this.
    const mySeq = ++joinSeq
    if (pendingSessionClose) {
      console.log('⏳ Waiting for previous session to fully close...')
      await pendingSessionClose
    }
    if (mySeq !== joinSeq) {
      console.log('⏭️ join superseded by a newer join — skipping')
      return
    }

    // Clean up any existing session before creating a new one
    voiceQueue.length = 0
    isProcessingQueue = false
    dropSpeech()
    clearInterruption('room-join', true); speechTimeline.reset()

    if (researchBatchTimer) { clearTimeout(researchBatchTimer); researchBatchTimer = null }
    stopProactiveLoop()
    clearPipelineFastBrainSession()
    clearPipelineFastBrainSession()
    if (activeResearch) {
      activeResearch.abortController.abort()
      activeResearch.cleanup()
      activeResearch = null
    }
    lastCompletedResearch = null
    if (currentSession) {
      console.log('🧹 Cleaning up previous session...')
      await closeSessionBounded(currentSession)
      try {
        currentSession.removeAllListeners()
      } catch {}
      currentSession = null
      currentAgent = null
      // Same disconnect-leak fix — kill the previous user's Claude subprocess
      // before binding currentLLM to the new user's session below.
      killCurrentLLM('previous_session_cleanup')
      currentLLM = null
    }

    // Extract voice architecture, provider, and sessionId from participant metadata (sent by frontend)
    // This overrides the config file setting for per-session flexibility
    const sessionVoiceMode: VoiceMode = 'pipeline'
    let preSelectedSessionId: string | null = null
    try {
      const metadata = JSON.parse(participant.metadata || '{}')
      console.log(`📋 Participant metadata:`, metadata)
      // userId from authenticated Supabase session — used to scope Supabase
      // Storage uploads so each user's workspace artifacts live under their
      // own prefix. Falls through to '' (anonymous) if not authenticated.
      if (typeof metadata.userId === 'string' && metadata.userId.length > 0) {
        currentUserId = metadata.userId
      } else {
        currentUserId = ''
      }
      // Read pre-selected session ID from frontend (session browser selection)
      if (metadata.sessionId && typeof metadata.sessionId === 'string' && metadata.sessionId.length > 0) {
        preSelectedSessionId = metadata.sessionId
        console.log(`📂 Pre-selected session from frontend: ${preSelectedSessionId}`)
      }
      // CONNECT TIMING: adopt the dashboard button-click timestamp so the agent
      // can report the TRUE end-to-end (click→first-answer) in one place, with no
      // cross-log clock-skew. Falls back to the server connect-room time if absent.
      if (connectTiming && metadata.clickTs) {
        const c = Number(metadata.clickTs)
        if (Number.isFinite(c) && c > 0) connectTiming.clickTs = c
      }
      // Working directory for this connection (resume-mismatch fix, #112). The
      // client's workingDirectory is only a HINT; for a pre-selected session the
      // agent is AUTHORITATIVE about where that session lives, so `--resume`
      // finds its JSONL instead of coming up in the workspace root — or as a
      // different session — on a stale or empty hint. Unresolved: an existing
      // hint is used; a missing one is created only for a new chat
      // (connectWorkingDir), else the default.
      const wdHint = (typeof metadata.workingDirectory === 'string' && metadata.workingDirectory.length > 0)
        ? metadata.workingDirectory
        : null
      let resolvedConnectCwd: string | null = null
      if (preSelectedSessionId) {
        try { resolvedConnectCwd = await resolveCwdForSession(preSelectedSessionId, wdHint) }
        catch (e) { console.warn('⚠️ connect cwd resolve failed:', e instanceof Error ? e.message : e) }
      }
      const connectDir = connectWorkingDir(resolvedConnectCwd, wdHint, preSelectedSessionId, defaultWorkingDir, existsSync)
      workingDir = connectDir.dir
      if (connectDir.create) {
        mkdirSync(workingDir, { recursive: true })
        console.log(`📁 Created project directory: ${workingDir}`)
      } else if (wdHint && !resolvedConnectCwd && workingDir !== wdHint) {
        console.warn(`⚠️ Project folder not found, not created: ${wdHint}`)
      }
      console.log(`📂 Working directory: ${workingDir}`)
    } catch (err) {
      console.log('⚠️ Could not parse participant metadata, using config voiceMode:', voiceMode)
    }
    // A phone call carries no token metadata and has no session picker: it runs
    // as the machine owner and resumes the most recent session (none = a new one).
    if (isPhoneCaller) {
      currentUserId = OWNER_USER_ID
      // The sessions a spoken "switch to …" can pick from (the match must be decided before the model turn).
      listAllClaudeSessions(50).then((all) => { phoneSessions = all.map(sessionListEntry) }).catch(() => {})
      try {
        const [latest] = await listAllClaudeSessions(1)
        const cwd = latest ? await resolveCwdForSession(latest.sessionId, latest.cwd) : null
        if (latest && cwd) {
          preSelectedSessionId = latest.sessionId
          workingDir = cwd
        }
      } catch (e) {
        console.warn('⚠️ phone call: latest session lookup failed:', e instanceof Error ? e.message : e)
      }
      console.log(`📞 Phone call: ${preSelectedSessionId ? `resuming ${preSelectedSessionId}` : 'new session'} in ${workingDir}`)
    }

    ctMark('participant joined + metadata parsed')

    // Sync to outer scope so DataReceived handler can use it
    currentVoiceMode = sessionVoiceMode

    // Resume session ID — only set when resuming an existing session
    const resumeSessionId = preSelectedSessionId || undefined
    currentResumeSessionId = resumeSessionId
    if (resumeSessionId) {
      console.log(`🆔 Resuming session: ${resumeSessionId}`)
    } else {
      console.log(`🆔 New session (ID assigned by SDK)`)
    }

    // Ensure Claude is authenticated before creating voice session
    // In cloud deployments (Fly.io), this triggers OAuth flow on first boot:
    // captures login URL → sends to frontend → user clicks → gets code → pastes in frontend → auth completes
    try {
      const authResult = await ensureClaudeAuth(sendAuthEvent)
      // If auth flow is running, store the submitCode handler for the DataReceived handler
      if (authResult.submitCode && authResult.done) {
        pendingAuthSubmitCode = authResult.submitCode
        await authResult.done
        pendingAuthSubmitCode = null
      }
    } catch (err: any) {
      console.error('❌ Claude authentication failed:', err?.message)
      sendToFrontend({ type: 'claude_auth_error', message: err?.message || 'Authentication failed' })
      pendingAuthSubmitCode = null
      // Continue anyway — the agent SDK will use ANTHROPIC_API_KEY if available
    }

    // Additive onboarding tier resolution. Runs AFTER ensureClaudeAuth and
    // BEFORE session creation so the OpenRouter redirect env vars (tier 3) are
    // set before the first query() spawn inherits process.env. No-op for
    // tier-1 (real Claude login) and tier-2 (user's own ANTHROPIC_API_KEY).
    // #87: record WHICH tier it selected — that drives agent_ready.provider and
    // /health. The key self-test for it fires after session start.
    const activeProvider = applyAuthFallback()
    agentActiveProvider = activeProvider === 'none' ? null : activeProvider
    console.log(`🧭 Active model provider: ${activeProvider}`)
    // A retired fast-brain model is found now, not on the first turn.
    if (sessionVoiceMode === 'pipeline') void probeFastBrain()

    // Create session based on voice mode (from frontend or config)
    let session: voice.AgentSession
    let agent: voice.Agent
    let myLLM: any = null  // the brain this join built or claimed (for a superseded join to release)

    // KEEP-WARM re-attach (default-OFF via OSBORN_KEEP_WARM): if the warm slot
    // holds exactly this session and the grace hasn't lapsed, reuse the live
    // subprocess — ZERO replay. Listener re-wiring is idempotent inside
    // createDirectSession. On any mismatch/expiry, free the stale warm brain
    // (no leak) and fall through to the normal cold start.
    let reattached = false
    if (KEEP_WARM && warmLLM && warmSessionId && resumeSessionId && warmSessionId === resumeSessionId && Date.now() < warmExpiry) {
      console.log(`🔥 [KEEP-WARM] re-attaching session ${warmSessionId.slice(0, 8)} — zero replay`)
      const reused = claimWarm()
      // Re-attached: its requests follow whoever holds it now (a browser or app, or a new call).
      if (reused === phoneParkedBrain) phoneParkedBrain = null
      if (pendingSessionClose) { try { await pendingSessionClose } catch {} }
      myLLM = reused
      const result = await createDirectSession(resumeSessionId, reused)
      session = result.session
      agent = result.agent
      reattached = true
      const pending = (reused as any)?.getPendingPermission?.()
      // Its prompt went to the old room: re-show it through the wired listener (diff included).
      if (pending) (reused as any).events?.emit('permission_request', pending)
    } else if (warmLLM) {
      killWarm(warmSessionId && warmSessionId !== resumeSessionId ? 'reattach_session_mismatch' : 'reattach_expired')
      void releaseTakenWork()  // #993: the parked brain that held them is gone
    }

    if (!reattached) {
      // One process per JSONL: a session a switch left running (#832) and kept past a hang-up is stopped before this join resumes it.
      const demotedKey = resumeSessionId ? findSlotKey(resumeSessionId) : undefined
      if (demotedKey && slots.get(demotedKey)?.demoted) {
        console.warn(`⚠️ Join resumes demoted session ${demotedKey.slice(0, 8)}: stopping its background run first`)
        slots.remove(demotedKey)
      }
      clientNotes.dropRestored() // a restore note belongs to the session it was made in
      console.log(`🎯 PIPELINE MODE: Claude SDK + parallel fast brain`)
      // Pipeline mode = direct mode underneath + parallel fast brain
      // Fast brain runs in PipelineDirectLLM.chat() — fires Gemini alongside Claude
      const { createPipelineDirectLLM } = await import('./pipeline-direct-llm.js')
      const pipelineLLM = createPipelineDirectLLM({
        workingDirectory: workingDir,
        sessionBaseDir,
        mcpServers,
        hubTools,
        resumeSessionId,
        voiceMode: 'direct',
        skipTTSQueue: true,
        followThrough: true,
        ...userAgentOptions(),
        // PipelineDirectOptions extends ClaudeLLMOptions; passing this through
        // forwards it into the inner `new ClaudeLLM(opts)`. Without this,
        // pipeline mode silently drops every PreCompact/PostCompact event
        // — banner never appears, chat bubble never appears — because
        // createDirectSession's `createClaudeLLM(...)` call is skipped when
        // an llmOverride is supplied (which is exactly what pipeline mode does).
        onCompactionEvent: buildOnCompactionEvent(),
        getChatHistory: () => getChatHistory(20).map(t => ({ role: t.role, content: t.text })),
        getResearchContext: () => {
          if (activeResearch?.researchLog.length) {
            return `Research: "${lastTaskRequest}"\n${activeResearch.researchLog.slice(-15).join('\n')}`
          }
          if (lastCompletedResearch && Date.now() - lastCompletedResearch.completedAt < 600000) {
            return `[COMPLETED] "${lastCompletedResearch.task}"\n${lastCompletedResearch.researchLog.slice(-15).join('\n')}`
          }
        },
        getAndConsumeInterruptionContext,
        getAndConsumeClientNotes,
        onFastBrainResult: onPipelineFastBrainResult,
        takeVoiceAction: takeVoiceCommand,
      })
      // Pass pipelineLLM to createDirectSession so it uses it instead of creating a new ClaudeLLM
      myLLM = pipelineLLM
      const result = await createDirectSession(resumeSessionId, pipelineLLM)
      session = result.session
      agent = result.agent
    }
    if (mySeq !== joinSeq) {
      console.log('⏭️ join superseded by a newer join — closing the session it built')
      await closeSessionBounded(session)
      try { session.removeAllListeners() } catch {}
      try { cancelPushOf(myLLM); myLLM?.abortQuery?.() ?? myLLM?.abortAgent?.() } catch {}
      if (currentLLM === myLLM) currentLLM = null
      return
    }
    currentSession = session
    currentAgent = agent  // Store for updateChatCtx() context injection

    // #87: the session is live — NOW run the house-tier key self-test.
    startKeyHealthProbe()

    // CLICK-TIME OVERLAP (default-ON; OSBORN_CONNECT_OVERLAP=off): for a resumed
    // session, kick the JSONL replay NOW (fire-and-forget) so it overlaps the
    // user getting situated + speaking — instead of paying it serially on the
    // first message (the 21–40s first-answer silence). The primed subprocess is
    // reused by that first message's fast path, so this only moves the cost
    // earlier. Skipped on re-attach (already holds a live warm subprocess) and a
    // no-op internally if a query is already live.
    if (CONNECT_OVERLAP && resumeSessionId && !reattached) {
      try { (currentLLM as any)?.prewarmResume?.(); ctMark('resume replay primed (overlap)') }
      catch (e) { console.error('⚠️ prewarmResume failed (non-fatal):', e instanceof Error ? e.message : e) }
    } else if (reattached) {
      ctMark('re-attached warm brain (zero replay)')
    }

    // ============================================================
    // Session event wiring — extracted into function for auto-recovery
    // ============================================================
    let lastRecoveryTime = 0
    const MIN_RECOVERY_INTERVAL = 3000  // 3 seconds between recovery attempts
    const lastVoiceFaultAt: Record<string, number> = {} // outlives recovery, so a fault is shown once a minute (#773)

    function wireSessionEvents(sess: voice.AgentSession, agt: voice.Agent) {
      // Transcript dedup state (reset per wiring)
      let lastSentUserTranscript = ''
      let lastSentAgentTranscript = ''
      const interimRelay = createInterimRelay({
        send: (m) => sendToFrontend(m),
        clean: (raw) => userEchoText(raw),
        agentSpeaking: () => agentState === 'speaking',
      })

      function sendUserTranscript(transcript: string, source: string) {
        interimRelay.commit()
        if (!transcript) return
        // A typed message (user_text) echoes back here with its frontend
        // clientMsgId so the UI can dedupe its optimistic bubble (L2b).
        const typed = typedEchoes.take(transcript)
        const clientMsgId = typed?.clientMsgId
        // Shared sanitizer (L2b): drops the frontend [time:] tag, injected
        // blocks and client/voice-injection notices ([favorited],
        // [welcome-back], [SCRIPT]/[PROACTIVE]/[NOTIFICATION] — Gemini v1.0.51:
        // userInput in generateReply creates a user conversation item), plus
        // <noise> / "thank you". null = nothing the user said.
        const text = userEchoText(transcript, typed?.attachments)
        if (!text) return
        const normalized = text.replace(/\s+/g, ' ')
        // A distinct typed message may repeat the previous text on purpose.
        if (!clientMsgId && normalized === lastSentUserTranscript) return

        console.log(`📝 User (${source}, ${transcript.length} chars): "${transcript}"`)
        sendToFrontend(clientMsgId
          ? { type: 'user_transcript', text, clientMsgId }
          : { type: 'user_transcript', text })
        lastSentUserTranscript = normalized
        if (connectTiming && !connectTiming.sawUserMsg) {
          connectTiming.sawUserMsg = true
          ctMark('first user message received (STT final)')
        }
      }

      function sendAgentTranscript(text: string, source: string) {
        if (!text || text.length < 3) return
        const normalized = text.trim().replace(/\s+/g, ' ')
        if (normalized === lastSentAgentTranscript) return

        console.log(`💬 Agent (${source}, ${text.length} chars): "${text}"`)
        // The resume greeting is spoken, never stored: flagged so the chat cache skips it.
        sendToFrontend(normalized === RESUME_GREETING
          ? { type: 'assistant_response', text, greeting: true }
          : { type: 'assistant_response', text })
        lastSentAgentTranscript = normalized
      }

      // PRIMARY: conversation_item_added is the authoritative source
      sess.on('conversation_item_added' as any, (ev: any) => {
        let text = ''
        if (Array.isArray(ev.item?.content)) {
          text = typeof ev.item.content[0] === 'string'
            ? ev.item.content.join('\n')
            : ev.item.content.map((c: any) => c.text).filter(Boolean).join('\n')
        } else if (typeof ev.item?.content === 'string') {
          text = ev.item.content
        } else if (ev.item?.text) {
          text = ev.item.text
        }

        if (ev.item?.role === 'user' && text) {
          sendUserTranscript(text, 'conv_item')
        } else if (ev.item?.role === 'assistant' && text) {
          sendAgentTranscript(text, 'conv_item')
        }
      })

      // Agent state tracking
      sess.on('agent_state_changed' as any, (ev: any) => {
        agentState = ev.newState
        speechTimeline.onAgentState(ev.newState === 'speaking')
        // Clear processing guard when model transitions to any new state
        isProcessingQueue = false
        // Native duck: never leave the next utterance quiet
        if (ev.newState !== 'speaking') {
          if (duckRestoreTimer) { clearTimeout(duckRestoreTimer); duckRestoreTimer = null }
          currentDuck?.setDuck(1, 'agent ' + ev.newState)
        }
        console.log(`🤖 State: ${ev.newState}`)
        sendToFrontend({ type: 'agent_state', state: ev.newState })
        // A reply finished: work it carried is told (see workSpoken).
        if (ev.newState === 'speaking' && ev.oldState !== 'speaking') speakingSince = Date.now()
        if (ev.oldState === 'speaking' && ev.newState === 'listening') markSpokenWork()

        // When the model becomes available (listening), process any queued voice injections
        if (ev.newState === 'listening' && voiceQueue.length > 0) {
          setTimeout(() => processVoiceQueue(), 500)  // 500ms to let model settle
        }
      })

      // User state tracking — prevents queue from colliding with server-side VAD.
      // Also the PRIMARY interrupt trigger now that the over-eager ActiveSpeakersChanged
      // path is gone. Fires when Deepgram Flux STT classifies frames as speech (not noise)
      // and propagates via agent_activity.onStartOfSpeech → _updateUserState('speaking').
      // Latency ~100-300ms after mic onset, which is the cost of confidence-aware
      // detection — vs the prior ActiveSpeakers handler that fired at ~50ms on any audio
      // activity and tripped ~10-15% false interrupts on coughs, paper rustle, agent's
      // own TTS bleeding through the mic, etc.
      sess.on('user_state_changed' as any, (ev: any) => {
        const prev = userState
        userState = ev.newState
        if (ev.newState === 'speaking') lastUserSpeechAt = Date.now()  // idle adoption (#993) waits for real quiet
        if (ev.newState !== 'away') markUserState(ev.newState === 'speaking') // away is the idle timeout, not a stop
        if (ev.newState !== 'away' && speechTimelineHold()) {
          // #581: a long ramble gets a longer end-of-turn gap; a short turn keeps the base (#579)
          const minDelay = rambleDelayMs(endpointBaseMs, speechTimeline.onUserSpeech(ev.newState === 'speaking'))
          try { sess.updateOptions({ turnHandling: { endpointing: { minDelay, maxDelay: Math.max(2000, minDelay + 500) } } }) } catch {}
        }
        // On a user onset over the agent's speech, log how far into its speech that landed and whether the AEC warm-up still applied
        // (the VAD path never emits overlapping_speech, so this is the barge-in timing line on a default machine).
        const overAgent = ev.newState === 'speaking' && agentState === 'speaking' && speakingSince > 0
        console.log(`👤 User state: ${prev} → ${ev.newState} (agent: ${agentState})` + (overAgent ? ` [agentSpeakingForMs ${Date.now() - speakingSince}, aecWarmupRemaining ${(sess as any)._aecWarmupRemaining}]` : ''))

        // Native duck: drop agent TTS to DUCK_LEVEL while the user talks over it;
        // restore duckRestoreMs after they go quiet (cancelled if they speak again).
        if (ev.newState === 'speaking') {
          if (duckRestoreTimer) { clearTimeout(duckRestoreTimer); duckRestoreTimer = null }
          duckBurstStart = Date.now()
          if (agentState === 'speaking') currentDuck?.setDuck(DUCK_LEVEL, 'user speaking')
        } else {
          const holdMs = duckRestoreMs(duckBurstStart > 0 ? Date.now() - duckBurstStart : null)
          duckBurstStart = 0
          if (duckRestoreTimer) clearTimeout(duckRestoreTimer)
          duckRestoreTimer = setTimeout(() => {
            duckRestoreTimer = null
            currentDuck?.setDuck(1, 'user quiet')
          }, holdMs)
        }

        if (ev.newState === 'speaking' && agentState === 'speaking') {
          // 0.9.67: action commented out, condition + debug kept.
          //
          // Why removed: in @livekit/agents 1.4.x SpeechHandle.interrupt() calls
          //   replyAbortController.abort() → AbortSignal.any composes into the
          //   OpenAI TTS HTTP fetch → arrayBuffer() throws AbortError →
          //   APIUserAbortError (openai/client.mjs:364) → SDK marks the error
          //   recoverable:false → connOptions.maxUnrecoverableErrors counter trips
          //   → session collapses. In 1.2.1 the same call was a hard-kill that
          //   never reached an HTTP fetch — that's why it ran fine for ~1 month
          //   under the silently caret-resolved 1.4.5 (which had inherited the
          //   abort plumbing) until it crossed the unrecoverable-errors threshold.
          //
          // What handles interruption now: SDK 1.4.x's gated path —
          //   turnHandling.interruption.{minDuration:2500, minWords:4,
          //   falseInterruptionTimeout:4000, resumeFalseInterruption:true}
          //   pauses TTS via audioOutput.pause() (no abort) and either resumes
          //   on a false trigger or hard-interrupts on a confirmed barge-in.
          //
          // Debug: this block now ONLY observes — logs what we'd have interrupted
          //   on so we can compare against the SDK's own behavior. If the SDK
          //   under-reacts to real barge-ins we can re-enable selectively.
          try {
            const evKeys = ev && typeof ev === 'object' ? Object.keys(ev) : []
            const evShape = evKeys.reduce((acc: any, k) => {
              const v = (ev as any)[k]
              acc[k] = (v && typeof v === 'object') ? `<object:${Object.keys(v).join(',')}>` : v
              return acc
            }, {})
            console.log('🔎 [DEBUG] manual-interrupt WOULD HAVE FIRED — SDK gated path now owns it:', JSON.stringify({
              t: new Date().toISOString(),
              userPrev: prev,
              userNew: ev.newState,
              agentState,
              sessionVoiceMode,
              evKeys,
              evShape,
            }))
            // currentSession?.interrupt()  // ← 0.9.67 DISABLED: cascades to APIUserAbortError → recoverable:false → session collapse
          } catch (err) {
            console.warn('⚠️ user-state interrupt debug failed:', err instanceof Error ? err.message : err)
          }
        }

        // When user stops speaking, retry voice queue — items may be waiting
        if (ev.newState === 'listening' && voiceQueue.length > 0) {
          setTimeout(() => processVoiceQueue(), 500)
        }

        // Suppressed-text replay (#539 A): quiet for 1.2s, no new turn took the
        // text, agent not speaking. A flap back to 'speaking' resets the timer.
        if (ev.newState === 'listening') replayTimer.arm()
        else replayTimer.cancel()
      })

      // ============================================================
      // Interrupt-debug instrumentation (0.9.63) — log every SDK event
      // that touches the pause/resume + transcript path so we can correlate
      // a "TTS stream stalled" or visible cutoff to the exact transcript
      // text + timing that triggered it.
      //
      // The events below are emitted by AgentSession in @livekit/agents 1.4.6.
      // Each line prints with a wall-clock timestamp so it can be cross-referenced
      // against the WARN/ERROR lines from the SDK itself.
      // ============================================================

      // user_input_transcribed — the actual transcript Deepgram emitted.
      // Fires for BOTH interim and final transcripts. This is the smoking-gun
      // log for false interrupts: if echo bleeds through and Deepgram transcribes
      // a 1-2 word fragment, you'll see it here a fraction of a second before
      // user_state_changed=speaking or the SDK fires interruptByAudioActivity.
      sess.on('user_input_transcribed' as any, (ev: any) => {
        const t = ev.transcript ?? ''
        const isFinal = !!ev.isFinal
        const words = wordCount(t)
        const tag = isFinal ? '📝 FINAL' : '✏️  interim'
        markTranscript(isFinal)
        speechTimeline.onTranscript(words, Date.now(), isFinal, agentSpeaking())
        interimRelay.onTranscript(t, isFinal)
        console.log(`${tag} transcript (${words}w, ${t.length}c) [${new Date().toISOString()}]: "${t.slice(0, 120)}${t.length > 120 ? '…' : ''}"`)
      })

      // overlapping_speech — SDK detected user audio while agent was speaking.
      // This is the moment the pause path fires (before any interrupt() call).
      sess.on('overlapping_speech' as any, (ev: any) => {
        console.log(`🔁 OVERLAPPING SPEECH detected [${new Date().toISOString()}]:`, JSON.stringify({
          type: ev.type,
          isInterruption: ev.isInterruption,
          interruptedAt: ev.interruptedAt,
          agentSpeakingForMs: agentState === 'speaking' && speakingSince > 0 ? Date.now() - speakingSince : undefined,
          aecWarmupRemaining: (sess as any)._aecWarmupRemaining,  // not a countdown: the full warm-up until the SDK's one-shot timer fires, then 0
          // Whatever else SDK provides — dump it all for now
          fields: Object.keys(ev),
        }))
        if (ev.isInterruption === false) currentDuck?.setDuck(1, 'overlap not interruption')
        else bargeInPausedAt = Date.now()
      })

      // agent_false_interruption — the SDK's "actually that was a false alarm,
      // resuming TTS" event. Fires falseInterruptionTimeout after a pause.
      // resumed:true means the TTS audio was resumed cleanly; resumed:false
      // means resume was attempted but blocked (canPause check, etc.) — the
      // canonical signal for our deadlock scenario.
      sess.on('agent_false_interruption' as any, (ev: any) => {
        console.log(`✅ AGENT FALSE INTERRUPTION [${new Date().toISOString()}]:`, JSON.stringify({
          resumed: ev.resumed,
          createdAt: ev.createdAt,
        }))
        if (bargeInPausedAt !== null) {
          console.log(`🔬 BARGE-IN OUTCOME: ${ev.resumed ? 'resumed old speech (false interruption)' : 'resume blocked'} after ${Date.now() - bargeInPausedAt}ms`)
          bargeInPausedAt = null
        }
        currentDuck?.setDuck(1, 'false interruption')
      })

      // speech_created — every time TTS audio is queued. Lets us correlate
      // a speech-handle id back to the transcript that triggered it.
      sess.on('speech_created' as any, (ev: any) => {
        console.log(`🗣️  SPEECH CREATED [${new Date().toISOString()}]:`, JSON.stringify({
          speechId: ev.speechHandle?.id,
          source: ev.source,
          userInitiated: ev.userInitiated,
        }))
      })


      // FALLBACK: playout_completed
      sess.on('playout_completed' as any, (ev: any) => {
        const message = ev.message || ev.text || ev.content
        console.log(`🎧 PLAYOUT COMPLETED [${new Date().toISOString()}]:`, JSON.stringify({
          speechId: ev.speechHandle?.id ?? ev.speechId,
          interrupted: ev.interrupted,
          durationMs: ev.durationMs,
          messageLen: message ? message.length : 0,
        }))
        if (message && message.length > 0) {
          sendAgentTranscript(message, 'playout')
        }
      })

      // 0.9.71: metrics_collected — per-call latency for STT/TTS/LLM/VAD/EOU/Interruption.
      // SINGLE highest-signal event for diagnosing audio cutoffs.
      //   • TTSMetrics.ttfbMs / durationMs / audioDurationMs / cancelled → directly answers
      //     "did the OpenAI HTTP fetch hang or did it complete and the SDK aborted?"
      //   • STTMetrics.audioDurationMs / durationMs → Deepgram latency per utterance
      //   • LLMMetrics.ttftMs → cold-vs-warm Claude subprocess
      //   • EOUMetrics.endOfUtteranceDelayMs / transcriptionDelayMs → end-of-turn timing
      //   • InterruptionMetrics.{detectionDelay, numInterruptions, numBackchannels} →
      //     turn-detector signal at the source
      sess.on('metrics_collected' as any, (ev: any) => {
        const m = ev?.metrics
        if (!m) return
        const compact: any = { type: m.type, label: m.label, t: new Date().toISOString() }
        // Per-type subset — keep tight
        if (m.type === 'tts_metrics') {
          compact.ttfbMs = Math.round(m.ttfbMs ?? -1)
          compact.durationMs = Math.round(m.durationMs ?? -1)
          compact.audioDurationMs = Math.round(m.audioDurationMs ?? -1)
          compact.cancelled = !!m.cancelled
          compact.charactersCount = m.charactersCount
          compact.streamed = !!m.streamed
          compact.speechId = m.speechId
        } else if (m.type === 'stt_metrics') {
          compact.audioDurationMs = Math.round(m.audioDurationMs ?? -1)
          compact.durationMs = Math.round(m.durationMs ?? -1)
          compact.streamed = !!m.streamed
        } else if (m.type === 'llm_metrics') {
          compact.ttftMs = Math.round(m.ttftMs ?? -1)
          compact.durationMs = Math.round(m.durationMs ?? -1)
          compact.cancelled = !!m.cancelled
          compact.completionTokens = m.completionTokens
          compact.promptTokens = m.promptTokens
          compact.speechId = m.speechId
        } else if (m.type === 'vad_metrics') {
          compact.idleTimeMs = Math.round(m.idleTimeMs ?? -1)
          compact.inferenceCount = m.inferenceCount
        } else if (m.type === 'eou_metrics') {
          compact.endOfUtteranceDelayMs = Math.round(m.endOfUtteranceDelayMs ?? -1)
          compact.transcriptionDelayMs = Math.round(m.transcriptionDelayMs ?? -1)
          compact.onUserTurnCompletedDelayMs = Math.round(m.onUserTurnCompletedDelayMs ?? -1)
          compact.speechId = m.speechId
        } else if (m.type === 'interruption_metrics') {
          compact.detectionDelay = Math.round(m.detectionDelay ?? -1)
          compact.predictionDuration = Math.round(m.predictionDuration ?? -1)
          compact.numInterruptions = m.numInterruptions
          compact.numBackchannels = m.numBackchannels
          compact.numRequests = m.numRequests
        }
        console.log(`📈 [METRICS]`, JSON.stringify(compact))
      })

      // 0.9.71: function_tools_executed — when a tool batch completes inside the SDK.
      sess.on('function_tools_executed' as any, (ev: any) => {
        try {
          const calls = ev?.functionCalls?.length ?? 0
          const outputs = ev?.functionOutputs?.length ?? 0
          console.log(`🛠️ [TOOLS-EXECUTED] calls=${calls} outputs=${outputs} t=${new Date().toISOString()}`)
        } catch {}
      })

      // 0.9.68: mirror SDK's internal unrecoverable-error counters so we can
      // see EXACTLY how close we are to closeImpl() firing (default threshold 3).
      // Counter resets on each successful "speaking" transition (agent_session.js:740).
      let __ttsErrorCounter = 0
      let __llmErrorCounter = 0
      const __maxUnrecov = 3 // SDK default DEFAULT_SESSION_CONNECT_OPTIONS.maxUnrecoverableErrors

      // Error handler
      sess.on('error' as any, (ev: any) => {
        const msg = ev.error?.error?.message || String(ev.error?.label ?? ev.error)
        const errType = ev.error?.type || 'unknown'  // ev.type is always 'error'; ev.error is the TTS/STT/LLM/realtime error {type, label, error, recoverable}
        const recoverable = ev.error?.recoverable

        // 0.9.68: counter mirror — increment for recoverable:false same as SDK does
        if (recoverable === false) {
          if (errType === 'tts_error') __ttsErrorCounter++
          else if (errType === 'llm_error') __llmErrorCounter++
        }
        const willCloseNext = (__ttsErrorCounter > __maxUnrecov || __llmErrorCounter > __maxUnrecov)
        console.log(`📊 [ERROR-COUNTER] type=${errType} recoverable=${recoverable} ttsErrorCount=${__ttsErrorCounter}/${__maxUnrecov} llmErrorCount=${__llmErrorCounter}/${__maxUnrecov} willCloseNext=${willCloseNext} t=${new Date().toISOString()}`)
        const inner = ev.error?.error  // the session wraps the plugin's TTSError/STTError {label, error}
        if (isSonioxLimit(String(ev.error?.label ?? ''), inner?.statusCode, inner?.message)) console.warn(`⚠️ ${ev.error.label} RATE/STREAM LIMIT: ${String(inner?.message ?? '').slice(0, 160)}`)
        // Say why the voice stopped (#773), once a minute per cause, so it is not only a log line.
        const fault = voiceProviderFault(ev.error)
        if (fault && Date.now() - (lastVoiceFaultAt[fault] ?? 0) > 60_000) {
          lastVoiceFaultAt[fault] = Date.now()
          sendToFrontend({ type: 'system', text: fault }).catch(() => {})
        }

        // OpenAI race: voice queue collided with server-side VAD auto-response
        if (msg.includes('conversation_already_has_active_response') || msg.includes('active_response')) {
          console.log('⚠️ OpenAI active response collision — queue will retry on next listening state')
          return
        }
        // TTS abort from user interruption is normal — not an error
        if (msg.includes('Request was aborted') || msg.includes('APIUserAbortError') || msg.includes('aborted')) {
          console.log(`⚠️ ${errType} aborted: ${msg.slice(0, 160)}`)
          if (recoverable !== false) return  // an unrecoverable one counts toward closing the session: show it in full below
        }
        console.error('❌ Session error:', ev.error)
      })

      // 0.9.68: reset error counter mirror when SDK does (on speaking transition).
      // Reuses the existing agent_state_changed handler logic — fires AFTER.
      sess.on('agent_state_changed' as any, (ev: any) => {
        if (ev.newState === 'speaking' && (__ttsErrorCounter > 0 || __llmErrorCounter > 0)) {
          console.log(`📊 [COUNTER-RESET] speaking transition cleared ttsErrorCount=${__ttsErrorCounter}→0 llmErrorCount=${__llmErrorCounter}→0`)
          __ttsErrorCounter = 0
          __llmErrorCounter = 0
        }
      })

      // Capture voice mode at session creation — prevents state confusion
      // if currentVoiceMode changes between session start and crash recovery
      const sessionVoiceMode = currentVoiceMode

      // Close handler with auto-recovery for crashes (both realtime and direct modes)
      sess.on('close' as any, async (ev: any) => {
        console.log('🚪 Session closed:', ev.reason)

        // ORPHAN-BOT GUARD (fix 2026-08-01): an abrupt AgentSession close
        // (e.g. a driver tab killed → reason 'user_initiated', with NO clean
        // ParticipantDisconnected) must not leave the Recall bot stuck in-call
        // draining credits. Arm the meeting leave-grace so endMeeting() fires
        // (bot leaves + LLM released) once the room is genuinely empty. A rejoin
        // cancels it; error/disconnected closes still auto-recover below and the
        // grace is harmless there (recovery + rejoin cancels it).
        if (activeMeetingBotId) {
          console.log('📽️ Meeting active on session close — arming leave-grace (bot leaves if no user returns)')
          armMeetingLeaveGrace()
        }

        // TTS abort from user interruption — SDK already killed the session internally,
        // so we MUST recover (can't just reset state — STT pipeline is dead).
        // Log it distinctly so we know it's an interrupt recovery, not a real crash.
        const errorMsg = ev.error?.message || ev.error?.error?.message || ''
        const isTTSAbort = errorMsg.includes('aborted') || errorMsg.includes('APIUserAbortError')
        if (isTTSAbort) {
          console.log('⚠️ TTS abort from user interruption — recovering session (SDK killed it internally)')
        }

        // Auto-recover from crashes in direct/pipeline mode (includes TTS abort)
        if ((ev.reason === 'error' || ev.reason === 'disconnected')) {
          const now = Date.now()
          if (now - lastRecoveryTime < MIN_RECOVERY_INTERVAL) {
            console.log(`⚠️ Recovery too frequent — scheduling retry in ${MIN_RECOVERY_INTERVAL}ms`)
            setTimeout(async () => {
              // Re-check: if session was already recovered or user left, skip
              if (currentSession || !activeRoom || !peopleIn(activeRoom)) return
              console.log('🔄 Retrying direct mode recovery after guard interval...')
              // Trigger recovery by emitting a synthetic close
              sess.emit('close' as any, { reason: 'error' })
            }, MIN_RECOVERY_INTERVAL)
            return
          }
          lastRecoveryTime = now

          console.log(`🔄 Auto-recovering direct mode session (reason: ${ev.reason})...`)

          // Clean up dead session — match realtime recovery's thoroughness
          try { sess.removeAllListeners() } catch {}
          currentSession = null
          currentAgent = null

          // Clear stale state from crashed session
          voiceQueue.length = 0
          isProcessingQueue = false
          dropSpeech()  // the dead session's handles never finish; left in, they would hold the say pacer shut
          haikuInFlight = null
          if (researchBatchTimer) { clearTimeout(researchBatchTimer); researchBatchTimer = null }
          stopProactiveLoop()
          if (activeResearch) { activeResearch.abortController.abort(); activeResearch.cleanup(); activeResearch = null }

          try {
            // Reuse existing session ID so Claude SDK resumes where it left off
            // D7: after a switch, B may have no live id yet — resume B, not the connect-time A.
            const recoverySessionId = pickRecoverySessionId({ liveSessionId: currentLLM?.sessionId, switchedTo: currentResumeSessionId, connectTime: resumeSessionId })

            let result
            {
              // Pipeline mode: recreate PipelineDirectLLM wrapper with fast brain
              console.log('🔄 Rebuilding pipeline mode (PipelineDirectLLM + fast brain)...')
              const { createPipelineDirectLLM } = await import('./pipeline-direct-llm.js')
              const pipelineLLM = createPipelineDirectLLM({
                workingDirectory: workingDir,
                sessionBaseDir,
                mcpServers,
                hubTools,
                resumeSessionId: recoverySessionId,
                voiceMode: 'direct',
                skipTTSQueue: true,
                followThrough: true,
                ...userAgentOptions(),
                getChatHistory: () => getChatHistory(20).map(t => ({ role: t.role, content: t.text })),
                getResearchContext: () => {
                  if (activeResearch?.researchLog.length) {
                    return `Research: "${lastTaskRequest}"\n${activeResearch.researchLog.slice(-15).join('\n')}`
                  }
                  if (lastCompletedResearch && Date.now() - lastCompletedResearch.completedAt < 600000) {
                    return `[COMPLETED] "${lastCompletedResearch.task}"\n${lastCompletedResearch.researchLog.slice(-15).join('\n')}`
                  }
                },
                getAndConsumeInterruptionContext,
                getAndConsumeClientNotes,
                onFastBrainResult: onPipelineFastBrainResult,
                takeVoiceAction: takeVoiceCommand,
              })
              result = await createDirectSession(recoverySessionId, pipelineLLM)
            }
            const newSession = result.session
            const newAgent = result.agent
            currentSession = newSession
            currentAgent = newAgent

            // Re-wire event listeners on the new session
            wireSessionEvents(newSession, newAgent)

            activeSession = newSession
            await startSession(newSession, { agent: newAgent, room: activeRoom! }, () => currentLLM?.sessionId ?? null)
            currentDuck = installDuck(newSession)

            // Sync state
            agentState = 'listening'
            sendToFrontend({ type: 'agent_state', state: 'listening' })

            // Resume Claude session if one was active
            if (currentLLM?.sessionId) {
              currentLLM.setContinueSession(true)
            }

            console.log('✅ Direct mode auto-recovery complete')

            // Notify user via TTS
            try {
              const recoveredId = currentLLM?.sessionId || recoverySessionId
              if (recoveredId) {
                const conversationHistory = await getConversationHistory(recoveredId, workingDir, 10)
                const historyForScript = conversationHistory.map(e => ({ role: e.role, text: e.content }))
                newSession.say("I'm back after a brief interruption. What were we working on?", { allowInterruptions: true })
              } else {
                newSession.say('Voice session was briefly interrupted but I\'m back. What were we working on?', { allowInterruptions: true })
              }
            } catch (err) {
              console.log('⚠️ Failed to generate recovery script:', err)
              try { newSession.say('I\'m back after a brief interruption. What were we working on?', { allowInterruptions: true }) } catch {}
            }
          } catch (err) {
            console.error('❌ Direct mode auto-recovery failed:', err)
            sendToFrontend({ type: 'agent_state', state: 'error' })
          }
          return
        }
      })
    }

    // Wire events on the initial session
    wireSessionEvents(session, agent)

    // Start voice session
    console.log('🎬 Starting voice session...')

    try {
      activeSession = session
      await startSession(session, { agent, room: activeRoom! }, () => currentLLM?.sessionId ?? null)
      currentDuck = installDuck(session)
      console.log('✅ Voice session started!')
      console.log('🎤 Ready - speak to begin!\n')

      // Workspace is created later in the session_id event handler (when SDK assigns real ID)

      // Send ready signal with persistent retry
      console.log('💓 Sending agent_ready signal...')
      let readySent = false
    // (realtime provider removed)

      // Session list state — populated in two tiers (fast then full)
      let sessionsForFrontend: any[] = []
      let recentSessionId: string | null = null
      let hasRecentSession = false
      let sessionsLoaded = false

      // Tier 1: fast scan — current project only, ~5ms
      // Gives the frontend enough to show "Resume last session?" immediately.
      try {
        const recentSessions = await listSessions(workingDir)
        if (recentSessions.length > 0) {
          const top = recentSessions[0]
          recentSessionId = top.sessionId
          hasRecentSession = true
          sessionsForFrontend = [{
            sessionId: top.sessionId,
            projectSlug: top.projectPath,
            projectPath: top.projectPath,
            cwd: top.projectPath,
            timestamp: top.timestamp.toISOString(),
            lastMessage: top.lastMessage,
            messageCount: top.messageCount,
            fileSize: 0,
          }]
        }
      } catch {}

      const sendReady = async () => {
        if (readySent) return
        await sendToFrontend({
          type: 'agent_ready',
          // #87: the REAL active provider (claude / zai / openrouter / anthropic),
          // not a hardcoded 'claude' — so the model badge is honest on a fallback
          // session. Null when no model is configured at all, so the badge stays
          // neutral instead of rendering a literal "none" pill; that dead-end is
          // surfaced by the Claude sign-in flow. /health re-serves this live, which
          // is what keeps it true after a sign-in (agent_ready fires only once).
          provider: agentActiveProvider,
          voiceMode: sessionVoiceMode,
          hasRecentSession,
          recentSessionId,
          sessions: sessionsForFrontend,
          sessionsLoaded,
          preSelectedSessionId,
          mcpServers: getMcpServerStatusList(config),
          enabledMcpServers: enabledMcpNames,
          workingDirectory: workingDir,
          skills: loadSkillsList(homedir()),
          namedAgents: describeAgents(NAMED_AGENTS, userNamedAgents, userAgentRoles, false, userAgentOrigins),
          ...describeRoles(),
          keepWorking: true,
          approvalMode,
          projectMode: projectModeOf(workingDir),
        })
      }
      const readyInterval = setInterval(sendReady, 2000)
      stopReadyRetries = () => { readySent = true; clearInterval(readyInterval) }
      // Fire immediately with the fast-scanned recent session (sessionsLoaded still false)
      await sendReady()
      setTimeout(() => {
        clearInterval(readyInterval)
        console.log('✅ agent_ready retries complete')
      }, 20000)

      // Tier 2: full cross-project scan in background — no blocking
      listAllClaudeSessions().then(allSessions => {
        recentSessionId = allSessions.length > 0 ? allSessions[0].sessionId : null
        hasRecentSession = allSessions.length > 0
        sessionsForFrontend = allSessions.slice(0, 50).map(s => ({
          sessionId: s.sessionId,
          projectSlug: s.projectSlug,
          projectPath: s.projectPath,
          cwd: s.cwd,
          timestamp: s.timestamp.toISOString(),
          lastMessage: s.lastMessage,
          messageCount: s.messageCount,
          fileSize: s.fileSize,
        }))
        sessionsLoaded = true
        sendReady()
      }).catch(err => {
        console.warn('listAllClaudeSessions background load failed:', err)
        sessionsLoaded = true  // unblock frontend even on error
        sendReady()
      })

      // Stop agent_ready retries on user speech
      session.on('input_speech_started' as any, () => {
        readySent = true
        clearInterval(readyInterval)
      })

      // Greet user via TTS (delayed if resume prompt will be shown)
      // For realtime mode: use generateReply() since there's no standalone TTS
      // For direct mode: use say() which goes through the configured TTS
      const greetViaVoice = async (text: string) => {
        try { await (session as any).say(text) } catch {}
      }

      if (preSelectedSessionId && sessionExists(preSelectedSessionId, workingDir)) {
        // User pre-selected a session from the session browser — auto-resume immediately
        console.log(`📂 Auto-resuming pre-selected session: ${preSelectedSessionId}`)
        if (currentLLM) {
          currentLLM.setResumeSessionId(preSelectedSessionId)
          console.log(`🔄 Session resume configured: ${preSelectedSessionId}`)

          // DEAD-AIR FIX (0.9.264): greet IMMEDIATELY — the greeting is a static
          // string that needs nothing from the resume-prep. Previously it was
          // awaited AFTER getSessionSummary (slow on a 323MB session) + a 452-
          // artifact enumeration, so the user heard silence for ~13.7s after the
          // screen connected (measured). Now the first words play at session-
          // ready (~2s); the prep runs in the background and never blocks voice.
          try {
            await (session as any).say(RESUME_GREETING)
          } catch (err) {
            console.log('⚠️ Pre-selected session greeting failed:', err)
          }

          // Resume-prep in the BACKGROUND: session summary → index injection +
          // artifact list to the UI. None of this gates the greeting or the
          // user's first turn (the real context comes from the primed JSONL
          // resume). Best-effort; failures are non-fatal.
          void (async () => {
            try {
              // OPTIMISTIC UX (0.9.265): push the last ~20 messages straight from
              // the per-session recall store (SQLite) so the UI can show prior
              // conversation during the connect wait instead of an empty orb.
              // recentRows reads the DB directly — NO JSONL replay. Best-effort.
              try {
                const dbPath = storeExists(preSelectedSessionId!, workingDir)
                if (dbPath) {
                  const db = openStore(dbPath, { readonly: true })
                  try {
                    // Sanitized before truncation, over-fetched, chronological (L2b).
                    const priorMessages = cleanHistoryRows(n => recentRows(db, n, ['user', 'assistant']), 20, 800)
                    // Durable compaction markers ride the same push so the resumed
                    // transcript rebuilds its "Conversation compacted" rows too.
                    const compactions = readCompactionMarkers(preSelectedSessionId!, workingDir)
                    // Last few cards, without the full return text, so the push stays under the packet limit.
                    const steward = stewardPushRecords(readStewardRecords(preSelectedSessionId!, workingDir))
                    if (priorMessages.length > 0) {
                      await sendToFrontend({ type: 'prior_messages', sessionId: preSelectedSessionId, messages: priorMessages, compactions, steward })
                      console.log(`💬 Sent ${priorMessages.length} prior messages (+${compactions.length} compaction markers) from DB for optimistic UI`)
                    }
                  } finally { try { db.close() } catch {} }
                }
              } catch (e) { console.warn('⚠️ prior_messages (optimistic) failed:', e instanceof Error ? e.message : e) }

              const summary = await getSessionSummary(preSelectedSessionId!, workingDir)
              await sendToFrontend({
                type: 'session_resume_set',
                sessionId: preSelectedSessionId,
                success: true,
              })
              const preArtifacts = listWorkspaceArtifacts(workingDir, preSelectedSessionId!)
              if (preArtifacts.length > 0) {
                // Cap at 120 so the payload stays under the 49KB data-channel
                // limit (452 artifacts = 106KB was silently dropped before).
                console.log(`📁 Sending ${Math.min(preArtifacts.length, 120)}/${preArtifacts.length} workspace artifacts to frontend`)
                await sendToFrontend({
                  type: 'session_artifacts',
                  sessionId: preSelectedSessionId,
                  artifacts: preArtifacts.slice(0, 120).map(a => ({
                    filePath: a.filePath,
                    fileName: a.fileName,
                    type: a.type,
                    updatedAt: a.updatedAt,
                  })),
                })
              }
              if (summary) injectSessionIndexIntoChatCtx(currentAgent, preSelectedSessionId!, workingDir)
            } catch (err) {
              console.warn('⚠️ resume-prep (background) failed:', err instanceof Error ? err.message : err)
            }
          })()
        }
      } else if (!preSelectedSessionId && hasRecentSession && !isPhoneCaller) {
        // No pre-selected session but sessions exist — defer greeting for session gate (a phone call has none)
        console.log('⏳ Deferring greeting until session gate is completed')
      } else {
        // No sessions at all (or new session chosen) — greet as new user
        try {
          console.log('👋 Sending greeting...')
          await greetViaVoice("Hey! I'm Osborn, your AI engineer — I write, run, and ship code while you talk. What should we build today?")
          console.log('✅ Greeting sent')
        } catch (err) {
          console.log('⚠️ Greeting failed:', err)
        }
      }
      // A call has no approvals picker on screen: say which mode is on (#364).
      if (isPhoneCaller) await greetViaVoice(approvalModeAnnouncement(approvalMode, { toolsOn: PHONE_TOOLS_ENABLED, keypadOn: PHONE_KEYPAD_APPROVALS_ENABLED }))
    } catch (err) {
      console.error('❌ Failed to start session:', err)
    }
  }

  // ParticipantConnected is registered in wireRoomHandlers (delegates to
  // participantConnectedHandler above).

  const handleParticipantDisconnected = (participant: RemoteParticipant) => {
    console.log(`👋 User left: ${participant.identity}`)
    if (phoneCodeLeave(participant)) return
    // The caller hung up: the call is over (inPhoneRoom() is false from here, so the
    // next session gets tools back). Its brain is killed below, not parked, so nothing
    // it was asked on the call runs after hang-up with tools on.
    const phoneCallerLeft = participant.kind === ParticipantKind.SIP
    if (phoneCallerLeft) phoneRoomName = null
    if (phoneCallerLeft) clearPhoneCode()
    if (participant.identity === controllingUserIdentity) controllingUserIdentity = null
    cancelPendingSwitch('participant_disconnected', false)

    // Abrupt drop (no hang-up, #735): run the session-end follow-through flush now, before the brain is parked or
    // killed. Only the foreground session's items file (background slots keep theirs local, `fileableLoops`).
    // Clean End is CLIENT_INITIATED; DUPLICATE_IDENTITY is a device handoff.
    const fgSessionId = warmParkKey(currentLLM as any)
    if (fgSessionId && participant.disconnectReason !== DisconnectReason.CLIENT_INITIATED && participant.disconnectReason !== DisconnectReason.DUPLICATE_IDENTITY) {
      void launchLoopsFlush({ sessionId: fgSessionId, cwd: (currentLLM as any)?.workingDirectory || workingDir }, 'abrupt_disconnect')
    }

    // Full cleanup — stop all background work to avoid accumulating API usage
    voiceQueue.length = 0
    isProcessingQueue = false
    dropSpeech()
    clearInterruption('participant-disconnect', true); speechTimeline.reset()

    if (researchBatchTimer) { clearTimeout(researchBatchTimer); researchBatchTimer = null }
    stopProactiveLoop()
    if (activeResearch) {
      activeResearch.abortController.abort()
      activeResearch.cleanup()
      activeResearch = null
    }

    if (currentSession) {
      const sessionToClose = currentSession
      currentSession = null
      // Track async close so new connections can wait for byte stream handler to be released
      const p: Promise<void> = (async () => {
        await closeSessionBounded(sessionToClose)
        try { sessionToClose.removeAllListeners() } catch {}
        if (pendingSessionClose === p) pendingSessionClose = null
      })()
      pendingSessionClose = p
    }
    currentAgent = null

    if (activeMeetingBotId) {
      // MEETING SURVIVES A VOICE-SESSION DROP (fix 2026-08-01). The bot's brain
      // is the persistent Claude LLM; killing it on every participant blip left
      // the Recall bot permanently DEAF mid-call ("Addressed" fired but never
      // "Flushed" — currentLLM was null; proven via synthetic transcript inject).
      // Keep currentLLM alive so meeting transcripts still flush + reply
      // (speakIntoMeeting is Recall-direct, needs no LiveKit session). The
      // leave-grace below owns teardown: if the user is truly gone at 75s,
      // endMeeting() releases the LLM (its !userPresent branch). A rejoin cancels
      // the grace. DO NOT arm the 20s fast-leave here — it would destroy the room
      // before the meeting grace and orphan the bot; the meeting grace is the
      // single teardown while a meeting is live.
      console.log('📽️ Meeting active — keeping currentLLM alive across the voice-session drop (leave-grace owns teardown)')
      armMeetingLeaveGrace()
    } else if (KEEP_WARM && participant.disconnectReason === DisconnectReason.DUPLICATE_IDENTITY) {
      // DEVICE HANDOFF (keep-warm): the same identity rejoined from another
      // device, so LiveKit evicted THIS participant. It's not a session end —
      // park the brain for the incoming device's re-attach and do NOTHING
      // destructive to the room or agents; the new participant's
      // participantConnectedHandler owns continuation (re-attach or, on a
      // mismatch, it frees the warm slot). The warm watchdog is the backstop.
      console.log('🔀 [KEEP-WARM] duplicate-identity eviction — device handoff; parking brain, keeping room')
      // A call's brain parked here keeps the phone policy too, until re-attached.
      phoneParkedBrain = phoneCallerLeft ? currentLLM : null
      parkWarm('duplicate_identity')
      clearPipelineFastBrainSession()
      clearPipelineFastBrainSession()
    } else if (KEEP_WARM && currentLLM && warmParkKey(currentLLM as any) && (!phoneCallerLeft || (keepWorkingRequested && PHONE_TOOLS_ENABLED))) {
      // (A call parks only for "keep working after I hang up", and only once phone tools are on, #367.)
      // KEEP-WARM network/tab-close drop: park the subprocess instead of killing
      // it so a reconnect within the grace re-attaches with ZERO replay. We
      // STILL run the normal room teardown below — the parked brain is
      // independent of the room (no longer currentLLM, not in slots, so
      // agentsActive() is false), so releaseAgents + fast-leave free the empty
      // room with no billing burn. The warm grace/watchdog free the parked brain.
      // Parked from a call: its requests keep the phone policy until a browser or app re-attaches.
      phoneParkedBrain = phoneCallerLeft ? currentLLM : null
      parkWarm('participant_disconnected')
      clearPipelineFastBrainSession()
      clearPipelineFastBrainSession()
      releaseAgents(keepWorkingRequested) // "keep working" also keeps sessions a switch left running (#832)
      armMeetingLeaveGrace()
      // Only a hang-up (CLIENT_INITIATED) is a leave; any other drop (iOS audio interruption, network) keeps the room for the reconnect grace (#1125).
      armFastLeaveTimer(participant.disconnectReason === DisconnectReason.CLIENT_INITIATED ? POST_LEAVE_GRACE_MS : REATTACH_GRACE_MS)
      // "Keep working" chosen at End: after the teardown is armed (it checks agentsActive()).
      if (keepWorkingRequested) { keepWorkingRequested = false; keepWorkingAfterLeave() }
    } else {
      // Kill the Claude SDK subprocess BEFORE dropping the reference, otherwise the
      // persistent session keeps running tools and pushing TTS into a dead session.
      killCurrentLLM('participant_disconnected')
      currentLLM = null
      clearPipelineFastBrainSession()
      clearPipelineFastBrainSession()

      // P1 (CRITICAL FOR COST): the human left a non-meeting session. Clear the
      // host anchor AND hard-kill every background slot so their subprocesses
      // stop burning tokens. agentsActive() keeps the room alive on the host +
      // slots, so this is the ONLY safe place to release them — leaving a slot
      // alive here would defeat the empty-room teardown timers entirely.
      releaseAgents()

      // Auto-leave path for a NON-meeting session. 0.9.83: a real session just
      // ended → use the FAST leave (~20s), not the 3-min alone grace. Fires even
      // on an abrupt tab close; cancelled if a user rejoins within the grace.
      armMeetingLeaveGrace()   // no-op when no meeting, kept for symmetry
      armFastLeaveTimer()
    }

    // Tear down IDE if one is running — user has disconnected, no point keeping
    // code-server alive for a departed session.
    if (ideCodeServerProc) {
      stopIde()
    }

    console.log('⏳ Waiting for new user...\n')
  }

  const handleDataReceived = async (payload: Uint8Array, participant: RemoteParticipant | undefined, kind: unknown, topic: string | undefined) => {
    if (topic !== 'user-input') return

    try {
      const data = JSON.parse(new TextDecoder().decode(payload))
      console.log('📨 Data:', data.type)

      const OTHER_DEVICE = 'Another device controls this session'
      const senderCheck = checkControlSender(String(data.type), participant?.identity, controllingUserIdentity)
      if (!senderCheck.ok) {
        console.warn(`🚫 Dropped ${data.type}: ${senderCheck.reason}`)
        // A store request waits for its reply (the chat's askAgent): answer the sender now.
        if (Object.hasOwn(STORE_REPLY_TYPES, data.type) && participant?.identity) {
          await sendToFrontend({ type: STORE_REPLY_TYPES[data.type], success: false, error: OTHER_DEVICE }, participant.identity)
        }
        // A refused mode change: that tab's picker shows the mode that is really on.
        if (data.type === 'set_project_mode' && participant?.identity) {
          await sendToFrontend({ type: 'project_mode', mode: projectModeOf(workingDir), error: OTHER_DEVICE }, participant.identity)
        }
        if (data.type === 'set_approval_mode' && participant?.identity) {
          await sendToFrontend({ type: 'approval_mode', mode: approvalMode, error: OTHER_DEVICE }, participant.identity)
        }
        if (data.type === 'attention_suggest' && participant?.identity) {
          await sendToFrontend(attentionCards(data.id, { notes: [OTHER_DEVICE] }), participant.identity)
        }
        return
      }
      await dispatchAction(data, { sender: participant?.identity })
    } catch {}
  }

  // The room publish, under a name dispatchAction's `reply` can shadow.
  const publishToRoom = sendToFrontend

  /**
   * Runs one app command (a data-channel message whose sender already passed
   * checkControlSender). A phone call's voice actions (#367) run
   * the same code through here, restricted to PHONE_ACTION_TYPES. `reply`
   * receives what would go to the frontend (default: the room), so a call can
   * speak the result.
   */
  const dispatchAction = async (data: any, opts: { sender?: string; reply?: typeof sendToFrontend } = {}) => {
    const sendToFrontend = opts.reply ?? publishToRoom
    try {
      if (data.type === 'claude_auth_code' && pendingAuthSubmitCode) {
        console.log('🔑 Received auth code from frontend')
        sendToFrontend({ type: 'claude_auth_submitting', message: 'Submitting code to Claude CLI...' })
        pendingAuthSubmitCode(data.code)
      } else if (data.type === 'claude_auth_start') {
        // On-demand Claude sign-in. When a fallback key exists the join path
        // skips the blocking OAuth (claude_auth_optional), so this is the only
        // way to start it. Owner-gated via CONTROL_MESSAGE_TYPES.
        const authSend = (type: string, payload: unknown) => sendAuthEvent(type, payload, sendToFrontend)
        if (pendingAuthSubmitCode && !isOnDemandAuthInFlight()) {
          // The join-path flow is already running — re-deliver its state.
          console.log('🔑 claude_auth_start: join-path flow in flight — replaying state')
          replayInFlightAuth(authSend)
        } else {
          // Not awaited: done only settles when the user finishes (or the 5-min
          // timeout), and this handler must stay responsive (claude_auth_code).
          const { started, result } = startClaudeAuthOnDemand(authSend, {
            get: () => pendingAuthSubmitCode,
            set: (fn) => { pendingAuthSubmitCode = fn },
          })
          if (!started) {
            replayInFlightAuth(authSend)
          } else {
            console.log('🔑 claude_auth_start: starting on-demand Claude OAuth')
            void result.then(({ fallbackCleared }) => {
              // Only when a fallback redirect was actually active: live persistent
              // sessions restart BEFORE their next turn (deferred — a streaming
              // turn finishes normally), resuming the same sessionId on Claude.
              if (!fallbackCleared) return
              // Publish the new tier and drop the dead one's verdict BEFORE the
              // respawn, or /health keeps serving {provider:'zai', status:'expired'}
              // and the UI claims "The session can't answer" while Claude answers
              // fine. fallbackCleared is only reachable once Claude auth really
              // exists (every other outcome of the flow rejects), including the
              // CLI/Keychain case that isClaudeAuthenticated() cannot see.
              agentActiveProvider = 'claude'
              startKeyHealthProbe()
              requestAuthRestart()
            })
          }
        }
      } else if (data.type === 'permission_response') {
        // Settles only the request the click was for (requestId); the always-allow
        // scope comes from that pending request, not from anything the client sent.
        // A client older than request ids sends none: answerPendingWithoutId (live
        // session's sole pending request only, Always as allow-once).
        const answer = data.response
        const known = answer === 'allow' || answer === 'deny' || answer === 'always_allow'
        const liveId = (currentLLM as any)?.getPendingPermission?.()?.requestId
        const settled = known && (data.requestId === undefined
          ? answerPendingWithoutId(currentLLM as any, warmLLM as any, answer)
          : settlePendingPermission(answer, data.requestId))
        if (settled && data.requestId === undefined) settlePermissionPush(liveId)
        if (settled) {
          console.log(`✅ Permission: ${answer}${data.requestId === undefined ? ' (no request id: live request, once)' : ''}`)
        } else {
          console.log(`🚫 Permission ${answer} ignored: request ${String(data.requestId ?? 'unnamed')} is not pending`)
        }
      } else if (data.type === 'set_approval_mode') {
        // The app's approvals picker (#364). Saved on the agent, so phone calls and
        // the next browser session use it too. Echoed so every client shows it.
        if (isApprovalMode(data.mode)) {
          approvalMode = data.mode
          const saved = writeApprovalMode(data.mode)
          console.log(`🛡️ Approval mode: ${data.mode}${saved ? '' : ' (not saved: config.yaml unreadable)'}`)
        }
        sendToFrontend({ type: 'approval_mode', mode: approvalMode })
      } else if (data.type === 'set_project_mode') {
        // The project's privacy picker (#688, #663). Saved per project folder; echoed so every client shows it.
        let error: string | undefined
        if (isProjectMode(data.mode)) {
          const saved = writeProjectMode(workingDir, data.mode)
          console.log(`🕶️ Project mode: ${data.mode}${saved ? '' : ' (not saved: config.yaml unreadable)'}`)
          if (!saved) error = 'config.yaml could not be written'
          // Public with no confirmed server link files nothing (#653): offer the link now, if items wait.
          else if (data.mode === 'public') { linkOfferAt.delete(workingDir); void offerProjectLinkOnce({ force: true }) }
        }
        sendToFrontend({ type: 'project_mode', mode: projectModeOf(workingDir), error })
      } else if (data.type === 'favorite_changed') {
        // L2b (UI#21): a favorite is a UI action, not something the user said.
        // Queue it as hidden context for the next real user turn; no reply, no
        // user_transcript echo, no JSONL user turn of its own.
        const change = parseFavoriteChanged(data)
        if (change) {
          clientNotes.favoriteChanged(change)
          console.log(`⭐ favorite_changed: ${change.fileName} → ${change.favorited ? 'on' : 'off'} (queued as context)`)
        }
      } else if (data.type === 'user_text' && currentSession) {
        // Backward compat: older frontends send a favorite as user_text
        // "[time: …] [favorited] The user favorited the file X." — route it to
        // the same context queue instead of starting a user turn.
        const legacyFavorite = parseLegacyFavoriteNotice(String(data.content || ''))
        if (legacyFavorite && !(Array.isArray(data.files) && data.files.length)) {
          clientNotes.favoriteChanged(legacyFavorite)
          console.log(`⭐ legacy [favorited] user_text → context note: ${legacyFavorite.fileName}`)
          return
        }
        // Build message content — include attached files (URLs, text content)
        let fullContent = String(data.content || '')
        const files = data.files as Array<{ name: string; type: string; content?: string; url?: string }> | undefined
        if (files && files.length > 0) {
          for (const f of files) {
            if (f.url) {
              fullContent += `\n\n[${f.type === 'image' ? 'Image' : 'File'}: ${f.name}](${f.url})`
            } else if (f.type === 'text' && f.content) {
              fullContent += `\n\n[File: ${f.name}]\n${f.content}`
            } else if (f.type === 'image' && f.content) {
              fullContent += `\n\n[Image attached: ${f.name}]`
            }
          }
          console.log(`📝 Text + ${files.length} file(s) (${fullContent.length} chars): "${fullContent}"`)
        } else {
          console.log(`📝 Text (${fullContent.length} chars): "${fullContent}"`)
        }
        // The session echoes this item as user_transcript; carry the frontend's
        // clientMsgId (bubble dedupe) and the attachment blocks onto that echo.
        typedEchoes.register(fullContent, data.clientMsgId, fullContent.slice(String(data.content || '').length))
        // A typed turn means the UI is live — stop agent_ready retries (they
        // reset UI state every 2s and, after a switch, name the old session).
        stopReadyRetries?.()
        // Skip interrupt for Gemini — disrupts state machine (hangs in speaking state)
        if (true) {  // always non-gemini in pipeline mode
          currentSession.interrupt()
        }
        await currentSession.generateReply({ userInput: fullContent })
      }
      // ============================================================
      // SESSION MANAGEMENT HANDLERS
      // ============================================================
      else if (data.type === 'list_sessions') {
        // List available sessions across all Claude projects
        console.log('📋 Listing available sessions (all projects)...')
        try {
          const sessions = await listAllClaudeSessions()
          await sendToFrontend({
            type: 'sessions_list',
            // See `/sessions` HTTP handler — baseCwd is the agent's
            // workingDir, the base layer the dashboard groups against.
            // Sent here too so the in-chat session list grouping stays
            // consistent with the dashboard's grouping.
            baseCwd: workingDir,
            sessions: sessions.map(sessionListEntry),
            count: sessions.length,
          })
        } catch (err) {
          console.error('Failed to list sessions:', err)
          await sendToFrontend({
            type: 'sessions_list',
            sessions: [],
            count: 0,
            error: 'Failed to list sessions',
          })
        }
      }
      else if (data.type === 'resume_session' && currentLLM) {
        // Lightweight: set resume ID and send artifacts to frontend only
        // Context injection (generateReply) happens in session_selected handler
        // to avoid double generateReply calls that cause timeouts
        const sessionId = data.sessionId as string
        if (sessionId && liveSwitchNeeded(sessionId)) {
          // A live query runs another session: switch for real (#74).
          await requestSessionSwitch(sessionId, typeof data.workingDirectory === 'string' ? data.workingDirectory : undefined, { force: !!data.force, origin: 'resume_session' })
        } else if (sessionId && sessionExists(sessionId, workingDir)) {
          currentLLM.setResumeSessionId(sessionId)
          currentResumeSessionId = sessionId
          console.log(`🔄 Will resume session: ${sessionId}`)

          await sendToFrontend({
            type: 'session_resume_set',
            sessionId,
            success: true,
          })

          // Send existing session artifacts to frontend (session-scoped)
          const artifacts = listWorkspaceArtifacts(workingDir, sessionId)
          if (artifacts.length > 0) {
            console.log(`📁 Sending ${artifacts.length} session artifacts to frontend`)
            await sendToFrontend({
              type: 'session_artifacts',
              sessionId,
              artifacts: artifacts.map(a => ({
                filePath: a.filePath,
                fileName: a.fileName,
                type: a.type,
                updatedAt: a.updatedAt,
              }))
            })
          }
        } else {
          // Try to find the session in any slug directory
          let found = false
          const projectsDir = join(homedir(), '.claude', 'projects')

          if (existsSync(projectsDir)) {
            const slugDirs = readdirSync(projectsDir)
            for (const slug of slugDirs) {
              const candidate = join(projectsDir, slug, `${sessionId}.jsonl`)
              if (existsSync(candidate)) {
                // Recover the original path from the slug
                const recoveredPath = slug.replace(/^-/, '/').replace(/--/g, '/.').replace(/-/g, '/')
                if (recoveredPath && recoveredPath !== '/') {
                  mkdirSync(recoveredPath, { recursive: true })
                  workingDir = recoveredPath
                  currentLLM.setWorkingDirectory(recoveredPath)
                  console.log(`🔄 Found session in slug ${slug}, using path: ${recoveredPath}`)
                  found = true

                  // Proceed with the same success path
                  currentLLM.setResumeSessionId(sessionId)
                  currentResumeSessionId = sessionId
                  console.log(`🔄 Will resume session: ${sessionId}`)

                  await sendToFrontend({
                    type: 'session_resume_set',
                    sessionId,
                    success: true,
                  })
                  await sendToFrontend({ type: 'project_mode', mode: projectModeOf(workingDir) })

                  const artifacts = listWorkspaceArtifacts(workingDir, sessionId)
                  if (artifacts.length > 0) {
                    console.log(`📁 Sending ${artifacts.length} session artifacts to frontend`)
                    await sendToFrontend({
                      type: 'session_artifacts',
                      sessionId,
                      artifacts: artifacts.map(a => ({
                        filePath: a.filePath,
                        fileName: a.fileName,
                        type: a.type,
                        updatedAt: a.updatedAt,
                      }))
                    })
                  }
                  break
                }
              }
            }
          }

          if (!found) {
            console.error(`❌ Session not found: ${sessionId}`)
            await sendToFrontend({
              type: 'session_resume_set',
              sessionId,
              success: false,
              error: 'Session not found',
            })
          }
        }
      }
      else if (data.type === 'continue_session' && currentLLM) {
        const recentId = await getMostRecentSessionId(workingDir)
        if (recentId && liveSwitchNeeded(recentId)) {
          await requestSessionSwitch(recentId, workingDir, { origin: 'continue_session' })
        } else if (recentId) {
          currentLLM.setResumeSessionId(recentId)
          currentResumeSessionId = recentId
          console.log(`🔄 Continuing most recent session: ${recentId}`)

          const summary = await getSessionSummary(recentId, workingDir)

          await sendToFrontend({
            type: 'session_resume_set',
            sessionId: recentId,
            success: true,
          })

          // Send existing session artifacts to frontend (session-scoped)
          const artifacts = listWorkspaceArtifacts(workingDir, recentId)
          if (artifacts.length > 0) {
            console.log(`📁 Sending ${artifacts.length} session artifacts to frontend`)
            await sendToFrontend({
              type: 'session_artifacts',
              sessionId: recentId,
              artifacts: artifacts.map(a => ({
                filePath: a.filePath,
                fileName: a.fileName,
                type: a.type,
                updatedAt: a.updatedAt,
              }))
            })
          }

          if (currentSession && summary) {
            try {
              await (currentSession as any).say("Continuing where we left off.")
            } catch (err) {
              console.log('⚠️ Context injection failed:', err)
            }
            injectSessionIndexIntoChatCtx(currentAgent, recentId, workingDir)
          }
        } else {
          console.log('📋 No previous sessions found - starting fresh')
          await sendToFrontend({
            type: 'session_resume_set',
            sessionId: null,
            success: false,
            error: 'No previous sessions found',
          })
        }
      }
      else if (data.type === 'switch_session' && currentLLM) {
        // Switch to a different session mid-conversation (#74). Single executor:
        // resolves the target's project dir, runs it now when idle, defers it
        // until the current turn finishes when busy (unless force), rejects in a
        // meeting / when the target is busy in the background / on a pending
        // permission. Replies: session_switched | session_switch_pending |
        // session_switch_cancelled.
        const sessionId = data.sessionId as string
        const hint = typeof data.workingDirectory === 'string' ? data.workingDirectory : undefined
        await requestSessionSwitch(sessionId, hint, { force: !!data.force, origin: 'switch_session', reply: sendToFrontend })
      }
      else if (data.type === 'get_busy') {
        // End asks before hanging up: a busy agent may keep working (keep_working).
        // Offered only when the hang-up will park the brain (the KEEP_WARM branch of
        // the disconnect handler) and it is working, not just waiting on an approval.
        const busy = (currentLLM as any)?.busyState?.()
        const parks = KEEP_WARM && !activeMeetingBotId && !!warmParkKey(currentLLM as any)
        await sendToFrontend({ type: 'busy_state', idle: ((busy?.idle ?? true) || !!busy?.permissionPending) && !demotedBusy(), capMin: parks ? IDLE_EXIT_GRACE_MS / 60000 : 0, phone: isWatchBridgeEnabled() }, opts.sender)
      }
      else if (data.type === 'attention_suggest') {
        // Attention funding (#575): only when the streamer asks, never on a timer. The card
        // answers with the text it was sent matched to open issues that need help.
        const cards = (r: Parameters<typeof attentionCards>[1]) => sendToFrontend(attentionCards(data.id, r), opts.sender)
        try {
          // Trust-boundary guards only: the chat (recent-talk.ts) already trims to its newest 4000 characters.
          const topic = typeof data.topic === 'string' ? data.topic.trim().slice(0, 200) : ''
          const talk = typeof data.text === 'string' ? data.text.slice(0, 4000) : ''
          if (!topic) await cards({ notes: ['Give a topic.'] })
          else if (!talk) await cards({ notes: ['Say something first, then ask again.'] })
          else {
            const r = await suggestFromTalk(talk, topic)
            await cards({ ok: true, author: r.result.author, review: r.result.review, notes: r.notes })
          }
        } catch (e: any) {
          await cards({ notes: [String(e?.message || e).slice(0, 200)] })
        }
      }
      else if (data.type === 'keep_working') {
        keepWorkingRequested = true
        console.log('🏃 [KEEP-WORKING] requested — the next hang-up keeps the agent working')
      }
      else if (data.type === 'rewind_files_preview' || data.type === 'rewind_files_confirm') {
        // File restore to a chat moment (#779): a dry run shows what would change; only a
        // confirm for the same restore point, soon after, on an idle session, rewinds.
        const id = typeof data.checkpointId === 'string' ? data.checkpointId : ''
        const llm: any = currentLLM
        const reply = (r: Record<string, unknown>) => sendToFrontend({ ...r, checkpointId: id }, opts.sender)
        if (!id || typeof llm?.previewRewind !== 'function') await reply({ type: 'rewind_files_result', ok: false, error: 'No live session to restore.' })
        else if (data.type === 'rewind_files_preview') {
          const idle = llm.busyState?.()?.idle ?? false
          const p = idle ? await llm.previewRewind(id) : { canRewind: false, error: 'The agent is working. Wait for it to finish, then preview.' }
          if (p.canRewind) rewindPreviewed = { id, at: Date.now(), files: dryRunKey(p) }
          await reply({ type: 'rewind_files_preview_result', ...p })
        } else {
          const idle = () => llm.busyState?.()?.idle ?? false
          const idleBefore = idle()
          const fresh = rewindPreviewed && idleBefore ? await llm.previewRewind(id) : null
          const step = confirmGate(rewindPreviewed, id, Date.now(), idleBefore, fresh, idle())
          if (step === 'go') {
            rewindPreviewed = null
            const ok = await llm.rewindToPrompt?.(id)
            if (ok) clientNotes.filesRestored(ok.filesChanged ?? [])
            console.log(`🔄 [REWIND] files restored to ${id.substring(0, 8)}: ${ok ? `${ok.filesChanged?.length ?? 0} changed, ${ok.skippedLinks ?? 0} links skipped` : false}`)
            await reply({ type: 'rewind_files_result', ok: !!ok, skippedLinks: ok ? ok.skippedLinks : undefined, error: ok ? undefined : 'The restore failed.' })
          } else {
            if (step === 'files_changed') rewindPreviewed = null
            await reply({ type: 'rewind_files_result', ok: false, error: {
              preview_first: `Preview the restore first; it expires after ${REWIND_PREVIEW_TTL_MS / 60_000} minutes.`,
              busy: 'The agent is working. Wait for it to finish, then preview again.',
              files_changed: 'Files changed since the preview. Preview again.',
            }[step] })
          }
        }
      }
      else if (data.type === 'cancel_session_switch') {
        if (pendingSwitch) cancelPendingSwitch('user_cancelled')
        else await sendToFrontend({ type: 'session_switch_cancelled', sessionId: (data.sessionId as string) || null, reason: 'nothing_pending' })
      }
      else if (data.type === 'get_current_session' && currentLLM) {
        // Get current session ID
        await sendToFrontend({
          type: 'current_session',
          sessionId: currentLLM.sessionId,
          isResumingSession: currentLLM.isResumingSession,
        })
      }
      else if (data.type === 'get_session_artifacts') {
        const sessionId = data.sessionId as string
        if (sessionId) {
          const artifacts = listWorkspaceArtifacts(workingDir, sessionId)
          console.log(`📁 Sending ${artifacts.length} session artifacts for ${sessionId.substring(0, 8)}`)
          await sendToFrontend({
            type: 'session_artifacts',
            sessionId,
            artifacts: artifacts.map(a => ({
              filePath: a.filePath,
              fileName: a.fileName,
              type: a.type,
              updatedAt: a.updatedAt,
            }))
          })
        }
      }
      // ============================================================
      // SESSION GATE HANDLER (initial session selection before voice)
      // ============================================================
      else if (data.type === 'get_plan_file') {
        const filePath = data.filePath as string
        // SECURITY: same reachable read-only primitive as get_research_artifact —
        // gate the plan dir with a resolve+root-prefix check, not a substring.
        if (filePath && isSafeArtifactPath(filePath, ['plans'])) {
          try {
            const fs = await import('fs')
            const content = fs.readFileSync(filePath, 'utf-8')
            await sendToFrontend({ type: 'plan_file_content', filePath, content, fileName: filePath.split('/').pop() })
          } catch (err) {
            await sendToFrontend({ type: 'plan_file_content', filePath, content: '', error: (err as Error).message })
          }
        }
      }
      else if (data.type === 'get_research_artifact') {
        const filePath = data.filePath as string
        // SECURITY: resolve + canonicalize + root-prefix check (NOT a substring
        // test). This handler is read-only and reachable by ANY room participant,
        // so a substring gate let `…/osb/../../../etc/passwd` be read + uploaded.
        if (filePath && isSafeArtifactPath(filePath)) {
          try {
            const fs = await import('fs')
            const path = await import('path')
            const fileName = filePath.split('/').pop() || ''
            const ext = fileName.split('.').pop()?.toLowerCase() || ''
            const isImage = ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)
            const mimeByExt: Record<string, string> = {
              png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
              gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf',
              html: 'text/html', md: 'text/markdown', txt: 'text/plain',
              json: 'application/json',
            }
            const mimeType = mimeByExt[ext] || 'application/octet-stream'

            // Strategy: upload the file to Supabase Storage via the frontend's
            // /api/upload route and send back just the URL. This mirrors the
            // existing frontend→agent attachment flow (where the browser uploads
            // user attachments to Supabase and passes URLs to the agent). For
            // the reverse direction we do the same: URLs are ~100 bytes, so
            // the LiveKit data channel stays healthy regardless of file size.
            //
            // Fallback to inline send if OSBORN_FRONTEND_URL isn't configured
            // OR the upload fails — with a small size cap so we don't kill the
            // publisher PC with a 480KB payload (see earlier career-ops bug).
            const FRONTEND_URL = process.env.OSBORN_FRONTEND_URL || process.env.NEXT_PUBLIC_FRONTEND_URL || ''
            const MAX_INLINE_BYTES = 30_000 // fallback-only cap

            let uploadedUrl: string | null = null
            if (FRONTEND_URL) {
              try {
                const buf = fs.readFileSync(filePath)
                const form = new FormData()
                form.append('file', new Blob([buf as any], { type: mimeType }), fileName)
                form.append('folder', 'artifacts')
                // Pass userId + sessionId so /api/upload can place the file
                // under `{userId}/{sessionId}/...` in Supabase Storage for
                // easy ownership queries and future RLS policies. Both are
                // optional — route falls back to `artifacts/...` if missing.
                if (currentUserId) form.append('userId', currentUserId)
                // Prefer the live resume session id (updated by session
                // switches), fall back to whatever SDK session id the LLM
                // reports, fall back to empty.
                const uploadSessionId = currentResumeSessionId
                  || (currentLLM as any)?.sessionId
                  || ''
                if (uploadSessionId) form.append('sessionId', uploadSessionId)
                const r = await fetch(`${FRONTEND_URL.replace(/\/$/, '')}/api/upload`, {
                  method: 'POST', body: form,
                  signal: AbortSignal.timeout(15_000),
                })
                if (r.ok) {
                  const j = await r.json() as { success?: boolean; url?: string; error?: string }
                  if (j.success && j.url) {
                    uploadedUrl = j.url
                    console.log(`☁️ Uploaded artifact to Supabase: ${fileName} (${(buf.length / 1024).toFixed(0)}KB) → ${j.url.substring(0, 80)}...`)
                  } else {
                    console.warn(`⚠️ Upload failed for ${fileName}: ${j.error || 'unknown'}`)
                  }
                } else {
                  console.warn(`⚠️ Upload HTTP ${r.status} for ${fileName}`)
                }
              } catch (err) {
                console.warn(`⚠️ Upload threw for ${fileName}:`, (err as Error).message)
              }
            }

            if (uploadedUrl) {
              // Success path — send URL, no inline content.
              await sendToFrontend({
                type: 'research_artifact_content',
                filePath, fileName, url: uploadedUrl,
                isImage, mimeType,
              })
            } else if (isImage) {
              // Fallback: inline image (with size cap)
              const stats = fs.statSync(filePath)
              const base64Size = Math.ceil(stats.size * 4 / 3)
              if (base64Size > MAX_INLINE_BYTES) {
                console.log(`⚠️ Artifact too large for inline fallback: ${fileName} (${(base64Size / 1024).toFixed(0)}KB base64) — sending truncation notice`)
                await sendToFrontend({ type: 'research_artifact_content', filePath, content: '', fileName, isImage: false, truncated: true, originalSize: stats.size })
              } else {
                const base64 = fs.readFileSync(filePath, 'base64')
                await sendToFrontend({ type: 'research_artifact_content', filePath, content: base64, fileName, isImage: true, mimeType })
              }
            } else {
              // Fallback: inline text (with size cap)
              const content = fs.readFileSync(filePath, 'utf-8')
              if (Buffer.byteLength(content, 'utf-8') > MAX_INLINE_BYTES) {
                const truncated = content.substring(0, 5_000)
                console.log(`⚠️ Artifact too large for inline fallback: ${fileName} (${(Buffer.byteLength(content, 'utf-8') / 1024).toFixed(0)}KB) — sending truncated preview`)
                await sendToFrontend({ type: 'research_artifact_content', filePath, content: truncated, fileName, isImage: false, truncated: true, originalSize: Buffer.byteLength(content, 'utf-8') })
              } else {
                await sendToFrontend({ type: 'research_artifact_content', filePath, content, fileName, isImage: false })
              }
            }
          } catch (err) {
            await sendToFrontend({ type: 'research_artifact_content', filePath, content: '', error: (err as Error).message })
          }
        }
      }
      // ============================================================
      // MCP SERVER TOGGLE HANDLERS
      // ============================================================
      else if (data.type === 'mcp_toggle' && currentLLM) {
        const serverKey = data.serverKey as string
        const enabled = data.enabled as boolean
        console.log(`🔌 MCP toggle: ${serverKey} → ${enabled ? 'ON' : 'OFF'}`)

        if (enabled) {
          try {
            // Check if this is a Smithery HTTP server — use proxy to bypass SDK bug
            const catalogEntry = MCP_CATALOG.find(e => e.serverKey === serverKey)
            const isSmitheryServer = catalogEntry?.url && isSmitheryUrl(catalogEntry.url)

            if (isSmitheryServer && catalogEntry?.url) {
              // Smithery cloud server: use in-process proxy (bypasses SDK HTTP bug #18296)
              const parsed = parseSmitheryUrl(catalogEntry.url)
              if (parsed) {
                const proxyConfig = await createSmitheryProxy({
                  name: serverKey,
                  namespace: parsed.namespace,
                  connectionId: parsed.connectionId,
                })
                currentLLM.enableMcpServer(serverKey, proxyConfig)
                await announceViaVoice(`${serverKey} tools enabled.`)
              } else {
                throw new Error(`Could not parse Smithery URL: ${catalogEntry.url}`)
              }
            } else {
              // Non-Smithery server: use standard config (stdio or direct http)
              const serverConfigs = buildMcpServersForKeys(config, [serverKey])
              const serverConfig = serverConfigs[serverKey]
              if (serverConfig) {
                currentLLM.enableMcpServer(serverKey, serverConfig)
                await announceViaVoice(`${serverKey} tools enabled.`)
              } else {
                throw new Error('Server configuration not found')
              }
            }
          } catch (err) {
            const errorMsg = err instanceof SmitheryAuthorizationError
              ? `OAuth required: ${err.authorizationUrl}`
              : (err as Error).message
            console.error(`❌ MCP toggle failed for ${serverKey}: ${errorMsg}`)
            await sendToFrontend({
              type: 'mcp_toggle_result',
              serverKey,
              success: false,
              error: errorMsg,
            })
          }
        } else {
          await destroySmitheryProxy(serverKey) // Clean up proxy if exists
          currentLLM.disableMcpServer(serverKey)
          await announceViaVoice(`${serverKey} tools disabled.`)
        }

        // Send updated status back
        await sendToFrontend({
          type: 'mcp_toggle_result',
          serverKey,
          enabled,
          success: true,
          mcpServers: getMcpServerStatusList(config),
          enabledKeys: currentLLM.getEnabledMcpServerKeys(),
        })
      }
      else if (data.type === 'get_mcp_status') {
        // Frontend requesting current MCP status
        const statusList = getMcpServerStatusList(config)
        const enabledKeys = currentLLM?.getEnabledMcpServerKeys() || []
        // Merge runtime enabled state into status list
        const mergedStatus = statusList.map(s => ({
          ...s,
          enabled: enabledKeys.includes(s.serverKey),
        }))
        await sendToFrontend({
          type: 'mcp_status',
          mcpServers: mergedStatus,
          enabledKeys,
        })
      }
      else if (data.type === 'get_skills') {
        await sendToFrontend({
          type: 'skills_status',
          skills: loadSkillsList(homedir()),
        })
      }
      else if (data.type === 'set_agents') {
        // Per-user named agents from the DB (frontend fetches its user_agents
        // rows and sends them here after agent_ready, and again after edits).
        // Added beside the core agents, applied via setAgents(). SDK
        // constraint: takes effect at the next query cold start — a live
        // subprocess keeps the agents it started with.
        const parsed = parseUserAgents(data.agents, NAMED_AGENTS)
        for (const d of parsed.dropped) {
          const key = `${d.name}: ${d.reason}`
          if (loggedDroppedAgents.has(key)) continue
          loggedDroppedAgents.add(key)
          console.warn(`🤖 set_agents: '${d.name}' dropped — ${d.reason}`)
        }
        userNamedAgents = Object.keys(parsed.agents).length ? parsed.agents : null
        userAgentRoles = parsed.roles
        userAgentOrigins = parsed.origins
        // Turbo preference from the frontend (sourced from user_settings DB row).
        turboMode = !!data.turbo
        // applyTurbo wraps AFTER the merge so custom models also get overridden.
        const merged = applyTurbo(mergeAgents<any>(NAMED_AGENTS, userNamedAgents), turboMode)
        ;(currentLLM as any)?.setTurbo?.(turboMode)
        ;(currentLLM as any)?.setAgents?.(userNamedAgents || turboMode ? merged : undefined, userAgentRoles)
        console.log(`🤖 set_agents: ${Object.keys(parsed.agents).length} user agent(s) → effective [${Object.keys(merged).join(', ')}]`)
        await sendToFrontend({ type: 'agents_status', agents: describeAgents(NAMED_AGENTS, userNamedAgents, userAgentRoles, false, userAgentOrigins), ...describeRoles() })
      }
      // The chat's skill actions go to the agent it is connected to (LAN, tunnel or cloud);
      // Settings, which has no room, uses the /skills/* routes. Both call changeSkill.
      else if (data.type === 'skill_get') {
        const out = readUserSkill(homeSkillsDir(), data.name)
        await sendToFrontend({ type: STORE_REPLY_TYPES.skill_get, ...('error' in out ? { name: storeName(data.name), error: out.error } : out) })
      }
      else if (data.type === 'skill_add' || data.type === 'skill_fork' || data.type === 'skill_remove') {
        const op = data.type === 'skill_add' ? 'add' : data.type === 'skill_fork' ? 'fork' : 'remove'
        const out = changeSkill(op, data.name, op === 'add' ? data.content : data.to)
        const result = { type: STORE_REPLY_TYPES[data.type], success: 'ok' in out, ...('error' in out ? { error: out.error } : {}) }
        // A skill list over the data-channel cap is dropped: the result still goes out without it.
        if (!await sendToFrontend({ ...result, skills: loadSkillsList(homedir()) })) await sendToFrontend(result)
      }
      else if (data.type === 'get_agent_prompt') {
        // A built-in agent's prompt for View / Fork in the chat (the listing never carries prompts).
        const name = String(data.name || '')
        await sendToFrontend({ type: STORE_REPLY_TYPES.get_agent_prompt, name, prompt: coreRole(name, NAMED_AGENTS) ? (NAMED_AGENTS as Record<string, { prompt: string }>)[name].prompt : null })
      }
      // What the user is watching (#836): hold spoken replies while media plays; the held text replays when it stops.
      else if (data.type === 'user_attention' && speechTimelineHold()) {  // kill switch off: behaviour unchanged
        if (attention.set(parseAttention(data))) releaseHeldText()
        else if (attention.holding()) {
          // A report that stops coming (dropped connection) lapses after the TTL: replay then.
          if (attentionLapse) clearTimeout(attentionLapse)
          attentionLapse = setTimeout(releaseHeldText, ATTENTION_TTL_MS + 250)
        }
      }
      // Noise cancellation (noise gate) — UI toggle. Meeting chunks auto-engage
      // it pipeline-side; this is the explicit button next to mute.
      // FORWARD COUPLING: the agent's loaded meeting skill already knows how to
      // enter meeting-mode behavior on its own (it auto-detects multi-speaker
      // rooms without Recall) — so the toggle also tells the agent, via a
      // non-interrupting [SYSTEM note (never priority 'now'), to switch its
      // conversational behavior in the same direction.
      else if (data.type === 'noise_cancel') {
        const turningOn = !!data.enabled
        setNoiseGate(turningOn, { quiet: false })
        await sendToFrontend({ type: 'noise_cancel_state', enabled: noiseGate.enabled, reason: noiseGate.reason })
      }
      // Tombstone recovery — "send anyway" on a gate-dropped utterance. The text
      // is allow-listed for one pass so the gate can't re-drop it.
      else if (data.type === 'gate_send_anyway' && currentLLM) {
        const text = String(data.text || '').trim()
        if (text) {
          noiseGate.allowOnce(text)
          try { (currentLLM as any).sendPrompt?.(text) } catch {}
        }
      }
      // Feature B — per-flow stop (does NOT affect other running flows).
      // Real now: stopAgent resolves agent_id → SDK task_id and issues
      // query.stopTask (perTaskStopAffordance pairing). `stopped` is truthful —
      // false means no live task matched (ghost/stale row), card still clears.
      else if (data.type === 'stop_dispatch' && currentLLM) {
        const agentId = String(data.agentId)
        let stopped = false
        try { stopped = !!(await currentLLM.stopAgent?.(agentId)) } catch {}
        // Only mark the row terminal when a task was ACTUALLY stopped — an
        // unmatched id means the sub-agent (if any) is still running and its
        // own SubagentStop must land on a live row, not one pre-marked failed.
        if (stopped) {
          try { statusManager.upsertDispatch(agentId, { dispatchState: 'failed', artifact: 'stopped by user' }) } catch {}
        }
        // Always confirm so frontend clears the card (covers ghost/stale flows too).
        // runningTasks lets the frontend tell a ghost row (0 → safe to clear)
        // from a live-but-uncorrelated runaway (>0 → keep the row visible).
        const runningTasks = (() => { try { return currentLLM.getRunningTasks?.()?.length ?? 0 } catch { return 0 } })()
        await sendToFrontend({ type: 'agent_stopped', agent_id: agentId, stopped, runningTasks })
      }
      else if (data.type === 'join_meeting') {
        const meetingUrl = data.url as string
        if (meetingUrl) {
          const recallJoin = getRecallClient()
          if (!recallJoin) {
            await sendToFrontend({ type: 'meeting_error', message: 'Recall.ai not configured — set RECALL_API_KEY in .env' })
          } else {
            try {
              const webhookBase = (data.webhookBase as string) ||
                (process.env.FLY_APP_NAME
                  ? `https://${process.env.FLY_APP_NAME}.fly.dev`
                  : `http://localhost:${apiPort}`)
              // Transcript: Recall captures meeting audio internally; we get it
              // live via the realtime webhook (+ REST poll backstop). Output:
              // the bot casts the meeting canvas as its camera+mic (below), so
              // it can show visuals and speak into the meeting on demand.
              await sendToFrontend({ type: 'meeting_joining', message: 'Osborn is joining your meeting...' })
              // CANVAS + AUDIO (2026-08-01, live-verified A/B): the canvas
              // webpage camera shows VISUALS (captions, screenshots, transcript
              // animation) AND Recall output_audio delivers the VOICE — the two
              // coexist (confirmed: output_audio audible while the canvas camera
              // was showing). speakIntoMeeting routes voice→output_audio +
              // caption→canvas (no audio), so no double-audio. The canvas page's
              // OWN Web Audio is NOT used for voice (it's suspended headless).
              const canvasUrl = /^https:\/\//.test(webhookBase)
                ? `${osbornFrontendUrl()}/meeting-canvas?agent=${encodeURIComponent(webhookBase)}`
                : undefined
              canvasKey = newCanvasKey()
              const castUrl = withCanvasKey((data.castUrl as string) || process.env.OSBORN_MEETING_CAST_URL || canvasUrl, canvasKey)
              const botId = await recallJoin.joinMeeting(meetingUrl, webhookBase, { castUrl })
              const sessionId = currentLLM?.sessionId || currentResumeSessionId || 'default'
              recallJoin.registerBot(botId, sessionId)
              activeMeetingBotId = botId
              await sendToFrontend({ type: 'meeting_joined', botId, message: 'Osborn has joined the meeting' })

              // Phase B — point the addressable roster at the REAL effective
              // agent set (core agents plus per-user agents),
              // same effective set set_agents computes, with the
              // orchestrator ('osborn') first. Flag-gated: a no-op (no roster
              // change, no emit) when OSBORN_MEETING_ADDRESSING is unset.
              if (meetingAddressing.enabled) {
                const effective = mergeAgents<unknown>(NAMED_AGENTS, userNamedAgents)
                meetingAddressing.setRoster(['osborn', ...Object.keys(effective)])
                console.log(`🎛️ [meeting-addr] roster → [${meetingAddressing.rosterIds.join(', ')}]`)
                emitMeetingState()
              }

              // Minimal awareness injection (user directive 2026-08-04): tell the
              // LLM it's in a meeting and how transcripts are tagged — nothing
              // more. NO "do NOT speak / silent observer" coaching (that fought
              // the goal of the reply being exactly the main agent's response).
              // The agent responds to meeting turns the same way it responds on
              // the website; note-taking is an optional background task, not a
              // replacement for responding.
              if (currentLLM) {
                try {
                  const sysCtx = new llm.ChatContext()
                  sysCtx.addMessage({
                    role: 'user',
                    content: `[SYSTEM] You are now in a meeting (Recall bot ID: ${botId}, URL: ${meetingUrl}). Live transcript arrives tagged \`[MEETING — ${botId}]:\`. Respond to what's said exactly as you naturally would — same as on the website, no special meeting phrasing. You may keep meeting-todos.md updated in the workspace in the background, but responding comes first.`,
                  })
                  currentLLM.chat({ chatCtx: sysCtx })
                  console.log('📓 Meeting awareness injection sent to LLM')
                } catch (sysErr) {
                  console.warn('⚠️ Meeting system injection failed:', (sysErr as Error).message)
                }
              }

              // Start polling the transcript every 30s. Each batch of new turns
              // is pushed to currentLLM.chat() tagged [MEETING — botId]: so the
              // skill kicks in. Poller dedups via first-word timestamp cursor.
              if (activeMeetingPoller) {
                activeMeetingPoller.stop()
                activeMeetingPoller = null
              }
              activeMeetingPoller = new MeetingTranscriptPoller({
                botId,
                recall: recallJoin,
                onTurns: async ({ formatted }) => {
                  if (!currentLLM) {
                    console.warn('📓 Meeting transcript arrived but currentLLM is null — dropping')
                    return
                  }
                  const tagged = `[MEETING — ${botId}]:\n${formatted}`
                  try {
                    const turnCtx = new llm.ChatContext()
                    turnCtx.addMessage({ role: 'user', content: tagged })
                    currentLLM.chat({ chatCtx: turnCtx })
                  } catch (err) {
                    console.warn(`⚠️ Failed to forward meeting transcript to LLM: ${(err as Error).message}`)
                  }
                },
                // Authoritative meeting-over signal: Recall's terminal bot status
                // (call_ended/done/fatal), checked on the same 30s tick. The bot
                // is already gone at that point, so don't re-issue leave.
                onMeetingEnd: (code) => { void endMeeting(`recall_status:${code}`, { leaveBot: false }) },
              })
              activeMeetingPoller.start()
              // LIVE path: buffer webhook finals + flush to the LLM every 20s.
              // (The poller above only lands data after the meeting ENDS.)
              startMeetingFlush(botId)
              // Billing backstop: a forgotten meeting can't hold the machine forever.
              armMeetingMaxTimer(botId)
            } catch (err: any) {
              console.error('❌ Recall.ai join error:', err)
              canvasKey = null  // no meeting: nothing may use the key minted for it
              await sendToFrontend({ type: 'meeting_error', message: err.message })
            }
          }
        }
      }
      else if (data.type === 'leave_meeting') {
        // All teardown (flush, poller, max-timer, Recall leave, meeting_left,
        // orphan LLM release) is centralized in endMeeting().
        try {
          await endMeeting('user_leave_meeting')
        } catch (err: any) {
          console.error('❌ Recall.ai leave error:', err)
          await sendToFrontend({ type: 'meeting_error', message: err.message })
        }
      }
      // Phase B — authenticated frontend mute/unmute of a meeting participant.
      // Controller-only: checkControlSender fails CLOSED for any type not on the
      // read-only list, so this gated type already requires the controlling user.
      // Flag-gated: ignored entirely unless OSBORN_MEETING_ADDRESSING is on (the
      // MuteRegistry is only consulted by processUtterance when enabled anyway).
      else if (data.type === 'mute_participant') {
        if (meetingAddressing.enabled) {
          const action = data.action === 'unmute' ? 'unmute' : 'mute'
          const who = String(data.who || '').trim()
          const applied = who ? meetingAddressing.applyMuteControl(action, who) : null
          if (applied) {
            console.log(`🎛️ [meeting-addr] ${applied.action} "${applied.who}" via control — muted now: ${meetingAddressing.mutes.list().join(', ') || 'none'}`)
            emitMuteChanged(applied.action, applied.who)
          }
        }
      }
      // ── IDE (code-server) handlers ──────────────────────────────────────
      else if (data.type === 'start_ide') {
        try {
          await startCodeServer()
          // Build the /editor entry-point URL for the frontend to open.
          const flyAppHost = process.env.FLY_APP_NAME
            ? `${process.env.FLY_APP_NAME}.fly.dev`
            : (process.env.OSBORN_PUBLIC_HOST || `localhost:${apiPort}`)
          // Mint an owner-only access token into the URL. The frontend opens it
          // verbatim; a direct hit to /editor without it is refused (RCE fix).
          const editorTok = mintEditorToken()
          const tokQs = editorTok ? `?t=${encodeURIComponent(editorTok)}` : ''
          const ideBase = `${process.env.FLY_APP_NAME ? 'https' : 'http'}://${flyAppHost}/editor`
          const ideUrl = ideBase + tokQs
          console.log(`✅ IDE proxy ready: ${ideBase}${editorTok ? ' (token-gated)' : ''}`)
          // The URL carries the editor token (remote code execution on this machine): only the requester gets it.
          await sendToFrontend({ type: 'ide_ready', url: ideUrl }, opts.sender)
        } catch (err: any) {
          console.error('❌ start_ide error:', err)
          // Clean up any partial state.
          if (ideCodeServerProc) stopIde()
          await sendToFrontend({ type: 'ide_error', error: err.message || String(err) })
        }
      }
      else if (data.type === 'stop_ide') {
        stopIde()
      }
      // ───────────────────────────────────────────────────────────────────
      else if (data.type === 'session_selected') {
        const sessionId = data.sessionId as string | null
        console.log(`🚪 Session gate completed: ${sessionId ? `resume ${sessionId}` : 'fresh start'}`)

        if (sessionId && currentLLM && liveSwitchNeeded(sessionId)) {
          await requestSessionSwitch(sessionId, typeof data.workingDirectory === 'string' ? data.workingDirectory : undefined, { force: !!data.force, origin: 'session_selected' })
        } else if (sessionId && currentLLM && sessionExists(sessionId, workingDir)) {
          // Resume the selected session
          currentLLM.setResumeSessionId(sessionId)
          currentResumeSessionId = sessionId
          console.log(`🔄 Resuming session: ${sessionId}`)

          // Fetch context and greet with it
          const summary = await getSessionSummary(sessionId, workingDir)

          await sendToFrontend({
            type: 'session_resume_set',
            sessionId,
            success: true,
          })

          // Send existing session artifacts to frontend (session-scoped)
          const gateArtifacts = listWorkspaceArtifacts(workingDir, sessionId)
          if (gateArtifacts.length > 0) {
            console.log(`📁 Sending ${gateArtifacts.length} session artifacts to frontend`)
            await sendToFrontend({
              type: 'session_artifacts',
              sessionId,
              artifacts: gateArtifacts.map(a => ({
                filePath: a.filePath,
                fileName: a.fileName,
                type: a.type,
                updatedAt: a.updatedAt,
              }))
            })
          }

          // RESUME meeting-context fix: lightweight check (5 exchanges max) to detect
          // prior meeting history and tell the LLM the meeting has already ended.
          const meetingCheckHistory = await getConversationHistory(sessionId, workingDir, 5)
          const hadMeeting = meetingCheckHistory.some(e => /\[MEETING\b|now in a meeting|Recall bot ID/i.test(e.content || ''))
          if (hadMeeting && currentLLM) {
            try {
              const endedCtx = new llm.ChatContext()
              endedCtx.addMessage({ role: 'user', content: `[SYSTEM] Context note — do NOT respond out loud to this note: this conversation earlier included a LIVE meeting, but that meeting has ENDED. The Recall bot has left, you are NOT currently in a meeting, and you are NOT receiving any transcripts. Treat every earlier "[MEETING — …]" line and the meeting notes as PAST history. Respond to the user normally as a voice assistant. If they ask to "leave the meeting," tell them the meeting already ended and there is nothing active to leave.` })
              currentLLM.chat({ chatCtx: endedCtx })
              console.log('📓 Resume: injected meeting-ENDED clarification (session had meeting history)')
            } catch (e) { console.warn('⚠️ meeting-ended injection failed:', (e as Error).message) }
          }

          // Greet immediately, then point agent to session index (no raw JSONL loading)
          if (currentSession && summary) {
            try {
              await (currentSession as any).say(RESUME_GREETING)
            } catch (err) {
              console.log('⚠️ Session gate greeting failed:', err)
            }
            injectSessionIndexIntoChatCtx(currentAgent, sessionId, workingDir)
          }
        } else {
          // Fresh start - greet via voice queue (not userInput, which creates a user transcript)
          currentResumeSessionId = undefined
          console.log('🆕 Starting fresh session')
          if (currentSession) {
            try {
              await (currentSession as any).say("Hey! I'm Osborn. What are you working on?")
            } catch (err) {
              console.log('⚠️ Fresh session greeting failed:', err)
            }
          }
        }
      }
      // ============================================================
      // SLICE 1: HEADLESS BACKGROUND SESSION COMMANDS
      // spawn_background_session — boot a second Claude subprocess that
      //   resumes an existing session with NO voice involvement.
      // list_slots — return all live slots (focused + background) so the
      //   frontend can verify both are alive.
      // ============================================================
      else if (data.type === 'spawn_background_session') {
        const targetSessionId: string | undefined = data.sessionId as string | undefined
        const bgDir: string | undefined = data.workingDir as string | undefined

        let resolvedSessionId = targetSessionId
        if (!resolvedSessionId) {
          // Pick the most recently modified session, excluding the focused one.
          const allSess = await listAllClaudeSessions()
          const focusedId = currentLLM?.sessionId || currentResumeSessionId || null
          const candidate = allSess.find(s => s.sessionId !== focusedId)
          resolvedSessionId = candidate?.sessionId ?? undefined
        }

        if (!resolvedSessionId) {
          await sendToFrontend({
            type: 'background_session_error',
            slotId: null,
            error: 'No eligible session found to spawn as background slot',
          })
        } else {
          // Already-a-slot and live-foreground refusals happen in spawnBackgroundSession (slots.admit).
          spawnBackgroundSession(resolvedSessionId, bgDir).catch((err) => {
            console.error('❌ spawnBackgroundSession failed:', err instanceof Error ? err.message : err)
            sendToFrontend({
              type: 'background_session_error',
              slotId: resolvedSessionId,
              error: err instanceof Error ? err.message : String(err),
            }).catch(() => {})
          })
        }
      }
      else if (data.type === 'dispatch_background') {
        const targetSessionId = data.targetSessionId as string | undefined
        const instruction = data.instruction as string | undefined
        if (!targetSessionId || !instruction) {
          await sendToFrontend({ type: 'background_session_error', slotId: targetSessionId ?? null, error: 'dispatch_background requires targetSessionId + instruction' })
        } else {
          await dispatchToSlot(targetSessionId, instruction)
        }
      }
      else if (data.type === 'stop_background_session') {
        // Close/kill a background slot: abort its subprocess + drop it from the registry.
        // Never touches the focused voice session (currentLLM). Keyed by full sessionId or
        // an 8-char prefix (the frontend row id may be either).
        const sid = data.sessionId as string | undefined
        let key: string | undefined
        if (sid) {
          key = slots.findKey(sid)
        }
        if (!key) {
          await sendToFrontend({ type: 'background_session_error', slotId: sid ?? null, error: 'No matching background instance to stop' })
        } else {
          slots.remove(key)
          console.log(`🗑️ Stopped background slot ${key.substring(0, 8)}`)
          await sendToFrontend({ type: 'background_session_stopped', slotId: key })
          // Authoritative refresh so the panel drops the row.
          const focusedId2 = currentLLM?.sessionId || currentResumeSessionId || null
          const focusedEntry2 = currentLLM ? [{ id: focusedId2 || '(pending)', isFocused: true, workingDir, hasSession: currentLLM.hasSession?.() ?? false }] : []
          const bgEntries2 = slots.list()
          await sendToFrontend({ type: 'slots_list', slots: [...focusedEntry2, ...bgEntries2] })
          // If that was the last background agent and no host anchor, let the room idle-exit.
          armAloneTimer()
        }
      }
      else if (data.type === 'list_slots') {
        // Return all live slots: the focused session + every background slot.
        const focusedId = currentLLM?.sessionId || currentResumeSessionId || null
        const focusedEntry = currentLLM
          ? [{
              id: focusedId || '(pending)',
              isFocused: true,
              workingDir,
              hasSession: currentLLM.hasSession?.() ?? false,
            }]
          : []
        const bgEntries = slots.list()
        await sendToFrontend({
          type: 'slots_list',
          slots: [...focusedEntry, ...bgEntries],
        })
      }
      else if (data.type === 'list_processes') {
        // Read process list from /proc. Each numeric subdir is a PID.
        // We read /proc/<pid>/comm (process name) and VmRSS from /proc/<pid>/status.
        // Skips any PID that errors mid-scan (race: process may have exited).
        try {
          const procEntries = readdirSync('/proc')
          const processes: Array<{ pid: number; name: string; rssMb: number }> = []
          for (const entry of procEntries) {
            if (!/^\d+$/.test(entry)) continue
            const pid = parseInt(entry, 10)
            try {
              const comm = readFileSync(`/proc/${entry}/comm`, 'utf8').trim()
              const status = readFileSync(`/proc/${entry}/status`, 'utf8')
              const vmRssMatch = status.match(/^VmRSS:\s*(\d+)\s*kB/m)
              const rssMb = vmRssMatch ? Math.round(parseInt(vmRssMatch[1], 10) / 1024) : 0
              processes.push({ pid, name: comm, rssMb })
            } catch {
              // Process exited between readdir and read — skip it
            }
          }
          // Sort by resident memory descending, cap table at 40 but keep real total
          processes.sort((a, b) => b.rssMb - a.rssMb)
          const totalCount = processes.length
          const topProcesses = processes.slice(0, 40)

          // Reuse the existing os module memory totals (same source as /health endpoint)
          const totalMb = Math.round(totalmem() / 1024 / 1024)
          const freeMb  = Math.round(freemem()  / 1024 / 1024)
          const usedMb  = totalMb - freeMb

          await sendToFrontend({
            type: 'process_list',
            processes: topProcesses,
            totalCount,
            memory: { usedMb, totalMb, freeMb },
            // Authoritative set of still-live sub-agent dispatches. The frontend
            // reconciles its "running" background-flow rows against this and clears
            // any orphan whose completion/stop event was lost (or belonged to a
            // now-dead agent process — this list is per-process, so it's empty
            // after a restart and every stale row gets swept on the next poll).
            activeDispatchIds: statusManager.getActiveDispatchIds(),
          })
        } catch (err) {
          console.error('❌ list_processes: failed to read /proc:', err)
        }
      }
    } catch (err) {
      console.warn(`⚠️ action ${data?.type} failed:`, err instanceof Error ? err.message : err)
    }
  }

  /**
   * Runs one PHONE_ACTION_TYPES command for a call's voice action and returns
   * what it sent to the frontend; it still reaches the room, so an open app
   * stays in step. Only the SIP caller's speech reaches it (takePhoneVoiceAction):
   * there is no HTTP route, so the agent's own tools cannot change approvals.
   */
  const runAppAction = async (data: Record<string, unknown>): Promise<any[]> => {
    if (!PHONE_ACTION_TYPES.has(String(data?.type))) throw new Error(`not an allowed action: ${String(data?.type)}`)
    const replies: any[] = []
    await dispatchAction(data, { reply: async (d, to) => { replies.push(d); return publishToRoom(d, to) } })
    return replies
  }

  // "Link this project to owner/name", "turn filing on/off" (#909), and the server link offer (#653): read back, then a
  // yes makes the change. A change waits one turn for its yes/no, a minute at most. `andPublic`: a confirmed server
  // link also turns filing on ("turn filing on" in a folder with no repo to suggest).
  let filingPending: { change: FilingPending; dir: string; expires: number; andPublic?: boolean } | null = null
  const sayLine = (line: string) => void (currentSession as any)?.say?.(line)
  /** The confirmed server link or create (#653); with `andPublic`, a linked repo is also saved locally, which turns filing on. */
  async function confirmServerLink(dir: string, change: LinkPending, andPublic: boolean): Promise<void> {
    let lastDetail = ''
    const res = await runLinkPending(change, async (b) => { const r = await projectRepo(b); lastDetail = 'detail' in r ? r.detail : ''; return r })
    // Like Settings: a server out of reach or not for this account keeps the local link (a suggestion until a server link exists).
    if (!res.ok && andPublic && change.kind === 'server-link' && SERVER_LINK_UNAVAILABLE.test(lastDetail)) {
      const saved = applyProjectFiling(dir, { repo: change.repo })
      sendToFrontend({ type: 'project_mode', mode: projectModeOf(dir), ...('error' in saved ? { error: saved.error } : {}) })
      sayLine(!('error' in saved) ? `I could not confirm ${change.repo} on the server, so I saved it on this machine only. Nothing files to GitHub until the server confirms it; ask me again later.` : res.say)
      return
    }
    console.log(`🕶️ Project link: ${JSON.stringify({ projectId: change.projectId, kind: change.kind, ok: res.ok, repo: res.repo ?? null })}`)
    if (res.ok && res.repo && andPublic) {
      const saved = applyProjectFiling(dir, { repo: res.repo })
      sendToFrontend({ type: 'project_mode', mode: projectModeOf(dir), ...('error' in saved ? { error: saved.error } : {}) })
      sayLine(!('error' in saved) ? `${res.say} Filing is on.` : `${res.say} ${sayFilingChanged({ kind: 'mode', mode: 'public' }, false)}`)
      return
    }
    sayLine(res.say)
  }
  function takeFilingCommand(text: string): boolean {
    const held = filingPending && Date.now() < filingPending.expires ? filingPending : null
    filingPending = null
    const pending = held?.change ?? null
    if (pending) {
      const ans = filingAnswer(text)
      if (ans === false) { sayLine(pending.kind === 'server-link' || pending.kind === 'server-create' ? 'Okay, nothing is linked. Your follow-through items stay in your local backlog.' : 'Okay, nothing changed.'); return true }
      if (ans === true) {
        const dir = held!.dir
        // A call is not a confirmed second factor: it may not link or create a repo (the same rule as other changes).
        if ((pending.kind === 'server-link' || pending.kind === 'server-create') && inPhoneRoom()) { sayLine('I can link a repo only in the app, not on a call. Nothing is linked.'); return true }
        if (pending.kind === 'server-link' || pending.kind === 'server-create') { void confirmServerLink(dir, pending, !!held!.andPublic); return true }
        // A spoken link is confirmed on the server first, where filing reads it; only then is it saved here and filing turned on.
        if (pending.kind === 'link') { void confirmServerLink(dir, { kind: 'server-link', projectId: projectIdFor(dir), repo: pending.repo }, true); return true }
        const res = applyProjectFiling(dir, { mode: pending.mode })
        sendToFrontend({ type: 'project_mode', mode: projectModeOf(dir), ...('error' in res ? { error: res.error } : {}) })
        sayLine(sayFilingChanged(pending, res.ok, filingState(dir).repo))
        // Filing just went on: offer the server link now rather than at the next quiet tick.
        if (res.ok && pending.kind === 'mode' && pending.mode === 'public') { linkOfferAt.delete(dir); void offerProjectLinkOnce({ force: true }) }
        return true
      }
    }
    const cmd = matchFilingCommand(text)
    if (!cmd) return false
    // A call is not a confirmed second factor: it may only switch filing off.
    if (inPhoneRoom() && cmd.kind !== 'off') { sayLine('I can change what gets filed to GitHub only in the app, not on a call. You can switch filing off here.'); return true }
    // A waiting read-out permission request would take the caller's yes or no too.
    if (pendingPermissionHolder()) { sayLine('Answer the permission request first, then ask me again.'); return true }
    const state = filingState(workingDir)
    // Nothing to suggest: offer the server's repos (or a new private one) instead of asking for a name; the yes also turns filing on.
    if (cmd.kind === 'on' && !state.on && !state.repo) { void offerProjectLink(workingDir, { andPublic: true, ask: true }); return true }
    const plan = planFiling(cmd, state, workingDir)
    // "Turn filing on" with a repo to file to: the yes confirms that repo on the server (where filing reads it) and turns filing on.
    if (plan.pending?.kind === 'mode' && plan.pending.mode === 'public' && state.repo && isRepoSlug(state.repo)) {
      filingPending = { change: { kind: 'server-link', projectId: projectIdFor(workingDir), repo: state.repo }, dir: workingDir, expires: Date.now() + 60_000, andPublic: true }
    } else if (plan.pending) filingPending = { change: plan.pending, dir: workingDir, expires: Date.now() + 60_000 }
    sayLine(plan.say)
    return true
  }

  /**
   * Asks the server whether `dir` has a confirmed repo link and, if not, offers one (planLinkOffer) and holds the
   * change for a spoken yes. Returns whether the project is linked, unlinked (offered or told), or unknown.
   */
  async function offerProjectLink(dir: string, o: { andPublic?: boolean; ask?: boolean; force?: boolean; items?: number } = {}): Promise<'linked' | 'offered' | 'unknown'> {
    const projectId = projectIdFor(dir)
    const st = await projectRepo({ action: 'status', projectId }, 3000)
    if (!st.ok) {
      if (o.ask) sayLine(planFiling({ kind: 'on' }, { on: false }, dir).say)
      return 'unknown'
    }
    if (st.data.linked === true) {
      // Linked on the server but filing is off here: read back turning it on with that repo (a yes saves it locally too).
      if (o.ask && isRepoSlug(st.data.repo)) {
        filingPending = { change: { kind: 'link', repo: st.data.repo }, dir, expires: Date.now() + 60_000 }
        sayLine(planFiling({ kind: 'on' }, { on: false, repo: st.data.repo }, dir).say)
      }
      return 'linked'
    }
    const name = dir.split('/').filter(Boolean).pop() || dir
    const originRepo = suggestedRepo(dir).repo
    const sug = await projectRepo({ action: 'suggest', projectId, name, ...(originRepo ? { originRepo } : {}) })
    // The room may have changed while the server answered: only speak into the quiet room it was asked from.
    if (!o.ask && ((!o.force && !hubQuiet()) || inPhoneRoom() || dir !== workingDir)) return 'unknown'
    // The folder's own origin or the locally confirmed repo is offered as is: the server checks access on the confirm,
    // so the offer does not depend on the server's repo list (which needs a user token and holds only the newest 100).
    if (!sug.ok && !originRepo) {
      const line = o.items ? noRepoNotice(o.items) : planFiling({ kind: 'on' }, { on: false }, dir).say
      void sendToFrontend({ type: 'system', text: line })
      sayLine(line)
      return 'offered'
    }
    const served: any = sug.ok ? sug.data : {}
    const suggestion = originRepo ? { ...served, candidates: [{ repo: originRepo, reason: 'origin' as const }, ...(served.candidates ?? []).filter((c: any) => c?.repo !== originRepo)] } : served
    const plan = planLinkOffer({ linked: false }, suggestion, name, projectId)
    if (!plan.say) return 'linked'
    if (plan.pending) filingPending = { change: plan.pending, dir, expires: Date.now() + 60_000, ...(o.andPublic ? { andPublic: true } : {}) }
    if (!o.ask) void sendToFrontend({ type: 'system', text: plan.say })
    sayLine(plan.say)
    return 'offered'
  }

  // Offered once per process and project: a public project has open items since it went public but no confirmed repo
  // link on the server, so the flush stops at `needs-link` (#653). An unreachable server is retried after 10 minutes.
  const linkOfferAt = new Map<string, number>()
  let linkOfferBusy = false
  async function offerProjectLinkOnce(o: { force?: boolean } = {}): Promise<void> {
    if (linkOfferBusy) return
    try {
      // Only into a quiet room, never on a call (a link cannot be confirmed there); the 15 s tick tries again.
      if ((!o.force && (!hubQuiet() || attention.holding())) || inPhoneRoom()) return
      const dir = workingDir
      if ((linkOfferAt.get(dir) ?? 0) > Date.now() || projectModeOf(dir) !== 'public') return
      if (!process.env.OSBORN_SYNC_TOKEN || filingPending) return
      const since = readPublicSince(dir)
      const n = readProjectBacklog(dir).filter((i) => i.state === 'open' && (!since || i.at >= since)).length
      if (!n) return
      linkOfferBusy = true
      linkOfferAt.set(dir, Infinity)
      const out = await offerProjectLink(dir, { items: n, force: o.force })
      if (out === 'unknown') linkOfferAt.set(dir, Date.now() + 10 * 60_000)
    } catch {} finally { linkOfferBusy = false }
  }

  // Told once per process: the server kept security-sounding items off GitHub (#653). They stay local items.
  const heldTold = new Set<string>()
  let heldScanAt = 0
  function tellHeldOnce(): void {
    try {
      if (!hubQuiet() || inPhoneRoom() || attention.holding()) return
      const dir = workingDir
      if (projectModeOf(dir) !== 'public') return  // an incognito project never files, so nothing is held (and no ledger reads)
      if (Date.now() - heldScanAt < 60_000) return  // the ledgers are files: read them once a minute, not every tick
      heldScanAt = Date.now()
      // The last day only, so a restart does not repeat an old notice forever.
      const after = new Date(Date.now() - 24 * 60 * 60_000).toISOString()
      const fresh = new Set<string>()
      for (const l of projectLedgers(dir).slice(0, 40)) {  // newest 40, as the project backlog reads
        for (const r of readLoopRecordsAt(l.path)) if (r.kind === 'held' && r.why === 'security' && r.id && r.at >= after && !heldTold.has(r.id)) fresh.add(r.id)
      }
      if (!fresh.size) return
      for (const id of fresh) heldTold.add(id)
      const line = heldNotice(fresh.size)
      void sendToFrontend({ type: 'system', text: line })
      sayLine(line)
    } catch {}
  }

  // Time-boxed session (#1046): "time box this session to 20 minutes"; one budget, dropped when the session ends or switches.
  function takeTimeBoxCommand(text: string): boolean {
    const cmd = matchTimeBoxCommand(text, !!timeBox)
    if (!cmd) return false
    const say = (line: string) => void (currentSession as any)?.say?.(line)
    if (cmd.kind === 'ask') say(sayRemaining(timeBox!, Date.now()))
    else if (cmd.kind === 'cancel') { timeBox = null; say(sayTimeBoxCleared) }
    else { timeBox = startTimeBox(cmd.minutes, Date.now()); say(sayTimeBoxSet(cmd.minutes)) }
    return true
  }
  /** Warn once at 5 minutes left and sweep once at expiry, as a note to the hub at a quiet pause; a phase counts as sent only after the note went. */
  function tickTimeBox(): void {
    try {
      const b = timeBox
      if (!b || !currentLLM) return
      if (!hubQuiet() || attention.holding()) return  // a busy hub still gets the note: steersTurn keeps a [SYSTEM turn from aborting a live one
      const now = Date.now()
      const phase = nextPhase(b, now)
      if (phase === 'none') return
      if (inNoticeGap(now)) return  // not in the tick of another notice
      const ctx = new llm.ChatContext()
      ctx.addMessage({ role: 'user', content: phase === 'warn' ? getTimeBoxWarningNote(b.minutes, Math.ceil(remainingMs(b, now) / 60_000)) : getTimeBoxExpiryNote(b.minutes) })
      currentLLM.chat({ chatCtx: ctx })
      noticeTimes.push(now)
      if (phase === 'warn') b.warned = true
      else b.expired = true
    } catch (err) { console.warn(`⚠️ Time-box tick failed: ${(err as Error).message}`) }
  }

  /** Spoken commands handled before the model turn: the phone actions, then "shh" (#587, any room; the gate's 'state' event tells the frontend). */
  function takeVoiceCommand(text: string): boolean {
    mailDrafts.noteUserTurn(text)
    lastUserSpeechAt = Date.now()
    // Released on speech only while nothing runs for it; busy work keeps it until mcp__founder__release or the call ends,
    // so its re-run cloud run never races local sub-agents on the same item.
    if (workTaking.adopted.size && ((currentLLM as any)?.busyState?.()?.idle ?? false)) void workTaking.releaseAdopted('The owner spoke, so the live call released it. Check this thread for what was done locally.')
    founderAnswers.noteUserTurn(text)  // #885: the confirm tool posts only after a yes that is the very next turn
    osbornCapture?.noteUserTurn(text)
    if (takePhoneVoiceAction(text)) return true
    if (isFilingQuestion(text)) {
      void linkedFilingState(workingDir).then((st) => sayLine(sayFiling(st)), () => {})
      return true
    }
    if (takeFilingCommand(text)) return true
    if (takeTimeBoxCommand(text)) return true
    // On a call the caller gets no confirmation and has no voice way off: the classifier would drop directed speech.
    if (inPhoneRoom() || !isShhCue(text)) return false
    console.log('🤫 [shh] side-conversation filter on, no reply')
    setNoiseGate(true, { quiet: true })
    return noiseGate.enabled  // OSBORN_NOISE_GATE=off: the gate cannot turn on, so the turn goes to the model
  }

  /**
   * The one place the side-conversation filter is switched (UI toggle and "shh"). quiet = no model turn:
   * the [SYSTEM note] the UI path sends goes through sendPrompt, which starts a model turn, so "shh" skips it.
   */
  function setNoiseGate(on: boolean, o: { quiet: boolean }): void {
    const wasOn = noiseGate.enabled
    noiseGate.setEnabled(on, 'ui')
    if (o.quiet || noiseGate.enabled === wasOn) return
    try { (currentLLM as any)?.sendPrompt?.(getNoiseCancelNote(on)) } catch {}
  }

  // Phone voice actions (#367): on a call, a short command ("stop that", "what
  // are you doing?", "switch to my billing project", a yes/no to a pending
  // approval) runs the app's own action instead of a model turn, and the result
  // is spoken. The model never answers an approval.
  function takePhoneVoiceAction(text: string): boolean {
    if (!inPhoneRoom()) return false
    // A yes/no counts only for the request the caller heard read out.
    const heard = !!phonePromptedRequestId && pendingPermissionHolder()?.getPendingPermission?.()?.requestId === phonePromptedRequestId
    // A proposed switch waits one turn for its yes/no (and a minute at most).
    const switchProposed = !!phoneSwitchProposal && Date.now() < phoneSwitchProposal.expires
    const action = matchVoiceAction(text, {
      permissionPending: heard, anyPermissionPending: !!pendingPermissionHolder(), switchProposed, sessions: phoneSessions,
    })
    // Any other turn drops the proposal: only the very next yes switches.
    if (action?.kind !== 'confirm_switch' && action?.kind !== 'switch') phoneSwitchProposal = null
    if (!action) return false
    console.log(`📞 Voice action: ${JSON.stringify(action)}`)
    void runPhoneVoiceAction(action)
      .then((line) => (currentSession as any)?.say?.(line))
      .catch((e) => console.warn('⚠️ voice action failed:', e instanceof Error ? e.message : e))
    return true
  }

  async function runPhoneVoiceAction(action: VoiceAction): Promise<string> {
    const llmNow: any = currentLLM
    switch (action.kind) {
      case 'answer': {
        if (!phoneAnswerAllowed(action.answer)) return "I can't approve actions on a call yet. Approve it in the app, or say no to deny it."
        const requestId = phonePromptedRequestId
        if (!requestId || pendingPermissionHolder()?.getPendingPermission?.()?.requestId !== requestId) return 'That request is no longer waiting.'
        await runAppAction({ type: 'permission_response', response: action.answer, requestId })
        return action.answer === 'allow' ? 'Allowed.' : 'Denied.'
      }
      case 'mode': {
        if (!phoneMayChangeMode(approvalMode, action.mode, PHONE_KEYPAD_APPROVALS_ENABLED)) {
          return `${approvalModeLabel(approvalMode)} is on. On a call I can only make approvals stricter for now; change it in the app.`
        }
        await runAppAction({ type: 'set_approval_mode', mode: action.mode })
        return sayModeChanged(approvalMode)
      }
      case 'status': {
        const busy = llmNow?.busyState?.() ?? { turnInFlight: false, compacting: false }
        const pending = pendingPermissionHolder()?.getPendingPermission?.()
        return sayStatus({
          turnInFlight: !!busy.turnInFlight, compacting: !!busy.compacting,
          tasks: llmNow?.getRunningTasks?.() ?? [],
          pending: pending ? speakablePermission(pending.toolName, pending.input) : null,
          keypad: PHONE_KEYPAD_APPROVALS_ENABLED,
          heard: !!pending && pending.requestId === phonePromptedRequestId,
        })
      }
      case 'stop': {
        if (action.agent) {
          const want = action.agent.replace(/\s+/g, '').toLowerCase()
          const d = statusManager.getActiveDispatches().find((x) => (x.subagentType || '').replace(/[\s_-]+/g, '').toLowerCase().includes(want))
          if (!d) return `No ${action.agent} agent is running.`
          const replies = await runAppAction({ type: 'stop_dispatch', agentId: d.id })
          return replies.find((r) => r.type === 'agent_stopped')?.stopped ? `Stopped the ${d.subagentType} agent.` : `I couldn't stop the ${d.subagentType} agent.`
        }
        // The main turn: the same graceful interrupt the fast brain uses (the subprocess stays up).
        const stopped = await (llmNow?.interruptAgent?.() ?? llmNow?.interruptQuery?.())
        return stopped === false ? "I wasn't doing anything to stop." : 'Stopped.'
      }
      case 'sessions': {
        const replies = await runAppAction({ type: 'list_sessions' })
        const sessions = replies.find((r) => r.type === 'sessions_list')?.sessions ?? []
        phoneSessions = sessions
        return saySessions(sessions)
      }
      case 'blocked': {
        if (action.what === 'switch') phoneSwitchProposal = null
        const pending = pendingPermissionHolder()?.getPendingPermission?.()
        const heard = !!pending && pending.requestId === phonePromptedRequestId
        return sayBlocked(action.what, pending ? speakablePermission(pending.toolName, pending.input) : null, PHONE_KEYPAD_APPROVALS_ENABLED, heard)
      }
      case 'switch': {
        // matchVoiceAction only returns a switch whose name picked a session by
        // title (pickSession). Nothing switches until the caller says yes.
        const target = action.target
        const name = target.title || action.query
        if (target.sessionId === llmNow?.sessionId) { phoneSwitchProposal = null; return `You're already in ${name}.` }
        phoneSwitchProposal = { target, expires: Date.now() + 60_000 }
        return `Switch to ${name}?`
      }
      case 'cancel_switch': {
        phoneSwitchProposal = null
        return 'OK, staying here.'
      }
      case 'confirm_switch': {
        const target = phoneSwitchProposal?.target
        phoneSwitchProposal = null
        if (!target) return 'There is nothing to switch to.'
        const name = target.title || 'that session'
        // Speak what the switch really did (done, pending, or why it was refused).
        const replies = await runAppAction({ type: 'switch_session', sessionId: target.sessionId, workingDirectory: target.cwd })
        // Replies about this target, plus an already_live cancel (the target was live; a pending switch elsewhere was dropped).
        return saySwitchOutcome(replies.filter((r) => r?.sessionId === target.sessionId || (r?.type === 'session_switch_cancelled' && r?.reason === 'already_live')), name)
      }
      case 'outputs': {
        const sessionId = llmNow?.sessionId
        if (!sessionId) return "This session hasn't made any files yet."
        const replies = await runAppAction({ type: 'get_session_artifacts', sessionId })
        return sayOutputs(replies.find((r) => r.type === 'session_artifacts')?.artifacts ?? [])
      }
      case 'keep_working': {
        // A hang-up kills the call's brain unless phone tools are on (#362):
        // work started on a call must not run on with tools after it ends.
        if (!PHONE_TOOLS_ENABLED) return "On a call I can't keep working after you hang up yet. Use the app for that."
        const busy = (await runAppAction({ type: 'get_busy' })).find((r) => r.type === 'busy_state')
        if (!busy || busy.idle) return "I'm not working on anything, so there's nothing to keep going."
        if (!busy.capMin) return "I can't keep working after this call on this machine."
        await runAppAction({ type: 'keep_working' })
        return `OK. Hang up whenever you like. I'll keep working for up to ${busy.capMin} minutes${busy.phone ? " and let you know when I'm done" : ''}.`
      }
    }
  }

  // ============================================================
  // Room session lifecycle (0.9.83): fresh Room per user session
  // ============================================================

  // createRoomSession(roomName): mint a FRESH Room, wire ALL handlers onto it,
  // mint a room-scoped JWT, connect with a bounded retry, run the post-connect
  // setup + adopt-sweep, and mark status='connected'. The caller AWAITS this so
  // /connect-room can respond only once the agent is actually in the room.
  //
  // Bounded retry (3 attempts, backoff 5s→10s→20s): the caller is awaiting, so
  // we can't loop forever like the old boot-time connectWithRetry did. If all
  // attempts fail we surface status='failed' and rethrow so the caller sees it.
  // A single transient blip is absorbed; a persistent failure (quota/auth) is
  // reported promptly rather than hanging the connect flow.
  // Tracks an in-flight createRoomSession so concurrent /connect-room calls
  // await the same underlying room.connect() rather than racing or triggering a
  // double-connect cycle (which previously doubled cold-path latency when the
  // sandbox route's 6s timeout fired before room.connect() finished).
  let createRoomSessionInflight: Promise<void> | null = null
  const createRoomSession = async (targetRoomName: string): Promise<void> => {
    if (createRoomSessionInflight) {
      console.log('⏳ createRoomSession already in progress — awaiting in-flight connect (idempotent)')
      return createRoomSessionInflight
    }
    const run = async () => {
      livekitState.error = null
      livekitState.errorCode = null
      try {
        // Discard any prior (dead/stale) instance without reuse.
        if (activeRoom) {
          console.warn('⚠️ createRoomSession called with an existing activeRoom — discarding it (no reuse)')
          activeRoom = null
        }
        const room = new Room()
        room.setMaxListeners(50)  // Prevent MaxListenersExceeded warnings
        wireRoomHandlers(room)

        const backoffSchedule = [5_000, 10_000, 20_000]
        let lastErr: unknown = null
        for (let attempt = 0; attempt < 3; attempt++) {
          livekitState.status = livekitState.attemptCount === 0 ? 'connecting' : 'retrying'
          livekitState.lastAttemptAt = Date.now()
          livekitState.attemptCount += 1
          try {
            const t0 = Date.now()
            const jwt = await mintAgentToken(targetRoomName)
            const t1 = Date.now()
            await room.connect(livekitUrl, jwt, {
              autoSubscribe: true,
              dynacast: true,
            })
            const t2 = Date.now()
            console.log(`⏱️ [room-connect] mintToken=${t1-t0}ms connect=${t2-t1}ms total=${t2-t0}ms`)
            // Success — adopt this instance as the active room.
            activeRoom = room
            activeRoomName = targetRoomName
            roomJoinedAt = Date.now()
            currentRoomCode = targetRoomName  // legacy /room-code returns last-created NAME
            localParticipant = room.localParticipant
            livekitState.status = 'connected'
            livekitState.error = null
            livekitState.errorCode = null
            console.log('✅ Connected to room:', targetRoomName)

            // Post-connect setup (re-homed from the dead RoomEvent.Connected handler).
            postConnectSetup(room, targetRoomName)

            // Adopt-sweep: ParticipantConnected only fires for participants who join
            // AFTER us. Anyone already in the room at connect time is populated by
            // rtc-node from the connect callback (no event) — invoke the handler
            // directly so their voice session is created. Runs exactly once per
            // connect (replaces the old adopt-poll + connectRoomHook adopt loop).
            for (const p of room.remoteParticipants.values()) {
              console.log(`👥 Participant already in room at join: ${p.identity} — adopting (invoking handler directly)`)
              participantConnectedHandler?.(p).catch((e) => console.error('👥 adopt handler error:', e instanceof Error ? e.message : e))
            }
            console.log('\n⏳ Waiting for user to connect...')
            console.log(`   Room: ${targetRoomName}\n`)
            return
          } catch (err) {
            lastErr = err
            const msg = err instanceof Error ? err.message : String(err)
            // Categorize the error so the frontend can show specific guidance.
            let errorCode: string
            if (/429|connection minutes limit/i.test(msg)) errorCode = 'quota_exceeded'
            else if (/401|403|unauthorized|invalid/i.test(msg)) errorCode = 'auth'
            else if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(msg)) errorCode = 'network'
            else errorCode = 'unknown'
            livekitState.status = 'failed'
            livekitState.error = msg
            livekitState.errorCode = errorCode
            console.error(`❌ LiveKit connect failed (${errorCode}, attempt ${attempt + 1}/3): ${msg.substring(0, 200)}`)
            if (attempt < 2) {
              const waitMs = backoffSchedule[attempt]
              console.error(`   Retrying in ${waitMs / 1000}s...`)
              await new Promise(r => setTimeout(r, waitMs))
            }
          }
        }
        // All attempts failed. Drop the dead instance; leave status='failed' so
        // /health surfaces it and the frontend can retry /connect-room.
        activeRoom = null
        activeRoomName = null
        console.error('❌ createRoomSession: all 3 connect attempts failed — giving up (status=failed)')
        throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
      } finally {
        createRoomSessionInflight = null
      }
    }
    createRoomSessionInflight = run()
    return createRoomSessionInflight
  }

  // destroyRoomSession(reason): tear down the active room session and DISCARD
  // the Room instance (never reused). A hung rtc-node disconnect() (signal-less
  // waitFor at room.js:579) is made harmless by racing it against a 10s timeout:
  // on timeout we just log and drop the instance — nothing reuses it, so a
  // zombie WS at the Rust layer can't wedge the next session. Idempotent.
  let destroyingRoomSession = false
  const destroyRoomSession = async (reason: string): Promise<void> => {
    if (destroyingRoomSession) return
    activeSession = null  // the room handlers must not touch a torn-down session
    cancelPendingSwitch('room_destroyed', false)
    if (!activeRoom) {
      // Already idle — still ensure billing backstop is armed.
      livekitState.status = 'idle'
      releaseAgents() // ensure no lingering host/slots keep the machine alive
      armIdleExitTimer(`destroyRoomSession(${reason}) — already idle`)
      return
    }
    destroyingRoomSession = true
    const room = activeRoom
    const ghostRoomName = activeRoomName
    // Drop the reference immediately so nothing (handlers, sweeps) touches it.
    activeRoom = null
    activeRoomName = null
    phoneRoomName = null
    clearPhoneCode()
    if (aloneTimer) { clearTimeout(aloneTimer); aloneTimer = null }
    meetingCanvasInRoom = false
    cancelFastLeaveTimer()
    intentionalLeave = true  // suppress the Disconnected handler's auto-rejoin
    // Close the encoder before the socket: RecorderIO reads the session's audio io, and a
    // disconnect mid-write truncates the last seconds of the file. finishRecording bounds
    // its own wait on ffmpeg, so this cannot hold up the billing backstop.
    await finishRecording(reason)
    console.log(`🚪 Destroying room session (${reason}) — disconnecting + discarding Room instance`)
    try {
      const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 10_000))
      const result = await Promise.race([room.disconnect().then(() => 'ok' as const), timeout])
      if (result === 'timeout') {
        console.error('⚠️ room.disconnect() still pending after 10s (zombie WS) — abandoning the instance')
        try { (room as any).ffiHandle?.dispose?.() } catch {}
        // Not awaited: a browser room gets a fresh name next time (a phone room keeps the caller's, and its caller still counts as an occupant), and slow API calls must not hold up a reconnect.
        void cleanupGhostRoom(ghostRoomName, AGENT_SELF_IDENTITY).then((outcome) => console.log(`👻 hung disconnect cleanup for ${ghostRoomName}: ${outcome}`))
      }
    } catch (e) {
      console.error('destroyRoomSession room.disconnect failed:', e)
    }
    livekitState.status = 'idle'
    livekitState.error = null
    livekitState.errorCode = null
    releaseAgents() // session torn down → clear host + kill slots so idle-exit can fire
    armIdleExitTimer(`destroyRoomSession(${reason})`)
    destroyingRoomSession = false
  }

  // Wire the module-level HTTP control hooks now that the room-session lifecycle
  // functions exist. The /connect-room and /leave-room endpoints call these.
  //
  // NOTE (frontend migration): ChatSessionProvider should later call
  // POST /connect-room FIRST and mint its LiveKit token from the returned
  // { roomName } (which connectRoomHook resolves to). During rollout, the legacy
  // GET /room-code endpoint keeps returning the last-created room NAME so old
  // frontends still function.
  canvasTokenHook = async () => {
    if (!activeRoomName) return null
    const token = await mintRoomToken(activeRoomName, { identity: MEETING_CANVAS_IDENTITY, name: 'Meeting Canvas', metadata: { type: 'canvas' } }, { canPublish: false, canSubscribe: true, canPublishData: false })
    return { token, url: process.env.LIVEKIT_URL || '', room: activeRoomName }
  }

  projectDirHook = () => workingDir
  viewTokenHook = async (withToken) => {
    if (!activeRoom || !activeRoomName) return null
    const llm = currentLLM as any
    const busy = llm?.busyState?.() ?? {}
    const view: Record<string, unknown> = {
      live: true,
      room: activeRoomName,
      sessionId: llm?.sessionId ?? currentResumeSessionId ?? null,
      since: roomJoinedAt,
      phoneCall: inPhoneRoom(),
      busy: { turnInFlight: !!busy.turnInFlight, compacting: !!busy.compacting, permissionPending: !!busy.permissionPending },
      tasks: (() => { try { return llm?.getRunningTasks?.() ?? [] } catch { return [] } })(),
    }
    if (!withToken) return view
    // Hidden + subscribe-only: no tracks, no data, invisible to the other participants (and the agent).
    const token = await mintRoomToken(activeRoomName, { identity: `${VIEWER_IDENTITY_PREFIX}${randomUUID().slice(0, 8)}`, name: 'Viewer', metadata: { type: 'viewer' }, ttl: '2h' },
      { canPublish: false, canPublishData: false, canSubscribe: true, canUpdateOwnMetadata: false, hidden: true })
    return { ...view, token, url: process.env.LIVEKIT_URL || '' }
  }

  connectRoomHook = async (phoneRoom?: string): Promise<string> => {
    const busy = () => Object.assign(new Error('busy: the agent is in another session'), { code: 'busy' })
    intentionalLeave = false
    cancelIdleExitTimer()
    // CONNECT TIMING: stamp the server's request-incoming moment (the user asked
    // to timestamp this explicitly). New attempt → fresh timeline.
    ctReset()
    ctMark('connect-room received (server)')
    // Idempotency: an active session with a user present is reused (return its
    // room name). An active-but-empty session (agent joined, user never showed,
    // or a stale race) is torn down and replaced with a fresh one.
    const plan = planConnectRoom({
      activeRoomName: activeRoom ? activeRoomName : null,
      occupied: !!activeRoom && peopleIn(activeRoom) > 0,
      // A caller's room is never handed to a browser, even once the caller has left.
      phoneCallLive: inPhoneRoom() || isPhoneRoomName(activeRoomName),
      phoneRoom,
    })
    if (plan === 'busy') {
      console.log(`🔌 /connect-room — busy: ${phoneRoom ? 'a user is in another room' : 'a phone call is live'} (${activeRoomName})`)
      throw busy()
    }
    if (plan === 'reuse') {
      console.log(`🔌 /connect-room — already connected with a user present, reusing ${activeRoomName}`)
      return activeRoomName as string
    }
    if (activeRoom && activeRoomName) {
      console.log('🔌 /connect-room — active room is empty; tearing down + creating fresh')
      await destroyRoomSession('connect-room replacing empty session')
    }
    const targetRoomName = phoneRoom || buildRoomName()
    if (phoneRoom) phoneRoomName = phoneRoom
    console.log(`🔌 /connect-room — creating fresh room session: ${targetRoomName}${phoneRoom ? ' (phone call)' : ''}`)
    await createRoomSession(targetRoomName)
    // A concurrent browser connect won the in-flight join: that room is not the caller's.
    if (phoneRoom && activeRoomName !== phoneRoom) throw busy()
    // A browser connect that awaited an in-flight phone join: never hand it the caller's room.
    if (!phoneRoom && isPhoneRoomName(activeRoomName)) throw busy()
    // Return the room the agent actually joined. When a concurrent /connect-room
    // call awaited an in-flight session, activeRoomName is the first call's room
    // name — which differs from targetRoomName generated here. Always use the
    // actual active name so the client mints a token for the right room.
    return activeRoomName || targetRoomName
  }
  leaveRoomHook = async (reason: string) => {
    if (aloneTimer) { clearTimeout(aloneTimer); aloneTimer = null }
    if (!activeRoom) return  // already out — no-op
    // Never abandon a user who is CURRENTLY in the room. Stale/racing
    // leave-room calls (a previous client's teardown landing after a new
    // client joined) were kicking the agent out mid-adopt, stranding the new
    // user on "Connecting..." (observed 2026-07-28). The alone-timer handles
    // the real departure when they actually leave.
    if (peopleIn(activeRoom) > 0) {
      console.log(`🛑 /leave-room ignored (${reason}) — ${peopleIn(activeRoom)} participant(s) still in room`)
      return
    }
    console.log(`🚪 /leave-room (${reason}) — destroying room session`)
    await destroyRoomSession(`explicit leave (${reason})`)
  }

  // bug-reporter skill hook — forwards a validated bug payload to the frontend
  // via the LiveKit data channel. Frontend (which holds the Supabase keys for
  // the existing log-upload flow) is responsible for the actual Supabase write.
  // Enriches with the agent-side facts the frontend doesn't already have on
  // hand (voice_mode + sandbox_id from FLY_MACHINE_ID — version it can read
  // from /health, session_id it tracks via preSelectedSessionId).
  bugReportHook = (reportId, payload) => {
    const sandboxId = process.env.FLY_MACHINE_ID || null
    let osbornVersion: string | undefined
    try {
      for (const rel of ['../package.json', '../../package.json']) {
        try {
          const pkg = JSON.parse(readFileSync(join(__dirname, rel), 'utf8'))
          if (pkg.name === 'osborn' && pkg.version) { osbornVersion = pkg.version; break }
        } catch { /* try next */ }
      }
    } catch { /* version optional */ }
    console.log(`🪲 Bug report ${reportId.slice(0, 8)} (${payload.type}/${payload.severity}): ${payload.title}`)
    sendToFrontend({
      type: 'bug_report',
      reportId,
      payload,
      context: {
        voice_mode: currentVoiceMode,
        sandbox_id: sandboxId,
        osborn_version: osbornVersion,
      },
    }).catch((e) => console.error('❌ bugReportHook sendToFrontend failed:', e))
  }

  // 0.9.83: boot IDLE — do NOT eager-connect to LiveKit at startup. Under the
  // fresh-Room-per-session model there is no persistent room to join at boot;
  // the agent only joins when a user arrives via POST /connect-room (which
  // awaits createRoomSession). This also removes the old boot-time
  // connectWithRetry() eager connect entirely. The idle-exit timer is armed so
  // a machine that boots but never receives a /connect-room still stops itself
  // (billing protection) instead of idling forever.
  livekitState.status = 'idle'
  console.log('🟢 Agent booted — idle, awaiting POST /connect-room to join LiveKit')
  armIdleExitTimer('boot idle (no session yet)')

  // Keep main() alive forever — without this the await chain ends and Node
  // exits 0, which Fly treats as a clean shutdown. The HTTP API server + timers
  // keep the process responsive.
  await new Promise(() => {})
}

// Run
main().catch(console.error)

'use client'

import React, { useState, useEffect, useRef, useCallback, useMemo, useReducer } from 'react'
import {
  useVoiceAssistant,
  useDataChannel,
  useLocalParticipant,
  useRoomContext,
} from '@livekit/components-react'
import { RoomEvent, ConnectionState, Track, createAudioAnalyser } from 'livekit-client'
import '@livekit/components-styles'
import { MarkdownMessage } from './MarkdownMessage'
import LiveClock from './LiveClock'
import ModelBadge from './ModelBadge'
import AgentHealthNotice from './AgentHealthNotice'
import type { KeyHealthEntry } from '@/lib/agent-health'
import { fastBrainLabel } from '@/lib/modelBadge'
import { heldReplay } from '@/lib/call-shell'
import { LogsDrawer, MachineChipBadge, IDE_DOT_CLASS, IDE_STATE_LABEL, CODE_ICON_PATH, type MachineData } from './LogsDrawer'
import { ApprovalPicker } from './voice/ApprovalPicker'
import { SuggestIssues, type AttentionCards } from './voice/SuggestIssues'
import { recentTalk } from '../lib/recent-talk'
import { PrivacyPicker, type ProjectMode } from './voice/PrivacyPicker'
import { FilesExplorerModal } from './FilesExplorerModal'
import { uploadFile, isSupabaseConfigured, type UploadResult } from '../lib/supabase'
import { createSupabaseBrowser } from '../lib/supabase-browser'
import { submitBugReport } from '../lib/bug-report'
import { chatDocumentTitle, groupSessionsByDate, deriveSessionTitle, sessionActivityTime, sortSessionsByActivity } from '@/lib/sessions'
import { chatUrlForSession, liveSessionKey, liveSessionRecord, pinnedSessionCwd, sessionMessagesQuery } from '@/lib/chat-url'
import { cacheTranscript, readCachedTranscript, reconcileReplay } from '@/lib/transcript-cache'
import { agentReadUrl } from '@/lib/agent-read'
import { useHeaderPanel } from '@/lib/use-header-panel'
import { useChatSession, type ChatHandle } from './ChatSessionProvider'
import { useSearchParams } from 'next/navigation'
import { usePanelExclusive, useViewportClamp, addTimeTag, formatElapsed, toolMetaFromEvent, toolTarget, completeToolRow, type ToolMeta, type ChatMessage, type CompactionMarker, type StewardVerdict, type StewardGateRecord, type SidecarRecord, agentResultRow, stewardGateLine, stewardGateRow, type SpeakingChunk, type SessionInfo, type SlotInfo, type GeneratedFile } from './voice/shared'
import { MicLevelStrip, StatusIndicator, VoiceVisualizer } from './voice/OrbStatus'
import { MIC_LEVEL_INTERVAL_MS, publishMicLevel, pulseGotIt } from '@/lib/mic-level'
import { MicBanner } from './voice/MicBanner'
import { RESUME_CHIP_TIMEOUT_MS, resumeChipLabel, resumeChipReducer } from '@/lib/resume-chip'
import { backgroundSessionTitle } from '@/lib/rooms'
import { pendingSwitchLabel, switchFailureText, switchPendingReducer } from '@/lib/switch-ui'
import { isRedundantFinal } from '@/lib/claude-output'
import { isAgentIdentity, isAuthGateTerminal } from '@/lib/connect-gate'
import { newClientMsgId, rememberTyped, takeTypedEcho, isRapidDoubleSend, userBubbleText, fastBrainQuote, type PendingTyped } from '@/lib/chat-echo'
import { historyTurns, isControlNotice } from '@/lib/control-text'
import { MIC_DENIED_EVENT, isMicDenied, micErrorKind, micShownMuted, noteMicBannerShown, setMicDenied, shouldAutoEnableMic, shouldShowMicBanner, type KV, type MicErrorKind } from '@/lib/mic-permission'
import { InstancesPanel } from './voice/InstancesPanel'
import { AudioControls } from './voice/AudioControls'
import { RoomsSidebar, RoomsBar, type Room } from './voice/RoomsRail'
import { getToolRiskLevel, type PermissionRequest, type ApprovalMode } from './voice/PermissionModal'
import { TextInput, type AttachedFile } from './voice/TextInput'
import { attachmentKind, isVideoFile } from '@/lib/attachments'
import { AgentsPopover } from './voice/AgentsPopover'
import { SkillViewer, rolesData, type NamedAgent, type RolesData } from './AgentStore'
import { useSkillStore, type SkillTransport } from '../lib/skill-store'
import { useUserAgents } from '../lib/user-agents'
import { SkillsPopover } from './voice/SkillsPanel'
import { ChatPanel } from './voice/ChatPanel'
import type { FileRestoreState, PromptCheckpoint } from '@/lib/key-moments'
import { CallPill } from './voice/CallPill'
import { MeetingMuteControl, type MeetingMuteState } from './voice/MeetingMuteControl'
import { RightPanel, PanelToggleButton, PANEL_ANCHOR_ATTR } from './panel/RightPanel'
import { usePaneSize } from '@/lib/use-pane-size'
import { PanelDataProvider, usePanelState, type PanelData } from './panel/PanelDataContext'
import { resolveTabId } from './panel/registry'
import { useAttentionRelay } from '@/lib/attention'
import { isOAuthInProgress, shouldAutoOpenAuthModal } from '@/lib/connect-gate'
import { AUTO_OPEN_OUTPUTS_ON_WRITE, CONTENT_REPLY_TIMEOUT_MS, LOAD_ERROR_NO_REPLY, LEGACY_FAVORITES_KEY, contentRequestFor, favoriteRepairAction, favoritesStorageKey, isSensitivePath, favoriteSaveOutcome, regeneratePrompt, fileFromToolEvent, fileIdentity, isImageName, markUnread, replaceArtifacts, timeUnderDay, toMs, upsertAgentFile } from '@/lib/outputs-model'
import { FLOOR_MAX, afterAnalyserBuild, bargeInTiming, duckOnset, planAgentTrack, type AgentTrackState, learnEchoFloor, liftEchoFloor, duckRestoreHoldMs, shouldLiftOnRestore } from '@/lib/echo-floor'

// Folder icon: the workspace chip, its More-menu row below pane-xl, and Files Explorer.
const FOLDER_ICON_PATH = 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z'
// Meeting (camera) and Background agents (two circles): header buttons, their More-menu rows, the phone sheet.
const MEETING_ICON_PATH = 'M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z'
const INSTANCES_ICON = <><circle cx="9" cy="12" r="5" /><circle cx="15" cy="12" r="5" /></>
// A row of the header's More menu.
const MORE_ROW = 'w-full flex items-center gap-2.5 px-3 py-2.5 text-left text-[13px] text-gray-300 hover:bg-gray-800/70 transition-colors disabled:opacity-40 disabled:cursor-not-allowed'

// ── Audio settings panel (Phase C) ───────────────────────────────────────
// The audit (C / P0-2) wanted an in-app audio panel instead of relying on the
// browser's mic dialog; this was the genuinely-missing piece. Mic + speaker
// pickers (live-switched via LiveKit's room.switchActiveDevice) and a speaker
// test tone. Device labels only populate once the user has allowed mic access.
const NOOP_KV: KV = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
/** sessionStorage, or a no-op store where it is unavailable (SSR, blocked). */
function micStore(): KV {
  try { return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : NOOP_KV } catch { return NOOP_KV }
}

function AudioPopover({ disabled }: { disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  usePanelExclusive('audio', open, setOpen)
  const popRef = useViewportClamp(open)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <div className="relative">
      <button onClick={() => setOpen((v) => !v)} disabled={disabled}
        aria-label="Audio settings" title="Audio (mic & speaker)" aria-haspopup="dialog" aria-expanded={open}
        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium transition-all ${
          disabled ? 'text-gray-600 cursor-not-allowed'
            : open ? 'bg-amber-500/20 text-amber-300' : 'text-gray-500 hover:bg-gray-800/60 hover:text-gray-200'
        }`}>
        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072M18.364 5.636a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
        </svg>
        <span className="hidden pane-2xl:inline">Audio</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div ref={popRef} role="dialog" aria-label="Audio settings" className="fixed inset-x-0 bottom-0 max-h-[78vh] overflow-y-auto sm:overflow-hidden sm:absolute sm:inset-x-auto sm:bottom-auto sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:max-h-none sm:w-[min(22rem,calc(100vw-1.5rem))] z-50 bg-gray-900 border border-gray-700/60 rounded-t-2xl sm:rounded-xl shadow-2xl pb-[env(safe-area-inset-bottom)] sm:pb-0">
            <div className="px-3 py-2 border-b border-gray-800">
              <span className="text-xs font-semibold text-gray-200">🎧 Audio</span>
            </div>
            <div className="p-3">
              <AudioControls />
            </div>
          </div>
        </>
      )}
    </div>
  )
}

// Public props for VoiceRoom. All session-level state (token, disconnect
// handler, agent-ready callback, auth callback, preSelectedSessionId,
// provider) now lives in ChatSessionProvider and is read via
// useChatSession() inside the default export below. Only truly
// UI-local flags remain as props.
interface VoiceRoomProps {
  waitingMode?: boolean
}

// True for the agent's two ephemeral compaction `claude_output` bubbles
// ("Teaching Osborn …" on start, "Osborn learned …" on complete — see
// agent/src/index.ts buildOnCompactionEvent). Phase 1 renders compaction as a
// dedicated, persistent, expandable marker from the raw compaction_* events, so
// these bubbles are suppressed to avoid showing the same event twice. Loose
// contains-match: a bigger agent copy rewrite just falls back to a plain bubble
// rather than breaking.
function isCompactionBubbleText(text: unknown): boolean {
  return typeof text === 'string' && /Teaching Osborn|Osborn learned/.test(text)
}

// A persisted compaction marker as it arrives from the agent (sidecar via
// /session-messages or the prior_messages push). `at` is an ISO string.
interface PriorCompaction {
  at?: string | number | null
  trigger?: string
  skillNames?: string[]
  skillsWritten?: number
  integrityWarning?: string
}

// Build the prior-conversation block for a resumed session: real timestamps plus
// Slack-style date dividers wherever the calendar day changes, AND the durable
// "Conversation compacted" markers interleaved at their real transcript position.
// Shared by the HTTP hydration path (mount-time fetch) and the data-channel
// prior_messages fallback — both emit `prior-` prefixed ids so whichever lands
// second is deduped. The markers come from the agent's compaction sidecar
// (compaction-log.ts), so a reload shows every past compaction, not just live ones.
function buildPriorItems(
  sessionId: string,
  msgs: Array<{ role: string; content: string; ts?: string | number | null }>,
  compactions?: PriorCompaction[],
  steward?: SidecarRecord[],
): ChatMessage[] {
  // Unified timeline: messages (kind 0) and compaction markers (kind 1), merged by
  // timestamp. A tie puts the marker AFTER the messages at that instant — a
  // compaction happens once those turns already exist.
  type Row =
    | { kind: 0; t: number; idx: number; role: string; content: string }
    | { kind: 1; t: number; idx: number; comp: CompactionMarker }
    | { kind: 2; t: number; idx: number; verdict: StewardVerdict }
    | { kind: 3; t: number; idx: number; gate: StewardGateRecord }
    | { kind: 4; t: number; idx: number; result: Extract<SidecarRecord, { result: string }> }

  const rows: Row[] = []
  // Bug 14bedf48: control notices in the stored history are not You bubbles.
  historyTurns(msgs).forEach((m, i) => rows.push({ kind: 0, t: m.t, idx: i, role: m.role, content: m.content }))
  ;(compactions ?? []).forEach((c, i) => {
    const t = c.at != null ? new Date(c.at).getTime() : NaN
    if (Number.isNaN(t)) return // a marker with no usable timestamp can't be placed
    const skillNames = Array.isArray(c.skillNames) ? c.skillNames.filter((s): s is string => typeof s === 'string') : []
    rows.push({
      kind: 1,
      t,
      idx: i,
      comp: {
        trigger: typeof c.trigger === 'string' ? c.trigger : undefined,
        skillNames,
        skillsWritten: typeof c.skillsWritten === 'number' ? c.skillsWritten : skillNames.length,
        at: t,
        integrityWarning: typeof c.integrityWarning === 'string' ? c.integrityWarning : undefined,
      },
    })
  })

  ;(Array.isArray(steward) ? steward : []).forEach((v, i) => {
    const t = new Date(v?.at).getTime()
    if (Number.isNaN(t)) return
    if ('verdict' in v && v.verdict) rows.push({ kind: 2, t, idx: i, verdict: v })
    else if ('gate' in v && v.gate) rows.push({ kind: 3, t, idx: i, gate: v })
    else if ('result' in v && v.agent && typeof v.result === 'string') rows.push({ kind: 4, t, idx: i, result: v })
  })

  rows.sort((a, b) => (a.t !== b.t ? a.t - b.t : a.kind !== b.kind ? a.kind - b.kind : a.idx - b.idx))

  const items: ChatMessage[] = []
  let lastDay = ''
  for (const r of rows) {
    const t = new Date(r.t)
    const day = r.t > 0 ? t.toLocaleDateString([], { month: 'short', day: 'numeric' }) : ''
    if (day && day !== lastDay) {
      lastDay = day
      items.push({ id: `prior-day-${day}-${sessionId}`, role: 'system', content: `── ${day} ──`, timestamp: t })
    }
    if (r.kind === 4) {
      items.push(agentResultRow(`prior-agent-result-${r.idx}-${sessionId}`, r.result))
    } else if (r.kind === 3) {
      items.push(stewardGateRow(`prior-steward-gate-${r.idx}-${sessionId}`, r.gate))
    } else if (r.kind === 2) {
      items.push({
        id: `prior-steward-${r.idx}-${sessionId}`,
        role: 'system',
        content: `Steward: ${r.verdict.verdict}`,
        timestamp: t,
        steward: r.verdict,
      })
    } else if (r.kind === 1) {
      items.push({
        id: `prior-compaction-${r.idx}-${sessionId}`,
        role: 'system',
        content: 'Conversation compacted',
        timestamp: t,
        compaction: r.comp,
      })
    } else {
      items.push({
        id: `prior-${r.idx}-${sessionId}`,
        role: (r.role === 'assistant' ? 'assistant' : 'user') as ChatMessage['role'],
        content: r.content,
        timestamp: t,
      })
    }
  }
  if (items.length > 0) {
    items.push({ id: `prior-sep-${sessionId}`, role: 'system', content: '── Today ──', timestamp: new Date() })
  }
  return items
}

// Inner component with LiveKit hooks
function VoiceRoomInner({
  onDisconnect,
  onAgentReady,
  onAuthRequired,
  onAuthResolved,
  onAuthInProgress,
  onVoiceActivity,
  onRoomCheck,
  registerChat,
  sendUserText,
  composerDraft,
  seedSent,
  waitingMode,
  preSelectedSessionId,
  agentUrl,
  seedPrompt,
  isController = true,
}: {
  onDisconnect?: () => void
  onAgentReady?: () => void
  onAuthRequired?: () => void
  /** Sign-in resolved (claude_auth_complete or claude_auth_error). */
  onAuthResolved?: (messageType: 'claude_auth_complete' | 'claude_auth_error') => void
  /** Sign-in modal open on an active OAuth step (holds off the connect watchdog). */
  onAuthInProgress?: (inProgress: boolean) => void
  onVoiceActivity?: () => void
  /** The room changed (reconnected, the agent left): have the provider check it. */
  onRoomCheck?: (room: ReturnType<typeof useRoomContext>, why: string) => void
  /** Hands the provider this room, its sender and a system-line writer. */
  registerChat?: (chat: ChatHandle) => () => void
  /** Typed user_text goes through the provider, which queues it while no agent is in the room. */
  sendUserText?: (text: string, payload: Uint8Array) => void
  /** The composer's text, kept across a remount. */
  composerDraft?: React.MutableRefObject<string>
  /** The seed prompt has been sent (held by the provider, so a remount does not resend it). */
  seedSent?: React.MutableRefObject<boolean>
  waitingMode?: boolean
  preSelectedSessionId?: string | null
  agentUrl?: string
  seedPrompt?: string | null
  /** False in a standby tab (another tab holds the room): no body fetches,
   *  previews or favorite recovery from here. */
  isController?: boolean
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const isControllerRef = useRef(isController)
  isControllerRef.current = isController
  // Project/workspace context for this session (from the chat URL via the
  // provider) — surfaced as a header chip so a stranger can see WHICH repo /
  // project the session is attached to (audit C1/P1-7; §12 found it invisible,
  // and a project session even opened in an empty placeholder dir).
  // The URL param is the launch-time fallback; the live session's own cwd
  // (resolved below, once the session list is known) wins after a switch.
  const urlCwd = useSearchParams()?.get('workingDirectory') || ''
  // Captured once: the project the page was launched into (mount hydration).
  const [launchCwd] = useState(urlCwd)
  const [pendingPermission, setPendingPermission] = useState<PermissionRequest | null>(null)
  // iOS recovery surfaces (2026-10-24 mobile branch, P1.6/P1.7). audioBlocked →
  // "tap to enable sound" bar when the room's AudioContext started suspended
  // (connect flow begins without a user gesture; the first TTS would play into
  // silence). micError → recovery overlay when mic capture fails — previously
  // MediaDevicesError was log-only and a denied mic meant an eternal spinner.
  const [audioBlocked, setAudioBlocked] = useState(false)
  const [micError, setMicError] = useState<MicErrorKind | null>(null)
  // Bug 0e5479b6: transient resume status, outside the transcript (never
  // copied or persisted); first assistant message or 30s clears it.
  const [resumeChip, dispatchResumeChip] = useReducer(resumeChipReducer, null)
  // #74 finish-then-switch: a switch the agent deferred until the live session's
  // current step finishes (session_switch_pending). Separate from the resume
  // chip, which clears on the first assistant message.
  const [switchPending, dispatchSwitchPending] = useReducer(switchPendingReducer, null)
  // Rooms search: one query for the rail (xl+) and the bar (below xl), both mounted.
  const [roomsQuery, setRoomsQuery] = useState('')
  useEffect(() => {
    if (!resumeChip) return
    const left = Math.max(0, resumeChip.startedAt + RESUME_CHIP_TIMEOUT_MS - Date.now())
    const id = setTimeout(() => dispatchResumeChip({ type: 'tick', now: Date.now() }), left + 50)
    return () => clearTimeout(id)
  }, [resumeChip])
  // Bug 7cf00ae6: once the browser denied the mic, nothing re-requests it on
  // its own (agent 'listening', session gate, LiveKit reconnect) — only the
  // user's explicit Try again / unmute. Flag lives in sessionStorage so the
  // provider's LiveKitRoom also stops publishing the mic on reconnect.
  const micDeniedRef = useRef(false)
  /** Set below: what to do when the browser lifts a denial mid-session. */
  const micUnblockedRef = useRef<(() => void) | null>(null)
  const micUserRetryRef = useRef(false)
  const micBannerShownRef = useRef(new Set<MicErrorKind>())
  useEffect(() => {
    // The provider reconciles the stored flag with the browser's Permissions
    // answer (granted/prompt clear it) and broadcasts; follow it here so the
    // auto-enable paths (agent 'listening', session gate) are allowed again.
    const read = () => {
      const was = micDeniedRef.current
      micDeniedRef.current = isMicDenied(micStore())
      if (was && !micDeniedRef.current) micUnblockedRef.current?.()
    }
    read()
    window.addEventListener(MIC_DENIED_EVENT, read)
    return () => window.removeEventListener(MIC_DENIED_EVENT, read)
  }, [])
  const markMicDenied = useCallback((denied: boolean) => {
    if (micDeniedRef.current === denied) return
    micDeniedRef.current = denied
    setMicDenied(micStore(), denied)
    try { window.dispatchEvent(new Event(MIC_DENIED_EVENT)) } catch { /* SSR */ }
  }, [])
  // Tool-approval mode — the single visible control (rendered in the Activity
  // log row). It lives on the AGENT (#364): saved in its config.yaml, applied
  // there to every permission request, browser and phone calls alike, and
  // reported here in agent_ready / approval_mode. The picker only asks the
  // agent to change it (set_approval_mode). Null until the agent reports one
  // (an older agent never does): the picker stays hidden and every request asks.
  //
  //   'ask'         → default; every request surfaces the inline approval card.
  //   'auto-review' → the agent approves ONLY low-risk requests (read-only tools
  //                   and in-workspace file writes, per its classifyRisk); they
  //                   arrive as permission_auto_approved and show the card,
  //                   marked auto-approved. Anything risky still asks.
  //   'allow-all'   → the agent approves every request (warns once here).
  //
  // SECURITY: the mode only answers requests the agent raises. It NEVER
  // disables the agent-side PreToolUse hook / canUseTool gate. A tool the agent
  // denies stays denied in every mode — DENY always wins.
  const [approvalMode, setApprovalModeState] = useState<ApprovalMode | null>(null)
  // The project's privacy mode (#688, #663), reported by the agent; null until it does (an older agent).
  const [projectMode, setProjectModeState] = useState<ProjectMode | null>(null)
  // "Suggest issues" (#575): the last answer and whether a request is out.
  const [attentionCards, setAttentionCards] = useState<AttentionCards | null>(null)
  const [attentionBusy, setAttentionBusy] = useState(false)
  const attentionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const attentionReqRef = useRef(0)  // the latest attention_suggest id; a reply for an older one is dropped
  useEffect(() => () => { if (attentionTimerRef.current) clearTimeout(attentionTimerRef.current) }, [])
  // One-time warning the first time "Allow all" auto-approves this session.
  const allowAllWarnedRef = useRef(false)
  // One-time notice the first time "Auto-review" auto-approves a low-risk request.
  const autoReviewNoticedRef = useRef(false)
  // Monotonic token so a transient auto-approved card auto-dismisses itself
  // without ever clearing a newer (possibly real, pending) card.
  const autoApprovedTokenRef = useRef(0)
  const [claudeAuthUrl, setClaudeAuthUrl] = useState<string | null>(null)
  const [claudeAuthStatus, setClaudeAuthStatus] = useState<'none' | 'required' | 'waiting' | 'waiting_code' | 'submitting' | 'complete' | 'error'>('none')
  // Sticky: the agent asked for Anthropic sign-in at least once this session and
  // it never completed. Drives the persistent "Anthropic sign-in required"
  // banner so dismissing the modal doesn't leave a fresh account on a silent,
  // dead session with no idea why the agent never replies (issue #53). Cleared
  // on claude_auth_complete.
  const [claudeAuthEverRequired, setClaudeAuthEverRequired] = useState(false)
  // Prompt discipline (issue #87 §6): once the user dismisses the Claude sign-in
  // modal, a later `claude_auth_required`/`claude_auth_url` re-emit (the agent's
  // auth flow can fire more than once) must NOT re-open the blocking modal — it
  // only updates the quiet terminal banner. The explicit "Sign in" button
  // bypasses this. A ref mirrors it so the stable data-message handler reads the
  // live value without re-subscribing.
  const [authPromptDismissed, setAuthPromptDismissed] = useState(false)
  // The agent is running on a fallback model and Claude sign-in is an optional
  // upgrade (`claude_auth_optional`, #144): the modal says so and offers Not now.
  const [claudeAuthOptional, setClaudeAuthOptional] = useState(false)
  const authPromptDismissedRef = useRef(false)
  // The message handler reads this, not the state: an optional sign-in must not mark the session as blocked.
  const authOptionalRef = useRef(false)
  authPromptDismissedRef.current = authPromptDismissed
  const dismissAuthModal = useCallback(() => {
    setAuthPromptDismissed(true)
    setClaudeAuthStatus('none')
  }, [])
  const [claudeAuthCode, setClaudeAuthCode] = useState('')
  // Tell the provider whether the user is mid-OAuth (issue #78): while the
  // sign-in modal is open on an active step the connect watchdog stays
  // disarmed; once it is dismissed (and agent_ready still hasn't fired) the
  // watchdog arms so the user gets Retry + Back instead of endless Connecting.
  const onAuthInProgressRef = useRef(onAuthInProgress)
  onAuthInProgressRef.current = onAuthInProgress
  useEffect(() => {
    onAuthInProgressRef.current?.(isOAuthInProgress(claudeAuthStatus))
  }, [claudeAuthStatus])
  useEffect(() => () => onAuthInProgressRef.current?.(false), [])
  const [agentConnected, setAgentConnected] = useState(false)
  // #87 model/provider badge — driven by REAL server signals, never the agent's
  // prose self-report. `mainProvider` ← agent_ready.provider, then kept live by
  // the GET /health → { provider } poll below; `agentVersion` ← that same /health.
  const [mainProvider, setMainProvider] = useState<string | null>(null)
  const [agentVersion, setAgentVersion] = useState<string | null>(null)
  // #87: per-key self-test results from GET /health (agent probes the active
  // fallback key). Drives AgentHealthNotice's "No working model" when every
  // configured key failed/expired. Absent on the Claude path / older agents.
  const [agentKeyHealth, setAgentKeyHealth] = useState<KeyHealthEntry[] | undefined>(undefined)
  // Multi-instance slots panel
  const [slots, setSlots] = useState<SlotInfo[]>([])
  const [spawnPending, setSpawnPending] = useState(false)
  const [spawnError, setSpawnError] = useState<string | null>(null)
  const [showInstancesPanel, setShowInstancesPanel] = useState(false)
  const [showHeaderMore, setShowHeaderMore] = useState(false) // desktop header overflow — consolidates the loose icon row into one labeled "More"
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([])
  const [agentState, setAgentState] = useState<string>('idle')
  const [speakingChunk, setSpeakingChunk] = useState<SpeakingChunk | null>(null)
  // The user's turn so far while they speak (#711): replaced by each user_interim, cleared by the committed user_transcript.
  const [liveUserText, setLiveUserText] = useState('')
  const [isMuted, setIsMuted] = useState(false)
  // Honesty guard: true only after the mic has been confirmed OFF (not merely
  // muted) for a grace period while the agent says it's listening — so the orb
  // never claims "Listening" when input is actually impossible (permission
  // denied / no device), without flickering during the normal connect gap.
  const [micConfirmedOff, setMicConfirmedOff] = useState(false)
  // Noise-cancellation (noise gate): agent-side transcript triage. State is
  // authoritative from the agent (noise_cancel_state) — meeting mode can
  // auto-engage it without a click here.
  const [noiseCancelOn, setNoiseCancelOn] = useState(false)
  const [gateDropped, setGateDropped] = useState<Array<{ text: string; verdict: string; ts: number }>>([])
  // Session management state
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  // Bug c50200ef: lists order by the agent's lastActivityAt (PR #20), not mtime.
  const sessionsByActivity = useMemo(() => sortSessionsByActivity(sessions), [sessions])
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null)
  // cwd the agent reported for a live session (current_session / session_switched).
  // A fresh session is not in the session list yet, so this is the only source
  // for pinning ?workingDirectory= (S11).
  const [reportedCwd, setReportedCwd] = useState<{ sessionId: string; cwd?: string | null } | null>(null)
  // Signed-in user id for the per-user live-session record (S13). undefined =
  // not resolved yet; null = no Supabase session (guest / self-hosted).
  const [liveUserId, setLiveUserId] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let cancelled = false
    if (!isSupabaseConfigured()) { setLiveUserId(null); return }
    createSupabaseBrowser().auth.getSession()
      .then(({ data }) => { if (!cancelled) setLiveUserId(data?.session?.user?.id ?? null) })
      .catch(() => { if (!cancelled) setLiveUserId(null) })
    return () => { cancelled = true }
  }, [])
  // Header project chip: prefer the LIVE session's own cwd (correct after a
  // switch to a session in another project), else the /chat URL param.
  const sessionCwd = (currentSessionId && sessions.find((x) => x.sessionId === currentSessionId)?.cwd) || urlCwd
  const projectName = (() => {
    if (!sessionCwd) return null
    const segs = sessionCwd.replace(/\/+$/, '').split('/').filter(Boolean)
    const leaf = segs[segs.length - 1] || ''
    return !leaf || leaf.toLowerCase() === 'workspace' ? 'Workspace' : leaf
  })()
  const [isLoadingSessions, setIsLoadingSessions] = useState(false)
  // Auto-resume prompt state
  const [showResumePrompt, setShowResumePrompt] = useState(false)
  const [recentSessionId, setRecentSessionId] = useState<string | null>(null)
  // Session gate: tracks whether user has chosen a session (or fresh start) before voice begins
  const [sessionGateCompleted, setSessionGateCompleted] = useState(false)
  // Copy feedback state for "Copy All Messages" button
  const [copyFeedback, setCopyFeedback] = useState(false)
  // Generated files state (plans + research artifacts)
  const [generatedFiles, setGeneratedFiles] = useState<GeneratedFile[]>([])
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null)

  // Favorited session files — a durable, user-pinned subset. Everything else in
  // the explorer can churn (session switch clears it, artifacts get pruned), but
  // favorites are persisted to localStorage WITH their metadata + Supabase URL,
  // so they survive reloads and are re-injected into the list on mount. This is
  // the "favorited files stay up even if everything else gets lost" behavior.
  //
  // #57: the localStorage cache is namespaced by signed-in user id. A single
  // browser-global key leaked one account's pinned files (and their durable
  // urls) to the next account that signed in on the same browser, so the cache
  // starts EMPTY and is loaded only once we know whose account this is.
  const favoritesKeyRef = useRef<string>(favoritesStorageKey(null))
  const [favoritesReady, setFavoritesReady] = useState(false)
  const [favoriteFiles, setFavoriteFiles] = useState<GeneratedFile[]>([])
  // Fast membership check keyed by filePath (stable per file).
  const favoritePaths = useMemo(() => new Set(favoriteFiles.map((f) => f.filePath)), [favoriteFiles])
  // Ref mirror so the async toggle can check membership without stale closures.
  const favoriteFilesRef = useRef(favoriteFiles)
  useEffect(() => { favoriteFilesRef.current = favoriteFiles }, [favoriteFiles])

  // Resolve the signed-in account, then load ITS favorites cache (#57). Until
  // this runs favorites stay empty, so a brand-new account never shows — or
  // back-fills to the server — a previous account's pins.
  useEffect(() => {
    let cancelled = false
    const load = (userId: string | null) => {
      if (cancelled) return
      const key = favoritesStorageKey(userId)
      favoritesKeyRef.current = key
      let cached: GeneratedFile[] = []
      try {
        let raw = localStorage.getItem(key)
        // One-time migration: a pre-#57 cache lived under the browser-global key.
        // Fold it into the GUEST namespace ONLY — a signed-in account must never
        // inherit another account's residue (#57) — then drop the global key.
        if (!raw && userId === null) raw = localStorage.getItem(LEGACY_FAVORITES_KEY)
        if (raw) {
          cached = (JSON.parse(raw) as GeneratedFile[]).map((f) => ({ ...f, updatedAt: new Date(f.updatedAt) }))
          try { localStorage.setItem(key, JSON.stringify(cached)) } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
      // Remove the legacy residue from this browser regardless of who is signed in.
      try { localStorage.removeItem(LEGACY_FAVORITES_KEY) } catch { /* ignore */ }
      setFavoriteFiles(cached)
      setFavoritesReady(true)
    }
    if (!isSupabaseConfigured()) { load(null); return () => { cancelled = true } }
    createSupabaseBrowser().auth.getUser()
      .then(({ data }) => load(data?.user?.id ?? null))
      .catch(() => load(null))
    return () => { cancelled = true }
  }, [])

  // Persist favorites to localStorage (per-device cache) AND the server (source
  // of truth, cross-device). Slim: metadata + durable URL only, never base64.
  // sessionId scopes the server-side blob so different sessions never leak into
  // each other; when sessionId is not yet known the POST is skipped (the caller
  // will retry once the agent reports the session).
  // Returns the HTTP status of the server write (null on network failure) so the
  // caller can roll back an optimistic star (UI#21: check res.ok, not only throws).
  const persistFavorites = useCallback(async (next: GeneratedFile[]): Promise<number | null> => {
    try { localStorage.setItem(favoritesKeyRef.current, JSON.stringify(next)) } catch { /* quota — ignore */ }
    try {
      const res = await fetch('/api/favorites', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ favorites: next }),
      })
      return res.status
    } catch { return null }
  }, [])
  const setFavoritesNow = useCallback((next: GeneratedFile[]) => {
    favoriteFilesRef.current = next
    setFavoriteFiles(next)
  }, [])
  const [pinError, setPinError] = useState<string | null>(null)
  const lastPinFailRef = useRef<GeneratedFile | null>(null)

  // Point a favorite at a durable url (persisted) and graft it onto the row.
  const setFavoriteUrl = useCallback((filePath: string, url: string) => {
    if (!favoriteFilesRef.current.some((f) => f.filePath === filePath && !f.url)) return
    const withUrl = favoriteFilesRef.current.map((f) => (f.filePath === filePath ? { ...f, url } : f))
    setFavoritesNow(withUrl)
    void persistFavorites(withUrl)
    setGeneratedFiles((prev) => prev.map((f) => (f.filePath === filePath ? { ...f, url: f.url || url } : f)))
  }, [persistFavorites, setFavoritesNow])

  // Upload a file's FULL body (text, or base64 image) as the favorite's durable
  // copy. Callers make sure the body is complete (never a truncated preview).
  const saveDurableCopy = useCallback(async (file: GeneratedFile): Promise<boolean> => {
    if (typeof file.content !== 'string' || file.content.length === 0 || file.truncated) return false
    try {
      const image = !!file.isImage || isImageName(file.fileName)
      let blob: Blob
      if (image) {
        const bin = atob(file.content)
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        blob = new Blob([bytes], { type: file.mimeType || 'application/octet-stream' })
      } else {
        blob = new Blob([file.content], { type: 'text/plain' })
      }
      const fd = new FormData()
      fd.append('file', blob, file.fileName)
      fd.append('folder', 'favorites')
      const res = await fetch('/api/upload', { method: 'POST', body: fd })
      const j = res.ok ? await res.json().catch(() => null) : null
      const url: string | undefined = j?.url
      if (!url) return false
      setFavoriteUrl(file.filePath, url)
      return true
    } catch { return false /* best effort — the pin is saved, just without a durable copy */ }
  }, [setFavoriteUrl])

  // Optimistic pin/unpin (UI#21): the star flips in the click, the server write
  // runs in the background, and a failed write rolls back with a retryable
  // notice. 401 = guest, whose favorites are device-local by design.
  // Never sends anything to the agent (no `[favorited]` user_text).
  const toggleFavorite = useCallback(async (file: GeneratedFile) => {
    const before = favoriteFilesRef.current
    const prevEntry = before.find((f) => f.filePath === file.filePath)
    const currentlyFav = !!prevEntry
    const slim: GeneratedFile = {
      filePath: file.filePath, fileName: file.fileName, url: file.url,
      type: file.type, source: file.source, updatedAt: file.updatedAt,
      isImage: file.isImage, mimeType: file.mimeType,
    }
    setPinError(null)
    setFavoritesNow(currentlyFav ? before.filter((f) => f.filePath !== file.filePath) : [...before, slim])
    if (!currentlyFav) {
      setGeneratedFiles((prev) => prev.some((f) => f.filePath === file.filePath) ? prev : [{ ...file }, ...prev])
    }
    const outcome = favoriteSaveOutcome(await persistFavorites(favoriteFilesRef.current))
    if (outcome === 'rollback') {
      const cur = favoriteFilesRef.current
      const rolled = currentlyFav
        ? (cur.some((f) => f.filePath === file.filePath) ? cur : [...cur, prevEntry!])
        : cur.filter((f) => f.filePath !== file.filePath)
      setFavoritesNow(rolled)
      try { localStorage.setItem(favoritesKeyRef.current, JSON.stringify(rolled)) } catch { /* ignore */ }
      lastPinFailRef.current = file
      setPinError(currentlyFav ? `Couldn't unpin ${file.fileName}.` : `Couldn't save pin for ${file.fileName}.`)
      return
    }
    // Durable copy, in the background, so the pin opens on any device. Only
    // when we hold the FULL text: never upload a truncated preview or an image
    // placeholder as the permanent copy.
    if (!currentlyFav && !file.url && typeof file.content === 'string' && file.content.length > 0
      && !file.isImage && !isImageName(file.fileName) && !file.truncated) {
      await saveDurableCopy(file)
    }
  }, [persistFavorites, setFavoritesNow, saveDurableCopy])
  const retryPin = useCallback(() => {
    const f = lastPinFailRef.current
    lastPinFailRef.current = null
    if (f) void toggleFavorite(f)
  }, [toggleFavorite])

  // Surface favorites in the explorer whenever the set changes (initial load,
  // server sync, or a toggle) — so a returning user always sees their pinned
  // files even before the agent/Supabase reports this session's files.
  useEffect(() => {
    if (favoriteFiles.length === 0) return
    setGeneratedFiles((prev) => {
      const have = new Set(prev.map((f) => f.filePath))
      const missing = favoriteFiles.filter((f) => !have.has(f.filePath))
      return missing.length ? [...missing, ...prev] : prev
    })
  }, [favoriteFiles])

  // Bug 55033541: repair a favorite that has no durable copy as soon as its
  // body comes back from the agent machine (opened in Outputs / Files view):
  // take the agent's uploaded url, or upload the full body. Once per path.
  const repairingFavoritesRef = useRef(new Set<string>())
  useEffect(() => {
    if (!isController) return // a standby tab never recovers / uploads
    for (const fav of favoriteFiles) {
      if (fav.url || repairingFavoritesRef.current.has(fav.filePath)) continue
      const live = generatedFiles.find((f) => f.filePath === fav.filePath)
      const action = favoriteRepairAction(fav, live)
      if (!action || !live) continue
      repairingFavoritesRef.current.add(fav.filePath)
      if (action.kind === 'set-url') setFavoriteUrl(fav.filePath, action.url)
      else void saveDurableCopy(live) // one attempt per page (no upload loop on failure)
    }
  }, [favoriteFiles, generatedFiles, setFavoriteUrl, saveDurableCopy, isController])

  // Cross-device favorites — SERVER IS AUTHORITATIVE. User-level (not session-level)
  // so favorites persist across sessions. Runs once per session to sync.
  //  - if the server has a record → replace local with it (cross-device propagation)
  //  - if no server record yet → seed from localStorage so first sync preserves existing stars.
  const syncedSessionRef = useRef<string | null>(null)
  useEffect(() => {
    // Wait until we know which session we're in; also guard against running
    // twice for the same session if currentSessionId identity changes.
    if (!currentSessionId) return
    // #57: do not reconcile until we know whose account's cache to read/write,
    // or a fresh account could back-fill a prior account's residue to its blob.
    if (!favoritesReady) return
    if (syncedSessionRef.current === currentSessionId) return
    syncedSessionRef.current = currentSessionId

    const favKey = favoritesKeyRef.current
    let cancelled = false
    fetch(`/api/favorites`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled || !json) return

        // Read whatever is currently in this account's localStorage — may include
        // items that were starred but whose POST failed in a previous session.
        let local: GeneratedFile[] = []
        try {
          const raw = localStorage.getItem(favKey)
          if (raw) local = (JSON.parse(raw) as GeneratedFile[]).map((f) => ({ ...f, updatedAt: new Date(f.updatedAt) }))
        } catch { /* ignore */ }

        if (json.exists && Array.isArray(json.favorites)) {
          const server = (json.favorites as GeneratedFile[]).map((f) => ({ ...f, updatedAt: new Date(f.updatedAt) }))
          // Merge: server is authoritative, but also keep any localStorage items
          // not yet on the server (guards against a failed POST in a prior session).
          const serverPaths = new Set(server.map((f) => f.filePath))
          const localOnly = local.filter((f) => f.filePath && !serverPaths.has(f.filePath))
          const merged = localOnly.length > 0 ? [...server, ...localOnly] : server
          setFavoriteFiles(merged)
          try { localStorage.setItem(favKey, JSON.stringify(merged)) } catch { /* ignore */ }
          // Back-fill server if we found local-only items (they missed a POST).
          if (localOnly.length > 0) {
            fetch('/api/favorites', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ favorites: merged }),
            }).catch(() => {})
          }
        } else if (local.length > 0) {
          // No server record yet — seed from localStorage (first-time / migration).
          fetch('/api/favorites', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ favorites: local }),
          }).catch(() => {})
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [currentSessionId, favoritesReady])
  const [fileCopyFeedback, setFileCopyFeedback] = useState<string | null>(null)
  // Full-screen Files view: reachable only through "Expand" in the Outputs drawer.
  const [isFilesModalOpen, setIsFilesModalOpen] = useState(false)
  // Right-side living panel (L4): open/tab/width persisted in localStorage `vn-panel`.
  const panel = usePanelState()
  const outputsVisible = panel.open && resolveTabId(panel.tab) === 'outputs'
  const outputsVisibleRef = useRef(outputsVisible)
  useEffect(() => { outputsVisibleRef.current = outputsVisible }, [outputsVisible])
  const [outputsPreviewPath, setOutputsPreviewPath] = useState<string | null>(null)
  // Named agents (skills: skillStore, below sendJson)
  // null until the machine sends its list (agent_ready); [] when it sent none.
  const [namedAgents, setNamedAgents] = useState<NamedAgent[] | null>(null)
  const [agentRoles, setAgentRoles] = useState<RolesData | null>(null)
  const [showAddSkill, setShowAddSkill] = useState(false)
  const [showMobileMenu, setShowMobileMenu] = useState(false)
  // Burger-sheet → popover bridges: incrementing these force-opens the
  // header-less (hideTrigger) Agents/Skills panels rendered at top level,
  // after the sheet has closed.
  const [agentsOpenReq, setAgentsOpenReq] = useState(0)
  const [skillsOpenReq, setSkillsOpenReq] = useState(0)
  // The phone menu's Machine row opens the Activity log on its Machine tab.
  const [machineOpenReq, setMachineOpenReq] = useState(0)
  const [newSkillName, setNewSkillName] = useState('')
  const [newSkillContent, setNewSkillContent] = useState('')
  // Research tracking state
  const [activeResearch, setActiveResearch] = useState<{ taskId: string; task: string; toolCount: number } | null>(null)
  // Background flows dispatched by the orchestrator (agent_started / task_completed)
  const [backgroundFlows, setBackgroundFlows] = useState<Array<{
    agentId: string
    agentType: string
    status: string
    artifact?: string
    task?: string        // the instruction the sub-agent was dispatched with (shown while running)
    lastMessage?: string // latest live activity while running (from the sub-agent's tool stream)
    startedAt?: number   // client ts when the row was created — grace window for reconcile
  }>>([])
  // Meeting state (Recall.ai)
  const [showMeetingInput, setShowMeetingInput] = useState(false)
  // Keep the header dropdowns mutually exclusive (no stacking/overlap).
  usePanelExclusive('instances', showInstancesPanel, setShowInstancesPanel)
  // Keep the More menu / meeting popover on screen when the header wraps and
  // their right-anchored triggers land on the left (iPad portrait).
  const moreMenuRef = useViewportClamp(showHeaderMore)
  // Bug #55: the More menu only closed by picking an item or clicking its
  // backdrop — Escape did nothing, and the backdrop sat above the toggle so
  // re-clicking it was blocked. useHeaderPanel adds Escape + click-outside
  // (via moreWrapRef) and keeps mutual exclusion (same 'vn:header-panel-open'
  // bus as usePanelExclusive), so the backdrop can be dropped entirely.
  const moreWrapRef = useRef<HTMLDivElement>(null)
  const [chatPaneRef, paneSize] = usePaneSize()
  useHeaderPanel('more', showHeaderMore, setShowHeaderMore, moreWrapRef)
  // Esc and click-outside too: in a narrow column the popover opens from More,
  // with its header toggle hidden.
  const meetingWrapRef = useRef<HTMLDivElement>(null)
  useHeaderPanel('meeting', showMeetingInput, setShowMeetingInput, meetingWrapRef)
  const meetingPopRef = useViewportClamp(showMeetingInput)
  const [meetingUrlInput, setMeetingUrlInput] = useState('')
  const [meetingBotId, setMeetingBotId] = useState<string | null>(null)
  const [meetingStatus, setMeetingStatus] = useState<'idle' | 'joining' | 'joined' | 'error'>('idle')
  // Multi-agent meeting addressing/mute state (Phase B). Pushed by the agent on
  // the 'osborn-updates' channel as meeting_state/mute_changed, and only when the
  // OSBORN_MEETING_ADDRESSING flag is on — so it's null (no UI) in normal meetings.
  const [meetingMuteState, setMeetingMuteState] = useState<MeetingMuteState | null>(null)
  // MEETING = ACTIVITY (2026-08-01): the provider's 15-min voice-idle check was
  // STOPPING the Fly machine mid-meeting (exit 130, "STT stopped after a
  // while") — nobody touches the voice tab while talking in the Meet. While a
  // meeting is joined, heartbeat the activity marker so idle-stop never fires.
  useEffect(() => {
    if (meetingStatus !== 'joined') return
    onVoiceActivity?.()
    const t = setInterval(() => onVoiceActivity?.(), 60_000)
    return () => clearInterval(t)
  }, [meetingStatus, onVoiceActivity])
  // Poll agent /health every 15s for machine memory stats.
  // Defensive: silently no-ops if agentUrl is absent, network fails, or the
  // agent is an older build that doesn't include the `memory` field yet.
  useEffect(() => {
    if (!agentUrl) return
    const base = agentUrl.replace(/\/$/, '')
    let cancelled = false
    const poll = async () => {
      try {
        const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) })
        if (!cancelled && r.ok) {
          const d = await r.json()
          if (!cancelled && d?.memory && typeof d.memory.usedPct === 'number') {
            setAgentMemory(d.memory)
          }
          // #87: /health carries the running osborn version — the version
          // indicator for the model badge. Older agents omit it (stays null).
          if (!cancelled && typeof d?.version === 'string' && d.version.trim()) {
            setAgentVersion(d.version)
          }
          // #87: /health also carries the LIVE provider + the active fallback
          // key's self-test. agent_ready.provider fires once, so after a
          // mid-session Claude sign-in only this poll tells the truth. keyHealth
          // is re-read every poll (never merged) so a verdict for a tier the
          // agent has left — or one an older agent never emits — cannot linger.
          if (!cancelled && typeof d?.provider === 'string' && d.provider.trim()) {
            setMainProvider(d.provider)
          }
          if (!cancelled) {
            setAgentKeyHealth(Array.isArray(d?.keyHealth) ? d.keyHealth as KeyHealthEntry[] : undefined)
          }
        }
      } catch { /* network error / timeout — keep previous reading */ }
    }
    poll()
    const id = setInterval(poll, 15_000)
    return () => { cancelled = true; clearInterval(id) }
  }, [agentUrl])
  // OPTIMISTIC CACHE PAINT (#136) — repaint the resumed session's last-known
  // transcript from localStorage the instant the page mounts, so the pane is
  // not blank (or greeting-only) during the 60-90s cold-machine connect that
  // gates the real replay. These rows are flagged `fromCache` and are dropped
  // the moment the authoritative /session-messages (or prior_messages) replay
  // lands below — the cache never wins over the live data, it only fills the gap.
  // Keyed per account, so one account's transcript is never painted for the
  // next one on this browser (#149 review) — skipped until the id is known.
  useEffect(() => {
    if (!preSelectedSessionId || liveUserId === undefined) return
    const cached = readCachedTranscript(liveUserId, preSelectedSessionId)
    if (cached.length === 0) return
    // Same mapping as the live replay (timestamps, role coercion, day dividers,
    // compaction placement), so the cached paint is identical to what replaces it.
    const items: ChatMessage[] = buildPriorItems(
      preSelectedSessionId,
      cached.filter(c => !c.compaction && !c.steward && !c.stewardGate && !c.agentResult).map(c => ({ role: c.role, content: c.content, ts: c.ts })),
      cached.flatMap(c => (c.compaction ? [c.compaction] : [])),
      cached.flatMap<SidecarRecord>(c => (c.steward ? [c.steward] : c.stewardGate ? [c.stewardGate] : c.agentResult ? [c.agentResult] : [])),
    ).map(m => ({ ...m, fromCache: true }))
    setMessages(prev => {
      // Never overwrite anything real that already arrived (fast reconnect).
      if (prev.some(m => m.fromCache || m.id.startsWith('prior-'))) return prev
      return [...items, ...prev]
    })
  }, [preSelectedSessionId, liveUserId])

  // PRIOR-CONVERSATION HYDRATION — fetch the resumed session's recent messages
  // over plain HTTP at MOUNT, in parallel with the LiveKit connect, so the
  // transcript paints immediately instead of after the voice handshake. The
  // agent's data-channel prior_messages push stays as the fallback for older
  // agent builds; the `prior-` id guard dedupes whichever lands second.
  useEffect(() => {
    if (!agentUrl || !preSelectedSessionId) return
    const base = agentUrl.replace(/\/$/, '')
    let cancelled = false
    ;(async () => {
      // A reloaded/resumed session often hits a COLD machine (idle-stopped), so
      // the first fetch can time out or return empty before the agent is up —
      // leaving only a fresh greeting in the pane (audit §16.4 reload quirk).
      // Retry with backoff until the prior messages actually paint. Deliberately
      // NOT widened to cover the whole 60-90s cold boot (#149 review): a fresh
      // agent boot pushes the same rows over the data channel as prior_messages
      // the moment it is up, so the long tail bought nothing — and a loop still
      // polling after the user has spoken prepends history containing those
      // turns while the live rows are kept, duplicating the last turn.
      const delays = [0, 2000, 4000, 7000, 12000]
      for (const wait of delays) {
        if (cancelled) return
        if (wait) await new Promise(res => setTimeout(res, wait))
        if (cancelled) return
        try {
          const r = await fetch(
            `${agentReadUrl(base, 'session-messages')}${sessionMessagesQuery(preSelectedSessionId, launchCwd)}`,
            { signal: AbortSignal.timeout(8000) },
          )
          if (cancelled || !r.ok) continue
          const d = await r.json()
          if (cancelled) return
          if (!Array.isArray(d?.messages) || d.messages.length === 0) continue
          console.log(`💬 prior messages hydrated over HTTP: ${d.messages.length} (+${Array.isArray(d.compactions) ? d.compactions.length : 0} compaction markers)`)
          const priorItems = buildPriorItems(preSelectedSessionId, d.messages, Array.isArray(d.compactions) ? d.compactions : undefined, d.steward)
          // Reconcile: if an authoritative replay already painted, leave it;
          // otherwise replace the optimistic cache rows the replay holds.
          setMessages(prev => (prev.some(m => m.id.startsWith('prior-') && !m.fromCache)
            ? prev
            : reconcileReplay(priorItems, prev)))
          return // painted — stop retrying
        } catch { /* cold machine / network — retry */ }
      }
    })()
    return () => { cancelled = true }
  }, [agentUrl, preSelectedSessionId, launchCwd])

  // Persist the live transcript so a reload can paint it instantly (above).
  // Debounced so streaming tokens don't thrash localStorage; keyed by the live
  // session so a switch caches each room separately (also speeds switch-back).
  useEffect(() => {
    if (!currentSessionId || messages.length === 0 || liveUserId === undefined) return
    const id = setTimeout(() => cacheTranscript(liveUserId, currentSessionId, messages), 600)
    return () => clearTimeout(id)
  }, [currentSessionId, messages, liveUserId])
  // #74 S9: after an in-place switch, paint the TARGET's own history from the
  // agent's /session-messages (with its cwd), the same path as mount hydration.
  // Falls back to the session_switched payload's history (older agents / store
  // not built yet). Dropped if the user switched again before it landed.
  const hydrateSwitchedRef = useRef<(sessionId: string, query: string, fallback: Array<{ role: string; content: string }>) => void>(() => {})
  hydrateSwitchedRef.current = (sessionId, query, fallback) => {
    const base = agentUrl ? agentUrl.replace(/\/$/, '') : ''
    const paint = (msgs: Array<{ role: string; content: string; ts?: string | number | null }>, compactions?: PriorCompaction[], steward?: SidecarRecord[]) => {
      if (currentSessionIdRef.current && currentSessionIdRef.current !== sessionId) return
      const items = buildPriorItems(sessionId, msgs, compactions, steward)
      setMessages(prev => [...items, ...prev.filter(m => !m.id.startsWith('prior-') && !m.fromCache)])
    }
    ;(async () => {
      try {
        if (base) {
          const r = await fetch(`${agentReadUrl(base, 'session-messages')}${query}`, { signal: AbortSignal.timeout(8000) })
          if (r.ok) {
            const d = await r.json()
            if (Array.isArray(d?.messages) && d.messages.length > 0) {
              paint(d.messages, Array.isArray(d.compactions) ? d.compactions : undefined, d.steward)
              return
            }
          }
        }
      } catch { /* agent unreachable over HTTP — use the payload */ }
      if (Array.isArray(fallback) && fallback.length > 0) paint(fallback)
    })()
  }
  const [meetingError, setMeetingError] = useState<string | null>(null)
  // IDE (code-server) state
  const [ideStatus, setIdeStatus] = useState<'idle' | 'starting' | 'ready' | 'error'>('idle')
  const [ideError, setIdeError] = useState<string | null>(null)
  const [ideUrl, setIdeUrl] = useState<string | null>(null)
  // Meeting TODOs panel — fed by the agent writing meeting-todos.md in the
  // workspace. `research_artifact_updated` already fires automatically when
  // any file under /osb/ is written, and `get_research_artifact` returns the
  // content. We just slice the `notes` file matching name `meeting-todos.md`.
  const [meetingTodosContent, setMeetingTodosContent] = useState<string | null>(null)
  const [meetingTodosUpdatedAt, setMeetingTodosUpdatedAt] = useState<number | null>(null)
  // Compaction status indicator — full lifecycle visualization
  // Compaction is a ~1-3 minute server-side process. Earlier UX used a tiny pill
  // that animated only for the brief moment between started/complete; users
  // missed it entirely. New UX: keep a prominent panel visible for the entire
  // window, with a rolling list of stages so the user sees real progress.
  const [compactionStatus, setCompactionStatus] = useState<'idle' | 'compacting' | 'complete'>('idle')
  // Background dispatch (Pattern #2 P1 — tag & continue) notice banner. Set when
  // the agent acks a dispatch (background_dispatched) or reports a result
  // (background_update). Cleared on dismiss or auto after the "done" toast window.
  const [bgNotice, setBgNotice] = useState<{ kind: 'dispatched' | 'done'; sessionId: string; text: string } | null>(null)
  const [compactionStages, setCompactionStages] = useState<Array<{ stage: string; detail?: string; ts: number }>>([])
  const [compactionSkills, setCompactionSkills] = useState<string[]>([])
  const [compactionStartedAt, setCompactionStartedAt] = useState<number | null>(null)
  // Captured on compaction_started so the persistent completion marker can show
  // what kicked compaction off (the trigger rides the start event, not complete).
  const compactionTriggerRef = useRef<string | undefined>(undefined)
  // Machine memory — polled from agent /health every 15s.
  // Shape: { totalMb, usedMb, availableMb, usedPct, processRssMb } (all integers).
  // May be undefined when the agent hasn't published the field yet — render nothing.
  const [agentMemory, setAgentMemory] = useState<{ totalMb: number; usedMb: number; availableMb: number; usedPct: number; processRssMb: number } | undefined>(undefined)
  // Machine tab: process list data received via data channel (list_processes / process_list).
  const [machineData, setMachineData] = useState<MachineData | undefined>(undefined)
  // Whether the Machine tab is currently active in the drawer — drives polling.
  const [machineTabActive, setMachineTabActive] = useState(false)

  // Derived: currently selected file for preview
  const selectedFile = useMemo(() => {
    return generatedFiles.find(f => f.filePath === selectedFilePath) || generatedFiles[0] || null
  }, [generatedFiles, selectedFilePath])

  // Hydrate content for a URL-backed file the user opens (Supabase-listed files
  // arrive with a `url` but no inline content). Text/markdown/html are fetched
  // and rendered inline; images render straight from the URL; binaries (PDFs)
  // fall through to an "Open" link in the viewer. Without this, a bucket file
  // would spin on "Loading content…" forever.
  useEffect(() => {
    const f = selectedFile
    if (!f || !f.url || f.content || f.isImage || isSensitivePath(f.filePath)) return
    const ext = f.fileName.split('.').pop()?.toLowerCase() || ''
    const textLike = ['md', 'markdown', 'txt', 'html', 'htm', 'svg', 'json', 'csv', 'log', 'yaml', 'yml', 'ts', 'tsx', 'js', 'jsx', 'py', 'sh', 'css'].includes(ext)
    if (!textLike) return // binary — viewer shows an open link, no fetch
    let cancelled = false
    fetch(f.url)
      .then((r) => (r.ok ? r.text() : null))
      .then((text) => {
        if (cancelled || text == null) return
        setGeneratedFiles((prev) => prev.map((x) => (x.filePath === f.filePath ? { ...x, content: text } : x)))
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [selectedFile])

  const { localParticipant, isMicrophoneEnabled: micEnabled, isScreenShareEnabled: screenSharing } = useLocalParticipant()
  // Honest mute UI: never show "unmuted" while no audio is published (e.g.
  // joined without the mic after a denial). A tap then means "turn it on".
  const shownMuted = micShownMuted({ muted: isMuted, micPublished: localParticipant ? micEnabled : undefined })

  const toggleMute = useCallback(async () => {
    if (localParticipant) {
      const newMuted = !shownMuted
      if (!newMuted) micUserRetryRef.current = true // explicit user unmute
      await localParticipant.setMicrophoneEnabled(!newMuted)
      setIsMuted(newMuted)
    }
  }, [localParticipant, shownMuted])

  // Screen share (#472, #623): shown wherever the browser has getDisplayMedia (feature detection, never the user agent).
  // setScreenShareEnabled opens the browser's picker; a cancelled picker rejects and is ignored.
  // Stopping it, or the browser's "Stop sharing" bar, unpublishes the track (LiveKit LocalParticipant).
  const [canShareScreen, setCanShareScreen] = useState<boolean | null>(null)
  useEffect(() => {
    setCanShareScreen(!!navigator.mediaDevices?.getDisplayMedia)
  }, [])
  const toggleScreenShare = async () => {
    if (!localParticipant) return
    try { await localParticipant.setScreenShareEnabled(!screenSharing) } catch (err) { console.warn('[screen-share]', err) }
  }

  // Copy all messages to clipboard with timestamps
  const handleCopyAllMessages = useCallback(async () => {
    if (messages.length === 0) return

    const formattedText = messages
      .map(msg => {
        const role = msg.role === 'user' ? 'You' : msg.role === 'assistant' ? 'Osborn' : 'System'
        const time = msg.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        return `[${time}] ${role}:\n${msg.content}`
      })
      .join('\n\n---\n\n')

    try {
      await navigator.clipboard.writeText(formattedText)
      setCopyFeedback(true)
      setTimeout(() => setCopyFeedback(false), 1500)
    } catch (err) {
      console.error('Failed to copy messages:', err)
    }
  }, [messages])

  // Copy single generated file
  const handleCopyFile = useCallback(async (filePath: string) => {
    const file = generatedFiles.find(f => f.filePath === filePath)
    if (!file?.content) return
    try {
      await navigator.clipboard.writeText(file.content)
      setFileCopyFeedback(filePath)
      setTimeout(() => setFileCopyFeedback(null), 1500)
    } catch (err) {
      console.error('Failed to copy file:', err)
    }
  }, [generatedFiles])

  // Copy all generated files
  const handleCopyAllFiles = useCallback(async () => {
    const allContent = generatedFiles
      .filter(f => f.content && !f.isImage)
      .map(f => `# ${f.fileName}\n\n${f.content}`)
      .join('\n\n---\n\n')
    if (!allContent) return
    try {
      await navigator.clipboard.writeText(allContent)
      setFileCopyFeedback('all')
      setTimeout(() => setFileCopyFeedback(null), 1500)
    } catch (err) {
      console.error('Failed to copy files:', err)
    }
  }, [generatedFiles])

  const handleAttachFile = useCallback(async (files: FileList) => {
    const newFiles: AttachedFile[] = Array.from(files).map((file) => {
      const type = attachmentKind(file)
      return {
        file,
        type,
        preview: type === 'file' ? undefined : URL.createObjectURL(file),
        // Without Supabase nothing uploads: no status, so Send is not held and no "uploaded" tick shows.
        uploadStatus: isSupabaseConfigured() ? 'pending' as const : undefined,
      }
    })

    // Add files immediately with pending status
    setAttachedFiles((prev) => [...prev, ...newFiles])

    // Upload to Supabase if configured
    if (isSupabaseConfigured()) {
      for (let i = 0; i < newFiles.length; i++) {
        const fileToUpload = newFiles[i]

        // Update status to uploading
        setAttachedFiles((prev) => prev.map((f) =>
          f.file === fileToUpload.file
            ? { ...f, uploadStatus: 'uploading' as const }
            : f
        ))

        try {
          const result = await uploadFile(fileToUpload.file, `${fileToUpload.type}s`)

          if (!result.success) {
            console.error('Upload failed:', result.error)
            addMessageRef.current?.('system', `Upload failed: ${result.error || 'Unknown error'}.${result.errorCode === 'too_large' ? '' : ' Check Supabase Dashboard → Storage → osborn-storage bucket policies.'}`)
          }

          setAttachedFiles((prev) => prev.map((f) =>
            f.file === fileToUpload.file
              ? {
                  ...f,
                  uploadStatus: result.success ? 'uploaded' as const : 'error' as const,
                  uploadedUrl: result.url,
                  uploadError: result.error,
                }
              : f
          ))
        } catch (err) {
          setAttachedFiles((prev) => prev.map((f) =>
            f.file === fileToUpload.file
              ? { ...f, uploadStatus: 'error' as const, uploadError: (err as Error).message }
              : f
          ))
        }
      }
    }
  }, [])

  const handleRemoveFile = useCallback((index: number) => {
    setAttachedFiles((prev) => {
      const file = prev[index]
      if (file.preview) URL.revokeObjectURL(file.preview)
      return prev.filter((_, i) => i !== index)
    })
  }, [])

  const { state, audioTrack } = useVoiceAssistant()
  const room = useRoomContext()

  useEffect(() => {
    if (state === 'listening' || state === 'speaking' || state === 'thinking') {
      if (!agentConnected) {
        setAgentConnected(true)
        onAgentReady?.()
      }
    }
  }, [state, agentConnected, onAgentReady])

  // ── Early TTS volume-duck on user speech (website path only) ───────────────
  // The MOMENT your own mic shows voice while the agent is audible (its state is
  // 'speaking' or its audio track has sound), drop the
  // agent's TTS volume to DUCK_LEVEL — WITHOUT waiting for the server-side STT
  // interrupt to confirm. That confirmed barge-in still fully STOPS the TTS
  // exactly as before (agent index.ts: Deepgram STT endpointing →
  // user_state_changed='speaking' → SDK interrupt); this only lowers volume
  // earlier. The local mic level is the earliest possible signal (~tens of ms,
  // no network) and is INDEPENDENT of the server VAD/STT path — the dead Silero
  // VAD and the Recall meeting webhook are untouched. Purely additive: it reads
  // your own mic and sets the agent's own RemoteAudioTrack volume, nothing else.
  // Meeting (Recall) path can't duck (pre-rendered MP3) — it stays stop-only.
  const DUCK_LEVEL = 0.35 // 35% of original volume while ducked
  const agentStateRef = useRef(state)
  agentStateRef.current = state
  const agentAudioTrackRef = useRef<unknown>(null)
  // Leftover echo of the agent's voice in your mic (lib/echo-floor.ts). Kept across mic toggles;
  // seeded at its cap, the old fixed onset: measured echo moves it down, and back up only to the cap.
  const echoFloorRef = useRef(FLOOR_MAX)
  const [bargeIn, setBargeIn] = useState(false)
  agentAudioTrackRef.current = (audioTrack?.publication?.track as unknown) || null

  useEffect(() => {
    if (!localParticipant) { console.log('🦆 [duck] bail: no localParticipant'); return }
    const lp = localParticipant as any
    const micPub = lp.getTrackPublication?.(Track.Source.Microphone) || lp.getTrack?.(Track.Source.Microphone)
    const micTrack = micPub?.audioTrack || micPub?.track
    if (!micTrack) { console.log('🦆 [duck] bail: no micTrack'); return }

    let analyser: { calculateVolume: () => number; analyser: AnalyserNode; cleanup: () => Promise<void> } | null = null
    try {
      // smoothingTimeConstant low so onset isn't laggy; small fft for a cheap RMS read.
      analyser = createAudioAnalyser(micTrack, { smoothingTimeConstant: 0.2, fftSize: 512 })
      // iOS: the analyser owns its own AudioContext which can start suspended —
      // nudge it (a user gesture has already happened by the time audio plays).
      try { void (analyser.analyser.context as AudioContext).resume() } catch { /* already running */ }
      console.log('🦆 [duck] armed')
    } catch (e) { console.log('🦆 [duck] bail: createAudioAnalyser threw', e); return }

    // Onset adapts to the leftover echo of the agent's voice in YOUR mic: a fixed
    // 0.04 made people raise their voice before the duck engaged.
    const ONSET_HOLD_MS = 50  // sustained over onset before ducking (ignore single clicks/pops)
    const RAMP = 0.18         // per-frame lerp toward target → click-free ramp (~tens of ms)
    const AUDIBLE = 0.01, AUDIBLE_HOLD_MS = 300 // agent audio counts as playing for 300ms after it was heard

    let curVol = 1
    let targetVol = 1
    let aboveSince = 0
    let belowSince = 0
    let voicedMs = 0 // time over the onset since the duck engaged
    let raf = 0
    let lastSpeaking: boolean | null = null
    let peak = 0 // peak mic level since the last speaking edge
    let agentHeardAt = 0
    let duckOnsetAt = 0, duckedAt = 0, duckVol = 0 // the voice burst that engaged the duck, for the timing log
    let lastFrame = performance.now()
    let lastLevelPub = 0

    // Log a missing agent track / setVolume once per state change, not per frame.
    // iOS/iPadOS: WebKit ignores el.volume, so the duck there is the agent's (agent/src/duck.ts); no Web Audio mix (#881 muted the agent on swipe-away).
    let lastMissing: string | null = null
    const applyVolume = (v: number, quiet = false) => {
      const t = agentAudioTrackRef.current as { setVolume?: (v: number) => void } | null
      const missing = !t ? 'agentAudioTrackRef.current' : typeof t.setVolume !== 'function' ? 'agentAudioTrack.setVolume' : null
      if (!quiet && missing !== lastMissing) {
        if (missing) console.log(`🦆 [duck] bail: no ${missing} (wanted volume ${v})`)
        lastMissing = missing
      }
      try { t?.setVolume?.(v) } catch { /* track detached */ }
    }

    let agentAnalyser: { calculateVolume: () => number; analyser: AnalyserNode; cleanup: () => Promise<void> } | null = null
    let trk: AgentTrackState = { seen: null, analysed: null, failedFor: null, triedAt: 0 }
    const agentLevel = () => {
      const t = agentAudioTrackRef.current
      const now = performance.now()
      const plan = planAgentTrack(t, trk, now)
      trk = plan.next
      // A new track starts at full volume: carry the current duck level over to it at once.
      if (plan.reapplyVolume) applyVolume(curVol, true)
      if (plan.build) {
        try { void agentAnalyser?.cleanup() } catch { /* closed */ }
        agentAnalyser = null
        let err: unknown = null
        try { if (t) agentAnalyser = createAudioAnalyser(t as never, { smoothingTimeConstant: 0.2, fftSize: 512 }) } catch (e) { err = e }
        const r = afterAnalyserBuild(trk, t, !!agentAnalyser, now)
        trk = r.next
        if (r.logFailure) console.log('🦆 [duck] agent level unavailable, retrying (state only meanwhile):', err)
      }
      const ctx = agentAnalyser?.analyser.context as AudioContext | undefined
      if (ctx?.state === 'suspended') void ctx.resume().catch(() => {})
      try { return agentAnalyser?.calculateVolume() ?? 0 } catch { return 0 }
    }

    const loop = () => {
      raf = requestAnimationFrame(loop)
      const now = performance.now()
      const dt = Math.min(100, now - lastFrame); lastFrame = now
      const level = agentLevel()
      const agentAudible = level > AUDIBLE
      if (agentAudible) agentHeardAt = now
      const speaking = agentStateRef.current === 'speaking' || now - agentHeardAt < AUDIBLE_HOLD_MS
      if (speaking !== lastSpeaking) {
        console.log(`🦆 [duck] agent audible → ${speaking} (state=${agentStateRef.current})`)
        if (lastSpeaking === true && !speaking) {
          console.log(`🦆 [duck] peak mic while agent spoke=${peak.toFixed(3)} echoFloor=${echoFloorRef.current.toFixed(3)}`)
          // Only a real barge-in (the duck engaged) gets a timing line. The agent stopped at
          // its last audible frame, if that came after the duck; otherwise we only know the edge.
          const timing = bargeInTiming(duckedAt, duckOnsetAt, agentHeardAt)
          if (timing) {
            console.log(`🦆 [duck] ${timing}`)
            addMessageRef.current?.('system', `Voice ${timing}`, undefined, 'log')
          }
        }
        if (duckedAt) setBargeIn(false)
        peak = 0; duckOnsetAt = 0; duckedAt = 0
        lastSpeaking = speaking
      }
      const micCtx = analyser!.analyser.context as AudioContext
      if (micCtx.state === 'suspended') void micCtx.resume().catch(() => {})
      if (!speaking) {
        // Nothing playing to duck — glide back to full for the next utterance.
        targetVol = 1
        aboveSince = 0; belowSince = 0
        if (now - lastLevelPub >= MIC_LEVEL_INTERVAL_MS) { lastLevelPub = now; try { publishMicLevel(analyser!.calculateVolume()) } catch { /* analyser closed */ } }
      } else {
        const vol = analyser!.calculateVolume() // instant 0..1 RMS of YOUR mic
        if (vol > peak) peak = vol
        if (now - lastLevelPub >= MIC_LEVEL_INTERVAL_MS) { lastLevelPub = now; publishMicLevel(vol) }
        const onset = duckOnset(echoFloorRef.current)
        if (vol > onset) {
          belowSince = 0
          if (targetVol !== 1) voicedMs += dt
          if (!aboveSince) aboveSince = now
          if (targetVol === 1 && now - aboveSince >= ONSET_HOLD_MS) {
            targetVol = DUCK_LEVEL
            duckOnsetAt = aboveSince; duckedAt = now; duckVol = vol; voicedMs = 0
            setBargeIn(true)
            console.log(`🦆 [duck] engaged: mic=${vol.toFixed(3)} onset=${onset.toFixed(3)} msSinceOnset=${Math.round(now - aboveSince)} → ${DUCK_LEVEL}`)
          }
        } else {
          // Learn the echo only while the agent is actually playing and you are not ducking it.
          if (targetVol === 1 && agentAudible) echoFloorRef.current = learnEchoFloor(echoFloorRef.current, vol, dt)
          aboveSince = 0
          if (!belowSince) belowSince = now
          if (targetVol !== 1 && now - belowSince >= duckRestoreHoldMs(voicedMs)) {
            targetVol = 1
            // A duck nobody kept talking through was probably the agent's own echo: lift the
            // onset to just above what tripped it, so the same echo cannot flicker the duck.
            // The agent still audible at the restore also means no real barge-in (a real one stops it).
            if (shouldLiftOnRestore(voicedMs, agentAudible)) echoFloorRef.current = liftEchoFloor(echoFloorRef.current, duckVol)
            duckOnsetAt = 0; duckedAt = 0
            setBargeIn(false)
            console.log(`🦆 [duck] restore: quiet after ${Math.round(voicedMs)}ms of voice (mic=${vol.toFixed(3)} quiet ${Math.round(now - belowSince)}ms)`)
          }
        }
      }
      // Smooth ramp toward target; only touch the track while it's actually changing.
      if (Math.abs(curVol - targetVol) > 0.01) {
        curVol += (targetVol - curVol) * RAMP
        applyVolume(Number(curVol.toFixed(3)))
      } else if (curVol !== targetVol) {
        curVol = targetVol
        applyVolume(curVol)
      }
    }
    raf = requestAnimationFrame(loop)

    return () => {
      cancelAnimationFrame(raf)
      try { void analyser?.cleanup() } catch { /* already closed */ }
      try { void agentAnalyser?.cleanup() } catch { /* already closed */ }
      applyVolume(1, true) // never leave a track ducked on teardown (quiet: no bail log)
      setBargeIn(false)
    }
  }, [localParticipant, micEnabled])

  // ============================================================
  // 0.9.68 — Audio + room instrumentation
  //
  // Captures every LiveKit RoomEvent + audio track lifecycle event so we can
  // correlate frontend-side audio drops with backend TTS abort cascades.
  // Each line is JSON-serializable for easy grep + tooling.
  // ============================================================
  useEffect(() => {
    if (!room) return
    const log = (event: string, data: Record<string, unknown> = {}) => {
      console.log(`[FE-AUDIO] ${event}`, JSON.stringify({ t: new Date().toISOString(), agentState: state, sid: room.name, ...data }))
    }
    log('mount', { sid: room.name, connectionState: room.state, canPlayback: room.canPlaybackAudio })

    const onConnected = () => log('RoomConnected', { sid: room.name })
    const onDisconnected = (reason: unknown) => {
      log('RoomDisconnected', { reason: String(reason) })
      // Reset agent visual state so the UI never freezes on "speaking" / "listening"
      // after a hard disconnect (machine crash, SSE drop, network loss). Only fires
      // on a genuine terminal disconnect — RoomEvent.Reconnecting handles transient
      // blips and does NOT reset state, so reconnect flows are unaffected.
      setAgentState('idle')
    }
    const onReconnecting = () => log('RoomReconnecting')
    const onReconnected = () => {
      log('RoomReconnected')
      // A reconnect can land in a room the agent left; if it is there, queued text goes out.
      onRoomCheckRef.current?.(room, 'room reconnected')
    }
    const onConnState = (s: ConnectionState) => {
      log('ConnectionStateChanged', { state: s })
      if (s === ConnectionState.Connected) {
        const cts = (window as any).__osbornClickTs
        if (cts) console.log(`⏱️ [connect-timing] +${Date.now() - cts}ms LiveKit browser WebRTC connected`)
      }
    }
    const onTrackSubscribed = (track: any, pub: any, participant: any) => {
      const isAgent = !participant.isLocal
      const isAudio = track.kind === Track.Kind.Audio
      if (isAgent && isAudio) {
        log('AgentAudioTrackSubscribed', { src: track.source, sid: pub?.trackSid, participant: participant.identity })
        const onMuted = () => log('AgentAudioTrackMuted_LIVE', { sid: pub?.trackSid })
        const onUnmuted = () => log('AgentAudioTrackUnmuted_LIVE', { sid: pub?.trackSid })
        const onEnded = () => log('AgentAudioTrackEnded', { sid: pub?.trackSid })
        track.on?.('muted', onMuted)
        track.on?.('unmuted', onUnmuted)
        track.on?.('ended', onEnded)
      } else {
        log('TrackSubscribed', { kind: track.kind, participant: participant.identity })
      }
    }
    const onTrackUnsubscribed = (track: any, pub: any, participant: any) =>
      log('TrackUnsubscribed', { kind: track.kind, participant: participant.identity, sid: pub?.trackSid })
    const onTrackMuted = (pub: any, participant: any) =>
      log('TrackMuted', { kind: pub?.kind, participant: participant.identity, sid: pub?.trackSid, isLocal: participant.isLocal })
    const onTrackUnmuted = (pub: any, participant: any) => {
      log('TrackUnmuted', { kind: pub?.kind, participant: participant.identity, sid: pub?.trackSid, isLocal: participant.isLocal })
      // P1.7: a live local audio track means whatever mic error we surfaced
      // (or never showed) is resolved — clear the banner and the denial.
      if (participant.isLocal && pub?.kind === 'audio') { setMicError(null); markMicDenied(false) }
    }
    const onLocalTrackPublished = (pub: any) => {
      if (pub?.kind === 'audio') { setMicError(null); markMicDenied(false) }
    }
    const onActiveSpeakers = (speakers: any[]) =>
      log('ActiveSpeakersChanged', { count: speakers.length, identities: speakers.map(s => s.identity) })
    const onConnQuality = (q: any, p: any) =>
      log('ConnectionQualityChanged', { participant: p.identity, quality: q })
    const onAudioPlayback = () => {
      log('AudioPlaybackStatusChanged', { canPlay: room.canPlaybackAudio })
      // P1.6: canPlaybackAudio === false means the AudioContext is suspended
      // (iOS autoplay policy). Only a user gesture can resume it — surface bar.
      setAudioBlocked(room.canPlaybackAudio === false)
    }
    const onMediaDevicesError = (err: Error) => {
      log('MediaDevicesError', { err: err.message })
      // P1.7 / bug 7cf00ae6: map the DOMException to a small banner, once per
      // browser session per problem (a user-initiated retry may show it again).
      const kind = micErrorKind(err?.name)
      if (!kind) return
      if (kind === 'denied') markMicDenied(true)
      const userRetry = micUserRetryRef.current
      micUserRetryRef.current = false
      if (!userRetry && micBannerShownRef.current.has(kind)) return
      const store = micStore()
      if (!shouldShowMicBanner(store, kind, { userRetry })) return
      noteMicBannerShown(store, kind)
      micBannerShownRef.current.add(kind)
      setMicError(kind)
    }
    const onParticipantConnected = (p: any) =>
      log('ParticipantConnected', { identity: p.identity, isAgent: !p.isLocal })
    const onParticipantDisconnected = (p: any) => {
      log('ParticipantDisconnected', { identity: p.identity, isAgent: !p.isLocal })
      // Only the agent leaving matters (not the meeting canvas). Deferred: a
      // LiveKit full reconnect drops every remote participant BEFORE it flips
      // the state to reconnecting, which must not read as the agent leaving.
      if (isAgentIdentity(p.identity)) setTimeout(() => onRoomCheckRef.current?.(room, 'agent left the room'), 0)
    }

    // 0.9.71: high-value FE-only events not present in BE @livekit/rtc-node 0.13.x —
    // surface them so any audio/interruption regression has a paired signal here.
    const onLocalAudioSilence = (publication: any) =>
      log('LocalAudioSilenceDetected', { sid: publication?.trackSid, source: publication?.source })
    const onMediaDevicesChanged = () =>
      log('MediaDevicesChanged')
    const onActiveDeviceChanged = (kind: string, deviceId: string) =>
      log('ActiveDeviceChanged', { kind, deviceId })
    const onTrackStreamState = (pub: any, state: any, p: any) =>
      log('TrackStreamStateChanged', { participant: p?.identity, kind: pub?.kind, sid: pub?.trackSid, state })
    const onMetricsReceived = (m: any, p: any) =>
      log('MetricsReceived', { participant: p?.identity, type: (m as any)?.type, label: (m as any)?.label })
    const onTranscriptionReceived = (segments: any[], p: any) =>
      log('TranscriptionReceived', { participant: p?.identity, segmentCount: segments?.length, lastText: segments?.[segments.length - 1]?.text?.slice(0, 80) })
    const onDCBufferStatus = (full: boolean, kind: any) =>
      log('DCBufferStatusChanged', { full, kind })
    const onParticipantPermissions = (prev: any, p: any) =>
      log('ParticipantPermissionsChanged', { participant: p?.identity, canPublish: (p as any)?.permissions?.canPublish })
    const onParticipantActive = (p: any) =>
      log('ParticipantActive', { identity: p?.identity })
    const onSignalConnected = () => log('SignalConnected')
    const onSignalReconnecting = () => log('SignalReconnecting')

    room.on(RoomEvent.Connected, onConnected)
    room.on(RoomEvent.Disconnected, onDisconnected)
    room.on(RoomEvent.Reconnecting, onReconnecting)
    room.on(RoomEvent.Reconnected, onReconnected)
    room.on(RoomEvent.ConnectionStateChanged, onConnState)
    room.on(RoomEvent.TrackSubscribed, onTrackSubscribed)
    room.on(RoomEvent.TrackUnsubscribed, onTrackUnsubscribed)
    room.on(RoomEvent.TrackMuted, onTrackMuted)
    room.on(RoomEvent.TrackUnmuted, onTrackUnmuted)
    room.on(RoomEvent.ActiveSpeakersChanged, onActiveSpeakers)
    room.on(RoomEvent.ConnectionQualityChanged, onConnQuality)
    room.on(RoomEvent.AudioPlaybackStatusChanged, onAudioPlayback)
    room.on(RoomEvent.MediaDevicesError, onMediaDevicesError)
    room.on(RoomEvent.LocalTrackPublished, onLocalTrackPublished)
    room.on(RoomEvent.ParticipantConnected, onParticipantConnected)
    room.on(RoomEvent.ParticipantDisconnected, onParticipantDisconnected)
    room.on(RoomEvent.LocalAudioSilenceDetected, onLocalAudioSilence)
    room.on(RoomEvent.MediaDevicesChanged, onMediaDevicesChanged)
    room.on(RoomEvent.ActiveDeviceChanged, onActiveDeviceChanged)
    room.on(RoomEvent.TrackStreamStateChanged, onTrackStreamState)
    room.on(RoomEvent.MetricsReceived as any, onMetricsReceived)
    room.on(RoomEvent.TranscriptionReceived, onTranscriptionReceived)
    room.on(RoomEvent.DCBufferStatusChanged, onDCBufferStatus)
    room.on(RoomEvent.ParticipantPermissionsChanged, onParticipantPermissions)
    room.on(RoomEvent.ParticipantActive, onParticipantActive)
    room.on(RoomEvent.SignalConnected, onSignalConnected)
    room.on(RoomEvent.SignalReconnecting, onSignalReconnecting)

    return () => {
      room.off(RoomEvent.Connected, onConnected)
      room.off(RoomEvent.Disconnected, onDisconnected)
      room.off(RoomEvent.Reconnecting, onReconnecting)
      room.off(RoomEvent.Reconnected, onReconnected)
      room.off(RoomEvent.ConnectionStateChanged, onConnState)
      room.off(RoomEvent.TrackSubscribed, onTrackSubscribed)
      room.off(RoomEvent.TrackUnsubscribed, onTrackUnsubscribed)
      room.off(RoomEvent.TrackMuted, onTrackMuted)
      room.off(RoomEvent.TrackUnmuted, onTrackUnmuted)
      room.off(RoomEvent.ActiveSpeakersChanged, onActiveSpeakers)
      room.off(RoomEvent.ConnectionQualityChanged, onConnQuality)
      room.off(RoomEvent.AudioPlaybackStatusChanged, onAudioPlayback)
      room.off(RoomEvent.MediaDevicesError, onMediaDevicesError)
      room.off(RoomEvent.LocalTrackPublished, onLocalTrackPublished)
      room.off(RoomEvent.ParticipantConnected, onParticipantConnected)
      room.off(RoomEvent.ParticipantDisconnected, onParticipantDisconnected)
      room.off(RoomEvent.LocalAudioSilenceDetected, onLocalAudioSilence)
      room.off(RoomEvent.MediaDevicesChanged, onMediaDevicesChanged)
      room.off(RoomEvent.ActiveDeviceChanged, onActiveDeviceChanged)
      room.off(RoomEvent.TrackStreamStateChanged, onTrackStreamState)
      room.off(RoomEvent.MetricsReceived as any, onMetricsReceived)
      room.off(RoomEvent.TranscriptionReceived, onTranscriptionReceived)
      room.off(RoomEvent.DCBufferStatusChanged, onDCBufferStatus)
      room.off(RoomEvent.ParticipantPermissionsChanged, onParticipantPermissions)
      room.off(RoomEvent.ParticipantActive, onParticipantActive)
      room.off(RoomEvent.SignalConnected, onSignalConnected)
      room.off(RoomEvent.SignalReconnecting, onSignalReconnecting)
    }
  }, [room, state])

  // 0.9.71: one-time FE SDK version + room options snapshot
  useEffect(() => {
    if (!room) return
    try {
      const opts: any = (room as any).options ?? {}
      console.log('🧪 [FE-SDK-VERSIONS]', JSON.stringify({
        t: new Date().toISOString(),
        livekitClient: (window as any).__LIVEKIT_CLIENT_VERSION,
        userAgent: navigator.userAgent,
        roomOptions: {
          adaptiveStream: opts.adaptiveStream,
          dynacast: opts.dynacast,
          audioCaptureDefaults: opts.audioCaptureDefaults,
          audioOutput: opts.audioOutput,
          stopLocalTrackOnUnpublish: opts.stopLocalTrackOnUnpublish,
          reconnectPolicy: opts.reconnectPolicy ? '[set]' : '[default]',
        },
      }))
    } catch (err) {
      console.log('🧪 [FE-SDK-VERSIONS] failed:', (err as Error).message)
    }
  }, [room])

  // 0.9.68 — log every agent state transition with precise timestamp.
  // Cross-reference against backend "🤖 State:" logs to see propagation lag.
  useEffect(() => {
    console.log(`[FE-AUDIO] AgentStateChanged`, JSON.stringify({
      t: new Date().toISOString(),
      state,
      hasAudioTrack: !!audioTrack,
      trackMuted: audioTrack?.publication?.isMuted,
      trackSubscribed: audioTrack?.publication?.isSubscribed,
    }))
  }, [state, audioTrack])

  // 0.9.71 — Mic / local-publication observability.
  //   • MediaStreamTrack.getSettings() reveals the browser-applied
  //     echoCancellation / noiseSuppression / autoGainControl / sampleRate /
  //     channelCount values — what the OS actually negotiated, not what we
  //     requested. Critical when diagnosing "agent thinks I'm speaking" / AEC
  //     leakage / mic preprocessing.
  //   • Polled audio-level lets us correlate mic activity at the FE with
  //     backend STT interim/final emissions and user_state_changed timing.
  useEffect(() => {
    if (!localParticipant) return
    const lp = localParticipant as any
    const micPub = lp.getTrackPublication?.(Track.Source.Microphone)
                || lp.getTrack?.(Track.Source.Microphone)
    const mediaTrack: MediaStreamTrack | undefined =
      micPub?.track?.mediaStreamTrack ?? micPub?.mediaStreamTrack
    if (!mediaTrack) {
      console.log('[FE-AUDIO] MicTrack absent at mount', JSON.stringify({
        t: new Date().toISOString(), hasPub: !!micPub,
      }))
      return
    }
    try {
      const settings: MediaTrackSettings = mediaTrack.getSettings?.() ?? {}
      const caps: MediaTrackCapabilities = (mediaTrack as any).getCapabilities?.() ?? {}
      const constraints = mediaTrack.getConstraints?.() ?? {}
      console.log('[FE-AUDIO] MicTrackSettings', JSON.stringify({
        t: new Date().toISOString(),
        label: mediaTrack.label,
        readyState: mediaTrack.readyState,
        muted: mediaTrack.muted,
        enabled: mediaTrack.enabled,
        // What the browser actually applied:
        echoCancellation: (settings as any).echoCancellation,
        noiseSuppression: (settings as any).noiseSuppression,
        autoGainControl: (settings as any).autoGainControl,
        sampleRate: (settings as any).sampleRate,
        channelCount: (settings as any).channelCount,
        deviceId: (settings as any).deviceId,
        latency: (settings as any).latency,
        // What was asked for:
        constraints,
        // What the device supports:
        capabilityFlags: {
          ec: (caps as any).echoCancellation,
          ns: (caps as any).noiseSuppression,
          agc: (caps as any).autoGainControl,
        },
      }))
    } catch (err) {
      console.log('[FE-AUDIO] MicTrackSettings_FAILED', JSON.stringify({
        t: new Date().toISOString(),
        err: err instanceof Error ? err.message : String(err),
      }))
    }

    // Per-track lifecycle: mute / unmute fired directly on the MediaStreamTrack
    // (separate from LiveKit's RoomEvent.TrackMuted which fires on PUBLICATION).
    const onMuteRaw = () => console.log('[FE-AUDIO] MicMediaTrack_MUTED_BY_BROWSER', JSON.stringify({ t: new Date().toISOString(), reason: 'os-level' }))
    const onUnmuteRaw = () => console.log('[FE-AUDIO] MicMediaTrack_UNMUTED_BY_BROWSER', JSON.stringify({ t: new Date().toISOString() }))
    const onEndedRaw = () => console.log('[FE-AUDIO] MicMediaTrack_ENDED', JSON.stringify({ t: new Date().toISOString() }))
    mediaTrack.addEventListener('mute', onMuteRaw)
    mediaTrack.addEventListener('unmute', onUnmuteRaw)
    mediaTrack.addEventListener('ended', onEndedRaw)
    return () => {
      mediaTrack.removeEventListener('mute', onMuteRaw)
      mediaTrack.removeEventListener('unmute', onUnmuteRaw)
      mediaTrack.removeEventListener('ended', onEndedRaw)
    }
  }, [localParticipant])

  // 0.9.71 — Mic publication state from LiveKit (separate from raw track).
  // Tracks whether we have ACTUALLY published audio to the room.
  useEffect(() => {
    if (!localParticipant) return
    const lp = localParticipant as any
    const summary = {
      t: new Date().toISOString(),
      identity: lp.identity,
      isMicrophoneEnabled: lp.isMicrophoneEnabled,
      trackCount: lp.trackPublications?.size ?? 0,
      audioTracks: Array.from(lp.audioTrackPublications?.values?.() ?? []).map((p: any) => ({
        sid: p?.trackSid,
        source: p?.source,
        muted: p?.isMuted,
        subscribed: p?.isSubscribed,
        kind: p?.kind,
      })),
    }
    console.log('[FE-AUDIO] LocalParticipantSnapshot', JSON.stringify(summary))
  }, [localParticipant, (localParticipant as any)?.isMicrophoneEnabled])

  // Debounced mic-off truth signal for the orb (drives micConfirmedOff). Only
  // fires when the agent says "listening" but the mic is actually off and it's
  // not an intentional mute — after a 1.5s grace so the connect gap is quiet.
  useEffect(() => {
    const effectiveState = agentState !== 'idle' ? agentState : state
    const looksBlocked = effectiveState === 'listening' && micEnabled === false && !isMuted
    if (!looksBlocked) { setMicConfirmedOff(false); return }
    const t = setTimeout(() => setMicConfirmedOff(true), 1500)
    return () => clearTimeout(t)
  }, [agentState, state, micEnabled, isMuted])

  const { send: sendToAgent } = useDataChannel('user-input')
  const { held } = useChatSession()
  const onRoomCheckRef = useRef(onRoomCheck)
  onRoomCheckRef.current = onRoomCheck

  // Hand the provider this room, a sender and a system-line writer: it owns the
  // queue of typed messages waiting for the agent, which outlives a remount.
  useEffect(() => registerChat?.({
    room,
    send: (payload) => sendToAgent(payload, { reliable: true }),
    notify: (text) => addMessageRef.current?.('system', text),
  }), [registerChat, room, sendToAgent])

  // ── Outputs drawer data flow (L4; UI#13/19) ──────────────────────────────
  // Re-list the session workspace with REPLACE semantics on open, on focus and
  // after file events; fetch a file body only when it is previewed (no storm).
  const sendJson = useCallback((m: Record<string, unknown>) =>
    sendToAgent(new TextEncoder().encode(JSON.stringify(m)), { reliable: true }),
  [sendToAgent])
  useAttentionRelay(sendJson)
  // Request/reply over the data channel: resolves with the next message of replyType
  // (handleDataMessage hands it over), or an error after timeoutMs (e.g. an older machine).
  const replyWaiters = useRef(new Map<string, ((d: any) => void)[]>())
  const askAgent = useCallback((m: Record<string, unknown>, replyType: string, timeoutMs = 15000) => new Promise<any>((resolve) => {
    const waiting = replyWaiters.current.get(replyType) ?? []
    replyWaiters.current.set(replyType, waiting)
    const done = (d: any) => { clearTimeout(timer); const i = waiting.indexOf(done); if (i >= 0) waiting.splice(i, 1); resolve(d) }
    const timer = setTimeout(() => done({ error: 'No answer from your machine' }), timeoutMs)
    waiting.push(done)
    sendJson(m)
  }), [sendJson])
  // Connect Claude: the single login trigger shared by the fallback banner and
  // the persistent in-session Settings/More-menu control. Opens the sign-in modal
  // and, on a fallback model (no flow running), asks the owner's agent to start
  // one (claude_auth_start replays a flow already in flight). It never
  // reimplements OAuth — the agent owns the whole flow.
  const connectClaude = useCallback(() => {
    setAuthPromptDismissed(false)
    setClaudeAuthStatus(claudeAuthUrl ? 'waiting' : 'required')
    if (!claudeAuthUrl && isController) sendJson({ type: 'claude_auth_start' })
  }, [claudeAuthUrl, isController, sendJson])
  // Skills: the chat acts on the agent it is connected to (LAN, tunnel or cloud), over the
  // owner-gated data channel; Settings, with no room, uses the same rules over HTTP.
  const chatSkills = useMemo<SkillTransport>(() => ({
    view: (name) => askAgent({ type: 'skill_get', name }, 'skill_content'),
    change: (op, name, arg) => askAgent({ type: `skill_${op}`, name, ...(op === 'add' ? { content: arg } : op === 'fork' ? { to: arg } : {}) }, `skill_${op}_result`),
  }), [askAgent])
  const skillStore = useSkillStore(chatSkills)
  const { skills, setSkills } = skillStore
  // A built-in agent's prompt for View / Fork (the listings never carry prompts).
  const getAgentPrompt = useCallback((name: string) =>
    askAgent({ type: 'get_agent_prompt', name }, 'agent_prompt').then((d) => (typeof d?.prompt === 'string' ? d.prompt : null)),
  [askAgent])
  // End: if the agent is mid-task, offer to let it keep working after the hang-up
  // (the agent serves its cap and whether it can reach the phone). An agent that
  // does not answer within 1.5s, or has no keep-working (capMin 0), just ends.
  const [endChoice, setEndChoice] = useState<{ capMin: number; phone: boolean } | null>(null)
  // Set from agent_ready.keepWorking: an agent without it is never asked.
  const agentKeepsWorkingRef = useRef(false)
  const endingRef = useRef(false)
  const handleEnd = useCallback(async () => {
    if (!onDisconnect || endingRef.current) return
    endingRef.current = true
    try {
      const d = agentKeepsWorkingRef.current && agentConnected ? await askAgent({ type: 'get_busy' }, 'busy_state', 1500) : null
      if (d?.idle === false && d.capMin > 0) setEndChoice({ capMin: d.capMin, phone: !!d.phone })
      else onDisconnect()
    } finally { endingRef.current = false }
  }, [askAgent, onDisconnect, agentConnected])
  const endKeepWorking = useCallback(async () => {
    setEndChoice(null)
    try { await sendJson({ type: 'keep_working' }) } catch { /* ends anyway */ }
    onDisconnect?.()
  }, [sendJson, onDisconnect])
  const currentSessionIdRef = useRef(currentSessionId)
  useEffect(() => { currentSessionIdRef.current = currentSessionId }, [currentSessionId])
  const generatedFilesRef = useRef(generatedFiles)
  useEffect(() => { generatedFilesRef.current = generatedFiles }, [generatedFiles])
  const announcedFilesRef = useRef(new Set<string>())
  const [joinedAt] = useState(() => Date.now())
  const [outputsSeenAt, setOutputsSeenAt] = useState(joinedAt)
  // The ONE unread count (bugs 34808f72/59bb7e8d): distinct agent-written
  // paths not yet seen. Fed only by agent file events, so re-lists, favorites
  // syncs and bucket listings can never make it jump. Cleared on open.
  const [unreadOutputs, setUnreadOutputs] = useState<ReadonlySet<string>>(() => new Set())
  const [outputsSyncing, setOutputsSyncing] = useState(false)
  const [outputsSyncError, setOutputsSyncError] = useState(false)
  const [outputsSyncedAt, setOutputsSyncedAt] = useState<number | null>(null)
  const relistTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const relistDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastRelistAtRef = useRef(0)
  const requestRelist = useCallback((force = false) => {
    const sid = currentSessionIdRef.current
    if (!sid) return
    const now = Date.now()
    if (!force && now - lastRelistAtRef.current < 2000) return
    lastRelistAtRef.current = now
    setOutputsSyncing(true)
    setOutputsSyncError(false)
    sendJson({ type: 'get_session_artifacts', sessionId: sid })
    if (relistTimeoutRef.current) clearTimeout(relistTimeoutRef.current)
    // A list over the data-channel size cap is dropped silently: say so.
    relistTimeoutRef.current = setTimeout(() => { setOutputsSyncing(false); setOutputsSyncError(true) }, 10_000)
  }, [sendJson])
  const markOutputsSynced = useCallback(() => {
    if (relistTimeoutRef.current) clearTimeout(relistTimeoutRef.current)
    relistTimeoutRef.current = null
    setOutputsSyncing(false)
    setOutputsSyncError(false)
    setOutputsSyncedAt(Date.now())
  }, [])
  useEffect(() => () => {
    if (relistTimeoutRef.current) clearTimeout(relistTimeoutRef.current)
    if (relistDebounceRef.current) clearTimeout(relistDebounceRef.current)
  }, [])
  // Agent file events: one in-chat card per new file, re-list while visible,
  // and (only if enabled) open the drawer. Called from handleDataMessage via a
  // ref so its subscription deps stay unchanged.
  const onAgentFileEvent = useCallback((filePath: string, fileName: string) => {
    // One card and one unread count per file: keyed by fileIdentity, so the same
    // file named two ways (a write and an edit, or the tool event and the artifact
    // event) shows once.
    const key = fileIdentity(filePath)
    if (!generatedFilesRef.current.some((f) => fileIdentity(f.filePath) === key) && !announcedFilesRef.current.has(key)) {
      announcedFilesRef.current.add(key)
      setMessages((prev) => [...prev, {
        id: `file-${filePath}`, role: 'system', content: `Saved ${fileName}`, timestamp: new Date(),
        category: 'chat', fileRef: { filePath, fileName },
      }])
    }
    setUnreadOutputs((prev) => markUnread(prev, key, outputsVisibleRef.current))
    if (AUTO_OPEN_OUTPUTS_ON_WRITE) {
      panel.openPanel('outputs')
      setSelectedFilePath(filePath)
      setOutputsPreviewPath(filePath)
    }
    if (outputsVisibleRef.current) {
      if (relistDebounceRef.current) clearTimeout(relistDebounceRef.current)
      relistDebounceRef.current = setTimeout(() => requestRelist(true), 1500)
    }
  }, [panel.openPanel, requestRelist])
  const outputsEventsRef = useRef({ onAgentFileEvent, markOutputsSynced })
  outputsEventsRef.current = { onAgentFileEvent, markOutputsSynced }
  // Opening Outputs re-lists; leaving it marks everything seen (clears "New").
  useEffect(() => {
    if (outputsVisible) requestRelist(true)
  }, [outputsVisible, currentSessionId, requestRelist])
  useEffect(() => {
    if (outputsVisible) setUnreadOutputs((prev) => (prev.size ? new Set() : prev))
  }, [outputsVisible])
  const outputsWasVisibleRef = useRef(false)
  useEffect(() => {
    if (!outputsVisible && outputsWasVisibleRef.current) setOutputsSeenAt(Date.now())
    outputsWasVisibleRef.current = outputsVisible
  }, [outputsVisible])
  useEffect(() => {
    if (!outputsVisible) return
    const onFocus = () => { if (document.visibilityState === 'visible') requestRelist() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [outputsVisible, requestRelist])
  // Lazy body fetch: one request per file version, only for the file on screen.
  const contentRequestedRef = useRef(new Set<string>())
  const requestFileContent = useCallback((f: GeneratedFile, force = false) => {
    // Only the controlling tab asks the agent for bodies (a standby tab must
    // not drive the room); nothing is recorded, so it fetches once it controls.
    const req = contentRequestFor(f, { isController: isControllerRef.current })
    if (req.kind === 'skip') return
    const key = `${f.filePath}@${toMs(f.updatedAt)}`
    if (!force && contentRequestedRef.current.has(key)) return
    contentRequestedRef.current.add(key)
    // Never ask for a traversal / dotfile / secret-looking path. A path outside
    // the folders the agent serves (e.g. /workspace/report.txt) would otherwise
    // spin "Loading…" forever, since the agent silently ignores it.
    if (req.kind === 'deny') {
      setGeneratedFiles((prev) => prev.map((x) => (x.filePath === f.filePath ? { ...x, loadError: req.loadError } : x)))
      return
    }
    sendJson(req.message)
    // No answer (agent busy/offline, or an older agent that drops the request):
    // stop spinning, so the view can offer Retry or, for a legacy favorite,
    // Remove / Ask agent to regenerate (bug 55033541).
    const requestedPath = f.filePath
    setTimeout(() => {
      setGeneratedFiles((prev) => prev.map((x) => (
        x.filePath === requestedPath && x.content === undefined && !x.url && !x.loadError
          ? { ...x, loadError: LOAD_ERROR_NO_REPLY }
          : x
      )))
    }, CONTENT_REPLY_TIMEOUT_MS)
  }, [sendJson])
  const shownFilePath = outputsVisible ? outputsPreviewPath : isFilesModalOpen ? (selectedFile?.filePath ?? null) : null
  useEffect(() => {
    if (!shownFilePath) return
    const f = generatedFiles.find((x) => x.filePath === shownFilePath)
    if (!f || f.content !== undefined || f.url || f.loadError) return
    requestFileContent(f)
  }, [shownFilePath, generatedFiles, requestFileContent, isController])
  const reloadFile = useCallback((filePath: string) => {
    const f = generatedFilesRef.current.find((x) => x.filePath === filePath)
    if (!f) return
    setGeneratedFiles((prev) => prev.map((x) => (x.filePath === filePath ? { ...x, loadError: undefined, content: undefined } : x)))
    requestFileContent(f, true)
  }, [requestFileContent])

  const toggleNoiseCancel = useCallback(() => {
    const next = !noiseCancelOn
    setNoiseCancelOn(next) // optimistic; agent confirms via noise_cancel_state
    try {
      const enc = new TextEncoder()
      sendToAgent(enc.encode(JSON.stringify({ type: 'noise_cancel', enabled: next })), { reliable: true })
    } catch {}
  }, [noiseCancelOn, sendToAgent])

  // Track recent messages to prevent duplicates (keep last 5 per role)
  const recentMessagesRef = useRef<{ user: string[]; assistant: string[]; system: string[] }>({
    user: [],
    assistant: [],
    system: [],
  })

  // Stable refs for callbacks to avoid re-subscription issues
  const onAgentReadyRef = useRef(onAgentReady)
  onAgentReadyRef.current = onAgentReady

  // Refs to track session gate state in data handler without causing re-subscriptions
  const sessionGateCompletedRef = useRef(sessionGateCompleted)
  sessionGateCompletedRef.current = sessionGateCompleted
  const showResumePromptRef = useRef(showResumePrompt)
  showResumePromptRef.current = showResumePrompt
  const isMutedRef = useRef(isMuted)
  isMutedRef.current = isMuted
  const localParticipantRef = useRef(localParticipant)
  localParticipantRef.current = localParticipant
  // Denial lifted (site settings now allow the mic): auto-enable is allowed
  // again, same rule as the agent 'listening' path.
  micUnblockedRef.current = () => {
    if (!sessionGateCompletedRef.current) return
    if (!shouldAutoEnableMic({ denied: micDeniedRef.current, muted: isMutedRef.current })) return
    localParticipantRef.current?.setMicrophoneEnabled(true).catch(() => { /* MediaDevicesError re-surfaces it */ })
  }
  // P1.9 (2026-10-24): wall-clock "TTS audio may still be flushing" marker,
  // stamped on every tts_chunk_playing. The iOS AEC re-enable below refuses to
  // fire inside this window — enabling mid-flush gets the track re-muted by
  // iOS and the mic stays dead for the rest of the turn.
  const ttsActiveUntilRef = useRef(0)

  const addMessageRef = useRef<(role: ChatMessage['role'], content: string, toolName?: string, category?: 'chat' | 'log', toolMeta?: ToolMeta, extra?: { messageId?: string; chunkIndex?: number; clientMsgId?: string; greeting?: boolean }) => void>()
  // Typed messages awaiting their user_transcript echo (bug d9bb78b2).
  const pendingTypedRef = useRef<PendingTyped[]>([])
  /** Set once the agent returns a clientMsgId this session (MINOR: chat-echo). */
  const agentSendsClientIdsRef = useRef(false)

  // addMessage function with duplicate detection
  // S12: assistant turn ids already rendered as chunks — updated synchronously
  // (state may not have flushed between two data-channel events).
  const assistantMessageIdsRef = useRef<Set<string>>(new Set())
  const messagesRef = useRef<ChatMessage[]>([])
  messagesRef.current = messages
  addMessageRef.current = useCallback((role: ChatMessage['role'], content: string, toolName?: string, category?: 'chat' | 'log', toolMeta?: ToolMeta, extra?: { messageId?: string; chunkIndex?: number; clientMsgId?: string; greeting?: boolean }) => {
    console.log(`📥 addMessage called: role=${role}, contentLength=${content?.length}, content="${content?.substring(0, 80)}..."`)

    // Safety check - skip empty/whitespace-only messages
    if (!content || typeof content !== 'string' || !content.trim()) {
      console.log(`⏭️ addMessage: skipping empty ${role} message`)
      return
    }

    // Bug 14bedf48: a control notice ('[SYSTEM — SILENT CONTROL MESSAGE',
    // '[Request interrupted by user]', '[liked]', ...) is never a You bubble.
    if (role === 'user' && isControlNotice(content)) {
      console.log(`⏭️ addMessage: control notice kept out of the chat: "${content.substring(0, 60)}"`)
      return
    }

    // Normalize content for comparison (trim, normalize whitespace)
    const normalizedContent = content.trim().replace(/\s+/g, ' ')

    // Tool-call log cards are distinct events (10 reads of the same file are 10
    // real actions) — skip dedup for them so the review log stays complete.
    // A typed message (clientMsgId) is always the user's own new turn: a
    // deliberate repeat must not be swallowed; its echo is deduped by id.
    if (!toolMeta && !extra?.clientMsgId) {
      // Check if this exact content was sent recently (within last 5 messages of this role)
      const recentOfRole = recentMessagesRef.current[role]
      if (recentOfRole.includes(normalizedContent)) {
        console.log(`⏭️ Skipping duplicate ${role} message: "${normalizedContent.substring(0, 50)}..."`)
        return
      }

      // Add to recent messages and trim to last 5
      recentOfRole.push(normalizedContent)
      if (recentOfRole.length > 5) {
        recentOfRole.shift()
      }
    }

    const newMessage: ChatMessage = {
      id: `${Date.now()}-${Math.random()}`,
      role,
      content,
      timestamp: new Date(),
      toolName,
      category: category || 'chat',
      toolMeta,
      messageId: extra?.messageId,
      chunkIndex: extra?.chunkIndex,
      clientMsgId: extra?.clientMsgId,
      ...(extra?.greeting ? { greeting: true } : {}),
    }
    console.log(`✅ Adding ${role} message to state:`, newMessage)
    if (role === 'assistant') dispatchResumeChip({ type: 'assistant' })
    if (role === 'assistant' && extra?.messageId) assistantMessageIdsRef.current.add(extra.messageId)
    setMessages((prev) => [...prev, newMessage])
  }, [])

  // Handle incoming data messages via callback (more reliable than using message property)
  // The callback fires for EVERY message, while the message property only holds the last one
  const handleDataMessage = useCallback((msg: { payload: Uint8Array }) => {
    try {
      const data = JSON.parse(new TextDecoder().decode(msg.payload))
      console.log('📨 Received data message:', data.type, data)

      if (data.type === 'agent_ready') {
        agentKeepsWorkingRef.current = data.keepWorking === true
        if (data.approvalMode) setApprovalModeState(data.approvalMode as ApprovalMode)
        if (data.projectMode) setProjectModeState(data.projectMode as ProjectMode)
        const cts = (window as any).__osbornClickTs
        if (cts) console.log(`⏱️ [connect-timing] +${Date.now() - cts}ms agent_ready received → setConnected(true)`)
        setAgentConnected(true)
        // #87: the agent declares its main-brain provider here (not in the reply
        // prose). Surface it in the header badge. Only trust a string signal.
        if (typeof data.provider === 'string' && data.provider.trim()) setMainProvider(data.provider)
        // P1.6: catch a suspended AudioContext at agent_ready — BEFORE the
        // first TTS chunk plays into silence. On iOS the connect flow starts
        // without a direct tap on this page, so this is the common case.
        if (room.canPlaybackAudio === false) setAudioBlocked(true)
        // Clear any stale "running" sub-agent rows. agent_ready = a fresh/cold-started agent
        // session: any flow still marked running here predates it and can NEVER receive its
        // task_completed (its sub-agent was hard-killed on the restart/session-drop that never
        // fired SubagentStop). Without this reset the "Running" panel accumulates orphaned rows
        // forever (observed: 9 stuck "researcher · running"). Real in-flight agents re-announce
        // via agent_started, so this only drops dead rows.
        setBackgroundFlows([])
        onAgentReadyRef.current?.()
        // Store sessions from agent_ready if provided
        if (data.sessions && Array.isArray(data.sessions)) {
          setSessions(data.sessions)
        }
        // Store skills from agent_ready
        if (data.skills && Array.isArray(data.skills)) {
          setSkills(data.skills)
        }
        // Store named agents from agent_ready (researcher/reasoner/writer)
        setNamedAgents(Array.isArray(data.namedAgents) ? data.namedAgents : [])
        const roles = rolesData(data)
        if (roles) setAgentRoles(roles)
        // Pre-selected session: complete gate immediately (don't need to wait for session list)
        if (!sessionGateCompletedRef.current && !showResumePromptRef.current &&
            (preSelectedSessionId || data.preSelectedSessionId)) {
          console.log('📂 Pre-selected session — skipping session gate')
          setSessionGateCompleted(true)
          setCurrentSessionId(preSelectedSessionId || data.preSelectedSessionId)
        }
        // No preselected session = fresh conversation. Start immediately,
        // no gate. The dashboard is the session picker now — its Recent list
        // and every session-list row route to /chat?session=…, so re-prompting here was redundant (the
        // "Previous Sessions" popup). Users switch sessions mid-chat from the
        // in-chat session browser; the list below keeps it warm.
        else if (!sessionGateCompletedRef.current) {
          setIsLoadingSessions(false)
          setSessionGateCompleted(true)
          if (data.recentSessionId) setRecentSessionId(data.recentSessionId)
          if (data.sessions && Array.isArray(data.sessions)) setSessions(data.sessions)
        }
        // Request slot list so the instances panel populates on connect
        {
          const enc = new TextEncoder()
          sendToAgent(enc.encode(JSON.stringify({ type: 'list_slots' })), { reliable: true })
        }
      } else if (data.type === 'agent_state') {
        setAgentState(data.state)
        // Clear speaking highlight when agent is no longer speaking
        if (data.state !== 'speaking') {
          setSpeakingChunk(null)
        }
        // iOS AEC mutes the mic track during TTS playback. Re-enable it when
        // agent transitions to listening (TTS done) — only if user hasn't
        // intentionally muted themselves via the mute button.
        // P1.9 hardening: (a) skip while TTS audio may still be flushing
        // (older agents emit `listening` with chunks queued — enabling then
        // gets re-muted by AEC and the mic stays dead); (b) try/catch —
        // setMicrophoneEnabled can reject on detached participants; (c) one
        // delayed re-check retry in case the enable landed on the tail of the
        // audio session and was silently dropped.
        // Bug 7cf00ae6: never after a denial — this path (every agent turn and
        // the agent's ~60s direct-mode auto-recovery) re-raised the mic prompt.
        if (data.state === 'listening' && shouldAutoEnableMic({ denied: micDeniedRef.current, muted: isMutedRef.current }) && sessionGateCompletedRef.current) {
          const enableMic = () => {
            if (!shouldAutoEnableMic({ denied: micDeniedRef.current, muted: isMutedRef.current }) || Date.now() < ttsActiveUntilRef.current) return
            try { void localParticipantRef.current?.setMicrophoneEnabled(true) } catch { /* detached participant */ }
          }
          enableMic()
          setTimeout(enableMic, 500)
        }
        // Any voice state change (thinking/speaking/listening) = active session
        onVoiceActivity?.()
      } else if (data.type === 'user_interim') {
        setLiveUserText(typeof data.text === 'string' ? data.text : '')
      } else if (data.type === 'user_transcript') {
        setLiveUserText('')
        if (data.text && data.text.trim()) {
          // Bug d9bb78b2: the echo of a message typed here is already on
          // screen. Drop it by clientMsgId, else by cleaned-text match.
          // The text fallback is only for agents that never return ids.
          const echoId = typeof data.clientMsgId === 'string' && data.clientMsgId ? data.clientMsgId : null
          if (echoId) agentSendsClientIdsRef.current = true
          const echo = takeTypedEcho(pendingTypedRef.current, {
            text: String(data.text),
            clientMsgId: echoId,
          }, Date.now(), { agentSendsIds: agentSendsClientIdsRef.current })
          pendingTypedRef.current = echo.pending
          if (!echo.duplicate && !echoId) pulseGotIt()
          if (echo.duplicate) {
            console.log('⏭️ Typed-message echo deduped:', data.clientMsgId ?? '(text match)')
          } else {
            console.log('👤 Adding user message:', data.text.substring(0, 50))
            addMessageRef.current?.('user', data.text)
          }
          // New user turn — clear any lingering chunk highlight
          setSpeakingChunk(null)
          // User spoke — strongest activity signal, always reset idle timer
          onVoiceActivity?.()
        }
      } else if (data.type === 'tts_chunk_playing') {
        // P1.9: mark the AEC no-fly window (see ttsActiveUntilRef above).
        ttsActiveUntilRef.current = Date.now() + 1200
        if (data.messageId != null && data.chunkIndex != null) {
          setSpeakingChunk({ messageId: data.messageId, chunkIndex: data.chunkIndex, startedAt: Date.now(), charsPerSec: typeof data.charsPerSec === 'number' ? data.charsPerSec : undefined })
        }
      } else if (data.type === 'assistant_response') {
        console.log('🤖 RAW assistant_response:', {
          hasText: !!data.text,
          textType: typeof data.text,
          textLength: data.text?.length,
          textPreview: data.text?.substring(0, 100),
          source: data.source,
          fullData: data
        })
        if (data.text && data.text.trim()) {
          console.log('🤖 Adding assistant message:', data.text.substring(0, 50), `[source: ${data.source || 'unknown'}]`)
          addMessageRef.current?.('assistant', data.text, undefined, undefined, undefined, { messageId: data.messageId || undefined, greeting: data.greeting === true })
        } else {
          console.warn('⚠️ assistant_response had empty or invalid text:', data)
        }
      } else if (data.type === 'system') {
        // A line the user should read, for example why the voice provider stopped (#773).
        if (data.text && data.text.trim()) {
          console.log('⚙️ Adding system message:', data.text.substring(0, 50))
          addMessageRef.current?.('system', data.text, undefined, 'chat')
        }
      } else if (data.type === 'research_task_started') {
        // Research started — show inline spinner in chat
        console.log('🔬 Research started:', data.task)
        setActiveResearch({ taskId: data.taskId, task: data.task, toolCount: 0 })
      } else if (data.type === 'research_task_complete') {
        // Research finished — replace spinner with summary
        console.log('✅ Research complete:', data.taskId)
        setActiveResearch(null)
        if (data.summary) {
          addMessageRef.current?.('system', data.summary, undefined, 'log')
        }
      } else if (data.type === 'agent_started') {
        // Background flow began
        if (data.agent_id) {
          console.log('🚀 Background flow started:', data.agent_type, data.agent_id)
          setBackgroundFlows(prev => {
            // Avoid duplicates if event fires twice
            if (prev.some(f => f.agentId === data.agent_id)) return prev
            const task = typeof data.task === 'string' && data.task.trim() ? data.task.trim() : undefined
            return [...prev, { agentId: data.agent_id, agentType: data.agent_type ?? 'agent', status: 'running', task, startedAt: Date.now() }]
          })
        }
      } else if (data.type === 'noise_cancel_state') {
        setNoiseCancelOn(!!data.enabled)
        if (data.reason === 'silence') console.log('🚪 Noise cancellation auto-exited (5 min quiet)')
      } else if (data.type === 'gate_dropped' && typeof data.text === 'string') {
        // Tombstone — dropped utterances stay visible and recoverable
        setGateDropped(prev => [...prev.slice(-49), { text: data.text, verdict: data.verdict ?? 'side_talk', ts: data.ts ?? Date.now() }])
      } else if (data.type === 'agent_stopped' && data.agent_id) {
        if (data.stopped === false && (data.runningTasks ?? 0) > 0) {
          // Stop failed to correlate while tasks are still live — keep/restore the
          // row so a spared runaway never becomes invisible and unstoppable.
          console.log('⚠️ Stop failed — task(s) still running:', data.agent_id)
          setBackgroundFlows(prev => {
            const existing = prev.find(f => f.agentId === data.agent_id)
            if (existing) return prev.map(f => f.agentId === data.agent_id ? { ...f, lastMessage: 'stop failed — still running' } : f)
            return [...prev, { agentId: data.agent_id, agentType: 'agent', status: 'running', lastMessage: 'stop failed — still running', startedAt: Date.now() }]
          })
        } else {
          console.log('🛑 Background flow stopped:', data.agent_id)
          setBackgroundFlows(prev => prev.filter(f => f.agentId !== data.agent_id))
        }
      } else if (data.type === 'task_completed' && data.agent_id) {
        // Background flow finished (the shape with agent_id)
        console.log('✅ Background flow completed:', data.agent_id)
        setBackgroundFlows(prev =>
          prev.map(f =>
            f.agentId === data.agent_id
              // Carry the full result so the Running tab can show it readable + expandable (#86).
              // Cap only at a generous ceiling to guard against a pathological payload — the
              // drawer handles preview/expand from the full text, so no mid-sentence truncation.
              ? { ...f, status: 'completed', artifact: data.last_assistant_message?.slice(0, 4000) ?? f.artifact }
              : f
          )
        )
      } else if (data.type === 'tool_use') {
        // Rich tool log card. The agent sends TWO events per tool call:
        //   1. status=running  — tool has started (show spinner)
        //   2. status=completed — tool finished (resolve spinner)
        //
        // Bug fix: the completed event must UPDATE the existing running row
        // in place rather than appending a new message. We find the most recent
        // message whose toolMeta.tool matches AND whose status is still 'running'
        // and flip it to 'completed' (merging in any extra fields the agent
        // sends on completion, e.g. diff, linesAdded). Only if no such pending
        // row exists do we append a new entry (defensive fallback).
        const toolMeta = toolMetaFromEvent(data)
        // Human summary line (also used as the message content / fallback).
        const target = toolTarget(data)
        // Live sub-agent progress: a tool_use tagged with agentId belongs to a running
        // sub-agent — surface it on that Running row so you can watch it work. Reuses the
        // existing tool stream; no separate channel. (Log-feed card below is unchanged.)
        if (data.agentId) {
          const label = target ? `${data.tool}: ${target}` : `Using ${data.tool}`
          setBackgroundFlows(prev => prev.map(f =>
            f.agentId === data.agentId && f.status === 'running' ? { ...f, lastMessage: label } : f
          ))
        }
        if (data.status === 'completed') {
          // Find and update the most recent running row for this tool.
          setMessages((prev) => {
            const updated = completeToolRow(prev, toolMeta)
            if (updated) return updated
            // No pending row found — append a completed entry as fallback.
            const msg = target ? `${data.tool}: ${target}` : data.tool
            return [...prev, {
              id: `${Date.now()}-${Math.random()}`,
              role: 'system' as const,
              content: msg,
              timestamp: new Date(),
              toolName: data.tool,
              category: 'log' as const,
              toolMeta,
            }]
          })
        } else {
          // Running: always append a new row with the spinner.
          const msg = target ? `Using ${data.tool}: ${target}` : `Using ${data.tool}`
          addMessageRef.current?.('system', msg || data.tool, data.tool, 'log', toolMeta)
        }
        // Outputs (bugs 34808f72/59bb7e8d): a completed Write/Edit is a file
        // Osborn made, wherever it lives. Workspace files also get an artifact
        // event; both land on the same row and the same unread entry.
        const written = fileFromToolEvent(data, { sessionId: currentSessionIdRef.current, now: Date.now() })
        if (written) {
          outputsEventsRef.current.onAgentFileEvent(written.filePath, written.fileName)
          setGeneratedFiles((prev) => upsertAgentFile(prev, written as GeneratedFile))
        }
        // Increment research tool counter
        setActiveResearch(prev => prev ? { ...prev, toolCount: prev.toolCount + 1 } : null)
      } else if (data.type === 'task_review') {
        // Dispatcher verdict from the auto-review gate.
        // verdict: 'REJECT' (reviewer) | 'NEEDS-MORE' (reasoner research-gate)
        const reviewRole = data.verdict === 'NEEDS-MORE' ? 'reasoner' : 'reviewer'
        const reviewMeta: ToolMeta = {
          tool: 'Review',
          status: 'completed',
          agentRole: reviewRole,
          description: `${data.verdict}: ${data.review ?? ''}`,
        }
        addMessageRef.current?.(
          'system',
          `${data.verdict}: ${data.review ?? ''}`,
          'Review',
          'log',
          reviewMeta,
        )
      } else if (data.type === 'claude_output') {
        // Raw Claude output for chat bubbles (full formatting preserved)
        console.log('🤖 Claude output:', {
          textLength: data.text?.length,
          isStreaming: data.isStreaming,
          isFinal: data.isFinal,
          agentRole: data.agentRole,
          preview: data.text?.substring(0, 100)
        })
        if (data.text && data.text.trim()) {
          // Compaction progress/complete now render as a dedicated, persistent,
          // expandable marker (see the compaction_complete handler below +
          // CompactionMarkerCard). Skip the agent's ephemeral ✨ "Teaching
          // Osborn" / "Osborn learned" claude_output bubbles so the same event
          // isn't shown twice. Surface-only.
          if (isCompactionBubbleText(data.text)) {
            console.log('[COMPACT-FRONTEND] suppressing ephemeral compaction bubble (rendered as transcript marker instead)')
            return
          }
          // Direct mode: show as main chat message (visible immediately)
          // Realtime mode: show as log (research agent output, not primary chat)
          const category = data.agentRole === 'direct' ? 'chat' : 'log'
          // Compaction inline bubble — surfaces in this handler because the
          // agent uses claude_output as the carrier (see buildOnCompactionEvent
          // in agent/src/index.ts). If the bubble doesn't show, look here:
          // is the text empty? is agentRole something other than 'direct'?
          if (data.text.startsWith('🧠')) {
            console.log('[COMPACT-FRONTEND-BUBBLE] adding compaction chat bubble, category=', category, 'preview=', data.text.substring(0, 80))
          }
          // S12: the turn-level isFinal repeats chunks already shown (multi-block
          // turns rendered a second, joined bubble).
          const trailing: string[] = []
          for (let i = messagesRef.current.length - 1; i >= 0 && messagesRef.current[i].role === 'assistant'; i--) trailing.unshift(messagesRef.current[i].content)
          if (isRedundantFinal(data, { seenMessageIds: assistantMessageIdsRef.current, trailingAssistantTexts: trailing })) {
            console.log('⏭️ claude_output isFinal duplicates the streamed chunks — dropped')
            return
          }
          addMessageRef.current?.('assistant', data.text, undefined, category, undefined, data.messageId != null ? { messageId: data.messageId, chunkIndex: data.chunkIndex } : undefined)
        }
      } else if (data.type === 'approval_mode') {
        // The agent's saved approval mode (#364), echoed after any change (or a refused one).
        if (data.mode) setApprovalModeState(data.mode as ApprovalMode)
        if (typeof data.error === 'string') addMessageRef.current?.('system', `Approval mode not changed: ${data.error}`, undefined, 'log')
      } else if (data.type === 'attention_cards') {
        if (data.id === attentionReqRef.current) {
          if (attentionTimerRef.current) clearTimeout(attentionTimerRef.current)
          setAttentionBusy(false)
          setAttentionCards({ ok: !!data.ok, author: data.author || [], review: data.review || [], notes: data.notes || [] })
        }
      } else if (data.type === 'project_mode') {
        if (data.mode) setProjectModeState(data.mode as ProjectMode)
        if (typeof data.error === 'string') addMessageRef.current?.('system', `Privacy mode not changed: ${data.error}`, undefined, 'log')
      } else if (data.type === 'permission_auto_approved') {
        // The agent's approval mode already approved this request (#364); we
        // only show what ran. 'auto-review' shows the inline card, marked
        // auto-approved, with the diff; it is transient (a monotonic token lets it
        // auto-dismiss without ever clearing a newer card).
        const mode: ApprovalMode = data.mode === 'allow-all' ? 'allow-all' : 'auto-review'
        if (mode === 'allow-all' && !allowAllWarnedRef.current) {
          allowAllWarnedRef.current = true
          addMessageRef.current?.('system', '⚡ Allow all is on — every tool request is approved automatically, in the app and on phone calls, until you switch back.', undefined, 'log')
        } else if (mode === 'auto-review' && !autoReviewNoticedRef.current) {
          autoReviewNoticedRef.current = true
          addMessageRef.current?.('system', '⚡ Auto-review is on — low-risk actions (reading files, in-workspace edits) are approved automatically. Anything risky still asks you first.', undefined, 'log')
        }
        console.log(`⚡ [perm] auto-approved by the agent (${mode}, ${data.tier}): ${data.toolName}`)
        addMessageRef.current?.('system', `Auto-approved (${mode === 'allow-all' ? 'allow all' : 'low risk'}): ${data.toolName}`, undefined, 'log')
        if (mode === 'auto-review') {
          const token = ++autoApprovedTokenRef.current
          setPendingPermission({
            toolName: data.toolName,
            description: data.description,
            input: data.input,
            riskLevel: 'low',
            diff: data.diff,
            autoApproved: true,
          })
          setTimeout(() => {
            setPendingPermission((prev) =>
              prev?.autoApproved && autoApprovedTokenRef.current === token ? null : prev
            )
          }, 6000)
        }
      } else if (data.type === 'permission_request') {
        // The agent's approval mode has already let this one through to a human.
        setPendingPermission({
          requestId: typeof data.requestId === 'string' ? data.requestId : undefined,
          always: typeof data.always === 'string' ? data.always : undefined,
          toolName: data.toolName,
          description: data.description,
          input: data.input,
          riskLevel: getToolRiskLevel(data.toolName),
          diff: data.diff,
        })
        console.log(`🔍 [perm] received permission_request: diff=${data.diff ? `✅ ${data.diff.length} chars` : '❌ NONE'} toolName=${data.toolName}`)
      } else if (data.type === 'permission_response') {
        setPendingPermission(null)
      } else if (data.type === 'status_update') {
        // Status updates from background tasks
        if (data.summary && data.summary.trim()) {
          console.log('📊 Status update:', data.summary.substring(0, 50))
          // Only show meaningful status updates, not "No active tasks"
          if (!data.summary.includes('No active tasks')) {
            addMessageRef.current?.('system', data.summary, undefined, 'log')
          }
        }
      } else if (data.type === 'bug_report') {
        // Agent (bug-reporter skill) filed a report → the frontend owns the
        // Supabase write (migration 003 RLS: insert as the signed-in user). The
        // agent enriches with osborn_version / voice_mode / sandbox_id it knows.
        const p = (data.payload || {}) as any
        const ctx = (data.context || {}) as any
        void submitBugReport({
          type: p.type, severity: p.severity, title: p.title, description: p.description,
          reproduction_notes: p.reproduction_notes, tags: p.tags,
          osborn_version: ctx.osborn_version, voice_mode: ctx.voice_mode,
          session_id: ctx.session_id, sandbox_id: ctx.sandbox_id,
          metadata: { source: 'agent', reportId: data.reportId },
        }).then((r) => {
          addMessageRef.current?.('system', r.ok ? `🪲 ${p.type === 'feature' ? 'Feature request' : 'Bug report'} filed: ${p.title}` : `Report not saved: ${r.error}`, undefined, 'log')
        })
      } else if (data.type === 'progress_update') {
        // Real-time progress updates during research
        if (data.text && data.text.trim()) {
          console.log('🔄 Progress update:', data.text.substring(0, 50))
          addMessageRef.current?.('system', `Progress: ${data.text}`, undefined, 'log')
        }
      } else if (data.type === 'sessions_list') {
        // Received list of previous sessions
        console.log('📋 Sessions list:', data.sessions?.length || 0)
        setSessions(data.sessions || [])
        setIsLoadingSessions(false)
      } else if (data.type === 'current_session') {
        // Current session info
        console.log('📋 Current session:', data.sessionId)
        setCurrentSessionId(data.sessionId || null)
        if (data.sessionId && data.workingDirectory) setReportedCwd({ sessionId: data.sessionId, cwd: data.workingDirectory })
      } else if (data.type === 'session_resume_set') {
        // Ack for the INITIAL resume/continue flows (resume_session,
        // continue_session, session_selected) — NOT a mid-session switch. A live
        // switch goes through switch_session → session_switched (below), so this
        // bare ack is no longer (mis)treated as a completed switch. Here it is the
        // legitimate first-connect confirmation, so adopting the id + keeping the
        // chip alive until the greeting is correct.
        if (data.success) {
          console.log('🔄 Session resume set:', data.sessionId)
          setCurrentSessionId(data.sessionId)
          dispatchResumeChip({ type: 'start', label: resumeChipLabel(), now: Date.now() })
        } else {
          console.log('❌ Session resume failed:', data.error)
          dispatchResumeChip({ type: 'clear' })
          addMessageRef.current?.('system', `❌ ${data.error || 'Failed to resume session'}`)
        }
      } else if (data.type === 'session_resume_failed') {
        // The SDK couldn't restore the requested session and fell back to a
        // DIFFERENT one. Be honest: the resume/switch did NOT take — don't dress
        // it up as a clean "fresh start", and reflect the session that is actually
        // live now (data.actualSessionId) rather than leaving the user mislabelled
        // against a session the agent isn't running.
        console.warn('⚠️ Session resume verification failed:', data)
        dispatchResumeChip({ type: 'clear' })
        // The history on screen belongs to the session that FAILED to restore,
        // so drop it before relabelling — the switch path above does the same.
        // It is not cosmetic: the transcript-cache write effect keys on
        // currentSessionId, so leaving those rows up wrote session A's
        // transcript under session B's key, and B's own (empty) replay never
        // reconciled them away — they re-cached on every reload (#149 review).
        // The user's OWN live turns in this connection belong to the session
        // that is actually running, so they stay: only the prior-/cached rows go.
        if (data.actualSessionId) setMessages(prev => prev.filter(m => !m.id.startsWith('prior-') && !m.fromCache))
        addMessageRef.current?.('system', `⚠️ Couldn't restore the session you picked — it's no longer available. You're now in a different conversation, not the one you selected.`)
        if (data.actualSessionId) setCurrentSessionId(data.actualSessionId)
      } else if (data.type === 'session_switch_pending') {
        // #74: the live session is busy — the agent will switch when its current
        // step finishes. Nothing is lost; the user can Switch now or Cancel.
        dispatchResumeChip({ type: 'clear' })
        dispatchSwitchPending({ type: 'pending', sessionId: data.sessionId, cwd: data.workingDirectory, runningTasks: data.runningTasks, now: Date.now() })
      } else if (data.type === 'session_switch_cancelled') {
        dispatchResumeChip({ type: 'clear' })
        dispatchSwitchPending({ type: 'cancelled', sessionId: data.sessionId ?? null })
      } else if (data.type === 'session_switched') {
        // The real confirmation that an in-place switch ran (not a bare ack): it
        // owns clearing the resume chip and any pending switch, on success AND
        // failure. "Armed, old session closed" — the target is verified on its
        // first turn (a session_resume_failed then is about the target).
        dispatchResumeChip({ type: 'clear' })
        dispatchSwitchPending({ type: 'switched' })
        if (data.success) {
          setCurrentSessionId(data.sessionId)
          if (data.workingDirectory) setReportedCwd({ sessionId: data.sessionId, cwd: data.workingDirectory })

          // Clear previous session's files — but keep favorites pinned so the
          // user's starred files survive the switch (they're cross-session).
          setGeneratedFiles(favoriteFiles)
          setUnreadOutputs(new Set())
          setSelectedFilePath(null)
          // The old session's sub-agent rows and permission prompt don't follow.
          setBackgroundFlows([])
          setPendingPermission(null)
          setPromptCheckpoints([])
          setFileRestore(null)

          // Replace the transcript with the target session's own history.
          setMessages([])
          hydrateSwitchedRef.current(
            data.sessionId,
            sessionMessagesQuery(data.sessionId, data.workingDirectory, 50),
            Array.isArray(data.conversationHistory) ? data.conversationHistory : [],
          )
          if (data.forced) addMessageRef.current?.('system', 'The previous session was stopped mid-step to switch.')
        } else {
          addMessageRef.current?.('system', `❌ ${switchFailureText(data)}`)
        }
      } else if (data.type === 'plan_file_updated') {
        // Plan file was written/edited by the agent
        console.log('📋 Plan file updated:', data.fileName)
        const fileName = data.fileName || data.filePath.split('/').pop() || 'plan.md'
        outputsEventsRef.current.onAgentFileEvent(data.filePath, fileName)
        setGeneratedFiles((prev) => {
          const existing = prev.findIndex(f => f.filePath === data.filePath)
          const entry: GeneratedFile = {
            filePath: data.filePath,
            fileName,
            type: 'plan',
            source: 'plan',
            updatedAt: new Date(),
            sessionId: currentSessionIdRef.current ?? undefined,
            // An edit of a file we already listed keeps its first-known time, so
            // only files first written in this session count as "Just made".
            createdAt: existing >= 0 ? (prev[existing].createdAt ?? prev[existing].updatedAt) : new Date(),
          }
          if (existing >= 0) {
            const updated = [...prev]
            updated[existing] = { ...updated[existing], ...entry, content: undefined, loadError: undefined }
            return updated
          }
          return [...prev, entry]
        })
        // Auto-request content
        const encoder = new TextEncoder()
        const payload = encoder.encode(JSON.stringify({
          type: 'get_plan_file',
          filePath: data.filePath,
        }))
        sendToAgent(payload, { reliable: true })
        // No auto-open (UI#17): the Outputs badge counts it instead.
      } else if (data.type === 'plan_file_content') {
        // Plan file content received
        console.log('📋 Plan file content received:', data.fileName, data.content?.length || 0, 'chars')
        setGeneratedFiles((prev) => prev.map(f =>
          f.filePath === data.filePath
            ? (data.error
                ? { ...f, content: undefined, loadError: String(data.error) }
                : { ...f, content: data.content ?? '', loadError: undefined })
            : f
        ))
      } else if (data.type === 'research_artifact_updated') {
        // Research artifact was written/edited by the agent
        console.log('🔬 Research artifact updated:', data.fileName)
        const fileName = data.fileName || data.filePath.split('/').pop() || 'artifact'
        const ext = fileName.split('.').pop()?.toLowerCase() || ''
        let fileType: GeneratedFile['type'] = 'other'
        if (fileName.includes('plan')) fileType = 'plan'
        else if (ext === 'mmd' || ext === 'mermaid') fileType = 'diagram'
        else if (ext === 'html' || ext === 'htm') fileType = 'html'
        else if (ext === 'md') fileType = 'notes'
        else if (ext === 'svg') fileType = 'diagram'
        else if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) fileType = 'image'
        else if (fileName.includes('summary')) fileType = 'summary'

        outputsEventsRef.current.onAgentFileEvent(data.filePath, fileName)
        setGeneratedFiles((prev) => {
          const existing = prev.findIndex(f => f.filePath === data.filePath)
          const entry: GeneratedFile = {
            filePath: data.filePath,
            fileName,
            type: fileType,
            source: 'research',
            updatedAt: new Date(),
            sessionId: currentSessionIdRef.current ?? undefined,
            createdAt: existing >= 0 ? (prev[existing].createdAt ?? prev[existing].updatedAt) : new Date(),
          }
          if (existing >= 0) {
            const updated = [...prev]
            updated[existing] = { ...updated[existing], ...entry, content: undefined, loadError: undefined }
            return updated
          }
          return [...prev, entry]
        })
        // Auto-request content
        const encoder = new TextEncoder()
        const payload = encoder.encode(JSON.stringify({
          type: 'get_research_artifact',
          filePath: data.filePath,
        }))
        sendToAgent(payload, { reliable: true })
        // No auto-open (UI#17): the Outputs badge counts it instead.
      } else if (data.type === 'research_artifact_content') {
        // Research artifact content received. Prefer `data.url` (agent
        // uploaded to Supabase Storage — fetch on demand, no data channel
        // strain) over inline `data.content` (legacy fallback path).
        if (data.url) {
          console.log('🔬 Research artifact URL received:', data.fileName, '→', data.url.substring(0, 60) + '...')
        } else {
          console.log('🔬 Research artifact inline content received:', data.fileName, data.isImage ? 'image' : `${data.content?.length || 0} chars`, data.truncated ? '(truncated)' : '')
        }
        setGeneratedFiles((prev) => prev.map(f =>
          f.filePath === data.filePath
            ? {
                ...f,
                url: data.url || undefined,
                // UI#20: never turn an empty or failed payload into the text
                // "Empty file"; the preview shows empty / unavailable / error.
                content: data.url || data.error ? undefined : (data.content ?? ''),
                loadError: data.error ? String(data.error) : undefined,
                // Images go by extension too: the agent's fallback sends isImage:false.
                isImage: !!data.isImage || isImageName(f.fileName),
                mimeType: data.mimeType,
                truncated: data.truncated || false,
                originalSize: data.originalSize,
              }
            : f
        ))
        // Surface meeting-todos.md content into the dedicated meeting panel.
        // The agent writes/edits this file repeatedly while in a meeting, so
        // every research_artifact_content for it should keep the panel fresh.
        if (data.fileName === 'meeting-todos.md' && typeof data.content === 'string') {
          setMeetingTodosContent(data.content)
          setMeetingTodosUpdatedAt(Date.now())
        }
      } else if (data.type === 'session_artifacts') {
        // Bulk load existing session artifacts on resume/switch
        console.log('📁 Session artifacts received:', data.artifacts?.length || 0)
        if (data.artifacts && Array.isArray(data.artifacts)) {
          const listSessionId: string | undefined = typeof data.sessionId === 'string' ? data.sessionId : undefined
          const newFiles: GeneratedFile[] = data.artifacts.map((a: any) => {
            const ext = a.fileName.split('.').pop()?.toLowerCase() || ''
            const isImage = isImageName(a.fileName)
            return {
              filePath: a.filePath,
              fileName: a.fileName,
              type: a.type as GeneratedFile['type'],
              source: 'research' as const,
              updatedAt: new Date(a.updatedAt),
              sessionId: listSessionId,
              isImage,
              mimeType: isImage ? `image/${ext === 'jpg' ? 'jpeg' : ext}` : undefined,
            }
          })

          // UI#13/19: REPLACE this session folder's rows (vanished files go,
          // changed ones refetch lazily). Bodies are fetched only when a file
          // is opened: no per-file request storm at resume.
          setGeneratedFiles((prev) => replaceArtifacts(prev, newFiles, {
            sessionId: listSessionId,
            pinnedPaths: new Set(favoriteFilesRef.current.map((f) => f.filePath)),
          }))
          outputsEventsRef.current.markOutputsSynced()
        }
      } else if (data.type === 'fast_brain_response') {
        // Pipeline mode: Gemini fast brain parallel response — show in main chat for monitoring
        if (data.text && data.text.trim()) {
          // User-facing label only \u2014 the millisecond timing, responseType and
          // toolsUsed were developer telemetry that read as a bug in the chat.
          // They still arrive on `data` for logging below; keep the human marker.
          // #87: name the actual quick-take source. fastBrainLabel prefers an
          // explicit `data.provider` (future agent-side emit) and otherwise uses
          // the agentRole ('pipeline-fast-brain') \u2192 "\u26A1 Fast brain". It never
          // guesses a provider that isn't on the wire.
          const label = `${fastBrainLabel({ provider: data.provider, agentRole: data.agentRole })} (provisional \u2014 the full answer follows)`
          console.log(`\uD83E\uDDE0\u26A1 Fast brain response:`, data)
          // The question the answer is for, as plain text on the label line (no markdown characters).
          const quote = fastBrainQuote(data.question)
          addMessageRef.current?.('assistant', `${label}${quote ? ` \u00B7 \u201C${quote}\u201D` : ''}\n${data.text}`, 'fast-brain', 'chat')
        }
      } else if (data.type === 'skills_status') {
        if (data.skills && Array.isArray(data.skills)) {
          setSkills(data.skills)
        }
      } else if (data.type === 'agents_status') {
        if (data.agents && Array.isArray(data.agents)) {
          setNamedAgents(data.agents)
        }
        const roles = rolesData(data)
        if (roles) setAgentRoles(roles)
      } else if (replyWaiters.current.has(data.type) || Array.isArray(data.skills)) {
        // Replies to askAgent (skill store, agent prompts). A skill result's list is applied even
        // with no waiter (a late reply, or a change made from another device in the room).
        if (Array.isArray(data.skills)) setSkills(data.skills)
        replyWaiters.current.get(data.type)?.[0]?.(data)
      } else if (data.type === 'claude_auth_required') {
        console.log('🔑 Claude auth required')
        // Prompt discipline (#87 §6): only auto-open the modal if the user hasn't
        // already dismissed it this session. The terminal banner + watchdog state
        // (onAuthRequired / everRequired) update regardless.
        if (shouldAutoOpenAuthModal('claude_auth_required', authPromptDismissedRef.current)) setClaudeAuthStatus('required')
        // The on-demand flow (claude_auth_start) also opens with this message.
        if (!authOptionalRef.current) {
          setClaudeAuthEverRequired(true)
          onAuthRequired?.()
        }
      } else if (data.type === 'claude_auth_url') {
        console.log('🔗 Claude auth URL received')
        // Keep the URL ready even when the modal stays closed, so the banner's
        // "Sign in" button can open straight into the flow.
        setClaudeAuthUrl(data.url)
        if (shouldAutoOpenAuthModal('claude_auth_url', authPromptDismissedRef.current)) setClaudeAuthStatus('waiting')
        if (!authOptionalRef.current) {
          setClaudeAuthEverRequired(true)
          // #78: surface the terminal auth state (connected=true → spinner off,
          // banner on) for ANY auth-gate entry message, not only
          // claude_auth_required. If the agent emits the URL first (or the
          // required message is dropped), the account would otherwise sit on an
          // infinite "Connecting…" with the watchdog disarmed. markAuthRequired
          // is idempotent, so a later claude_auth_required is harmless.
          onAuthRequired?.()
        }
      } else if (data.type === 'claude_auth_optional') {
        console.log('🔑 Claude sign-in optional (fallback model)')
        authOptionalRef.current = true
        setClaudeAuthOptional(true)
      } else if (data.type === 'claude_auth_waiting_code') {
        console.log('🔑 Claude waiting for auth code')
        if (shouldAutoOpenAuthModal('claude_auth_waiting_code', authPromptDismissedRef.current)) setClaudeAuthStatus('waiting_code')
        if (!authOptionalRef.current) {
          setClaudeAuthEverRequired(true)
          onAuthRequired?.()
        }
      } else if (data.type === 'claude_auth_submitting') {
        console.log('🔑 Claude submitting auth code')
        setClaudeAuthStatus('submitting')
      } else if (data.type === 'claude_auth_complete') {
        console.log('✅ Claude auth complete')
        setClaudeAuthUrl(null)
        setClaudeAuthStatus('complete')
        setClaudeAuthEverRequired(false)
        authOptionalRef.current = false
        setClaudeAuthOptional(false)
        setAuthPromptDismissed(false) // auth resolved — allow a future prompt to re-open
        onAuthResolved?.('claude_auth_complete')
        // Auto-dismiss the success state after 3 seconds — but ONLY if the modal
        // is still showing that completion. The timer is never cancelled, so a
        // stale completion's timer would otherwise blindly reset to 'none' and
        // close a sign-in modal the user has since re-opened (Connect Claude on a
        // fallback session) — the fallback "stuck, can't finish sign-in" bug. The
        // functional guard makes it a no-op once the status has moved on.
        setTimeout(() => setClaudeAuthStatus(s => s === 'complete' ? 'none' : s), 3000)
        // Persist the OAuth token to the host-persistent layer so it survives
        // service container restarts (warm→running transitions). Without this,
        // credentials written inside the ephemeral container overlay are lost
        // and the user has to re-authenticate every time the sprite resumes.
        if (data.token) {
          fetch('/api/sandbox', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'persist-auth', token: data.token }),
          }).then(r => {
            if (r.ok) console.log('✅ OAuth token persisted to sprite host layer')
            else console.warn('⚠️ Failed to persist OAuth token:', r.status)
          }).catch(err => console.warn('⚠️ Failed to persist OAuth token:', err))
        }
      } else if (data.type === 'claude_auth_error') {
        console.log('❌ Claude auth error:', data.message)
        setClaudeAuthStatus('error')
        onAuthResolved?.('claude_auth_error')
      } else if (data.type === 'meeting_joining') {
        console.log('🎥 Meeting: joining...')
        setMeetingStatus('joining')
        setMeetingError(null)
        setMeetingTodosContent(null)
        setMeetingTodosUpdatedAt(null)
      } else if (data.type === 'meeting_joined') {
        console.log('🎥 Meeting: joined, botId:', data.botId)
        setMeetingBotId(data.botId)
        setMeetingStatus('joined')
      } else if (data.type === 'meeting_state') {
        // Full addressing/mute snapshot (Phase B). Only sent when the agent's
        // OSBORN_MEETING_ADDRESSING flag is on, so this also toggles the UI on.
        setMeetingMuteState({
          enabled: !!data.enabled,
          roster: Array.isArray(data.roster) ? data.roster.map(String) : [],
          speakers: Array.isArray(data.speakers) ? data.speakers.map(String) : [],
          muted: Array.isArray(data.muted) ? data.muted.map(String) : [],
          addressed: typeof data.addressed === 'string' ? data.addressed : null,
        })
      } else if (data.type === 'mute_changed') {
        // Lightweight delta; a full meeting_state follows, but update eagerly.
        if (Array.isArray(data.muted)) {
          setMeetingMuteState(prev => prev ? { ...prev, muted: data.muted.map(String) } : prev)
        }
      } else if (data.type === 'meeting_left') {
        console.log('🎥 Meeting: left')
        setMeetingBotId(null)
        setMeetingStatus('idle')
        setMeetingMuteState(null)
        // Keep meetingTodosContent visible after leave — user may want to
        // review the final TODO list. Cleared on next join.
      } else if (data.type === 'meeting_error') {
        console.log('❌ Meeting error:', data.message)
        setMeetingError(data.message || 'The meeting bot could not join.')
        setMeetingStatus('error')
        // No auto-dismiss: the message carries an actionable Recall region hint
        // (agent fail-loud fix). It persists in the error banner below until the
        // user dismisses it or starts a new join (meeting_joining clears it).
      } else if (data.type === 'ide_status') {
        console.log('[IDE] status:', data.status)
        setIdeStatus('starting')
      } else if (data.type === 'ide_ready') {
        console.log('[IDE] ready, url:', data.url)
        setIdeStatus('ready')
        if (data.url) setIdeUrl(data.url)
      } else if (data.type === 'ide_error') {
        console.log('[IDE] error:', data.error)
        setIdeError(data.error ?? 'Unknown IDE error')
        setIdeStatus('error')
        setIdeUrl(null)
        setTimeout(() => { setIdeStatus('idle'); setIdeError(null) }, 5000)
      } else if (data.type === 'ide_stopped') {
        console.log('[IDE] stopped:', data.reason)
        setIdeStatus('idle')
        setIdeError(null)
        setIdeUrl(null)
      } else if (data.type === 'compaction_started') {
        // Detailed logging: if this fires but the banner doesn't update, look at
        // the state setter calls below. If banner DOES update but inline chat
        // bubble doesn't appear, look at the `claude_output` handler — the
        // agent emits a SEPARATE `claude_output` with `agentRole:'direct'` and
        // a 🧠 emoji to add the inline bubble (see agent/src/index.ts
        // buildOnCompactionEvent). Both events should fire in the same tick.
        console.log('[COMPACT-FRONTEND-RX] compaction_started trigger=', data.trigger, 'full=', JSON.stringify(data).substring(0, 200))
        compactionTriggerRef.current = typeof data.trigger === 'string' ? data.trigger : undefined
        setCompactionStatus('compacting')
        setCompactionStartedAt(Date.now())
        setCompactionStages([{ stage: 'Compaction triggered', detail: data.trigger ?? 'auto', ts: Date.now() }])
        setCompactionSkills([])
      } else if (data.type === 'compaction_progress') {
        console.log('[COMPACT-FRONTEND-RX] compaction_progress stage=', data.stage, 'detail=', data.detail ?? '')
        setCompactionStages(prev => [...prev, { stage: data.stage, detail: data.detail, ts: Date.now() }])
      } else if (data.type === 'compaction_complete') {
        console.log('[COMPACT-FRONTEND-RX] compaction_complete skillsWritten=', data.skillsWritten, 'skills=', data.skillNames, 'full=', JSON.stringify(data).substring(0, 200))
        setCompactionStatus('complete')
        setCompactionSkills(Array.isArray(data.skillNames) ? data.skillNames : [])
        setCompactionStages(prev => [...prev, {
          stage: 'Saved to memory',
          detail: `${data.skillsWritten ?? 0} skill${data.skillsWritten === 1 ? '' : 's'} updated`,
          ts: Date.now(),
        }])
        // Persistent, expandable transcript marker (phase 1 of compaction
        // integrity). The banner above is transient; this row stays in the log so
        // the user can always see that a compaction happened here and expand it to
        // see what durable memories were kept. Surface-only — inserted straight
        // into the transcript (bypasses addMessage's dedup, which is text-based).
        {
          const skillNames = Array.isArray(data.skillNames)
            ? data.skillNames.filter((s: unknown): s is string => typeof s === 'string')
            : []
          const skillsWritten = typeof data.skillsWritten === 'number' ? data.skillsWritten : skillNames.length
          // Prefer the agent's own values (same payload it persisted to the
          // sidecar) so the live marker matches the one reconstructed on reload.
          const serverAt = typeof data.at === 'string' ? new Date(data.at).getTime() : NaN
          const at = Number.isNaN(serverAt) ? Date.now() : serverAt
          const integrityWarning = typeof data.integrityWarning === 'string' ? data.integrityWarning : undefined
          setMessages(prev => [...prev, {
            id: `compaction-${Date.now()}-${Math.random()}`,
            role: 'system' as const,
            content: 'Conversation compacted',
            timestamp: new Date(at),
            category: 'chat' as const,
            compaction: {
              trigger: typeof data.trigger === 'string' ? data.trigger : compactionTriggerRef.current,
              skillNames,
              skillsWritten,
              at,
              integrityWarning,
            },
          }])
        }
        // Keep the success panel visible for 10s so the user has time to read it
        // (was 3s — far too brief on mobile where compaction announcements arrive
        // mid-voice-response and the user is listening, not staring at the screen).
        setTimeout(() => {
          setCompactionStatus('idle')
          setCompactionStages([])
          setCompactionSkills([])
          setCompactionStartedAt(null)
        }, 10000)
      } else if (data.type === 'slots_list') {
        // Live instances panel: agent replied to list_slots with current slot state
        console.log('[slots] slots_list received:', data.slots)
        if (Array.isArray(data.slots)) {
          setSlots(data.slots as SlotInfo[])
        }
      } else if (data.type === 'background_session_ready') {
        // A spawned background instance came online
        console.log('[slots] background_session_ready slotId=', data.slotId)
        setSpawnPending(false)
        setSpawnError(null)
        // Refresh slot list now that a new slot is ready
        {
          const enc = new TextEncoder()
          sendToAgent(enc.encode(JSON.stringify({ type: 'list_slots' })), { reliable: true })
        }
      } else if (data.type === 'background_session_error') {
        // A background session reported an error. Only surface it as a SPAWN error if a
        // spawn is actually pending — a consumer crash on an ALREADY-ready slot (fires the
        // same event) would otherwise show a misleading "Failed to spawn" banner for an
        // instance that came up fine minutes ago. Post-ready failures just refresh the list
        // (the dead slot drops off) and are logged.
        console.warn('[slots] background_session_error slotId=', data.slotId, 'error=', data.error, 'spawnPending=', spawnPending)
        setSpawnPending((pending) => {
          if (pending) setSpawnError(typeof data.error === 'string' ? data.error : 'Failed to spawn instance')
          return false
        })
        // Refresh anyway to show accurate state
        {
          const enc = new TextEncoder()
          sendToAgent(enc.encode(JSON.stringify({ type: 'list_slots' })), { reliable: true })
        }
      } else if (data.type === 'background_session_spawned') {
        // Early ack: the slot was registered and its subprocess is cold-starting.
        // Readiness still waits for background_session_ready; just refresh the list.
        console.log('[slots] background_session_spawned slotId=', data.slotId)
        {
          const enc = new TextEncoder()
          sendToAgent(enc.encode(JSON.stringify({ type: 'list_slots' })), { reliable: true })
        }
      } else if (data.type === 'background_session_stopped') {
        // Agent killed a background slot. slots_list (sent right after) is the
        // authoritative refresh; just drop the row immediately for snappiness.
        console.log('[slots] background_session_stopped slotId=', data.slotId)
        setSlots(prev => prev.filter(s => s.id !== data.slotId))
      } else if (data.type === 'background_dispatched') {
        // Agent acked a tag-&-continue dispatch to a background session.
        setBgNotice({ kind: 'dispatched', sessionId: String(data.sessionId ?? ''), text: String(data.instruction ?? '') })
      } else if (data.type === 'background_update') {
        // Background session reported a stage/result — surface + auto-dismiss.
        setBgNotice({ kind: 'done', sessionId: String(data.sessionId ?? ''), text: String(data.summary ?? '') })
        setTimeout(() => setBgNotice(null), 12000)
      } else if (data.type === 'process_list') {
        // Agent replied to list_processes — update Machine tab state
        if (Array.isArray(data.processes) && data.memory) {
          setMachineData({ processes: data.processes, totalCount: typeof data.totalCount === 'number' ? data.totalCount : data.processes.length, memory: data.memory })
        }
        // Reconcile stuck "running" rows against the agent's authoritative live set.
        // Self-heals orphans whose task_completed/agent_stopped was lost to a
        // disconnect, and rows belonging to a since-restarted agent process (its
        // activeDispatchIds is empty, so every stale row is swept). Guarded on the
        // field being present (older agents don't send it → skip, never mass-wipe).
        // 10s grace so a just-dispatched row isn't wiped by an in-flight poll that
        // predates its SubagentStart.
        if (Array.isArray(data.activeDispatchIds)) {
          const live = new Set<string>(data.activeDispatchIds)
          const cutoff = Date.now() - 10_000
          setBackgroundFlows(prev => {
            const next = prev.filter(f =>
              f.status !== 'running' ||           // keep completed/other rows untouched
              live.has(f.agentId) ||              // still genuinely running
              (f.startedAt ?? 0) > cutoff         // too fresh to judge — grace window
            )
            if (next.length !== prev.length) {
              console.log(`🧹 Reconciled ${prev.length - next.length} orphaned "running" row(s) against live dispatch set`)
            }
            return next
          })
        }
      } else if (data.type === 'background_steward' && data.slotId) {
        // A background session's steward verdict or gate (#255), as one labelled line. Its card and
        // gate record live in that session's own history; nothing here is cached for this chat.
        const what = data.gate
          ? stewardGateLine({ gate: data.gate === 'deny' ? 'deny' : 'advise', message: String(data.message ?? '') })
          : `Steward ${data.verdict}${data.summary ? ` — ${data.summary}` : ''}`
        addMessageRef.current?.('system', `${backgroundSessionTitle(String(data.slotId))}: ${what}`, undefined, 'chat')
      } else if (data.type === 'steward_verdict' && data.verdict) {
        // Steward verdict card (#221): persisted by the agent, rebuilt on reload by buildPriorItems.
        const { type: _type, ...verdict } = data
        setMessages(prev => [...prev, {
          id: `steward-${Date.now()}-${Math.random()}`,
          role: 'system' as const,
          content: `Steward: ${verdict.verdict}`,
          timestamp: new Date(verdict.at || Date.now()),
          category: 'chat' as const,
          steward: verdict as StewardVerdict,
        }])
      } else if (data.type === 'agent_result' && data.agent && typeof data.result === 'string') {
        // A named sub-agent finished (#212): persisted by the agent, rebuilt on reload by buildPriorItems.
        const at = typeof data.at === 'string' ? data.at : new Date().toISOString()
        setMessages(prev => [...prev, agentResultRow(`agent-result-${Date.now()}-${Math.random()}`, {
          agent: String(data.agent), ...(data.role ? { role: String(data.role) } : {}), result: data.result, at, ...(data.checkedBy ? { checkedBy: String(data.checkedBy) } : {}),
        })])
      } else if (data.type === 'steward_gate') {
        // The steward sign-off gate advised on or refused a commit / push / PR. Persisted by the agent (#254).
        const gate: StewardGateRecord = { gate: data.decision === 'deny' ? 'deny' : 'advise', message: String(data.message ?? ''), at: new Date().toISOString() }
        setMessages(prev => [...prev, stewardGateRow(`steward-gate-${Date.now()}-${Math.random()}`, gate)])
      } else if (data.type === 'tool_blocked') {
        // A refused tool call in this session (a background slot's carry slotId). The
        // one-time history reminder is a nudge, not a refusal, so it gets no line.
        if (!data.slotId && data.kind !== 'reminder') {
          const who = data.agent && data.agent !== 'main' ? `${data.agent}${data.role ? ` (${data.role})` : ''}` : 'Osborn'
          addMessageRef.current?.('system', `${who} was not allowed to use ${data.name ?? 'a tool'}${data.path ? ` on ${data.path}` : ''}: ${data.reason ?? ''}`, undefined, 'chat')
        }
      } else if (data.type === 'prior_messages') {
        // Fallback path: prior session messages pushed by the agent over the data
        // channel after connect. The PRIMARY path is the mount-time HTTP fetch of
        // /session-messages (parallel with the LiveKit handshake); the prior- id
        // guard dedupes whichever arrives second.
        if (Array.isArray(data.messages) && data.messages.length > 0) {
          console.log(`💬 prior_messages received: ${data.messages.length} messages (+${Array.isArray(data.compactions) ? data.compactions.length : 0} compaction markers)`)
          const priorItems = buildPriorItems(data.sessionId ?? 'x', data.messages, Array.isArray(data.compactions) ? data.compactions : undefined, data.steward)
          setMessages(prev => {
            // Don't double-inject: skip if an authoritative replay already painted.
            if (prev.some(m => m.id.startsWith('prior-') && !m.fromCache)) return prev
            // Replace the optimistic cache rows (#136) the replay holds; they were
            // painted for the session asked for, so none survive a different one.
            const sameSession = !data.sessionId || data.sessionId === preSelectedSessionId
            return reconcileReplay(priorItems, sameSession ? prev : prev.filter(m => !m.fromCache))
          })
        }
      } else if (data.type === 'checkpoint_captured' && typeof data.checkpointId === 'string' && typeof data.text === 'string') {
        setPromptCheckpoints(prev => [...prev.filter(c => c.id !== data.checkpointId && c.id !== data.evicted), { id: data.checkpointId, text: data.text, clipped: data.clipped === true }])
      } else if (data.type === 'rewind_files_preview_result') {
        setFileRestore(prev => (prev && prev.checkpointId === data.checkpointId ? { ...prev, phase: data.canRewind ? 'confirm' : 'error', files: data.filesChanged || [], insertions: data.insertions, deletions: data.deletions, error: data.canRewind ? undefined : (data.error || 'Nothing can be restored to this moment.') } : prev))
      } else if (data.type === 'rewind_files_result') {
        setFileRestore(prev => (prev && prev.checkpointId === data.checkpointId ? { ...prev, phase: data.ok ? 'done' : 'error', skipped: data.ok ? Number(data.skippedLinks) || 0 : undefined, error: data.ok ? undefined : data.error } : prev))
      } else if (data.type === 'checkpoint_captured' || data.type === 'tts_chunks') {
        // Informational only — no UI action needed
      } else {
        console.log('❓ Unknown message type:', data.type)
      }
    } catch (e) {
      console.error('❌ Failed to parse data message:', e)
    }
  }, [preSelectedSessionId, sendToAgent])

  // Subscribe to data channel with callback - this fires for EVERY message
  useDataChannel('osborn-updates', handleDataMessage)
  // The call outlived the chat page (#831): what the agent sent once while it was away (modes, an unanswered approval).
  useEffect(() => {
    for (const m of heldReplay(held.current)) handleDataMessage({ payload: new TextEncoder().encode(JSON.stringify(m)) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Poll process list via data channel every 4s when the Machine tab is active.
  // Sends list_processes; agent replies with process_list on osborn-updates.
  // Stops automatically when machineTabActive is false (tab not open).
  useEffect(() => {
    if (!machineTabActive) return
    const enc = new TextEncoder()
    const request = () => {
      sendToAgent(enc.encode(JSON.stringify({ type: 'list_processes' })), { reliable: true })
    }
    request()
    const id = setInterval(request, 4_000)
    return () => clearInterval(id)
  }, [machineTabActive, sendToAgent])

  // Always-on lightweight process poll — feeds the Machine chip badge on the tab
  // switcher even when the Machine tab is not active. 12s interval so we don't
  // spam; the existing process_list handler already routes replies into machineData.
  // Only runs when the Machine tab is NOT active (that poll covers it at 4s already).
  useEffect(() => {
    if (machineTabActive) return  // let the faster tab-active poll handle it
    const enc = new TextEncoder()
    const request = () => {
      try {
        sendToAgent(enc.encode(JSON.stringify({ type: 'list_processes' })), { reliable: true })
      } catch { /* room may not be connected yet — ignore */ }
    }
    // Fire once immediately so the chip populates right away on connect
    request()
    const id = setInterval(request, 12_000)
    return () => clearInterval(id)
  }, [machineTabActive, sendToAgent])

  // Session management handlers
  const handleLoadSessions = useCallback(() => {
    setIsLoadingSessions(true)
    const encoder = new TextEncoder()
    const payload = encoder.encode(JSON.stringify({
      type: 'list_sessions',
    }))
    sendToAgent(payload, { reliable: true })
  }, [sendToAgent])

  // Refresh the slot list AND the session list whenever the panel opens, so the
  // picker shows current, titled sessions.
  const openInstancesPanel = useCallback(() => {
    setShowInstancesPanel(true)
    sendToAgent(new TextEncoder().encode(JSON.stringify({ type: 'list_slots' })), { reliable: true })
    handleLoadSessions()
  }, [sendToAgent, handleLoadSessions])

  // INITIAL resume-on-connect only (the `showResumePrompt` gate).
  // This sends `resume_session`, which merely STORES the target id for
  // the connect/`session_selected` flow to apply — it does NOT tear down a live
  // session, so it must never be used to switch an already-running session.
  const handleResumeSession = useCallback((sessionId: string) => {
    const encoder = new TextEncoder()
    const payload = encoder.encode(JSON.stringify({
      type: 'resume_session',
      sessionId,
    }))
    sendToAgent(payload, { reliable: true })
    dispatchResumeChip({ type: 'start', label: resumeChipLabel(sessionId), now: Date.now() })
  }, [sendToAgent])

  // MID-SESSION switch of an already-live session (Rooms rail,
  // Switch now). The agent switches in place: when the current session is idle it
  // closes it and rebuilds on the target, then emits `session_switched`; when it
  // is busy it finishes the current step first (`session_switch_pending`, with
  // Switch now / Cancel). `session_switched` — not a bare ack — is the real
  // confirmation, and it (plus failure) clears the resume chip.
  // `cwd` is the session's routing cwd (session list `cwd`) so the agent finds a
  // session in another project; `force` = "Switch now" (ends the busy session's
  // current step instead of waiting for it). currentSessionId is NOT set here —
  // only session_switched sets it.
  const handleSwitchSession = useCallback((sessionId: string, cwd?: string, force?: boolean) => {
    const encoder = new TextEncoder()
    const payload = encoder.encode(JSON.stringify({
      type: 'switch_session',
      sessionId,
      ...(cwd ? { workingDirectory: cwd } : {}),
      ...(force ? { force: true } : {}),
    }))
    sendToAgent(payload, { reliable: true })
    dispatchResumeChip({ type: 'start', label: resumeChipLabel(sessionId), now: Date.now() })
  }, [sendToAgent])
  // File restore to a chat moment (#779): preview first, restore only on an explicit confirm.
  const [promptCheckpoints, setPromptCheckpoints] = useState<PromptCheckpoint[]>([])
  const [fileRestore, setFileRestore] = useState<FileRestoreState | null>(null)
  const handleRestoreStep = useCallback((step: 'preview' | 'confirm' | 'close', checkpointId: string) => {
    if (step === 'close') { setFileRestore(null); return }
    setFileRestore({ checkpointId, phase: step === 'preview' ? 'previewing' : 'restoring' })
    sendToAgent(new TextEncoder().encode(JSON.stringify({ type: step === 'preview' ? 'rewind_files_preview' : 'rewind_files_confirm', checkpointId })), { reliable: true })
  }, [sendToAgent])
  const handleCancelSwitch = useCallback(() => {
    sendToAgent(new TextEncoder().encode(JSON.stringify({ type: 'cancel_session_switch' })), { reliable: true })
  }, [sendToAgent])

  // ── Rooms (§14 first cut) ────────────────────────────────────────────────
  // Switch the foreground room by SWITCHING to that session over the SAME live
  // connection — the single-session voice flow is untouched; the agent finishes
  // the current step first if busy, rebuilds against the target, and replays that
  // room's durable state (`session_switched`). The room's cwd rides along so
  // sessions from other projects resolve.
  const handleSwitchRoom = useCallback((room: Room) => {
    if (!room?.id) return
    handleSwitchSession(room.id, room.cwd)
  }, [handleSwitchSession])
  // Reload the sessions + slots that feed the rooms rail.
  const handleRefreshRooms = useCallback(() => {
    handleLoadSessions()
    try {
      const enc = new TextEncoder()
      sendToAgent(enc.encode(JSON.stringify({ type: 'list_slots' })), { reliable: true })
    } catch { /* channel not ready */ }
  }, [handleLoadSessions, sendToAgent])
  // Start a brand-new room (a fresh conversation on this machine). First cut:
  // a plain /chat navigation so the single-session connect flow starts clean.
  const handleNewRoom = useCallback(() => {
    try { window.location.assign('/chat') } catch { /* no-op */ }
  }, [])

  // Rehydrate the Files explorer from Supabase Storage (the DURABLE copy) for a
  // given session. The agent's `session_artifacts` message only reflects its
  // local disk, which is empty/partial on a fresh cloud machine after resume —
  // so historic files (uploaded to the bucket) vanished from the explorer. This
  // fetch makes the bucket authoritative: every file the user has for this
  // session reappears with a working URL, and any file the agent also listed
  // locally gets the bucket URL grafted on (no duplicates).
  const loadSessionFiles = useCallback(async (sessionId: string) => {
    if (!sessionId) return
    try {
      const res = await fetch(`/api/session-files?sessionId=${encodeURIComponent(sessionId)}`)
      if (!res.ok) return
      const json = await res.json()
      // Exclude internal _-prefixed files (e.g. _favorites.json) — these are
      // implementation artifacts, not user-visible documents.
      const bucketFiles = (Array.isArray(json?.files) ? json.files : []).filter(
        (f: { fileName: string }) => !f.fileName.startsWith('_')
      )
      if (bucketFiles.length === 0) return
      console.log(`📁 Supabase session files for ${sessionId.substring(0, 8)}:`, bucketFiles.length)

      setGeneratedFiles((prev) => {
        const next = [...prev]
        for (const bf of bucketFiles) {
          const idx = next.findIndex((f) => f.fileName === bf.fileName)
          if (idx >= 0) {
            // Bucket is authoritative for location — graft the durable URL on.
            next[idx] = { ...next[idx], url: next[idx].url || bf.url }
          } else {
            next.push({
              filePath: bf.storagePath,
              fileName: bf.fileName,
              url: bf.url,
              type: (bf.type as GeneratedFile['type']) || 'other',
              source: 'research',
              updatedAt: bf.updatedAt ? new Date(bf.updatedAt) : new Date(),
              isImage: !!bf.isImage,
              mimeType: bf.isImage ? `image/${bf.fileName.split('.').pop()?.toLowerCase()}` : undefined,
            })
          }
        }
        return next
      })

      setSelectedFilePath((cur) => cur ?? bucketFiles[0]?.storagePath ?? null)
    } catch (err) {
      console.warn('[session-files] load failed:', err)
    }
  }, [])

  // Whenever we settle on a concrete session id (resume, switch, or a freshly
  // started session), pull that session's durable file list from Supabase.
  useEffect(() => {
    if (currentSessionId) loadSessionFiles(currentSessionId)
  }, [currentSessionId, loadSessionFiles])

  // Compress image to fit within data channel limits
  const compressImage = async (file: File, maxSize: number = 40000): Promise<string> => {
    return new Promise((resolve) => {
      const img = new Image()
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')!

      img.onload = () => {
        // Start with original size, reduce until under maxSize
        let quality = 0.8
        let scale = 1
        const maxDimension = 800 // Max width/height

        // Scale down if too large
        if (img.width > maxDimension || img.height > maxDimension) {
          scale = maxDimension / Math.max(img.width, img.height)
        }

        canvas.width = img.width * scale
        canvas.height = img.height * scale
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)

        // Try to get under maxSize by reducing quality
        let base64 = canvas.toDataURL('image/jpeg', quality)
        while (base64.length > maxSize && quality > 0.1) {
          quality -= 0.1
          base64 = canvas.toDataURL('image/jpeg', quality)
        }

        // If still too large, scale down more
        while (base64.length > maxSize && scale > 0.2) {
          scale -= 0.1
          canvas.width = img.width * scale
          canvas.height = img.height * scale
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
          base64 = canvas.toDataURL('image/jpeg', 0.6)
        }

        URL.revokeObjectURL(img.src)
        resolve(base64)
      }

      img.src = URL.createObjectURL(file)
    })
  }

  const handleSendText = useCallback(async (text: string, files?: AttachedFile[]) => {
    // Issue #114: drop an accidental rapid double-send of the same text before
    // anything happens — no second optimistic bubble, no second payload, so the
    // duplicate can never strand a bubble that never gets a reply. A deliberate
    // repeat seconds later is outside the short window and still goes through.
    if (isRapidDoubleSend(pendingTypedRef.current, text, Date.now())) {
      console.log('⏭️ Rapid double-send deduped (same text within window)')
      return
    }

    let content = text
    const fileData: { name: string; type: string; content: string; url?: string }[] = []

    if (files && files.length > 0) {
      for (const af of files) {
        const isText = af.type === 'file'
        if (isVideoFile(af.file) && !af.uploadedUrl) {
          addMessageRef.current?.('system', `${af.file.name} was not sent: the video did not upload${af.uploadError ? ` (${af.uploadError})` : ''}.`)
          continue
        }

        // Use uploaded URL if available (Supabase), otherwise fall back to base64/text
        if (af.uploadedUrl) {
          fileData.push({
            name: af.file.name,
            type: af.type,
            content: '',  // Empty content since we have URL
            url: af.uploadedUrl,
          })
          content += `\n\n[${af.type === 'image' ? 'Image' : 'File'}: ${af.file.name}](${af.uploadedUrl})`
          console.log(`📤 Using uploaded URL: ${af.uploadedUrl}`)
        } else if (isText) {
          const textContent = await af.file.text()
          const truncatedContent = textContent.length > 10000
            ? textContent.substring(0, 10000) + '\n...[truncated]'
            : textContent
          fileData.push({ name: af.file.name, type: 'text', content: truncatedContent })
          content += `\n\n[File: ${af.file.name}]\n${truncatedContent.substring(0, 2000)}${truncatedContent.length > 2000 ? '...(truncated)' : ''}`
        } else {
          // Compress image if no URL available
          const base64 = await compressImage(af.file, 40000)
          fileData.push({ name: af.file.name, type: 'image', content: base64 })
          content += `\n\n[Image attached: ${af.file.name}]`
          console.log(`📷 Compressed image to ${base64.length} bytes`)
        }
      }
      for (const af of files) if (af.preview) URL.revokeObjectURL(af.preview)
      setAttachedFiles([])
    }

    // Bug d9bb78b2: one id per typed send; the agent returns it on the
    // user_transcript echo so the optimistic bubble is never doubled.
    const clientMsgId = newClientMsgId()
    pendingTypedRef.current = rememberTyped(pendingTypedRef.current, { clientMsgId, text, now: Date.now() })
    addMessageRef.current?.('user', content, undefined, undefined, undefined, { clientMsgId })

    // Build payload — prepend a compact local-time tag so the agent is always
    // clock-aware. The tag is NOT added to the local chat bubble (addMessageRef
    // above uses `content`, which is the raw user text + any file descriptions).
    const payloadObj = {
      type: 'user_text',
      content: addTimeTag() + text,
      files: fileData.length > 0 ? fileData : undefined,
      clientMsgId,
    }
    const payloadStr = JSON.stringify(payloadObj)

    // Send via data channel
    if (payloadStr.length > 60000) {
      console.warn(`⚠️ Payload too large (${payloadStr.length} bytes)`)
      if (isSupabaseConfigured()) {
        // Upload large text/payload to Supabase and send URL instead
        try {
          const blob = new Blob([text], { type: 'text/plain' })
          const uploadFile_ = new File([blob], `paste-${Date.now()}.txt`, { type: 'text/plain' })
          const result = await uploadFile(uploadFile_, 'files')
          if (result.success && result.url) {
            const uploadedPayload = JSON.stringify({
              type: 'user_text',
              content: addTimeTag() + text.substring(0, 200) + (text.length > 200 ? '...[full content in attached file]' : ''),
              files: [{ name: uploadFile_.name, type: 'text', content: '', url: result.url }],
              clientMsgId,
            })
            const encoder = new TextEncoder()
            sendUserText?.(text, encoder.encode(uploadedPayload))
            addMessageRef.current?.('system', `Large message uploaded (${(text.length / 1024).toFixed(1)} KB)`)
            return
          }
        } catch (err) {
          console.error('Failed to upload large text to Supabase:', err)
        }
      }
      // Fallback: truncate with clear error
      addMessageRef.current?.('system', `Message too large for data channel (${(payloadStr.length / 1024).toFixed(0)} KB). Configure Supabase Storage to enable large messages.`)
      const truncated = addTimeTag() + text.substring(0, 50000) + '\n...[truncated — message exceeded size limit]'
      const smallPayload = JSON.stringify({ type: 'user_text', content: truncated, clientMsgId })
      const encoder = new TextEncoder()
      sendUserText?.(text, encoder.encode(smallPayload))
    } else {
      const encoder = new TextEncoder()
      sendUserText?.(text, encoder.encode(payloadStr))
    }
  }, [sendUserText])

  const [likedMessageIds, setLikedMessageIds] = useState<Set<string>>(new Set())

  const handleCopyMessage = useCallback((msg: ChatMessage) => {
    const text = msg.role === 'user'
      ? (userBubbleText(msg.content) ?? msg.content)
      : msg.content
    navigator.clipboard.writeText(text).catch(() => {})
  }, [])

  const handleLikeMessage = useCallback((msg: ChatMessage) => {
    setLikedMessageIds(prev => {
      const next = new Set(prev)
      if (next.has(msg.id)) { next.delete(msg.id) } else { next.add(msg.id) }
      return next
    })
    const preview = msg.content.replace(/\s+/g, ' ').trim().substring(0, 60)
    handleSendText(`[liked] "${preview}${msg.content.length > 60 ? '...' : ''}"`)
  }, [handleSendText])

  const handleIgnoreMessage = useCallback((msg: ChatMessage) => {
    setMessages(prev => prev.filter(m => m.id !== msg.id))
    if (msg.role === 'user') {
      const preview = msg.content.replace(/\s+/g, ' ').trim().substring(0, 60)
      handleSendText(`[ignored: disregard my previous message "${preview}${msg.content.length > 60 ? '...' : ''}"]`)
    }
  }, [handleSendText])

  const handleReplayMessage = useCallback((msg: ChatMessage) => {
    const encoder = new TextEncoder()
    const payload = encoder.encode(JSON.stringify({
      type: 'replay_message',
      messageId: msg.messageId,
      content: msg.content,
    }))
    sendToAgent(payload, { reliable: true })
  }, [sendToAgent])

  // Welcome-back injection: if the user returns after a gap of more than 15
  // minutes since their last message, inject a one-time context note over the
  // proven user_text channel so the agent greets them with gap awareness.
  // Only fires when resuming a real prior session (skip fresh starts).
  const WELCOME_BACK_THRESHOLD_MS = 15 * 60 * 1000
  const injectWelcomeBack = useCallback((sessionTimestamp: string | undefined) => {
    if (!sessionTimestamp) return
    const lastTime = new Date(sessionTimestamp)
    if (isNaN(lastTime.getTime())) return
    const now = new Date()
    const elapsedMs = now.getTime() - lastTime.getTime()
    if (elapsedMs < WELCOME_BACK_THRESHOLD_MS) return

    const elapsed = formatElapsed(elapsedMs)
    const lastStr = lastTime.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    const nowStr = now.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    const note = `[welcome-back] The user just returned after ${elapsed} away (last message ${lastStr}). Current time is ${nowStr}. Greet them naturally with awareness of the gap.`
    const encoder = new TextEncoder()
    const payload = encoder.encode(JSON.stringify({ type: 'user_text', content: note }))
    sendToAgent(payload, { reliable: true })
  }, [sendToAgent])

  const handleCircleBack = useCallback((noteText: string) => {
    handleSendText(noteText)
  }, [handleSendText])

  const handleLike = useCallback((noteText: string) => {
    handleSendText(noteText)
  }, [handleSendText])

  const handleDislike = useCallback((noteText: string) => {
    handleSendText(noteText)
  }, [handleSendText])

  // Bug d9bb78b2 / UI#21: a favorite is a UI action, not something the user
  // said. favorite_changed (agent PR #18) queues it as hidden context for the
  // next real turn: no '[favorited]' user_text, no bubble, no reply. Sent on
  // un-star too (favorited: false).
  const handleFavoriteNote = useCallback((file: { filePath: string; fileName: string }, favorited: boolean) => {
    sendJson({ type: 'favorite_changed', filePath: file.filePath, fileName: file.fileName, favorited })
  }, [sendJson])

  // SEED PROMPT — auto-send a ?prompt= starter ONCE on a FRESH session (no
  // preSelectedSessionId) as soon as the agent is connected. This is the whole
  // "Talk about it" / seeded-chat mechanism: no new API, no new route — the
  // same /chat flow + the existing send path, just pre-filled.
  const localSeedSent = useRef(false)
  const seedSentRef = seedSent ?? localSeedSent
  useEffect(() => {
    if (seedSentRef.current) return
    if (!seedPrompt || preSelectedSessionId) return
    if (!agentConnected) return
    seedSentRef.current = true
    handleSendText(seedPrompt)
    // Clear the stashed seed so a page refresh doesn't re-send it.
    try { sessionStorage.removeItem('voice-native-seed') } catch {}
  }, [agentConnected, seedPrompt, preSelectedSessionId, handleSendText, seedSentRef])

  // Wraps toggleFavorite so the agent learns about the change (on AND off).
  // Nothing is sent when the server write rolled the star back.
  const handleToggleFavoriteWithNote = useCallback(async (file: GeneratedFile) => {
    const before = favoriteFilesRef.current.some((f) => f.filePath === file.filePath)
    await toggleFavorite(file)
    const after = favoriteFilesRef.current.some((f) => f.filePath === file.filePath)
    if (after !== before) handleFavoriteNote(file, after)
  }, [toggleFavorite, handleFavoriteNote])

  // Bug 55033541: the two ways out for a favorite whose copy is gone.
  const removeFavorite = useCallback((file: GeneratedFile) => {
    if (favoriteFilesRef.current.some((f) => f.filePath === file.filePath)) void handleToggleFavoriteWithNote(file)
  }, [handleToggleFavoriteWithNote])
  const regenerateFile = useCallback((file: GeneratedFile) => {
    handleSendText(regeneratePrompt(file))
  }, [handleSendText])

  // The picker asks the agent to change its saved mode (#364). Nothing changes
  // here until the agent's approval_mode echo, so the picker never shows a mode
  // the agent did not apply (a refused request echoes the current one).
  const setApprovalMode = useCallback((mode: ApprovalMode) => {
    sendToAgent(new TextEncoder().encode(JSON.stringify({ type: 'set_approval_mode', mode })), { reliable: true })
  }, [sendToAgent])
  // Same for the privacy chip (#688): it shows only what the agent echoes in project_mode.
  const setProjectMode = useCallback((mode: ProjectMode) => {
    sendToAgent(new TextEncoder().encode(JSON.stringify({ type: 'set_project_mode', mode })), { reliable: true })
  }, [sendToAgent])

  // The streamer asks (#575): the recent things they said go with the topic; the agent keeps no talk.
  const askSuggestIssues = useCallback((topic: string) => {
    setAttentionBusy(true)
    if (attentionTimerRef.current) clearTimeout(attentionTimerRef.current)
    const id = ++attentionReqRef.current
    sendToAgent(new TextEncoder().encode(JSON.stringify({ type: 'attention_suggest', id, topic, text: recentTalk(messagesRef.current) })), { reliable: true })
    attentionTimerRef.current = setTimeout(() => {  // an older agent never answers
      setAttentionBusy(false)
      setAttentionCards({ ok: false, author: [], review: [], notes: ['No answer from the agent.'] })
    }, 90000)  // a cache-cold match makes several GitHub calls, up to 15 s each
  }, [sendToAgent])

  const handlePermissionResponse = useCallback((response: 'allow' | 'deny' | 'always_allow') => {
    const toolName = pendingPermission?.toolName || 'tool'
    setPendingPermission(null)
    held.current.permission = null
    addMessageRef.current?.('system', `Permission ${response}: ${toolName}`)

    // The agent settles only the request this card showed (requestId), never a newer one.
    const encoder = new TextEncoder()
    const payload = encoder.encode(JSON.stringify({
      type: 'permission_response',
      response,
      requestId: pendingPermission?.requestId,
    }))
    sendToAgent(payload, { reliable: true })
  }, [sendToAgent, pendingPermission])

  // Spawn a second Claude instance (background slot). With no args the agent auto-picks the
  // most-recent non-focused session; passing sessionId (+ its cwd as workingDir) targets a
  // specific one chosen from the picker — the session's cwd MUST be forwarded so --resume
  // resolves the on-disk location.
  const handleSpawnInstance = useCallback((sessionId?: string, workingDir?: string) => {
    if (spawnPending) return
    setSpawnPending(true)
    setSpawnError(null)
    const encoder = new TextEncoder()
    const payload = encoder.encode(JSON.stringify({
      type: 'spawn_background_session',
      ...(sessionId ? { sessionId } : {}),
      ...(workingDir ? { workingDir } : {}),
    }))
    sendToAgent(payload, { reliable: true })
  }, [sendToAgent, spawnPending])

  // Safety net: if a spawn never reports ready/error (e.g. the background cold-start
  // stalls before system/init under event-loop pressure), clear the stuck "Spawning…"
  // after a bounded wait so the panel doesn't hang forever. background_session_ready /
  // background_session_error flip spawnPending=false first, tearing this timer down.
  useEffect(() => {
    if (!spawnPending) return
    const t = setTimeout(() => {
      setSpawnPending(false)
      setSpawnError('Spawn timed out — the instance didn’t come online. Try again.')
    }, 45000)
    return () => clearTimeout(t)
  }, [spawnPending])

  // Dispatch an instruction to a background session (Pattern #2 P1 — tag & continue).
  // Fire-and-forget: the agent acks with background_dispatched, then later
  // background_update when the background session finishes.
  const handleDispatchBackground = useCallback((targetSessionId: string, instruction: string) => {
    const encoder = new TextEncoder()
    sendToAgent(encoder.encode(JSON.stringify({ type: 'dispatch_background', targetSessionId, instruction })), { reliable: true })
  }, [sendToAgent])

  // Close/stop a background instance. Optimistically drop the row; the agent's
  // slots_list refresh (after it kills the subprocess) is authoritative.
  const handleStopInstance = useCallback((sessionId: string) => {
    const encoder = new TextEncoder()
    sendToAgent(encoder.encode(JSON.stringify({ type: 'stop_background_session', sessionId })), { reliable: true })
    setSlots(prev => prev.filter(s => s.id !== sessionId))
  }, [sendToAgent])

  // Meeting (Recall.ai) handlers
  const handleJoinMeeting = useCallback((meetingUrl: string) => {
    // Cast the meeting CANVAS as the bot's camera+mic (Recall output_media) —
    // /meeting-canvas subscribes to the agent's /canvas-stream and becomes the
    // bot's face (visuals) + voice. Passing castUrl explicitly overrides any
    // stale OSBORN_MEETING_CAST_URL env on the agent (which otherwise points the
    // cast at the bare homepage). agentUrl is the agent's public URL the canvas
    // needs for its SSE subscription.
    const castUrl = agentUrl
      ? `${window.location.origin}/meeting-canvas?agent=${encodeURIComponent(agentUrl)}`
      : undefined
    const encoder = new TextEncoder()
    const payload = encoder.encode(JSON.stringify({
      type: 'join_meeting',
      url: meetingUrl,
      webhookBase: agentUrl,
      ...(castUrl ? { castUrl } : {}),
    }))
    sendToAgent(payload, { reliable: true })
  }, [sendToAgent, agentUrl])

  const handleLeaveMeeting = useCallback(() => {
    if (!meetingBotId) return
    const encoder = new TextEncoder()
    const payload = encoder.encode(JSON.stringify({
      type: 'leave_meeting',
      botId: meetingBotId,
    }))
    sendToAgent(payload, { reliable: true })
  }, [sendToAgent, meetingBotId])

  // Dismiss the meeting-error banner and return the Join entry to its idle
  // state. The error message itself carries the actionable Recall region hint
  // (agent fail-loud fix), so it stays until the user dismisses it or starts a
  // new join — it is not auto-hidden.
  const handleDismissMeetingError = useCallback(() => {
    setMeetingStatus('idle')
    setMeetingError(null)
  }, [])

  const handleOpenEditor = useCallback(() => {
    if (ideStatus === 'ready' && ideUrl) {
      window.open(ideUrl, '_blank')
      return
    }
    if (ideStatus === 'starting') return
    setIdeStatus('starting')
    setIdeError(null)
    const encoder = new TextEncoder()
    const payload = encoder.encode(JSON.stringify({ type: 'start_ide' }))
    sendToAgent(payload, { reliable: true })
  }, [sendToAgent, ideStatus, ideUrl])

  const handleEditorStop = useCallback(() => {
    const encoder = new TextEncoder()
    sendToAgent(encoder.encode(JSON.stringify({ type: 'stop_ide' })), { reliable: true })
  }, [sendToAgent])

  const handleEditorRestart = useCallback(() => {
    const encoder = new TextEncoder()
    sendToAgent(encoder.encode(JSON.stringify({ type: 'stop_ide' })), { reliable: true })
    setTimeout(() => {
      setIdeStatus('starting')
      setIdeError(null)
      sendToAgent(encoder.encode(JSON.stringify({ type: 'start_ide' })), { reliable: true })
    }, 500)
  }, [sendToAgent])

  // Add a new skill
  // ── Per-user named agents (DB-backed) ──
  // The user's own agents and forks live in Supabase user_agents; whenever they
  // change (or the agent [re]connects), the enabled ones go out via set_agents.
  // The agent adds them beside the locked core agents and replies
  // agents_status. Guests → nothing sent. Edits apply at the NEXT session.
  const { rows: userAgentRows, save: handleSaveAgent, remove: handleDeleteAgent, setEnabled: handleSetAgentEnabled } = useUserAgents()
  // Turbo mode: read from instances.turbo on mount; included in set_agents.
  // Guests / no row → false (agent defaults to real models).
  const [turboMode, setTurboMode] = useState(false)
  useEffect(() => {
    if (!isSupabaseConfigured()) return
    const sb = createSupabaseBrowser()
    sb.auth.getUser().then(({ data }) => {
      if (!data?.user) return
      sb.from('instances').select('turbo').eq('user_id', data.user.id).single().then(({ data: inst }) => {
        if (typeof inst?.turbo === 'boolean') setTurboMode(inst.turbo)
      })
    }).catch(() => {})
  }, [])
  useEffect(() => {
    if (!agentConnected || userAgentRows === null) return
    const encoder = new TextEncoder()
    const agents = userAgentRows.filter((r) => r.enabled).map(({ name, description, prompt, model, tools, forked_from, role }) => ({ name, description, prompt, model, tools, forked_from, role }))
    sendToAgent(encoder.encode(JSON.stringify({ type: 'set_agents', agents, turbo: turboMode })), { reliable: true })
  }, [agentConnected, userAgentRows, turboMode, sendToAgent])

  // Helper: complete the session gate (unmute mic, send session_selected to backend)
  const completeSessionGate = useCallback((sessionId: string | null) => {
    setShowResumePrompt(false)
    setSessionGateCompleted(true)
    // Unmute mic now that user has made their choice (not after a denial:
    // only the user's own Try again re-asks the browser).
    setIsMuted(false)
    if (!micDeniedRef.current) localParticipant?.setMicrophoneEnabled(true)
    // Notify backend of session choice so it can apply resume + send greeting
    const encoder = new TextEncoder()
    const payload = encoder.encode(JSON.stringify({
      type: 'session_selected',
      sessionId,
    }))
    sendToAgent(payload, { reliable: true })
  }, [localParticipant, sendToAgent])

  // Handle auto-resume prompt actions (must be before early returns to maintain hook order)
  const handleResumePromptContinue = useCallback(() => {
    if (recentSessionId) {
      handleResumeSession(recentSessionId)
      // Inject welcome-back note if user was away long enough
      const sessionInfo = sessions.find((s) => s.sessionId === recentSessionId)
      injectWelcomeBack(sessionInfo?.timestamp)
    }
    completeSessionGate(recentSessionId)
  }, [recentSessionId, sessions, handleResumeSession, injectWelcomeBack, completeSessionGate])

  const handleResumePromptStartFresh = useCallback(() => {
    completeSessionGate(null)
    addMessageRef.current?.('system', '🆕 Starting a fresh session')
  }, [completeSessionGate])

  // Panel data, provided once to every right-panel tab and the in-chat cards (L4).
  const openOutputsPreview = useCallback((filePath: string | null) => {
    setOutputsPreviewPath(filePath)
    if (filePath) setSelectedFilePath(filePath)
  }, [])
  const openFileInPanel = useCallback((filePath: string) => {
    openOutputsPreview(filePath)
    panel.openPanel('outputs')
  }, [openOutputsPreview, panel.openPanel])
  // Bug ab31e017 / #60: the tab reads "<session title> · Voice Native", or a
  // STABLE "Chat · Voice Native" until the session has a real title. The raw
  // first user message is intentionally NOT used here — it leaked truncated
  // message text into the tab title (#60). `firstUserMessage` still feeds the
  // in-app live session label (liveTitle), which is a separate surface.
  const firstUserMessage = useMemo(() => messages.find((m) => m.role === 'user' && !m.id.startsWith('prior-'))?.content ?? null, [messages])
  const docTitle = useMemo(() => {
    const sid = currentSessionId || preSelectedSessionId
    const session = sid ? sessions.find((x) => x.sessionId === sid) ?? null : null
    return chatDocumentTitle({ session })
  }, [sessions, currentSessionId, preSelectedSessionId])
  // #71: keep /chat?session= pinned to the live session — a brand-new session
  // as soon as the agent reports its id, and the new one after a switch — so a
  // reload or re-entry resumes it instead of starting fresh. replaceState: no
  // navigation, no remount (the provider captured its launch params once).
  useEffect(() => {
    if (!currentSessionId || typeof window === 'undefined') return
    const cwd = pinnedSessionCwd(currentSessionId, reportedCwd, sessions)
    // S13: record the live session (per signed-in user) so a tab that takes
    // over adopts it. Skipped until the user id is known.
    if (isController && liveUserId !== undefined) {
      try { localStorage.setItem(liveSessionKey(liveUserId), liveSessionRecord(currentSessionId, cwd, Date.now(), liveUserId)) } catch { /* storage blocked */ }
    }
    const next = chatUrlForSession(window.location.href, currentSessionId, cwd)
    if (!next) return
    try { window.history.replaceState(null, '', next) } catch { /* sandboxed iframe */ }
  }, [currentSessionId, sessions, reportedCwd, isController, liveUserId])
  // Declared first so it captures the title from before this page set one.
  useEffect(() => {
    if (typeof document === 'undefined') return
    const previous = document.title
    return () => { document.title = previous }
  }, [])
  useEffect(() => {
    if (typeof document === 'undefined') return
    document.title = docTitle
  }, [docTitle])

  const panelData = useMemo<PanelData>(() => ({
    messages,
    generatedFiles,
    slots,
    agentUrl,
    sendToAgent: sendJson,
    sessionId: currentSessionId,
    isController,
    outputs: {
      pinnedPaths: favoritePaths,
      previewPath: outputsPreviewPath,
      openPreview: openOutputsPreview,
      togglePin: (f) => { void handleToggleFavoriteWithNote(f) },
      removeFavorite,
      regenerateFile,
      pinError,
      dismissPinError: () => setPinError(null),
      retryPin,
      reloadFile,
      copyFile: handleCopyFile,
      copyAll: handleCopyAllFiles,
      copyFeedback: fileCopyFeedback,
      refresh: () => requestRelist(true),
      syncing: outputsSyncing,
      syncError: outputsSyncError,
      lastSyncedAt: outputsSyncedAt,
      joinedAt,
      seenAt: outputsSeenAt,
      unseenCount: unreadOutputs.size,
      expand: () => setIsFilesModalOpen(true),
    },
    panel: { ...panel, openFile: openFileInPanel },
  }), [messages, generatedFiles, slots, agentUrl, sendJson, currentSessionId, isController, favoritePaths, outputsPreviewPath,
    openOutputsPreview, handleToggleFavoriteWithNote, removeFavorite, regenerateFile, pinError, retryPin, reloadFile, handleCopyFile, handleCopyAllFiles,
    fileCopyFeedback, requestRelist, outputsSyncing, outputsSyncError, outputsSyncedAt, joinedAt, outputsSeenAt,
    unreadOutputs, panel, openFileInPanel])

  if (waitingMode) {
    return (
      <>
        {/* Claude Auth Modal — must render even in waiting mode for cloud deployments */}
        {claudeAuthStatus !== 'none' && claudeAuthStatus !== 'complete' && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
            <div className="bg-gray-900 border border-gray-700 rounded-xl p-6 max-w-md mx-4 shadow-2xl">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-amber-500/20 flex items-center justify-center shrink-0">
                  <span className="text-xl">🔑</span>
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-lg font-semibold text-ink">Claude Authentication</h3>
                  <p className="text-sm text-gray-400">
                    {claudeAuthStatus === 'error' ? 'Authentication failed' : 'Sign in to your Anthropic account'}
                  </p>
                </div>
                <button onClick={dismissAuthModal}
                  className="p-1.5 rounded-lg text-gray-500 hover:text-gray-300 hover:bg-gray-800 transition-all shrink-0"
                  title="Dismiss">
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              {claudeAuthStatus === 'required' && (
                <div className="flex items-center gap-2 text-gray-300 text-sm">
                  <div className="animate-spin w-4 h-4 border-2 border-gray-500 border-t-amber-400 rounded-full" />
                  <span>Preparing login...</span>
                </div>
              )}
              {(claudeAuthStatus === 'waiting' || claudeAuthStatus === 'waiting_code') && claudeAuthUrl && (
                <div className="space-y-3">
                  <p className="text-sm text-gray-300">
                    Sign in with your own Anthropic account &mdash; use this device or your phone.
                  </p>
                  <p className="text-xs text-gray-400 leading-relaxed">
                    After authorizing you&apos;ll land on a page that says
                    &ldquo;connection refused&rdquo; or similar &mdash; that&apos;s expected. The code is in
                    the browser&apos;s address bar: find <code className="text-amber-400">code=</code>&hellip; and
                    copy everything up to the next <code className="text-amber-400">&amp;</code>, then paste
                    it below.
                  </p>
                  <a
                    href={claudeAuthUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block w-full text-center px-4 py-2.5 bg-amber-600 hover:bg-amber-500 text-white font-medium rounded-lg transition-colors"
                  >
                    Sign in to Claude
                  </a>
                  <div className="mt-3">
                    <label className="block text-xs text-gray-400 mb-1">Paste authentication code:</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={claudeAuthCode}
                        onChange={(e) => setClaudeAuthCode(e.target.value)}
                        placeholder="Paste code here..."
                        className="flex-1 px-3 py-2 bg-gray-800 border border-gray-600 rounded-lg text-sm text-ink placeholder-gray-500 focus:outline-none focus:border-amber-500"
                      />
                      <button
                        onClick={() => {
                          if (claudeAuthCode.trim()) {
                            const payload = new TextEncoder().encode(JSON.stringify({ type: 'claude_auth_code', code: claudeAuthCode.trim() }))
                            sendToAgent(payload, { reliable: true })
                            setClaudeAuthCode('')
                          }
                        }}
                        disabled={!claudeAuthCode.trim()}
                        className="px-4 py-2 bg-amber-600 hover:bg-amber-500 disabled:bg-gray-700 disabled:text-gray-500 text-white text-sm font-medium rounded-lg transition-colors"
                      >
                        Submit
                      </button>
                    </div>
                  </div>
                </div>
              )}
              {claudeAuthStatus === 'waiting_code' && !claudeAuthUrl && (
                <div className="space-y-3">
                  <p className="text-sm text-gray-300">
                    Paste the authentication code from the browser:
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={claudeAuthCode}
                      onChange={(e) => setClaudeAuthCode(e.target.value)}
                      placeholder="Paste code here..."
                      autoFocus
                      className="flex-1 px-3 py-2 bg-gray-800 border border-gray-600 rounded-lg text-sm text-ink placeholder-gray-500 focus:outline-none focus:border-amber-500"
                    />
                    <button
                      onClick={() => {
                        if (claudeAuthCode.trim()) {
                          const payload = new TextEncoder().encode(JSON.stringify({ type: 'claude_auth_code', code: claudeAuthCode.trim() }))
                          sendToAgent(payload, { reliable: true })
                          setClaudeAuthCode('')
                        }
                      }}
                      disabled={!claudeAuthCode.trim()}
                      className="px-4 py-2 bg-amber-600 hover:bg-amber-500 disabled:bg-gray-700 disabled:text-gray-500 text-white text-sm font-medium rounded-lg transition-colors"
                    >
                      Submit
                    </button>
                  </div>
                </div>
              )}
              {claudeAuthStatus === 'submitting' && (
                <div className="flex items-center gap-2 text-gray-300 text-sm">
                  <div className="animate-spin w-4 h-4 border-2 border-gray-500 border-t-amber-400 rounded-full" />
                  <span>Submitting code to Claude...</span>
                </div>
              )}
              {claudeAuthStatus === 'error' && (
                <div className="space-y-3">
                  <p className="text-sm text-red-400">
                    Sign-in didn&apos;t complete. If this machine has a demo or API key configured, your
                    session continues on it — the model badge in the header shows which model is answering,
                    or <span className="font-medium">No model</span> if none can.
                  </p>
                  <button
                    onClick={dismissAuthModal}
                    className="w-full px-4 py-2 bg-gray-700 hover:bg-gray-600 text-ink text-sm rounded-lg transition-colors"
                  >
                    Dismiss
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
        <div className="w-full p-6 text-center">
          <div className="flex flex-col items-center gap-3">
            <div className="relative">
              <div className="w-3 h-3 bg-amber-500 rounded-full animate-ping absolute" />
              <div className="w-3 h-3 bg-amber-500 rounded-full" />
            </div>
            <span className="text-gray-400 text-sm">
              {claudeAuthStatus !== 'none' ? 'Authenticating Claude...' : 'Connecting to agent...'}
            </span>
          </div>
        </div>
      </>
    )
  }

  // Code editor state and machine RAM, shared by the Activity log row (sm up)
  // and the phone menu sheet, where those two chips live below sm.
  const ideState = ideStatus === 'ready' ? 'running' : ideStatus === 'starting' ? 'starting' : 'stopped'
  const machineRamPct = agentMemory?.usedPct ??
    (machineData?.memory ? Math.round((machineData.memory.usedMb / Math.max(machineData.memory.totalMb, 1)) * 100) : undefined)
  const machineProcCount = machineData?.totalCount ?? machineData?.processes.length
  // The More button's dot: an active setting inside, or running background agents
  // while their row is in the menu (a column below pane-sm).
  const moreSettingOn = (approvalMode !== null && approvalMode !== 'ask') || noiseCancelOn || (!outputsVisible && unreadOutputs.size > 0)

  return (
    <PanelDataProvider value={panelData}>
      {endChoice && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => setEndChoice(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="end-choice-title" onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-sm bg-gray-900 border border-gray-700 rounded-t-2xl sm:rounded-xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl">
            <h3 id="end-choice-title" className="text-base font-semibold text-ink">Osborn is still working</h3>
            <p className="mt-1 text-sm text-gray-400">Keep it working after you hang up? It stops after {endChoice.capMin} minutes at most{endChoice.phone ? " and pings your phone when it's done" : ''}. Reconnect to this chat to pick up; opening another chat stops it.</p>
            <div className="mt-4 flex flex-col gap-2">
              <button onClick={endKeepWorking} className="min-h-11 rounded-lg bg-amber-500/90 text-gray-950 text-sm font-semibold hover:bg-amber-500">Keep working in the background</button>
              <button onClick={() => { setEndChoice(null); onDisconnect?.() }} className="min-h-11 rounded-lg bg-red-500/90 text-white text-sm font-semibold hover:bg-red-500">Hang up</button>
              <button onClick={() => setEndChoice(null)} className="min-h-11 rounded-lg text-gray-400 text-sm hover:text-gray-200">Cancel</button>
            </div>
          </div>
        </div>
      )}
      {/* Claude Auth Modal — shown during first-time OAuth flow in cloud deployments */}
      {claudeAuthStatus !== 'none' && claudeAuthStatus !== 'complete' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="bg-gray-900 border border-gray-700 rounded-xl p-6 max-w-md mx-4 shadow-2xl">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-amber-500/20 flex items-center justify-center shrink-0">
                <span className="text-xl">🔑</span>
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-lg font-semibold text-ink">Claude Authentication</h3>
                <p className="text-sm text-gray-400">
                  {claudeAuthStatus === 'error'
                    ? 'Authentication failed'
                    : claudeAuthOptional
                      ? 'Optional. Your agent is already running on a fallback model.'
                      : 'Sign in to your Anthropic account'}
                </p>
              </div>
              <button onClick={dismissAuthModal}
                className="p-1.5 rounded-lg text-gray-500 hover:text-gray-300 hover:bg-gray-800 transition-all shrink-0"
                title="Dismiss" aria-label="Dismiss">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {claudeAuthStatus === 'required' && (
              <div className="flex items-center gap-2 text-gray-300 text-sm">
                <div className="animate-spin w-4 h-4 border-2 border-gray-500 border-t-amber-400 rounded-full" />
                <span>Preparing login...</span>
              </div>
            )}

            {claudeAuthStatus === 'waiting' && claudeAuthUrl && (
              <div className="space-y-3">
                <p className="text-sm text-gray-300">
                  Click below to sign in, then paste the authentication code you receive.
                </p>
                <a
                  href={claudeAuthUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block w-full text-center px-4 py-2.5 bg-amber-600 hover:bg-amber-500 text-white font-medium rounded-lg transition-colors"
                >
                  Sign in to Claude
                </a>
                <div className="mt-3">
                  <label className="block text-xs text-gray-400 mb-1">Paste authentication code:</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={claudeAuthCode}
                      onChange={(e) => setClaudeAuthCode(e.target.value)}
                      placeholder="Paste code here..."
                      autoFocus
                      className="flex-1 px-3 py-2 bg-gray-800 border border-gray-600 rounded-lg text-sm text-ink placeholder-gray-500 focus:outline-none focus:border-amber-500"
                    />
                    <button
                      onClick={() => {
                        if (claudeAuthCode.trim()) {
                          const payload = new TextEncoder().encode(JSON.stringify({ type: 'claude_auth_code', code: claudeAuthCode.trim() }))
                          sendToAgent(payload, { reliable: true })
                          setClaudeAuthCode('')
                        }
                      }}
                      disabled={!claudeAuthCode.trim()}
                      className="px-4 py-2 bg-amber-600 hover:bg-amber-500 disabled:bg-gray-700 disabled:text-gray-500 text-white text-sm font-medium rounded-lg transition-colors"
                    >
                      Submit
                    </button>
                  </div>
                </div>
              </div>
            )}

            {claudeAuthStatus === 'waiting_code' && (
              <div className="space-y-3">
                <p className="text-sm text-gray-300">
                  Paste the authentication code from the browser:
                </p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={claudeAuthCode}
                    onChange={(e) => setClaudeAuthCode(e.target.value)}
                    placeholder="Paste code here..."
                    autoFocus
                    className="flex-1 px-3 py-2 bg-gray-800 border border-gray-600 rounded-lg text-sm text-ink placeholder-gray-500 focus:outline-none focus:border-amber-500"
                  />
                  <button
                    onClick={() => {
                      if (claudeAuthCode.trim()) {
                        const payload = new TextEncoder().encode(JSON.stringify({ type: 'claude_auth_code', code: claudeAuthCode.trim() }))
                        sendToAgent(payload, { reliable: true })
                        setClaudeAuthCode('')
                      }
                    }}
                    disabled={!claudeAuthCode.trim()}
                    className="px-4 py-2 bg-amber-600 hover:bg-amber-500 disabled:bg-gray-700 disabled:text-gray-500 text-white text-sm font-medium rounded-lg transition-colors"
                  >
                    Submit
                  </button>
                </div>
              </div>
            )}

            {claudeAuthStatus === 'submitting' && (
              <div className="flex items-center gap-2 text-gray-300 text-sm">
                <div className="animate-spin w-4 h-4 border-2 border-gray-500 border-t-amber-400 rounded-full" />
                <span>Submitting code to Claude...</span>
              </div>
            )}

            {claudeAuthStatus === 'error' && (
              <p className="text-sm text-red-400">
                Sign-in didn&apos;t complete (check the agent logs for details). If this machine has a demo
                or API key configured, your session continues on it — the model badge in the header shows
                which model is answering, or <span className="font-medium">No model</span> if none can.
              </p>
            )}
            {/* #144: a labelled way out, not only the icon. Styled like the
                end-call sheet's Cancel. */}
            <div className="mt-4 flex flex-col gap-1">
              {claudeAuthOptional && (
                <p className="text-xs text-gray-500">Sign in to Claude to upgrade the model. You can do it later from the banner.</p>
              )}
              <button onClick={dismissAuthModal} className="min-h-11 rounded-lg text-gray-400 text-sm hover:text-gray-200">
                {claudeAuthOptional ? 'Not now' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Persistent Anthropic sign-in gate (issue #53/#78) now renders IN NORMAL
          FLOW at the top of the chat column (see below) — the old fixed /
          top-0 / high-z-index version covered the Rooms header controls and hid
          the live status line (bug #79), the same way the sound banner did
          before #68. In-flow, it reserves space and pushes the header down. */}

      {/* P1.6 — iOS autoplay unlock bar moved into the chat column (bug #61) so
          it no longer sits fixed over the header and blocks its buttons. See
          the in-flow banner at the top of the chat column below. */}

      {/* Tool-permission approval is no longer a blocking full-screen modal —
          it renders as an inline ApprovalCard inside the transcript (ChatPanel
          below), so the agent pauses one task, not the whole UI. */}

      {/* Session browser modal - shows list of previous sessions */}
      {showResumePrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="bg-gray-900 border border-gray-700 rounded-xl p-6 max-w-md mx-4 shadow-2xl max-h-[80vh] flex flex-col">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-amber-500/20 flex items-center justify-center">
                <span className="text-xl">📂</span>
              </div>
              <div>
                <h3 className="text-lg font-semibold text-ink">Previous Sessions</h3>
                <p className="text-sm text-gray-400">Continue or start fresh</p>
              </div>
            </div>

            {/* Session list with date grouping */}
            {isLoadingSessions ? (
              <div className="flex items-center justify-center py-8 text-gray-500 text-sm gap-2">
                <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                Loading sessions...
              </div>
            ) : sessions.length > 0 ? (
              <div className="flex-1 overflow-y-auto space-y-1 mb-4 max-h-96">
                {groupSessionsByDate(sessions).map((group) => (
                  <div key={group.label}>
                    <div className="sticky top-0 bg-gray-900/95 backdrop-blur-sm px-2 py-1.5 border-b border-gray-800/50">
                      <span className="text-xs font-medium text-gray-500 uppercase tracking-wide">{group.label}</span>
                    </div>
                    <div className="space-y-1 p-1">
                      {group.sessions.map((session, index) => (
                        <button
                          key={session.sessionId}
                          onClick={() => {
                            handleResumeSession(session.sessionId)
                            injectWelcomeBack(sessionActivityTime(session))
                            completeSessionGate(session.sessionId)
                          }}
                          className={`w-full text-left p-3 rounded-lg border transition-colors ${
                            group.label === 'Today' && index === 0
                              ? 'border-amber-500 bg-amber-500/10'
                              : 'border-gray-700 hover:border-gray-500'
                          }`}
                        >
                          <div className="flex justify-between items-start">
                            <span className="text-sm font-medium text-ink">
                              {timeUnderDay(sessionActivityTime(session))}
                              {group.label === 'Today' && index === 0 && <span className="ml-2 text-amber-400">(Latest)</span>}
                            </span>
                            <span className="text-xs text-gray-500">{session.messageCount} msgs</span>
                          </div>
                          <p className="text-xs text-gray-400 mt-1 truncate">{deriveSessionTitle(session)}</p>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-gray-400 text-sm mb-4">No previous sessions found.</p>
            )}

            {/* Start Fresh button */}
            <button
              onClick={handleResumePromptStartFresh}
              className="w-full py-2.5 bg-gray-700 hover:bg-gray-600 text-ink rounded-lg font-medium transition-colors flex items-center justify-center gap-2"
            >
              <span>🆕</span>
              Start Fresh
            </button>
          </div>
        </div>
      )}

      <div className="w-full h-full flex gap-3">
      {/* Persistent desktop sidebar (Phase D) + Rooms switcher (§14 first cut).
          Lists the live session, concurrently-running background slots, and
          resumable recent sessions as switchable "rooms". The vertical rail is
          desktop (xl+) only; below xl — phone AND tablet — the slim RoomsBar
          inside the chat column takes over, so the three panes never squeeze
          the conversation into a sliver (issue #118). */}
      <RoomsSidebar
        sessions={sessionsByActivity}
        slots={slots}
        currentSessionId={currentSessionId}
        onSwitchRoom={handleSwitchRoom}
        onNewRoom={handleNewRoom}
        onRefresh={handleRefreshRooms}
        disabled={!agentConnected}
        liveTitle={firstUserMessage}
        pendingId={switchPending?.sessionId ?? null}
        query={roomsQuery}
        onQueryChange={setRoomsQuery}
      />
      {/* Chat column. No xl:min-w floor: at the 1280px xl boundary the 240px
          rooms rail plus a shrink-0 aside dragged to MAX_PANEL_WIDTH_PCT (70%,
          896px) leaves ~120px here, so a 24rem floor could not be honoured and
          turned a deliberate panel resize into a horizontal page scroll that
          broke the whole row, the resize handle included. min-w-0 lets the
          column give way instead. The trade-off is explicit: past ~49% at
          exactly 1280px the conversation does get narrow, and dragging the
          panel back is the remedy. Lowering the 70% cap is NOT the fix — 70%
          is fine from 1440px up; only a pixel-aware clamp on the drag would
          serve both, and that is a bigger change than this bug needs. */}
      <div ref={chatPaneRef} data-pane={paneSize} className="flex-1 min-w-0 flex flex-col bg-gray-900 sm:rounded-xl overflow-hidden border-0 sm:border border-gray-800/50">
        {/* Persistent Anthropic sign-in gate (issue #53/#78). The agent blocks
            before creating the voice session until Claude OAuth completes, so a
            fresh account that dismisses the modal would otherwise sit on a
            silent, dead session with no explanation. This banner is the TERMINAL
            state (isAuthGateTerminal): it stops the spinner and gives a one-tap
            way back into the sign-in flow. In NORMAL FLOW at the top of the chat
            column (bug #79) so it reserves space instead of covering the header /
            hiding the status line. */}
        {isAuthGateTerminal(claudeAuthEverRequired || claudeAuthOptional, claudeAuthStatus) && (
          <div className="w-full shrink-0 flex items-center justify-center gap-3 bg-amber-500/95 text-black text-sm font-medium px-4 py-2.5 touch-manipulation">
            <span className="shrink-0">🔑</span>
            {/* #87: not a false "can't reply" wall — the agent boots fallback-first
                when a demo/API key exists, so the badge (and the health notice) is
                the source of truth for what's actually answering. This is the quiet,
                upgrade framing (models 3 + 5): connect Claude for full power. */}
            <span className="min-w-0">Not signed in to Claude — the model badge shows what&apos;s answering. Connect Claude for full power.</span>
            <button
              onClick={connectClaude}
              className="shrink-0 px-3 py-1 rounded-md bg-black/85 hover:bg-black text-white text-xs font-semibold transition-colors"
            >
              Connect Claude
            </button>
          </div>
        )}
        {/* iOS autoplay unlock (bug #61). In NORMAL FLOW at the top of the chat
            column — a fixed top-0 bar used to cover the header and block its
            buttons. The whole bar is the gesture: tapping it resumes the
            suspended AudioContext; it disappears via AudioPlaybackStatusChanged
            once audio can play. */}
        {audioBlocked && (
          <button
            onClick={async () => {
              // startAudio() is livekit-client's official gesture-driven unlock
              // (resumes the internal AudioContext + starts the audio elements).
              try { await room.startAudio() } catch { /* surfaced by re-check */ }
              // Unlock is async; AudioPlaybackStatusChanged usually flips it —
              // re-check both now and slightly later for late-firing browsers.
              setAudioBlocked(room.canPlaybackAudio === false)
              setTimeout(() => setAudioBlocked(room.canPlaybackAudio === false), 250)
            }}
            className="w-full shrink-0 flex items-center justify-center gap-2 bg-amber-400/95 text-black text-sm font-semibold px-4 py-3 touch-manipulation"
            aria-live="polite"
          >
            🔊 Tap to enable sound
          </button>
        )}
        {/* Header - Streamlined */}
        <div className="relative z-30 px-1.5 sm:px-3 py-2 border-b border-gray-800/50 bg-gray-900/50 backdrop-blur-sm">
          {/* Status, info, controls (issue #85). The control strip is shrink-0 and
              stays on the first row beside the status, so the controls never drop
              over the transcript. Phones and a column from pane-sm keep one row (info
              wraps within itself); a desktop column under 512px (Rooms + Outputs open)
              moves the info group to a second full-width row instead of squeezing it
              to a sliver. */}
          <div className="flex flex-wrap items-start gap-x-1 sm:gap-x-2 pane-md:gap-x-3 gap-y-1">
            <div className="order-1 shrink-0 flex items-center gap-1 sm:gap-2">
              {/* Visualizer — only visible when speaking */}
              {state === 'speaking' && <VoiceVisualizer state={state} audioTrack={audioTrack} />}
              <StatusIndicator state={agentState !== 'idle' ? agentState : state} isMuted={isMuted} micBlocked={micConfirmedOff} bargeIn={bargeIn} />
              {!isMuted && !micConfirmedOff && <MicLevelStrip />}
            </div>
            <div className="order-2 basis-0 flex-1 sm:order-3 sm:basis-full pane-sm:order-2 pane-sm:basis-0 flex flex-wrap items-center gap-1 sm:gap-2 pane-md:gap-3 min-w-0">

            {/* Project/workspace chip — which repo this session is attached to. From a
                pane-xl column up; below that it is the first row of the More menu, so the
                header stays one row on a tablet (tier rule: collapse, never wrap). */}
            {projectName && (
              <span title={sessionCwd || projectName}
                className="hidden pane-xl:inline-flex items-center gap-1 max-w-[150px] shrink-0 px-2 py-0.5 rounded-full bg-gray-800/60 border border-gray-700/50 text-[10px] text-gray-400">
                <svg className="w-3 h-3 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d={FOLDER_ICON_PATH} /></svg>
                <span className="truncate">{projectName}</span>
              </span>
            )}

            {/* #87 model/provider badge — WHICH model is actually answering + the
                running version, from real server signals (agent_ready.provider +
                /health version), not the agent's unreliable prose self-report. */}
            <ModelBadge provider={mainProvider} version={agentVersion} connected={agentConnected} />

            {/* #87 gap 3 — surface a SILENT failure the session would otherwise
                hide: an agent too old for the demo-model fallback, or a failed key
                self-test. resolveAgentHealth owns which sessions that applies to. */}
            <AgentHealthNotice
              version={agentVersion}
              relyingOnFallback={claudeAuthEverRequired || claudeAuthOptional}
              mainProvider={mainProvider}
              keyHealth={agentKeyHealth}
            />

            {/* Live clock — sits right beside the status so the time + date read
                at a glance and every screenshot carries a timestamp. */}
            <LiveClock showDate dateClassName="hidden pane-xl:inline" />

            {/* Compaction status pill — wide columns only (pane-2xl); the slim banner under the header carries it at every width. */}
            {compactionStatus !== 'idle' && (
              <div className={`hidden pane-2xl:flex items-center gap-1.5 px-2 py-1 rounded-full text-xs font-semibold transition-all duration-300 ${
                compactionStatus === 'compacting'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-[0_0_12px_rgba(245,158,11,0.3)]'
                  : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-[0_0_12px_rgba(16,185,129,0.3)]'
              }`}>
                {compactionStatus === 'compacting' ? (
                  <>
                    <svg className="w-3.5 h-3.5 animate-pulse" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12 2l1.8 5.6L19.5 9l-5.7 1.4L12 16l-1.8-5.6L4.5 9l5.7-1.4L12 2zM19 14l.9 2.6 2.6.9-2.6.9L19 21l-.9-2.6-2.6-.9 2.6-.9L19 14z" />
                    </svg>
                    <span>Teaching Osborn&hellip;</span>
                  </>
                ) : (
                  <>
                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                    <span>{compactionSkills.length > 0 ? `Osborn learned · ${compactionSkills.length} skill${compactionSkills.length === 1 ? '' : 's'}` : 'Memory saved'}</span>
                  </>
                )}
              </div>
            )}

            {/* Skill viewer — mobile bottom-sheet / desktop centered dialog.
                Close is a real 44px icon button (the old bare "×" was a tiny,
                easy-to-miss tap target); Esc + backdrop still close too. */}
            <SkillViewer skill={skillStore.viewed} onClose={skillStore.closeView} />

            </div>{/* /left info group */}

            {/* Right control strip — pinned top-right, never wraps (issue #85):
                Agents/Skills, Meeting/More/Mute/End, and the mobile burger stay
                together on the header line so End can't float over the transcript. */}
            <div className="order-3 sm:order-2 pane-sm:order-3 ml-auto flex items-center gap-1 sm:gap-2 pane-md:gap-3 shrink-0">

            {/* Named agents + Skills — desktop header only. On mobile these
                live in the burger sheet, so the top bar carries only
                status/stats. */}
            <div className="hidden sm:flex items-center gap-1.5">
              <AgentsPopover agents={namedAgents} roles={agentRoles} activity={backgroundFlows} disabled={!agentConnected}
                yours={userAgentRows}
                onSaveAgent={handleSaveAgent} onDeleteAgent={handleDeleteAgent} onSetAgentEnabled={handleSetAgentEnabled} getPrompt={getAgentPrompt} />

              <SkillsPopover
                disabled={!agentConnected}
                store={skillStore}
                showAddSkill={showAddSkill}
                setShowAddSkill={setShowAddSkill}
                newSkillName={newSkillName}
                setNewSkillName={setNewSkillName}
                newSkillContent={newSkillContent}
                setNewSkillContent={setNewSkillContent}
              />
              <AudioPopover disabled={!agentConnected} />
            </div>

            {/* Compact Controls — meeting/files/copy hidden on mobile */}
            <div className="flex items-center gap-1.5">
              {/* Meeting button — hidden on mobile */}
              {meetingStatus === 'joined' ? (
                <button
                  onClick={handleLeaveMeeting}
                  className="hidden sm:flex px-2.5 py-1.5 rounded-lg transition-all bg-green-500/20 text-green-400 hover:bg-red-500/20 hover:text-red-400 text-xs font-medium items-center gap-1.5 border border-green-500/30 hover:border-red-500/30"
                  title="Leave meeting"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={MEETING_ICON_PATH} />
                  </svg>
                  In Meeting
                </button>
              ) : meetingStatus === 'joining' ? (
                <span className="hidden sm:flex px-2.5 py-1.5 rounded-lg bg-yellow-500/20 text-yellow-400 text-xs font-medium items-center gap-1.5 border border-yellow-500/30">
                  <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
                  </svg>
                  Joining...
                </span>
              ) : (
                <div ref={meetingWrapRef} className="hidden sm:block relative">
                  <button
                    onClick={() => setShowMeetingInput((v) => !v)}
                    disabled={!agentConnected}
                    aria-label="Join a meeting"
                    data-testid="join-meeting"
                    className={`hidden pane-sm:flex items-center gap-1.5 px-2 py-1.5 rounded-lg transition-all ${
                      !agentConnected
                        ? 'bg-gray-800/30 text-gray-600 cursor-not-allowed'
                        : showMeetingInput
                          ? 'bg-amber-500/20 text-amber-400'
                          : 'text-gray-500 hover:bg-gray-800/60 hover:text-gray-200'
                    }`}
                    title={meetingError || 'Join a meeting'}
                  >
                    <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={MEETING_ICON_PATH} />
                    </svg>
                    <span className="hidden pane-xl:inline text-xs font-medium">Meeting</span>
                  </button>
                  {showMeetingInput && (
                    <div ref={meetingPopRef} className="absolute top-11 right-0 w-72 max-w-[calc(100vw-1.5rem)] bg-gray-900 border border-gray-700 rounded-xl shadow-2xl z-[100] p-3">
                      <label className="block text-[11px] font-semibold text-gray-400 mb-1">Join a meeting</label>
                      <p className="text-[10.5px] text-gray-500 leading-snug mb-2">Sends a bot into the Zoom/Meet call to listen, take notes you can act on, and speak when you address it by name.</p>
                      <input
                        type="url"
                        autoFocus
                        value={meetingUrlInput}
                        onChange={(e) => setMeetingUrlInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && meetingUrlInput.trim()) {
                            handleJoinMeeting(meetingUrlInput.trim())
                            setMeetingUrlInput('')
                            setShowMeetingInput(false)
                          }
                        }}
                        placeholder="Paste Zoom or Google Meet URL"
                        className="w-full px-2 py-1.5 text-xs bg-gray-950 border border-gray-700 rounded text-gray-200 placeholder-gray-600 focus:outline-none focus:border-amber-500"
                      />
                      <button
                        onClick={() => {
                          if (meetingUrlInput.trim()) {
                            handleJoinMeeting(meetingUrlInput.trim())
                            setMeetingUrlInput('')
                            setShowMeetingInput(false)
                          }
                        }}
                        disabled={!meetingUrlInput.trim()}
                        data-testid="join-meeting-submit"
                        className="mt-2 w-full py-1.5 text-xs bg-amber-500/20 text-amber-400 rounded hover:bg-amber-500/30 transition-colors disabled:opacity-50"
                      >
                        Send bot to meeting
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Instances panel toggle — desktop trigger; the panel itself is a
                  mobile bottom-sheet so the burger "Background agents" row can
                  open it too (wrapper stays in flow, button hidden on mobile). */}
              <div className="relative">
                <button
                  onClick={() => showInstancesPanel ? setShowInstancesPanel(false) : openInstancesPanel()}
                  disabled={!agentConnected}
                  className={`hidden sm:pane-sm:block p-2 rounded-lg transition-all ${
                    !agentConnected
                      ? 'bg-gray-800/30 text-gray-600 cursor-not-allowed'
                      : showInstancesPanel
                        ? 'bg-amber-500/20 text-amber-400'
                        : slots.length > 1 || spawnPending
                          ? 'bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25'
                          : 'text-gray-500 hover:bg-gray-800/60 hover:text-gray-200'
                  }`}
                  aria-label="Background agents"
                  title="Background agents — run extra agents in parallel"
                >
                  {/* Two overlapping circles = multi-instance */}
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                    {INSTANCES_ICON}
                  </svg>
                  {(slots.length > 1 || spawnPending) && (
                    <span className="absolute -top-1 -right-1 w-4 h-4 bg-emerald-500 text-white text-[10px] rounded-full flex items-center justify-center font-bold">
                      {slots.length || '…'}
                    </span>
                  )}
                </button>
                {showInstancesPanel && (
                  <InstancesPanel
                    slots={slots}
                    sessions={sessions}
                    currentSessionId={currentSessionId}
                    spawnPending={spawnPending}
                    spawnError={spawnError}
                    onSpawn={handleSpawnInstance}
                    onDispatch={handleDispatchBackground}
                    onStopInstance={handleStopInstance}
                    onClose={() => setShowInstancesPanel(false)}
                  />
                )}
              </div>

              {/* More — single labeled overflow consolidating the loose icon
                  row (Files, Auto-approve, Copy all, Noise filter) into one
                  menu. Amber dot signals an active setting inside. */}
              <PanelToggleButton className="hidden sm:flex" />
              <div ref={moreWrapRef} className="hidden sm:block relative">
                <button
                  onClick={() => setShowHeaderMore(v => !v)}
                  aria-haspopup="menu" aria-expanded={showHeaderMore}
                  className={`flex items-center gap-1 p-2 rounded-lg transition-all ${
                    showHeaderMore ? 'bg-gray-800/60 text-gray-200' : 'text-gray-500 hover:bg-gray-800/60 hover:text-gray-200'
                  }`}
                  title="More controls"
                >
                  <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
                  {(moreSettingOn || slots.length > 1 || spawnPending) && (
                    <span className={`absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-400 ${moreSettingOn ? '' : 'pane-sm:hidden'}`} />
                  )}
                </button>
                {showHeaderMore && (
                    <div ref={moreMenuRef} role="menu" className="absolute top-11 right-0 z-50 w-60 rounded-xl bg-gray-900 border border-gray-700/70 shadow-2xl overflow-hidden py-1">
                      {projectName && (
                        <div className="pane-xl:hidden flex items-center gap-2.5 px-3 py-2.5 text-[13px] text-gray-400 border-b border-gray-800" title={sessionCwd || projectName}>
                          <svg className="w-4 h-4 shrink-0 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d={FOLDER_ICON_PATH} /></svg>
                          <span className="truncate">{projectName}</span>
                        </div>
                      )}
                      {/* Connect Claude — the persistent entry point for the sign-in
                          flow, so it is reachable from the menu after the fallback
                          banner has been dismissed (not only from the transient
                          banner/modal). Reuses the banner's handler; shown only while
                          the session is relying on a fallback model. */}
                      {(claudeAuthEverRequired || claudeAuthOptional) && (
                        <>
                          <button role="menuitem" onClick={() => { setShowHeaderMore(false); connectClaude() }}
                            className={MORE_ROW}>
                            <svg className="w-4 h-4 shrink-0 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" /></svg>
                            <span className="flex-1">Connect Claude</span>
                            <span className="text-[11px] font-semibold text-amber-400">Upgrade</span>
                          </button>
                          <div className="h-px bg-gray-800 mx-2 my-1" />
                        </>
                      )}
                      {/* A narrow chat column hides the Meeting and Background agents
                          buttons; their panels stay mounted, so these rows open them. */}
                      {meetingStatus !== 'joined' && meetingStatus !== 'joining' && (
                        <button role="menuitem" disabled={!agentConnected} onClick={() => { setShowHeaderMore(false); setShowMeetingInput(true) }}
                          className={`pane-sm:hidden ${MORE_ROW}`}>
                          <svg className="w-4 h-4 shrink-0 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d={MEETING_ICON_PATH} /></svg>
                          <span className="flex-1">Join a meeting</span>
                        </button>
                      )}
                      <button role="menuitem" disabled={!agentConnected} onClick={() => { setShowHeaderMore(false); openInstancesPanel() }}
                        className={`pane-sm:hidden ${MORE_ROW}`}>
                        <svg className="w-4 h-4 shrink-0 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>{INSTANCES_ICON}</svg>
                        <span className="flex-1">Background agents</span>
                        {slots.length > 1 && <span className="text-[11px] font-semibold text-emerald-400">{slots.length}</span>}
                      </button>
                      {/* Bug #59: a dedicated Files Explorer entry — the Outputs
                          drawer was the only files surface. Opens the full
                          FilesExplorerModal. */}
                      <button role="menuitem" onClick={() => { setShowHeaderMore(false); setIsFilesModalOpen(true) }}
                        className={MORE_ROW}>
                        <svg className="w-4 h-4 shrink-0 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d={FOLDER_ICON_PATH} /></svg>
                        <span className="flex-1">Files Explorer</span>
                        {/* Issue #113: the entry itself carries the generated-files
                            count (matching the explorer window's "Files Explorer (N)"),
                            shown even at 0 and turning amber once the agent writes a file. */}
                        <span className={`text-[11px] font-semibold ${generatedFiles.length > 0 ? 'text-amber-400' : 'text-gray-500'}`}>{generatedFiles.length}</span>
                      </button>
                      <button role="menuitem" onClick={() => { setShowHeaderMore(false); panel.openPanel('outputs') }}
                        className={MORE_ROW}>
                        <svg className="w-4 h-4 shrink-0 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" /></svg>
                        <span className="flex-1">Outputs</span>
                        {!outputsVisible && unreadOutputs.size > 0 && <span className="text-[11px] font-semibold text-amber-400">{unreadOutputs.size} new</span>}
                      </button>
                      {/* Browser engine (#62) — the discoverable door from /chat to
                          the in-app Browser panel at /browser (#51). Opened in a new
                          tab so the live voice/LiveKit session here stays connected
                          while you watch & drive the engine. */}
                      <button role="menuitem" aria-label="Open the Browser engine (opens a new tab)"
                        onClick={() => { setShowHeaderMore(false); window.open('/browser', '_blank', 'noopener,noreferrer') }}
                        className={MORE_ROW}
                        title="Browser engine — watch & drive it at /browser">
                        <svg className="w-4 h-4 shrink-0 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9 9 0 100-18 9 9 0 000 18zm0 0a14.5 14.5 0 010-18m0 18a14.5 14.5 0 000-18M3.6 9h16.8M3.6 15h16.8" /></svg>
                        <span className="flex-1">Browser</span>
                        <svg className="w-3.5 h-3.5 shrink-0 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M14 5h5v5m0-5l-7 7M10 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-4" /></svg>
                      </button>
                      {/* Auto-approve is no longer a hidden toggle — the single,
                          visible, session-scoped "Approvals" mode picker lives in
                          the composer (see TextInput). */}
                      <button role="menuitem" onClick={() => { setShowHeaderMore(false); toggleNoiseCancel() }}
                        className={MORE_ROW}>
                        <svg className={`w-4 h-4 shrink-0 ${noiseCancelOn ? 'text-amber-400' : 'text-gray-400'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d="M3 18v-6a9 9 0 0118 0v6M3 18a2 2 0 002 2h1a2 2 0 002-2v-3a2 2 0 00-2-2H5a2 2 0 00-2 2v3zm18 0a2 2 0 01-2 2h-1a2 2 0 01-2-2v-3a2 2 0 012-2h1a2 2 0 012 2v3z" /></svg>
                        <span className="flex-1">Noise filter</span>
                        <span className={`text-[11px] font-medium ${noiseCancelOn ? 'text-amber-400' : 'text-gray-500'}`}>{noiseCancelOn ? (gateDropped.length ? `${gateDropped.length} filtered` : 'ON') : 'OFF'}</span>
                      </button>
                      <div className="h-px bg-gray-800 mx-2 my-1" />
                      <button role="menuitem" onClick={() => { setShowHeaderMore(false); handleCopyAllMessages() }} disabled={messages.length === 0}
                        className={MORE_ROW}>
                        <svg className="w-4 h-4 shrink-0 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
                        <span className="flex-1">{copyFeedback ? 'Copied!' : 'Copy all messages'}</span>
                      </button>
                    </div>
                )}
              </div>

              {/* Auto-approve, Copy-all, and Noise-filter moved into the "More"
                  menu above — the loose header icon row is consolidated. */}

            </div>

            {/* Mobile menu button — far right, by itself. Per the 3-6-9 rule
                (2026-10-24) this sheet is the voice screen's single overflow:
                auto-approve, noise filter, agents, skills, files, copy,
                meeting, history (8 ≤ technical-9 cap). Top bar stays clean:
                status + clock on the left, burger on the right. */}
            <button onClick={() => setShowMobileMenu(true)}
              className="relative sm:hidden shrink-0 min-h-11 min-w-11 flex items-center justify-center rounded-lg bg-gray-800/50 text-gray-400 hover:text-gray-200 hover:bg-gray-700/50 transition-all">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
              {!outputsVisible && panelData.outputs.unseenCount > 0 && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-400" aria-label="New outputs" />
              )}
            </button>
            </div>{/* /right control strip */}
          </div>
        </div>

        {/* Rooms switcher (below xl — phone + tablet) — slim scrollable row;
            replaces the vertical rail at those widths and appears only when
            there is another room to switch to, so the voice screen stays clean. */}
        <RoomsBar
          sessions={sessionsByActivity}
          slots={slots}
          currentSessionId={currentSessionId}
          onSwitchRoom={handleSwitchRoom}
          onNewRoom={handleNewRoom}
          onRefresh={handleRefreshRooms}
          disabled={!agentConnected}
          liveTitle={firstUserMessage}
          pendingId={switchPending?.sessionId ?? null}
          query={roomsQuery}
          onQueryChange={setRoomsQuery}
        />

        {/* Prominent compaction banner — sits above chat during PreCompact→PostCompact window.
            Visible for the full duration (typically 1–3 min), rolling stages keep the user
            informed something is happening. Replaces the older 3-second flash pill which
            users routinely missed. */}
        {/* Compaction indicator — SLIM single line, at every width (the header's
            "Teaching Osborn…" pill only shows from pane-2xl); a quiet one-liner so a
            frequent compaction doesn't dominate the screen. No subtitle, no stage list. */}
        {compactionStatus !== 'idle' && (
          <div className={`flex items-center gap-2 px-3 py-1 border-b text-[11px] transition-all ${
            compactionStatus === 'compacting'
              ? 'bg-amber-500/[0.06] border-amber-500/20 text-amber-200/90'
              : 'bg-emerald-500/[0.06] border-emerald-500/20 text-emerald-200/90'
          }`}>
            {compactionStatus === 'compacting' ? (
              <svg className="w-3 h-3 shrink-0 animate-teach-sheen" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l1.8 5.6L19.5 9l-5.7 1.4L12 16l-1.8-5.6L4.5 9l5.7-1.4L12 2z" /></svg>
            ) : (
              <svg className="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
            )}
            <span className="truncate font-medium">
              {compactionStatus === 'compacting'
                ? 'Teaching Osborn…'
                : `Osborn learned · ${compactionSkills.length} skill${compactionSkills.length === 1 ? '' : 's'}`}
            </span>
            <button
              onClick={() => { setCompactionStatus('idle'); setCompactionStages([]); setCompactionSkills([]); setCompactionStartedAt(null) }}
              className="ml-auto shrink-0 p-0.5 rounded text-gray-500 hover:text-gray-200"
              title="Dismiss" aria-label="Dismiss"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
        )}

        {/* Background dispatch notice — tag & continue (Pattern #2 P1). Mirrors the
            slim compaction banner above but in sky tones so it reads as a separate,
            informational strip. "dispatched" persists until dismissed; "done"
            auto-dismisses via the setTimeout in the background_update handler. */}
        {bgNotice && (
          <div className="flex items-center gap-2 px-3 py-1 border-b text-[11px] bg-sky-500/[0.06] border-sky-500/20 text-sky-200/90">
            <span className="truncate font-medium">
              {bgNotice.kind === 'dispatched'
                ? `Sent to ${bgNotice.sessionId.slice(0, 8)} — it'll ping you when done.`
                : `${bgNotice.sessionId.slice(0, 8)} finished · ${bgNotice.text.slice(0, 80)}`}
            </span>
            <button onClick={() => setBgNotice(null)} className="ml-auto shrink-0 p-0.5 rounded text-gray-500 hover:text-gray-200" title="Dismiss">✕</button>
          </div>
        )}

        {/* Meeting error — surfaces the agent's meeting_error event, which now
            carries the Recall region hint from the fail-loud fix. Previously
            this only lived in a header button tooltip and auto-hid after 5s;
            here it is a persistent, dismissible banner so the actionable hint
            isn't lost. Lives in the main content column so it shows on both
            desktop and mobile without a header/menu being open. */}
        {meetingStatus === 'error' && meetingError && (
          <div className="px-3 sm:px-4 py-2.5 border-b bg-red-500/10 border-red-500/30">
            <div className="max-w-3xl mx-auto flex items-start gap-2.5">
              <svg className="w-4 h-4 text-red-400 shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
              </svg>
              <div className="flex-1 min-w-0">
                <div className="text-red-300 text-sm font-semibold">Couldn&rsquo;t join the meeting</div>
                <div className="text-xs text-red-200/80 mt-0.5 break-words">{meetingError}</div>
              </div>
              <button
                onClick={handleDismissMeetingError}
                data-testid="meeting-error-dismiss"
                aria-label="Dismiss meeting error"
                className="shrink-0 p-1 -m-1 text-red-300/70 hover:text-red-200"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>
        )}

        {/* Meeting TODO panel — visible whenever there's meeting-todos.md
            content. Shows a scannable view of the agent's running notes from
            the meeting. Stays visible after leaving the meeting so the user
            can review; cleared on the next meeting join. */}
        {(meetingStatus === 'joined' || meetingTodosContent) && (
          <div className="px-3 sm:px-4 py-2.5 border-b bg-gradient-to-r from-blue-500/10 via-indigo-500/10 to-blue-500/10 border-blue-500/30">
            <div className="max-w-3xl mx-auto">
              <div className="flex items-center gap-2 mb-1.5">
                <span className="text-blue-300 text-sm font-semibold flex items-center gap-1.5">
                  <svg className={`w-3.5 h-3.5 ${meetingStatus === 'joined' ? 'text-blue-400 animate-pulse' : 'text-blue-400/60'}`} fill="currentColor" viewBox="0 0 24 24">
                    <circle cx="12" cy="12" r="6" />
                  </svg>
                  Meeting notes
                </span>
                {meetingStatus === 'joined' && <span className="text-[10px] text-blue-400/70">listening · poll every 30s</span>}
                {meetingTodosUpdatedAt && (
                  <span className="text-[10px] text-gray-500 ml-auto">updated {Math.floor((Date.now() - meetingTodosUpdatedAt) / 1000)}s ago</span>
                )}
              </div>
              {meetingTodosContent ? (
                <div className="text-xs text-gray-300 whitespace-pre-wrap max-h-48 overflow-y-auto font-mono leading-relaxed">
                  {meetingTodosContent}
                </div>
              ) : (
                <div className="text-xs text-gray-500 italic">
                  Waiting for the first transcript chunk…
                </div>
              )}
              <MeetingMuteControl
                state={meetingMuteState}
                onMute={(action, who) => sendJson({ type: 'mute_participant', action, who })}
              />
            </div>
          </div>
        )}

        {/* Chat */}
        <ChatPanel
          messages={messages}
          onSuggestionClick={(text) => handleSendText(text)}
          activeResearch={activeResearch}
          speakingChunk={speakingChunk}
          liveUserText={liveUserText}
          onCopy={handleCopyMessage}
          onLike={handleLikeMessage}
          onIgnore={handleIgnoreMessage}
          onReplay={handleReplayMessage}
          likedIds={likedMessageIds}
          pendingPermission={pendingPermission}
          onPermissionRespond={handlePermissionResponse}
          reviewMode={approvalMode === 'auto-review'}
          promptCheckpoints={promptCheckpoints}
          fileRestore={fileRestore}
          onRestoreStep={handleRestoreStep}
          canPostToX={projectMode === 'public'}
          corner={<CallPill muted={shownMuted} onToggleMute={toggleMute} onEnd={onDisconnect ? handleEnd : undefined} sharing={screenSharing} onToggleShare={canShareScreen ? toggleScreenShare : undefined} shareUnsupported={canShareScreen === false} />}
        />

        {/* Logs drawer */}
        <LogsDrawer
          messages={messages.filter(m => m.category === 'log')}
          onCircleBack={handleCircleBack}
          onLike={handleLike}
          onDislike={handleDislike}
          backgroundFlows={backgroundFlows}
          onStopDispatch={(agentId) => {
            const enc = new TextEncoder()
            sendToAgent(enc.encode(JSON.stringify({ type: 'stop_dispatch', agentId })), { reliable: true })
            // Optimistically clear the row locally. A dead/orphaned task can't be
            // stopped agent-side (it no longer exists) so agent_stopped may never
            // come back — the user must always be able to dismiss a stuck row.
            setBackgroundFlows(prev => prev.filter(f => f.agentId !== agentId))
          }}
          approvals={approvalMode ? <><ApprovalPicker mode={approvalMode} onChange={setApprovalMode} />{projectMode && <PrivacyPicker mode={projectMode} onChange={setProjectMode} />}<SuggestIssues onAsk={askSuggestIssues} cards={attentionCards} busy={attentionBusy} /></> : undefined}
          machineData={machineData}
          agentMemory={agentMemory}
          onMachineTabActive={setMachineTabActive}
          ideState={ideState}
          ideUrl={ideUrl ?? undefined}
          onEditorOpen={handleOpenEditor}
          onEditorStop={handleEditorStop}
          onEditorRestart={handleEditorRestart}
          ideError={ideError}
          machineChipRamPct={machineRamPct}
          machineChipProcCount={machineProcCount}
          requestOpen={machineOpenReq}
          promptPending={!!pendingPermission}
        />

        {resumeChip && (
          <div className="mx-3 mt-1.5 flex justify-center" data-testid="resume-chip">
            <span role="status" aria-live="polite"
              className="inline-flex items-center gap-1.5 rounded-full border border-gray-700/70 bg-gray-800/70 px-3 py-1 text-[11px] text-gray-300">
              <svg className="w-3 h-3 animate-spin motion-reduce:animate-none text-amber-400" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              {resumeChip.label}
            </span>
          </div>
        )}

        {switchPending && (() => {
          const target = sessions.find((x) => x.sessionId === switchPending.sessionId)
          const title = target ? deriveSessionTitle(target) : `session ${switchPending.sessionId.slice(0, 8)}`
          return (
            <div className="mx-3 mt-1.5 flex justify-center" data-testid="switch-pending">
              <span role="status" aria-live="polite"
                className="inline-flex flex-wrap items-center justify-center gap-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 text-[11px] text-amber-100">
                {pendingSwitchLabel(title, switchPending.runningTasks)}
                <button
                  onClick={() => handleSwitchSession(switchPending.sessionId, switchPending.cwd, true)}
                  className="rounded-full bg-amber-500/25 px-2 py-0.5 font-medium text-amber-100 hover:bg-amber-500/40"
                  title="Stop the current step here and switch now"
                >
                  Switch now
                </button>
                <button
                  onClick={handleCancelSwitch}
                  className="rounded-full px-2 py-0.5 text-amber-200/80 hover:text-amber-100 hover:bg-amber-500/15"
                >
                  Cancel
                </button>
              </span>
            </div>
          )
        })()}

        {/* Mic problem (bug 7cf00ae6): small in-flow banner above the
            composer, once per browser session — never a blocking overlay. */}
        {micError && (
          <MicBanner
            kind={micError}
            onDismiss={() => setMicError(null)}
            onRetry={async () => {
              setMicError(null)
              setIsMuted(false)
              micUserRetryRef.current = true
              try { await localParticipant.setMicrophoneEnabled(true) } catch { /* MediaDevicesError re-surfaces it */ }
            }}
          />
        )}

        {/* Anchors the Outputs sheet above the composer at every width. */}
        <div {...{ [PANEL_ANCHOR_ATTR]: '' }} className="shrink-0">
        {/* Input */}
        <TextInput
          draft={composerDraft}
          onSend={handleSendText}
          attachedFiles={attachedFiles}
          onAttachFile={handleAttachFile}
          onRemoveFile={handleRemoveFile}
        />
        </div>
      </div>

      {/* Right-side living panel (L4): Outputs and future tabs. Replaces the
          unreachable inline files dock; never a full-screen takeover. */}
      <RightPanel />
      </div>

      {/* Mobile Menu Drawer */}
      {showMobileMenu && (
        <div className="fixed inset-0 z-50 sm:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowMobileMenu(false)} />
          <div className="absolute bottom-0 left-0 right-0 bg-gray-900 border-t border-gray-700 rounded-t-2xl max-h-[70vh] overflow-y-auto animate-in slide-in-from-bottom">
            <div className="p-4 space-y-1">
              {/* Handle bar */}
              <div className="w-10 h-1 bg-gray-700 rounded-full mx-auto mb-4" />

              {/* TRAY RULE (2026-08-01): controls hidden from the mobile header
                  COLLAPSE here — the menu is the backup for every viewport-cut
                  control, nothing just disappears. */}

              {/* Connect Claude — persistent sign-in entry (mobile), reachable after
                  the fallback banner is dismissed. Reuses the banner's handler;
                  shown only while the session relies on a fallback model. */}
              {(claudeAuthEverRequired || claudeAuthOptional) && (
                <button onClick={() => { setShowMobileMenu(false); connectClaude() }}
                  className="w-full flex items-center gap-3 px-3 py-3 rounded-xl hover:bg-gray-800 transition-colors text-left">
                  <svg className="w-5 h-5 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                  </svg>
                  <span className="text-sm text-gray-200">Connect Claude</span>
                  <span className="ml-auto text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/25 text-amber-300 border border-amber-500/30">Upgrade</span>
                </button>
              )}

              {/* Auto-approve is no longer a hidden toggle — the single, visible,
                  session-scoped "Approvals" mode picker lives in the Activity log row
                  (see ApprovalPicker), so there's nothing to mirror here. */}

              {/* Noise filter — moved here from the composer strip (3-6-9).
                  The count chip is the send-anyway recovery for the latest
                  tombstoned utterance, same as the old strip chip. */}
              <button onClick={toggleNoiseCancel}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl hover:bg-gray-800 transition-colors text-left">
                <svg className={`w-5 h-5 ${noiseCancelOn ? 'text-amber-400' : 'text-gray-400'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 18v-6a9 9 0 0118 0v6M3 18a2 2 0 002 2h1a2 2 0 002-2v-3a2 2 0 00-2-2H5a2 2 0 00-2 2v3zm18 0a2 2 0 01-2 2h-1a2 2 0 01-2-2v-3a2 2 0 012-2h1a2 2 0 012 2v3z" />
                </svg>
                <span className="text-sm text-gray-200">Noise filter</span>
                {noiseCancelOn && gateDropped.length > 0 && (
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      // Send-anyway recovery for the latest tombstoned utterance
                      e.stopPropagation()
                      const last = gateDropped[gateDropped.length - 1]
                      if (!last) return
                      try {
                        const enc = new TextEncoder()
                        sendToAgent(enc.encode(JSON.stringify({ type: 'gate_send_anyway', text: last.text })), { reliable: true })
                        setGateDropped(prev => prev.slice(0, -1))
                      } catch {}
                    }}
                    className="ml-auto px-2 py-0.5 rounded-full bg-amber-500/25 text-amber-300 border border-amber-500/30 text-[11px] font-semibold"
                    title={`${gateDropped.length} utterance(s) filtered — tap to send the latest to the agent anyway`}
                  >{gateDropped.length} filtered · send</span>
                )}
                <span className={`ml-auto text-[10px] font-semibold px-2 py-0.5 rounded-full ${noiseCancelOn ? 'bg-amber-500/25 text-amber-300 border border-amber-500/30' : 'bg-gray-800 text-gray-500 border border-gray-700'} ${noiseCancelOn && gateDropped.length > 0 ? 'hidden' : ''}`}>
                  {noiseCancelOn ? 'ON' : 'OFF'}
                </span>
              </button>

              {/* Agents — opens the header-less AgentsPopover panel (bridge
                  via agentsOpenReq; the sheet closes first so only one
                  surface is up). */}
              <button onClick={() => { setAgentsOpenReq(n => n + 1); setShowMobileMenu(false) }}
                disabled={!agentConnected}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl hover:bg-gray-800 transition-colors text-left disabled:opacity-40 disabled:cursor-not-allowed">
                <svg className="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z" />
                </svg>
                <span className="text-sm text-gray-200">Agents</span>
                {backgroundFlows.some(f => f.status === 'running' && namedAgents?.some(a => a.name === f.agentType)) && (
                  <span className="text-xs text-amber-300 animate-pulse">● working</span>
                )}
                {!!namedAgents?.length && (
                  <span className="ml-auto text-xs bg-amber-500/30 text-amber-300 px-2 py-0.5 rounded-full">{namedAgents.length}</span>
                )}
              </button>

              {/* Skills — opens the header-less SkillsPopover panel. */}
              <button onClick={() => { setSkillsOpenReq(n => n + 1); setShowMobileMenu(false) }}
                disabled={!agentConnected}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl hover:bg-gray-800 transition-colors text-left disabled:opacity-40 disabled:cursor-not-allowed">
                <svg className="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z" />
                </svg>
                <span className="text-sm text-gray-200">Skills</span>
                {skills.length > 0 && (
                  <span className="ml-auto text-xs bg-amber-500/30 text-amber-300 px-2 py-0.5 rounded-full">{skills.length}</span>
                )}
              </button>

              {/* Background agents — opens the Instances bottom-sheet (now
                  reachable on mobile; the sheet renders at header level). */}
              <button onClick={() => { setShowMobileMenu(false); openInstancesPanel() }}
                disabled={!agentConnected}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl hover:bg-gray-800 transition-colors text-left disabled:opacity-40 disabled:cursor-not-allowed">
                <svg className="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                  {INSTANCES_ICON}
                </svg>
                <span className="text-sm text-gray-200">Background agents</span>
                {slots.length > 1 && (
                  <span className="ml-auto text-xs bg-emerald-500/30 text-emerald-300 px-2 py-0.5 rounded-full">{slots.length}</span>
                )}
              </button>

              {/* Code editor and Machine — the Activity log row carries these from sm
                  up; on phones they collapse here with their state badges (tier 4). */}
              <button onClick={() => { handleOpenEditor(); setShowMobileMenu(false) }}
                disabled={ideState === 'starting'}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl hover:bg-gray-800 transition-colors text-left disabled:opacity-60">
                <svg className="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d={CODE_ICON_PATH} />
                </svg>
                <span className="text-sm text-gray-200">Code editor</span>
                <span className="ml-auto flex items-center gap-1.5 text-[11px] text-gray-400">
                  <span className={`w-1.5 h-1.5 rounded-full ${IDE_DOT_CLASS[ideState]}`} />
                  {IDE_STATE_LABEL[ideState]}
                </span>
              </button>
              {typeof machineRamPct === 'number' && typeof machineProcCount === 'number' && (
                <button onClick={() => { setMachineOpenReq(n => n + 1); setShowMobileMenu(false) }}
                  className="w-full flex items-center gap-3 px-3 py-3 rounded-xl hover:bg-gray-800 transition-colors text-left">
                  <svg className="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                    <rect x="3" y="4" width="18" height="12" rx="2" /><path strokeLinecap="round" strokeLinejoin="round" d="M8 20h8M12 16v4" />
                  </svg>
                  <span className="text-sm text-gray-200">Machine</span>
                  <span className="ml-auto"><MachineChipBadge ramPct={machineRamPct} procCount={machineProcCount} /></span>
                </button>
              )}

              {/* Files */}
              <button onClick={() => { panel.openPanel('outputs'); setShowMobileMenu(false) }}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl hover:bg-gray-800 transition-colors text-left">
                <svg className="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                </svg>
                <span className="text-sm text-gray-200">Outputs</span>
                {!outputsVisible && panelData.outputs.unseenCount > 0 ? (
                  <span className="ml-auto text-xs bg-amber-500 text-gray-900 font-semibold px-2 py-0.5 rounded-full">{panelData.outputs.unseenCount} new</span>
                ) : null}
              </button>

              {/* Browser engine (#62) — door to the in-app Browser panel at
                  /browser (#51). New tab keeps this voice session alive. */}
              <button onClick={() => { window.open('/browser', '_blank', 'noopener,noreferrer'); setShowMobileMenu(false) }}
                aria-label="Open the Browser engine (opens a new tab)"
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl hover:bg-gray-800 transition-colors text-left">
                <svg className="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9 9 0 100-18 9 9 0 000 18zm0 0a14.5 14.5 0 010-18m0 18a14.5 14.5 0 000-18M3.6 9h16.8M3.6 15h16.8" />
                </svg>
                <span className="text-sm text-gray-200">Browser</span>
                <svg className="ml-auto w-4 h-4 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M14 5h5v5m0-5l-7 7M10 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-4" />
                </svg>
              </button>

              {/* Copy messages */}
              <button onClick={() => { handleCopyAllMessages(); setShowMobileMenu(false) }}
                disabled={messages.length === 0}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl hover:bg-gray-800 transition-colors text-left disabled:opacity-40">
                <svg className="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                </svg>
                <span className="text-sm text-gray-200">Copy All Messages</span>
              </button>

              {/* Meeting — inline input (mobile-friendly, no native prompt).
                  Joined/Joining states mirror the desktop header pill — mobile
                  previously had NO way to leave a meeting. */}
              <div className="w-full px-3 py-2">
                <div className="flex items-center gap-3 mb-2">
                  <svg className="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d={MEETING_ICON_PATH} />
                  </svg>
                  <span className="text-sm text-gray-200">
                    {meetingStatus === 'joined' ? 'In meeting' : meetingStatus === 'joining' ? 'Joining meeting…' : 'Join a meeting'}
                  </span>
                </div>
                {meetingStatus === 'joined' ? (
                  <button onClick={() => { handleLeaveMeeting(); setShowMobileMenu(false) }}
                    className="w-full min-h-11 py-2.5 text-sm bg-green-500/15 text-green-400 border border-green-500/30 rounded hover:bg-red-500/20 hover:text-red-400 hover:border-red-500/30 transition-colors">
                    Leave meeting
                  </button>
                ) : meetingStatus === 'joining' ? (
                  <div className="w-full py-2.5 text-sm text-center text-yellow-400 bg-yellow-500/10 border border-yellow-500/30 rounded">
                    Bot is joining…
                  </div>
                ) : (
                  <>
                    <input
                      type="url"
                      value={meetingUrlInput}
                      onChange={(e) => setMeetingUrlInput(e.target.value)}
                      placeholder="Paste Zoom or Google Meet URL"
                      data-testid="join-meeting-mobile"
                      className="w-full px-2 py-2 text-base bg-gray-950 border border-gray-700 rounded text-gray-200 placeholder-gray-600 focus:outline-none focus:border-amber-500"
                    />
                    <button
                      onClick={() => { if (meetingUrlInput.trim()) { handleJoinMeeting(meetingUrlInput.trim()); setMeetingUrlInput(''); setShowMobileMenu(false) } }}
                      disabled={!meetingUrlInput.trim()}
                      className="mt-2 w-full min-h-11 py-2.5 text-sm bg-amber-500/20 text-amber-400 rounded hover:bg-amber-500/30 transition-colors disabled:opacity-50"
                    >
                      Send bot to meeting
                    </button>
                  </>
                )}
              </div>

              {/* Audio — inline mic/speaker pickers + test tone (Phase C). Lives
                  in-place here on mobile instead of a separate floating overlay. */}
              <div className="w-full px-3 py-2">
                <div className="flex items-center gap-3 mb-2">
                  <svg className="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072M18.364 5.636a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
                  </svg>
                  <span className="text-sm text-gray-200">Audio</span>
                </div>
                <AudioControls compact />
              </div>

              {/* No Disconnect row (3-6-9, 2026-10-24): the red End pill is a
                  permanent primary control in the composer strip, so a tray
                  duplicate would be dead weight. */}
            </div>
          </div>
        </div>
      )}

      {/* Header-less Agents/Skills panels — driven by the burger sheet's
          Agents/Skills rows via requestOpen. Rendered at top level (not inside
          the sheet) so they survive the sheet closing; their panels are the
          standard viewport-anchored mobile popovers. */}
      <AgentsPopover agents={namedAgents} roles={agentRoles} activity={backgroundFlows} disabled={!agentConnected}
        yours={userAgentRows}
        onSaveAgent={handleSaveAgent} onDeleteAgent={handleDeleteAgent} onSetAgentEnabled={handleSetAgentEnabled} getPrompt={getAgentPrompt}
        requestOpen={agentsOpenReq} hideTrigger />
      <SkillsPopover
        disabled={!agentConnected}
        store={skillStore}
        showAddSkill={showAddSkill}
        setShowAddSkill={setShowAddSkill}
        newSkillName={newSkillName}
        setNewSkillName={setNewSkillName}
        newSkillContent={newSkillContent}
        setNewSkillContent={setNewSkillContent}
        requestOpen={skillsOpenReq} hideTrigger
      />

      {/* Files Explorer Modal */}
      <FilesExplorerModal
        isOpen={isFilesModalOpen}
        onClose={() => setIsFilesModalOpen(false)}
        files={generatedFiles}
        selectedFilePath={selectedFilePath}
        onSelectFile={setSelectedFilePath}
        onCopyFile={handleCopyFile}
        onCopyAll={handleCopyAllFiles}
        fileCopyFeedback={fileCopyFeedback}
        favoritePaths={favoritePaths}
        onToggleFavorite={handleToggleFavoriteWithNote}
        onRemoveFavorite={removeFavorite}
        onRegenerate={regenerateFile}
        onReloadFile={reloadFile}
      />
    </PanelDataProvider>
  )
}

/**
 * Default export. VoiceRoom is now a thin adapter — the LiveKitRoom
 * wrapper and all session callbacks live in ChatSessionProvider
 * (see app/chat/layout.tsx). This component is rendered INSIDE the
 * provider's <LiveKitRoom>, so VoiceRoomInner's useRoomContext /
 * useLocalParticipant / useDataChannel hooks work without any
 * prop-drilled connection info.
 */
export default function VoiceRoom({ waitingMode }: VoiceRoomProps) {
  const { disconnect, markAgentReady, markAuthRequired, markAuthResolved, markAuthInProgress, markVoiceActivity, checkRoom, registerChat, sendUserText, composerDraft, seedSent, liveSessionId, agentUrl, seedPrompt, isController } =
    useChatSession()
  // The session this chat mounts into, read once per mount: on a fresh load it
  // is the launch value; a remount after an in-place switch gets the live one,
  // so the cache paint, hydration and prior_messages guard follow the session
  // the agent is running (#149), not the one the page opened with.
  const [preSelectedSessionId] = useState(liveSessionId)

  return (
    <VoiceRoomInner
      onDisconnect={disconnect}
      onAgentReady={markAgentReady}
      onAuthRequired={markAuthRequired}
      onAuthResolved={markAuthResolved}
      onAuthInProgress={markAuthInProgress}
      onVoiceActivity={markVoiceActivity}
      onRoomCheck={checkRoom}
      registerChat={registerChat}
      sendUserText={sendUserText}
      composerDraft={composerDraft}
      seedSent={seedSent}
      waitingMode={waitingMode}
      preSelectedSessionId={preSelectedSessionId}
      agentUrl={agentUrl}
      seedPrompt={seedPrompt}
      isController={isController}
    />
  )
}

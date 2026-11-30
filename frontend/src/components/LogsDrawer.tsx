'use client'

import React, { useState, useEffect, useRef, useCallback } from 'react'
import { clampDrawerHeight, defaultDrawerHeight, DRAWER_DEFAULT_HEIGHT } from '@/lib/drawer-height'
import { redactSecrets } from '../lib/redactSecrets'
import { isLgViewport } from '@/lib/nav-scroll-lock'
import { MarkdownMessage } from './MarkdownMessage'

// ---------------------------------------------------------------------------
// Machine-chip health thresholds — edit these to calibrate live
// ---------------------------------------------------------------------------
// RAM usage tiers (percent of total)
const RAM_AMBER = 70   // >= this → amber
const RAM_RED   = 85   // >= this → red


interface ToolMeta {
  tool: string
  status?: 'running' | 'completed'
  filePath?: string
  fileName?: string
  command?: string
  pattern?: string
  url?: string
  description?: string
  linesAdded?: number
  linesRemoved?: number
  editCount?: number
  diff?: string
  agentRole?: string
}

interface LogMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: Date
  toolName?: string
  toolMeta?: ToolMeta
}

// Role initial(s) avatar used by every role pill.
// Sits inside a small circle; inherits currentColor from the pill's text-* class.
const ProfileAvatar = ({ initials }: { initials: string }) => (
  <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-current/20 shrink-0">
    <span className="text-[9px] font-bold leading-none" aria-hidden="true">{initials}</span>
  </span>
)

// Derive display initials from any role/name string.
// Known built-ins that would otherwise collide are overridden explicitly;
// everything else gets the first two letters (uppercased) of the name, or
// just the first letter when the name is a single character.
function deriveInitials(role: string): string {
  const overrides: Record<string, string> = {
    main:         'M',
    orchestrator: 'M',
    writer:       'W',
    researcher:   'Rs',
    reasoner:     'Rn',
  }
  if (overrides[role]) return overrides[role]
  const clean = role.trim()
  if (clean.length <= 1) return clean.toUpperCase()
  return (clean[0] + clean[1]).toUpperCase()
}

// Map an agentRole to a className and initials for the color-coded avatar+name chip.
// Known roles get their own brand color; any unknown/custom role falls back to a
// neutral slate chip so it still renders correctly instead of breaking or going blank.
function agentPillStyle(role: string | undefined): { className: string; initials: string } | null {
  if (!role) return null
  const colorMap: Record<string, string> = {
    main:         'bg-gray-500/20 text-gray-300 border border-gray-500/30',
    orchestrator: 'bg-gray-500/20 text-gray-400 border border-gray-500/30',
    researcher:   'bg-blue-500/20 text-blue-300 border border-blue-500/30',
    writer:       'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30',
    reasoner:     'bg-violet-500/20 text-violet-300 border border-violet-500/30',
    reviewer:     'bg-rose-500/20 text-rose-300 border border-rose-500/30',
    tester:       'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30',
    planner:      'bg-amber-500/20 text-amber-300 border border-amber-500/30',
    steward:      'bg-lime-500/20 text-lime-300 border border-lime-500/30',
  }
  const className = colorMap[role] ?? 'bg-slate-500/20 text-slate-300 border border-slate-500/30'
  return { className, initials: deriveInitials(role) }
}

export interface BackgroundFlow {
  agentId: string
  agentType: string
  status: string
  artifact?: string
  task?: string        // the instruction/prompt the sub-agent was dispatched with (shown while running)
  lastMessage?: string // latest live activity while running (from the sub-agent's tool stream)
}

export interface ProcessInfo {
  pid: number
  name: string
  rssMb: number
}

export interface MachineData {
  processes: ProcessInfo[]
  totalCount?: number
  memory: { usedMb: number; totalMb: number; freeMb: number }
}

interface LogsDrawerProps {
  messages: LogMessage[]
  onCircleBack?: (noteText: string) => void
  onLike?: (noteText: string) => void
  onDislike?: (noteText: string) => void
  backgroundFlows?: BackgroundFlow[]
  onStopDispatch?: (agentId: string) => void
  machineData?: MachineData
  agentMemory?: { totalMb: number; usedMb: number; availableMb: number; usedPct: number; processRssMb: number }
  onMachineTabActive?: (active: boolean) => void
  ideState?: 'stopped' | 'starting' | 'running'
  ideUrl?: string
  onEditorOpen?: () => void
  /** The session's approvals picker, shown in this row so the composer keeps one row of chrome. */
  approvals?: React.ReactNode
  onEditorStop?: () => void
  onEditorRestart?: () => void
  // Live chip data — fed by VoiceRoom's always-on polls (independent of which tab is active)
  machineChipRamPct?: number   // 0-100 integer
  machineChipProcCount?: number // total process count
  ideError?: string | null
  /** Bump to open the drawer on its Machine tab (the phone menu's Machine row). */
  requestOpen?: number
  /** The tab `requestOpen` opens on (default Machine). */
  requestTab?: 'machine' | 'browser'
  /** A permission prompt is waiting: below lg the sheet closes so its backdrop never hides the prompt. */
  promptPending?: boolean
}

// Map a tool to a { verb, icon } for the review card. Verb is past-tense so
// the log reads like a changelog ("Edited VoiceRoom.tsx", "Ran build").
// `isCommand` marks the shell tools, whose body gets a terminal affordance — the
// only per-kind presentation difference the card needs, so the kind is derived
// here from the tool name rather than in a second switch that must stay in sync.
function toolVisual(tool: string): { verb: string; icon: React.ReactNode; isCommand?: boolean } {
  const t = tool.toLowerCase()
  const stroke = { fill: 'none' as const, viewBox: '0 0 24 24', stroke: 'currentColor', strokeWidth: 2 }
  if (t === 'read' || t === 'notebookread') return {
    verb: 'Read',
    icon: <svg className="w-3.5 h-3.5" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>,
  }
  if (t === 'edit' || t === 'multiedit' || t === 'notebookedit') return {
    verb: 'Edited',
    icon: <svg className="w-3.5 h-3.5" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>,
  }
  if (t === 'write') return {
    verb: 'Wrote',
    icon: <svg className="w-3.5 h-3.5" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M9 13h6m-3-3v6m5 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>,
  }
  if (t === 'bash') return {
    verb: 'Ran',
    icon: <svg className="w-3.5 h-3.5" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>,
    isCommand: true,
  }
  if (t === 'grep' || t === 'glob') return {
    verb: 'Searched',
    icon: <svg className="w-3.5 h-3.5" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>,
  }
  if (t === 'webfetch' || t === 'websearch') return {
    verb: t === 'websearch' ? 'Searched' : 'Fetched',
    icon: <svg className="w-3.5 h-3.5" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /><path strokeLinecap="round" strokeLinejoin="round" d="M3.6 9h16.8M3.6 15h16.8M12 3a15 15 0 010 18M12 3a15 15 0 000 18" /></svg>,
  }
  return {
    verb: tool,
    icon: <svg className="w-3.5 h-3.5" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6l4 2" /><circle cx="12" cy="12" r="9" /></svg>,
  }
}

// Render a unified diff (createPatch output) with red/green line coloring,
// like Claude's Edit review. Header lines are dropped; @@ hunks are dimmed.
function DiffView({ diff }: { diff: string }) {
  const lines = diff.split('\n').filter((l) => {
    return !(l.startsWith('Index:') || l.startsWith('===') || l.startsWith('--- ') || l.startsWith('+++ '))
  })
  return (
    <pre className="mt-1.5 max-h-56 max-w-full overflow-x-auto overflow-y-auto rounded-md bg-gray-950/70 border border-gray-800 p-2 text-[10.5px] leading-relaxed font-mono">
      {lines.map((l, i) => {
        const isAdd = l.startsWith('+')
        const isDel = l.startsWith('-')
        const isHunk = l.startsWith('@@')
        return (
          <div
            key={i}
            className={
              isHunk ? 'text-cyan-400/70'
              : isAdd ? 'text-emerald-300 bg-emerald-500/10'
              : isDel ? 'text-red-300 bg-red-500/10'
              : 'text-gray-500'
            }
          >
            {l || ' '}
          </div>
        )
      })}
    </pre>
  )
}

// Body content thresholds for the expand/collapse affordance.
// A preview is shown when content exceeds either limit; tapping reveals the full text.
const BODY_PREVIEW_LINES = 6    // lines — wrap-aware approximate
const BODY_PREVIEW_CHARS = 300  // characters

function ToolLogCard({ msg, onCircleBack, onLike, onDislike }: { msg: LogMessage; onCircleBack?: (noteText: string) => void; onLike?: (noteText: string) => void; onDislike?: (noteText: string) => void }) {
  const [detailOpen, setDetailOpen] = useState(false)
  const [bodyExpanded, setBodyExpanded] = useState(false)
  const [liked, setLiked] = useState(false)
  const [disliked, setDisliked] = useState(false)
  const [bookmarked, setBookmarked] = useState(false)
  const [copied, setCopied] = useState(false)
  const meta = msg.toolMeta!
  const { verb, icon, isCommand } = toolVisual(meta.tool)
  const running = meta.status === 'running'

  // The primary display target: prefer the human-readable name/description,
  // fall back to command/pattern/url. Used in the card body and copy payload.
  const displayName = meta.fileName || meta.description || meta.pattern || meta.url || meta.command
  const hasDetail = !!(meta.diff || meta.filePath)
  const showStats = (meta.linesAdded ?? 0) > 0 || (meta.linesRemoved ?? 0) > 0
  const pill = agentPillStyle(meta.agentRole)

  // Build the readable body text that goes into the card body.
  // Priority: command (for bash/grep/etc.) > filePath > displayName fallback.
  // The body is what the user actually cares about reading.
  const bodyLines: string[] = []
  if (meta.filePath) bodyLines.push(meta.filePath)
  if (meta.command && meta.command !== meta.filePath) bodyLines.push(meta.command)
  else if (!meta.command && displayName && displayName !== meta.filePath) bodyLines.push(displayName)
  const bodyText = redactSecrets(bodyLines.join('\n'))

  // Decide if we need a "show more" affordance for the body text.
  // We use a simple heuristic: line count or character count exceeds thresholds.
  const bodyLineCount = bodyText.split('\n').length
  const bodyNeedsExpand = bodyText.length > BODY_PREVIEW_CHARS || bodyLineCount > BODY_PREVIEW_LINES
  const bodyPreview = bodyNeedsExpand
    ? bodyText.split('\n').slice(0, BODY_PREVIEW_LINES).join('\n').substring(0, BODY_PREVIEW_CHARS)
    : bodyText
  const shownBody = bodyExpanded ? bodyText : bodyPreview

  function toggleLike() {
    const next = !liked
    setLiked(next)
    if (next) {
      setDisliked(false)
      if (onLike) {
        // CAP the detail: a step whose command/output is huge (e.g. a `cat >> file` heredoc
        // that embeds a whole report) would otherwise send tens of KB back as a user message,
        // blowing the recall hot path and stalling the turn. A short reference is all the agent
        // needs to know WHICH step was liked.
        const rawDetail = meta.command || meta.filePath || meta.description || meta.pattern || meta.url || '(no further detail)'
        const detail = rawDetail.length > 200 ? rawDetail.slice(0, 200) + ' …' : rawDetail
        const noteText = `[liked] The user liked this step: ${verb} ${displayName ?? '(unknown)'}. Details: ${detail}. Positive signal — keep doing this kind of thing.`
        onLike(redactSecrets(noteText))
      }
    }
  }

  function toggleDislike() {
    const next = !disliked
    setDisliked(next)
    if (next) {
      setLiked(false)
      if (onDislike) {
        const detail: string[] = []
        if (meta.command) detail.push(meta.command)
        if (meta.filePath) detail.push(meta.filePath)
        if (meta.description) detail.push(meta.description)
        if (meta.diff) detail.push(meta.diff.substring(0, 500))
        const detailStr = detail.length > 0 ? detail.join(' | ') : '(no further detail)'
        const noteText = `[disliked] The user flagged this step as not what they wanted: ${verb} ${displayName ?? '(unknown)'}. Details: ${detailStr}. Acknowledge this naturally, and if it was an edit, OFFER to undo/revert it and ask before doing so — do NOT auto-revert.`
        onDislike(redactSecrets(noteText))
      }
    }
  }

  function toggleBookmark() {
    const next = !bookmarked
    setBookmarked(next)
    if (next && onCircleBack) {
      const detail: string[] = []
      if (meta.filePath) detail.push(meta.filePath)
      if (meta.command) detail.push(meta.command)
      if (meta.description) detail.push(meta.description)
      if (meta.pattern) detail.push(`Pattern: ${meta.pattern}`)
      if (meta.url) detail.push(`URL: ${meta.url}`)
      const detailStr = detail.length > 0 ? detail.join(' | ') : '(no further detail)'
      const noteText = `[circle-back] The user flagged this step to revisit after the current main objectives: ${verb} ${displayName ?? '(unknown)'}. Details: ${detailStr}. Acknowledge this naturally in conversation and try to reflect on WHY they might want to revisit it — don't just log it.`
      onCircleBack(redactSecrets(noteText))
    }
  }

  function copyRow() {
    const header = displayName ? `[${verb}] ${displayName}` : `[${verb}]`
    const body: string[] = []
    if (meta.filePath && meta.filePath !== displayName) body.push(meta.filePath)
    if (meta.command) body.push(meta.command)
    if (meta.description && meta.description !== displayName) body.push(meta.description)
    if (meta.pattern && meta.pattern !== displayName) body.push(`Pattern: ${meta.pattern}`)
    if (meta.url && meta.url !== displayName) body.push(`URL: ${meta.url}`)
    if (meta.diff) body.push(meta.diff)
    const text = body.length > 0 ? `${header}\n\n${body.join('\n\n')}` : header
    navigator.clipboard.writeText(redactSecrets(text)).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }

  return (
    <div className="rounded-xl border border-gray-700/50 bg-gray-800/60 shadow-sm overflow-hidden max-w-full">

      {/* ── CARD HEADER: who did this + when ───────────────────────────── */}
      <div className="flex items-center gap-2 px-3 pt-3 pb-1.5">
        {/* Agent role chip — left side, grouped with the action */}
        {pill && (
          <span title={meta.agentRole} className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] whitespace-nowrap shrink-0 ${pill.className}`}>
            <ProfileAvatar initials={pill.initials} />
            <span className="font-semibold">{meta.agentRole}</span>
          </span>
        )}

        {/* Tool icon + verb — immediately after agent chip; amber tint when running */}
        <span className={`shrink-0 ${running ? 'text-amber-400' : 'text-gray-400'}`}>{icon}</span>
        <span className="text-[11px] font-semibold text-gray-300 shrink-0">{verb}</span>
        {running && (
          <svg className="w-3 h-3 animate-spin text-amber-400/70 shrink-0" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
        )}

        {/* Spacer */}
        <span className="flex-1" />

        {/* Timestamp — right-most */}
        <span className="text-[10px] text-gray-500 tabular-nums shrink-0">
          {msg.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </span>
      </div>

      {/* ── CARD BODY: readable content — the main event ───────────────── */}
      <div className="px-3 pb-2">
        {/* Primary display name (filename, URL, description) shown as a label if it differs from the body */}
        {displayName && displayName !== meta.command && displayName !== meta.filePath && (
          <div className="text-[11px] text-amber-300/90 font-medium mb-1 break-all leading-snug">
            {redactSecrets(displayName)}
          </div>
        )}

        {/* Body: command / filePath — the substantive content.
            Shell commands get a terminal affordance (a $ prompt in a dark mono
            block) so they read as something that was run, not generic text (#86). */}
        {bodyText ? (
          <div>
            {isCommand ? (
              <pre className="flex gap-2 rounded-md bg-gray-950/70 border border-gray-800 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-emerald-200/90 whitespace-pre-wrap break-all">
                <span className="select-none text-gray-500 shrink-0" aria-hidden="true">$</span>
                {/* Clamp the text span, not the flex row: line-clamp forces
                    display:-webkit-box, which would fight the row's own flex. */}
                <span className={`min-w-0 ${!bodyExpanded && bodyNeedsExpand ? 'line-clamp-6' : ''}`}>{shownBody}</span>
              </pre>
            ) : (
              <pre className={`font-mono text-[11px] leading-relaxed text-gray-200 whitespace-pre-wrap break-all ${!bodyExpanded && bodyNeedsExpand ? 'line-clamp-6' : ''}`}>
                {shownBody}
              </pre>
            )}
            {bodyNeedsExpand && (
              <button
                onClick={() => setBodyExpanded((v) => !v)}
                className="mt-0.5 text-[10px] text-violet-400 hover:text-violet-300 transition-colors"
              >
                {bodyExpanded ? 'Show less' : 'Show more'}
              </button>
            )}
          </div>
        ) : null}

        {/* Diff stats inline with body */}
        {showStats && (
          <div className="flex items-center gap-1.5 mt-1 text-[10px] font-mono">
            {(meta.linesAdded ?? 0) > 0 && <span className="text-emerald-400">+{meta.linesAdded}</span>}
            {(meta.linesRemoved ?? 0) > 0 && <span className="text-red-400">-{meta.linesRemoved}</span>}
            {meta.editCount && meta.editCount > 1 && (
              <span className="text-gray-500">{meta.editCount} edits</span>
            )}
          </div>
        )}
        {/* Edit count alone (no stat lines) */}
        {!showStats && meta.editCount && meta.editCount > 1 && (
          <div className="mt-0.5 text-[10px] text-gray-500">{meta.editCount} edits</div>
        )}
      </div>

      {/* ── DIFF / DETAIL BLOCK: collapsible, shown below body ─────────── */}
      {detailOpen && hasDetail && (
        <div className="px-3 pb-2.5 border-t border-gray-700/30 pt-2">
          {meta.filePath && !bodyText.includes(meta.filePath) && (
            <div className="text-[10px] font-mono text-gray-500 break-all mb-1">{meta.filePath}</div>
          )}
          {meta.diff && <DiffView diff={redactSecrets(meta.diff)} />}
        </div>
      )}

      {/* ── ACTIONS ROW: secondary, tucked bottom-right ─────────────────── */}
      <div className="flex items-center justify-end gap-0 px-2 pb-1.5 pt-0">
        {/* Expand diff/detail chevron — only when there is a diff or filePath detail beyond what body already shows */}
        {hasDetail && (
          <button
            onClick={() => setDetailOpen((v) => !v)}
            title={detailOpen ? 'Collapse detail' : 'Expand diff / detail'}
            className="flex items-center justify-center w-8 h-8 rounded transition-colors text-gray-400 hover:text-gray-300 hover:bg-gray-700/40"
          >
            <svg className={`w-4 h-4 transition-transform ${detailOpen ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}

        {/* Copy */}
        <button
          onClick={copyRow}
          title="Copy"
          className="flex items-center justify-center w-8 h-8 rounded transition-colors text-gray-400 hover:text-gray-300 hover:bg-gray-700/40"
        >
          {copied ? (
            <svg className="w-4 h-4 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          ) : (
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
          )}
        </button>

        {/* Like */}
        <button
          onClick={toggleLike}
          title={liked ? 'Unlike' : 'Like'}
          className={`flex items-center justify-center w-8 h-8 rounded transition-colors hover:bg-gray-700/40 ${liked ? 'text-pink-400' : 'text-gray-400 hover:text-pink-400'}`}
        >
          <svg className="w-4 h-4" fill={liked ? 'currentColor' : 'none'} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
          </svg>
        </button>

        {/* Dislike */}
        <button
          onClick={toggleDislike}
          title={disliked ? 'Remove dislike' : 'Dislike'}
          className={`flex items-center justify-center w-8 h-8 rounded transition-colors hover:bg-gray-700/40 ${disliked ? 'text-red-400' : 'text-gray-400 hover:text-red-400'}`}
        >
          <svg className="w-4 h-4" fill={disliked ? 'currentColor' : 'none'} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M10 14H5.236a2 2 0 01-1.789-2.894l3.5-7A2 2 0 018.736 3h4.018a2 2 0 01.485.06l3.76.94m-7 10v5a2 2 0 002 2h.096c.5 0 .905-.405.905-.904 0-.715.211-1.413.608-2.008L17 13V4m-7 10h2m5-10h2a2 2 0 012 2v6a2 2 0 01-2 2h-2.5" />
          </svg>
        </button>

        {/* Bookmark / circle-back */}
        <button
          onClick={toggleBookmark}
          title={bookmarked ? 'Remove circle-back' : 'Circle back to this'}
          className={`flex items-center justify-center w-8 h-8 rounded transition-colors hover:bg-gray-700/40 ${bookmarked ? 'text-amber-400' : 'text-gray-400 hover:text-amber-400'}`}
        >
          <svg className="w-4 h-4" fill={bookmarked ? 'currentColor' : 'none'} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" />
          </svg>
        </button>
      </div>
    </div>
  )
}

// FlowResultText — a finished sub-agent's result, shown readable instead of
// truncated to one line mid-sentence (#86).
//
// SECURITY: the result is agent-authored text that can quote a file, a command or
// an env block, so it goes through redactSecrets like every other body in this
// drawer. Redaction happens HERE, at render, so a result already carried in state
// from an earlier turn is masked too — not only newly stored ones.
//
// Markdown is RENDERED (the agent writes markdown), not stripped: stripping
// mangled a quoted patch by eating the leading `-` of every removal line, and ate
// one backtick of each fence. The collapse is by HEIGHT, not by slicing the text:
// slicing markdown cuts fences open, so a long result rendered its tail as a
// stray code block and a cut ```mermaid fence rendered a syntax-error box while
// still collapsed. The Log tab's own preview thresholds decide only whether the
// affordance appears, with their own expand state per row.
function FlowResultText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const safe = redactSecrets(text)
  const needsExpand = safe.length > BODY_PREVIEW_CHARS || safe.split('\n').length > BODY_PREVIEW_LINES
  const collapsed = needsExpand && !expanded
  return (
    <div className="mt-1">
      {/* Scale the shared markdown renderer down to this drawer's 11px type. */}
      <div
        title={collapsed ? safe : undefined}
        className={`text-[11px] leading-relaxed [&_p]:my-1 [&_p]:text-[11px] [&_li]:text-[11px] [&_ul]:my-1 [&_ol]:my-1 [&_h1]:text-[13px] [&_h2]:text-[12px] [&_h3]:text-[11px] [&_h1]:mt-1 [&_h2]:mt-1 [&_h3]:mt-1 ${collapsed ? 'max-h-28 overflow-hidden' : ''}`}
      >
        <MarkdownMessage content={safe} />
      </div>
      {needsExpand && (
        <button
          onClick={() => setExpanded((v) => !v)}
          className="mt-0.5 text-[10px] text-violet-400 hover:text-violet-300 transition-colors"
        >
          {expanded ? 'Show less' : 'Show full result'}
        </button>
      )}
    </div>
  )
}

// Code editor status dot, label and icon, shared by the header chip, the Machine tab's
// editor row and the phone menu's Code editor row.
export const IDE_DOT_CLASS = { running: 'bg-emerald-400', starting: 'bg-amber-400 animate-pulse', stopped: 'bg-gray-600' } as const
export const IDE_STATE_LABEL = { running: 'Running', starting: 'Starting…', stopped: 'Stopped' } as const
export const CODE_ICON_PATH = 'M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4'
// Header chips stay small; the button around each is a 44px tap target on phones and touch screens.
export const HEADER_TAP_TARGET = 'max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11'

// ---------------------------------------------------------------------------
// MachineChipBadge — compact RAM% + process-count badge for the Machine tab chip.
// Color tier = worst of RAM and process signals.
// Pulses in red state only, static in amber, calm in green/absent.
// ---------------------------------------------------------------------------
type HealthTier = 'green' | 'amber' | 'red'

function ramTier(pct: number): HealthTier {
  if (pct >= RAM_RED) return 'red'
  if (pct >= RAM_AMBER) return 'amber'
  return 'green'
}


const TIER_DOT_CLASS: Record<HealthTier, string> = {
  green: 'bg-emerald-400',
  amber: 'bg-amber-400',
  red:   'bg-red-500 animate-pulse',
}

const TIER_TEXT_CLASS: Record<HealthTier, string> = {
  green: 'text-emerald-400',
  amber: 'text-amber-400',
  red:   'text-red-400',
}

export function MachineChipBadge({ ramPct, procCount }: { ramPct: number; procCount: number }) {
  const tier = ramTier(ramPct)
  return (
    <span
      title={`${ramPct}% of the machine's RAM in use · ${procCount} processes running`}
      className={`inline-flex items-center gap-1 ml-1 px-1.5 py-0.5 rounded-full bg-gray-800 border border-gray-700/70 text-[9px] font-semibold leading-none ${TIER_TEXT_CLASS[tier]}`}>
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${TIER_DOT_CLASS[tier]}`} />
      {/* Labelled so every number on screen says what it is (#86) */}
      <span className="text-gray-400 font-normal">RAM</span>
      <span className="tabular-nums">{ramPct}%</span>
      {/* Phones keep the dot and RAM %; the process count waits for the Machine tab */}
      <span className="max-sm:hidden text-gray-600 font-normal">·</span>
      <span className="max-sm:hidden tabular-nums">{procCount}</span>
      <span className="max-sm:hidden text-gray-400 font-normal">proc</span>
    </span>
  )
}

export function LogsDrawer({ messages, onCircleBack, onLike, onDislike, backgroundFlows, onStopDispatch, machineData, agentMemory, onMachineTabActive, ideState = 'stopped', ideUrl, onEditorOpen, onEditorStop, onEditorRestart, machineChipRamPct, machineChipProcCount, ideError, approvals, requestOpen, requestTab = 'machine', promptPending }: LogsDrawerProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<'log' | 'running' | 'machine' | 'browser'>('log')
  useEffect(() => {
    if (!requestOpen) return
    setActiveTab(requestTab)
    setIsOpen(true)
  }, [requestOpen, requestTab])
  // Below lg the drawer is a modal sheet over the chat (backdrop, Esc, focus moves
  // into it); from lg up it stays an inline panel.
  const [asSheet, setAsSheet] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!isOpen) return
    const sheet = !isLgViewport(window.innerWidth)
    setAsSheet(sheet)
    if (sheet) closeRef.current?.focus()
  }, [isOpen])
  // The sheet's backdrop would cover the transcript's approval card, the approvals
  // picker and End: a waiting prompt closes it.
  useEffect(() => {
    if (promptPending && !isLgViewport(window.innerWidth)) setIsOpen(false)
  }, [promptPending])
  // Below lg the drawer is a sheet over the chat: Esc closes it like the backdrop.
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isLgViewport(window.innerWidth)) setIsOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen])
  const [lastSeenCount, setLastSeenCount] = useState(0)
  const [showJumpPill, setShowJumpPill] = useState(false)
  const [drawerHeight, setDrawerHeight] = useState(() =>
    typeof window === 'undefined' ? DRAWER_DEFAULT_HEIGHT : defaultDrawerHeight(window.innerHeight))
  // Until the user drags, the drawer follows the viewport (rotation, URL bar, split
  // view); after a drag it keeps the dragged height, clamped to each new viewport
  // from that height, so a keyboard opening and closing gives it back.
  const userHeightRef = useRef<number | null>(null)
  useEffect(() => {
    const fit = () => setDrawerHeight(userHeightRef.current != null ? clampDrawerHeight(userHeightRef.current, window.innerHeight) : defaultDrawerHeight(window.innerHeight))
    window.addEventListener('resize', fit)
    window.addEventListener('orientationchange', fit)
    return () => { window.removeEventListener('resize', fit); window.removeEventListener('orientationchange', fit) }
  }, [])
  const scrollRef = useRef<HTMLDivElement>(null)
  const isAtBottomRef = useRef(true)
  const dragStartRef = useRef<{ y: number; height: number } | null>(null)

  const handleDragHandlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    dragStartRef.current = { y: e.clientY, height: drawerHeight }
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
  }

  const handleDragHandlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return
    // Dragging UP (negative delta) grows the drawer; dragging DOWN shrinks it
    const delta = dragStartRef.current.y - e.clientY
    userHeightRef.current = clampDrawerHeight(dragStartRef.current.height + delta, window.innerHeight)
    setDrawerHeight(userHeightRef.current)
  }

  const handleDragHandlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    dragStartRef.current = null
    e.currentTarget.releasePointerCapture(e.pointerId)
  }

  // Notify parent when Machine tab becomes active so it can start/stop polling
  useEffect(() => {
    onMachineTabActive?.(isOpen && activeTab === 'machine')
  }, [isOpen, activeTab, onMachineTabActive])

  const unreadCount = messages.length - lastSeenCount

  // Track whether the user is near the bottom so auto-scroll doesn't yank them
  // back while they are reading earlier entries.
  const handleScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    isAtBottomRef.current = isAtBottom
    if (isAtBottom) setShowJumpPill(false)
  }, [])

  useEffect(() => {
    if (isOpen) {
      setLastSeenCount(messages.length)
      if (scrollRef.current) {
        // Only auto-scroll to the newest entry when the user is already at/near
        // the bottom. If they have scrolled up to read history, leave them there.
        if (isAtBottomRef.current) {
          scrollRef.current.scrollTop = scrollRef.current.scrollHeight
        } else {
          // New entry arrived while scrolled up — show the jump pill.
          setShowJumpPill(true)
        }
      }
    }
  }, [messages, isOpen])

  // When the Log tab becomes active (tab switch or drawer open on Log tab),
  // jump to the bottom so the user lands on the most recent entries.
  useEffect(() => {
    if (isOpen && activeTab === 'log' && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
      isAtBottomRef.current = true
      setShowJumpPill(false)
    }
  }, [isOpen, activeTab])

  return (
    <div className="border-t border-gray-700/50">
      {/* Header row: the toggle, the approvals picker, and from sm up the code editor
          and machine usage, reachable without opening the drawer or the Machine tab.
          On phones those two live in the menu sheet, so the toggle keeps its label. */}
      <div className="flex items-center gap-2 pr-3 hover:bg-gray-800/50 transition-colors">
      <button
        onClick={() => {
          setIsOpen(!isOpen)
          if (!isOpen) setLastSeenCount(messages.length)
        }}
        aria-expanded={isOpen}
        className="flex-1 min-w-0 overflow-hidden flex items-center gap-2 pl-4 py-2.5 text-xs text-gray-400 hover:text-gray-200 transition-colors text-left"
      >
          <svg className={`w-3 h-3 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
          <span className="truncate">Activity log</span>
          {unreadCount > 0 && !isOpen && (
            <span className="bg-violet-500/20 text-violet-300 px-1.5 py-0.5 rounded-full text-[10px]">
              {unreadCount}
            </span>
          )}
      </button>
      {approvals}
      {onEditorOpen && (
        <button
          onClick={onEditorOpen}
          disabled={ideState === 'starting'}
          title={ideState === 'running' ? 'Open the code editor in a new tab' : ideState === 'starting' ? 'Code editor starting…' : 'Start the code editor'}
          aria-label={`Code editor (${ideState})`}
          className={`group shrink-0 max-sm:hidden flex items-center ${HEADER_TAP_TARGET} text-[11px] text-gray-300 hover:text-ink disabled:opacity-60 transition-colors`}
        >
          <span className="flex items-center gap-1.5 rounded-full border border-gray-700/60 px-2 py-1 group-hover:bg-gray-700/50">
            <span className={`w-1.5 h-1.5 rounded-full ${IDE_DOT_CLASS[ideState]}`} />
            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d={CODE_ICON_PATH} /></svg>
            <span>Code</span>
          </span>
        </button>
      )}
      {typeof machineChipRamPct === 'number' && typeof machineChipProcCount === 'number' && (
        <button onClick={() => { setActiveTab('machine'); setIsOpen(true) }} title="Open the Machine tab" aria-label={`Open the Machine tab (RAM ${machineChipRamPct}%, ${machineChipProcCount} processes)`} className={`shrink-0 max-sm:hidden ${HEADER_TAP_TARGET} flex items-center`}>
          <MachineChipBadge ramPct={machineChipRamPct} procCount={machineChipProcCount} />
        </button>
      )}
      </div>

      {/* Collapsible panel with three tabs: Log, Running, Machine. Inline under the
          chat from lg up; below lg a bottom sheet over the transcript, so opening it
          never squeezes the chat into a strip. The backdrop and the close button
          shut it, which gives the composer back. */}
      {isOpen && (
        <>
        <div className="lg:hidden fixed inset-0 z-40 bg-black/50" onClick={() => setIsOpen(false)} aria-hidden="true" data-testid="activity-sheet-backdrop" />
        <div className="relative max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-50 max-lg:rounded-t-2xl max-lg:border-t max-lg:border-gray-700 max-lg:bg-gray-900 max-lg:shadow-2xl max-lg:overflow-hidden max-lg:pb-[env(safe-area-inset-bottom)]"
          {...(asSheet ? { role: 'dialog', 'aria-modal': true } : { role: 'region' })} aria-label="Activity log">
          {/* Drag handle — grab this to resize the drawer height */}
          <div
            onPointerDown={handleDragHandlePointerDown}
            onPointerMove={handleDragHandlePointerMove}
            onPointerUp={handleDragHandlePointerUp}
            onPointerCancel={handleDragHandlePointerUp}
            className="flex items-center justify-center w-full h-3 max-lg:h-5 cursor-ns-resize select-none touch-none bg-transparent hover:bg-gray-700/30 transition-colors"
            title="Drag to resize"
            aria-label="Resize activity log"
          >
            <div className="w-8 h-1 rounded-full bg-gray-600/60" />
          </div>

          {/* Tab switcher */}
          {(() => {
            const runningCount = (backgroundFlows ?? []).filter((f) => f.status === 'running').length
            return (
              <div className="flex items-center gap-0 px-3 pt-1 pb-0 border-b border-gray-700/50">
                <button
                  onClick={() => setActiveTab('log')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-t transition-colors ${
                    activeTab === 'log'
                      ? 'text-gray-200 border-b-2 border-violet-400 bg-transparent'
                      : 'text-gray-500 hover:text-gray-300 border-b-2 border-transparent'
                  }`}
                >
                  Log
                </button>
                <button
                  onClick={() => setActiveTab('running')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-t transition-colors ${
                    activeTab === 'running'
                      ? 'text-gray-200 border-b-2 border-violet-400 bg-transparent'
                      : 'text-gray-500 hover:text-gray-300 border-b-2 border-transparent'
                  }`}
                >
                  Running
                  {runningCount > 0 ? (
                    <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-amber-500/80 text-gray-900 text-[9px] font-bold leading-none">
                      {runningCount}
                    </span>
                  ) : (backgroundFlows ?? []).length > 0 ? (
                    <span className="inline-flex items-center justify-center w-1.5 h-1.5 rounded-full bg-gray-600" />
                  ) : null}
                </button>
                <button
                  onClick={() => setActiveTab('machine')}
                  className={`flex items-center px-3 py-1.5 text-xs font-medium rounded-t transition-colors ${
                    activeTab === 'machine'
                      ? 'text-gray-200 border-b-2 border-violet-400 bg-transparent'
                      : 'text-gray-500 hover:text-gray-300 border-b-2 border-transparent'
                  }`}
                >
                  Machine
                </button>
                <button
                  onClick={() => setActiveTab('browser')}
                  className={`flex items-center px-3 py-1.5 text-xs font-medium rounded-t transition-colors ${
                    activeTab === 'browser'
                      ? 'text-gray-200 border-b-2 border-violet-400 bg-transparent'
                      : 'text-gray-500 hover:text-gray-300 border-b-2 border-transparent'
                  }`}
                >
                  Browser
                </button>
                {/* Jump to latest sits in this row, never over a card's own buttons. */}
                {activeTab === 'log' && showJumpPill && (
                  <button
                    onClick={() => {
                      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
                      isAtBottomRef.current = true
                      setShowJumpPill(false)
                    }}
                    className="ml-auto mb-1 flex items-center gap-1 px-2.5 py-1 max-lg:min-h-9 rounded-full bg-amber-500/90 hover:bg-amber-400/90 text-gray-900 text-[11px] font-semibold transition-colors"
                  >
                    Latest
                    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>
                )}
                <button
                  ref={closeRef}
                  onClick={() => setIsOpen(false)}
                  aria-label="Close activity log"
                  title="Close"
                  className={`lg:hidden ${activeTab === 'log' && showJumpPill ? 'ml-1' : 'ml-auto'} shrink-0 flex items-center justify-center min-h-11 min-w-11 -mr-1 rounded-lg text-gray-400 hover:text-gray-200 hover:bg-gray-800/60`}
                >
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              </div>
            )
          })()}

          {/* Log tab content */}
          {activeTab === 'log' && (
              <div
                ref={scrollRef}
                onScroll={handleScroll}
                className="overflow-y-auto overflow-x-hidden px-3 py-2 space-y-2 scrollbar-thin scrollbar-thumb-gray-700 scrollbar-track-transparent bg-gray-900/50"
                style={{ height: drawerHeight }}
              >
                {messages.length === 0 ? (
                  <p className="text-xs text-gray-500 text-center py-2">No activity yet — tool calls, file edits and searches show up here as the agent works.</p>
                ) : (
                  messages.map((msg) =>
                    msg.toolMeta ? (
                      <ToolLogCard key={msg.id} msg={msg} onCircleBack={onCircleBack} onLike={onLike} onDislike={onDislike} />
                    ) : (
                      <div key={msg.id} className="flex items-start gap-2 text-xs px-1">
                        <span className="text-gray-500 shrink-0 font-mono">
                          {msg.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                        </span>
                        {msg.toolName && <span className="text-amber-400/70 shrink-0">[{msg.toolName}]</span>}
                        <span className={`${msg.role === 'system' ? 'text-gray-400' : 'text-gray-300'} break-all`}>
                          {msg.content.length > 200 ? msg.content.substring(0, 200) + '...' : msg.content}
                        </span>
                      </div>
                    )
                  )
                )}
              </div>
          )}

          {/* Running tab content */}
          {activeTab === 'running' && (
            <div
              className="overflow-y-auto overflow-x-hidden px-3 py-2 space-y-1 scrollbar-thin scrollbar-thumb-gray-700 scrollbar-track-transparent bg-gray-900/50"
              style={{ height: drawerHeight }}
            >
              {(() => {
                const flows = backgroundFlows ?? []
                if (flows.length === 0) {
                  return <p className="text-xs text-gray-500 text-center py-2">No background flows — dispatched agents and parallel tasks appear here while they run.</p>
                }
                // Sort: running flows first, completed after
                const sorted = [...flows].sort((a, b) => {
                  if (a.status === 'running' && b.status !== 'running') return -1
                  if (a.status !== 'running' && b.status === 'running') return 1
                  return 0
                })
                return sorted.map((flow) => {
                  const pill = agentPillStyle(flow.agentType)
                  const initials = pill?.initials ?? deriveInitials(flow.agentType)
                  const pillClass = pill?.className ?? 'bg-slate-500/20 text-slate-300 border border-slate-500/30'
                  const isRunning = flow.status === 'running'

                  // The agent chip + status line, shared by both running and done rows.
                  const header = (
                    <>
                      <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium whitespace-nowrap shrink-0 ${pillClass}`}>
                        <ProfileAvatar initials={initials} />
                        {flow.agentType}
                      </span>
                      <span className={`text-[11px] shrink-0 ${isRunning ? 'text-amber-400 animate-pulse' : 'text-emerald-400'}`}>
                        {isRunning ? 'running' : 'done'}
                      </span>
                    </>
                  )

                  // RUNNING: compact single line — live activity (from the sub-agent's tool
                  // stream) if we have it, else the dispatch task. Status is transient here,
                  // so one truncated line is fine; the Stop control sits inline on the right.
                  if (isRunning) {
                    // Redacted like every other agent-authored body in this drawer.
                    const text = redactSecrets(flow.lastMessage || flow.task)
                    const isLive = !!flow.lastMessage
                    const cls = isLive ? 'text-amber-300/90' : 'text-gray-500 italic'
                    return (
                      <div
                        key={flow.agentId}
                        className="flex items-center gap-2 rounded-md border border-gray-700/50 bg-gray-800/40 px-2.5 py-1.5"
                      >
                        {header}
                        {text ? (
                          <span className={`min-w-0 truncate text-[11px] flex-1 ${cls}`} title={text}>
                            {text}
                          </span>
                        ) : <span className="flex-1" />}
                        <button
                          onClick={() => onStopDispatch?.(flow.agentId)}
                          title="Stop this flow"
                          className="shrink-0 flex items-center justify-center w-6 h-6 rounded hover:bg-red-500/20 text-gray-500 hover:text-red-400 transition-colors"
                        >
                          <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
                            <rect x="6" y="6" width="12" height="12" rx="1" />
                          </svg>
                        </button>
                      </div>
                    )
                  }

                  // DONE: the result is the point — show it rendered, wrapping, with an
                  // expand affordance instead of a mid-sentence one-line truncation (#86).
                  // FlowResultText redacts; see its SECURITY note.
                  // Trimmed: MarkdownMessage renders nothing for whitespace-only
                  // content, so a blank result must take the fallback below.
                  const result = (flow.artifact || flow.task)?.trim()
                  return (
                    <div
                      key={flow.agentId}
                      className="rounded-md border border-gray-700/50 bg-gray-800/40 px-2.5 py-1.5"
                    >
                      <div className="flex items-center gap-2">{header}</div>
                      {result
                        ? <FlowResultText text={result} />
                        : <div className="mt-1 text-[11px] text-gray-500 italic">Finished with no result text.</div>}
                    </div>
                  )
                })
              })()}
            </div>
          )}

          {/* Browser tab: the shared browser page, one browser the user and the agent both drive.
              Mounted only while the tab is shown, so closing it hands a taken-over tab back. */}
          {activeTab === 'browser' && (
            <iframe
              src="/browser/embed"
              title="Browser"
              data-testid="drawer-browser"
              allow="clipboard-write"
              className="w-full border-0 bg-neutral-950"
              style={{ height: drawerHeight }}
            />
          )}

          {/* Machine tab content — memory bar + process list (view-only) */}
          {activeTab === 'machine' && (
            <div
              className="overflow-y-auto overflow-x-hidden px-3 py-2 space-y-2 scrollbar-thin scrollbar-thumb-gray-700 scrollbar-track-transparent bg-gray-900/50"
              style={{ height: drawerHeight }}
            >
              {/* Editor row — Codespaces-style status row with lifecycle controls */}
              {(() => {
                const isRunning = ideState === 'running'
                const isStarting = ideState === 'starting'
                const stateLabel = IDE_STATE_LABEL[ideState]
                const stateLabelColor = isRunning ? 'text-emerald-400' : isStarting ? 'text-amber-400' : 'text-gray-500'
                return (
                  <div className="flex items-center gap-2 rounded-md border border-gray-700/50 bg-gray-800/40 px-2.5 py-2">
                    {/* Status dot */}
                    <span className={`shrink-0 w-2 h-2 rounded-full ${IDE_DOT_CLASS[ideState]}`} />
                    {/* Code icon */}
                    <svg className="shrink-0 w-3.5 h-3.5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d={CODE_ICON_PATH} />
                    </svg>
                    {/* Label */}
                    <span className="text-[11px] text-gray-300 font-medium flex-1">Code editor</span>
                    {/* State text */}
                    <span className={`text-[11px] tabular-nums shrink-0 ${stateLabelColor}`}>{stateLabel}</span>
                    {/* Controls */}
                    <span className="flex items-center gap-0.5 shrink-0">
                      {/* Open — starts if stopped, opens URL if running */}
                      <button
                        onClick={onEditorOpen}
                        title={isRunning ? 'Open editor in new tab' : 'Start editor'}
                        disabled={isStarting}
                        className="flex items-center justify-center w-6 h-6 rounded transition-colors text-gray-500 hover:text-gray-200 hover:bg-gray-700/50 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                        </svg>
                      </button>
                      {/* Stop — only when running or starting */}
                      {(isRunning || isStarting) && (
                        <button
                          onClick={onEditorStop}
                          title="Stop editor"
                          className="flex items-center justify-center w-6 h-6 rounded transition-colors text-gray-500 hover:text-red-400 hover:bg-red-500/10"
                        >
                          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
                            <rect x="6" y="6" width="12" height="12" rx="1" />
                          </svg>
                        </button>
                      )}
                      {/* Restart — only when running */}
                      {isRunning && (
                        <button
                          onClick={onEditorRestart}
                          title="Restart editor"
                          className="flex items-center justify-center w-6 h-6 rounded transition-colors text-gray-500 hover:text-amber-400 hover:bg-amber-500/10"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                          </svg>
                        </button>
                      )}
                    </span>
                  </div>
                )
              })()}

              {/* Editor error — shown when ideError is a non-empty string */}
              {ideError && (
                <div className="text-xs text-red-400 px-1 -mt-1">{ideError}</div>
              )}

              {/* Memory bar — prefers the richer agentMemory from /health poll;
                  falls back to memory object carried in the process_list event. */}
              {(() => {
                const mem = agentMemory ?? (machineData?.memory
                  ? { usedMb: machineData.memory.usedMb, totalMb: machineData.memory.totalMb, availableMb: machineData.memory.freeMb, usedPct: Math.round((machineData.memory.usedMb / Math.max(machineData.memory.totalMb, 1)) * 100), processRssMb: 0 }
                  : undefined)
                if (!mem) {
                  return <p className="text-xs text-gray-500 text-center py-2">Waiting for data…</p>
                }
                const barColor = mem.usedPct >= 85 ? 'bg-red-500' : mem.usedPct >= 75 ? 'bg-amber-400' : 'bg-emerald-400'
                const textColor = mem.usedPct >= 85 ? 'text-red-400' : mem.usedPct >= 75 ? 'text-amber-400' : 'text-emerald-400'
                return (
                  <div className="rounded-md border border-gray-700/50 bg-gray-800/40 px-3 py-2 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-gray-400 font-medium">RAM</span>
                      <span className={`text-[11px] font-semibold tabular-nums ${textColor}`}>
                        {mem.usedMb} / {mem.totalMb} MB ({mem.usedPct}%)
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-gray-700/70 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-700 ${barColor}`}
                        style={{ width: `${Math.min(mem.usedPct, 100)}%` }}
                      />
                    </div>
                    <div className="text-[10px] text-gray-500">
                      Free: {mem.availableMb} MB
                      {mem.processRssMb > 0 && <span className="ml-2">Agent RSS: {mem.processRssMb} MB</span>}
                    </div>
                  </div>
                )
              })()}

              {/* Process list */}
              {!machineData && (
                <p className="text-xs text-gray-500 text-center py-1">Loading processes…</p>
              )}
              {machineData && machineData.processes.length === 0 && (
                <p className="text-xs text-gray-500 text-center py-1">No processes found</p>
              )}
              {machineData && machineData.processes.length > 0 && (() => {
                const maxRss = machineData.processes[0].rssMb || 1
                return (
                  <div className="space-y-0.5">
                    {/* Plain-language label for the process table (RSS = memory each uses) (#86) */}
                    <div className="px-2 pt-1 text-[10px] text-gray-500">Programs running on the host machine</div>
                    {/* Header row */}
                    <div className="flex items-center gap-2 px-2 py-0.5 text-[10px] text-gray-500 font-medium uppercase tracking-wide">
                      <span className="flex-1">Process</span>
                      <span className="w-10 text-right tabular-nums">PID</span>
                      <span className="w-14 text-right tabular-nums normal-case">Memory</span>
                      {/* TODO: add kill button per row here once deferred kill feature lands */}
                    </div>
                    {machineData.processes.map((proc) => (
                      <div
                        key={proc.pid}
                        className="flex items-center gap-2 rounded px-2 py-1 hover:bg-gray-800/60 transition-colors"
                      >
                        {/* Proportional bar behind the row — thin stripe on the left */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            {/* Mini proportion bar */}
                            <div className="w-16 h-1 rounded-full bg-gray-700/50 overflow-hidden shrink-0">
                              <div
                                className="h-full rounded-full bg-violet-500/60"
                                style={{ width: `${Math.min((proc.rssMb / maxRss) * 100, 100)}%` }}
                              />
                            </div>
                            <span className="truncate text-[11px] text-gray-300 font-mono" title={proc.name}>
                              {proc.name}
                            </span>
                          </div>
                        </div>
                        <span className="w-10 text-right text-[10px] text-gray-500 tabular-nums shrink-0">
                          {proc.pid}
                        </span>
                        <span className="w-14 text-right text-[11px] text-gray-400 tabular-nums shrink-0">
                          {proc.rssMb}<span className="text-gray-600"> MB</span>
                        </span>
                        {/* TODO: kill button goes here (deferred fast-follow) */}
                      </div>
                    ))}
                  </div>
                )
              })()}
            </div>
          )}
        </div>
        </>
      )}
    </div>
  )
}

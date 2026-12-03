// ============================================================
// App-level call shell (#831) — pure, client-safe
// ============================================================
// One LiveKit call outlives route changes: the shell mounts the chat session
// only once /chat starts a call, keeps it while the call is live on any page,
// and shows a call bar away from /chat. These are the rules it follows.

import { ONE_SHOT_PARAMS } from './chat-url'

const CHAT_PATH = '/chat'

function pathOnly(pathname: string | null | undefined): string {
  return (pathname || '').split(/[?#]/)[0]
}

/** The route starts (or shows) the call: /chat and anything under it. Nothing else connects (#730). */
export function shouldConnectOnRoute(pathname: string | null | undefined): boolean {
  const p = pathOnly(pathname)
  return p === CHAT_PATH || p.startsWith(`${CHAT_PATH}/`)
}

/** Off /chat the session stays mounted while a call is starting or has a room, until it is ended. */
export function callKeepAlive(s: { ended: boolean; connecting: boolean; hasToken: boolean }): boolean {
  return !s.ended && (s.connecting || s.hasToken)
}

/** The shell mounts the chat session on /chat, and elsewhere only while the call is kept alive. */
export function shellMountsCall(s: { pathname: string | null | undefined; keepAlive: boolean }): boolean {
  return shouldConnectOnRoute(s.pathname) || s.keepAlive
}

/** The call bar: a live call, seen from any page but /chat itself. */
export function callBarVisible(s: { pathname: string | null | undefined; connected: boolean }): boolean {
  return s.connected && !shouldConnectOnRoute(s.pathname)
}

/** "Return to call": the /chat URL of the live call: its last /chat query without the one-shot launch params (a seed must not ride back). */
export function liveChatUrl(search: string | null | undefined): string {
  const p = new URLSearchParams(search || '')
  for (const k of ONE_SHOT_PARAMS) p.delete(k)
  const qs = p.toString()
  return qs ? `${CHAT_PATH}?${qs}` : CHAT_PATH
}

/**
 * Entering /chat while a call is live: true when the URL asks for a different
 * call than the live one (another ?session=, or a seeded launch), which starts
 * a new call as opening /chat always did. Same session (or neither has one):
 * the live room is reused.
 */
export function callTargetChanged(liveSearch: string | null | undefined, targetSearch: string | null | undefined): boolean {
  const target = new URLSearchParams(targetSearch || '')
  if (ONE_SHOT_PARAMS.some((k) => target.has(k))) return true
  const live = new URLSearchParams(liveSearch || '')
  return (target.get('session') || null) !== (live.get('session') || null)
}

/** Call bar label: the project folder of the live call, else a plain "Call live". */
export function callBarLabel(workingDirectory: string | null | undefined): string {
  const name = (workingDirectory || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop()
  return name ? `Connected to ${name}` : 'Call live'
}

/**
 * What the agent sent once and only the mounted chat reads: the approval and privacy modes
 * (agent_ready, then their echoes) and an unanswered permission_request. The call outlives
 * the chat page (#831), so the shell keeps them and a chat that mounts again is handed them.
 */
export interface HeldAgentState {
  approvalMode?: string
  projectMode?: string
  permission?: Record<string, any> | null
}

export function holdAgentMessage(held: HeldAgentState, data: any): void {
  if (!data || typeof data !== 'object') return
  if (data.type === 'agent_ready') {
    if (data.approvalMode) held.approvalMode = data.approvalMode
    if (data.projectMode) held.projectMode = data.projectMode
  } else if (data.type === 'approval_mode' && data.mode) held.approvalMode = data.mode
  else if (data.type === 'project_mode' && data.mode) held.projectMode = data.mode
  else if (data.type === 'permission_request') held.permission = data
  else if (data.type === 'permission_response' || data.type === 'permission_auto_approved') held.permission = null
}

/** The messages that restore a mounting chat to what it missed (empty when nothing is held). */
export function heldReplay(held: HeldAgentState): Array<Record<string, any>> {
  const out: Array<Record<string, any>> = []
  if (held.approvalMode) out.push({ type: 'approval_mode', mode: held.approvalMode })
  if (held.projectMode) out.push({ type: 'project_mode', mode: held.projectMode })
  if (held.permission) out.push(held.permission)
  return out
}

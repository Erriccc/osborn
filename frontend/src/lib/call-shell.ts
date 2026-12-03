// ============================================================
// App-level call shell (#831) — pure, client-safe
// ============================================================
// One LiveKit call outlives route changes: the shell mounts the chat session
// only once /chat starts a call, keeps it while the call is live on any page,
// and shows a call bar away from /chat. These are the rules it follows.

import { ONE_SHOT_PARAMS } from './chat-url'

export const CHAT_PATH = '/chat'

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

/**
 * "Return to call": the /chat URL of the live call. Starts from the last /chat
 * query the call was on (`search`), drops the one-shot launch params (a seed
 * must not ride back), and pins `sessionId` / `workingDirectory` when given.
 */
export function liveChatUrl(live: { search?: string | null; sessionId?: string | null; workingDirectory?: string | null }): string {
  const p = new URLSearchParams(live.search || '')
  for (const k of ONE_SHOT_PARAMS) p.delete(k)
  if (live.sessionId) p.set('session', live.sessionId)
  if (live.workingDirectory) p.set('workingDirectory', live.workingDirectory)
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

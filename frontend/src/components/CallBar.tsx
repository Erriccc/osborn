'use client'

/**
 * CallBar (#831): the live call, seen from any page but /chat.
 *
 * Reference: the phone's in-call banner and Discord's "Voice connected" bar,
 * docked at the bottom like the call controls in docs/design-direction.md
 * (Slack huddles: in thumb reach; mute, end). A full-width bottom bar on a
 * phone, a centered bottom pill from `sm`, in the host page's tokens (the
 * dashboard's status pill: surface, subtle border). While shown, the body is
 * padded by the bar's height so it covers no content.
 */

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useDataChannel, useLocalParticipant, useMaybeRoomContext } from '@livekit/components-react'
import { ArrowUUpLeft, Microphone, MicrophoneSlash, PhoneDisconnect } from '@phosphor-icons/react'
import { useChatSession } from './ChatSessionProvider'
import { callBarLabel, callBarVisible, liveChatUrl } from '@/lib/call-shell'
import { sessionParamsFromSearch } from '@/lib/chat-url'

const BAR_PAD = 'calc(4.5rem + env(safe-area-inset-bottom))'

export default function CallBar() {
  const pathname = usePathname()
  const { connected } = useChatSession()
  // The room exists only while the call has a token; the hooks below need it.
  const room = useMaybeRoomContext()
  if (!room || !callBarVisible({ pathname, connected })) return null
  return <LiveCallBar />
}

function LiveCallBar() {
  const router = useRouter()
  const { disconnect, chatSearch, held } = useChatSession()
  // The agent is blocked on an approval only the chat can show: say so, never leave it silent.
  const [approvalWaiting, setApprovalWaiting] = useState(!!held.current.permission)
  useDataChannel('osborn-updates', (msg) => {
    try {
      const t = JSON.parse(new TextDecoder().decode(msg.payload))?.type
      if (t === 'permission_request') setApprovalWaiting(true)
      else if (t === 'permission_response' || t === 'permission_auto_approved') setApprovalWaiting(false)
    } catch {}
  })
  const { localParticipant, isMicrophoneEnabled } = useLocalParticipant()
  const search = chatSearch()
  const label = approvalWaiting ? 'Approval waiting' : callBarLabel(sessionParamsFromSearch(search).workingDirectory)

  useEffect(() => {
    const body = document.body
    const before = body.style.paddingBottom
    body.style.paddingBottom = BAR_PAD
    return () => { body.style.paddingBottom = before }
  }, [])

  const toggleMic = () => {
    localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled).catch((err) => console.warn('[call-bar] mic', err))
  }
  const returnToCall = () => router.push(liveChatUrl(search))

  return (
    <div
      role="region"
      aria-label="Call in progress"
      data-testid="call-bar"
      className="fixed z-[150] inset-x-0 bottom-0 pb-[env(safe-area-inset-bottom)] bg-[var(--surface)] border-t border-[var(--border-subtle)] shadow-lg sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 sm:bottom-4 sm:pb-0 sm:rounded-full sm:border sm:max-w-[min(36rem,calc(100vw-2rem))]"
    >
      <div className="flex items-center gap-2 px-3 py-2 sm:pl-4 sm:pr-1.5 sm:py-1.5">
        <button
          onClick={returnToCall}
          className="flex items-center gap-2 min-w-0 flex-1 text-left"
          title="Return to call"
        >
          <span className="relative flex shrink-0 w-2 h-2">
            <span className="absolute inset-0 rounded-full bg-[var(--voice-speaking)] animate-ping opacity-60" />
            <span className="relative w-2 h-2 rounded-full bg-[var(--voice-speaking)]" />
          </span>
          <span className="truncate text-sm text-ink">{label}</span>
        </button>
        <button
          onClick={toggleMic}
          aria-pressed={!isMicrophoneEnabled}
          aria-label={isMicrophoneEnabled ? 'Mute' : 'Unmute'}
          title={isMicrophoneEnabled ? 'Mute' : 'Unmute'}
          className={`shrink-0 w-10 h-10 sm:w-8 sm:h-8 rounded-full flex items-center justify-center border transition-colors ${
            isMicrophoneEnabled
              ? 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-raised)]'
              : 'border-[var(--voice-error)] text-[var(--voice-error)] bg-voice-error/10'
          }`}
        >
          {isMicrophoneEnabled ? <Microphone size={18} weight="duotone" /> : <MicrophoneSlash size={18} weight="duotone" />}
        </button>
        <button
          onClick={disconnect}
          aria-label="End call"
          title="End call"
          className="shrink-0 w-10 h-10 sm:w-8 sm:h-8 rounded-full flex items-center justify-center bg-[var(--voice-error)] text-white hover:opacity-90 transition-opacity"
        >
          <PhoneDisconnect size={18} weight="duotone" />
        </button>
        <button
          onClick={returnToCall}
          className="shrink-0 h-10 sm:h-8 px-3 rounded-full flex items-center gap-1.5 bg-[var(--accent)] text-[var(--background)] text-sm font-medium hover:opacity-90 transition-opacity"
        >
          <ArrowUUpLeft size={16} weight="bold" />
          <span className="sm:hidden">Return</span>
          <span className="hidden sm:inline">Return to call</span>
        </button>
      </div>
    </div>
  )
}

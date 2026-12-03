'use client'

/**
 * CallShell (#831): the one voice call, above every route.
 *
 * Mounts the ChatSessionProvider (token, <LiveKitRoom>, audio, keepalive, idle
 * timer) only once /chat starts a call, and keeps it mounted while the call is
 * live on any page, so navigating to /dashboard does not end it. Off /chat it
 * renders the CallBar inside the room instead of the page; the page itself is
 * rendered outside the call, so a call ending there does not remount it.
 * Opening any other page mounts nothing and wakes nothing (#730).
 *
 * Both are loaded on demand: pages that never start a call do not ship the
 * LiveKit client.
 */

import { useCallback, useState } from 'react'
import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import { shellMountsCall, shouldConnectOnRoute } from '@/lib/call-shell'

const ChatSessionProvider = dynamic(
  () => import('./ChatSessionProvider').then((m) => m.ChatSessionProvider),
  {
    ssr: false,
    // Only ever shown on /chat: the provider first mounts there.
    loading: () => (
      <main className="min-h-screen bg-[var(--background)] flex items-center justify-center">
        <div className="w-5 h-5 border-2 border-[var(--border)] border-t-[var(--accent)] rounded-full animate-spin" />
      </main>
    ),
  },
)
const CallBar = dynamic(() => import('./CallBar'), { ssr: false })

export default function CallShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const onChat = shouldConnectOnRoute(pathname)
  const [keepAlive, setKeepAlive] = useState(false)
  // Bumped when re-entering /chat asks for another call: a fresh provider.
  const [callKey, setCallKey] = useState(0)
  const restart = useCallback(() => {
    setKeepAlive(false)
    setCallKey((k) => k + 1)
  }, [])
  const mounted = shellMountsCall({ pathname, keepAlive })

  return (
    <>
      {mounted && (
        <ChatSessionProvider key={callKey} onChatRoute={onChat} onKeepAliveChange={setKeepAlive} onRestart={restart}>
          {onChat ? children : <CallBar />}
        </ChatSessionProvider>
      )}
      {!onChat && children}
    </>
  )
}

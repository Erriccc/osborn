/**
 * Chat route layout.
 *
 * A pass-through: the ChatSessionProvider (token, <LiveKitRoom>, keepalive,
 * idle timer) is mounted by the app-level <CallShell> (#831, see
 * components/CallShell.tsx) so the call survives navigating away from /chat.
 */

export default function ChatLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}

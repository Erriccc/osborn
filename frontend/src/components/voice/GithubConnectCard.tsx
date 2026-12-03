'use client'
import { useState } from 'react'

/** What the agent last said about the user's own GitHub login (#463), from the `github_connect` data message. */
export type GithubConnectState =
  | { state: 'code'; userCode: string; verificationUri: string; expiresInSec: number; reason?: string; repo?: string }
  | { state: 'connected'; login: string }
  | { state: 'denied' | 'expired' | 'unavailable' | 'error'; message: string }

/** Inline card in the message flow, same slot and tokens as ApprovalCard: the code, a copy button, GitHub's page and live status. */
export function GithubConnectCard({ connect, onCancel, onRetry }: { connect: GithubConnectState; onCancel: () => void; onRetry: () => void }) {
  const [copied, setCopied] = useState(false)
  const box = 'rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-4'
  if (connect.state === 'connected') {
    return <div className={box} role="status"><p className="text-[14px] text-[var(--text-primary)]">Connected to GitHub as @{connect.login}</p></div>
  }
  if (connect.state !== 'code') {
    return (
      <div className={box} role="alert">
        <p className="text-[14px] text-[var(--text-primary)]">{connect.message}</p>
        {connect.state !== 'unavailable' && (
          <button type="button" onClick={onRetry} className="mt-3 min-h-11 rounded-lg border border-[var(--border)] px-4 text-[14px] text-[var(--text-primary)] hover:bg-surface-2">Try again</button>
        )}
      </div>
    )
  }
  const copy = async () => {
    try { await navigator.clipboard.writeText(connect.userCode); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch {}
  }
  return (
    <div className={box} role="status">
      <p className="text-[14px] text-[var(--text-primary)] font-medium">Connect GitHub{connect.repo ? <> so I can file this into <span className="font-mono">{connect.repo}</span></> : null}</p>
      {connect.reason && <p className="mt-1 text-[13px] text-[var(--text-secondary)]">{connect.reason}</p>}
      <div className="mt-3 flex items-center gap-2">
        <code className="rounded-lg bg-surface-2 border border-[var(--border)] px-3 py-2 text-[18px] tracking-widest text-[var(--text-primary)]" aria-label="One-time code">{connect.userCode}</code>
        <button type="button" onClick={copy} className="min-h-11 rounded-lg border border-[var(--border)] px-3 text-[14px] text-[var(--text-primary)] hover:bg-surface-2">{copied ? 'Copied' : 'Copy'}</button>
      </div>
      <a href={connect.verificationUri} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex min-h-11 items-center text-[14px] underline underline-offset-2 text-[var(--accent)]">Open github.com/login/device</a>
      <p className="mt-2 text-[12px] text-[var(--text-secondary)]">Waiting for you to approve on GitHub…</p>
      <button type="button" onClick={onCancel} className="mt-1 text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline underline-offset-2">Not now</button>
    </div>
  )
}

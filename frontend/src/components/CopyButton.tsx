'use client'

import { useState, type ReactNode } from 'react'

/**
 * Copy-to-clipboard button with a short "copied" state.
 *
 * On the marketing routes it is the only interactive bit of an otherwise static
 * page, so it is its own client component: MarketingShell is documented "pure
 * server component — no client JS", and a `'use client'` page would pull the
 * shell and MarketingNavAuth into that route's client bundle.
 */
export default function CopyButton({ text, className = '', label = 'Copy', copiedLabel = 'Copied ✓', title }: {
  text: string; className?: string; label?: ReactNode; copiedLabel?: ReactNode; title?: string
}) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      onClick={async () => {
        try { await navigator.clipboard.writeText(text) } catch { return }
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      }}
      title={title}
      aria-label={title}
      className={className}
    >
      {copied ? copiedLabel : label}
    </button>
  )
}

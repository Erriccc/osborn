'use client'

import { useState, type RefObject } from 'react'
import { KIND_TITLE, momentsMarkdown, thinForRail, type KeyMoment, type MomentKind } from '@/lib/key-moments'

// Modelled on the transcript scrollbar markers of a code editor: a slim rail on the
// chat's right edge, one tick per moment at its place in the conversation.
const DOT: Record<MomentKind, string> = {
  verdict: 'bg-emerald-400', blocked: 'bg-red-400', result: 'bg-sky-400',
  file: 'bg-amber-400', decision: 'bg-violet-400', compaction: 'bg-gray-400',
}

export function KeyMomentsRail({ moments, scrollRef }: { moments: KeyMoment[]; scrollRef: RefObject<HTMLElement> }) {
  const [copied, setCopied] = useState(false)
  if (!moments.length) return null

  const jump = (m: KeyMoment) => {
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(m.rowId)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.add('ring-1', 'ring-amber-400/60', 'rounded-md')
    setTimeout(() => el.classList.remove('ring-1', 'ring-amber-400/60', 'rounded-md'), 1600)
  }
  const copy = async () => {
    try { await navigator.clipboard.writeText(momentsMarkdown(moments)); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { /* clipboard refused */ }
  }

  return (
    <div className="absolute right-1 top-14 bottom-4 w-5 z-10 hidden lg:flex flex-col items-center pointer-events-none" aria-label="Key moments">
      <button onClick={copy} title={copied ? 'Copied' : 'Copy key moments'} aria-label="Copy key moments"
        className="pointer-events-auto mb-1 text-[10px] leading-none text-gray-400 hover:text-ink min-h-5 min-w-5">{copied ? '✓' : '⧉'}</button>
      <div className="relative flex-1 w-px bg-gray-700/60">
        {thinForRail(moments).map(m => (
          <button key={m.rowId} onClick={() => jump(m)} title={`${KIND_TITLE[m.kind]}: ${m.label}`} aria-label={`${KIND_TITLE[m.kind]}: ${m.label}`}
            style={{ top: `${m.pos * 100}%` }}
            className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 left-1/2 w-5 h-5 flex items-center justify-center group">
            <span className={`w-2 h-2 rounded-full ${DOT[m.kind]} group-hover:scale-150 transition-transform`} />
          </button>
        ))}
      </div>
    </div>
  )
}

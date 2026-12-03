'use client'

import { useMemo, type RefObject } from 'react'
import CopyButton from '@/components/marketing/CopyButton'
import type { ChatMessage } from './shared'
import { KIND_TITLE, deriveMoments, momentsMarkdown, momentsPost, postIntentUrl, thinForRail, type KeyMoment, type MomentKind } from '@/lib/key-moments'

// Modelled on the transcript scrollbar markers of a code editor: a slim rail on the
// chat's right edge, one tick per moment at its place in the conversation.
const DOT: Record<MomentKind, string> = {
  verdict: 'bg-emerald-400', blocked: 'bg-red-400', result: 'bg-sky-400',
  file: 'bg-amber-400', decision: 'bg-violet-400', compaction: 'bg-gray-400',
}

/** `rows` are the rows the chat shows (memoised by the caller), in order. */
export function KeyMomentsRail({ rows, scrollRef }: { rows: ChatMessage[]; scrollRef: RefObject<HTMLElement> }) {
  const moments = useMemo(() => deriveMoments(rows), [rows])
  const post = useMemo(() => momentsPost(moments), [moments])
  if (!moments.length) return null

  const jump = (m: KeyMoment) => {
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(m.rowId)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.add('ring-1', 'ring-amber-400/60', 'rounded-md')
    setTimeout(() => el.classList.remove('ring-1', 'ring-amber-400/60', 'rounded-md'), 1600)
  }

  return (
    <div className="absolute right-1 top-14 bottom-4 w-5 z-10 hidden lg:flex flex-col items-center pointer-events-none" aria-label="Key moments">
      <CopyButton text={momentsMarkdown(moments)} label="⧉" copiedLabel="✓" title="Copy key moments"
        className="pointer-events-auto mb-1 text-[10px] leading-none text-gray-400 hover:text-ink min-h-5 min-w-5" />
      {post && (
        <a href={postIntentUrl(post)} target="_blank" rel="noopener noreferrer" title="Post key moments to X" aria-label="Post key moments to X"
          className="pointer-events-auto mb-1 text-[10px] font-semibold leading-none text-gray-400 hover:text-ink min-h-5 min-w-5 flex items-center justify-center">𝕏</a>
      )}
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

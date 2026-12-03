'use client'

import { useMemo, type RefObject } from 'react'
import CopyButton from '@/components/marketing/CopyButton'
import type { ChatMessage } from './shared'
import { deriveMoments, momentLine, momentsMarkdown, momentsPost, postIntentUrl, stepMoment, thinForRail, type KeyMoment, type MomentKind } from '@/lib/key-moments'

const DOT: Record<MomentKind, string> = {
  verdict: 'bg-emerald-400', blocked: 'bg-red-400', result: 'bg-sky-400',
  file: 'bg-amber-400', decision: 'bg-violet-400', compaction: 'bg-gray-400',
}

/** `rows` are the rows the chat shows (memoised by the caller), in order. */
export function KeyMomentsRail({ rows, scrollRef, replayAt, onReplay }: { rows: ChatMessage[]; scrollRef: RefObject<HTMLElement>; replayAt: string | null; onReplay: (rowId: string | null) => void }) {
  const moments = useMemo(() => deriveMoments(rows), [rows])
  const markdown = useMemo(() => momentsMarkdown(moments), [moments])
  const post = useMemo(() => momentsPost(moments), [moments])
  if (!moments.length) return null

  const jump = (m: KeyMoment) => {
    if (replayAt) { onReplay(m.rowId); return }
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(m.rowId)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.add('ring-1', 'ring-amber-400/60', 'rounded-md')
    setTimeout(() => el.classList.remove('ring-1', 'ring-amber-400/60', 'rounded-md'), 1600)
  }

  const prev = replayAt ? stepMoment(moments, rows, replayAt, -1) : null
  const next = replayAt ? stepMoment(moments, rows, replayAt, 1) : null

  return (<>
    {replayAt && (
      <div className="absolute top-2 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 px-3 py-1.5 rounded-full bg-surface-2 border border-amber-400/50 text-xs text-ink shadow-lg">
        <span>Replaying: {rows.findIndex(r => r.id === replayAt) + 1} of {rows.length} rows</span>
        <button disabled={!prev} onClick={() => prev && onReplay(prev.rowId)} aria-label="Previous moment" className="px-1 disabled:opacity-30">‹</button>
        <button disabled={!next} onClick={() => next && onReplay(next.rowId)} aria-label="Next moment" className="px-1 disabled:opacity-30">›</button>
        <button onClick={() => onReplay(null)} className="font-semibold text-amber-400">Back to live</button>
      </div>
    )}
    <div className="absolute right-1 top-44 bottom-4 w-5 z-10 hidden lg:flex flex-col items-center pointer-events-none" aria-label="Key moments">
      <CopyButton text={markdown} label="⧉" copiedLabel="✓" title="Copy key moments"
        className="pointer-events-auto mb-1 text-[10px] leading-none text-gray-400 hover:text-ink min-h-5 min-w-5" />
      <button onClick={() => onReplay(replayAt ? null : rows[rows.length - 1]?.id ?? null)} aria-pressed={!!replayAt}
        title={replayAt ? 'Back to live' : 'Replay: click a mark to see the conversation up to it'} aria-label="Replay key moments"
        className={`pointer-events-auto mb-1 text-[10px] leading-none min-h-5 min-w-5 ${replayAt ? 'text-amber-400' : 'text-gray-400 hover:text-ink'}`}>⏮</button>
      {post && (
        <a href={postIntentUrl(post)} target="_blank" rel="noopener noreferrer" title="Post key moments to X" aria-label="Post key moments to X"
          className="pointer-events-auto mb-1 text-[10px] font-semibold leading-none text-gray-400 hover:text-ink min-h-5 min-w-5 flex items-center justify-center">𝕏</a>
      )}
      <div className="relative flex-1 w-px bg-gray-700/60">
        {thinForRail(moments).map(m => (
          <button key={m.rowId} onClick={() => jump(m)} title={momentLine(m)} aria-label={momentLine(m)}
            style={{ top: `${m.pos * 100}%` }}
            className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 left-1/2 w-5 h-5 flex items-center justify-center group">
            <span className={`w-2 h-2 rounded-full ${m.rowId === replayAt ? 'ring-2 ring-amber-400 ' : ''}${DOT[m.kind]} group-hover:scale-150 transition-transform`} />
          </button>
        ))}
      </div>
    </div>
  </>)
}

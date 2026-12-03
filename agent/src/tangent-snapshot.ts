/**
 * tangent-snapshot.ts — where the conversation stood when a tangent parked a thread (#884, part of #612).
 *
 * The parked thread becomes one `tangent` ledger item carrying decisions, open questions and running work; the
 * existing follow-through flush files it (loops-flush.ts) and the frontend writes the issue. Pure, no model call,
 * no GitHub here. Every line is redacted and clipped on the way in.
 */
import { redactSecrets } from './content/secret-rules.js'
import { foldLoops, isWorkKind, loopIds, type LoopRecord, type LoopRecordInput } from './loops-ledger.js'

export interface TangentSnapshot {
  decisions: string[]
  openQuestions: string[]
  running: string[]
}

const MAX_LINES = 8
const MAX_LINE = 200

const clean = (s: string): string => {
  const t = redactSecrets(String(s || '')).replace(/\s+/g, ' ').trim()
  return t.length > MAX_LINE ? t.slice(0, MAX_LINE - 1) + '…' : t
}
const unique = (xs: string[]): string[] => [...new Set(xs.map(clean).filter(Boolean))].slice(0, MAX_LINES)

/** The bullet lines under a `## <heading>` of spec.md (sub-headings included), unfinished checkboxes only when `openOnly`. */
export function specLines(spec: string | null | undefined, heading: string, openOnly = false): string[] {
  const out: string[] = []
  let inSection = false
  for (const line of String(spec || '').split('\n')) {
    const h = /^##\s+(.*?)\s*$/.exec(line)
    if (h) { inSection = h[1].toLowerCase() === heading.toLowerCase(); continue }
    if (!inSection) continue
    const m = /^\s*[-*]\s+(?:\[( |x|X)\]\s*)?(.+)$/.exec(line)
    if (!m) continue
    if (openOnly && m[1] !== undefined && m[1] !== ' ') continue
    out.push(m[2])
  }
  return out
}

/** The snapshot for a tangent: spec.md's Decisions and open questions, open ledger questions, delegated work still running. */
export function buildTangentSnapshot(records: LoopRecord[], spec?: string | null): TangentSnapshot {
  const items = [...foldLoops(records).values()]
  return {
    decisions: unique(specLines(spec, 'Decisions')),
    openQuestions: unique([
      ...items.filter((i) => i.open && i.kind === 'question').map((i) => i.text),
      ...specLines(spec, 'Open Questions', true),
    ]),
    running: unique(items.filter((i) => i.open && isWorkKind(i.kind) && i.state === 'opened')
      .map((i) => `${i.role ? `${i.role}: ` : ''}${i.thread || i.text || 'background work'}`)),
  }
}

/** The ledger record for a parked thread. Null when the snapshot has nothing in it: an issue of only a title helps nobody. */
export function tangentRecord(thread: string, snapshot: TangentSnapshot): LoopRecordInput | null {
  const text = clean(thread)
  if (!text || !(snapshot.decisions.length || snapshot.openQuestions.length || snapshot.running.length)) return null
  return { kind: 'tangent', id: loopIds.tangent(text), text, snapshot, source: 'inferred', origin: 'system' }
}

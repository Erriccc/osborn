// Pre-pass on each user message (#492): a fast model sketches what to look up, a wider memory
// search runs from that sketch, and the redacted result rides in the UserPromptSubmit context.
//
// LATENCY BUDGET (written before building, see issue #492): the pre-pass runs IN PARALLEL with
// the existing per-turn recall, so the added wait before the first spoken word is
// max(0, prepass - recall), never the sum. Hard cap: the pre-pass gets PREPASS_BUDGET_MS from
// its start, at the hook's start (default 900 ms); past it the turn goes on without it (a
// synchronous store read already running finishes first; reads after the cap fail fast). Target
// p95 added wait: 300 ms or less (logged as `[prepass] ... addedMs`).
import { redactSecrets } from './content/secret-rules.js'
import { envFlagOn } from './env-keys.js'
import { getPrepassPlanPrompt, getPrepassContextBlock } from './prompts.js'
import type { RecallHit } from './session-store.js'

const PREPASS_BUDGET_MS = 900
const PREPASS_MAX_QUERIES = 3
const PER_HIT_CHARS = 500
const MAX_HITS = 6

export const prepassEnabled = (): boolean => envFlagOn(process.env.OSBORN_PREPASS)

/** A recall hit's text with runs of blank lines folded, cut to `max` characters. Shared with the per-turn recall block. */
export function clipHitText(text: string, max: number): string {
  const body = text.replace(/\n{3,}/g, '\n\n').trim()
  return body.length > max ? body.slice(0, max) + ' …' : body
}

/** Parse the planner's text into clean queries. Pure; tolerant of fenced or chatty output. */
function parsePlan(raw: string): string[] {
  const m = String(raw ?? '').match(/\[[\s\S]*\]/)
  if (!m) return []
  try {
    const arr = JSON.parse(m[0])
    if (!Array.isArray(arr)) return []
    const seen = new Set<string>()
    const out: string[] = []
    for (const q of arr) {
      if (typeof q !== 'string') continue
      const s = q.replace(/\s+/g, ' ').trim().slice(0, 120)
      if (s.length < 3 || seen.has(s.toLowerCase())) continue
      seen.add(s.toLowerCase())
      out.push(s)
      if (out.length >= PREPASS_MAX_QUERIES) break
    }
    return out
  } catch { return [] }
}

/** Default planner: the pipeline fast brain's model. Only the user's message leaves; no memory content does. */
export const fastBrainPlan = async (message: string): Promise<string> => {
  const { requestWithFallback } = await import('./pipeline-fastbrain.js')
  const resp = await requestWithFallback({
    messages: [{ role: 'system', content: getPrepassPlanPrompt(PREPASS_MAX_QUERIES) }, { role: 'user', content: message.slice(0, 600) }],
    max_tokens: 120,
    temperature: 0,
  })
  return String(resp?.choices?.[0]?.message?.content ?? '')
}

/** Format hits as a redacted, compact block. '' when nothing to show. */
function formatPrepass(hits: RecallHit[]): string {
  if (!hits.length) return ''
  const lines = hits.slice(0, MAX_HITS).map((h, i) => `[P${i + 1}] (${h.msgType}) ${clipHitText(redactSecrets(h.text, { assistant: true }), PER_HIT_CHARS)}`)
  return getPrepassContextBlock(lines.join('\n\n'))
}

export interface PrepassResult { block: string; queries: string[]; ms: number }

/** Plan, search, merge. Never throws: any failure or the deadline gives an empty block. */
export async function runPrepass(
  message: string,
  deps: { plan: (message: string) => Promise<string>; search: (query: string) => Promise<RecallHit[]>; budgetMs?: number },
): Promise<PrepassResult> {
  const t0 = Date.now()
  const empty = (queries: string[] = []): PrepassResult => ({ block: '', queries, ms: Date.now() - t0 })
  const text = String(message ?? '').trim()
  if (text.length < 8) return empty()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<'late'>((res) => { timer = setTimeout(() => res('late'), deps.budgetMs ?? PREPASS_BUDGET_MS) })
  const work = (async (): Promise<PrepassResult> => {
    const queries = parsePlan(await deps.plan(text))
    if (!queries.length) return empty()
    const results = await Promise.all(queries.map((q) => deps.search(q).catch(() => [] as RecallHit[])))
    const byId = new Map<number, RecallHit>()
    for (const h of results.flat()) {
      const prev = byId.get(h.id)
      if (!prev || h.score > prev.score) byId.set(h.id, h)
    }
    // Earlier decisions are stated by people or the assistant; tool output and thinking are noise here.
    const hits = [...byId.values()]
      .filter((h) => h.msgType === 'user' || h.msgType === 'assistant')
      .sort((a, b) => b.score - a.score)
    return { block: formatPrepass(hits), queries, ms: Date.now() - t0 }
  })().catch(() => empty())
  try {
    const r = await Promise.race([work, deadline])
    return r === 'late' ? empty() : r
  } finally { clearTimeout(timer) }
}

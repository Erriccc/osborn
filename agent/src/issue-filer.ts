/**
 * issue-filer.ts — the built-in issue filer (#457).
 *
 * Runs only at a follow-through flush point (flushSession), never per delegation: it reads one batch of open
 * ledger items plus the repo's recent issues (open and closed) and decides per item: file, duplicate of an
 * existing issue, merge into another item of the batch, or skip. Capture stays code-only. The daily cap is a
 * product choice: 30 a day, overridable with OSBORN_ISSUE_FILER_DAILY_CAP; `0`, `off` or any value that is not
 * a whole number turns the filer off (the flush then files as before). There is no fallback to unfiltered filing when it cannot run (#457).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { today } from './content/content-llm.js'
import { osbornHomeDir } from './lib/safe-artifact-path.js'
import { cleanEnvKey } from './env-key.js'
import { envWholeNumber } from './env-keys.js'
import { outboundText, type FollowThroughItem, type KnownIssue } from './follow-through-client.js'
import { getIssueFilerPrompt } from './prompts.js'

const MODEL = 'claude-haiku-5-5'
const FILER_TIMEOUT_MS = 20_000
const MAX_TOKENS = 1500

/** Issues the filer may create per machine per UTC day: the route's per-account DAILY_ITEM_CAP (owner's choice on #457; issue-filer.test.ts keeps them equal). */
const DEFAULT_FILER_DAILY_CAP = 30

/** The daily cap on issues the filer may create: unset = 30, a whole number of 1 or more, `0`/`off`/any other value = the filer is off. */
export function filerDailyCap(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.OSBORN_ISSUE_FILER_DAILY_CAP
  return raw?.trim() ? envWholeNumber(raw) || null : DEFAULT_FILER_DAILY_CAP
}

const capFile = () => join(osbornHomeDir(), 'issue-filer-cap.json')

/** Issues the filer created today (UTC), kept on this machine. */
export function filedToday(now = Date.now(), path = capFile()): number {
  try {
    const o = JSON.parse(readFileSync(path, 'utf-8'))
    return o?.day === today(now) && Number.isInteger(o.count) && o.count > 0 ? o.count : 0
  } catch { return 0 }
}

export function addFiledToday(n: number, now = Date.now(), path = capFile()): void {
  if (n <= 0) return
  try {
    if (!existsSync(dirname(path))) mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ day: today(now), count: filedToday(now, path) + n }))
  } catch { /* best effort: the server's own daily cap still applies */ }
}

export type FilerItem = Pick<FollowThroughItem, 'key' | 'kind' | 'text' | 'source'>
export type FilerDecision =
  | { key: string; action: 'file' }
  | { key: string; action: 'duplicate'; issue: number }
  | { key: string; action: 'merge'; into: string }
  | { key: string; action: 'skip' }

/** The user turn: data only, redacted, each field on its own line. */
export function buildFilerInput(items: FilerItem[], known: KnownIssue[]): string {
  const rows = items.map((i) => JSON.stringify({ key: i.key, kind: i.kind, source: i.source, text: outboundText(i.text) }))
  const issues = known.map((k) => JSON.stringify({ number: k.number, state: k.state === 'closed' ? (k.notPlanned ? 'closed-not-planned' : 'closed-completed') : 'open', title: outboundText(k.title) }))
  return `<items>\n${rows.join('\n')}\n</items>\n<issues>\n${issues.join('\n')}\n</issues>`
}

/**
 * Reads the reply strictly: one decision per item, in range. A merge must point at an item decided 'file'
 * (so no cycles and no merge into nothing). Anything else is null and the items stay open.
 */
export function parseFilerReply(text: string, items: FilerItem[], known: KnownIssue[]): FilerDecision[] | null {
  let o: any
  try { o = JSON.parse(String(text).trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) } catch { return null }
  if (!Array.isArray(o?.decisions)) return null
  const keys = new Set(items.map((i) => i.key))
  const numbers = new Set(known.map((k) => k.number))
  const out = new Map<string, FilerDecision>()
  for (const d of o.decisions) {
    if (!d || typeof d.key !== 'string' || !keys.has(d.key) || out.has(d.key)) return null
    if (d.action === 'file') out.set(d.key, { key: d.key, action: 'file' })
    else if (d.action === 'duplicate') {
      if (!Number.isInteger(d.issue) || !numbers.has(d.issue)) return null
      out.set(d.key, { key: d.key, action: 'duplicate', issue: d.issue })
    } else if (d.action === 'merge') {
      if (typeof d.into !== 'string' || d.into === d.key || !keys.has(d.into)) return null
      out.set(d.key, { key: d.key, action: 'merge', into: d.into })
    } else if (d.action === 'skip') out.set(d.key, { key: d.key, action: 'skip' })
    else return null
  }
  if (out.size !== keys.size) return null
  for (const d of out.values()) if (d.action === 'merge' && out.get(d.into)?.action !== 'file') return null
  return [...out.values()]
}

/** The key the filer may send to api.anthropic.com. A gateway's key is never sent there: with a non-Anthropic ANTHROPIC_BASE_URL set there is none, and nothing is filed. */
export function filerApiKey(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.ANTHROPIC_BASE_URL?.trim()
  return base && !/^https:\/\/api\.anthropic\.com\/?$/.test(base) ? '' : cleanEnvKey(env.ANTHROPIC_API_KEY)
}

/** One model call. Null on any failure (no key, HTTP error, bad reply): the items stay open for the next flush. */
export async function runIssueFiler(
  items: FilerItem[], known: KnownIssue[],
  opts: { apiKey?: string; fetchFn?: typeof fetch } = {},
): Promise<FilerDecision[] | null> {
  const apiKey = opts.apiKey ?? filerApiKey()
  if (!items.length) return null
  if (!apiKey) { console.warn('[issue-filer] no ANTHROPIC_API_KEY for api.anthropic.com; nothing filed, items stay open'); return null }
  try {
    const r = await (opts.fetchFn ?? fetch)('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: MAX_TOKENS, system: getIssueFilerPrompt(), messages: [{ role: 'user', content: buildFilerInput(items, known) }] }),
      signal: AbortSignal.timeout(FILER_TIMEOUT_MS),
    })
    if (r.status !== 200) { console.warn(`[issue-filer] Anthropic answered HTTP ${r.status}; nothing filed this flush`); return null }
    const body: any = await r.json().catch(() => null)
    const text = Array.isArray(body?.content) ? body.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('') : ''
    return parseFilerReply(text, items, known)
  } catch { return null }
}

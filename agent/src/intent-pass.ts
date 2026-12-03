/**
 * intent-pass.ts — the model pass that reads asks and agreements from context (#853, part of #461).
 *
 * Pure: the model call is injected (`complete(prompt)`), nothing is read or written, and it is not wired into
 * filing yet. It replaces the phrase matcher (`ASK_RE` in loops-ledger.ts) as the source of candidate items
 * once the read-back issue wires it in. Bad or oversized model output gives no items, never a throw.
 *
 * Item text is always quoted from a turn (the user's words; for an agreement, the agent's one proposal), never
 * a model rewrite: a reply whose text is not found in the turns is dropped.
 */
import { MAX_ITEM_CHARS } from './loops-ledger.js'
import { getIntentPassPrompt } from './prompts.js'
import { looseText, parseJsonObject } from './content/lens-quotes.js'
import { clip } from './content/lens-ingest.js'

export type IntentKind = 'ask' | 'agreement' | 'correction' | 'idea'
export interface IntentItem { text: string; kind: IntentKind; confirmedBy?: string }
export interface IntentTurn { role: 'user' | 'agent'; text: string }

/** Named thresholds, overridable per call. */
export interface IntentSettings {
  /** At most this many items per pass; a long turn keeps the last ones (the last restatement wins, #455). */
  maxItems: number
  /** Item text clip. */
  maxItemChars: number
  /** A model reply longer than this is rejected whole. */
  maxReplyChars: number
  /** Each turn is clipped to this before it goes in the prompt. */
  maxTurnChars: number
  /** Earlier turns shown besides the user turn and the agent turn it answers. */
  recentTurns: number
  /** A "yes" this short (words) can agree to a proposal. */
  maxYesWords: number
}
export const INTENT_DEFAULTS: IntentSettings = { maxItems: 4, maxItemChars: MAX_ITEM_CHARS, maxReplyChars: 8000, maxTurnChars: 3000, recentTurns: 4, maxYesWords: 6 }

const KINDS: ReadonlySet<string> = new Set(['ask', 'agreement', 'correction', 'idea'])


/** Words only, padded with spaces, so a quote must match whole words. */
const norm = (s: string) => ' ' + looseText(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' '
/** A quote that follows one of these is the thing the user refused or left alone, not an ask. */
const NEGATED_BEFORE = /(?:\bdon t|\bdo not|\bnever|\bnot|\bleave|\bwithout|\bstop|\bskip)\s*$/
/** The quote is in the turn on word boundaries and is not negated there (every occurrence negated: rejected). */
function quotedIn(turn: string, quote: string): boolean {
  let at = turn.indexOf(quote)
  while (at !== -1) {
    if (!NEGATED_BEFORE.test(turn.slice(0, at).trimEnd())) return true
    at = turn.indexOf(quote, at + 1)
  }
  return false
}

/** The prompt: rules, then the recent turns, the agent turn being answered and the user turn, as quoted data. */
export function buildIntentPrompt(user: string, agent: string | undefined, recent: IntentTurn[] = [], s: Partial<IntentSettings> = {}): string {
  const c = { ...INTENT_DEFAULTS, ...s }
  const lines = (c.recentTurns > 0 ? recent.slice(-c.recentTurns) : []).map((t) => JSON.stringify({ role: t.role, text: clip(t.text, c.maxTurnChars) }))
  return [
    getIntentPassPrompt().replace('{{maxItems}}', String(c.maxItems)),
    'Earlier turns (data):', ...lines,
    'Agent turn the user is answering (data): ' + JSON.stringify(clip(agent ?? '', c.maxTurnChars)),
    'User turn (data): ' + JSON.stringify(clip(user, c.maxTurnChars)),
  ].join('\n')
}

const YES_RE = /^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?|right|correct|please|alright|do it|go (?:ahead|for it)|sounds good|that works|let'?s do (?:it|that)|go with that|make it so)\b[\s,.!]*)+$/i
const NO_RE = /^(?:no|nope|nah|not that|don'?t)\b/i

/** A short, bare yes (no content of its own). */
export function isBareYes(user: string, maxWords = INTENT_DEFAULTS.maxYesWords): boolean {
  const t = user.trim()
  return t.length > 0 && t.split(/\s+/).length <= maxWords && YES_RE.test(t)
}

/** True when the agent turn offers two or more options or asks something that is not yes/no, so a yes agrees to nothing. */
export function offersChoice(agent: string): boolean {
  const a = agent.trim()
  if (!a) return false
  const q = a.split(/(?<=[.!?])\s+|\n+/).filter((x) => x.endsWith('?')).pop() ?? ''
  const yesNo = /^(?:want me to|should i|shall i|do you want|would you like|can i|may i)\b/i.test(q.trim())
  if (!yesNo && (a.match(/^\s*(?:\d+[.)]|[-*•])\s+\S/gm) ?? []).length >= 2) return true
  if (/\boption\s+(?:a|b|1|2|one|two)\b/i.test(a)) return true
  if (!q) return false
  if (/^(?:which|what|where|when|who|how)\b/i.test(q.trim())) return true
  return /\bor\b/i.test(q)
}

/** Validate a raw model reply into items; anything malformed, oversized or not quoted from the turns gives []. */
export function parseIntentReply(raw: unknown, user: string, agent: string | undefined, s: Partial<IntentSettings> = {}): IntentItem[] {
  const c = { ...INTENT_DEFAULTS, ...s }
  if (typeof raw !== 'string' || !raw.trim() || raw.length > c.maxReplyChars) return []
  const obj: any = parseJsonObject(raw)
  if (!obj || !Array.isArray(obj.items)) return []
  const nu = norm(user)
  const na = norm(agent ?? '')
  const agreementOk = isBareYes(user, c.maxYesWords) && !!agent && !offersChoice(agent)
  const out: IntentItem[] = []
  for (const it of obj.items) {
    if (!it || typeof it.text !== 'string' || !KINDS.has(it.kind)) continue
    const text = it.text.trim()
    const nt = norm(text)
    if (nt.trim().length < 3) continue
    if (it.kind === 'agreement') {
      if (!agreementOk || !na.includes(nt)) continue
      if (typeof it.confirmedBy !== 'string' || !norm(it.confirmedBy).trim() || !nu.includes(norm(it.confirmedBy))) continue
      out.push({ text: clip(text, c.maxItemChars), kind: 'agreement', confirmedBy: clip(it.confirmedBy.trim(), c.maxItemChars) })
    } else {
      if (!quotedIn(nu, nt)) continue
      if (it.kind === 'correction' && NO_RE.test(text)) continue // file X, not the "no"
      out.push({ text: clip(text, c.maxItemChars), kind: it.kind })
    }
  }
  // A restatement of the same thing keeps its last occurrence; then at most maxItems, the latest ones.
  const seen = new Set<string>()
  const last: IntentItem[] = []
  for (let i = out.length - 1; i >= 0; i--) {
    const k = norm(out[i].text)
    if (seen.has(k)) continue
    seen.add(k)
    last.unshift(out[i])
  }
  return c.maxItems > 0 ? last.slice(-c.maxItems) : []
}

/** Run the pass: one injected model call; a throw or garbage gives [] (the caller's `complete` owns any timeout). */
export async function runIntentPass(
  input: { user: string; agent?: string; recent?: IntentTurn[] },
  complete: (prompt: string) => Promise<string>,
  s: Partial<IntentSettings> = {},
): Promise<{ items: IntentItem[] }> {
  if (!input.user?.trim()) return { items: [] }
  try {
    const raw = await complete(buildIntentPrompt(input.user, input.agent, input.recent, s))
    return { items: parseIntentReply(raw, input.user, input.agent, s) }
  } catch {
    return { items: [] }
  }
}

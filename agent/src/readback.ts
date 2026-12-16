/**
 * readback.ts — read back candidate items before anything is filed (#854, part of #461).
 *
 * Pure state machine; no clock, no model, no I/O. The caller feeds it candidates (the intent pass, #853), asks it
 * for the next read-back at a pause, and feeds it the user's next turn
 * (`answer`) or the lack of one (`silence`). Only items it returns as `confirmed` may become `explicit` in the
 * ledger; nothing is filed without a yes.
 *
 *   candidate -> offered -> confirmed
 *                        -> dropped   (the user said no)
 *                        -> candidate (first silence, or a filler/unrelated reply: offered once more)
 *                        -> parked    (second silence: the visible loose-ends list)
 */
import { contentWords } from './points.js'
import { clip, norm, NO_RE, type IntentKind } from './intent-pass.js'
import { getReadbackSay } from './prompts.js'

export type ReadbackStatus = 'candidate' | 'offered' | 'confirmed' | 'dropped' | 'parked'
export interface ReadbackItem { id: string; text: string; kind?: IntentKind; status: ReadbackStatus; offers: number }
export interface ReadbackState { items: ReadbackItem[] }

/** Named thresholds: settings to tune, not measured values. */
export interface ReadbackSettings {
  /** At most this many items per read-back. */
  maxPerReadback: number
  /** A read-back that goes unanswered this many times parks the item. */
  maxOffers: number
  /** Item text is clipped to this when spoken. */
  spokenChars: number
  /** Silence before a pause read-back, seconds (the caller's timer reads this). */
  pauseSecondsMin: number
}
export const READBACK_DEFAULTS: ReadbackSettings = { maxPerReadback: 3, maxOffers: 2, spokenChars: 90, pauseSecondsMin: 4 }

export const newReadback = (): ReadbackState => ({ items: [] })

/**
 * Risky actions, one group each: the verb and its noun and gerund forms ("deletion", "publication", "deploying"), so
 * an item phrased that way is as risky as the verb and a reply naming any form of the group names it.
 */
const RISKY_GROUPS: RegExp[] = [
  'public(?:ly)?', 'publi(?:sh\\w*|cation)', 'post(?:s|ed|ing)?', 'tweet\\w*', '(?:send\\w*|sent|e?mail\\w*)',
  'push(?:es|ed|ing)?', 'merg(?:e|es|ed|ing)', 'deploy\\w*', 'releas(?:e|es|ed|ing)', 'ship(?:s|ped|ping|ment)?',
  'delet(?:e|es|ed|ing|ion)', 'remov(?:e|es|ed|ing|al)', 'drop(?:s|ped|ping)?', 'wip(?:e|es|ed|ing)',
  'eras(?:e|es|ed|ing|ure)', 'destr(?:oy\\w*|uction)', 'reset(?:s|ting)?', 'forc(?:e|es|ed|ing)',
  'revo(?:ke|kes|ked|king|cation)', '(?:overwrit(?:e|es|ing|ten)|overwrote)',
].map((p) => new RegExp(`\\b${p}\\b`, 'i'))
/** Items that would publish or destroy something: a yes must name them. */
const isRisky = (text: string): boolean => RISKY_GROUPS.some((re) => re.test(text))

/** Add candidates; an item already known (same text) is not added twice, and a dropped or parked one stays so. */
export function addCandidates(state: ReadbackState, items: Array<{ text: string; kind?: IntentKind }>): ReadbackState {
  const out = state.items.slice()
  for (const it of items) {
    const text = (it.text ?? '').trim()
    if (!text || out.some((x) => norm(x.text) === norm(text))) continue
    out.push({ id: `rb:${out.length + 1}:${norm(text).slice(0, 24)}`, text, ...(it.kind ? { kind: it.kind } : {}), status: 'candidate', offers: 0 })
  }
  return { items: out }
}

/**
 * The next read-back: up to `maxPerReadback` candidates (the ones offered least, then oldest), marked offered,
 * with the sentence to say. Nothing to offer returns `say: null`.
 */
export function offer(state: ReadbackState, s: Partial<ReadbackSettings> = {}): { state: ReadbackState; say: string | null; offered: ReadbackItem[] } {
  const c = { ...READBACK_DEFAULTS, ...s }
  if (state.items.some((i) => i.status === 'offered')) return { state, say: null, offered: [] } // one read-back at a time
  const pick = state.items.filter((i) => i.status === 'candidate' && i.offers < c.maxOffers)
    .sort((a, b) => a.offers - b.offers).slice(0, c.maxPerReadback)
  if (!pick.length) return { state, say: null, offered: [] }
  const ids = new Set(pick.map((p) => p.id))
  const next = state.items.map((i) => (ids.has(i.id) ? { ...i, status: 'offered' as const, offers: i.offers + 1 } : i))
  const offered = next.filter((i) => ids.has(i.id))
  const say = getReadbackSay(offered.map((i) => clip(i.text, c.spokenChars)), offered.filter((i) => isRisky(i.text)).length)
  return { state: { items: next }, say, offered }
}

// Not `isSpokenYes` (founder-queue.ts, a whole yes to post one draft) or `isBareYes` (intent-pass.ts, a bare yes to an
// agent proposal): a batch of items to file needs a yes that is more than "yeah", so these differ on purpose.
const FILLER_RE = /^(?:(?:yeah|yep|yup|yes|uh[- ]?huh|mm+(?:-?hm+)?|hm+|ok(?:ay)?|right|sure|alright|i guess|cool|fine|mhm+)\b[\s,.!?-]*)+$/i
// A yes that clearly covers the batch: "yes please", "go ahead", "both", "file them", "do it".
const COVER_RE = /^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?|alright|please)[\s,.!?-]*)*(?:yes please|yes|correct|confirmed?|go ahead|do it|do that|do them|do both|file (?:it|them|those|that|both|all|all of them|both of them)|both|both of them|all of them|all of those|sounds good|that'?s right|that works|make it so)(?:[\s,.!?-]*(?:please|thanks|thank you|go ahead|do it))*[\s,.!?-]*$/i
const REFUSE_RE = /^(?:not now|skip (?:it|that|them)|never mind|cancel)\b/i
// A yes that is followed by an exclusion ("yeah, but not the retry one"): it confirms nothing.
const EXCLUDE_RE = /\b(?:but|except|without|not|no|skip|skips|skipping|skipped|instead|exclud\w*|minus|leav(?:e|es|ing)|omit\w*|ignor\w*|besides|apart from|aside from|other than|rather than)\b|n't\b/i

/** What a reply to a read-back is. */
export type ReplyKind = 'cover' | 'named' | 'filler' | 'no' | 'other'

/** Every risky action of an item, as one group pattern each (any form of the verb names it); the reply must say each. */
const riskyNeeds = (text: string): RegExp[] => RISKY_GROUPS.filter((re) => re.test(text))

/**
 * Whether the reply names this item. It must say every risky action of the item and share a word that tells the item
 * apart from the other offered ones; an item with no such word (all its words are shared) needs all of them.
 */
function names(reply: string, item: ReadbackItem, offered: ReadbackItem[] = [item]): boolean {
  if (!riskyNeeds(item.text).every((re) => re.test(reply))) return false
  const have = contentWords(reply)
  const want = [...contentWords(item.text)]
  if (!want.length) return false
  const others = new Set<string>()
  for (const o of offered) if (o.id !== item.id) for (const w of contentWords(o.text)) others.add(w)
  const own = want.filter((w) => !others.has(w))
  if (own.length) return own.some((w) => have.has(w))
  if (!want.every((w) => have.has(w))) return false
  // Every word is shared: a longer offered item ("delete the backup copy" for "delete the backup") is the one named
  // when the reply says its extra word.
  const wantSet = new Set(want)
  return !offered.some((o) => {
    if (o.id === item.id) return false
    const ow = contentWords(o.text)
    return want.every((w) => ow.has(w)) && [...ow].some((w) => !wantSet.has(w) && have.has(w))
  })
}
const MAX_NAMED_WORDS = 8
const LEAD_YES = /^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?|alright|please|go ahead|do it)\b[\s,.!?-]*)+/i

export function classifyReply(text: string, offered: ReadbackItem[]): ReplyKind {
  const t = text.trim()
  if (!t) return 'other'
  if (NO_RE.test(t) || REFUSE_RE.test(t)) return 'no'
  const m = t.match(LEAD_YES)
  if (m && EXCLUDE_RE.test(t.slice(m[0].length))) return 'other'
  // A short reply only: "ok so the login test is flaky" is a new request, not a yes to an item.
  const rest = t.slice(m ? m[0].length : 0)
  if (m && rest.split(/\s+/).length <= MAX_NAMED_WORDS && offered.some((i) => names(rest, i, offered))) return 'named'
  if (COVER_RE.test(t)) return 'cover'
  if (FILLER_RE.test(t)) return 'filler'
  return 'other'
}

/**
 * The user's reply to the read-back in progress.
 *  - a clear yes covers every offered item that is not risky; a risky one needs the yes to name it;
 *  - a yes that names some items confirms those and leaves the others as if unanswered;
 *  - "no" drops the offered items;
 *  - a filler "yeah", or anything else, confirms nothing and counts as an unanswered offer.
 */
export function answer(state: ReadbackState, text: string, s: Partial<ReadbackSettings> = {}): { state: ReadbackState; confirmed: ReadbackItem[]; kind: ReplyKind } {
  const offered = state.items.filter((i) => i.status === 'offered')
  if (!offered.length) return { state, confirmed: [], kind: 'other' }
  const kind = classifyReply(text, offered)
  const body = text.trim().replace(LEAD_YES, '')
  const confirmedIds = new Set<string>()
  if (kind === 'cover') for (const i of offered) if (!isRisky(i.text) || names(text, i, offered)) confirmedIds.add(i.id)
  if (kind === 'named') for (const i of offered) if (names(body, i, offered)) confirmedIds.add(i.id)
  const dropped = kind === 'no'
  const next = state.items.map((i) => {
    if (i.status !== 'offered') return i
    if (confirmedIds.has(i.id)) return { ...i, status: 'confirmed' as const }
    if (dropped) return { ...i, status: 'dropped' as const }
    return settleUnanswered(i, s)
  })
  return { state: { items: next }, confirmed: next.filter((i) => confirmedIds.has(i.id)), kind }
}

function settleUnanswered(i: ReadbackItem, s: Partial<ReadbackSettings>): ReadbackItem {
  const c = { ...READBACK_DEFAULTS, ...s }
  return { ...i, status: i.offers >= c.maxOffers ? 'parked' : 'candidate' }
}

/** No answer came: the first time the item stays local and is offered once more, the second time it is parked. */
export function silence(state: ReadbackState, s: Partial<ReadbackSettings> = {}): ReadbackState {
  return { items: state.items.map((i) => (i.status === 'offered' ? settleUnanswered(i, s) : i)) }
}

/** The visible loose-ends list. */
export const looseEnds = (state: ReadbackState): ReadbackItem[] => state.items.filter((i) => i.status === 'parked')

/** Read-backs are on unless `OSBORN_READBACK` is off, 0, false or no. */
export const readbackEnabled = (): boolean => !/^(?:off|0|false|no)$/i.test(process.env.OSBORN_READBACK ?? '')

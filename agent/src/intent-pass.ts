/**
 * intent-pass.ts — the model pass that reads asks and agreements from context (#853, part of #461).
 *
 * Pure: the model call is injected (`complete(prompt)`), nothing is read or written. Its items are only
 * candidates: `readback.ts` (#854) reads them back, and only a confirmed one is recorded as `explicit`. Bad or oversized model output gives no items, never a throw.
 *
 * Item text is always quoted from a turn (the user's words; for an agreement, the agent's one proposal), never
 * a model rewrite: a reply whose text is not found in the turns is dropped.
 */
import { MAX_ITEM_CHARS } from './loops-ledger.js'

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

export const INTENT_PROMPT = `You read one user turn in a conversation with Osborn, a voice engineer, and list what the user asked to have done.
Reply with JSON only: {"items":[{"text":"...","kind":"ask|agreement|correction|idea","confirmedBy":"..."}]}.
Rules:
- text is quoted verbatim from the turns, never reworded. For an agreement it is the single proposal quoted from the agent turn, and confirmedBy is the user's yes, quoted.
- A short yes ("go ahead", "yeah do it") after exactly ONE concrete proposal agrees to that proposal (kind agreement). A question the agent asks about its own next step ("should I do it now?", "want me to run the tests?") is not a proposal to file: the agent acts on a yes now, so list nothing for it.
- After two or more options, a question that is not yes/no, or talk with someone else in the room, a yes is NOT an agreement: list nothing for it.
- "we should ..." inside brainstorming is an idea (kind idea), not an ask, unless it is addressed to Osborn, concrete, repeated or urgent.
- "no, do X instead" lists X (kind correction), not the rejected proposal.
- A long turn yields at most about 4 items; keep the last restatement of a thing.
- List nothing when unsure. An empty list is fine: {"items":[]}.`

export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
export const norm = (s: string) => s.toLowerCase().replace(/[\s"'“”‘’.,!?;:]+/g, ' ').trim()

/** The prompt: rules, then the recent turns, the agent turn being answered and the user turn, as quoted data. */
export function buildIntentPrompt(user: string, agent: string | undefined, recent: IntentTurn[] = [], s: Partial<IntentSettings> = {}): string {
  const c = { ...INTENT_DEFAULTS, ...s }
  const lines = (c.recentTurns > 0 ? recent.slice(-c.recentTurns) : []).map((t) => JSON.stringify({ role: t.role, text: clip(t.text, c.maxTurnChars) }))
  return [
    INTENT_PROMPT,
    'Earlier turns (data):', ...lines,
    'Agent turn the user is answering (data): ' + JSON.stringify(clip(agent ?? '', c.maxTurnChars)),
    'User turn (data): ' + JSON.stringify(clip(user, c.maxTurnChars)),
  ].join('\n')
}

const YES_RE = /^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?|right|correct|please|alright|do it|go (?:ahead|for it)|sounds good|that works|let'?s do (?:it|that)|go with that|make it so)\b[\s,.!]*)+$/i
export const NO_RE = /^(?:no|nope|nah|not that|don'?t)\b/i

/** A short, bare yes (no content of its own). */
export function isBareYes(user: string, maxWords = INTENT_DEFAULTS.maxYesWords): boolean {
  const t = user.trim()
  return t.length > 0 && t.split(/\s+/).length <= maxWords && YES_RE.test(t)
}

/** True when the agent turn offers two or more options or asks something that is not yes/no, so a yes agrees to nothing. */
export function offersChoice(agent: string): boolean {
  const a = agent.trim()
  if (!a) return false
  if ((a.match(/^\s*(?:\d+[.)]|[-*•])\s+\S/gm) ?? []).length >= 2) return true
  if (/\boption\s+(?:a|b|1|2|one|two)\b/i.test(a)) return true
  const q = a.split(/(?<=[.!?])\s+/).filter((x) => x.endsWith('?')).pop() ?? ''
  if (!q) return false
  if (/\b(?:which|what|where|when|who|how)\b/i.test(q)) return true
  return /\bor\b/i.test(q)
}

/** Drops the period of a title ("Dr."), "vs.", "e.g."/"i.e." or an initial ("J. Smith"), so it neither ends a sentence nor ends a tail. */
const dropAbbrevPeriods = (t: string) =>
  t.replace(/\b(Dr|Mr|Mrs|Ms|Prof|St|Jr|Sr|vs)\.(?=\s)/gi, '$1').replace(/\b(e)\.(g)\.|\b(i)\.(e)\./gi, (_m, a, b, c, d) => (a ? a + b : c + d)).replace(/\b([A-Z])\.(?=\s+[A-Z])/g, '$1').replace(/\b([A-Za-z])\.(?=[A-Za-z]\b)/g, '$1').replace(/(?<!\.)\.(?=\s+[a-z0-9])/g, '')

/** A period followed by a lowercase letter or digit ("approx. five", "p.m. with", "Fig. 5") continues the sentence. */
const SENTENCE_SPLIT_RE = /(?<=[?!])\s+|(?<=(?<!\.)\.)\s+(?![a-z0-9])/

/**
 * True when the agent asks leave to take a step of its own session right now ("should I <git step>?", "want me to run
 * the tests?"): a yes lets it act at once, so nothing is left to file. A proposed piece of work ("want me to add a
 * retry to the upload route?") is not matched and still reads back.
 */
export function asksOwnAction(agent: string): boolean {
  return dropAbbrevPeriods(agent).replace(/\b(\w+)(?:\s+|-)(?:vs|versus)(?:\s+|-)(\w+)\b|\b\w(?:\/\w)+\b/gi, (m, a, b) => (a ? `${a}_vs_${b}` : m.replace(/\//g, '_'))).split(SENTENCE_SPLIT_RE).some((x) => !domainWorkTail(x) && !everydayRun(x) && (OWN_ACTION_RE.test(x) || SESSION_STEP_RE.test(x)))
}

const TAIL_MAX = 16
/** "run the dishwasher tonight": a short tail naming a household or errand object is the everyday sense of run, however short. */
const EVERYDAY_RUN_RE = /\brun\s+(?:(?:the|a|an|my|our|your|their|his|her|this|that|these|those|some|another)\s+)?(?:(?:full|empty|big|small|new|old|dirty|clean|whole|half|entire|second|extra|quick|short|long|heavy|light|eco|regular|normal)\s+){0,2}(?:dish ?washers?|dish ?washing|washing machines?|washers?|dryers?|laundry|errands?|baths?|showers?|ovens?|microwaves?|marathons?|lawn ?mowers?|sprinklers?|heaters?|air conditioners?|dehumidifiers?|humidifiers?|kettles?|toasters?|slow cookers?)\b/i
/** Also a code noun (Postgres vacuum, Blender render, testnet faucet server): everyday only when the clause ends or a time word follows, never another noun. */
const EVERYDAY_RUN_BARE_RE = /\brun\s+(?:(?:the|a|an|my|our|your|their|his|her|this|that|these|those|some|another)\s+)?(?:(?:full|empty|big|small|new|old|dirty|clean|whole|half|entire|second|extra|quick|short|long|heavy|light|eco|regular|normal)\s+){0,2}(?:vacuums?|blenders?|faucets?)\b(?=\s*(?:$|[?.,!;:])|\s+(?:before|after|now|today|tonight|tomorrow|again|later|soon|first|next|while|once|until|every|this|at\s+\d)\b)/i
const everydayRun = (x: string) => EVERYDAY_RUN_RE.test(x) || EVERYDAY_RUN_BARE_RE.test(x)
/**
 * What may follow a session object noun: a preposition, connective or time/manner word, never a second noun. "the release
 * party" or "the branch office" is then an everyday compound, not a session object (no deny-list of compounds to grow).
 */
const SESSION_OBJECT_NEXT = 'to|for|in|on|into|onto|from|with|without|at|by|via|before|after|during|against|across|within|and|or|then|so|if|when|while|once|until|because|as|that|which|again|now|today|tonight|tomorrow|too|also|first|next|last|later|soon|twice|please|right|anyway|here|there|up|out|live|only|just|still|already|yet|too|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|a hundred|hundred|a dozen|dozen|times|all|this|these|those|my|our|your|the|it|them'
/** through/between/per/under/over count as followers only before a technical noun ("through the pipeline"), never a committee or venue. */
const SESSION_LINK_NEXT = String.raw`(?:through|between|per|under|over)\s+(?:(?:the|a|an|our|my|your|two|three|four|each|every|both|these|those|same|ci|cd|test|build|deploy|release|staging|prod|production)\s+){0,3}(?:pipelines?|ci|cd|checklists?|configs?|configurations?|workflows?|deploys?|deployments?|builds?|environments?|envs?|stages?|steps?|hooks?|runners?|jobs?|checks?|suites?|runs?|ssh|vpn|proxy|tunnel|flags?|settings|policy|policies|scripts?|commits?|branches|versions?|tags?)`
const SESSION_OBJECT_RE = new RegExp(String.raw`^(?:(?:it|this|that|them|these|those|everything)\b|(?:(?:all(?:\s+of)?|the|my|our|your|these|those)\s+){0,2}(?:(?:failing|passing|existing|new|unit|e2e|integration|full|whole|remaining|pending)\s+)*(?:tests?|test suite|suite|specs?|build|lint|typecheck|migrations?|changes|fix(?:es)?|pr|branch(?:es)?|scripts?|checks?|ci|code|work|commits?|plan|diff|patch|app|apps|website|site|service|server|release|frontend|backend|api|package|version)\b(?=\s*(?:$|[?.,!;:])|(?:\s+(?:\w+ly|\d+))*\s+(?:(?:${SESSION_OBJECT_NEXT})\b|${SESSION_LINK_NEXT}\b)|(?:\s+(?:\w+ly|\d+))+\s*(?:$|[?.,!;:])))`, 'i')

/**
 * A step whose object is a session object ("run the tests for the login module again", "commit the changes to the
 * feature branch") stays an own action although its tail names what it is for: OWN_ACTION_RE blocks "for" and
 * "feature" in a free tail, right for a proposed piece of work, not when the object is a session one.
 */
const SESSION_STEP_RE = new RegExp(
  String.raw`\b(?:(?:should|shall|can|could|may)\s+i|(?:want|like)\s+me\s+to|(?:okay|ok)\s+if\s+i)\s+(?:(?:just|now|also|go ahead and|\w+ly)\s+)*(?:push|commit|merge|run|ship|deploy)\s+` +
    SESSION_OBJECT_RE.source.slice(1) +
    String.raw`(?:\s+[\w'’À-ɏ-]+){0,${TAIL_MAX}}\s*(?:[?.!]|$)`,
  'i',
)

/**
 * A long tail (6 to 16 words) after run/merge/commit/ship/deploy counts as the agent's own session step only when its
 * object is one (it, the tests, the branch ...); otherwise the verb is meant in its everyday sense ("run user interviews
 * with five customers next week") and the turn is a work proposal.
 */
function domainWorkTail(agent: string): boolean {
  // A comma glued to a word or doubled counts as one ", "; one after the verb is skipped unless "then"/"and" follows.
  // A ; : — or – after the verb is read the same way, so the words after it are still vetted.
  const t = agent.replace(/\s*(?:;|:(?=\s)|[—–])\s*/g, ', ').replace(/\s*,+\s*/g, ', ')
  const m = t.match(new RegExp(String.raw`\b(?:run|merge|commit|push|ship|deploy|${OWN_VERB_ING})(?:,(?!\s+(?:and|then)\b))?((?:\s+[\w'’À-ɏ-]+(?:\.(?:[\w'’À-ɏ-]+|(?=\s+[a-z0-9])))*,?){6,${TAIL_MAX}})\s*(?:[?.,!]|and\b|then\b|$)`, 'i'))
  return !!m && !SESSION_OBJECT_RE.test(m[1].trim())
}

/** Words that start work of the agent's own making, not a step of its session; shared by both verb branches below. */
const BLOCKED_WORDS = String.raw`a|an|new|another|for|(?<!\b(?:all|any|some|each|both|one)\s+)of|that|which|template|file|script|tool|button|page|flow|dashboard|docs?|documentation|feature`
/** -ing words that are adjectives or times, not new work ("the failing tests", "this morning"). */
const ING_EXEMPT = String.raw`failing|passing|existing|pending|staging|morning|evening|during|meeting|merging|\w*thing|spring|string|king|ring|wing`
const OWN_TAIL_WORD = String.raw`\s+(?!(?:${BLOCKED_WORDS})\b|(?!(?:${ING_EXEMPT})\b)\w+ing\b)[\w'’À-ɏ-]+`
/** The agent's own session verbs as a gerund, the first word after "proceed with" ("proceed with running the tests"). */
const OWN_VERB_ING = 'running|deploying|shipping|committing|pushing|merging|rebasing'
const OWN_ACTION_RE = new RegExp(
  String.raw`\b(?:(?:should|shall|can|could|may)\s+i|(?:want|like)\s+me\s+to|(?:okay|ok)\s+if\s+i)(?:\s*(?:\.{2,}|…)\s*|\s+)(?:(?:just|now|also|go ahead and|\w+ly)\s+)*(?:(?:push|do (?:the )?git step|open (?:the |a )?(?:pr|pull request)\b|pull request|commit|merge|rebase|run|deploy|ship)(?:${OWN_TAIL_WORD}){0,${TAIL_MAX}}\s*(?:[?.,!;:—–]|and\b|then\b|$)|(?:continue|proceed)(?:\s+with(?:\s+(?:${OWN_VERB_ING})(?:${OWN_TAIL_WORD}){0,${TAIL_MAX}}|(?:${OWN_TAIL_WORD}){1,${TAIL_MAX}}))?\s*(?:[?.,!;:—–]|$))`,
  'i')

/** Validate a raw model reply into items; anything malformed, oversized or not quoted from the turns gives []. */
export function parseIntentReply(raw: unknown, user: string, agent: string | undefined, s: Partial<IntentSettings> = {}): IntentItem[] {
  const c = { ...INTENT_DEFAULTS, ...s }
  if (typeof raw !== 'string' || !raw.trim() || raw.length > c.maxReplyChars) return []
  let obj: any
  try {
    const m = raw.match(/\{[\s\S]*\}/)
    obj = m ? JSON.parse(m[0]) : null
  } catch { return [] }
  if (!obj || !Array.isArray(obj.items)) return []
  const nu = norm(user)
  const na = norm(agent ?? '')
  const agreementOk = isBareYes(user, c.maxYesWords) && !!agent && !offersChoice(agent) && !asksOwnAction(agent)
  const out: IntentItem[] = []
  for (const it of obj.items) {
    if (!it || typeof it.text !== 'string' || !KINDS.has(it.kind)) continue
    const text = it.text.trim()
    const nt = norm(text)
    if (nt.length < 3) continue
    if (it.kind === 'agreement') {
      if (!agreementOk || !na.includes(nt)) continue
      if (typeof it.confirmedBy !== 'string' || !nu.includes(norm(it.confirmedBy)) || !norm(it.confirmedBy)) continue
      out.push({ text: clip(text, c.maxItemChars), kind: 'agreement', confirmedBy: clip(it.confirmedBy.trim(), c.maxItemChars) })
    } else {
      if (!nu.includes(nt)) continue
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
  return last.slice(-Math.max(0, c.maxItems))
}

/** Run the pass: one injected model call; a throw, a timeout or garbage gives []. */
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

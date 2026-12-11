// Follow-through (#378): the pure rules behind POST /api/follow-through.
// Which repos may receive issues, what an item may say, and what may go public.
import { redactSecrets } from './redactSecrets'
import { FOLLOW_UP_ORIGINS, FOLLOW_UP_SOURCES, isUserExplicit, type FollowUpItem } from './github-issue-mirror'
import { createRateLimiter } from './demo-rate-limit'

export const MAX_ITEMS = 20
export const MAX_TEXT = 200
const KEY_RE = /^[0-9a-f]{12}$/
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const SOURCES = new Set<string>(FOLLOW_UP_SOURCES)
const ORIGINS = new Set<string>(FOLLOW_UP_ORIGINS)

/** `owner/repo` with GitHub's name characters only. */
export const validRepo = (repo: string): boolean => REPO_RE.test(repo)

/** Items a single account may send to GitHub per rolling 24h. */
export const DAILY_ITEM_CAP = 30
// In memory, per server process (slice 1: no rate-limit table exists in Supabase). A restart
// or a second instance resets it; the admin-only rule is what bounds who can file at all.
export const accountLimiter = createRateLimiter({ limit: DAILY_ITEM_CAP, windowMs: 24 * 60 * 60_000, maxKeys: 10_000 })

/** Absolute, home-relative, Windows and relative (`src/x/y.ts`) file paths → `<path>` (URLs are left alone). */
function scrubPaths(text: string): string {
  return (text ?? '')
    .replace(/(^|[^\w:/.~-])(?:~\/|\/)(?:[^\s/'"`<>()]+\/)+[^\s'"`<>()]*/g, '$1<path>')
    .replace(/\b[A-Za-z]:\\(?:[^\s\\'"`<>]+\\)*[^\s'"`<>]*/g, '<path>')
    .replace(/(^|[\s([{'"`])(?:\.{1,2}\/)?(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8}\b/g, '$1<path>')
}

/** A plan excerpt or a capture's evidence: the same scrub per line, line breaks kept, capped. */
const MAX_BODY_TEXT = 1200 // keep equal to MAX_PLAN_BODY in agent/src/loops-ledger.ts
function scrubBody(text: string): string {
  return redactSecrets(text ?? '').split('\n').map((l) => scrubText(l).slice(0, 300)).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_BODY_TEXT)
}

/** Item text as it may leave the machine: path-scrubbed, secret- and email-redacted, one line, capped. */
export function scrubText(text: string): string {
  return redactSecrets(scrubPaths(text))
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    // Another item's dedup marker in this text would make that item look already filed.
    .replace(/osborn-fp-/gi, 'osborn-fp ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT)
}

/** Validate and clean one posted item, or null. Text goes through `scrubText`. */
export function cleanItem(raw: unknown): FollowUpItem | null {
  const o = raw as Record<string, unknown> | null
  if (!o || typeof o !== 'object') return null
  if (typeof o.key !== 'string' || !KEY_RE.test(o.key)) return null
  if (typeof o.kind !== 'string' || !/^[a-z_]{2,32}$/.test(o.kind)) return null
  if (typeof o.text !== 'string') return null
  if (typeof o.source !== 'string' || !SOURCES.has(o.source)) return null
  if (typeof o.origin !== 'string' || !ORIGINS.has(o.origin)) return null
  const text = scrubText(o.text)
  if (!text) return null
  const detail = o.kind === 'tested_change' ? cleanDetail(o.detail) : undefined
  if (o.kind === 'tested_change' && !detail) return null
  const snapshot = o.kind === 'tangent' ? cleanSnapshot(o.snapshot) : undefined
  if (o.kind === 'tangent' && !snapshot) return null
  const body = (o.kind === 'plan_file' || o.kind === 'osborn_report') && typeof o.body === 'string' ? scrubBody(o.body) : ''
  return {
    key: o.key,
    kind: o.kind,
    text,
    source: o.source as FollowUpItem['source'],
    origin: o.origin as FollowUpItem['origin'],
    ...(typeof o.turn === 'number' && Number.isFinite(o.turn) ? { turn: o.turn } : {}),
    ...(detail ? { detail } : {}),
    ...(snapshot ? { snapshot } : {}),
    ...(body ? { body } : {}),
    ...(o.kind === 'plan_file' && o.update === true ? { update: true } : {}),
  }
}

/** A test file that may be linked: repo-relative, plain characters, a test or spec file, no `..`. */
const TEST_PATH_RE = /^(?!\/)(?!.*\.\.)[\w@.\-/]{1,160}\.(?:test|spec)\.[cm]?[jt]sx?$|^(?!\/)(?!.*\.\.)[\w@.\-/]{1,160}\.test\.mjs$/
const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string').slice(0, max).map(scrubText).filter(Boolean)

/** The sections of a tested-change item (#373), each string scrubbed like the text; null when it is not an object. */
function cleanDetail(raw: unknown): FollowUpItem['detail'] | null {
  const d = raw as Record<string, unknown> | null
  if (!d || typeof d !== 'object') return null
  const tests = (Array.isArray(d.tests) ? d.tests : []).filter((t): t is string => typeof t === 'string' && TEST_PATH_RE.test(t)).slice(0, 10)
  const unfinished = typeof d.unfinished === 'string' ? scrubText(d.unfinished) : ''
  return {
    steps: strings(d.steps, 8), doneWhen: strings(d.doneWhen, 6), tests,
    ...(unfinished ? { unfinished } : {}), ...(d.result === 'PASS' || d.result === 'FAIL' ? { result: d.result } : {}),
  }
}

/** The snapshot of a parked tangent (#884), each line scrubbed like the text; null when it is not an object or has no lines. */
function cleanSnapshot(raw: unknown): FollowUpItem['snapshot'] | null {
  const d = raw as Record<string, unknown> | null
  if (!d || typeof d !== 'object') return null
  const snap = { decisions: strings(d.decisions, 8), openQuestions: strings(d.openQuestions, 8), running: strings(d.running, 8) }
  return snap.decisions.length || snap.openQuestions.length || snap.running.length ? snap : null
}

/**
 * Wording that may describe an undisclosed vulnerability. A deliberately blunt, fail-closed screen
 * (a false hit only keeps an item local): the app has no private-advisory path, so a security
 * item must never become a public issue.
 */
const SECURITY_RE = /\b(security|vulnerabilit\w*|exploit\w*|cves?(?:-\d+)?|xss|csrf|ssrf|sql injection|rce|privilege escalation|auth(?:entication|orization)? bypass|api[ _-]?keys?|(?:leak(?:ed|s)?|exposed?|hard-?coded|stolen|compromised|plaintext)\s+(?:the\s+|a\s+|an\s+|our\s+)?(?:\w+\s+)?(?:keys?|tokens?|secrets?|passwords?|credentials?)|(?:keys?|tokens?|secrets?|passwords?|credentials?)\s+(?:is |are |was |were )?(?:leak(?:ed|s|ing)|exposed|stolen|compromised|in plaintext)|\w+_(?:key|secret|token|password))\b/i
export const looksSecurityRelated = (text: string): boolean => SECURITY_RE.test(text)

/** Osborn's own repo, the only one a capture files to; fixed, so a `GITHUB_REPO` override cannot hold every capture. */
const OSBORN_OWN_REPO = 'erriccc/osborn'

/**
 * Into a public (or unknown-visibility) repo only the user's own explicit asks from the mic file, and never a security one.
 * An Osborn capture (#583) files only into Osborn's own repo (`repo`), whatever its visibility, and never a security one.
 */
export function mayFile(item: FollowUpItem, repoPrivate: boolean, repo?: string): boolean {
  if (item.kind === 'osborn_report') return repo?.toLowerCase() === OSBORN_OWN_REPO && !looksSecurityRelated(`${item.text}\n${item.body ?? ''}`)
  if (repoPrivate) return true
  // A plan-file update edits an issue's body: private repos only (#451); nothing about a plan reaches a public repo without the owner's say.
  if (item.update) return false
  // A tested change (#373) is the tester's own record of a user-facing change: it files to a public repo too, unless any
  // of it sounds security-related (held: this app has no private-advisory path yet, so it stays local).
  if (item.kind === 'tested_change' && item.detail) {
    const d = item.detail
    return !looksSecurityRelated([item.text, ...d.steps, ...d.doneWhen, d.unfinished ?? '', ...d.tests].join('\n'))
  }
  // A parked tangent (#884) files to a public repo on the same terms, with its snapshot screened too.
  if (item.kind === 'tangent' && item.snapshot) {
    const d = item.snapshot
    return !looksSecurityRelated([item.text, ...d.decisions, ...d.openQuestions, ...d.running].join('\n'))
  }
  // A correction the user repeated across sessions (#845) files on the same terms, screened for security.
  if (item.kind === 'correction') return !looksSecurityRelated(item.text)
  return isUserExplicit(item) && !looksSecurityRelated(item.text)
}

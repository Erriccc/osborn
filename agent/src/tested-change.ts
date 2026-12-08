/**
 * tested-change.ts — a tested change becomes a follow-through item (#373).
 *
 * The tester ends its return with EXPERIENCE / CHECK / DONE WHEN / UNFINISHED sections (agent/plugin/agents/tester.md). This
 * reads them, redacts, and gives the ledger one `tested_change` record; the existing flush files it (loops-flush.ts)
 * and the frontend writes the issue (github-issue-mirror.ts). Nothing here talks to GitHub.
 */
import { redactSecrets } from './content/secret-rules.js'
import { loopIds, MAX_ITEM_CHARS, type LoopRecordInput } from './loops-ledger.js'

export interface TestedChangeDetail {
  steps: string[]
  doneWhen: string[]
  /** Repo-relative test file paths (`isTestPath`). */
  tests: string[]
  /** What is left, when the work is not finished; the issue then says so. */
  unfinished?: string
  result?: 'PASS' | 'FAIL'
}

const MAX_STEPS = 8
const MAX_DONE = 6
const MAX_TESTS = 10
const MAX_LINE = 240
// A test file path as it may be linked: repo-relative, plain characters, a test or spec file, never `..`.
const TEST_PATH_RE = /^(?!\/)(?!.*\.\.)[\w@.\-/]{1,160}\.(?:test|spec)\.[cm]?[jt]sx?$|^(?!\/)(?!.*\.\.)[\w@.\-/]{1,160}\.test\.mjs$/

export const isTestPath = (p: string): boolean => TEST_PATH_RE.test(p)

const HEADING_RE = /^[\s\-*#>]*(?:\*\*)?(EXPERIENCE|CHECK|DONE WHEN|UNFINISHED|TEST FILES|RESULT)(?:\*\*)?\s*:\s*(?:\*\*)?(.*)$/i

// Any other all-caps heading of the tester's return (OUTPUT:, ROOT CAUSE:, ...) ends the section above it.
const OTHER_HEADING_RE = /^[\s\-*#>]*(?:\*\*)?[A-Z][A-Z /&]{2,}(?:\*\*)?\s*:/

const clean = (s: string, max = MAX_LINE): string => {
  const t = redactSecrets(String(s || '')).replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}
export const bullet = (l: string): string => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*(?:\[[ xX]\]\s*)?/, '')

/** Section name → its lines (the text after the heading on its own line comes first). */
export function sections(msg: string, headingRe: RegExp = HEADING_RE): Map<string, string[]> {
  const out = new Map<string, string[]>()
  let cur: string[] | null = null
  for (const line of String(msg || '').split('\n')) {
    const m = headingRe.exec(line)
    if (m) {
      cur = []
      out.set(m[1].toUpperCase(), cur)
      if (m[2].trim()) cur.push(m[2])
    } else if (OTHER_HEADING_RE.test(line)) cur = null
    else if (cur && line.trim()) cur.push(line)
  }
  return out
}

/**
 * The ledger record for a tester's return, or null when it did not say what the user will experience (nothing is
 * invented from the diff). The issue's title line is the EXPERIENCE sentence.
 */
export function testedChangeRecord(testerReturn: string): LoopRecordInput | null {
  const sec = sections(testerReturn)
  const experience = clean((sec.get('EXPERIENCE') ?? []).map(bullet).join(' '), MAX_ITEM_CHARS)
  if (!experience) return null
  const list = (name: string, max: number) => (sec.get(name) ?? []).map((l) => clean(bullet(l))).filter(Boolean).slice(0, max)
  const tests = [...new Set((sec.get('TEST FILES') ?? []).join(' ').split(/[\s,;()`]+/).map((t) => t.trim()).filter(isTestPath))].slice(0, MAX_TESTS)
  const unfinishedRaw = clean((sec.get('UNFINISHED') ?? []).map(bullet).join(' '))
  const unfinished = /^(none|nothing|n\/a|no)\b\.?$/i.test(unfinishedRaw) ? '' : unfinishedRaw
  const resultWord = /^\s*(PASS|FAIL)\b/i.exec((sec.get('RESULT') ?? [''])[0])?.[1]?.toUpperCase() as 'PASS' | 'FAIL' | undefined
  const detail: TestedChangeDetail = {
    steps: list('CHECK', MAX_STEPS), doneWhen: list('DONE WHEN', MAX_DONE), tests,
    ...(unfinished ? { unfinished } : {}), ...(resultWord ? { result: resultWord } : {}),
  }
  return { kind: 'tested_change', id: loopIds.tested(experience), text: experience, detail, source: 'inferred', origin: 'tool' }
}

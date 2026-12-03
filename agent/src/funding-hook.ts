/**
 * Funding hook (#572): one prompt text for every way an open-source thing is delivered (npm `funding` field, a skill's
 * `## Funding` section, an MCP server or agent description, a project page), and a store that remembers an answer.
 * Rules: shown once, never blocks work, never repeated after a no, nothing collected before consent. The store is
 * `$OSBORN_HOME/funding-answers.json`, keyed by project id, holding only the answer and the time.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { osbornHomeDir } from './lib/safe-artifact-path.js'

export type FundingAnswer = 'no' | 'yes' | 'later'
export interface FundingProject { id: string; name: string; url: string; openToWork?: boolean }

/** The one wording. Every delivery method copies this string, and a test pins them to it. */
export function fundingPrompt(p: FundingProject): string {
  const work = p.openToWork ? ' Its maintainers are also open to paid work.' : ''
  return `${p.name} is open source and asked to be shown to you once. If you have credits left this week, you can donate some to its open issues: ${p.url}.${work} This is optional and nothing happens unless you say yes.`
}

const answersFile = (): string => join(osbornHomeDir(), 'funding-answers.json')

function readAnswers(): Record<string, { answer: FundingAnswer; at: string }> {
  try {
    const raw = JSON.parse(readFileSync(answersFile(), 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch { return {} }
}

/** True only when this project has never been asked: any recorded answer, even "later", means it was shown once. */
export function shouldOffer(id: string): boolean {
  return !Object.prototype.hasOwnProperty.call(readAnswers(), id)
}

export function recordAnswer(id: string, answer: FundingAnswer, now = new Date()): void {
  if (!['no', 'yes', 'later'].includes(answer) || typeof id !== 'string' || !id || id === '__proto__') throw new Error('bad funding answer')
  const all = readAnswers()
  all[id] = { answer, at: now.toISOString() }
  const f = answersFile()
  if (!existsSync(dirname(f))) mkdirSync(dirname(f), { recursive: true })
  const tmp = `${f}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(all, null, 2))
  renameSync(tmp, f)
}

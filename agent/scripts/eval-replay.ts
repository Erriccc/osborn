/**
 * Replay a prompt change against the frozen failure set and print before/after per case.
 *   npx tsx scripts/eval-replay.ts --before <prompt file> --after <prompt file> [--cases evals/failures.json] [--model claude-haiku-5-5]
 * Needs ANTHROPIC_API_KEY: one Messages call per case per prompt. Each case's redacted text and both prompt files are sent to the Anthropic API.
 */
import { readFileSync } from 'node:fs'
import Anthropic from '@anthropic-ai/sdk'
import { HAIKU_MODEL as ISSUE_FILER_MODEL } from '../src/anthropic-message.js'
import { replay, formatReplay, validateCases, type Responder } from '../evals/replay.js'

const args = process.argv.slice(2)
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined }
const [before, after] = ['before', 'after'].map(k => opt(k))
if (!before || !after) { console.error('Usage: eval-replay.ts --before <prompt file> --after <prompt file> [--cases <file>] [--model <id>]'); process.exit(2) }
if (!process.env.ANTHROPIC_API_KEY) { console.error('ANTHROPIC_API_KEY is not set'); process.exit(1) }
const cases = validateCases(JSON.parse(readFileSync(opt('cases') || new URL('../evals/failures.json', import.meta.url), 'utf-8')))
const client = new Anthropic()
const model = opt('model') || ISSUE_FILER_MODEL
const respond: Responder = async (system, input) => {
  const r = await client.messages.create({ model, max_tokens: 600, system, messages: [{ role: 'user', content: input }] })
  return r.content.map(b => (b.type === 'text' ? b.text : '')).join('')
}
console.log(formatReplay(await replay(cases, readFileSync(before, 'utf-8'), readFileSync(after, 'utf-8'), respond)))

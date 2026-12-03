// #840: voice-facing prompts and notices tell the model to name items by topic, not issue/PR number.
// Run with `npx tsx agent/tests/speak-by-topic.test.ts`.
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DIRECT_MODE_PROMPT, SPEAK_BY_TOPIC, SPEAK_BY_TOPIC_SHORT, getRealtimeInstructions, getUndeliveredNote, getSpokeReport, getFollowThroughRecap } from '../src/prompts.js'

const dir = dirname(fileURLToPath(import.meta.url))

assert.match(SPEAK_BY_TOPIC, /never by its issue or PR number/)
assert.match(SPEAK_BY_TOPIC, /unless the user used that number first/)

const texts: Record<string, string> = {
  direct: DIRECT_MODE_PROMPT,
  realtime: getRealtimeInstructions('/tmp/x'),
  undelivered: getUndeliveredNote([{ text: 'fix the login bug', result: 'done' }]),
  spokeReport: getSpokeReport({ project: 'osborn', sessionId: 'abcdef012345', status: 'done', summary: 'finished' }),
  recap: getFollowThroughRecap([{ text: 'tidy the docs' } as any]),
}
assert.ok(texts.spokeReport.includes(SPEAK_BY_TOPIC_SHORT), 'spokeReport carries the short rule')
delete texts.spokeReport
for (const [name, t] of Object.entries(texts)) assert.ok(t.includes(SPEAK_BY_TOPIC), `${name} carries the rule`)

const pipeline = readFileSync(join(dir, '../src/prompts/direct-mode-research.md'), 'utf-8')
assert.match(pipeline, /never by issue or PR number, unless the user used that number first/)

console.log('ok')

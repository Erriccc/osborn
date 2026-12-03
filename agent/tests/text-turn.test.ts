// WhatsApp text turn (#679): read-only tools and the reply clip.
// Run: npx tsx agent/tests/text-turn.test.ts
import assert from 'node:assert'
import { clipReply, textTurnOptions, TEXT_TURN_MAX_REPLY } from '../src/text-turn.js'

assert.equal(clipReply('  hi  '), 'hi')
const long = clipReply('x'.repeat(TEXT_TURN_MAX_REPLY + 50))
assert(long.startsWith('x'.repeat(TEXT_TURN_MAX_REPLY)) && long.includes('Cut short'))

const o = textTurnOptions('/tmp', new AbortController())
assert.deepEqual(o.allowedTools, ['Read', 'Glob', 'Grep'])
for (const t of ['Bash', 'Write', 'Edit']) assert(o.disallowedTools!.includes(t), t)
const deny = await o.canUseTool!('Bash', { command: 'ls' }, {} as any)
assert.equal(deny.behavior, 'deny')
const allow = await o.canUseTool!('Read', { file_path: '/x' }, {} as any)
assert.equal(allow.behavior, 'allow')
assert(!('resume' in o) && !('continue' in o))
console.log('text-turn ok')

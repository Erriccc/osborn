// Per-request outcome records derived from a session JSONL (#843).
// Run: cd agent && npx tsx tests/outcomes.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = mkdtempSync(join(tmpdir(), 'outcomes-test-'))
process.env.CLAUDE_CONFIG_DIR = root
const { deriveOutcomes, writeOutcomes } = await import('../src/outcomes.js')
const { getSessionPaths } = await import('../src/session-access.js')

const user = (ts: string, text: string, extra: any = {}) => ({ type: 'user', timestamp: ts, message: { role: 'user', content: text }, ...extra })
const asst = (ts: string, content: any[], model = 'claude-sonnet-5-5') => ({ type: 'assistant', timestamp: ts, message: { role: 'assistant', model, content } })
const say = (t: string) => ({ type: 'text', text: t })
const task = (agent: string) => ({ type: 'tool_use', id: 't1', name: 'Task', input: { subagent_type: agent, prompt: 'x' } })

// Request 1 is interrupted and then corrected; request 2 is the correction and finishes cleanly.
const session = [
  user('2026-01-01T10:00:00Z', 'Add a dark mode toggle to the settings page'),
  asst('2026-01-01T10:00:05Z', [say('On it'), task('writer')]),
  user('2026-01-01T10:00:08Z', '[Request interrupted by user]'),
  user('2026-01-01T10:00:20Z', 'No, I meant the dashboard, not the settings page'),
  asst('2026-01-01T10:00:30Z', [say('Done')], 'claude-opus-5-5'),
  { type: 'user', timestamp: '2026-01-01T10:00:31Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
  user('2026-01-01T10:00:32Z', '[NOTIFICATION] a spoke finished'),
]

const recs = deriveOutcomes(session, 'abc')
assert.equal(recs.length, 2, 'two requests; notifications and tool results are not requests')
assert.deepEqual(recs[0], {
  v: 1, sessionId: 'abc', requestAt: '2026-01-01T10:00:00Z', doneAt: '2026-01-01T10:00:08Z',
  interruptions: 1, correction: true, rephrase: false, rework: false, subAgents: ['writer'], model: 'claude-sonnet-5-5',
})
assert.equal(recs[1].requestAt, '2026-01-01T10:00:20Z')
assert.equal(recs[1].doneAt, '2026-01-01T10:00:32Z')
assert.equal(recs[1].model, 'claude-opus-5-5')
assert.equal(recs[1].correction, false)
assert.equal(recs[1].interruptions, 0)
console.log('ok    correction + interruption fields')

// No transcript text in a record.
assert.ok(!JSON.stringify(recs).includes('dark mode'), 'records hold no request text')
console.log('ok    no transcript text')

// Rephrase and rework read the next request.
const r2 = deriveOutcomes([
  user('2026-01-01T11:00:00Z', 'rename the config loader function please'),
  asst('2026-01-01T11:00:02Z', [say('ok')]),
  user('2026-01-01T11:00:10Z', 'please rename the config loader function'),
  asst('2026-01-01T11:00:12Z', [say('ok')]),
  user('2026-01-01T11:00:20Z', 'try again from scratch'),
])
assert.equal(r2[0].rephrase, true)
assert.equal(r2[1].rework, true)
assert.equal(r2[2].doneAt, null, 'nothing followed the last request')
console.log('ok    rephrase, rework, open request')

// Voice-path interruption marker on the next request counts once.
const r3 = deriveOutcomes([
  user('2026-01-01T12:00:00Z', 'summarise the repo'),
  asst('2026-01-01T12:00:01Z', [say('well')]),
  user('2026-01-01T12:00:05Z', '[INTERRUPTED] shorter please'),
])
assert.equal(r3[0].interruptions, 1)
console.log('ok    voice interruption marker')

// Sidechain entries are ignored.
assert.equal(deriveOutcomes([user('2026-01-01T13:00:00Z', 'hi there friend', { isSidechain: true })]).length, 0)
console.log('ok    sidechain ignored')

// A real session file writes outcomes.jsonl under the session workspace.
const cwd = join(root, 'proj')
mkdirSync(cwd, { recursive: true })
const paths = getSessionPaths('sess-1', cwd)
mkdirSync(join(paths.conversation, '..'), { recursive: true })
writeFileSync(paths.conversation, session.map(e => JSON.stringify(e)).join('\n') + '\n')
const out = writeOutcomes('sess-1', cwd)
assert.ok(out && existsSync(out) && out.endsWith(join('osb', 'sess-1', 'outcomes.jsonl')))
const lines = readFileSync(out!, 'utf-8').trim().split('\n').map(l => JSON.parse(l))
assert.equal(lines.length, 2)
assert.equal(writeOutcomes('missing', cwd), null)
console.log('ok    writes outcomes.jsonl')
console.log('pass')

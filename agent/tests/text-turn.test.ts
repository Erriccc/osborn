// WhatsApp text turn (#679): read-only tools and the reply clip.
// Run: npx tsx agent/tests/text-turn.test.ts
import assert from 'node:assert'
import { clipReply, finishReply, GREP_SECRET_EXCLUDES, textTurnOptions, textTurnPathOk, TEXT_TURN_MAX_REPLY } from '../src/text-turn.js'

assert.equal(clipReply('  hi  '), 'hi')
const long = clipReply('x'.repeat(TEXT_TURN_MAX_REPLY + 50))
assert(long.startsWith('x'.repeat(TEXT_TURN_MAX_REPLY)) && long.includes('Cut short'))

const o = textTurnOptions('/tmp', new AbortController())
// a pre-approved tool skips canUseTool, so none may be pre-approved; the hook enforces the rule
assert(!o.allowedTools || o.allowedTools.length === 0)
const hook: any = o.hooks!.PreToolUse![0].hooks[0]
const hk = async (tool: string, ti: any) => (await hook({ tool_name: tool, tool_input: ti }, undefined, {})).hookSpecificOutput
assert.equal((await hk('Read', { file_path: '/tmp/.env' })).permissionDecision, 'deny')
assert.equal((await hk('Read', { file_path: '/etc/passwd' })).permissionDecision, 'deny')
assert.equal((await hk('Bash', { command: 'ls' })).permissionDecision, 'deny')
assert.equal((await hk('Read', { file_path: '/tmp/a.ts' })).permissionDecision, 'allow')
assert((await hk('Grep', { pattern: 'x' })).updatedInput.glob.includes('!**/.env*'))
for (const t of ['Bash', 'Write', 'Edit']) assert(o.disallowedTools!.includes(t), t)
const deny = await o.canUseTool!('Bash', { command: 'ls' }, {} as any)
assert.equal(deny.behavior, 'deny')
const allow = await o.canUseTool!('Read', { file_path: '/tmp/a.ts' }, {} as any)
assert.equal(allow.behavior, 'allow')
assert(textTurnPathOk('src/a.ts', '/tmp'))
for (const bad of ['/etc/passwd', '../x', '.env', 'sub/.env.local', '/tmp/.git/config', '.ssh/id_rsa', 'config.yaml']) assert(!textTurnPathOk(bad, '/tmp'), bad)
assert.equal((await o.canUseTool!('Read', { file_path: '/home/u/.claude/.credentials.json' }, {} as any)).behavior, 'deny')
assert.equal((await o.canUseTool!('Glob', { pattern: '../../**' }, {} as any)).behavior, 'deny')
for (const tool of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task', 'mcp__x__y']) {
  assert.equal((await o.canUseTool!(tool, { file_path: '/tmp/a.ts' }, {} as any)).behavior, 'deny', tool)
}
for (const bad of ['.env', 'sub/.env.local', 'config.yaml', 'id_rsa', 'server.pem', '.credentials.json', '/tmp/../etc/passwd']) {
  assert.equal((await o.canUseTool!('Read', { file_path: bad }, {} as any)).behavior, 'deny', `Read ${bad}`)
  assert.equal((await o.canUseTool!('Grep', { pattern: 'x', path: bad }, {} as any)).behavior, 'deny', `Grep ${bad}`)
}
assert.equal((await o.canUseTool!('Glob', { pattern: '/etc/*' }, {} as any)).behavior, 'deny')
const g: any = await o.canUseTool!('Grep', { pattern: 'x', glob: '*.ts' }, {} as any)
assert.equal(g.behavior, 'allow')
assert(g.updatedInput.glob.startsWith('*.ts ') && g.updatedInput.glob.includes(GREP_SECRET_EXCLUDES) && g.updatedInput.glob.includes('!**/.env*'))
assert.deepEqual(o.settingSources, [])
const leaked = finishReply('key sk-ant-api03-' + 'a'.repeat(40) + ' done')
assert(!leaked.includes('sk-ant-api03-aaaa'), leaked)
assert(!('resume' in o) && !('continue' in o))
console.log('text-turn ok')

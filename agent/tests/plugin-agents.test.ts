// Core agents live in agent/plugin/agents/<name>.md (Claude Code plugin layout, #868) and the runtime builds
// NAMED_AGENTS from them. Run with `npx tsx agent/tests/plugin-agents.test.ts`.
import assert from 'node:assert'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAMED_AGENTS } from '../src/claude-llm.js'
import { coreRole, roleOf, isRole, parseFrontMatter, pluginKeyed } from '../src/agent-store.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const agentsDir = join(root, 'plugin/agents')
const files = readdirSync(agentsDir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort()

// One file per core agent, with the plugin front matter and an Osborn role.
assert.deepEqual(files, Object.keys(NAMED_AGENTS).sort(), 'plugin/agents and NAMED_AGENTS list the same agents')
for (const n of files) {
  const { meta, body } = parseFrontMatter(readFileSync(join(agentsDir, `${n}.md`), 'utf-8'))
  assert.equal(meta.name, n, `${n}: name`)
  assert.ok(meta.description && meta.model && meta.tools, `${n}: description, model, tools`)
  assert.ok(isRole(meta.role), `${n}: role is a known role`)
  assert.ok(body.trim().length > 500, `${n}: has a prompt`)
}
assert.ok(existsSync(join(root, 'plugin/.claude-plugin/plugin.json')), 'plugin manifest exists')
assert.equal(JSON.parse(readFileSync(join(root, 'plugin/.claude-plugin/plugin.json'), 'utf-8')).name, 'osborn')

// roleOf and coreRole accept osborn:<name>.
for (const n of files) {
  assert.equal(coreRole(n, NAMED_AGENTS as any), n)
  assert.equal(coreRole(`osborn:${n}`, NAMED_AGENTS as any), n)
  assert.equal(roleOf(`osborn:${n}`, undefined, NAMED_AGENTS as any), n)
}
assert.equal(coreRole('osborn:nobody', NAMED_AGENTS as any), null)
assert.equal(coreRole('other:writer', NAMED_AGENTS as any), null)
assert.equal(coreRole('osborn:osborn:writer', NAMED_AGENTS as any), null)
assert.equal(roleOf('osborn:writer', { 'osborn:writer': 'reader' }, NAMED_AGENTS as any), 'reader', 'a saved user row still wins')

// Every agent named in the prompts and chain reminders exists as osborn:<name>.
const prompts = join(root, 'src/prompts')
const named = new Set<string>()
for (const f of readdirSync(prompts).filter((f) => /^chain-after-.*\.md$/.test(f))) {
  const text = readFileSync(join(prompts, f), 'utf-8')
  for (const m of text.matchAll(/`([a-z]+)`/g)) if (m[1] !== 'agent') named.add(m[1])
  named.add(f.replace(/^chain-after-|\.md$/g, ''))
}
const shape = readFileSync(join(prompts, 'turn-shape-reminder.md'), 'utf-8')
const st = /subagent_type='([^)]*?)'\|?, run_in_background/.exec(shape)?.[0] ?? ''
for (const m of st.matchAll(/'(?:osborn:)?([a-z]+)'/g)) named.add(m[1])
for (const n of ['researcher', 'reasoner', 'planner', 'writer', 'tester', 'steward', 'reviewer']) assert.ok(st.includes(`'osborn:${n}'`), `Task subagent_type names osborn:${n}`)
for (const n of ['researcher', 'reasoner', 'planner', 'writer', 'tester', 'steward', 'reviewer']) assert.ok(named.has(n), `${n} is named in the prompts`)
for (const n of named) {
  if (n === 'task' || n === 'run_in_background') continue
  if (!/^(researcher|reasoner|planner|writer|tester|steward|reviewer)$/.test(n)) continue
  assert.ok(coreRole(`osborn:${n}`, NAMED_AGENTS as any), `osborn:${n} exists`)
}
// The SDK `agents` roster: built-ins under osborn:<name>, user agents untouched, nothing mutated.
const roster = { writer: { model: 'haiku' }, mine: { model: 'opus' } }
const keyed = pluginKeyed(roster, NAMED_AGENTS as any)
assert.deepEqual(Object.keys(keyed).sort(), ['mine', 'osborn:writer'])
assert.deepEqual(Object.keys(roster).sort(), ['mine', 'writer'])
assert.deepEqual(Object.keys(pluginKeyed(keyed, NAMED_AGENTS as any)).sort(), ['mine', 'osborn:writer'], 'idempotent')
console.log('plugin-agents: all assertions passed')

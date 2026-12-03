// The researcher, planner, writer, tester and reasoner are defined once, in agent/src/prompts/<name>.md,
// and read by claude-llm.ts and (through a pointer) by .claude/agents/<name>.md.
// Run with `npx tsx agent/tests/shared-agent-files.test.ts`.
import assert from 'node:assert'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAMED_AGENTS } from '../src/claude-llm.js'
import { loadAgentDef } from '../src/prompts.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SHARED = ['researcher', 'planner', 'writer', 'tester', 'reasoner'] as const
const front = (text: string) => {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)
  assert.ok(m, 'file has front matter')
  const fm: Record<string, string> = {}
  for (const l of m![1].split('\n')) { const i = l.indexOf(': '); if (i > 0) fm[l.slice(0, i)] = l.slice(i + 2) }
  return { fm, body: m![2] }
}

for (const n of SHARED) {
  const file = readFileSync(join(root, 'agent/src/prompts', `${n}.md`), 'utf-8')
  const { fm, body } = front(file)
  const a = (NAMED_AGENTS as any)[n]
  assert.equal(a.prompt, body.trimEnd(), `${n}: loaded prompt equals the file`)
  assert.equal(a.description, JSON.parse(fm.description), `${n}: description`)
  assert.equal(a.model, fm.model, `${n}: model`)
  assert.deepEqual(a.tools, fm.tools.split(', '), `${n}: tools`)
  assert.deepEqual(loadAgentDef(n), a, `${n}: NAMED_AGENTS entry is the loaded definition`)
  assert.ok(a.prompt.length > 500 && a.description && a.model && a.tools.length, `${n}: complete`)

  // The Claude Code agent file points at the shared prompt and carries the same description, model and tools.
  const pointerPath = join(root, '.claude/agents', `${n}.md`)
  assert.ok(existsSync(pointerPath), `${n}: .claude/agents pointer exists`)
  const ptr = front(readFileSync(pointerPath, 'utf-8'))
  assert.equal(ptr.fm.name, n)
  assert.equal(ptr.fm.description, fm.description, `${n}: pointer description matches`)
  assert.equal(ptr.fm.model, fm.model, `${n}: pointer model matches`)
  assert.equal(ptr.fm.tools, fm.tools, `${n}: pointer tools match`)
  assert.ok(ptr.body.includes(`agent/src/prompts/${n}.md`), `${n}: pointer names the shared file`)
  assert.ok(ptr.body.length < 1200, `${n}: pointer stays thin`)
}

assert.equal((NAMED_AGENTS as any).writer.criticalSystemReminder_EXPERIMENTAL?.startsWith('BEFORE you write implementation code'), true)
for (const n of ['researcher', 'planner', 'writer']) assert.equal((NAMED_AGENTS as any)[n].grounded, true, `${n} stays grounded`)
for (const n of ['tester', 'reasoner']) assert.equal((NAMED_AGENTS as any)[n].grounded, undefined, `${n} stays ungrounded`)

// claude-llm.ts holds no inline prompt text for them.
const src = readFileSync(join(root, 'agent/src/claude-llm.ts'), 'utf-8')
for (const n of SHARED) assert.ok(!src.includes(`You are Osborn's ${n}`) && !src.includes(`You are Osborn\\'s ${n}`), `${n}: no inline prompt`)
assert.ok(!src.includes('VERIFY-FIRST workflow (mandatory)'))

// The other core agents are still there.
assert.deepEqual(Object.keys(NAMED_AGENTS), ['researcher', 'reasoner', 'writer', 'tester', 'planner', 'steward', 'reviewer'])
console.log('shared-agent-files: all assertions passed')

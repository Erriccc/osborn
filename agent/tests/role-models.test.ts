// Per-role model routing (#703) and turbo's quality-gate exclusion.
// Run with `npx tsx agent/tests/role-models.test.ts`.
import assert from 'node:assert'
import { parseRoleModels, roleModelsFromEnv } from '../src/agent-store.js'
import { isAnthropicBase } from '../src/env-key.js'
import { NAMED_AGENTS, applyTurbo, FAST_MODEL } from '../src/claude-llm.js'

const FLASH = 'deepseek/deepseek-v4.1-flash-1017'

// Parsing: only writer/tester, only plain ids; unset or junk means off.
assert.deepEqual(parseRoleModels(undefined), {})
assert.deepEqual(parseRoleModels(''), {})
assert.deepEqual(parseRoleModels(`writer=${FLASH},tester=${FLASH}`), { writer: FLASH, tester: FLASH })
assert.deepEqual(parseRoleModels(`reasoner=${FLASH},steward=${FLASH},reviewer=${FLASH}`), {}, 'gates and reasoner never routed')
assert.deepEqual(parseRoleModels('writer=bad id;rm -rf'), {})
assert.deepEqual(parseRoleModels('writer='), {})
assert.deepEqual(parseRoleModels('writer=a=b'), {}, 'second = fails the id check')
assert.deepEqual(parseRoleModels('writer'), {})

// Routing: writer/tester move, everything else keeps its own model, input untouched.
const before = JSON.stringify(NAMED_AGENTS)
const routed = applyTurbo(NAMED_AGENTS, false, { writer: FLASH, tester: FLASH })
assert.equal(routed.writer.model, FLASH)
assert.equal(routed.tester.model, FLASH)
for (const n of ['reasoner', 'steward', 'reviewer', 'researcher', 'planner']) assert.equal(routed[n].model, (NAMED_AGENTS as any)[n].model, n)
assert.equal(JSON.stringify(NAMED_AGENTS), before, 'input not mutated')
assert.equal(applyTurbo(NAMED_AGENTS, false, {}), NAMED_AGENTS, 'empty map returns the input')

// A user agent that only shares the name of nothing built in is left alone.
const user = { mine: { description: 'x', prompt: 'y', model: 'opus' } }
assert.equal(applyTurbo(user, false, { writer: FLASH }).mine.model, 'opus')

// Turbo downgrades everyone except the steward and reviewer.
const turbo = applyTurbo(NAMED_AGENTS, true)
assert.equal(turbo.writer.model, FAST_MODEL)
assert.equal(turbo.steward.model, (NAMED_AGENTS as any).steward.model)
assert.equal(turbo.reviewer.model, (NAMED_AGENTS as any).reviewer.model)

// Role model wins over turbo for writer/tester; the gates still keep their own.
const both = applyTurbo(NAMED_AGENTS, true, { writer: FLASH })
assert.equal(both.writer.model, FLASH)
assert.equal(both.researcher.model, FAST_MODEL)
assert.equal(both.reviewer.model, (NAMED_AGENTS as any).reviewer.model)

// isAnthropicBase host check.
assert.equal(isAnthropicBase('https://api.anthropic.com/v1'), true)
assert.equal(isAnthropicBase('"https://openrouter.ai/api"'), false)
assert.equal(isAnthropicBase('not a url'), false)
assert.equal(isAnthropicBase(undefined), true)

// The map applies only behind a non-Anthropic gateway with no forced sub-agent model.
const raw = `writer=${FLASH}`
assert.deepEqual(roleModelsFromEnv({ OSBORN_ROLE_MODELS: raw } as any), {}, 'default Anthropic endpoint: ignored')
assert.deepEqual(roleModelsFromEnv({ OSBORN_ROLE_MODELS: raw, ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } as any), {})
assert.deepEqual(roleModelsFromEnv({ OSBORN_ROLE_MODELS: raw, ANTHROPIC_BASE_URL: 'https://openrouter.ai/api' } as any), { writer: FLASH })
assert.deepEqual(roleModelsFromEnv({ OSBORN_ROLE_MODELS: raw, ANTHROPIC_BASE_URL: 'https://openrouter.ai/api', CLAUDE_CODE_SUBAGENT_MODEL_FORCE: 'x' } as any), {}, 'forced model: ignored')
assert.deepEqual(roleModelsFromEnv({ ANTHROPIC_BASE_URL: 'https://openrouter.ai/api' } as any), {}, 'unset: off')

console.log('role-models: ok')

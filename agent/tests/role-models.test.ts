// Per-role model routing (#703): `all` covers every agent, a role key overrides it, turbo moves everyone.
// Run with `npx tsx agent/tests/role-models.test.ts`.
import assert from 'node:assert'
import { parseRoleModels, roleModelsFromEnv } from '../src/agent-store.js'
import { isAnthropicBase } from '../src/env-key.js'
import { NAMED_AGENTS, applyTurbo, FAST_MODEL } from '../src/claude-llm.js'

const FLASH = 'deepseek/deepseek-v4.1-flash-1017'
const OTHER = 'deepseek/other-model'
const names = Object.keys(NAMED_AGENTS)

// Parsing: `all` and any role name, only plain ids; unset or junk means off.
assert.deepEqual(parseRoleModels(undefined), {})
assert.deepEqual(parseRoleModels(''), {})
assert.deepEqual(parseRoleModels(`writer=${FLASH},tester=${FLASH}`), { writer: FLASH, tester: FLASH })
assert.deepEqual(parseRoleModels(`all=${FLASH},steward=${OTHER}`), { all: FLASH, steward: OTHER })
assert.deepEqual(parseRoleModels(`reasoner=${FLASH},reviewer=${FLASH}`), { reasoner: FLASH, reviewer: FLASH })
assert.deepEqual(parseRoleModels(`nobody=${FLASH}`), {}, 'unknown role dropped')
assert.deepEqual(parseRoleModels('writer=bad id;rm -rf'), {})
assert.deepEqual(parseRoleModels('all='), {})
assert.deepEqual(parseRoleModels('writer=a=b'), {}, 'second = fails the id check')
assert.deepEqual(parseRoleModels('all'), {})

// `all` moves every built-in agent, input untouched.
const before = JSON.stringify(NAMED_AGENTS)
const everyone = applyTurbo(NAMED_AGENTS, false, { all: FLASH })
for (const n of names) assert.equal(everyone[n].model, FLASH, n)
assert.equal(JSON.stringify(NAMED_AGENTS), before, 'input not mutated')
assert.equal(applyTurbo(NAMED_AGENTS, false, {}), NAMED_AGENTS, 'empty map returns the input')

// A role key overrides `all` for that role only.
const mixed = applyTurbo(NAMED_AGENTS, false, { all: FLASH, steward: OTHER })
assert.equal(mixed.steward.model, OTHER)
for (const n of names.filter((x) => x !== 'steward')) assert.equal(mixed[n].model, FLASH, n)

// Without `all`, only the named roles move.
const some = applyTurbo(NAMED_AGENTS, false, { writer: FLASH })
assert.equal(some.writer.model, FLASH)
for (const n of names.filter((x) => x !== 'writer')) assert.equal(some[n].model, (NAMED_AGENTS as any)[n].model, n)

// `all` also reaches a user agent; with no map a user agent is left alone.
const user = { mine: { description: 'x', prompt: 'y', model: 'opus' } }
assert.equal(applyTurbo(user, false, { all: FLASH }).mine.model, FLASH)
assert.equal(applyTurbo(user, false, { writer: FLASH }).mine.model, 'opus')

// Turbo moves every agent, the steward and reviewer included.
const turbo = applyTurbo(NAMED_AGENTS, true)
for (const n of names) assert.equal(turbo[n].model, FAST_MODEL, n)

// The role map wins over turbo for what it names; the rest still go to FAST_MODEL.
const both = applyTurbo(NAMED_AGENTS, true, { writer: FLASH })
assert.equal(both.writer.model, FLASH)
assert.equal(both.reviewer.model, FAST_MODEL)
assert.equal(both.researcher.model, FAST_MODEL)

// isAnthropicBase host check.
assert.equal(isAnthropicBase('https://api.anthropic.com/v1'), true)
assert.equal(isAnthropicBase('"https://openrouter.ai/api"'), false)
assert.equal(isAnthropicBase('not a url'), false)
assert.equal(isAnthropicBase(undefined), true)

// The map applies only behind a non-Anthropic gateway with no forced sub-agent model.
const raw = `all=${FLASH}`
assert.deepEqual(roleModelsFromEnv({ OSBORN_ROLE_MODELS: raw } as any), {}, 'default Anthropic endpoint: ignored')
assert.deepEqual(roleModelsFromEnv({ OSBORN_ROLE_MODELS: raw, ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } as any), {})
assert.deepEqual(roleModelsFromEnv({ OSBORN_ROLE_MODELS: raw, ANTHROPIC_BASE_URL: 'https://openrouter.ai/api' } as any), { all: FLASH })
assert.deepEqual(roleModelsFromEnv({ OSBORN_ROLE_MODELS: raw, ANTHROPIC_BASE_URL: 'https://openrouter.ai/api', CLAUDE_CODE_SUBAGENT_MODEL_FORCE: 'x' } as any), {}, 'forced model: ignored')
assert.deepEqual(roleModelsFromEnv({ ANTHROPIC_BASE_URL: 'https://openrouter.ai/api' } as any), {}, 'unset: off')

console.log('role-models: ok')

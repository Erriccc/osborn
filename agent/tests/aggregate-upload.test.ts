// Run: npx tsx agent/tests/aggregate-upload.test.ts
// #846: the opt-in aggregate upload sends only the allowlisted shape, and only when switched on.
import assert from 'node:assert/strict'
const { buildAggregate, isAggregate, uploadAggregate, uploadEnabled } = await import('../src/aggregate-upload.js')

const h = { toolCalls: 8, delegations: 1, subAgentRuns: 1, tools: [{ name: 'Read', count: 3 }, { name: 'mcp__dispatch__send', count: 1 }], pairs: [{ name: 'Read → Grep', count: 2 }] }
const a = buildAggregate(h)
assert.equal(a.v, 1)
assert.ok(isAggregate(a))

// a text field anywhere fails
assert.ok(!isAggregate({ ...a, text: 'hello' }))
assert.ok(!isAggregate({ ...a, tools: [{ name: 'Read', count: 1, text: 'secret' }] }))
assert.throws(() => buildAggregate({ ...h, tools: [{ name: 'please fix my login at acme.com', count: 1 }] }), /tool name/)
assert.throws(() => buildAggregate({ ...h, toolCalls: 1.5 }), /whole count/)
assert.throws(() => buildAggregate({ ...h, pairs: [{ name: 'a@b.co', count: 1 }] }), /tool name/)
// buildAggregate copies only allowlisted fields, even from a richer object
const rich: any = { ...h, transcript: 'say hi', tools: [{ name: 'Read', count: 3 }] }
assert.deepEqual(Object.keys(buildAggregate(rich)).sort(), ['delegations', 'pairs', 'subAgentRuns', 'toolCalls', 'tools', 'v'])

// opt-in only
assert.equal(uploadEnabled({}), false)
assert.equal(uploadEnabled({ OSBORN_UPLOAD_AGGREGATES: 'on' }), true)
let calls = 0, sent = ''
const fetchFn: any = async (_u: string, init: any) => { calls++; sent = init.body; return { ok: true, status: 200, json: async () => ({}) } }
assert.match(await uploadAggregate(h, { frontendUrl: 'http://x', syncToken: 't'.repeat(20), fetchFn, env: {} }), /not uploaded/)
assert.match(await uploadAggregate(h, { frontendUrl: 'http://x', fetchFn, env: { OSBORN_UPLOAD_AGGREGATES: 'on' } }), /no OSBORN_SYNC_TOKEN/)
assert.equal(calls, 0)
assert.equal(await uploadAggregate(h, { frontendUrl: 'http://x', syncToken: 't'.repeat(20), fetchFn, env: { OSBORN_UPLOAD_AGGREGATES: 'on' } }), 'uploaded')
assert.equal(calls, 1)
assert.ok(isAggregate(JSON.parse(sent)))
console.log('aggregate-upload: ok')

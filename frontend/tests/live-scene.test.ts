// Run: cd frontend && npx --yes tsx tests/live-scene.test.ts
import assert from 'node:assert'
import { sceneAt } from '../src/lib/live-scene'

const row = (id: string, role: any, toolMeta?: any): any => ({ id, role, content: '', timestamp: new Date(), toolMeta })
const msgs = [
  row('0', 'user'),
  row('1', 'system', { tool: 'Read', filePath: '/old/a.ts' }),
  row('2', 'user'),
  row('3', 'system', { tool: 'Read', filePath: '/p/src/a.ts', agentRole: 'researcher' }),
  row('4', 'system', { tool: 'Grep', pattern: 'x' }),
  row('5', 'system', { tool: 'Edit', filePath: '/p/src/b.ts', agentRole: 'writer' }),
  row('6', 'system', { tool: 'Read', filePath: '/p/src/a.ts' }),
]
const s = sceneAt(msgs)
assert.deepStrictEqual(s.folders.map((f) => f.dir), ['/p/src'], 'only this turn, grouped by folder')
assert.deepStrictEqual(s.folders[0].files.map((f) => [f.name, f.current]), [['a.ts', true], ['b.ts', false]], 'newest row is lit, no repeats')
assert.deepStrictEqual(s.agents, ['researcher', 'writer'])
assert.strictEqual(s.current, '/p/src/a.ts')
assert.deepStrictEqual(sceneAt([]), { folders: [], agents: [], current: null })
console.log('PASS live-scene')

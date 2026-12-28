import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'r2members-'))
process.env.HOME = dir
process.env.USERPROFILE = dir
const { archiveMembers } = await import('../src/r2-state.ts')

assert.deepEqual(archiveMembers(), [], 'nothing exists: no members')
mkdirSync(join(dir, '.claude', 'projects'), { recursive: true })
mkdirSync(join(dir, '.claude', 'plans'), { recursive: true })
writeFileSync(join(dir, '.claude', 'plans', 'x.md'), '# plan')
const m = archiveMembers()
assert.ok(m.includes('.claude/plans'), 'plans (read by session-access and get_plan_file) are archived')
assert.equal(m[0], '.claude/projects', 'archiveRoot sniffs the first member, projects stays first')
console.log('r2-state-members ok')

// The packaged `osborn` plugin (agent/plugin, #867): manifest, skills, and the SDK init listing. npx tsx agent/tests/plugin-skeleton.test.ts
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_DIR, OSBORN_PLUGINS, coreSkillNames } from '../src/agent-store.js'

const agentDir = join(PLUGIN_DIR, '..')
const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, '.claude-plugin', 'plugin.json'), 'utf8'))
const pkg = JSON.parse(readFileSync(join(agentDir, 'package.json'), 'utf8'))

assert.equal(manifest.name, 'osborn')
assert.equal(manifest.version, pkg.version, 'plugin.json version must equal agent/package.json (bump both)')
assert.deepEqual(OSBORN_PLUGINS, [{ type: 'local', path: PLUGIN_DIR }])
assert.equal(existsSync(join(agentDir, '.claude', 'skills')), false, 'skills live only in agent/plugin/skills, or they show twice')

const skills = coreSkillNames(join(PLUGIN_DIR, 'skills'))
assert.ok(skills.has('dispatch') && skills.has('meetings'), 'packaged skills moved into the plugin')
for (const n of readdirSync(join(PLUGIN_DIR, 'skills'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
  assert.ok(skills.has(n), `${n} has a SKILL.md`)
}
console.log('plugin folder tests passed')

// Live: the init message of a real query lists the plugin and its skills. Needs the Claude subprocess; skipped when it never starts.
const { query } = await import('@anthropic-ai/claude-agent-sdk')
const q = query({ prompt: 'hi', options: { cwd: agentDir, plugins: OSBORN_PLUGINS, settingSources: [], maxTurns: 1 } })
const timer = setTimeout(() => { console.log('SKIP live init check: no init message in 60s'); process.exit(0) }, 60_000)
try {
  for await (const m of q as AsyncIterable<any>) {
    if (m.type === 'system' && m.subtype === 'init') {
      assert.ok((m.plugins ?? []).some((p: any) => p.name === 'osborn'), `init lists osborn: ${JSON.stringify(m.plugins)}`)
      assert.deepEqual(m.plugin_errors ?? [], [], 'no plugin errors')
      const mine = (m.skills ?? []).filter((s: string) => s.startsWith('osborn:'))
      for (const n of skills) assert.ok(mine.includes(`osborn:${n}`), `osborn:${n} listed in ${JSON.stringify(m.skills)}`)
      console.log('live init check passed:', mine.length, 'osborn: skills')
      break
    }
  }
} catch (e) {
  if (e instanceof assert.AssertionError) throw e
  console.log('SKIP live init check:', (e as Error).message)
} finally { clearTimeout(timer); try { (q as any).close?.() } catch { /* done */ } }
process.exit(0)

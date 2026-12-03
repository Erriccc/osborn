// docs/digest/tracked.json (#606, seeded from #607): shape, tags, unique repos, issue mapping.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const data = JSON.parse(readFileSync(resolve(ROOT, 'docs/digest/tracked.json'), 'utf8'))

assert.ok(Array.isArray(data.tags) && data.tags.length === 4)
assert.ok(Array.isArray(data.entries))
assert.ok(data.entries.length >= 20, 'the #607 seed list has at least 20 entries')

const seen = new Set<string>()
for (const e of data.entries) {
  assert.ok(e.type === 'repo' || e.type === 'person', `type: ${JSON.stringify(e)}`)
  if (e.type === 'repo') {
    assert.match(e.repo, /^[\w.-]+\/[\w.-]+$/, `repo slug: ${e.repo}`)
    const key = e.repo.toLowerCase()
    assert.ok(!seen.has(key), `duplicate: ${e.repo}`)
    seen.add(key)
  }
  assert.ok(Array.isArray(e.tags) && e.tags.length > 0, `tags: ${e.repo}`)
  for (const t of e.tags) assert.ok(data.tags.includes(t), `unknown tag ${t} on ${e.repo}`)
  assert.ok(Number.isInteger(e.issue) && e.issue > 0, `issue mapping: ${e.repo}`)
  assert.ok(typeof e.note === 'string' && e.note.length > 0, `note: ${e.repo}`)
}
console.log('digest-tracked: ok')

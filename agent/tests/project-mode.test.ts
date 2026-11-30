// Project privacy mode write (#688, #663). Run: npx tsx agent/tests/project-mode.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { confirmProjectLink, isRepoSlug, projectModeOf, readProjectLink, readPublicSince, writeProjectMode } from '../src/config.js'

const dir = mkdtempSync(join(tmpdir(), 'osb-pmode-'))
try {
  const file = join(dir, 'config.yaml')
  const t0 = new Date('2026-11-28T10:00:00Z')
  assert.equal(readPublicSince('/p/a', file), undefined, 'missing file is incognito')
  assert.equal(writeProjectMode('/p/a', 'public', file, t0), true)
  assert.equal(readPublicSince('/p/a', file), t0.toISOString())
  assert.equal(projectModeOf('/p/a', file), 'public')
  // Public again keeps the original since: switching never back-fills.
  assert.equal(writeProjectMode('/p/a', 'public', file, new Date('2026-11-29T10:00:00Z')), true)
  assert.equal(readPublicSince('/p/a', file), t0.toISOString())
  assert.equal(writeProjectMode('/p/b', 'public', file, t0), true)
  assert.equal(writeProjectMode('/p/a', 'incognito', file), true)
  assert.equal(readPublicSince('/p/a', file), undefined)
  assert.equal(projectModeOf('/p/a', file), 'incognito')
  assert.equal(readPublicSince('/p/b', file), t0.toISOString(), 'other projects untouched')
  writeFileSync(file, '# mine\napprovalMode: ask\n')
  assert.equal(writeProjectMode('/p/c', 'public', file, t0), true)
  assert.match(readFileSync(file, 'utf-8'), /^# mine\napprovalMode: ask\n/)
  writeFileSync(file, 'projectModes:\napprovalMode: ask\n')
  assert.equal(writeProjectMode('/p/d', 'public', file, t0), true, 'empty projectModes key')
  assert.equal(readPublicSince('/p/d', file), t0.toISOString())
  // A linked repo (#685) is kept when filing is switched off and back on.
  writeFileSync(file, `projectModes:\n  /p/e: { mode: public, since: "${t0.toISOString()}", repo: o/r }\n`)
  assert.equal(readProjectLink('/p/e', file), 'o/r')
  assert.equal(writeProjectMode('/p/e', 'incognito', file), true)
  assert.equal(projectModeOf('/p/e', file), 'incognito')
  assert.equal(readProjectLink('/p/e', file), 'o/r', 'link kept while filing is off')
  assert.equal(writeProjectMode('/p/e', 'public', file, new Date('2026-12-01T00:00:00Z')), true)
  assert.equal(readPublicSince('/p/e', file), '2026-12-01T00:00:00.000Z')
  assert.equal(readProjectLink('/p/e', file), 'o/r')
  assert.equal(readProjectLink('/p/f', file), undefined)
  // Confirming a link (#685) saves the repo AND turns filing on; the original since is kept; a bad slug changes nothing.
  assert.equal(isRepoSlug('o/r'), true)
  for (const bad of ['', 'o', 'o/r/x', '../x', 'o/..', 'a b/c', 'o/r;rm']) assert.equal(isRepoSlug(bad), false, bad)
  assert.equal(confirmProjectLink('/p/g', 'bad slug', file, t0), false)
  assert.equal(projectModeOf('/p/g', file), 'incognito', 'unconfirmed stays incognito')
  assert.equal(readProjectLink('/p/g', file), undefined)
  assert.equal(confirmProjectLink('/p/g', 'acme/app', file, t0), true)
  assert.equal(projectModeOf('/p/g', file), 'public')
  assert.equal(readProjectLink('/p/g', file), 'acme/app')
  assert.equal(readPublicSince('/p/g', file), t0.toISOString())
  assert.equal(confirmProjectLink('/p/g', 'acme/other', file, new Date('2027-01-01T00:00:00Z')), true)
  assert.equal(readPublicSince('/p/g', file), t0.toISOString(), 'since kept when already public')
  assert.equal(readProjectLink('/p/g', file), 'acme/other')
  assert.equal(writeProjectMode('/p/g', 'incognito', file), true, 'the owner can turn filing off')
  assert.equal(projectModeOf('/p/g', file), 'incognito')
  assert.equal(readProjectLink('/p/g', file), 'acme/other')
  writeFileSync(file, 'a: [unclosed\n')
  assert.equal(writeProjectMode('/p/c', 'public', file), false, 'unreadable config is not overwritten')
  console.log('project-mode: ok')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

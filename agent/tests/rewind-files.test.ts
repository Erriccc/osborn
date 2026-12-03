// File restore to a chat moment (#779): controller-only, preview before confirm, idle only.
// Run: npx tsx agent/tests/rewind-files.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanTurnText } from '../src/content/transcript-sanitizer.js'
import { CONTROL_MESSAGE_TYPES, READ_ONLY_MESSAGE_TYPES } from '../src/data-sender-auth.js'

const src = (f: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', f), 'utf-8')
const idx = src('index.ts')
const llm = src('claude-llm.ts')

for (const type of ['rewind_files_preview', 'rewind_files_confirm']) {
  assert.ok(CONTROL_MESSAGE_TYPES.has(type) && !READ_ONLY_MESSAGE_TYPES.has(type), `${type} is gated`)
}
const handler = idx.slice(idx.indexOf("data.type === 'rewind_files_preview'"), idx.indexOf("data.type === 'cancel_session_switch'"))
assert.match(handler, /rewindPreviewed\.id !== id/, 'confirm needs a preview of the same restore point')
assert.match(handler, /120_000/, 'a preview expires')
assert.match(handler, /busyState\?\.\(\)\?\.idle/, 'confirm needs an idle agent')
assert.ok(handler.indexOf('rewindPreviewed = null') < handler.indexOf('rewindAgent'), 'a preview is spent by its confirm')
assert.match(llm, /rewindFiles\(checkpointId, \{ dryRun: true \}\)/, 'preview is a dry run')
assert.match(llm, /callbacks\.onCheckpoint\(msg\.uuid, realPromptText\(msg\)\)/, 'the persistent session (direct and pipeline) records prompt restore points')
assert.match(llm, /unknown restore point/,'only a recorded prompt checkpoint can be previewed')
assert.match(handler, /Files changed since the preview/, 'a confirm re-checks the file list')
assert.match(llm, /cleanTurnText\(previewUserText/, 'restore point text is sanitized')
assert.equal(cleanTurnText('[time: 2026-12-03 10:00 local] fix the bug', 'user'), 'fix the bug', 'typed turns match their chat row')
assert.ok(!cleanTurnText('[NOTIFICATION] spoke report', 'user'), 'injected turns are not restore points')
console.log('rewind-files: ok')

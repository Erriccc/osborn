// Run: npx tsx agent/tests/soniox-limit.test.ts
import assert from 'node:assert/strict'
import { isSonioxLimitError } from '../src/soniox-limit.js'

const cfg = { stt: 'soniox', tts: 'soniox' }
assert.equal(isSonioxLimitError({ type: 'tts_error', error: { message: 'Soniox TTS error 429: too many streams' } }, cfg), true)
assert.equal(isSonioxLimitError({ type: 'tts_error', error: { statusCode: 429, message: 'failed' } }, cfg), true)
assert.equal(isSonioxLimitError({ type: 'stt_error', error: { error: { status: 429 }, message: 'x' } }, cfg), true)
assert.equal(isSonioxLimitError({ type: 'tts_error', error: { label: 'livekit.plugins.soniox.TTS', message: 'concurrent stream limit' } }, { tts: 'openai' }), true)
// not a limit
assert.equal(isSonioxLimitError({ type: 'tts_error', error: { message: 'socket closed' } }, cfg), false)
// a limit from another provider stays untagged
assert.equal(isSonioxLimitError({ type: 'tts_error', error: { statusCode: 429, message: 'rate limit' } }, { tts: 'openai' }), false)
assert.equal(isSonioxLimitError({ type: 'llm_error', error: { statusCode: 429, message: 'rate limit' } }, cfg), false)
assert.equal(isSonioxLimitError(undefined, cfg), false)
console.log('soniox-limit: 8 passed')

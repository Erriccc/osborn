// Run: npx tsx agent/tests/tts-fallback.test.ts
import assert from 'node:assert/strict'
import { wantsOpenAiFallback } from '../src/voice-io.js'

assert.equal(wantsOpenAiFallback('soniox', { OPENAI_API_KEY: 'sk-x' }), true)
assert.equal(wantsOpenAiFallback('soniox', {}), false)
assert.equal(wantsOpenAiFallback('soniox', { OPENAI_API_KEY: '  ' }), false)
assert.equal(wantsOpenAiFallback('soniox', { OPENAI_API_KEY: 'sk-x', OSBORN_TTS_FALLBACK: 'off' }), false)
assert.equal(wantsOpenAiFallback('openai', { OPENAI_API_KEY: 'sk-x' }), false)
assert.equal(wantsOpenAiFallback('deepgram', { OPENAI_API_KEY: 'sk-x' }), false)
console.log('tts-fallback: 6 passed')

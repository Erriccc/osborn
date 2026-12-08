// Run: npx tsx agent/tests/soniox-limit.test.ts
import assert from 'node:assert/strict'
import { isSonioxLimit } from '../src/meeting-tts.js'

// live pipeline: the plugin labels (soniox.TTS / soniox.STT) with an APIStatusError status
assert.equal(isSonioxLimit('soniox.TTS', 429, 'failed'), true)
assert.equal(isSonioxLimit('soniox.STT', 429), true)
assert.equal(isSonioxLimit('soniox.SynthesizeStream', -1, 'too many concurrent streams'), true)
assert.equal(isSonioxLimit('soniox.TTS', -1, 'concurrent stream limit reached'), true)
// the live wording seen 2026-12-06 (#953): no status code, no "stream" in it
assert.equal(isSonioxLimit('soniox.TTS', -1, 'Concurrent WebSocket connections limit for text-to-speech has been exceeded for your organization'), true)
// meeting TTS request labels
assert.equal(isSonioxLimit('soniox tts-rt-v1/Victoria', 429), true)
assert.equal(isSonioxLimit('openai tts-1-hd/fable', 429), false)
// not a limit
assert.equal(isSonioxLimit('soniox.TTS', 500, 'socket closed'), false)
assert.equal(isSonioxLimit('soniox.TTS', undefined), false)
// another provider's limit stays untagged
assert.equal(isSonioxLimit('openai.TTS', 429, 'rate limit'), false)
assert.equal(isSonioxLimit('', 429, 'rate limit'), false)
console.log('soniox-limit: 11 passed')

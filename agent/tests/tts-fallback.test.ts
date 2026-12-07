// Run: npx tsx agent/tests/tts-fallback.test.ts
import assert from 'node:assert/strict'
process.env.OPENAI_API_KEY = 'sk-test' // the OpenAI plugin reads it at import
process.env.SONIOX_API_KEY = 'sx-test'
const { initializeLogger } = await import('@livekit/agents')
initializeLogger({ pretty: false, level: 'error' }) // index.ts does this at startup
const { wantsOpenAiFallback, createTTS } = await import('../src/voice-io.js')

assert.equal(wantsOpenAiFallback('soniox', { OPENAI_API_KEY: 'sk-x' }), true)
assert.equal(wantsOpenAiFallback('soniox', {}), false)
assert.equal(wantsOpenAiFallback('soniox', { OPENAI_API_KEY: '  ' }), false)
assert.equal(wantsOpenAiFallback('soniox', { OPENAI_API_KEY: 'sk-x', OSBORN_TTS_FALLBACK: 'off' }), false)
assert.equal(wantsOpenAiFallback('openai', { OPENAI_API_KEY: 'sk-x' }), false)
assert.equal(wantsOpenAiFallback('deepgram', { OPENAI_API_KEY: 'sk-x' }), false)

delete process.env.OSBORN_TTS_FALLBACK
const wrapped: any = createTTS({ provider: 'soniox' } as any)
assert.equal(wrapped.label, 'tts.FallbackAdapter')
assert.equal(wrapped.ttsInstances.length, 2)
let got: any
wrapped.ttsInstances[0].updateOptions = (o: any) => { got = o }
wrapped.updateOptions({ speed: 1.1 })
assert.deepEqual(got, { speed: 1.1 })
process.env.OSBORN_TTS_FALLBACK = 'off'
assert.notEqual((createTTS({ provider: 'soniox' } as any) as any).label, 'tts.FallbackAdapter')
console.log('tts-fallback: 10 passed')

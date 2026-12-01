import assert from 'node:assert'
import { voiceProviderFault } from '../src/meeting-tts.js'

// The session error event's `error`: a TTSError/STTError {type, label, error, recoverable} (@livekit/agents 1.8.1).
const f = (label: string, statusCode?: number, message = '', recoverable = false) =>
  voiceProviderFault({ type: /STT/.test(label) ? 'stt_error' : 'tts_error', label, error: { statusCode, message }, recoverable })

assert.match(f('soniox.STT', 402)!, /out of credit/)
assert.match(f('soniox.TTS', undefined, 'Insufficient balance')!, /Soniox TTS stopped: .*credit/)
assert.match(f('soniox.STT', 401, 'Unauthorized')!, /API key/)
assert.match(f('soniox.TTS', 429)!, /rate or stream limit/)
assert.equal(f('soniox.STT', 500, 'internal error'), null)
assert.equal(f('soniox.STT', 502, 'upstream load balancer closed the socket'), null)
assert.match(f('openai.TTS', 429, 'You exceeded your current quota, please check your plan and billing details.')!, /^OpenAI TTS stopped: .*credit/)
assert.match(f('openai.TTS', 429, 'Rate limit reached for tts-1 on requests per min. You can increase your rate limit by adding a payment method to your account at https://platform.openai.com/account/billing.')!, /rate or stream limit/)
assert.match(f('deepgram.STT', undefined, 'Payment Required')!, /out of credit/)
assert.match(f('soniox.TTS', 429, 'too many concurrent streams')!, /rate or stream limit/)
assert.equal(f('', 401), 'The voice provider was refused: check the voice provider API key.')

// A limit the SDK is still retrying (recoverable) gets no line; credit and key faults do.
assert.equal(f('soniox.TTS', 429, '', true), null)
assert.match(f('soniox.TTS', 402, '', true)!, /out of credit/)
// Not a voice provider error.
assert.equal(voiceProviderFault({ type: 'llm_error', label: 'x', error: { statusCode: 402 }, recoverable: false }), null)
assert.equal(voiceProviderFault(undefined), null)
console.log('voice-provider-fault: ok')

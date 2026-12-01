import assert from 'node:assert'
import { voiceProviderFault } from '../src/meeting-tts.js'

assert.match(voiceProviderFault('soniox.STT', 402, '')!, /out of credit/)
assert.match(voiceProviderFault('soniox.TTS', undefined, 'Insufficient balance')!, /Soniox TTS stopped: .*credit/)
assert.match(voiceProviderFault('soniox.STT', 401, 'Unauthorized')!, /API key/)
assert.match(voiceProviderFault('soniox.TTS', 429, '')!, /rate or stream limit/)
assert.equal(voiceProviderFault('soniox.STT', 500, 'internal error'), null)
assert.equal(voiceProviderFault('soniox.STT', 502, 'upstream load balancer closed the socket'), null)
assert.match(voiceProviderFault('openai.TTS', 429, 'You exceeded your current quota, please check your plan and billing details.')!, /^Openai TTS stopped: .*credit/)
assert.match(voiceProviderFault('openai.TTS', 429, 'Rate limit reached for tts-1 on requests per min. You can increase your rate limit by adding a payment method to your account at https://platform.openai.com/account/billing.')!, /rate or stream limit/)
assert.match(voiceProviderFault('deepgram.STT', undefined, 'Payment Required')!, /out of credit/)
assert.match(voiceProviderFault('soniox.TTS', 429, 'too many concurrent streams')!, /rate or stream limit/)
assert.equal(voiceProviderFault('', 401, ''), 'The voice provider was refused: check the voice provider API key.')
console.log('voice-provider-fault: ok')

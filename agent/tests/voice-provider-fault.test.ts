import assert from 'node:assert'
import { voiceProviderFault } from '../src/meeting-tts.js'

assert.match(voiceProviderFault('soniox.STT', 402, '')!, /out of credit/)
assert.match(voiceProviderFault('soniox.TTS', undefined, 'Insufficient balance')!, /Soniox TTS stopped: .*credit/)
assert.match(voiceProviderFault('soniox.STT', 401, 'Unauthorized')!, /API key/)
assert.match(voiceProviderFault('soniox.TTS', 429, '')!, /rate or stream limit/)
assert.equal(voiceProviderFault('soniox.STT', 500, 'internal error'), null)
console.log('voice-provider-fault: ok')

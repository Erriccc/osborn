import assert from 'node:assert'
import { roomAudioOptions } from '../src/lib/mic-permission'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15'
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'

assert.deepStrictEqual(roomAudioOptions({ ua: IPHONE }), { webAudioMix: true })
// iPadOS reports a Mac UA; touch points give it away
assert.deepStrictEqual(roomAudioOptions({ ua: MAC_UA, maxTouchPoints: 5 }), { webAudioMix: true })
// a real Mac and other platforms keep the plain path
assert.deepStrictEqual(roomAudioOptions({ ua: MAC_UA, maxTouchPoints: 0 }), {})
assert.deepStrictEqual(roomAudioOptions({ ua: CHROME }), {})
console.log('room-audio-options: ok')

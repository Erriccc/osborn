// Soniox at capacity (#670): meeting TTS queues behind a few in-flight requests and retries a 429.
// Run: npx tsx agent/tests/soniox-queue.test.ts
import assert from 'node:assert/strict'
import { synthMeetingAudio, SONIOX_TTS_URL, SONIOX_MAX_INFLIGHT } from '../src/meeting-tts.js'

const MP3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0, 0xff, 0xf3, 0xc4, 0xc4])
const ok = () => new Response(MP3, { status: 200 })
const env = { SONIOX_API_KEY: 'sk', OPENAI_API_KEY: 'ok' }
const quiet = async <T>(fn: () => Promise<T>) => { const w = console.warn; console.warn = () => {}; try { return await fn() } finally { console.warn = w } }

// 1. a 429 is retried on Soniox and succeeds there, OpenAI never called
{
  let n = 0, openai = 0
  const f = (async (url: any) => {
    if (String(url) !== SONIOX_TTS_URL) { openai++; return ok() }
    return ++n < 3 ? new Response('too many concurrent streams', { status: 429 }) : ok()
  }) as unknown as typeof fetch
  const out = await quiet(() => synthMeetingAudio('hi', { env, fetchImpl: f }))
  assert.equal(out?.provider, 'soniox')
  assert.equal(n, 3)
  assert.equal(openai, 0)
}

// 2. requests beyond the in-flight cap wait for a free stream, never exceed it
{
  let inflight = 0, peak = 0
  const f = (async () => {
    inflight++; peak = Math.max(peak, inflight)
    await new Promise((r) => setTimeout(r, 50))
    inflight--
    return ok()
  }) as unknown as typeof fetch
  const outs = await Promise.all(Array.from({ length: SONIOX_MAX_INFLIGHT + 3 }, () => synthMeetingAudio('hi', { env, fetchImpl: f })))
  assert.ok(outs.every((o) => o?.provider === 'soniox'))
  assert.equal(peak, SONIOX_MAX_INFLIGHT)
}

// 3. a stream that never frees up falls back to OpenAI within the budget
{
  const t0 = Date.now()
  const f = (async (url: any) => String(url) === SONIOX_TTS_URL ? new Response('rate limit', { status: 429 }) : ok()) as unknown as typeof fetch
  const out = await quiet(() => synthMeetingAudio('hi', { env, fetchImpl: f }))
  assert.equal(out?.provider, 'openai')
  assert.ok(Date.now() - t0 < 8000)
}

// 4. an OpenAI 429 is not retried
{
  let n = 0
  const f = (async () => { n++; return new Response('rate limit', { status: 429 }) }) as unknown as typeof fetch
  assert.equal(await quiet(() => synthMeetingAudio('hi', { env: { OPENAI_API_KEY: 'ok' }, fetchImpl: f })), null)
  assert.equal(n, 1)
}
console.log('soniox-queue: 4 passed')

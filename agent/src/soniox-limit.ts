// Spots a Soniox rate or concurrent-stream limit (HTTP 429) in a voice session error,
// so the live voice pipeline logs it the way meeting TTS does (#670).

const LIMIT_RE = /\b429\b|rate.?limit|too many (requests|streams|concurrent)|concurrent[^.]{0,30}(stream|request)|stream limit/i

export function isSonioxLimitError(ev: any, configured: { stt?: string; tts?: string }): boolean {
  const err = ev?.error?.error ?? ev?.error
  const text = `${err?.message ?? ''} ${ev?.error?.message ?? ''}`
  const status = err?.statusCode ?? err?.status ?? ev?.error?.statusCode
  if (status !== 429 && !LIMIT_RE.test(text)) return false
  const label = `${ev?.error?.label ?? ''} ${err?.label ?? ''} ${text}`.toLowerCase()
  if (label.includes('soniox')) return true
  const type = String(ev?.type ?? '')
  return (type === 'tts_error' && configured.tts === 'soniox') || (type === 'stt_error' && configured.stt === 'soniox')
}

/** One Anthropic Messages API call (issue-filer.ts, scripts/post-merge-check.ts). Never throws on HTTP status: the caller decides. */
export const HAIKU_MODEL = 'claude-haiku-5-5'

export async function anthropicMessage(
  o: { apiKey: string; system: string; user: string; maxTokens: number; timeoutMs: number; fetchFn?: typeof fetch },
): Promise<{ status: number; text: string }> {
  const r = await (o.fetchFn ?? fetch)('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': o.apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: HAIKU_MODEL, max_tokens: o.maxTokens, system: o.system, messages: [{ role: 'user', content: o.user }] }),
    signal: AbortSignal.timeout(o.timeoutMs),
  })
  if (r.status !== 200) return { status: r.status, text: '' }
  const body: any = await r.json().catch(() => null)
  const text = Array.isArray(body?.content) ? body.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('') : ''
  return { status: 200, text }
}

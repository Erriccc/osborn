/**
 * whatsapp-outbound.ts — Osborn texts the user first (#679). Pure rules plus the Meta send.
 * Meta's 24-hour rule: a free-form text is allowed only within 24 hours of the user's last
 * message; past that Meta refuses it (error 131047) and only an approved template goes through.
 * So the free-form text is tried first and the template (one body variable, META_WA_NOTIFY_TEMPLATE)
 * is the fallback. The window is Meta's to judge, so nothing is stored here to drift out of date.
 */
import { graphVersion, whatsappMessageId } from '@/lib/phone'

/** A template body variable may not hold newlines, tabs or runs of spaces, and is capped (Meta: 1024). */
export const NOTICE_MAX = 900

export function cleanNotice(text: unknown): string {
  return String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NOTICE_MAX)
}

/** Meta's "re-engagement message" error: the free-form text fell outside the 24-hour window. */
export const OUTSIDE_WINDOW_CODE = 131047

export function isOutsideWindow(body: unknown): boolean {
  return (body as { error?: { code?: unknown } } | null)?.error?.code === OUTSIDE_WINDOW_CODE
}

/** The template message: one text variable in the body. */
export function noticeTemplateMessage(toDigits: string, text: string, template: string, language = 'en_US') {
  return {
    messaging_product: 'whatsapp', to: toDigits, type: 'template',
    template: { name: template, language: { code: language }, components: [{ type: 'body', parameters: [{ type: 'text', text }] }] },
  }
}

export type NoticeResult = { ok: true; via: 'text' | 'template' } | { ok: false; reason: 'window' | 'refused' | 'error' }

/**
 * Sends one notice to the user's own number: free-form first, the template when Meta says the
 * window is closed. `window` means it was closed and no template is configured.
 */
export async function sendNotice(
  cfg: { phoneNumberId: string; token: string; template?: string; language?: string },
  toDigits: string, rawText: string, fetchImpl: typeof fetch = fetch,
): Promise<NoticeResult> {
  const text = cleanNotice(rawText)
  if (!text) return { ok: false, reason: 'refused' }
  const url = `https://graph.facebook.com/${graphVersion()}/${encodeURIComponent(cfg.phoneNumberId)}/messages`
  const post = async (payload: object) => {
    const r = await fetchImpl(url, {
      method: 'POST', headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
    })
    const body = await r.json().catch(() => null)
    return { ok: r.ok && whatsappMessageId(body) !== null, body }
  }
  try {
    const first = await post({ messaging_product: 'whatsapp', to: toDigits, type: 'text', text: { body: text } })
    if (first.ok) return { ok: true, via: 'text' }
    if (!isOutsideWindow(first.body)) return { ok: false, reason: 'refused' }
    if (!cfg.template) return { ok: false, reason: 'window' }
    const second = await post(noticeTemplateMessage(toDigits, text, cfg.template, cfg.language))
    return second.ok ? { ok: true, via: 'template' } : { ok: false, reason: 'refused' }
  } catch {
    return { ok: false, reason: 'error' }
  }
}

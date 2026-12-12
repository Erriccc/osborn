/**
 * mail.ts (#469): the agent sends one email on the user's behalf, behind one send interface.
 *
 * Draft, read-back, confirm, as founder-queue.ts does: `MailDrafts.draft` stores the message and returns what the
 * model reads aloud; `confirm` sends only while the user's very next turn (spoken or typed) was a whole yes (`SpokenYesGate`),
 * so the approval mode (allow-all included) cannot send without it. Backends are separate: `resendBackend` (an address
 * on our own domain, no review needed) and `gmailBackend` (the user's own Gmail, scope `gmail.send` only).
 * Mail text and the recipient are data from the model: control characters are dropped, secrets redacted.
 * Not built: Outlook (`Mail.Send`), the browser connect flow that stores a Gmail refresh token, reading mail.
 */
import { redactSecrets } from './content/secret-rules.js'
import { HIDDEN, SpokenYesGate } from './founder-queue.js'

export interface MailMessage { to: string; subject: string; body: string }
export type MailResult = { ok: true; id?: string } | { ok: false; error: string }
export interface MailBackend {
  name: string
  /** The address the mail is sent from, said in the read-back. */
  from: string
  send(m: MailMessage): Promise<MailResult>
}

export const MAIL_SERVER = 'mail'
export const MAIL_TOOLS = [`mcp__${MAIL_SERVER}__draft`, `mcp__${MAIL_SERVER}__confirm`]
/** Why a mail-tool call is refused for this caller, or null: sub-agents inherit every tool, only the main conversation speaks to the user. */
export const mailCallRefusal = (toolName: string, agentType: unknown): string | null =>
  MAIL_TOOLS.includes(toolName) && agentType ? 'Only the main conversation can send mail; a sub-agent cannot. Report back to the main agent instead.' : null

const SUBJECT_MAX = 200
const BODY_MAX = 5000
const TIMEOUT_MS = 15_000
const SEND_CAP = 10
const CAP_WINDOW_MS = 60 * 60_000
const ADDRESS_RE = /^[^\s@<>(),;:"\\]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/

export const isMailAddress = (a: string): boolean => a.length <= 254 && ADDRESS_RE.test(a)
export const oneLine = (t: unknown, max: number): string => redactSecrets(String(t ?? '')).replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
/** Body keeps its line breaks; every other control character goes. */
const cleanBody = (t: unknown): string => redactSecrets(String(t ?? '')).replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(HIDDEN, (c) => (c === '\n' ? c : '')).replace(/\n{3,}/g, '\n\n').trim().slice(0, BODY_MAX)

async function postJson(fetchFn: typeof fetch, url: string, headers: Record<string, string>, body: string, contentType = 'application/json'): Promise<{ status: number; json: any }> {
  const r = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': contentType, ...headers }, body, signal: AbortSignal.timeout(TIMEOUT_MS) })
  return { status: r.status, json: await r.json().catch(() => null) }
}
const failure = (name: string, status: number, json: any): MailResult =>
  ({ ok: false, error: `${name} refused the mail (HTTP ${status}${typeof json?.message === 'string' ? `: ${oneLine(json.message, 120)}` : ''})` })

/** An address per agent on our own domain, through Resend (https://resend.com/docs/api-reference/emails/send-email). */
export function resendBackend(cfg: { apiKey: string; domain: string; handle?: string; replyTo?: string }, fetchFn: typeof fetch = fetch): MailBackend {
  const handle = (cfg.handle || 'agent').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) || 'agent'
  const from = `${handle}@${cfg.domain}`
  return {
    name: 'resend', from,
    async send(m) {
      try {
        const { status, json } = await postJson(fetchFn, 'https://api.resend.com/emails', { Authorization: `Bearer ${cfg.apiKey}` },
          JSON.stringify({ from, to: [m.to], subject: m.subject, text: m.body, ...(cfg.replyTo && isMailAddress(cfg.replyTo) ? { reply_to: cfg.replyTo } : {}) }))
        return status === 200 && typeof json?.id === 'string' ? { ok: true, id: json.id } : failure('Resend', status, json)
      } catch (err) { return { ok: false, error: `Resend could not be reached (${err instanceof Error ? err.name : 'error'})` } }
    },
  }
}

const b64url = (s: string): string => Buffer.from(s, 'utf8').toString('base64url')
/** A plain-text RFC 2822 message; the subject is an encoded word so any text is one safe header line. */
export const rfc2822 = (from: string, m: MailMessage): string =>
  [`From: ${from}`, `To: ${m.to}`, `Subject: =?UTF-8?B?${Buffer.from(m.subject, 'utf8').toString('base64')}?=`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(m.body, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n')].join('\r\n')

/** The user's own Gmail, scope `gmail.send` only (https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send). The refresh token comes from the connect flow. */
export function gmailBackend(cfg: { clientId: string; clientSecret: string; refreshToken: string; address: string }, fetchFn: typeof fetch = fetch): MailBackend {
  let token: { value: string; until: number } | null = null
  const accessToken = async (): Promise<string | null> => {
    if (token && token.until > Date.now() + 30_000) return token.value
    const { status, json } = await postJson(fetchFn, 'https://oauth2.googleapis.com/token', {},
      new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: cfg.refreshToken, grant_type: 'refresh_token' }).toString(), 'application/x-www-form-urlencoded')
    if (status !== 200 || typeof json?.access_token !== 'string') return null
    token = { value: json.access_token, until: Date.now() + (Number(json.expires_in) || 3000) * 1000 }
    return token.value
  }
  return {
    name: 'gmail', from: cfg.address,
    async send(m) {
      try {
        const at = await accessToken()
        if (!at) return { ok: false, error: 'Gmail sign-in expired; the user needs to connect Gmail again' }
        const { status, json } = await postJson(fetchFn, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { Authorization: `Bearer ${at}` }, JSON.stringify({ raw: b64url(rfc2822(cfg.address, m)) }))
        if (status === 401) token = null
        return status === 200 && typeof json?.id === 'string' ? { ok: true, id: json.id } : failure('Gmail', status, json?.error)
      } catch (err) { return { ok: false, error: `Gmail could not be reached (${err instanceof Error ? err.name : 'error'})` } }
    },
  }
}

/** The configured backend: `OSBORN_MAIL_BACKEND=gmail|resend` picks one, else Gmail when connected, else the own-domain address, else null. */
export function mailBackendFromEnv(env: NodeJS.ProcessEnv = process.env, fetchFn: typeof fetch = fetch): MailBackend | null {
  const want = (env.OSBORN_MAIL_BACKEND || '').toLowerCase()
  const gmail = env.GOOGLE_MAIL_CLIENT_ID && env.GOOGLE_MAIL_CLIENT_SECRET && env.GMAIL_REFRESH_TOKEN && isMailAddress(env.GMAIL_ADDRESS || '')
    ? gmailBackend({ clientId: env.GOOGLE_MAIL_CLIENT_ID, clientSecret: env.GOOGLE_MAIL_CLIENT_SECRET, refreshToken: env.GMAIL_REFRESH_TOKEN, address: env.GMAIL_ADDRESS! }, fetchFn) : null
  const resend = env.RESEND_API_KEY && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(env.OSBORN_MAIL_DOMAIN || '')
    ? resendBackend({ apiKey: env.RESEND_API_KEY, domain: env.OSBORN_MAIL_DOMAIN!, handle: env.OSBORN_MAIL_HANDLE, replyTo: env.OSBORN_MAIL_REPLY_TO }, fetchFn) : null
  if (want === 'gmail') return gmail
  if (want === 'resend') return resend
  return gmail ?? resend
}

interface MailDraft { message: MailMessage; turn: number }

export class MailDrafts {
  #draft: MailDraft | null = null
  #sent: number[] = []
  constructor(private readonly backend: () => MailBackend | null, private readonly gate = new SpokenYesGate(), private readonly now: () => number = Date.now) {}

  noteUserTurn(text: string): void { this.gate.noteUserTurn(text) }

  /** Stores the draft (nothing is sent) and returns what the model reads to the user. */
  draft(to: string, subject: string, body: string): string {
    const b = this.backend()
    if (!b) return 'Not drafted: no mail account is connected. Tell the user email is not set up yet.'
    const message = { to: oneLine(to, 254), subject: oneLine(subject, SUBJECT_MAX), body: cleanBody(body) }
    if (!isMailAddress(message.to)) return 'Not drafted: the recipient must be one email address. Ask the user for it.'
    if (!message.subject || !message.body) return 'Not drafted: the subject and the body must not be empty.'
    this.#draft = { message, turn: this.gate.turn }
    return `Read this back to the user and ask if you should send it. From ${b.from} to ${message.to}, subject ${JSON.stringify(message.subject)}. Body: ${JSON.stringify(message.body)}. ` +
      'Say the recipient, the subject and what the body says, then ask. Send nothing until their next turn is a yes, then call mcp__mail__confirm.'
  }

  /** Sends the draft only when the user's very next turn after it was a yes. */
  async confirm(): Promise<string> {
    const d = this.#draft
    if (!d) return 'Not sent: there is no drafted email. Draft it with mcp__mail__draft first.'
    if (!this.gate.confirms(d.turn)) return 'Not sent: the user has not said yes since the read-back. Ask them again and wait for their answer.'
    const b = this.backend()
    if (!b) { this.#draft = null; return 'Not sent: no mail account is connected. Tell the user.' }
    const t = this.now()
    this.#sent = this.#sent.filter((s) => t - s < CAP_WINDOW_MS)
    if (this.#sent.length >= SEND_CAP) return `Not sent: ${SEND_CAP} emails went out in the last hour, the limit. Tell the user to try later.`
    this.#draft = null
    this.#sent.push(t)
    const r = await b.send(d.message)
    if (r.ok === false) { this.#sent.pop(); this.#draft = d; return `Not sent: ${r.error}. The draft is kept; tell the user and try again.` }
    return `Sent to ${d.message.to} from ${b.from}. Tell the user in one short sentence.`
  }
}

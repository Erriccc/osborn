/**
 * reach-user.ts (#679): the hub's `reach` tools, which let Osborn contact its own user outside the room:
 * `send_whatsapp_message` texts the user's own verified number and `place_phone_call` rings it. Neither takes a
 * recipient: the frontend picks the account's own number from the sync token, checks consent and the rate
 * limits, and applies Meta's 24-hour rule (a free-form text, else the approved template). Text from the
 * model is data: control characters dropped, secrets redacted. Sub-agents are refused (only the main
 * conversation speaks to the user). Not built: the WhatsApp call hand-off (#368), long results as a link.
 */
import { createSdkMcpServer, tool, type McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { osbornFrontendUrl } from './pushover.js'
import { requestPhoneCall, type PhoneCallResult } from './phone-call-out.js'
import { oneLine } from './mail.js'
import { postToFrontend } from './follow-through-client.js'

export const REACH_SERVER = 'reach'
export const REACH_TOOLS = [`mcp__${REACH_SERVER}__send_whatsapp_message`, `mcp__${REACH_SERVER}__place_phone_call`]
/** Why a reach-tool call is refused for this caller, or null. */
export const reachCallRefusal = (toolName: string, agentType: unknown): string | null =>
  REACH_TOOLS.includes(toolName) && agentType ? 'Only the main conversation can message or call the user; a sub-agent cannot. Report back to the main agent instead.' : null


const WHATSAPP_REASONS: Record<string, string> = {
  'not-configured': 'WhatsApp is not set up on this server.',
  'no-number': 'The user has not verified a phone number.',
  'rate-limited': 'Too many WhatsApp messages went out in the last hour.',
  window: "More than 24 hours passed since the user's last WhatsApp message and no approved template is set up, so Meta refuses the message.",
  refused: 'WhatsApp refused the message.',
  error: 'WhatsApp could not send the message.',
  'no-consent': 'The user has not agreed to Osborn contacting them; they can allow it in Settings.',
}

/** Asks the frontend to text the user; returns what the model is told. */
export async function sendWhatsAppToUser(
  rawText: string,
  syncToken: string | undefined = process.env.OSBORN_SYNC_TOKEN,
  fetchFn: typeof fetch = fetch,
  frontendUrl: string = osbornFrontendUrl(),
): Promise<string> {
  const text = oneLine(rawText, 3000)
  if (!text) return 'Not sent: the message was empty.'
  if (!syncToken) return 'Not sent: this machine is not linked to an account, so it cannot message the user.'
  try {
    const r = await postToFrontend(fetchFn, `${frontendUrl}/api/whatsapp/send`, syncToken, { text }, 20_000)
    const d = (await r.json().catch(() => null)) as { ok?: unknown; via?: unknown; reason?: unknown } | null
    if (r.status === 200 && d?.ok === true) return d.via === 'template' ? 'Sent on WhatsApp as the approved template (the 24-hour window was closed).' : 'Sent on WhatsApp.'
    if (r.status === 200 && d?.ok === false) return `Not sent: ${WHATSAPP_REASONS[String(d.reason)] ?? 'WhatsApp could not send it.'}`
    return 'Not sent: WhatsApp could not be reached.'
  } catch {
    return 'Not sent: WhatsApp could not be reached.'
  }
}

const CALL_REPLIES: Record<PhoneCallResult, string> = {
  placed: 'Calling the user now. They join the call when they pick up.',
  refused: 'Not called: the user has not allowed calls, has no verified number, was called in the last 10 minutes, or has reached the daily limit.',
  error: 'Not called: the call service could not be reached.',
}

export function reachServers(
  sendText: (text: string) => Promise<string> = sendWhatsAppToUser,
  call: () => Promise<PhoneCallResult> = () => requestPhoneCall('done'),
  userInRoom: () => boolean = () => false,
): () => Record<string, McpServerConfig> {
  const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })
  return () => ({
    [REACH_SERVER]: createSdkMcpServer({
      name: REACH_SERVER,
      tools: [
        tool('send_whatsapp_message', "Text the user on their own WhatsApp number (there is no recipient). Use it for a short update when they are not in the room: a task finished. Plain text, one or two sentences.",
          { text: z.string().describe('the message, in your own voice') },
          async ({ text: t }) => text(await sendText(t))),
        tool('place_phone_call', "Ring the user's own verified phone and talk to them on the call. Use it only when they asked to be called or something truly needs them now.", {},
          async () => text(userInRoom() ? 'Not called: the user is already in the room with you; just talk to them.' : CALL_REPLIES[await call()])),
      ],
    }),
  })
}

/** The hub's `mail` tools (#469) as an in-process SDK MCP server, merged with dispatch and founder in `hubTools` (index.ts). A background slot never has them. */
import { createSdkMcpServer, tool, type McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { MAIL_SERVER, type MailDrafts } from './mail.js'

export function mailServers(mail: MailDrafts): () => Record<string, McpServerConfig> {
  const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })
  return () => ({
    [MAIL_SERVER]: createSdkMcpServer({
      name: MAIL_SERVER,
      tools: [
        tool('draft', 'Draft an email for the user. Nothing is sent; it returns the read-back to say.',
          { to: z.string().describe('one recipient address'), subject: z.string(), body: z.string().describe('plain text, in the voice the user asked for') },
          async ({ to, subject, body }) => text(mail.draft(to, subject, body))),
        tool('confirm', "Send the drafted email. Only works when the user's very next turn after the read-back was a yes.", {},
          async () => text(await mail.confirm())),
      ],
    }),
  })
}

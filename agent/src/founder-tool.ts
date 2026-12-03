/** The hub's `founder` tools (#885) as an in-process SDK MCP server, merged with dispatch in `hubTools` (index.ts). A background slot never has them. */
import { createSdkMcpServer, tool, type McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { FOUNDER_SERVER, type FounderAnswers } from './founder-queue.js'

export function founderServers(answers: FounderAnswers): () => Record<string, McpServerConfig> {
  const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })
  return () => ({
    [FOUNDER_SERVER]: createSdkMcpServer({
      name: FOUNDER_SERVER,
      tools: [
        tool('answer', "Draft the user's spoken answer to a needs:founder item. Nothing is posted; it returns the read-back to say.",
          { number: z.number().int().describe('the issue or PR number'), text: z.string().describe("the user's answer in their own words") },
          async ({ number, text: t }) => text(answers.draft(number, t))),
        tool('confirm', 'Post the drafted answer. Only works when the user\'s very next turn after the read-back was a yes.',
          { number: z.number().int().describe('the issue or PR number') },
          async ({ number }) => text(await answers.confirm(number))),
      ],
    }),
  })
}

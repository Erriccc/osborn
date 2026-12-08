/** The hub's `founder` tools (#885) as an in-process SDK MCP server, merged with dispatch in `hubTools` (index.ts). A background slot never has them. */
import { createSdkMcpServer, tool, type McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { FOUNDER_SERVER, type FounderAnswers, type WorkTaker } from './founder-queue.js'

export function founderServers(answers: FounderAnswers, work?: WorkTaker): () => Record<string, McpServerConfig> {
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
        ...(work ? [
          tool('take', "Take a work-queue item to fix here: posts a 'taken locally' comment so cloud agents skip it, and cancels its run if that is still queued.",
            { number: z.number().int().optional().describe('the issue or PR number'), runId: z.number().int().optional().describe('the queued run id') },
            async ({ number, runId }) => text(await work.take({ number, runId }))),
          tool('release', 'Release a taken item with a one-line hand-off comment.',
            { number: z.number().int().describe('the issue or PR number'), note: z.string().describe('one-line hand-off') },
            async ({ number, note }) => text(await work.release(number, note))),
        ] : []),
      ],
    }),
  })
}

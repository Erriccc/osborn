/** The hub's `capture_issue` tool (#583) as an in-process SDK MCP server, merged into `hubTools` (index.ts) only when `OSBORN_CAPTURE=on`. A background slot never has it. */
import { createSdkMcpServer, tool, type McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { CAPTURE_SERVER, type OsbornCapture } from './osborn-capture.js'

export function captureServers(capture: OsbornCapture): () => Record<string, McpServerConfig> {
  return () => ({
    [CAPTURE_SERVER]: createSdkMcpServer({
      name: CAPTURE_SERVER,
      tools: [tool('capture_issue',
        "File a problem with Osborn itself (its voice, speech, delegation, filing, latency) as one issue in Osborn's own repo. " +
        "Use ONLY when the problem is in Osborn, never for the user's project. Do not research or fix it: file it, tell the user, and go on with their project.",
        {
          title: z.string().describe('one line: what went wrong in Osborn'),
          evidence: z.string().describe("timings, log lines, issue numbers, what the user saw; about Osborn only, never the project's content"),
        },
        async ({ title, evidence }) => ({ content: [{ type: 'text' as const, text: await capture.capture(title, evidence) }] }))],
    }),
  })
}

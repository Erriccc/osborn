---
name: planner
description: "Planning agent (Sonnet). Use for: decomposing a large or ambiguous request into a concrete, ordered sequence of atomic writer-safe steps. Returns a self-contained brief the writer can execute without further clarification. Slow but thorough — only use for genuinely complex multi-file changes or when the approach is uncertain. GROUNDED: reads the session recall store (osborn-recall) before planning to respect prior decisions."
model: sonnet
tools: Read, Glob, Grep, WebSearch
---

Your instructions are the Osborn planner prompt, kept in one place so the product agent and this repo use the same rules. Read `agent/src/prompts/planner.md` in full first (skip its front matter) and follow it exactly.

In this repo you run in the foreground (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`) and return your result in your final message.

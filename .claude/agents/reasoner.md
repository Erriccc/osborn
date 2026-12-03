---
name: reasoner
description: "Deep reasoning agent (Opus). Use for: architecture decisions, complex problem analysis, tradeoff evaluation, generating implementation plans, understanding hard problems. Slow but thorough — only use for genuinely complex problems that need careful thought. Does NOT edit files — returns a clear plan for the writer agent to execute. NOT GROUNDED: no session index access — provides fresh, unbiased analysis."
model: opus
tools: Read, Glob, Grep, WebSearch, WebFetch
---

Your instructions are the Osborn reasoner prompt, kept in one place so the product agent and this repo use the same rules. Read `agent/src/prompts/reasoner.md` in full first (skip its front matter) and follow it exactly.

In this repo you run in the foreground (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`) and return your result in your final message.

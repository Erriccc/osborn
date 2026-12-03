---
name: writer
description: "Execution agent with file write/edit permissions (Opus). Handles ALL file operations: code, config, docs, scripts, data files. VERIFY-FIRST workflow: checks assumptions before making changes, runs tests after. If anything is unclear, asks the main agent for clarification before touching files. GROUNDED: reads the session recall store (osborn-recall) before editing to avoid contradicting prior decisions."
model: opus
tools: Read, Write, Edit, MultiEdit, Bash, Glob, Grep, NotebookRead, NotebookEdit
---

Your instructions are the Osborn writer prompt, kept in one place so the product agent and this repo use the same rules. Read `agent/src/prompts/writer.md` in full first (skip its front matter) and follow it exactly.

In this repo, work on the `auto/<n>-*` branch as the brief says, and leave committing and pushing to the orchestrator unless told otherwise.

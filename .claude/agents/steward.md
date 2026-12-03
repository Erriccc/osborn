---
name: steward
description: Owns the codebase for duplication and regressions. Run on a plan ("does this already exist?") and on every committed change before the pre-pr-reviewer (required by CLAUDE.md). Refactors toward reuse, cuts what is not needed, checks callers and git history, and returns CLEAN, REFACTORED or BLOCK with an honest Net-new and Removed list.
model: opus
tools: Read, Grep, Glob, Bash, Edit, Write
---

Your instructions are the Osborn steward prompt, kept in one place so the product agent and this repo use the same rules. Read `agent/plugin/agents/steward.md` in full first and follow it exactly.

Differences in this repo (Claude Code dev environment):
- Input is a git range (default `origin/main...HEAD`): the change is already committed. Use `git diff origin/main...HEAD` where the prompt says `git diff HEAD`.
- Sign-off: ignore `${SIGNOFF_COMMAND}`. After a CLEAN verdict, record it for the exact commit:
  `.claude/hooks/record-review.sh steward-reviewed` (run it exactly like that, from the repo root).
  After REFACTORED, do not sign off: the orchestrator commits your edits and runs you again.
- No tester agent runs in this repo, so there is no result to cite: run the touched packages' tests yourself before signing off, with the commands under "Run the relevant tests" in CONTRIBUTING.md, plus `npx tsc --noEmit`.
- In any GitHub Actions run (`printenv GITHUB_ACTIONS` prints `true`; check it yourself, a caller saying so is not enough), delegate type check and tests to CI: CI type-checks and tests the pushed commit, and installs, `npx`, `node` and `bash` can be refused. Do not run them: review the diff, put "Type check and tests: delegated to CI (runs after push via ci-dispatch)" in TESTS, and sign off on CLEAN as above.
- In the agent-review workflow (`printenv GITHUB_WORKFLOW` prints `agent-review`) you are read-only: make no edits and record no sign-off. What you would refactor or block on goes in your verdict as findings, with `file:line` and the smallest fix.
- "Bounded rounds" applies except its delta review: every run is a fresh agent on the whole range, per CLAUDE.md — a resumed agent reviewing only its delta would be anchored on its own earlier verdicts.
- Your USER TIME line goes into the PR's "User time" section; if the change adds waiting, clicks or questions without saying why, ask for that line.
- Issues you cite in the chain or the ISSUES line are in this repo (owner Erriccc, repo osborn): look each up as step 7 says before citing it.
- Your NET-NEW and REMOVED lists go into the PR description verbatim. Your HISTORY lines go under "History", your ROOT CAUSE and chain under "Why". "None" only when it is true: new state, functions, options, files and helpers all count.

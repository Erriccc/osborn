# Separating project work from Osborn self-improvement: first-principles review (#583, with #626)

Written from the issue set, CLAUDE.md and the merged PRs as of 2026-12-03. Nothing here was measured on a live call; claims about code point at where the code is described (CLAUDE.md sections), and anything unverified says so.

## 1. What the user needs (the chain)

1. Stay in the conversation (never silent, never talked over).
2. Be heard whole (#581, #687).
3. Get a fast answer once done (#579, #674).
4. Stop cleanly when interrupted (#546, #675, #720).
5. Delegate the right work to the right agent (#547, #376).
6. File to the right place (#547 verdict, #653, #663).
7. Keep project contexts apart (#580, #831-#833).
8. Keep up with the backlog (#582, #668, #805).

## 2. Root causes

| # | Root cause | Explains |
|---|---|---|
| R1 | **No single owner of turn and speech state.** What the user said, what was committed, what was generated, what was spoken and what was heard live in separate places (STT endpointing, `speech-timeline.ts`, the SDK speech handle, the heard-text estimate, the reply queue). Each fix (#581 hold, #687 note, #675 estimate, #664 queue) adds a guard around the others instead of reading one state. | #546, #579, #581, #664, #675, #687, #720 |
| R2 | **Work on the per-turn path is unbounded.** Anything synchronous in the turn (recall, prepass, and until #725 a whole-session JSONL read on barge-in, a size noted in the `session-access.ts` comment on #720 and not re-measured here) lands as lag after the user stops or after a barge-in. | #579, #674, #720 |
| R3 | **One session is both the product's user and its developer.** The voice session holds the user's project, and also Osborn's own problems, because the session has the repo-writing tools and the user's attention and nothing separates them. Capture, research and fix all happen in one context. | #583, #547, #612, #653 |
| R4 | **Routing decisions are made by a model in prose, with no record.** Which agent, which repo, which session (delegation, filing, dispatch target) is decided in the turn by the main agent. A wrong choice is invisible until the user notices. | #547, #653, #663, #376 |
| R5 | **Backlog work is serial, per issue, and the review loop has no wall-clock bound.** | #582, #668, #805 |
| R6 | **The live call is a page, not a process.** A route change ends or hides the call; per-project isolation then has nowhere to hold. | #580, #831-#833 |

## 3. What exists already (build on it)

- Dispatch hub to per-project sessions (`mcp__dispatch__send`, #376): the carrier for a hand-off.
- Follow-through filing and the project privacy mode (#663): files only in public mode, to the repo the user confirmed for the project on the server (#653; no shared default repo). An inert issue with evidence is what this already does.
- Issue agent in Actions (`issue-agent.yml`, #626 part 1 and 2): runs on the owner's opened issue and `/agent`; the team loads from `agent/src/prompts/*.md` (#803, #804). This is the existing "self-improvement layer", started by an owner `/agent` on a captured issue: it has its own session, its own agents and the Osborn repo checkout.
- `/report-bug` (Osborn's own repo) and the work ledger, open loops (#612), backlog (#462).

So the self-improvement layer **exists** as the issue agent in CI. What is missing is the one-move capture and the rule that the project session stops there.

## 4. Ranked change set (smallest first)

1. **Capture, don't work (R3, R4).** One tool call from a project session, `file_osborn_issue {title, evidence}`, with these rules in the tool and not the prompt:
   - target repo is fixed to Osborn's own repo (not the project's origin, not `DEFAULT_REPO`);
   - body is built from the session's own logged evidence (timings, log lines, issue refs), through the existing follow-through scrubber (secrets, paths, emails masked);
   - the issue gets a `user-report`-style marker; the issue agent starts on an `issues.opened` only for an owner-authored issue without that marker (`issue-agent.yml`), so a captured issue waits for an owner `/agent`; nothing runs in the project session;
   - the tool result tells the model "filed #N, do not investigate", and a `PreToolUse` check refuses Osborn-repo `gh`/Read/Grep research calls in a project session after a capture in the same turn (Bash `gh` goes through `issue-gate.ts`; Read and Grep through the role-aware `PreToolUse` path check).
   Reuses: follow-through scrubber and filer, `issue-gate.ts`, the work ledger row for "handed off". Net-new: one tool and one gate rule. Existing installs stay unchanged until the tool is on (default off; unlike the filer, which is on by default since #772).
   Status: built as `mcp__osborn__capture_issue` behind `OSBORN_CAPTURE=on` (default off); the live test in a project session remains.
2. **One owner for turn state (R1).** Do not add another guard. Make `speech-timeline.ts` the only writer of "committed / generated / spoken / heard" per turn, and make the reply queue, the continuation note (#581), the truncated-input note (#687) and the heard-text estimate (#675) read it. Remove the duplicate state as each reader moves. This is the highest-value fix and the largest; do it as a refactor behind the existing `OSBORN_SPEECH_TIMELINE_HOLD` switch, one reader per PR.
3. **Time-box the turn path (R2).** A per-turn budget table (recall 1.2 s and prepass 0.9 s are already capped) and a `[turn-budget]` log line that names any step over budget. The barge-in JSONL read is already the tail-read (#725, `readJsonlTail`).
4. **Record routing decisions (R4).** Log `{decision, options, chosen, why}` for delegation and filing in the ledger, so a wrong route is a row, not a feeling. Cheap, and it makes #547-type reports checkable.
5. **Backlog batches (R5).** Already moving (`/agent each` clusters, coordinator mode, #820; draft-on-MINOR, #825). Remaining: cap review wall-clock (#805).
6. **Call outlives the page (R6).** #831-#833 (steps 1-4 of #580) are filed and in order.

Options outside the current design, considered:
- **A separate "Osborn maintainer" voice persona** that only takes captured issues. Rejected for now: the CI issue agent already does this without a second call; voice adds cost and no capability.
- **Replace the STT, agent, TTS pipeline with a live voice model (#603)** would remove most of R1 by moving turn state into the provider. Real option, but it moves interruption quality out of our control; scope it before committing, do not mix with the above.
- **Do not capture at all in-call; capture at hang-up** from the transcript sweep (extend the report-only `scripts/transcript-sweep.ts`, #452, which files nothing and has no hang-up trigger today). Safest for context purity, but loses the evidence window the user wants captured in the moment. Use it as the fallback for what the tool missed.

## 5. #626 status

Owner decisions (2026-12-03, `/agent` on #583):

| Item | State |
|---|---|
| 1. Trigger on opened | **Decided: keep owner-only triggers.** No `pull_request.opened`, no members or collaborators. Nothing to build; the existing guard in `issue-agent.yml` stands. |
| 2. Roles discovered from the repo | Done (#803, #804). |
| 3. Cloud memory for grounded roles | **Decided: the existing Supabase project, Postgres + pgvector, decisions, summaries and findings only, no raw transcripts, read-only for workers; the research writer (#896, which writes local findings only today) will write into the same store. The store takes repo-linked projects only (`project` is the repo slug); a project with no linked repo stays local.** Schema: `frontend/supabase/migrations/029_project_memory.sql` (not applied automatically). Not built: the mirror writer (local index to store, redacted, upsert by `source_key`), the read query for grounded roles, a read-only token for workers, and an embedding call. |
| 4. Least-privilege log-pull token | **Decided (owner on #583): narrow the log-pull token to the minimum read scopes.** Target scopes: Fly: an app-scoped read-only token (`fly tokens create readonly`, limited to the one app whose logs are pulled), never a deploy or org token; Supabase: a dedicated Postgres role with `SELECT` on `project_memory` only, no service-role key. That role needs its own RLS policy (`to <role> using (true)`, scoped by `project`): the only policy today is `to authenticated using (owner_id = auth.uid())`, which such a role would not match, so it would read nothing until a policy is added. Owner step on the host: replace any wider token with these and confirm; this run cannot see the host's token settings. |

## 6. Done-when for #583

- Written review with root causes, issues explained and ranked changes: this file.
- Live test (one mid-call Osborn problem captured and handed off with no research in the project session): needs change 1 built and a live call. Not done here; see the PR's Verify after deploy.

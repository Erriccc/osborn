# Cross-agent room and issue-driven workers (#371, #372)

Status: research write-up. Nothing here is built by this change. The owner picks a direction, then it is split into build issues (listed at the end, not yet filed).

## What exists today (reuse first)

| Piece | Where | What it already gives |
|---|---|---|
| Voice dispatch (hub and spoke) | `agent/src/dispatch.ts`, `dispatch-tool.ts`, `dispatchToSlot`, `reportSlotWhenIdle` in `index.ts` (#376) | The hub sends `{project, instruction}` to that project's newest session in a background slot; the spoke's result comes back as a `[NOTIFICATION]` turn, or a phone notice after hang-up. One machine. |
| SDK message queue | `MessageChannel`, `pushMessage` in `claude-llm.ts` | A message can be pushed into a live session's turn without a cold start. Dispatch already uses it. |
| Recall store | `session-store.ts`, `recall-cli.ts`, skill `recall` | Searchable history of every session on the machine. Scoped to the active project by default; `crossProjectRecall` (#657) opens it to all projects. |
| Work ledger | `loops-ledger.ts`, `OSBORN_WORK_LEDGER` (#457) | Every delegation is a row; results surface once, throttled; unfinished items become follow-through issues. |
| Project backlog | `project-backlog.ts` (#462) | Per-project open, in-progress and done items across sessions. |
| Issues as ledger | `docs/issue-flow.md`, `agent:*` labels, `issue-agent.yml`, `agent-review.yml`, Backlog ledger | Claim, hand-off, review and "Waiting on you" already run on GitHub for this repo. |
| Worker pilot | #619 | Label starts a worker in its own environment, which opens a draft PR and hands off by label. |
| Task packets, credits | `task-packet.ts`, `credit-ledger.ts` (#571, #570) | A portable, hashed unit of work, and a spend record. Neither is wired to a runner. |

The founder's expansion on #371 (isolated context per agent but always an outlet, agents moving across sessions and projects, agents added to rooms, GitHub issues as the layer across repos) is checked against each candidate below.

## Candidates

### A. Hub and spoke over the SDK queue (extend #376)

The hub is the room. Each spoke keeps its own session, folder and context. Add the missing directions to the existing tool: `mcp__dispatch__ask` (send a question, wait for the answer as a tool result or a `[NOTIFICATION]`), and a spoke-side tool to ask the hub a question mid-task (the #376 "ask back through the hub" item, not built).

- Reuse: nearly all of it. New code is a reply path and a message envelope (`from`, `to`, `thread`, `kind: ask|answer|note`).
- Tradeoffs: strong isolation (a spoke sees only what the hub sends). Same machine only. Spoke to spoke goes through the hub, one hop. The hub is a single point of attention: a busy hub delays answers (the work ledger throttle already bounds how often it interrupts).
- Cost: one extra turn per message on the receiving session (its own tokens, no replay thanks to the persistent query). No new infra.
- Context limit: each message is bounded (dispatch caps at 2000 characters in the dialog and 1500 in a report). Shared context is only what fits in a message, so it needs B for anything larger.
- Founder's four points: isolation yes; outlet yes; move across sessions yes (`resolveDispatchTarget`); rooms no (a room is just "the hub plus the spokes it has talked to"); cross-repo only if on the same machine.

### B. Recall store as shared memory (read path)

Every session already writes searchable rows. With `crossProjectRecall` on, session C can answer "what did A and B agree on?" by searching both. Add a small write path: when a dispatch round-trip finishes, record one `decision` row (`from`, `to`, thread, one-line outcome) so the answer is a lookup, not a search through chatter.

- Reuse: store, scope rule, `osborn-recall`, redaction. New: one row kind and a thread id.
- Tradeoffs: asynchronous and pull-based, nothing wakes an agent. Not shared across machines (the store is per machine; a cloud sandbox has its own). Cross-project reads are default off on purpose (#657), so the room needs an explicit, per-room opt-in rather than flipping the global setting.
- Cost: embedding per row (already paid); no extra turns.
- Context limit: the best of the options for volume, since the reader pulls only what matches. Summaries are what the recorder wrote, so a decision row must be short and quoted as data.
- Founder's four points: isolation yes (read only, scoped); outlet no (it cannot send); cross-session yes; cross-repo no.

### C. GitHub issues as the bus (durable, cross-repo)

One tracking issue per thread. Messages are dated comments; the claim, label and hand-off rules in `docs/issue-flow.md` apply. An agent reads another repo's issues with `gh`. This is already how #361 to #372 and the issue agent work, and what #619 proves for workers.

- Reuse: the whole loop (issue agent, agent-review, ledger, `needs:founder`).
- Tradeoffs: durable and human-readable, works across machines and repos, the owner can read and steer it. Slow (workflow start, seconds to minutes), one comment stream per thread, rate limits, and public text (secrets and private project facts must not go in; the incognito rule #663 applies). Poor for a quick "is the migration done?".
- Cost: Actions minutes plus tokens for every worker start; a message is cheap, a reaction is a full run.
- Context limit: a comment is the unit (65,536 characters), but an agent reads only what it fetches, so threads need a "Decisions made:" summary line (already the convention).
- Founder's four points: isolation yes (a fresh environment per run); outlet yes (any issue); move across projects yes; rooms = a tracking issue; cross-repo yes. The only candidate that covers all four, at the price of latency.

### D. LiveKit room with data channels (real-time, not recommended now)

Agents join one room and exchange data messages next to the user. `handleDataReceived` and `data-sender-auth.ts` exist, but they authenticate the user's app, not peer agents.

- Reuse: transport only. A peer-agent sender role, message schema, ordering, replay after a drop and a durable record are all new.
- Tradeoffs: lowest latency and a natural "room", but nothing is stored (a message sent while an agent is parked or hibernating is lost; a Sprites warm-wake already drops the LiveKit connection, see CLAUDE.md), and every agent needs a LiveKit seat and token.
- Cost: LiveKit participant minutes per agent, plus the new auth surface (the largest security cost of the five: a peer message is an instruction to an agent that can run commands).
- Context limit: none of its own; shared context would still need B or C.

### E. Skill or outside agent as a tool

Publish a skill that lets any agent call Osborn (or another agent) as a tool, for example through `curl` to the loopback API. Cheap to add and good for outside agents (Claude Code, Codex) joining a thread, but it is a way in, not a design: it still needs A, C or D behind it. Use it as the adapter for outside agents once the bus exists.

## Comparison

| | Reuse | Latency | Cross-machine | Cross-repo | Durable | Isolation | Added risk |
|---|---|---|---|---|---|---|---|
| A hub and spoke | high | seconds | no | no | via ledger | strong | low (existing approval path) |
| B recall store | high | pull only | no | no | yes | strong | low (scope rule) |
| C GitHub issues | high | minutes | yes | yes | yes | strong | public text |
| D LiveKit room | low | sub-second | yes | yes | no | weak | high (peer auth) |
| E skill as tool | medium | n/a | depends | depends | no | n/a | medium |

## Recommendation

Layer the three that reuse the most, and do not build D now:

1. **Now, local: A plus B.** Add the reply and ask-back directions to dispatch, and record one `decision` row per finished round-trip, readable by sessions in the same room (a per-room cross-project read, not the global switch). That meets "How to check it" steps 1 to 4 on one machine.
2. **Durable and cross-repo: C.** When a thread must outlive the session, cross a machine or reach another repo, the hub files or updates one tracking issue (the #457 filer already checks for an existing issue first and updates it) and workers continue it by label as in #619. The hub reads it back at a pause through the existing ledger.
3. **Revisit D** only if a measured need for sub-second agent to agent traffic appears; it needs a durable log and peer authentication first.

Rooms are then a thread id: the set of sessions and issues that carry it. No new service.

### Open decisions for the owner

- Is a per-room read of other projects acceptable, or should cross-project reads stay global and off? (Recommended: per room, off elsewhere, same redaction.)
- Do spokes get to ask the hub questions unprompted, or only answer? (Recommended: ask, with the hub's existing throttle and the approval mode on any tool use.)
- May the hub file or comment on another repo's issue from a conversation? (Existing gates: incognito refuses it, public mode with a confirmed repo allows it.)

## #372: issue-driven workers across repos

Depends on the choice above; the recommended one makes it mostly composition of what exists.

| Done-when item | Reuse | Gap |
|---|---|---|
| Subscribe to issues on one or more repos | `issue-agent.yml` (label starts a run), `projectModes` repo link (#685), feed of issues (#568) | A per-repo subscription list and a dispatcher that is not a workflow in each repo (workflows are per repo; a central poller or a small installable workflow template is needed) |
| Own staging per repo, reproduce, debug, fix as PR | Worker pilot (#619), per-user sandboxes (`sprites.ts`), task packets (#571), Browser Screen Recorder | A per-repo environment definition (setup script, secrets from one store, no shared volume); isolation test that two repos share nothing |
| Reviewer agents review before the founder | `agent-review.yml` (steward plus pre-PR reviewer), role chain `tester -> steward -> reviewer` | Run it on subscribed repos' PRs, from that repo's own rules |
| Founder reviews and merges from the main conversation | Backlog ledger "PRs awaiting merge", work ledger, `[NOTIFICATION]` surfacing | A spoken "what PRs are waiting?" that reads the ledger; merging stays the founder's click or an explicit, approved `gh pr merge` |
| Scales to many repos without a shared environment | One environment per run, claim by branch or PR | Concurrency cap and cost budget (`credit-ledger.ts` is the record, no runner yet) |

Recommended order: finish the #619 pilot on this repo, then add a second repo as a config entry, then generalise.

## Proposed build issues (to file once the owner picks)

1. Dispatch ask and answer: `mcp__dispatch__ask`, a spoke-side `ask hub` tool, message envelope with thread id (A).
2. `decision` rows for finished round-trips and a per-room cross-project read (B).
3. Hub files or updates one tracking issue per thread on another repo, with the dedupe rule (C).
4. Spoken "what is waiting for me?" over the Backlog ledger and PR list (#372).
5. Subscription list and central dispatcher for repos other than this one (#372, after #619).
6. Per-repo worker environment definition and isolation check (#372).
7. Cost and concurrency budget wired to the credit ledger (#372).

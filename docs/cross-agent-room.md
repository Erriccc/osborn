# Cross-agent room and issue-driven workers (#371, #372)

Status: research write-up. Nothing here is built by this change. Owner decision (2026-12-03, #371): add a LiveKit room for the cross-agent room (candidate D). The design for it is under "Chosen direction"; the build issues at the end are ready to file.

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

### D. LiveKit room with data channels (real-time; chosen by the owner)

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

## Chosen direction: a LiveKit room as the real-time layer

The owner chose D (2026-12-03). The earlier layered recommendation (A, B, C) stays as what D is built on, because D alone has no durable record and no way to wake a parked agent, as the candidate notes say. So:

1. **D is the live transport.** Agents of one thread join one LiveKit room next to the user and exchange data messages on a new topic `osborn-agents` (separate from `osborn-updates` and `user-input`, so the user-app gates in `data-sender-auth.ts` are untouched). A room is the set of sessions on a thread; moving an agent across sessions or projects is leaving one room and joining another with its own isolated context.
2. **B is the durable record.** Every message that changes what an agent should do or know is also written as a `decision` row (one short line, thread id, from, to) in the recall store, so a late joiner or an agent that was parked reads the room instead of replaying it. Cross-project reads are per room, not the global switch.
3. **C is the outlet beyond the room.** A thread that must outlive the session, reach a machine with no seat in the room, or touch another repo goes to one tracking issue, filed or updated by the existing dedupe rule; the issue is the fallback when a peer is absent.
4. **A is the local fast path.** Same-machine spokes keep using `mcp__dispatch__send`/`ask` and need no seat; the room carries them to peers only when they are on another machine or need a live conversation.

### Design constraints for D (from this repo's code and docs)

- **Peer identity and auth.** Today the only data senders are the controller (`user-*`), viewers (`viewer-*`, refused for everything) and the canvas bot. Add an `agent-*` identity minted by `/api/token` only for a room the owner owns and carrying the owner's signed `userId` (the same binding `canBecomeController` uses). A peer message is an instruction to an agent that can run commands, so it is never treated as the user: it arrives as a quoted-data turn like `[NOTIFICATION]` (`steersTurn` already keeps those from aborting a live turn), and any tool use still goes through the approval mode. Fail closed: an unknown identity or topic is dropped.
- **Message envelope.** `{thread, id, from, to | 'room', kind: ask|answer|note|join|leave, text, replyTo?}` with `text` bounded like a dispatch report (1500 characters) and redacted before sending. `id` is a per-sender counter, so receivers drop duplicates and see gaps.
- **Ordering and replay.** LiveKit data is reliable-ordered per sender only. After a drop, a peer reads the `decision` rows since its last seen `id` (B), not the room.
- **Parked or hibernating agents.** A message to a seat that is not there is not lost: the sender records the row and, when the thread has an issue, a comment (C). The Sprites warm-wake restart already reconnects the process; it rejoins the rooms its session lists.
- **Privacy.** An incognito project (#663) neither sends nor receives room messages and its rows stay local; a public-mode project may share a thread only with rooms the owner's token covers. No secret or private path in `text` (redaction as for dispatch).
- **Cost.** One LiveKit participant per agent in the room (agents on one machine share one seat per room, not one per spoke); one extra turn on the receiving session per message; room size cap (proposed 6) and a per-thread message budget.
- **Loop control.** An answer never triggers an answer; each `ask` carries a hop count and is dropped at 3; the work ledger throttle bounds how often a message interrupts the user.

### Open decisions for the owner

These remain; each has a recommended default so the build can start:

- Per-room cross-project read, or global and off? (Recommended: per room, off elsewhere, same redaction.)
- May spokes ask the hub unprompted? (Recommended: yes, with the hub's throttle and the approval mode on any tool use.)
- May the hub file or comment on another repo's issue from a conversation? (Existing gates: incognito refuses it, public mode with a confirmed repo allows it.)
- Room cap and message budget values above, and whether a room may include a person other than the owner (recommended: no, owner only).

## #372: issue-driven workers across repos

Depends on the choice above; with the room, the durable record and the issue outlet in place it is mostly composition of what exists.

| Done-when item | Reuse | Gap |
|---|---|---|
| Subscribe to issues on one or more repos | `issue-agent.yml` (label starts a run), `projectModes` repo link (#685), feed of issues (#568) | A per-repo subscription list and a dispatcher that is not a workflow in each repo (workflows are per repo; a central poller or a small installable workflow template is needed) |
| Own staging per repo, reproduce, debug, fix as PR | Worker pilot (#619), per-user sandboxes (`sprites.ts`), task packets (#571), Browser Screen Recorder | A per-repo environment definition (setup script, secrets from one store, no shared volume); isolation test that two repos share nothing |
| Reviewer agents review before the founder | `agent-review.yml` (steward plus pre-PR reviewer), role chain `tester -> steward -> reviewer` | Run it on subscribed repos' PRs, from that repo's own rules |
| Founder reviews and merges from the main conversation | Backlog ledger "PRs awaiting merge", work ledger, `[NOTIFICATION]` surfacing | A spoken "what PRs are waiting?" that reads the ledger; merging stays the founder's click or an explicit, approved `gh pr merge` |
| Scales to many repos without a shared environment | One environment per run, claim by branch or PR | Concurrency cap and cost budget (`credit-ledger.ts` is the record, no runner yet) |

Recommended order: finish the #619 pilot on this repo, then add a second repo as a config entry, then generalise.

## Proposed build issues (file now that the owner has picked)

1. Peer identity: `agent-*` token in `/api/token`, `osborn-agents` topic and its sender gate in `data-sender-auth.ts`, with tests that a viewer, canvas bot or unsigned identity is dropped (D).
2. Room message envelope, redaction, dedupe by `id`, hop limit and room size cap; peer messages enter as quoted-data turns (D).
3. `decision` rows for finished round-trips and the catch-up read after a drop, with a per-room cross-project read (B).
4. Rooms as threads: join, leave and move an agent between rooms, rejoin after a warm-wake restart (D).
5. Dispatch ask and answer on the same envelope, so same-machine spokes need no seat (A).
6. Hub files or updates one tracking issue per thread on another repo, as the fallback for an absent peer, with the dedupe rule (C).
7. Spoken "what is waiting for me?" over the Backlog ledger and PR list (#372).
8. Subscription list and central dispatcher for repos other than this one (#372, after #619).
9. Per-repo worker environment definition and isolation check (#372).
10. Cost and concurrency budget wired to the credit ledger (#372).

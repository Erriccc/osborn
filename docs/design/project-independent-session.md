# Project-independent live session (#580)

Status: design note. Nothing here is built beyond what "Already in the code" lists. Several concurrent sessions in one call (host-agent, mic-lock, demote) are designed in `multi-session-agents.md`; this note covers one active session that hops between projects.

## Problem

A live call is tied to one project's chat page (`/chat?session=...`). To see the dashboard during a call the user keeps a second tab. A session that touched two projects is still filed under one project, with a title that no longer describes it.

## What comparable apps do

- **Phone, FaceTime, Slack huddles, Discord voice:** the connection lives outside the thing you are looking at. A banner or bar stays while you browse other threads or channels. The call is global; the thread you view is local.
- **Zoom / Meet mini-player:** the same call, shrunk to a floating tile while you navigate.
- **Muse (owner's reference):** one persistent main chat, not owned by a space. Spaces and side chats sit beside it.
- **Editors and trackers (VS Code workspaces, Linear, Notion):** global shell and account state; per-project files, history and settings.

## Decision: active-room switchboard

(From the 2026-11-24 research on the issue.)

- One voice connection (one LiveKit room), shown as a call bar with a "connected to <project>" chip.
- Each project keeps its own Agent SDK session (`cwd` = the project folder). A hop resumes that project's session by id, so it has its real history.
- What the user says goes **verbatim** to the active project session. No relayer that summarizes between projects.
- "Like I said in the other project" is served by passing the last utterance(s) through verbatim, never a summary, and only when privacy mode (#663) allows it (Decisions below).

## Global versus per-project

| Global (lives in the shell) | Per-project (swaps on a hop) |
|---|---|
| LiveKit connection, mic, mute, End | Claude session id and JSONL history |
| Call bar, level meter (#579), "connected to" chip | `cwd`, files panel, `spec.md`, search index |
| Approval mode, noise gate, voice settings | Project privacy mode (#663), recall scope (#657) |
| Phone / meeting attachments | Steward sign-off |
| Notifications | Work and follow-through ledgers (`loops.jsonl` per session), artifacts, permissions ("Always" is per session) |

## Hopping mid-call

1. User says or clicks "go to Kachi". A project-to-session lookup finds the project's newest session. It is not built: extract the folder match from `resolveDispatchTarget` (it refuses the focused session and a full or busy slot, which a hop does not need; `pickSession` matches titles only). Keep its 3-minute live-window check, which guards against a second process resuming a session open elsewhere, and count the session the hop just left as our own write (`ownWriteAt`).
2. A busy current session is demoted (step 5). With demote off it is finish-then-switch: deferred (`session_switch_pending`), with "Switch now" and Cancel.
3. The switch runs through `requestSessionSwitch` / `performSessionSwitch`. Same room, new `query()` with `resume`.
4. The chip, files, history and recap swap to the new project. Nothing from the old project's context is injected, unless the verbatim pass-through applies (Decisions below, privacy mode permitting).
5. Leaving a busy session parks it as a background slot (demote, #832; `canDemote`, opt-in with `OSBORN_DEMOTE_ON_LEAVE=on`, default off until run live). It takes a background-slot seat (`OSBORN_MAX_BG_SLOTS`, default 2, `slot-manager.ts`); at the cap the switch is deferred until idle (Switch now closes the session instead). A finished demoted session frees its seat. Its result comes back as a `[NOTIFICATION]` turn (`reportSlotWhenIdle` / `getSpokeReport`); the work ledger tracks delivery unless `OSBORN_WORK_LEDGER=off`. Switching back re-attaches the same live subprocess.

## Already in the code

- Finish-then-switch in place (#74), `session-switch.ts`.
- Demote on leave and re-attach (#832): `planSwitch` / `canDemote`, `SlotRegistry.admit` (`leaving`) / `detach`, `handOverInner` in `index.ts`.
- Hub-and-spoke dispatch to another project's session and report back (#376), `dispatch.ts`; the Instances panel for background slots.
- Keep-working after hang-up and re-attach to the same session.
- Work ledger for delegated results (`OSBORN_WORK_LEDGER`).

## Not built (the gap this issue is about)

1. **Shell outside the chat page.** A provider above `/chat` and `/dashboard` that owns the room, so navigating does not end the call. It connects only when a call starts, so opening the dashboard wakes nothing (#730). (Today `ChatSessionProvider` is mounted in `frontend/src/app/chat/layout.tsx`: it spans the `/chat` pages, not `/dashboard`.)
2. **Call bar** on every page: chip, mic, End, level meter.
3. **Demote on leave**: built (#832), pipeline mode only. Unverified live: the hand-over of a running turn and re-attach with a real SDK subprocess.
4. **Session ownership by user, not project:** a session list that can show one live session as spanning projects, with a title that follows the work.
5. **Office model (#584):** guest project agents as tiles with floor control. Separate, larger step; it builds on 1 to 3.

## Suggested order

1. Shell provider plus call bar (frontend only, no agent change). Built (#831): `CallShell` in the root layout mounts `ChatSessionProvider` when /chat starts a call and keeps it while the call is live; `CallBar` (mute, End, Return to call) shows off /chat. Not yet: the level meter (#579) and a chip that follows a hop.
2. Demote-on-leave in the agent. Built (#832).
3. Hop command by voice and chip.
4. Retitle and cross-project listing.
5. #584.

## Decisions (owner, 2026-12-07, answered on #100 for #580)

- **Verbatim pass-through after a hop: yes.** "Like I said in the other project" works by passing the last utterance(s) verbatim to the new project's session, never a summary. **Privacy mode (#663) is a hard dependency:** every project starts incognito (public mode is opt-in), so nothing carries across until both projects are in public mode. The pass-through also obeys the recall-scope setting (#657, `crossProjectRecall`, which is off by default, `recallScope` / `rowInScope`): it runs only when both gates allow it, so both gates must allow it: #657 (`crossProjectRecall`) and #663 (public mode on both projects). With an incognito project on either side, nothing carries across, and Osborn says it has nothing from the other project. Not built yet: it is a part of step 3 (hop command), which must read both projects' modes first.
- **`OSBORN_MAX_BG_SLOTS` stays at 2.** Not dropped to 1.
- **Handing work out is automatic for a task that qualifies, not a spoken offer first** (owner, 2026-12-07, answered on #100 and #959). The qualifying rule stays bounded, as in #651: a long, file-changing task (writer work likely to run past about 5 minutes, the estimate `prompts/main-agent-budget.md` asks for, or one whose files and fix are not already known). A surgical change (known files and places, already debugged, a few lines) and information work with the source in hand stay local. The user can still stop or override a handed-off task (see Rescope).

## Rescope: background work goes out to the GitHub issue-agent path

Direction: the voice session stays on conversation and hands work down to agents, as the coordinator does in `.github/issue-agent-prompt.md`; an in-session background slot is the exception. Decided by the owner for the hand-off itself: it is automatic for a task that qualifies (Decisions above). The table and rules below are the proposal for what qualifies and what stays (not built):

| Moves out to an issue, a worker run and a draft PR | Stays an in-session slot |
|---|---|
| A long, file-changing task with a checkable done-when (fix, feature, test, doc), by the #651 rule in Decisions | A demoted live session (demote on leave, #832): a conversation parked with its context, approvals and unpushed state |
| Backlog-loop items (`OSBORN_BACKLOG_LOOP`) and follow-through work that meet the same rule | Work on a project in incognito mode, or with no repo to file to (no saved link, no github.com origin, no `OSBORN_FOLLOW_THROUGH_DEFAULT_REPO`; `filingRepo`, #663, #841): it cannot file, so it stays local |
| Parallel clusters of related issues (`/agent each`) that each meet the rule | Research with a written result and a dispatch to another project that only needs a result: no file change, so no qualifying rule is met (open: whether these should also go out) |
| | Work that needs the user's machine (unpushed files, local servers, devices, secrets that must not leave), and short read-only lookups answered in the same call |

Rules that follow from it:
- Out is automatic for a qualifying task, and only for a project whose `filingRepo` resolves (`loops-flush.ts`: a saved link, which it returns without checking public mode, else a github.com origin of a public-mode project, else `OSBORN_FOLLOW_THROUGH_DEFAULT_REPO` outside a git checkout) and where the filing path allows it: a flush needs public mode (`flushSession`), and the model's own `gh issue create` is refused for an incognito project (`issue-gate.ts`), so an incognito project with a saved link still stays local until it is made public; otherwise the slot path is used, and the cap of 2 applies to it alone. A task qualifies only by the bounded rule in Decisions (long, file-changing, as in #651); short or surgical work, read-only lookups and anything in the right-hand column never go out by themselves.
- The user keeps control of a handed-off task: the voice session says so in the same line ("filed #N, say \"pull that back\" to take it back"), "pull that back" or "do it here instead" (not "stop that", which `STOP_MAIN` in `phone-voice-actions.ts` already uses to stop the main agent) closes the issue's run or cancels it and runs the task as a slot, and the user can edit or close the issue or draft PR on GitHub at any time. An override is a plain spoken command, not a model judgment, like the phone voice actions.
- The voice session files the issue, tells the user in one line, and hears the result back as a `[NOTIFICATION]` from the PR or hand-off, not a held seat. Filing has a path only for a public-mode project's own github.com origin (`issue-gate.ts` refuses incognito, a folder with no origin and another `--repo`): the main agent's budget prompt (`prompts/main-agent-budget.md`, #651) tells it to run `gh issue create` itself for a long writer task in a public project, through the approval mode (`issue-gate.ts`), and to tell the user the number; what is not built is making that automatic, so the plan must say how an automatic hand-off is approved (open). A flush (`flushSession`) is the other route, but it runs only at flush points and the issue filer may skip or merge an item. A run starts when the owner opens the issue (an issue opened by the owner starts one without a comment) or comments `/agent` on it. The agent machine holds no GitHub token, so it would go through the frontend as `mcp__founder__confirm` does, but a comment posted with the GitHub App installation token is bot-authored and a bot-posted `/agent` starts nothing (see `GITHUB_TOKEN` in CLAUDE.md), so the frontend needs the owner's `GITHUB_TOKEN` for it (open). The worker is this repo's `.github/workflows/issue-agent.yml`, which runs only for the owner's own issue or `/agent` comment (or a dispatch from the loop's app); a user's own linked repo has no such workflow, so hand-off there needs one installed first (open).
- Approvals stay the owner's: the worker opens drafts, never merges.
- A slot is never used to wait on a worker.

What this needs (not built): a way for the main agent to start a run on the issue it filed (the filing itself exists, see above), a way for the result to reach the user by extending the founder-queue path (`surfaceFounderQueue`, #885) or the work ledger's `surfaceUndelivered` (not `reportSlotWhenIdle`, which polls a slot's `busyState()` and a worker is not a slot; `surfaceUndelivered` surfaces only results from the last 20 minutes and after the process started, so a late worker PR needs a longer window or its own path), a rule for which tasks qualify (the bounded #651 rule above), and the stop and override commands. Cost: an automatic run spends time and money the user did not ask for in so many words, which is why the rule is bounded, the one-line notice always names the issue, and the override is one phrase.

## First experiment

Two real projects and a hop. Ask B for a fact only B has, hop to A and confirm it did not leak, and time the first and second resume.

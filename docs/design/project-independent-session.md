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
- "Like I said in the other project" is served, if wanted, by passing the last few utterances through verbatim, never a summary.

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
4. The chip, files, history and recap swap to the new project. Nothing from the old project's context is injected, unless the owner wants the verbatim pass-through (open question below).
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

## Open questions (owner)

- Do you expect "like I said in the other project" to work after a hop? If yes, add the verbatim last-utterances pass-through (item above).
- Warm sessions: parked sessions fall under the background-slot cap (`OSBORN_MAX_BG_SLOTS`, default 2, set for the heap-OOM history on 8 GB machines). Should the default drop to 1 until memory per warm session is measured?

## First experiment

Two real projects and a hop. Ask B for a fact only B has, hop to A and confirm it did not leak, and time the first and second resume.

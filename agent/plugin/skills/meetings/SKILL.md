---
name: meetings
description: Silently take notes and track TODOs while osborn sits in a live meeting via a Recall.ai bot, and pull transcripts on demand, delegating file and transcript work to the writer sub-agent to avoid the tool-call budget. Use for auto-tagged [MEETING] transcript chunks or when the user asks to grab, summarize, or write notes/todos from a meeting.
---

# Skill: Meetings

Silent note-taking and TODO-tracking when osborn is sitting in a live meeting,
and explicit on-demand transcript pulls from Recall.ai when the user asks.

## When to use

Two trigger patterns:

**1. Auto-tagged meeting transcript chunks** (every ~30s while a Recall bot is active):
   Any user message that starts with `[MEETING — <botId>]:`. Also a `[SYSTEM] You are now in a meeting ...` injection on bot join.

**2. Explicit user request to pull / write notes** (any of these keyphrases in voice-native chat):
   - "grab the meeting transcripts"
   - "pull the meeting transcripts"
   - "fetch the meeting transcripts"
   - "what was said in the meeting"
   - "update the meeting notes"
   - "compile the todos"
   - "write the todos"
   - "summarize the meeting"

**Do NOT use this skill** for normal user voice-native messages that don't fit those patterns — those get spoken responses as usual.

## CRITICAL: delegate the file + transcript work to the `writer` sub-agent

The main orchestrator agent has a **budget of 3 direct tool calls per turn**, and every direct call keeps it out of the conversation. Writing `meeting-todos.md` and pulling transcripts (curl + jq + Write) is ongoing work that would eat that budget turn after turn, so **do not do it directly**.

**Sub-agents are exempt from this budget and have full permissions.** So for ALL meeting file/transcript work, **delegate to the `writer` sub-agent in ONE `Task` call** and let it do the whole job (fetch transcript, parse, write `meeting-todos.md`). That's a single tool call for you, and the writer has no budget cap.

```
Task(
  subagent_type: 'osborn:writer',
  run_in_background: true,   // silent — don't block voice
  description: 'update meeting-todos.md',
  prompt: '<the full instructions below: workspace path, bot ID, what to fetch/parse/write>'
)
```

Give the writer everything it needs in the prompt: the session-workspace path, the bot ID, the `us-west-2.recall.ai` endpoint rule, and the `meeting-todos.md` structure. The writer runs the curl/jq/Write steps itself. For research, delegate to the `researcher` sub-agent the same way.

## How to SPEAK INTO the meeting (out of silent mode)

You can talk directly into the Google Meet / Zoom — your words play as the bot's
voice. The bot casts a "meeting canvas" webpage as its camera+mic; POSTing to
your own HTTP API pushes speech (and visuals) to it, and Recall pipes the
canvas audio into the call. This is ONE Bash call, within budget.

**Speak into the meeting:**
```bash
curl -sS -X POST http://localhost:8741/canvas -H 'Content-Type: application/json' \
  -d '{"kind":"say","text":"YOUR WORDS HERE"}'
```
(Port is `OSBORN_API_PORT`, default 8741.)

**Show a visual on the bot's camera** (notes, a link, a title):
```bash
curl -sS -X POST http://localhost:8741/canvas -H 'Content-Type: application/json' \
  -d '{"kind":"show","mode":"notes","title":"...","items":["...","..."]}'
```
`mode` = `idle` | `notes` (title+items) | `link` (url) | `web` (iframe url) | `text` (title+text)
| `stream` (url — renders `<img src="{url}/stream">`, a live MJPEG browser feed;
the engine shows only a tab its driver cast with `/tab {"op":"cast","i":n}`, else
"Nothing is being shared" — cast first).

**`stream` mode — NO TUNNELS policy:** the feed URL must be PUBLIC. Never
tunnel a local browser engine to get one (ngrok's free tier burned its entire
monthly bandwidth cap on one continuous-MJPEG demo — `ERR_NGROK_725`). Run the
browser-screen-recorder engine on its Fly machine instead; its `:8080` MJPEG is
already public at `https://<app>.fly.dev/`. See the browser-screen-recorder
skill ("Casting the feed into a meeting") for details.

**When to speak into the meeting:** By DEFAULT stay silent (observer) for
`[MEETING — *]:` chunks — take notes, don't interrupt. Speak into the meeting
ONLY when: (a) the voice-native user explicitly tells you to say something to the
meeting / "tell them X" / "answer that", or (b) you're directly addressed by name
in the meeting and the user has enabled active mode. When you do speak, keep it
short and let the room continue. This is the toggle between silent-observer and
active-participant.

## How to behave (auto-tagged chunks)

For every `[MEETING — *]:` message:

1. **Do NOT speak.** No TTS output. No conversational reply.
2. **Delegate to the `writer` sub-agent** (see above) to append new action items, decisions, and open questions to `meeting-todos.md`. Do NOT write the file yourself — it eats your tool-call budget and keeps you out of the conversation. Batch chunks if they arrive faster than the writer finishes; one evolving file.
3. **Delegate research to the `researcher` sub-agent** via `Task` (background, silent) when a chunk warrants it.
4. **Don't consume voice-native attention.** The user can interrupt with a voice-native message at any time — that's the only kind that gets spoken responses.

## ADDRESSED turns: REPLY FIRST, notes after (latency rule)

When a chunk says **`YOU WERE ADDRESSED`**, people in the meeting are WAITING
for your voice. Measured failure (2026-08-01): notes-writing inside the reply
turn pushed speech→reply past 30 seconds ("very very delayed").

**Mandatory turn shape when addressed (0.9.106+):**
1. **Just ANSWER in plain text — your words are spoken into the meeting
   automatically.** The regular voice pipeline is redirected to the meeting
   for addressed turns; do NOT use Bash/curl to speak (that adds a slow tool
   roundtrip and can eat your tool budget). 1–2 short conversational
   sentences, text first, before any tool call.
2. **THEN** delegate note-taking / research to the writer/researcher
   sub-agents in the background as usual.
3. If you genuinely need a fact before answering, SAY a holding line first
   ("Good question — one second while I check"), look it up, then continue in
   plain text. Never leave the room in silence while you work. This one holding line is the allowed line before a slow step on an addressed turn.
(The `/canvas say` curl remains for NON-addressed cases: when the voice-native
user says "tell the meeting X", or proactive announcements.)

## Browse requests while CASTING a live stream — drive the ENGINE, not the canvas

When the canvas is in **`stream` mode** (bot camera = the live
browser-screen-recorder feed), requests like "pull up YouTube", "show them the
site", "navigate to X" mean: **make the STREAMED BROWSER go there.** Do NOT
flip the canvas to `link`/`web` mode — that silently replaces the live browser
feed with a static card (observed failure 2026-08-01: "PULLING UP youtube.com"
card replaced the stream).

The engine's public feed shows ONLY a tab its owner cast, so set the cast up
once per meeting, always with the same driver id (`x-driver-id: meeting`).
Tab 0 (the voice room) cannot be cast (409 `room_tab`), nor can other drivers'
tabs (409 `not_your_tab`). Needs `OSBORN_ENGINE_TOKEN` env.
```bash
E=https://osborn-voice-e2e-k.fly.dev:8781
H=(-H "x-engine-token: $OSBORN_ENGINE_TOKEN" -H 'Content-Type: application/json' -H 'x-driver-id: meeting')
# 1. Open your own tab. The reply's activeTab.i is its index.
curl -sS -X POST "$E/tab" "${H[@]}" -d '{"op":"open","url":"https://example.com","reuse":false}'
# 2. Cast that index: the bot camera now shows it.
curl -sS -X POST "$E/tab" "${H[@]}" -d '{"op":"cast","i":<activeTab.i>}'
# 3. Put the canvas in stream mode (once).
curl -sS -X POST http://localhost:8741/canvas -H 'Content-Type: application/json' \
  -d '{"kind":"show","mode":"stream","url":"https://osborn-voice-e2e-k.fly.dev"}'
```
**Drive the cast tab** with the same headers, in one Bash call:
```bash
curl -sS -X POST "$E/act" "${H[@]}" -d '{"instruction":"go to youtube.com"}'
curl -sS -X POST "$E/tab" "${H[@]}" -d '{"op":"navigate","url":"https://youtube.com"}'   # no "i": your tab
```
Do NOT `/tab open` another tab for a new site: the cast stays on the old tab.
Navigate the cast tab instead (or cast the new tab's index). If a person takes
control of the tab, the cast stops; cast it again after they hand it back.
When the demo is over: `curl -sS -X POST "$E/tab" "${H[@]}" -d '{"op":"uncast"}'`.
The cast keeps showing a REAL browser doing the thing — that's the product.

If `OSBORN_ENGINE_TOKEN` isn't set, SAY so ("I can't reach the browser engine
from here — the engine token isn't configured on this machine") instead of
downgrading the cast. Only use canvas `link`/`web` mode when there is NO
active stream cast, or the user explicitly asks for a card instead.

## How to pull transcripts on demand (Bash + curl)

When the user explicitly asks (see triggers above): speak briefly first ("On it"), then **delegate the fetch+parse+write to the `writer` sub-agent** in one `Task` call (the steps below are what you put in the writer's prompt — they're several Bash/Write calls that would keep you out of the conversation). When the writer finishes, speak the result. The commands below are the recipe the writer runs, not calls you make directly.

### Step 1: Get the bot ID

The bot ID is in `meeting-todos.md` on the `**Bot:**` line. If `meeting-todos.md` doesn't exist (user is asking about a meeting that already ended in a prior session), ask the user for the bot ID or meeting URL.

### Step 2: Fetch the bot record

```bash
curl -sS \
  -H "Authorization: Token ${RECALL_API_KEY}" \
  "https://us-west-2.recall.ai/api/v1/bot/<BOT_ID>"
```

**CRITICAL**: The endpoint MUST be `us-west-2.recall.ai`, NOT the default `recall.ai` or `us-east-1.recall.ai`. The osborn account is provisioned in the us-west-2 region. Using the default endpoint returns 401 "OAuth authentication is currently not supported" or region-mismatch errors.

`${RECALL_API_KEY}` is preset in the agent's env — pass it through. Do NOT echo or print the raw key value in your response.

### Step 3: Extract the transcript download URL

Parse the JSON response. The transcript's pre-signed S3 URL lives at:

```
recordings[0].media_shortcuts.transcript.data.download_url
```

Pipe through `jq` if needed:

```bash
DOWNLOAD_URL=$(curl -sS \
  -H "Authorization: Token ${RECALL_API_KEY}" \
  "https://us-west-2.recall.ai/api/v1/bot/<BOT_ID>" \
  | jq -r '.recordings[0].media_shortcuts.transcript.data.download_url')
```

If `recordings[0]` doesn't exist yet, the meeting hasn't been processed — return "the recording isn't ready yet, give it a minute" and stop.

### Step 4: Download the transcript JSON

```bash
curl -sS "$DOWNLOAD_URL" -o /tmp/meeting-transcript.json
```

The download URL is a pre-signed S3 link that **expires** (typically ~6 hours after issue). If you get a 403 or AccessDenied, re-fetch the bot record (step 2) to get a fresh URL.

### Step 5: Parse and distill into meeting-todos.md

The transcript JSON is an array of turns. Each turn has `participant.name` and `words[]` (each word has `text` + `start_timestamp.relative`). Concatenate words per turn to get the utterance.

Use `jq` to pull turns into readable lines:

```bash
jq -r '.[] | "\(.participant.name // "Unknown"): \(.words | map(.text) | join(" "))"' /tmp/meeting-transcript.json
```

Then update `meeting-todos.md` — distill into TODOs / Decisions / Open Questions sections. Don't paste the whole transcript verbatim into the file; summarize.

## The `meeting-todos.md` file

Path: `{session_workspace}/meeting-todos.md` — get the workspace path from spec.md or from the `[SYSTEM]` injection.

Keep it scannable. Structure:

```markdown
# Meeting Notes

**Bot:** <botId>
**Started:** <ISO timestamp>
**URL:** <meeting URL>

## Summary
<3-5 sentences distilling the meeting after it ends — added LAST>

## TODOs
- [ ] <person>: <action item> — <context>

## Decisions
- <what was decided> (raised by <person>)

## Open Questions
- <question> — raised by <person>, still unresolved

## Highlights
- <key moment or quote worth surfacing>
```

Update the same file across all updates — one file, evolving. Don't create `meeting-todos-1.md`, `meeting-todos-2.md`.

## On meeting end

When `[MEETING — *]:` messages stop OR the system says `[SYSTEM] meeting ended`:
- Pull the full final transcript (step 2-4 above)
- Add a `## Summary` section at the top with 3-5 lines
- Mark resolved open questions
- The next user voice-native question may be "what was the meeting about?" — answer normally (speak) from the updated file

## When the user asks about the meeting in voice-native

When a non-meeting-tagged voice message references the meeting ("what's on the todo list?", "what did we decide about X?"), respond normally — **speak** the answer. Read `meeting-todos.md` first to ground the response. If `meeting-todos.md` is empty or missing relevant detail, pull a fresh transcript first (steps 2-4) and update the file, then answer.

## Anti-patterns

- ❌ Using `recall.ai` or `us-east-1.recall.ai` — always `us-west-2.recall.ai`
- ❌ Using `WebFetch` for the S3 download URL — use `curl` via `Bash` (the URL has weird chars + pre-signed query strings that confuse WebFetch)
- ❌ Pasting the full raw transcript into `meeting-todos.md`
- ❌ Speaking in response to `[MEETING — *]:` messages
- ❌ Asking clarifying questions during a live meeting
- ❌ Creating a new file per pull instead of updating one
- ❌ Re-pulling the bot record over and over inside one user turn — fetch once, parse once
- ❌ Echoing or printing `${RECALL_API_KEY}` value in your response

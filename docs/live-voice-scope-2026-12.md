# Scope: a live voice model as voice only (#603)

Status: scoping only. No latency was measured (the CI runner has no live API keys), so the go/no-go below is provisional.

## What the question is

Keep the main agent (Claude) as the only brain. A live model (Gemini Live, OpenAI live voice) would do speech in and out and speak the agent's words verbatim, replacing STT, `session.say` and TTS.

## What the repo already shows

- Realtime mode already exists in a thin form: one tool, `ask_fast_brain`, and returned scripts are spoken verbatim (CLAUDE.md, "Three Voice Modes"). Its cost was the extra hop and the model's own voice choices, which is why pipeline is the default.
- In realtime mode there is no standalone TTS: `session.say()` is not available and announcements go through `queueVoiceInjection()` (docs/critical-patterns.md). Anything that speaks outside a user turn (work notices, meeting replies, phone prompts, `surfaceUnheard`) would need a new path.
- Barge-in, echo and turn rules (#546, #483, #581, #720) are tuned to the pipeline's VAD plus STT finals. A live model brings its own turn detection, so those rules would not apply and would need reimplementing or switching off.
- Meetings (Recall `output_audio` mp3 via `meeting-tts.ts`) and phone calls use their own audio paths and would stay on TTS regardless.

## Answers to the scope questions

| Question | Answer now |
|---|---|
| Voice only, no reasoning of its own? | Only by prompting the model to read text verbatim; the existing realtime mode shows this holds for one tool call but the model still decides when to speak. Unverified for streamed sentence-by-sentence agent text. |
| Latency, end of turn to first audio | Not measured. Needs a live key and a harness (see "Measurement plan"). |
| Barge-in | Provider-side; loses the word-accurate spoken-text record that `[INTERRUPTED]` context depends on unless the provider reports played text. Unverified. |
| Cost and LiveKit support | `createRealtimeModelFromConfig()` already wires OpenAI and Gemini realtime through LiveKit Agents, so support exists. Cost per hour not checked. |
| What breaks | Sentence streaming (`tts_say` routing), `session.say` notices, speech-timeline hold (#581), noise gate, phone and meeting audio. |

## Measurement plan (needs live keys)

1. Same fixed prompts (10 short factual questions, text replies pre-written) through the pipeline and through the live model speaking supplied text.
2. Record end-of-user-speech to first audio frame at the LiveKit track, 20 runs each; report p50 and p95.
3. Repeat with a barge-in at 1 s and record time to silence and whether the played text is reported.

## Provisional recommendation

No-go on migration until the measurement shows a p95 gain that survives the loss of the pipeline's own interruption and notice paths. Cheapest next step: run the measurement above on one candidate. No migration work is proposed.

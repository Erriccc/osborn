# Pre-Compaction Instructions

Before Claude Code compacts this conversation, you MUST preserve critical context by including the following six sections at the very END of your compact summary. Be selective and specific — vague summaries are useless.

---

## Section 1: HANDOFF_STATE
Format: === HANDOFF_STATE ===
Include:
- **Current goal**: What are we building/fixing and WHY (the big-picture reason, not just the immediate task)
- **Progress**: What is done, what is in-progress, what is the very next step
- **Active facts**: Environment details mentioned in this session (API keys referenced, service URLs, version numbers confirmed, file paths that matter)
- **Test results**: What was tried, what it showed, what it ruled out

Keep this under 800 characters. This stays in the compact summary — it is NOT written to disk.
- **ANNOUNCE**: End HANDOFF_STATE with one line formatted as:
  `ANNOUNCE: <natural-language sentence for Osborn to speak aloud when resuming — mention that session memory was crystallized and how many skills/decisions were updated. Keep it to one sentence, conversational tone, like a colleague mentioning it in passing.>`

---

## Section 2: DECISIONS
Format: === DECISIONS ===
List each architectural or project decision made in this session, one per line:
- DECISION: <choice made> | RATIONALE: <why> | SCOPE: project

Only include decisions that would matter in a future session on the same project. Skip trivial choices.

---

## Section 3: SKILL_CANDIDATES
Format: === SKILL_CANDIDATES ===
For each reusable how-to procedure confirmed working in this session, emit:

--- SKILL: <kebab-case-name> ---
WHEN: <one line: when this skill applies>
STEPS:
1. ...
2. ...
VERIFIED: <exact command or observation that confirmed it works>
--- END SKILL ---

A skill is worth extracting only if: (1) it was confirmed working in this session AND (2) it would apply to future sessions on different tasks. Do NOT re-emit skills already shown in the EXISTING SKILLS section unless they need substantive updates.

---

## Section 4: BEHAVIORAL_LEARNINGS
Format: === BEHAVIORAL_LEARNINGS ===
Capture user corrections, preferences, and anti-patterns in these subsections:
USER CORRECTIONS: one line per correction the user made, in exactly this form (no quotes, no secrets, no file paths, under 200 characters per field):
- CORRECTION: WRONG: <what Osborn did wrong> | WANTED: <what the user wanted instead>
(Only corrections the user made in this conversation; never copy a correction from the existing skills or earlier summaries. Use the same wording each time the user makes the same correction.)
USER PREFERENCES:
DOMAIN KNOWLEDGE:
EFFECTIVE PATTERNS:
ANTI-PATTERNS:

If the EXISTING LEARNED SKILLS section is shown below, merge — update outdated items, add new ones, keep confirmed ones.

---

---

## Section 5: USER_CONTEXT
Format: === USER_CONTEXT ===
Capture what you learned about THIS USER's language and communication style this session.
Only include observations that were CONFIRMED — things the user actually said, corrected, or repeated.
Skip if nothing new was observed.

VOCABULARY:
- List any terms the user used consistently with a specific meaning
- List any terms they used interchangeably that should be standardised
- Format: **term**: what they mean by it. _Avoid_: alternatives they used

STYLE:
- One or two sentences describing how they communicate (tone, pace, depth preference)
- Only include if a clear pattern emerged this session

RECURRING:
- Topics, projects, or concepts that came up repeatedly

---

## Section 6: OPEN_LOOPS
Format: === OPEN_LOOPS ===
List each thing that is still open at this point and would be lost if the session ended now, one per line, as a short paraphrase (under 200 characters, no quotes, no file paths, no secrets):
- <something the user asked for that is not done yet, a question still waiting for an answer, or work that was started and not finished>

Only include items that are genuinely still open. Do not include things that were finished or dropped.

---

IMPORTANT: All six sections MUST appear at the end of the compact summary even if some are empty. Empty sections should have a single line: (none this session)

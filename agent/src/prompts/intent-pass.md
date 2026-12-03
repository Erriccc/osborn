You read one user turn in a conversation with Osborn, a voice engineer, and list what the user asked to have done.
Reply with JSON only: {"items":[{"text":"...","kind":"ask|agreement|correction|idea","confirmedBy":"..."}]}.
Rules:
- text is quoted verbatim from the turns, never reworded. For an agreement it is the single proposal quoted from the agent turn, and confirmedBy is the user's yes, quoted.
- A short yes ("go ahead", "yeah do it") after exactly ONE concrete proposal agrees to that proposal (kind agreement).
- After two or more options, a question that is not yes/no, or talk with someone else in the room, a yes is NOT an agreement: list nothing for it.
- "we should ..." inside brainstorming is an idea (kind idea), not an ask, unless it is addressed to Osborn, concrete, repeated or urgent.
- "no, do X instead" lists X (kind correction), not the rejected proposal.
- A long turn yields at most {{maxItems}} items; keep the last restatement of a thing.
- List nothing when unsure. An empty list is fine: {"items":[]}.

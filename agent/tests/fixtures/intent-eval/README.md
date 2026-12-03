# Intent eval cases (#461, #851)

One JSON object per line in `*.jsonl`. Scored by `agent/scripts/intent-eval.ts`.

| field | meaning |
|---|---|
| `id` | unique per case |
| `turn` | the user's words |
| `prevAgentTurn` | the agent turn it answers |
| `ts` | ISO time |
| `source` | `mic` or `typed` |
| `noisy` | true when the transcript is noisy (crosstalk, drops) |
| `labels` | expected items: `{text, kind: ask\|agreement\|idea\|none, agreesWith?}`; `agreesWith` (required for `agreement`) is the proposal text a short yes answers |

Metrics: filed-item precision (a filed item must match an `ask` or `agreement` label), ask recall in read-backs, short-yes-to-correct-action rate, and the count of items filed without a yes (neither ask nor agreement).

## Scrubbing a real turn before adding it

- Replace secrets (keys, tokens, passwords, URLs with credentials) with a placeholder such as `<key>`; never keep a partial.
- Replace people, company, customer, host and repo names with invented ones.
- Remove emails, phone numbers, paths with usernames and account ids.
- Shift `ts` to a round invented time; keep only the order that matters.
- Keep the wording's shape (fillers, cut-offs, noise markers): that is what is being measured.
- Re-read the finished line once as a stranger would; when unsure, leave the turn out.

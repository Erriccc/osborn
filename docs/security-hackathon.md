# Security-first hackathon (#574)

First public hackathon of the weekly series (#569, #562). Developers and testers find and fix vulnerabilities in this repo and test the product on their own systems. A fixed prize pool is split by accepted work.

## Status

| Gate | State |
|---|---|
| Scope and rules published | this file and [SECURITY.md](../SECURITY.md) |
| Secrets and permissions pass | repo scan done (below); token scope and test environment are owner actions |
| Written disclosure policy | [SECURITY.md](../SECURITY.md); private reporting must be switched on in repo settings (owner action) |
| Prize pool and payout form | owner decision, not made: see Decisions |
| Five claimed items, summary and payouts in the ledger | after the event |

## Scope

In: this repository and its dependencies as used here; your own Osborn install; the hosted app at www.voice-native.com **only with your own account and your own data**.

Out: other users' machines, accounts, rooms and data; load, flood and denial-of-service tests; social engineering; third-party services as such. Anything touching another person's data stops at proof of access.

## How to report

- Sensitive (auth bypass, secret exposure, remote code execution, cross-user access, permission-gate bypass): a **private advisory**, never a public issue. It is judged and fixed privately, then credited.
- Everything else (hardening, a failing gate on a path nobody can exploit): a normal issue using the issue template.
- A finding counts once: the first complete report. A fix PR for a public issue needs no separate report.

## Claiming work

Use the claim format in [issue-flow.md](issue-flow.md). Open security-labelled issues are the work list; anything not closed by Sunday rolls into next week's list. A claim with no branch or PR after 48 hours is open again.

## Pool and shares

- One fixed pool for the event, split only among accepted work. Nothing is paid for rejected, duplicate or out-of-scope work.
- Each accepted item gets points: **fix PR merged** 2, **verified finding with a working reproduction** 3 (5 when it is a gate bypass or cross-user access, judged privately), **fix PR for a finding someone else reported** 2, **test that fails before and passes after** 1 on top of a fix. A person's share is their points over all accepted points; no one takes more than 40% of the pool.
- The owner decides acceptance. The decision and its reason are written on the issue or advisory.
- Payouts are recorded in the credits ledger (`donate` for the pool, `spend` per payout: [donation-credits.md](donation-credits.md)), with the event, issue and person in the entry.

## Testers and automated testers

Testers run the product and the Browser Screen Recorder against their own installs; recordings of a run may be used as marketing material only with the tester's consent, and never with other people's data or secrets visible. Osborn's own automated testers (agent-review, CI) keep running on every PR; an issue that stays open past the week gets a status comment so stale ones show.

## Security partners

Contributors to security-related dependencies (from the talent pool, #573) are invited by the owner, never auto-contacted.

## Secrets and permissions pass (before the first run)

Done from the repo (2026-12-03): a pattern scan of every tracked file for Anthropic, OpenAI, Google, GitHub, AWS and npm tokens, JWTs and private keys. Result: no live secret. Matches are test fixtures (agent and frontend tests, `verify-sanitizer.ts`) and the Supabase **anon** key in `agent/src/content/lens-ingest.ts` (a JWT whose role claim is `anon`, public by design, shipped as `NEXT_PUBLIC_*`). `.env` files are untracked; only `.env.example` files are committed.

Not possible from the repo, owner actions:
- [ ] Turn on private vulnerability reporting (Settings → Code security).
- [ ] Confirm the Actions secrets and Railway, Fly and Supabase keys are scoped to what they need and rotate any a past leak could have touched.
- [ ] A separate test environment (own LiveKit project, Supabase project and sandbox account) for participants, so the hackathon never touches production data.
- [ ] Row-level security review of the Supabase tables (`instances`, `agent_sessions`, `always_allow_paths`) by someone other than their author.

## Decisions

**Cash or credits.** Cash prizes need payment handling and tax forms; credits use the built-in ledger, which has no payment path yet. Recommended default: credits for the first run (a funded pool paid as project credits, with cash only through a merchant-of-record provider once the webhook exists), pool of 100 US dollars as in the issue. This spends money, so it is the owner's call: reply `/agent <answer>` on #574.

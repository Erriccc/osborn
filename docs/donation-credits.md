# Donation credits (#570, #565, #576)

**Shape (owner decision, #562):** a donor pays money; it becomes credits on a project; credits pay for agent runs on that project. We never hold anyone's API key, and no subscription is pooled or routed (the Anthropic terms in #570 forbid that).

## Ledger (built)
`agent/src/credit-ledger.ts`: a log at `$OSBORN_HOME/credits/<project hash>.jsonl` (outside the project tree, so a cloned repo or a commit cannot ship or leak it; the agent's pre-approved Bash can still write it, and append-only is not enforced on the file yet, so a payment webhook must be its only writer before any balance is trusted), entries `donate | spend | refund | expire`, whole US cents. The balance is the fold of the log. A spend draws from the oldest donation first and records which, so every donation shows where it went (run, issue). Rules, all in `foldCredits` and tested: a spend never exceeds the balance; an optional per-issue cap; a payment `ref` credits once (a replayed webhook is refused); only unspent credit is refunded; an invalid line is reported and skipped. `GET /credits` returns the fold. Nothing writes the log yet.

## Payment provider (decision, not yet verified against live terms)
Choice: **a merchant-of-record checkout (Polar first; Stripe Checkout as the fallback)**, one-time payments, no stored balance on our side.
- Merchant of record means the partner owns tax, receipts and KYC; we do not hold donor funds (the Bountysource loss in #576).
- Polar targets open-source funding and offers one-time products with webhooks; Stripe is the safe default if Polar's terms or fees do not fit.
- Webhook (`order.paid` or the provider's equivalent) → verify signature → append `donate` with the provider's order id as `ref`.
- Refund: the provider refund and a `refund` entry for the unspent part only; spent credit is never refunded (#565 first version).
- Not verified: the provider's current fees, payout terms and whether credit that pays an upstream model provider counts as a resale. Check before the webhook is built; the ledger names no provider, so the choice stays open until then.

## Next
1. Webhook route that appends `donate` (needs the provider account and signing secret: owner action).
2. A run (task packet, #571) folds the log with its spend appended to check it before it starts (a refused spend shows in `errors`), and appends `spend` when done.
3. Frontend ledger view for donors and the project: built as Settings → Preferences "Donation credits" (`DonationCredits.tsx`): balance, set-aside by route, each donation's split, and "Set aside" (`POST /credits {donation, route|split, cents?}`; a set-aside is final, so the button confirms first, entries from `planAllocation`, refusals are the fold's own). No route writes `donate`; a sponsor's pledge screen waits for the webhook (1).

## Maintainer top-up (#567, built as a gate and ledger)
`agent/src/maintainer-optin.ts`: sponsor credit may pay for an upstream repo's own agent workflow runs only where its maintainers opted in. Log at `$OSBORN_HOME/maintainer/<project hash>.jsonl` (`optin|offer|decline|pause|resume|run_start|run_end|run_outcome`); `GET /maintainer-runs` returns the fold.
- **Consent:** opt-in is `.github/osborn-funding.json` (`{optIn:true, repo, maxRunCents, maxDayCents}`) on the repo's default branch, accepted by `makeOptin` only with a verified admin or maintainer (the caller looks up GitHub's permission) and a file that names its own repo. `mayAct` refuses issue, PR and run for any repo without a standing opt-in, or paused or declined; a decline holds even against a later opt-in line.
- **Contact:** one `offer` issue per repo, never after a decline or a second time.
- **Money:** a run reserves cents (escrow-like, inside the ledger, nothing is held with a third party), is bounded by the per-run cap, the per-day cap (UTC) and the unreserved balance; `spendEntry` turns the finished run into the credit log's `spend`. `sponsorView` gives each run's issue, spend, outcome and PR link.
- **Not built:** the writer of this log, the GitHub calls (opt-in file fetch, permission lookup, offer issue), the run launcher (needs #566's environment or a scoped credential in the maintainer's CI) and the sponsor UI.

# Issue flow

The issue is the ledger. State is a label; a claim is the label plus a comment, branch or PR (the GitHub Actions issue agent is the exception: see "Claim (issue agent)").

- States: `q:open` (the issue template sets it), `q:claimed`, `q:done` (PR merged, not yet verified), `q:delivered` (verified on the deployed build, issue closed).
- Source: every filer adds one of `src:muse`, `src:loop`, `src:osborn`, `src:founder` (the author field is always the founder's login, so it cannot tell sources apart). The issue template asks for it; Osborn's own filers (`frontend/src/lib/github-issue-mirror.ts`) do not add it yet.
- Claim: for the autopilot network, the `q:claimed` label plus an `auto/<n>-*` branch or an open PR naming the issue (it runs as Claude Code cloud sessions, which post no GitHub text (CLAUDE.md), so there is no claim comment; the sweep does not list it as expired while the branch or PR exists). Agents that post as the owner (local agents, and the hourly loop and Muse, a separate worker that posts through an owner-identity gateway, not a Claude Code session) use a claim comment `claim: <agent> <session> <expiry-iso>` (exactly three tokens after `claim:`, the shape `scripts/issue-sweep.ts` parses), refreshed every 4 hours; the sweep reads the latest one.
- Claim (issue agent): the GitHub Actions issue agent (`.github/issue-agent-prompt.md`, which owns its stop rule) claims with its `auto/<n>-*` branch or open PR only: no `q:claimed` label, no claim comment. The sweep's Unclaimed and Claimable lists check open PRs only, so a branch with no PR does not keep an issue out of them.
- Owner questions (issue agent): a run that asks the owner something adds `needs:founder` to the issue, a state marker that never starts a run; the owner's comment starting with `/agent` does, and the workflow clears the marker (workflow patch from #719, shipped as `docs/issue-agent-workflow.patch` until applied: it also allows `gh issue create`, `gh issue list` and `gh pr list`, turns off `show_full_output` (#656) and adds the user-report guard). `.github/issue-agent-prompt.md` owns the rest: reading all comments since the last run, the "Waiting on you" list, filing finds.
- Claim order: the main agent and local specialists claim first. The hourly loop and Muse claim only items `q:open` for over 24 hours, or `q:claimed` with an expired claim. The network hub claims immediately unless a live claim, branch or open PR exists.
- Parked and founder-decision issues are the JSON lists in `docs/issue-sweep-config.json` (`parked`, `founderDecision`); labels for them do not exist yet. They are left out of the sweep's action lists, as are issues labelled `follow-through` (notes, not work orders) in Unclaimed, Claimable and Stale.

## Sweep

`npx tsx scripts/issue-sweep.ts [--json]` (needs the `gh` CLI, logged in or with `GH_TOKEN`; `GITHUB_REPO` overrides `Erriccc/osborn`, as for the report mirror) prints a report: age buckets, unlabelled, unclaimed, stale 7d+, open issues a merged PR mentions anywhere in its title or body (close candidates: any `#N` counts, not only closing keywords, so check each before closing), likely duplicates (similar titles), expired claims. It is report-only: it never labels, comments or closes. A daily schedule and the labels themselves are follow-ups.

## Transcript sweep (#452)

`npx tsx scripts/transcript-sweep.ts [--json] [--days 14]` reads the items this machine could file from its session loop ledgers (open, unfiled, foreground; no inferred points or delegated-work rows) and, per project folder, checks the default branch's `git log` (local `origin/HEAD` or `origin/main`, not fetched; `gh` lists stop at 200) since the item and `gh` merged PR and completed-issue titles (by merge or close time) for evidence: `done` (3+ shared terms with a later row, or all of a two-term item), `partly` (2, or the one term of a one-term item), else `not done`. One summary per repo (`owner/name` of the folder's github.com origin, else the folder name); item text goes through the follow-through scrubber (secrets, emails and file paths masked). Report-only: it files, labels, comments and closes nothing, and does not read raw JSONL transcripts or the recall store yet. Pain-point grouping (#379) and a schedule are follow-ups.

## Not enforced yet

- Of the `q:*` and `src:*` labels only `q:claimed` exists in the repo; the sweep reads `q:claimed` only.
- A network claim by branch has no expiry of its own: the sweep ignores branches whose PR is closed or merged, but a branch pushed with no PR holds its issue until the branch is deleted.
- The 24-hour window (hourly loop and Muse only) is a process rule. The sweep only lists "claimable by the hourly loop and Muse": open issues with no `q:claimed` label and no open PR, created over 24 hours ago.
- Unclaimed means no `q:claimed` label and no OPEN PR mentioning the issue (a merged PR that mentioned it is not a claim: it shows under close candidates instead). Comment counts are not a claim signal.
- A claim with an expiry that is not a full ISO time with `Z` or an offset counts as expired ("bad expiry").
- Duplicates are pairs sharing at least 2 title terms with Jaccard similarity of 0.5 or more.
- No scheduled workflow runs the sweep: workflow files cannot be pushed from the cloud session that built it.
- `--slurp` needs `gh` 2.48 or newer.

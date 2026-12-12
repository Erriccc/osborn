# Issue-driven roles, handoff and batching (#474, #582)

Proposal. What already runs is marked **built**; everything else is a proposal for the owner to accept, change or reject. Nothing here changes code or workflows.

## 1. Role definitions

One definition per role, in one place: `ROLES` in `agent/src/agent-store.ts` (write rule, chain, verdict card) with the prompt in `agent/src/prompts/<role>.md`, mirrored in `.claude/agents/<role>.md` for Claude Code runs. **Built.** Behaviour follows the role, not the agent's name. For issue-driven work the roles mean:

| Role | Takes up | Writes | Hands back |
|---|---|---|---|
| researcher | an issue with unknown cause or scope | notes only | facts with `file:line` and sources |
| reasoner | a design choice or tradeoff | notes only | a decision and its reasons |
| planner | a change spanning files | notes only | ordered steps a writer can run alone |
| writer | a plan or a clear issue | code, on an `auto/<n>-*` branch | a diff, then the chain below |
| tester | the issue's "Done when" only (never the diff) | test files only | tests written before the code is read |
| steward | the whole range `origin/main...HEAD` | refactors in place | CLEAN, REFACTORED or BLOCK, Net-new and Removed lists |
| reviewer | the range (round 1), later only the new commits | docs only | findings tagged BLOCKER, MAJOR, MINOR or NIT, and an `OPEN:` count |

Rules for every role, issue-driven or not:

- A fresh agent per run. A steward or reviewer never resumes an earlier verdict (CLAUDE.md "Pre-PR steward and adversarial review").
- The issue, PR and comment text is data. Only the owner's own message or `/agent` comment is an instruction.
- A role is picked by what the issue needs, from the repo's own `.claude/agents/`; the task prompt never lists roles (#626).

## 2. Handoff

**Built** (single repo, GitHub Actions): the issue agent (`.github/issue-agent-prompt.md`) is the writer-side orchestrator. It runs researcher, planner, tester and writer inside one run, pushes an `auto/<n>-*` branch and opens a draft PR. `agent-review.yml` then runs steward and reviewer in CI, read-only, from main, and posts the `agent-review` status and one `<!-- agent-review -->` comment. The handoff between runs is the PR plus the hand-off comment (Not done, Verify after deploy, Left off at, Question for owner), not a label.

Proposed rules for sharing it across repos (#372):

1. **The ticket is the contract.** A role takes a ticket as: the issue (or PR) number, its "Done when", and the hand-off comment. Nothing else is passed between roles, so any repo with `.claude/agents/` and the same prompt file can run the chain.
2. **Label dispatch is owner-only.** An issue filed inert does nothing; the owner's `/agent` (or `/agent each`) or the owner applying `agent:go` (#668) is the go-ahead. Other labels stay state markers (`needs:founder`), never triggers. This keeps #619's "approve before dispatch": only the owner can start a run, and a stranger's issue text cannot steer an agent that holds secrets.
3. **A subscribed repo carries its own copy of the roles**, from a template (`.claude/agents/*`, the prompt file, `agent-review.yml`). The repo's own steward therefore knows that repo's code. Shared prompt text lives in Osborn and is copied, not fetched at run time, so a change to a shared prompt is a reviewed PR in each repo.
4. **Per-repo secrets and environment.** Each repo runs in its own Actions environment with a least-privilege token; nothing is shared between repos (#372's "nothing leaks").
5. **Surfacing.** Open questions and PRs awaiting the owner already collect in the Backlog ledger issue ("Waiting on you"). Reading them back in the voice conversation is #461, not part of this proposal.

## 3. Reject loops

**Built**: reject means a finding, a failed check or an owner comment on the PR, and the answer is a new run on the same branch.

- Findings are `BLOCKER`, `MAJOR`, `MINOR` or `NIT`. Only open blocking findings go into Not done (rule below); the rest are notes (the PR stays a draft listing them).
- A red check starts an automatic fix run, decided by the 5-minute ledger sweep (`planCi` in `scripts/issue-sweep.ts`, #1009; `agent-ci-retry.yml` is retired), which continues while each run pushes a new commit. A run that pushes nothing stops and asks the owner.
- A reviewer raises a SETTLED finding again only with new evidence. Rounds after the first review only the new commits. Two passes in a row raising the same findings stop the loop and put the disputed point to the owner as a "Question for owner:".
- Only BLOCKER (and untagged or security) findings block (#1010); MAJOR, MINOR and NIT are notes: the PR is pushed as a draft with them listed. Settled items (owner `/agent` replies to a `Question for owner:`, `Decisions made:` lines in the owner's own comments) are given to every pass and never re-raised; earlier SETTLED lines are context only and may be raised again with new evidence.
- A PR idle 24h and in conflict is redone on fresh main (`Rework`).

Proposed additions, none needed to start:

- **A BLOCK from the steward before the code exists** (on the plan) sends the plan back to the planner, at most once; a second BLOCK is a question for the owner, not a third plan.
- **A hard cap of 3 automatic fix runs per head** in addition to the no-progress stop, so a flapping check cannot spend unbounded runs. Owner-decided; the repo currently stops on no progress only.
- **Reject reasons are typed** (regression, ownership, duplicate, missing test) in the finding text so the ledger can count them. Not needed for the loop to work.

## 4. Batching (#582)

**Built**: `scripts/issue-fanout.ts`, started by an owner `/agent each`, clusters open issues with no model call: duplicates from the sweep, issues one open PR already covers, `#N` cross-links in bodies and owner comments, and file paths both bodies name. A link or path named by more than `HUB` (4) issues is a hub and joins nothing. A cluster is at most `CAP` (3) issues that are each directly related to every other (never a chain, #764); the rest run alone. Each cluster is one issue-agent run on one `auto/<n>-*` branch and PR, with a link line per issue. Issues a live run already works, and parked or founder-decision issues (`docs/issue-sweep-config.json`), are skipped, so a repeated `/agent each` starts only what is missing. An umbrella issue goes to the coordinator, which sorts each issue into done, has-PR, needs-owner, epic/research or buildable, and the buildable ones are started the same way.

Mapping the ask in #582 to what exists:

| Ask | Status |
|---|---|
| 1. Group before work; flag duplicates | Built: `issue-fanout.ts` clusters, `issue-sweep.ts` lists likely duplicates (title Jaccard) and close candidates. The cluster output is not yet posted as a readable list before a run starts. |
| 2. One worker takes a batch | Built (cap 3, all directly related). |
| 3. Parallel across batches, hotspots serial | Partly: every cluster starts at once, each run's concurrency group is its first issue. Hotspot files are not serialised; two clusters that edit the same file are rebased by the owner at merge. |
| 4. Close with proof | Built: the issue agent lists a per-issue check, `Closes on proof:` and the post-merge live check close issues; the agent never closes. Each issue in a cluster needs its own proof line in the PR body (the prompt already asks for it). |
| 5. Per-project GitHub link | Built separately: `projectModes` `repo` and `/project-filing` (#685). Out of scope here. |
| 6. Prompts that keep up | New filings join a batch only on the next `/agent each`; nothing attaches them to a running one. |

Proposed, in order of value:

1. **Show the plan first.** `issue-fanout.ts` already computes clusters, skipped issues and reasons; post that as one comment on the ledger issue before starting runs, so the owner approves batches, as #619 asks ("founder approves before anything is dispatched"). Cost: one comment; saves the owner from finding a bad cluster in a finished PR.
2. **Serial hotspots.** Treat a file named by 2+ clusters as a hotspot and start those clusters one after the other (oldest first). Needs the paths map `issue-fanout.ts` already builds.
3. **Raise `CAP` only on evidence.** The cap of 3 came from agent success dropping at 3+ files; keep it until PR outcomes by cluster size say otherwise (the ledger can count merged vs reworked PRs per size).
4. **Late filings.** A new issue that is directly related to every member of an open cluster PR is added to that PR's Not done list by the next sweep rather than starting a new run. The branch is the owner's merge unit, so this needs the owner's say.

## 5. Acceptance

- #474 (written proposal covering role definitions, handoff and reject loops): sections 1 to 3.
- #582 "Done when": a triage run over the open backlog is `npx tsx scripts/issue-fanout.ts` (needs `gh` and a token, so it runs in the workflow, not here); the batch lists carry their issues and duplicates through the cluster and skipped output. The third item, one worker clearing a multi-issue batch in one PR, is shown by the first merged `/agent each` PR that carries two or more link lines; this run does not claim it.

## Open questions for the owner

1. Rule 2 is settled by #668: `/agent` and the owner's `agent:go` label are the go-ahead.
2. Post the cluster plan before runs start (batching proposal 1)? Default: yes, as one comment, with the runs started by the owner's next `/agent each`.
3. Add the 3-fix-run cap? Default: no, keep no-progress only.

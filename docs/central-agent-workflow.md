# One central agent workflow for every installed repo (#948)

Status: design chosen; receiver and workflow built as a prototype. Not yet run on jappa-labs (needs the App webhook switched on and the workflow applied; see "To switch on").

## Why a per-repo file exists today

GitHub starts Actions only from a workflow file inside the repo that got the event. The Claude GitHub App works that way: it is installed once (org-wide if you like), but `/install-github-app` or the manual route still copies a workflow file and a secret into each repository ([Claude Code GitHub Actions](https://code.claude.com/docs/en/github-actions), [setup](https://raw.githubusercontent.com/anthropics/claude-code-action/main/docs/setup.md)). Copilot's coding agent is started from GitHub's own side; the repo holds only an optional `.github/workflows/copilot-setup-steps.yml` for environment setup, and the agent runs behind a built-in firewall ([environment](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/customize-the-agent-environment), [firewall](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/customize-the-agent-firewall)). A third party cannot start Actions from GitHub's side, so the closest equivalent is: App webhook, then a dispatch into one repo we own. (Not found in the docs searched: how either product interacts with branch protection.)

## Chosen path (the issue's design, with changes)

```
target repo --issues / issue_comment--> App webhook
  -> frontend POST /api/github/webhook   (signature, owner rules: decideDispatch)
  -> repository_dispatch `external-agent` on Erriccc/osborn   {repo, number, is_pr, trigger, comment_id}
  -> central-agent.yml
       guard job: owner allowlist, PR-required rule or owner opt-in
       agent job: checkout the target with a token for that one repo, run the agent
```

Code: `frontend/src/lib/github-agent-dispatch.ts` (rules, dispatch; the token mint is `mintInstallationToken` in `github-app-token.ts`), `frontend/src/app/api/github/webhook/route.ts`, test `frontend/tests/github-agent-dispatch.test.ts`. The workflow is `.github/workflow-proposals/central-agent.yml` (the agent cannot push workflows: `/apply-workflows`).

Decisions and why:

- **`repository_dispatch`, not `workflow_dispatch`.** Free-form `client_payload`, only `contents: write` on the central repo ([peter-evans/repository-dispatch](https://github.com/peter-evans/repository-dispatch); one community report says contents write was not enough for an org repo, so verify on first use). It runs only from the default branch's workflow file, so a target repo can never change what runs.
- **The App sends the dispatch** (token minted for the central repo alone), so the workflow's `sender` check is the gate the existing loop already uses. The workflow's `sender` check admits only the App, and the guard still re-checks owner and branch protection.
- **No issue text in the payload.** Only repo, number, comment id; the agent reads the issue itself with the target-scoped token, so untrusted text never enters a workflow expression.
- **Trigger rules unchanged:** owner-opened issue or owner `/agent` comment; never labels; no bots; `user-report` issues skipped.
- **Owner list** `OSBORN_AGENT_OWNERS` (receiver, default `Erriccc`) and `CENTRAL_AGENT_OWNER` (workflow) must agree.

## Security model

| Question | Answer |
| --- | --- |
| Token scope per run | The agent job's App token is minted with `repositories: <the one target repo>` and contents/issues/pull-requests write only ([installation tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app): `repositories` narrows access; 1 h expiry). The guard's token is metadata + administration + pull-requests read on that repo. The receiver's token is `contents: write` on the central repo, for one call. |
| Secrets the central repo holds | `LOOP_APP_PRIVATE_KEY` (+ `LOOP_APP_CLIENT_ID` variable) and `CLAUDE_CODE_OAUTH_TOKEN`. The webhook secret and App id/key for the receiver live on the frontend host only. |
| Malicious issue in repo A reaching repo B | Only an owner-authored issue or `/agent` comment starts a run (receiver, then guard), the run's GitHub token cannot name another repo, and runs are separate jobs with their own concurrency group, no shared cache and `persist-credentials: false` on the checkouts (the agent job then puts its repo-scoped token in the target checkout's `origin` URL for the push, so that token is readable in that job's `target/.git/config` until the 1 h expiry). |
| Residual risk | `CLAUDE_CODE_OAUTH_TOKEN` sits in the agent job's environment and is not repo-scoped; hostile file content the agent reads could try to exfiltrate it. Today's per-repo files have the same exposure; the limits here are the owner-only trigger and owner-owned repos only. The central plugin is used (`--plugin-dir central/...`), but project settings and hooks in `target/` may still load: verify on the first run. A narrower per-run model credential is the real fix; not built. |
| Ruleset / protection | The guard refuses a repo whose default branch has no `pull_request` rule (`GET /repos/{r}/rules/branches/{b}` for rulesets, else `GET /repos/{r}/branches/{b}/protection` for classic protection, which needs `administration: read`) unless the owner lists it in `CENTRAL_AGENT_ALLOW_UNPROTECTED`. Private repos on the free plan cannot have rulesets, so they are refused by default. |

## Not built

- **Ruleset on install** (`installation` events, `POST /repos/{r}/rulesets`: PR required, no force push, owner bypass): needs the App to hold `administration: write`, a permission increase only the owner can approve. The read-only guard that refuses is built.
- Fork-PR refusal is built (the guard compares the PR's head repo with the target); not built: the CI-retry / continue / wrap-up loop for target repos, a prompt variant without osborn-specific steps.
- A real run on jappa-labs: needs the App webhook, secrets and the applied workflow.

## To switch on (owner)

1. App settings: webhook URL `https://www.voice-native.com/api/github/webhook` and secret (already set by `frontend/scripts/set-github-webhook.ts`, #993), subscribe to Issues and Issue comment; permissions Issues, Pull requests, Contents write, Administration read, Metadata read.
2. Frontend env: `GITHUB_WEBHOOK_SECRET` (the one App webhook secret; the same delivery also pings live calls, #993), `LOOP_APP_CLIENT_ID`, `LOOP_APP_PRIVATE_KEY` (the same App key the website already uses); optional `OSBORN_AGENT_OWNERS`.
3. Repo variables here: `CENTRAL_AGENT_OWNER` (`Erriccc`), optional `CENTRAL_AGENT_ALLOW_UNPROTECTED`.
4. Comment `/apply-workflows` on the PR.
5. Remove `osborn-worker.yml` from jappa-labs, open an issue there and watch the run.

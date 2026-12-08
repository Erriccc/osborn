#!/usr/bin/env python3
"""PreToolUse gate: no branch is pushed until the steward has signed off on the
commit being pushed (so updating an open PR needs it too), and no pull request
is opened until the steward
(.claude/agents/steward.md) and the adversarial pre-PR review
(.claude/agents/pre-pr-reviewer.md) have both run on the exact commit being
proposed. Record a finished review with:
    .claude/hooks/record-review.sh pre-pr-reviewed
or, when the fix rounds ran out with findings still open, with
    .claude/hooks/record-review.sh pre-pr-findings-open
which allows only a draft PR in one exact `gh pr create --draft` shape and refuses
`gh pr ready` until the review is clean. A comment edit through `gh api` is allowed
only for the id recorded with `.claude/hooks/record-review.sh comment-id <id>`.
Fails open on anything unexpected, so a broken gate never blocks real work."""
import json, os, re, subprocess, sys

def deny(reason):
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}))
    sys.exit(0)

try:
    p = json.load(sys.stdin)
except Exception:
    sys.exit(0)
tool, inp = p.get("tool_name", ""), p.get("tool_input") or {}
cmd = str(inp.get("command", ""))
PROJECT = os.environ.get("CLAUDE_PROJECT_DIR", ".")
def git(*a, cwd=PROJECT):
    return subprocess.run(["git", *a], capture_output=True, text=True, cwd=cwd).stdout.strip()
def marker(name):
    path = os.path.join(git("rev-parse", "--absolute-git-dir"), name)
    return open(path).read().strip() if os.path.exists(path) else ""
RUNS = r"(^|[;&|(]\s*|\n\s*)"  # only when the command RUNS it, not when the text appears in it
# The one `gh pr create` shape allowed with findings open: a draft and nothing that could undo it.
DRAFT_PR = r"""gh pr create --draft --title ("[^"$`\\\n]*"|'[^'\n]*'|[\w.-]+) --body-file scratch/[\w.-]+( --base [\w./-]+)?"""
def ci_gate():
    """The issue agent in GitHub Actions on its branch (auto/*, or the PR branch an owner /agent started it on, which
    issue-agent.yml passes as OSBORN_AGENT_BRANCH) records no review: agent-review.yml reviews each pushed head from
    main and posts the `agent-review` status. Pushes pass (.githooks/pre-push skips only those refs there),
    PRs open only as drafts, and `gh pr ready <n>` only once that status is green on the PR's current head."""
    if tool == "push":
        sys.exit(0)
    if tool != "ready":
        if draft:
            sys.exit(0)
        deny("Open the PR as a draft, exactly `gh pr create --draft --title \"<title>\" --body-file scratch/<file>` "
             "(optionally ` --base <branch>`), as its own command. agent-review.yml reviews it in CI.")
    m = re.fullmatch(r"gh pr ready (\d+)", cmd.strip())
    if not m:
        deny("Mark a PR ready only as `gh pr ready <number>`, as its own command.")
    def gh(*a):
        return subprocess.run(["gh", *a], capture_output=True, text=True, timeout=30).stdout.strip()
    try:
        head = gh("pr", "view", m.group(1), "--json", "headRefOid", "--jq", ".headRefOid")
        state = gh("api", f"repos/{os.environ.get('GITHUB_REPOSITORY', '')}/commits/{head}/status", "--jq",
                   '[.statuses[] | select(.context == "agent-review") | .state + " " + .description][0] // ""') if re.fullmatch(r"[0-9a-f]{40}", head) else ""
    except Exception:
        state = ""
    if state.endswith("minor finding(s)"):  # agent-review.yml: MINOR-only passes, but the PR stays a draft listing them
        deny(f"Refused: PR #{m.group(1)} has only MINOR agent-review findings open; it stays a draft listing them.")
    state = state.split(" ")[0]
    if state != "success":
        deny(f"Refused: the agent-review check is not green on PR #{m.group(1)}'s head ({state or 'not found'}). "
             "Do not wait for it: fix its findings if any, push and hand off; the PR stays a draft until then, and a "
             "wrap-up run marks it ready once every check is green.")
    sys.exit(0)
CI = os.environ.get("GITHUB_ACTIONS") == "true"
if not CI and tool == "Bash" and re.search(r"\bGITHUB_ACTIONS\s*=", cmd):
    deny("Refused: GITHUB_ACTIONS is set only by GitHub Actions (.githooks/pre-push trusts it for auto/* pushes).")
if tool == "Bash" and re.search(r"\bOSBORN_AGENT_BRANCH\s*=", cmd):
    deny("Refused: OSBORN_AGENT_BRANCH is set only by issue-agent.yml (.githooks/pre-push trusts it).")
if tool == "Bash" and re.search(r"\bOSBORN_AGENT_ISSUE\s*=", cmd):
    deny("Refused: OSBORN_AGENT_ISSUE is set only by issue-agent.yml (.githooks/pre-push trusts it).")
AGENT_BRANCH = os.environ.get("OSBORN_AGENT_BRANCH", "")
AGENT_ISSUE = os.environ.get("OSBORN_AGENT_ISSUE", "")
def own_auto_branch(h):
    """auto/<n>-* for THIS run's issue (issue-agent.yml's OSBORN_AGENT_ISSUE); any auto/* only while the workflow does not pass it yet."""
    return h.startswith(f"auto/{AGENT_ISSUE}-") if AGENT_ISSUE.isdigit() else h.startswith("auto/")
# In CI the agent may not rewrite the guards it runs under (#1033): hooks come from the default branch (.claude/hooks/ci-hooks.sh).
PROTECTED = re.compile(r"(^|/)(\.git|\.githooks|\.claude)(/|$)")
WRITE_VERB = r"(>|\bsed\s+(-\S+\s+)*-i|\btee\b|\b(cp|mv|rm|ln|chmod|install|truncate|dd|patch|python3?|node|perl|ruby)\b|\bgit\s+(-\S+\s+)*(config|checkout|restore|reset|apply|update-ref)\b)"
def ci_guard_files():
    if tool in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
        raw = str(inp.get("file_path") or inp.get("notebook_path") or "")
        path = os.path.realpath(os.path.join(PROJECT, raw))
        rel = os.path.relpath(path, os.path.realpath(PROJECT))
        if raw and PROTECTED.search(rel.replace(os.sep, "/")):
            deny(f"Refused in CI: {rel} is a guard file (.git, .githooks, .claude); the hooks run from the default branch and a change to them goes through the owner (#1033).")
    elif tool == "Bash":
        if re.search(r"core\.hooksPath|--no-verify|GIT_CONFIG|GIT_DIR\s*=", cmd):
            deny("Refused in CI: do not change or skip git hooks (core.hooksPath, --no-verify, GIT_CONFIG*); they run from the default branch (#1033).")
        if re.search(r"(^|[\s\"'=/])\.?/?(\.git|\.githooks|\.claude/(hooks|settings))(/|\b)", cmd) and re.search(WRITE_VERB, cmd) \
                and not re.fullmatch(r"\.claude/hooks/record-review\.sh [\w-]+( \d+)?", cmd.strip()) and not re.match(r"\s*(git\s+(-\S+\s+)*(log|show|diff|status|blame|rev-parse|grep|ls-files)|grep|rg|cat|ls|head|tail|sed -n)\b", cmd):
            deny("Refused in CI: a command that writes under .git, .githooks or .claude/hooks (#1033). Read with the Read or Grep tool; change a guard only through the owner.")
if CI:
    ci_guard_files()
if tool == "mcp__github__create_pull_request":
    ref, draft = str(inp.get("head") or "HEAD").split(":")[-1], inp.get("draft") is True
elif tool == "Bash" and re.search(RUNS + r"gh\s+pr\s+create\b", cmd):
    ref = "HEAD"
    draft = bool(re.fullmatch(DRAFT_PR, cmd.strip()))
elif tool == "Bash" and re.search(RUNS + r"gh\s+pr\s+ready\b", cmd) \
        and not re.fullmatch(r"gh pr ready --undo \d+", cmd.strip()):
    tool, ref = "ready", "HEAD"  # marking a PR ready needs the clean pre-PR review, like opening a non-draft one
elif tool == "Bash" and re.search(RUNS + r"git\s+(-\S+\s+)*push\b", cmd) \
        and not re.search(r"\s(--delete|-d)\b|\s:\S", cmd):
    # a branch delete ships no commit: not gated
    tool, ref = "push", "HEAD"  # a push updates the branch (and any open PR on it): steward sign-off here; .githooks/pre-push also wants the pre-PR review on auto/*
elif tool == "Bash" and re.search(r"gh\s+api\s+(-X|--method)[\s=]*PATCH\b.*/issues/comments/", cmd):
    # issue-agent.yml allows this by pattern; only the exact shape passes, so no second --method or file rides on it,
    # and only for the comment this run posted (record-review.sh comment-id), never someone else's
    m = re.fullmatch(r"gh api --method PATCH repos/[\w.-]+/[\w.-]+/issues/comments/(\d+) -F body=@scratch/[\w.-]+", cmd.strip())
    if not m:
        deny("Edit a comment only as `gh api --method PATCH repos/<repo>/issues/comments/<id> -F body=@scratch/<file>`, as its own command.")
    own = marker("osborn-comment-id")
    if not own:
        deny("Refused: no comment id recorded for this run. After posting your first comment, run "
             "`.claude/hooks/record-review.sh comment-id <id>` with the id from its URL, then edit that comment.")
    if m.group(1) != own:
        deny(f"Refused: you may edit only this run's own comment ({own}), not comment {m.group(1)}.")
    sys.exit(0)
else:
    sys.exit(0)
# The PR body is the decision record: every template section filled, the steward's verdict included.
# Checked for a PR opened with the GitHub tool and for `gh pr create --body-file <file>` (read from disk); a `--body` text is not inspected.
body = str(inp.get("body") or "")
if tool == "Bash":
    bf = re.search(r"--body-file[\s=]+(\S+)", cmd)
    try:
        body = open(os.path.join(PROJECT, bf.group(1).strip("\"'"))).read() if bf else ""
    except Exception:
        body = ""  # unreadable: fail open
    bodycheck = bool(bf and body)
else:
    bodycheck = tool == "mcp__github__create_pull_request"
if bodycheck:
    sections = re.findall(r"^## (.+?)\s*$\n(.*?)(?=^## |\Z)", body, re.M | re.S)  # every occurrence, not last-wins
    def empty(name):  # "## Tested (manual)", "## Why?" or "## net-new" still count as the section; "## Testedfoo" does not
        texts = [v for k, v in sections if re.match(re.escape(name) + r"(?!\w)", k.strip(), re.I)]
        # A comment with no closing --> hides the rest of the section when rendered; a non-breaking space or <br> renders blank.
        return not any(re.sub(r"<!--.*?(?:-->|\Z)|&nbsp;|&#160;|&#x[aA]0;|<br\s*/?>", "", t, flags=re.S | re.I).strip() for t in texts)
    tpl = os.path.join(git("rev-parse", "--show-toplevel"), ".github", "pull_request_template.md")
    headings = re.findall(r"^## (.+?)\s*$", open(tpl).read(), re.M) if os.path.exists(tpl) else []
    missing = [h for h in headings if empty(h)]
    if missing:
        deny("Fill every PR template section (.github/pull_request_template.md) — empty or missing: " + ", ".join(missing) +
             ". Net-new and Removed come from the steward's lists; Steward is its verdict line; History is its HISTORY lines; User time is its USER TIME line. "
             "(Not inspected: a `gh pr create --body` text.)")
if CI and (own_auto_branch(h := git("rev-parse", "--abbrev-ref", "HEAD")) or (AGENT_BRANCH and h == AGENT_BRANCH)):
    ci_gate()

if tool == "push":
    # Which repo does it push? The agent's own command parser (steward-gate.ts gitActions)
    # follows `cd`, `git -C` and subshells. Only a push from this repo is gated; if the
    # parser cannot run, the push is treated as this repo's.
    try:
        out = subprocess.run(
            [os.path.join(PROJECT, "agent", "node_modules", ".bin", "tsx"), "-e",
             "import('./agent/src/steward-gate.ts').then(m => console.log(JSON.stringify(m.gitActions(process.env.GATE_CMD, process.cwd()))))"],
            capture_output=True, text=True, timeout=30, cwd=PROJECT, env={**os.environ, "GATE_CMD": cmd})
        dirs = [h["dir"] for h in json.loads(out.stdout) if h.get("action") == "push"]
    except Exception:
        dirs = [PROJECT]
    top = git("rev-parse", "--show-toplevel")
    if not any(git("rev-parse", "--show-toplevel", cwd=d) == top for d in dirs if os.path.isdir(d)):
        sys.exit(0)

sha = git("rev-parse", ref) or git("rev-parse", f"origin/{ref}")
if not sha:
    sys.exit(0)
reviewed = marker("pre-pr-reviewed")
if marker("steward-reviewed") != sha:
    if tool == "push":
        deny(f"Steward sign-off required before pushing {sha[:8]} (CLAUDE.md). Run the steward agent on origin/main...{sha[:8]}; "
             f"on CLEAN it runs `.claude/hooks/record-review.sh steward-reviewed`. Commit first, then push in a separate command.")
    deny(f"Steward sign-off required (CLAUDE.md). Run the steward agent (.claude/agents/steward.md) on "
         f"origin/main...{sha[:8]} first; on CLEAN it runs `.claude/hooks/record-review.sh steward-reviewed`. "
         f"Put its NET-NEW and REMOVED lists in the PR description.")
if reviewed != sha and tool != "push":
    if tool == "ready":
        deny(f"No clean pre-PR review for {sha[:8]}: the PR stays a draft until the pre-pr-reviewer's findings are fixed "
             f"and `.claude/hooks/record-review.sh pre-pr-reviewed` is recorded for this commit.")
    if draft and marker("pre-pr-findings-open") == sha:
        sys.exit(0)  # fix rounds ran out: a draft PR with the open findings listed under Not done
    deny(f"Pre-PR review required (CLAUDE.md). Run the pre-pr-reviewer agent (.claude/agents/pre-pr-reviewer.md) "
         f"on origin/main...{sha[:8]}, fix or answer its findings, then record it: "
         f".claude/hooks/record-review.sh pre-pr-reviewed (with {ref} checked out) and retry. "
         f"If the fix rounds ran out, record pre-pr-findings-open instead and open the PR as a draft, exactly as "
         f"`gh pr create --draft --title \"<title>\" --body-file scratch/<file>` (optionally ` --base <branch>`), as its own command.")
sys.exit(0)

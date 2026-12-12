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
import json, os, re, shlex, subprocess, sys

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
# In GitHub Actions any Bash command that could push, or could change what git runs, counts as a push, so ci_gate holds
# it to the one allowed shape: one that says push, send-pack or git-push anywhere, builds a git call at run time ($, `
# or \ with git), or sets config that can alias, re-point or unhook git. A command that only mentions push is refused
# too (commit with -F <file>). .githooks/pre-push is the git-level backstop for what text cannot show.
CI_PUSHY = re.compile(r"push|send-pack|GIT_CONFIG|GIT_EXEC_PATH|\bHOME=|include\.path|includeIf|core\.hooksPath|config-env"
                      r"|\bgit\s+(?:-\S*\s+)*\S*[$`\\]", re.I | re.S)  # $ ` \ only where git's subcommand sits
def runs_push(c):
    return bool(CI_PUSHY.search(c)) or any(git("config", "--get", f"alias.{w}") for w in re.findall(r"\bgit\s+(?:-\S+\s+)*([\w-]+)", c))
# The one `gh pr create` shape allowed with findings open: a draft and nothing that could undo it.
DRAFT_PR = r"""gh pr create --draft --title ("[^"$`\\\n]*"|'[^'\n]*'|[\w.-]+) --body-file scratch/[\w.-]+( --base [\w./-]+)?"""
def ci_gate():
    """The issue agent in GitHub Actions on its branch (auto/*, or the PR branch an owner /agent started it on, which
    issue-agent.yml passes as OSBORN_AGENT_BRANCH) records no review: agent-review.yml reviews each pushed head from
    main and posts the `agent-review` status. A push passes only as `git push [-u] origin HEAD[:<own branch>]`, own
    being this run's auto/<issue>-* or OSBORN_AGENT_BRANCH (.githooks/pre-push skips only those refs there): no
    force, --no-verify, delete or second refspec, in normal and Flash fallback runs alike. PRs open only as drafts,
    and `gh pr ready <n>` only once that status is green on the PR's current head."""
    if tool == "push":
        here = git("rev-parse", "--abbrev-ref", "HEAD")
        issue = run_issue(here)
        def own(b):
            b = b[len("refs/heads/"):] if b.startswith("refs/heads/") else b
            return bool(b) and bool((issue and re.fullmatch(rf"auto/{issue}-[A-Za-z0-9._/-]+", b)) or b == AGENT_BRANCH)
        shape = f"`git push origin HEAD` or `git push origin HEAD:{AGENT_BRANCH or here}`, as its own command"
        refuse = (f"Refused in GitHub Actions: push only as {shape}. Any command that says push (or sets git config, HOME or "
                  "builds a git call with $, ` or \\ in its subcommand) counts as one: put such text in a file (`git commit -F <file>`, `--body-file`); "
                  "to search for text use the Grep tool, not a shell command that says push.")
        if re.search(r"[;&|<>`$()\n\\]", cmd):
            deny(refuse)
        try:
            words = shlex.split(cmd.strip())
        except ValueError:
            deny(refuse)
        if words[:2] != ["git", "push"]:
            deny(refuse)
        opts = [a for a in words[2:] if a.startswith("-")]
        refs = [a for a in words[2:] if not a.startswith("-")]
        if any(a in ("--force", "--force-if-includes") or a.startswith(("--force-with-lease", "--force=")) or
               re.fullmatch(r"-[A-Za-z]*f[A-Za-z]*", a) for a in opts) or any(r.startswith("+") or ":+" in r for r in refs[1:]):
            deny("Refused in GitHub Actions: no force push (-f, --force, --force-with-lease, +refspec). "
                 f"Merge the remote branch in, then push as {shape}.")
        if "--no-verify" in opts:
            deny(f"Refused in GitHub Actions: no --no-verify; .githooks/pre-push runs on every push. Push as {shape}.")
        if any(a in ("--delete", "--prune", "--mirror") or re.fullmatch(r"-[A-Za-z]*d[A-Za-z]*", a) for a in opts) \
                or any(r.startswith(":") for r in refs[1:]):
            deny(f"Refused in GitHub Actions: no branch delete (--delete, :branch). Push only as {shape}.")
        if len(refs) > 2 or any(a in ("--all", "--branches", "--tags") for a in opts):
            deny(f"Refused in GitHub Actions: one refspec per push, to your own branch only. Push as {shape}.")
        if any(a not in ("-u", "--set-upstream") for a in opts) or len(refs) != 2 or refs[0] != "origin":
            deny(refuse)
        target = refs[1]
        if not ((target == "HEAD" and own(here)) or (target.startswith("HEAD:") and own(target[len("HEAD:"):]))):
            deny(f"Refused in GitHub Actions: `{target}` is not this run's own branch "
                 f"(auto/<issue>-* of this issue, or OSBORN_AGENT_BRANCH). Push only as {shape}.")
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
    if state.endswith(("minor finding(s)", "non-blocking finding(s)")):  # scripts/agent-review.py: notes pass, but the PR stays a draft listing them
        deny(f"Refused: PR #{m.group(1)} has only non-blocking agent-review findings open; it stays a draft listing them.")
    state = state.split(" ")[0]
    if state != "success":
        deny(f"Refused: the agent-review check is not green on PR #{m.group(1)}'s head ({state or 'not found'}). "
             "Do not wait for it: fix its findings if any, push and hand off; the PR stays a draft until then, and a "
             "wrap-up run marks it ready once every check is green.")
    sys.exit(0)
CI = os.environ.get("GITHUB_ACTIONS") == "true"
# agent-review.yml is read-only (contents: read, Bash only git diff/log/show/blame), and its steward reads history of
# files and symbols that say push (pushover.ts, .githooks/pre-push), so the CI text guard skips that one job.
CI_TEXT = CI and "/.github/workflows/agent-review.yml@" not in os.environ.get("GITHUB_WORKFLOW_REF", "")
if not CI and tool == "Bash" and re.search(r"\bGITHUB_ACTIONS\s*=", cmd):
    deny("Refused: GITHUB_ACTIONS is set only by GitHub Actions (.githooks/pre-push trusts it for auto/* pushes).")
if tool == "Bash" and re.search(r"\bOSBORN_AGENT_BRANCH\s*=", cmd):
    deny("Refused: OSBORN_AGENT_BRANCH is set only by issue-agent.yml (.githooks/pre-push trusts it).")
if tool == "Bash" and re.search(r"\bOSBORN_AGENT_ISSUE\s*=", cmd):
    deny("Refused: OSBORN_AGENT_ISSUE is set only by issue-agent.yml (.githooks/pre-push trusts it).")
AGENT_BRANCH = os.environ.get("OSBORN_AGENT_BRANCH", "")
AGENT_ISSUE = os.environ.get("OSBORN_AGENT_ISSUE", "")
def run_issue(here):
    """The issue this run owns: the workflow's OSBORN_AGENT_ISSUE, else the number HEAD's own auto/<n>- carries.

    The fallback is not a convenience. With the variable unset the push target would be "any auto/*", so a run on
    auto/123-work could push to auto/999-other -- wider than the rule this replaced."""
    if AGENT_ISSUE.isdigit():
        return AGENT_ISSUE
    m = re.match(r"auto/(\d+)-", here or "")
    return m.group(1) if m else ""


def own_auto_branch(h):
    """auto/<n>-* for THIS run's issue (issue-agent.yml's OSBORN_AGENT_ISSUE); any auto/* only while the workflow does not pass it yet."""
    return h.startswith(f"auto/{AGENT_ISSUE}-") if AGENT_ISSUE.isdigit() else h.startswith("auto/")
# In CI the agent may not rewrite the guards it runs under (#1033): hooks come from the default branch (scripts/ci-hooks.sh).
PROTECTED = re.compile(r"(^|/)(\.git|\.githooks|\.claude)(/|$)")
WRITE_VERB = r"(>|\bsed\s+(-\S+\s+)*-i|\btee\b|\b(cp|mv|rm|ln|chmod|install|truncate|dd|patch|python3?|node|perl|ruby)\b|\bgit\s+(-\S+\s+)*(config|checkout|restore|reset|apply|update-ref)\b)"
READ_VERB = re.compile(r"\s*(git\s+(-\S+\s+)*(log|show|diff|status|blame|rev-parse|grep|ls-files)|grep|rg|cat|ls|head|tail|sed -n)\b")


def reads_only(cmd):
    """A read verb only makes the whole command a read when nothing can follow it that writes.

    The verb is matched at the start, so `cat x > .claude/hooks/pre-pr-gate.py` and `git status; rm -rf .githooks`
    both begin with one and would otherwise skip the guard that exists to stop exactly those."""
    return bool(READ_VERB.match(cmd)) and not re.search(r"[;&|<>\n`]|\$\(", cmd)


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
        # The same set Edit/Write is held to (PROTECTED): .claude/agents holds the steward and reviewer prompts that
        # gate this very PR, and .claude/hooks holds this gate and ci-hooks.sh.
        if re.search(r"(^|[\s\"'=/])\.?/?(\.git|\.githooks|\.claude)(/|\b)", cmd) and re.search(WRITE_VERB, cmd) \
                and not re.fullmatch(r"\.claude/hooks/record-review\.sh [\w-]+( \d+)?", cmd.strip()) and not reads_only(cmd):
            deny("Refused in CI: a command that writes under .git, .githooks or .claude/hooks (#1033). Read with the Read or Grep tool; change a guard only through the owner.")
if CI_TEXT:
    ci_guard_files()
if tool == "mcp__github__create_pull_request":
    ref, draft = str(inp.get("head") or "HEAD").split(":")[-1], inp.get("draft") is True
elif tool == "Bash" and re.search(RUNS + r"gh\s+pr\s+create\b", cmd):
    ref = "HEAD"
    draft = bool(re.fullmatch(DRAFT_PR, cmd.strip()))
elif tool == "Bash" and re.search(RUNS + r"gh\s+pr\s+ready\b", cmd) \
        and not re.fullmatch(r"gh pr ready --undo \d+", cmd.strip()):
    tool, ref = "ready", "HEAD"  # marking a PR ready needs the clean pre-PR review, like opening a non-draft one
elif tool == "Bash" and (runs_push(cmd) if CI_TEXT else re.search(RUNS + r"git\s+(-[cC]\s+\S+\s+|-\S+\s+)*push\b", cmd)
                         and not re.search(r"\s(--delete|-d)\b|\s:\S", cmd)):
    # a branch delete ships no commit: not gated locally (in GitHub Actions ci_gate refuses it)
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
             ". Net-new and Removed come from the steward's lists; Steward is its verdict line; History is its HISTORY lines; User time is its USER TIME line; Reviewer is the pre-PR reviewer's verdict plus its OPEN line. "
             "(Not inspected: a `gh pr create --body` text.)")
if CI and (tool == "push" or own_auto_branch(h := git("rev-parse", "--abbrev-ref", "HEAD")) or (AGENT_BRANCH and h == AGENT_BRANCH)):
    ci_gate()  # every push in GitHub Actions, from any branch: only the own-branch shape passes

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

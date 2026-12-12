"""Proposed change for #249: applies the trigger / ref / compound / deny-message fixes to a copy of pre-pr-gate.py.
Usage (owner, from the repo root): python3 -I <this file> .claude/hooks/pre-pr-gate.py"""
import sys
p = sys.argv[1]
s = open(p).read()

def sub(old, new):
    global s
    assert s.count(old) == 1, old[:60]
    s = s.replace(old, new)

sub('''def git(*a, cwd=PROJECT):
    return subprocess.run(["git", *a], capture_output=True, text=True, cwd=cwd).stdout.strip()''',
'''WD = PROJECT  # the repo the gated command acts on: the project, or where a `cd` before `gh pr create` leads
def git(*a, cwd=None):
    return subprocess.run(["git", *a], capture_output=True, text=True, cwd=cwd or WD).stdout.strip()''')

HELPERS = r'''# --- Which simple commands does a Bash call run? Quote-aware, so `echo "gh pr create"` is text and `bash -c 'gh pr create'`,
# `sudo gh pr create`, ` gh pr create` and `FOO=1 gh pr create` all run it (same idea as gitActions in agent/src/steward-gate.ts).
SHELL_NAMES = {"sh", "bash", "zsh", "dash", "fish", "ksh", "ash", "csh", "tcsh", "mksh"}
TEXTY = {"echo", "printf", "cat", "grep", "egrep", "fgrep", "rg", "ag", "man", "which", "type", "less", "more", "head", "tail",
         "sed", "awk", "wc", "diff", "vi", "vim", "nano", "touch", "ls", "tee", "test", "[", "read", "export", "alias"}
GIT_MUTATORS = {"commit", "merge", "rebase", "reset", "checkout", "switch", "cherry-pick", "revert", "am", "pull", "restore", "stash",
                "apply", "commit-tree", "update-ref"}
def _segments(c):
    segs, cur, q, i = [], "", None, 0
    while i < len(c):
        ch = c[i]
        if q:
            cur += ch
            if ch == q:
                q = None
            elif ch == "\\" and q == '"' and i + 1 < len(c):
                i += 1
                cur += c[i]
        elif ch in "\"'":
            q = ch
            cur += ch
        elif ch == "\\" and i + 1 < len(c):
            cur += ch + c[i + 1]
            i += 1
        elif ch in ";&|\n()`":
            segs.append(cur)
            cur = ""
        else:
            cur += ch
        i += 1
    segs.append(cur)
    return segs
def simple_commands(c, depth=0):
    for seg in _segments(c):
        try:
            w = shlex.split(seg)
        except ValueError:
            w = seg.split()
        if not w or os.path.basename(w[0]) in TEXTY:
            continue
        yield w
        if depth >= 4:
            continue
        for i, x in enumerate(w):
            b = os.path.basename(x)
            if b == "eval":
                yield from simple_commands(" ".join(w[i + 1:]), depth + 1)
                break
            if b in SHELL_NAMES or b == "busybox":
                for j in range(i + 1, len(w) - 1):
                    if re.fullmatch(r"-[a-zA-Z]*c[a-zA-Z]*", w[j]):
                        yield from simple_commands(w[j + 1], depth + 1)
                        break
                break
def gh_pr(w):
    """('create' | 'ready', args) when this simple command runs `gh pr create` / `gh pr ready` behind any wrappers, else None."""
    for i, x in enumerate(w):
        if os.path.basename(x) != "gh":
            continue
        args = w[i + 1:]
        rest = [a for k, a in enumerate(args) if not a.startswith("-") and (k == 0 or args[k - 1] not in ("-R", "--repo", "--hostname"))]
        if rest[:1] == ["pr"] and rest[1:2] in (["create"], ["new"]):
            return "create", args
        if rest[:2] == ["pr", "ready"] and "--undo" not in args:
            return "ready", args
    return None
def git_sub(w):
    """The git subcommand of a simple command (global options skipped), or ''."""
    for i, x in enumerate(w):
        if os.path.basename(x) == "git":
            k = i + 1
            while k < len(w) and w[k].startswith("-"):
                k += 2 if w[k] in ("-C", "-c", "--git-dir", "--work-tree", "--namespace") else 1
            return w[k] if k < len(w) else ""
    return ""
def gh_pr_call(c):
    """The first gh pr create/ready in a command: (verb, head ref, working dir, git subcommands that ran before it)."""
    wd, before = PROJECT, []
    for w in simple_commands(c):
        hit = gh_pr(w)
        if hit:
            head = None
            for k, a in enumerate(hit[1]):
                if a in ("--head", "-H") and k + 1 < len(hit[1]):
                    head = hit[1][k + 1]
                elif a.startswith("--head="):
                    head = a[len("--head="):]
            return hit[0], (head or "HEAD").split(":")[-1], wd, before
        if os.path.basename(w[0]) == "cd":
            ops = [a for a in w[1:] if not a.startswith("-")]
            if ops and not re.search(r"[$`]", ops[0]):
                d = os.path.abspath(os.path.join(wd, os.path.expanduser(ops[0])))
                wd = d if os.path.isdir(d) else wd
        g = git_sub(w)
        if g:
            before.append(g)
    return None
'''
sub('RUNS = r"(^|[;&|(]\\s*|\\n\\s*)"', HELPERS + 'RUNS = r"(^|[;&|(]\\s*|\\n\\s*)"')

sub('''elif tool == "Bash" and re.search(RUNS + r"gh\\s+pr\\s+create\\b", cmd):
    ref = "HEAD"
    draft = bool(re.fullmatch(DRAFT_PR, cmd.strip()))
elif tool == "Bash" and re.search(RUNS + r"gh\\s+pr\\s+ready\\b", cmd) \\
        and not re.fullmatch(r"gh pr ready --undo \\d+", cmd.strip()):
    tool, ref = "ready", "HEAD"  # marking''',
'''elif tool == "Bash" and GH_PR and GH_PR[0] == "create":
    ref, WD = GH_PR[1], GH_PR[2]
    draft = bool(re.fullmatch(DRAFT_PR, cmd.strip()))
    if set(GH_PR[3]) & GIT_MUTATORS:
        deny("Run the git command that changes the branch and `gh pr create` as separate commands: the sign-off is checked against "
             "the commit as it is before this call runs, and this call would change it first.")
elif tool == "Bash" and GH_PR and GH_PR[0] == "ready":
    tool, ref, WD = "ready", "HEAD", GH_PR[2]  # marking''')

sub('if tool == "mcp__github__create_pull_request":\n    ref, draft',
    'GH_PR = gh_pr_call(cmd) if tool == "Bash" else None\nif tool == "mcp__github__create_pull_request":\n    ref, draft')

sub('''on CLEAN it runs `.claude/hooks/record-review.sh steward-reviewed`. "
         f"Put its NET-NEW''',
'''on a CLEAN verdict record it for the PR's head: "
         f"git rev-parse {ref} > \\"$(git rev-parse --git-dir)/steward-reviewed\\" and retry. "
         f"Put its NET-NEW''')
open(p, 'w').write(s)

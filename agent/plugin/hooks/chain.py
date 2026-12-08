#!/usr/bin/env python3
"""Cloud-run chain enforcement for the Osborn plugin (stdlib only).

session-start: print the division-of-labor text as context.
post-tool:     after a Task/Agent finishes, print the next-step reminder from
               chain-after-<role>.md (frontmatter `next:` lists the required steps).
stop:          block (exit 2) at most 3 times while a required step is missing.
OSBORN_CHAIN_DELEGATED=steward,reviewer drops those steps (CI runs them); GitHub Actions defaults it to that.
Silent when OSBORN_RUNTIME=1: the Osborn runtime does this in-process. Both SDK query envs set it.
"""
import json, os, re, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_BLOCKS = 3


ALIASES = {"pre-pr-reviewer": "reviewer"}


def delegated(env):
    v = env.get("OSBORN_CHAIN_DELEGATED")
    if v is None:
        v = "steward,reviewer" if env.get("GITHUB_ACTIONS") == "true" else ""
    return {x.strip() for x in v.split(",") if x.strip()}


def prompt_text(name):
    d = prompts_dir()
    try:
        return open(os.path.join(d, name), encoding="utf-8").read().strip()
    except (OSError, TypeError):
        return ""


def prompts_dir():
    for rel in ("../../src/prompts", "../../dist/prompts", "../prompts"):
        d = os.path.normpath(os.path.join(HERE, rel))
        if os.path.isdir(d):
            return d
    return None


def chain_file(role):
    d = prompts_dir()
    if not d or not re.fullmatch(r"[a-z][a-z0-9-]*", role or ""):
        return None
    try:
        text = open(os.path.join(d, "chain-after-%s.md" % role), encoding="utf-8").read()
    except OSError:
        return None
    m = re.match(r"---\n(.*?)\n---\n(.*)", text, re.S)
    meta, body = (m.group(1), m.group(2)) if m else ("", text)
    nxt = re.search(r"^next:\s*(.*)$", meta, re.M)
    steps = [s.strip() for s in nxt.group(1).split(",") if s.strip()] if nxt else []
    return steps, body.strip()


def state_path(session):
    safe = re.sub(r"[^A-Za-z0-9_-]", "_", session or "none")
    uid = getattr(os, "getuid", lambda: 0)()
    d = os.path.join(tempfile.gettempdir(), "osborn-chain-%d" % uid)
    os.makedirs(d, mode=0o700, exist_ok=True)
    if hasattr(os, "getuid") and os.stat(d).st_uid != uid:
        d = tempfile.mkdtemp(prefix="osborn-chain-")
    return os.path.join(d, "%s.json" % safe)


def load(session):
    try:
        return json.load(open(state_path(session)))
    except (OSError, ValueError):
        return {"owed": [], "blocks": 0, "done": []}


def save(session, st):
    try:
        fd = os.open(state_path(session), os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0), 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(st, f)
    except OSError:
        pass


def handle(event, data, skip=frozenset()):
    if event == "session-start":
        text = prompt_text("division-of-labor.md")
        if skip:
            text += "\nDelegated to CI here, do not run: %s." % ", ".join(sorted(skip))
        return 0, text, ""
    session = data.get("session_id")
    st = load(session)
    if event == "post-tool":
        tin = data.get("tool_input") or {}
        raw = tin.get("subagent_type") or ""
        agent = raw.removeprefix("osborn:")
        agent = ALIASES.get(agent, agent)
        st["owed"] = [s for s in st["owed"] if s != agent]
        done = st.setdefault("done", [])
        if agent and agent not in done:
            done.append(agent)
        if tin.get("run_in_background"):
            save(session, st)
            return 0, "", ""
        found = chain_file(agent)
        out = ""
        if found:
            steps, body = found
            for s in steps:
                if s not in st["owed"] and s not in skip and s not in done:
                    st["owed"].append(s)
            out = body.replace("{{agent}}", raw if raw.startswith("osborn:") else agent)
        if not st["owed"]:
            st["blocks"] = 0
        save(session, st)
        if out:
            out = json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": out}})
        return 0, out, ""
    if event == "stop":
        if st["owed"] and st["blocks"] < MAX_BLOCKS:
            st["blocks"] += 1
            save(session, st)
            msg = prompt_text("chain-stop-gate.md").replace("{{owed}}", ", ".join("osborn:" + o for o in st["owed"]))
            return 2, "", msg.replace("{{block}}", str(st["blocks"])).replace("{{max}}", str(MAX_BLOCKS))
        if st.get("done"):
            st["done"] = []
            save(session, st)
    return 0, "", ""


def main(argv, stdin, env):
    if env.get("OSBORN_RUNTIME") == "1" or len(argv) < 2:
        return 0, "", ""
    try:
        data = json.loads(stdin) if stdin.strip() else {}
    except ValueError:
        data = {}
    return handle(argv[1], data, delegated(env))


if __name__ == "__main__":
    code, out, err = main(sys.argv, sys.stdin.read(), os.environ)
    if out:
        print(out)
    if err:
        print(err, file=sys.stderr)
    sys.exit(code)

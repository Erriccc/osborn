#!/usr/bin/env python3
"""Cloud-run chain enforcement for the Osborn plugin (stdlib only).

session-start: print the division-of-labor text as context.
post-tool:     after a Task/Agent finishes, print the next-step reminder from
               chain-after-<role>.md (frontmatter `next:` lists the required steps).
stop:          block (exit 2) at most 3 times while a required step is missing.
Silent when OSBORN_RUNTIME=1: the Osborn runtime does this in-process.
"""
import json, os, re, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_BLOCKS = 3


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
    return os.path.join(tempfile.gettempdir(), "osborn-chain-%s.json" % safe)


def load(session):
    try:
        return json.load(open(state_path(session)))
    except (OSError, ValueError):
        return {"seen": [], "owed": [], "blocks": 0}


def save(session, st):
    try:
        json.dump(st, open(state_path(session), "w"))
    except OSError:
        pass


def handle(event, data):
    if event == "session-start":
        return 0, open(os.path.join(HERE, "division-of-labor.md"), encoding="utf-8").read().strip(), ""
    session = data.get("session_id")
    st = load(session)
    if event == "post-tool":
        agent = (data.get("tool_input") or {}).get("subagent_type") or ""
        st["seen"].append(agent)
        st["owed"] = [s for s in st["owed"] if s != agent]
        found = chain_file(agent)
        out = ""
        if found:
            steps, body = found
            for s in steps:
                if s not in st["owed"]:
                    st["owed"].append(s)
            out = body.replace("{{agent}}", agent)
        save(session, st)
        return 0, out, ""
    if event == "stop":
        if st["owed"] and st["blocks"] < MAX_BLOCKS:
            st["blocks"] += 1
            save(session, st)
            return 2, "", "Chain incomplete: still to run via the Task tool: %s (block %d of %d)." % (
                ", ".join(st["owed"]), st["blocks"], MAX_BLOCKS)
    return 0, "", ""


def main(argv, stdin, env):
    if env.get("OSBORN_RUNTIME") == "1" or len(argv) < 2:
        return 0, "", ""
    try:
        data = json.loads(stdin) if stdin.strip() else {}
    except ValueError:
        data = {}
    return handle(argv[1], data)


if __name__ == "__main__":
    code, out, err = main(sys.argv, sys.stdin.read(), os.environ)
    if out:
        print(out)
    if err:
        print(err, file=sys.stderr)
    sys.exit(code)

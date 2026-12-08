#!/usr/bin/env python3
"""agent-review's decisions, kept out of the workflow file (#1010; the issue agent cannot push workflows).

  settled <pr-body-file> <comments.ndjson>   env OWNER, RUNNER_TEMP: writes $RUNNER_TEMP/verdict/settled.json and prints
                                             the list for the steward and reviewer prompt.
  post                                       env RUNNER_TEMP, SHA, RUN_URL, FILED: reads verdict/verdict.json (and settled.json),
                                             writes comment.md and status (state, description, retry).

Only a BLOCKER, an untagged finding or a security finding fails the check (and so starts a fix run). MAJOR, MINOR and NIT
findings are notes: the check passes and the PR stays a draft (pre-pr-gate.py). A finding that re-raises a settled item
(an owner /agent decision, a `Decisions made:` line or an earlier `SETTLED:` line) is never a finding: it becomes a
`Question for owner:` line and fails nothing.
"""
import json, math, os, re, sys

TAG = re.compile(r"\s*\[(BLOCKER|MAJOR|MINOR|NIT|SETTLED)\]", re.I)
LINE = re.compile(r"^\s*(?:[-*]\s*(?:\[.\]\s*)?)?(Decisions made|SETTLED)\s*:\s*(.+)$", re.I)
TRUSTED_BOTS = ("github-actions[bot]",)  # only our own review comments carry SETTLED: lines; the issue agent's identity is not trusted
STOP = set("this that with from have been will would should could there their than then them they when what which while where "
           "into only also does done more most must need such same some used uses using your about after again before being both "
           "each other over under very".split())
MAX_SETTLED, MAX_LEN = 40, 300


def one_line(s, n=MAX_LEN):
    return " ".join(str(s).split())[:n]


def stem(w):
    return re.sub(r"(ing|ed|es|s)$", "", w) if len(w) > 5 else w


def terms(s):
    return {stem(w) for w in re.findall(r"[a-z0-9_./-]{4,}", str(s).lower()) if w not in STOP}


def paths(s):
    return set(re.findall(r"[\w./-]+\.\w{1,5}", str(s).lower()))


def collect_settled(body, comments, owner):
    """Settled items as {"src": "owner"|"decision"|"settled", "text": ...}, oldest first, deduplicated, the newest 40."""
    out = []
    def add(src, text):
        text = one_line(text)
        if text and not any(o["text"] == text for o in out):
            out.append({"src": src, "text": text})
    def lines(text, trusted):
        for ln in str(text or "").splitlines():
            m = LINE.match(ln)
            if m and trusted:
                add("settled" if m.group(1).lower() == "settled" else "decision", m.group(2))
    lines(body, True)
    for c in comments:
        user, text = c.get("user", ""), str(c.get("body", ""))
        if user == owner:
            if text.lstrip().startswith("/agent"):
                add("owner", text.lstrip()[len("/agent"):])
            lines(text, True)
        elif user in TRUSTED_BOTS:
            lines(text, True)
    return out[-MAX_SETTLED:]


def conflicts(finding, settled):
    """The settled item a finding re-raises, or None. [SETTLED] is the reviewer's own tag; else shared key terms."""
    ft = terms(finding)
    for s in settled:
        st = terms(s["text"].split("→")[0])
        if len(st) < 3:
            continue
        need = max(3, math.ceil(0.4 * len(st)))
        if len(ft & st) >= need or (paths(finding) & paths(s["text"]) and len(ft & st) >= 2):
            return s
    return None


def tag(f):
    m = TAG.match(str(f))
    return m.group(1).upper() if m else "BLOCKER"  # untagged: blocking, the fail-safe


def decide(v, settled, filed="", short="", url=""):
    """-> (state, description, retry, comment text)."""
    findings = list(v["findings"])
    if v["security"]:
        text = "security finding, owner notified privately" if filed == "true" else \
            "security finding; it could not be filed privately, so the owner must re-run agent-review locally"
        return "failure", "security finding", False, text
    if v["verdict"] == "pass":
        return "success", "steward and pre-PR review passed", False, f"agent-review passed on {short} ({url})."
    if v["verdict"] != "fail":
        return "error", "review did not finish", False, f"agent-review did not finish on {short} ({url}); re-run it."
    blocking, notes, questions = [], [], []
    for f in findings:
        s = conflicts(f, settled)
        if s or tag(f) == "SETTLED":  # [SETTLED]: the reviewer's own tag for a finding that re-raises a settled item
            questions.append(((s or {"text": "(named by the reviewer)"})["text"], f))
        elif tag(f) == "BLOCKER":
            blocking.append(f)
        else:
            notes.append(f)
    clean = lambda s: " ".join(str(s).split()).replace("@", "@​").replace("<", "&lt;").replace(">", "&gt;").replace("](", "] (")
    parts = [f"agent-review found {len(findings)} finding(s) on {short} ({url})."]
    if blocking:
        parts.append("Blocking: copy each open one into Not done:\n\n" + "\n".join(f"- [ ] {clean(f)}" for f in blocking))
    if notes:
        parts.append("Reviewer notes (not blocking; copy them into the PR body's Reviewer notes, the PR stays a draft):\n\n" +
                     "\n".join(f"- {clean(f)}" for f in notes))
    for s, f in questions:
        parts.append(f"Question for owner: a review finding re-raises a settled item: {clean(f)}\nSettled: {clean(s)}\n"
                     "Reply `/agent keep` to leave it settled, or `/agent` with a new decision. Nothing changes until then.")
    carried = [s["text"] for s in settled if s["src"] == "settled"]
    allsettled = []
    for t in [*carried, *(one_line(x) for x in v.get("settled", []))]:
        if t and t not in allsettled:
            allsettled.append(t)
    if allsettled:
        parts.append("\n".join(f"- SETTLED: {clean(t)}" for t in allsettled[-MAX_SETTLED:]))
    text = "\n\n".join(parts)
    if blocking or not findings:
        return "failure", f"{len(blocking)} finding(s)", True, text
    return "success", f"{len(notes) + len(questions)} non-blocking finding(s)", False, text


def main(argv):
    env, tmp = os.environ, os.environ["RUNNER_TEMP"]
    if argv[:1] == ["settled"]:
        body = open(argv[1]).read() if os.path.exists(argv[1]) else ""
        comments = []
        for ln in open(argv[2]) if os.path.exists(argv[2]) else []:
            try:
                comments.append(json.loads(ln))
            except ValueError:
                pass
        items = collect_settled(body, comments, env["OWNER"])
        os.makedirs(os.path.join(tmp, "verdict"), exist_ok=True)
        json.dump(items, open(os.path.join(tmp, "verdict", "settled.json"), "w"))
        print("\n".join(f"- {i['text']}" for i in items) or "(none)")
        return 0
    if argv[:1] == ["post"]:
        try:
            v = json.load(open(os.path.join(tmp, "verdict", "verdict.json")))
        except Exception:
            v = {"verdict": "error", "findings": [], "security": False}
        try:
            settled = json.load(open(os.path.join(tmp, "verdict", "settled.json")))
        except Exception:
            settled = []
        state, desc, retry, text = decide(v, settled, env.get("FILED", ""), env["SHA"][:7], env["RUN_URL"])
        open(os.path.join(tmp, "comment.md"), "w").write(f"<!-- agent-review -->\n{text}\n")
        open(os.path.join(tmp, "status"), "w").write(f"{state}\n{desc}\n{str(retry).lower()}\n")
        if retry:
            print(text)
        return 0
    sys.stderr.write(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

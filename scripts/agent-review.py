#!/usr/bin/env python3
"""agent-review's decisions, kept out of the workflow file (#1010; the issue agent cannot push workflows).

  settled <comments.ndjson>                  env OWNER, RUNNER_TEMP: writes $RUNNER_TEMP/verdict/settled.json and prints
                                             the list for the steward and reviewer prompt.
  post                                       env RUNNER_TEMP, SHA, RUN_URL, FILED: reads verdict/verdict.json (and settled.json),
                                             writes comment.md and status (state, description, retry).

Only a BLOCKER, an untagged finding or a security finding fails the check (and so starts a fix run). MAJOR, MINOR and NIT
findings are notes: the check passes and the PR stays a draft (pre-pr-gate.py). A finding that re-raises a settled item
(an owner `/agent` reply to a `Question for owner:` or a `Decisions made:` line in an owner comment), which the reviewer tags [SETTLED], is never a finding: it becomes a
`Question for owner:` line and fails nothing. Trust: the PR body is agent-written and settles nothing, and the reviewer's [SETTLED] tag counts only
when an owner-sourced item shares 3+ key terms (40% of its own) with the finding (model text, possibly steered by the PR's code, cannot downgrade a BLOCKER by
itself). Earlier `SETTLED:` lines from our own review comment are shown to the reviewer as context only.
"""
import json, os, re, sys

TAG = re.compile(r"\s*\[(BLOCKER|MAJOR|MINOR|NIT|SETTLED)\]", re.I)
LINE = re.compile(r"^\s*(?:[-*]\s*(?:\[.\]\s*)?)?(Decisions made|SETTLED)\s*:\s*(.+)$", re.I)
# The issue agent can post as github-actions[bot], so only its agent-review comments count, and only their SETTLED:/ASKED: lines; the loop's App
# (frontend/src/lib/owner-questions.ts BOTS) only asks questions.
TRUSTED_BOTS = ("github-actions[bot]", "osborn-voice-native[bot]")
MAX_SETTLED, MAX_LEN = 40, 300
ASKED_LINE = "Question for owner asked."
QUESTION = "Question for owner:"


def one_line(s, n=MAX_LEN):
    return " ".join(str(s).split())[:n]


def collect_settled(comments, owner, trust_bot=True):
    """Settled items as {"src": "owner"|"decision"|"settled", "text": ...}, oldest first, deduplicated, the newest 40.
    trust_bot is false when the loop App is not configured: the issue agent then posts as github-actions[bot] too, so its SETTLED lines count for nothing."""
    out = []
    def add(src, text):
        text = one_line(text)
        if text and not any(o["text"] == text for o in out):
            out.append({"src": src, "text": text})
    def lines(text, settled_only):
        for ln in str(text or "").splitlines():
            m = LINE.match(ln)
            if not m or (settled_only and m.group(1).lower() != "settled"):
                continue
            add("settled" if m.group(1).lower() == "settled" else "decision", m.group(2))
    asked = False  # a plain `/agent fix X` is an instruction, not a decision: only the first reply after a "Question for owner:" settles
    pending = []   # findings the review comment asked about (its ASKED: lines): a bare `/agent keep` settles them
    # Events oldest first across the PR and its issue, so the newest 40 are kept. A bot comment counts at its creation (its body carries the
    # asked state and ASKED: lines across edits) and, when edited later and it then holds a question, again at its last edit.
    events = []
    for c in comments:
        user, text, made = c.get("user", ""), str(c.get("body", "")), str(c.get("created_at", ""))
        if user == owner:
            if not text.lstrip().startswith("<!-- osborn-local:"):
                events.append((made, "owner", text))
        elif user in TRUSTED_BOTS and not re.search(r"<!-- agent-(?:continue|ci-retry):stop", text):
            edited = bool(c.get("updated_at")) and str(c["updated_at"]) > made
            # An edited comment (not the review's own, which carries its asked state) holds its final body, so a question added later
            # must not count at its creation: only at the edit.
            if edited and text.startswith("<!-- agent-review -->"):
                # The post job PATCHes the review comment in place, so its SETTLED:/ASKED: lines are current as of the
                # edit, not of the first review days earlier: they count there, after any owner decision made in
                # between. Its asked state still counts at creation, so a reply posted before the edit still settles.
                events.append((made, "bot-asked", text))
                events.append((str(c["updated_at"]), "bot", text))
            else:
                events.append((made, "bot-quiet" if edited else "bot", text))
            if edited and QUESTION in text:
                events.append((str(c["updated_at"]), "bot-edit", text))
    for _, kind, text in sorted(events, key=lambda e: e[0]):
        if kind == "owner":
            if asked and text.lstrip().startswith("/agent"):
                reply = text.lstrip()[len("/agent"):]
                add("owner", reply)
                if re.fullmatch(r"[\s:,.!-]*keep\b[\s.!]*", reply, re.I):
                    for p in pending:
                        add("owner", p)  # the owner keeps what the question named
                asked = False  # the question is answered: a later `/agent fix X` is an instruction again
            lines(text, False)
        elif kind != "bot-quiet":
            asked = asked or (QUESTION in text if kind == "bot-edit" else ("Question for owner" in text))  # any trusted-bot question, or ASKED_LINE, which decide() keeps in every edit of the review comment
            if kind != "bot-asked" and trust_bot and text.startswith("<!-- agent-review -->"):
                lines(text, True)  # a bot never states a decision: only its own review comment's SETTLED: lines, as context
                for ln in text.splitlines():
                    m = re.match(r"^- ASKED: (.+)$", ln)
                    if m and one_line(m.group(1)) not in pending:
                        pending.append(one_line(m.group(1)))
    out = out[-MAX_SETTLED:]
    out += [{"src": "asked_about", "text": p} for p in pending[-MAX_SETTLED:]]  # carried to decide() so the ASKED: lines survive in-place edits
    if asked:
        out.append({"src": "asked", "text": ""})  # carried to decide() so the memory line survives in-place edits
    return out


STOP = {"that", "this", "with", "from", "have", "should", "would", "which", "into", "when", "then", "than", "does", "only", "line", "file", "finding", "settled"}


def terms(s):
    return {w for w in re.findall(r"[a-z0-9_./-]{4,}", str(s).lower()) if w not in STOP}


def backed(f, settled):
    """A [SETTLED] tag needs an owner-sourced item (an owner comment or its Decisions made line) sharing 3+ key terms and 40% of its own."""
    ft = terms(TAG.sub("", str(f), count=1))
    for x in settled:
        if x["src"] in ("owner", "decision"):
            xt = terms(x["text"])
            shared = len(ft & xt)
            if shared >= 3 and shared * 5 >= len(xt) * 2:  # 3+ shared terms and 40% of the item's own, so a stray word match settles nothing
                return True
    return False


def tag(f):
    m = TAG.match(str(f))
    return m.group(1).upper() if m else "BLOCKER"  # untagged: blocking, the fail-safe


def decide(v, settled, filed="", short="", url=""):
    """-> (state, description, retry, comment text)."""
    findings = list(v["findings"])
    carried = [s["text"] for s in settled if s["src"] == "settled"]
    allsettled = []
    for t in [*carried, *(one_line(x) for x in v.get("settled", []))]:
        if t and t not in allsettled:
            allsettled.append(t)
    clean = lambda s: " ".join(str(s).split()).replace("@", "@​").replace("<", "&lt;").replace(">", "&gt;").replace("](", "] (")
    memory = "\n".join(f"- SETTLED: {clean(t)}" for t in allsettled[-MAX_SETTLED:])  # kept in every comment but a security one, or an edit in place wipes it
    carried_q = [s["text"] for s in settled if s["src"] == "asked_about"]
    if any(s["src"] == "asked" for s in settled) or any(tag(f) == "SETTLED" and backed(f, settled) for f in findings):
        memory = f"{memory}\n{ASKED_LINE}" if memory else ASKED_LINE
    if carried_q:  # a bare `/agent keep` reply settles these (collect_settled); kept in every edit like the SETTLED: lines
        memory = "\n".join(filter(None, [memory, *(f"- ASKED: {t}" for t in carried_q[-MAX_SETTLED:])]))
    with_memory = lambda t: f"{t}\n\n{memory}" if memory else t
    if v["security"]:
        text = "security finding, owner notified privately" if filed == "true" else \
            "security finding; it could not be filed privately, so the owner must re-run agent-review locally"
        return "failure", "security finding", False, text
    if v["verdict"] == "pass":
        return "success", "steward and pre-PR review passed", False, with_memory(f"agent-review passed on {short} ({url}).")
    if v["verdict"] != "fail":
        return "error", "review did not finish", False, with_memory(f"agent-review did not finish on {short} ({url}); re-run it.")
    blocking, notes, questions = [], [], []
    for f in findings:
        if tag(f) == "SETTLED" and backed(f, settled):  # the reviewer's tag, checked against an owner-sourced item
            questions.append(f)
        elif tag(f) in ("BLOCKER", "SETTLED"):  # an unbacked [SETTLED] blocks: fail-safe
            blocking.append(f)
        else:
            notes.append(f)
    for f in questions:
        t = one_line(clean(TAG.sub("", str(f), count=1)))
        if t not in carried_q:
            carried_q.append(t)
            memory = "\n".join(filter(None, [memory, f"- ASKED: {t}"]))
    parts = [f"agent-review found {len(findings)} finding(s) on {short} ({url})."]
    if blocking:
        parts.append("Blocking: copy each open one into Not done:\n\n" + "\n".join(f"- [ ] {clean(f)}" for f in blocking))
    if notes:
        parts.append("Reviewer notes (not blocking; MAJOR, MINOR and NIT are notes: copy them into the PR body's Reviewer notes, polish is optional, a PR with open MAJOR or MINOR notes stays a draft):\n\n" +
                     "\n".join(f"- {clean(f)}" for f in notes))
    for f in questions:
        parts.append(f"Question for owner: a review finding re-raises a settled item: {clean(f)}\n"
                     "Reply `/agent keep` to leave it settled, or `/agent` with a new decision. Nothing changes until then.")
    if memory:
        parts.append(memory)
    text = "\n\n".join(parts)
    if blocking or not findings:
        return "failure", f"{len(blocking)} finding(s)", True, text
    # NIT is a note in the comment but not counted: pre-pr-reviewer.md says NIT items are not findings. The description text
    # "non-blocking finding(s)" is matched by .claude/hooks/pre-pr-gate.py (refuses `gh pr ready`) and scripts/merge-loop.ts (fullyGreen).
    n = len([f for f in notes if tag(f) != "NIT"]) + len(questions)
    return "success", f"{n} non-blocking finding(s)" if n else "steward and pre-PR review passed", False, text


def main(argv):
    env, tmp = os.environ, os.environ["RUNNER_TEMP"]
    if argv[:1] == ["settled"]:
        comments = []
        for ln in open(argv[1]) if os.path.exists(argv[1]) else []:
            try:
                comments.append(json.loads(ln))
            except ValueError:
                pass
        items = collect_settled(comments, env["OWNER"], env.get("TRUST_BOT") != "false")
        os.makedirs(os.path.join(tmp, "verdict"), exist_ok=True)
        json.dump(items, open(os.path.join(tmp, "verdict", "settled.json"), "w"))
        label = {"owner": "Owner decision", "decision": "Owner decision", "asked_about": "Asked about (a bare `/agent keep` settles it)", "settled": "Earlier review SETTLED (context only, not an owner decision)"}
        shown = [i for i in items if i["src"] != "asked"]
        print("\n".join(f"- {label[i['src']]}: {i['text']}" for i in shown) or "(none)")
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

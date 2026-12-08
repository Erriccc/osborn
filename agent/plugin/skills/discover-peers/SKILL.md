---
name: discover-peers
description: Find people and projects on public GitHub working on the same problems as a project, grouped by topical similarity with activity shown as evidence, never ranked or scored. Use when the user asks who else is building this, wants projects to build on before building a tool, or when a repo is connected and the digest needs matches. Never contacts anyone.
---

# Skill: Discover peers

Given a project (its problem, audience, stack, tasks), find public GitHub people and projects on the same problems. Present them grouped by theme. Show activity as evidence beside each match; do not rank, score or sort by it.

## Steps

1. **Describe the candidate** from the README, `CLAUDE.md` and open issues: the problem, the audience, the stack, the tasks. If the user gave a repo, read it; if not, use the current project.
2. **Write 3 to 6 themes**, each with 2 to 4 search phrases a person working on that problem would put in a repo description, issue or PR title. Cover: the same problem for the same audience; the tools the project depends on; projects that solve the same problem that we could build on; markdown-heavy projects (ideas, specs, issue and PR discussion); agent-driven work (public PRs, `Co-Authored-By` trailers are a hint only). Pass them as JSON on stdin (never write a scratch file into the project): `[{"theme": "...", "queries": ["...", "..."]}]`.
3. **Run the search** (read-only GET on api.github.com; set `GITHUB_TOKEN` for rate limits; searches are paced, so a run takes about 2 seconds per call; a rate limit keeps the matches found so far and says so in `notes`):
   `osborn-discover-peers - --self owner/name --since <date 12 months back> <<'JSON' ... JSON`
   The opt-out files are read by default. Without `GITHUB_TOKEN` GitHub allows 10 searches a minute, so a run stops partway; set a token.
4. **Present** each theme as a list: person (profile link), what they work on (link), and the evidence line (last push, stars and forks as "others use it", open issues, PR or issue updated date). Prefer recent activity and tools that are used when choosing what to mention, but give no rank, score, "top" or "best".
5. **Read the evidence** before saying anything about a person: fetch the repo or PR if the one-line evidence is not enough. Check a match is real work on the problem, not a keyword hit; drop the ones that are not.

## Lines not to cross (GitHub terms, see #573)

- Never contact anyone: no mentions, comments, issues, emails or messages, and never collect commit emails. The script only issues GET requests and prints a fixed set of fields. A button or link to the person's GitHub profile is how a human connects, one at a time, in a place they already take part in.
- Never publish a per-person ranking or score, and do not export the list to recruiters, job boards or any third party. Paid-work outreach stays parked (#573).
- **Opt-out**: one GitHub login per line in `${OSBORN_HOME:-$HOME/.osborn}/discovery-optout.txt` (`#` comments). Anyone listed, and `docs/digest/optout.txt` of an Osborn checkout, never appears in this skill's results, including matches inside their repos (other matchers such as `/match/repos` do not read these files). When someone asks to be removed, add them at once, then say so.
- Osborn transcripts or meetings may only be used as input after secrets and private details are removed.

## Existing tools

`references/prior-art.md` records the license and interface of each precedent and what this skill wraps. Use them before writing new code: GitHub search is wrapped here; `agent/src/dep-talent.ts` already queries deps.dev for dependency evidence, and repo-match, issue-match and digest-scan are the repo's own matchers. Scorecard is not queried.

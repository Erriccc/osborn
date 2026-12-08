# Prior art for peer discovery (#967)

Checked 2026-12-07 with the GitHub API (license = repo license, last push). "Fit" says what this skill does with it. Nothing here is contacted automatically.

| Tool | License / last push | Interface | Fit |
|---|---|---|---|
| GitHub REST search (`/search/repositories`, `/search/issues`) | GitHub API terms | HTTPS GET, token optional, 30 req/min authenticated search | **Wrapped** by `agent/src/discover-peers.ts` (through `makeGh` of `repo-match.ts`). |
| Own code: `repo-match.ts`, `issue-match.ts`, `dep-talent.ts`, `digest-scan.ts` | this repo | `matchRepos`, `matchIssue`, deps.dev reads, `scripts/digest-scan.mjs` | Reused: `makeGh` and `RateLimited`. They rank repos, issues or dependents for other jobs; this skill groups people and projects by theme without a score. |
| GitHub MCP server (`github/github-mcp-server`) | MIT, 2026-12-07 | MCP, search tools | Same data as the REST search; use it instead when a session already has it connected. Not required. |
| All Contributors (`all-contributors/all-contributors`, bot `app`) | MIT, 2026-12-07 | Bot and `.all-contributorsrc` file in a repo | Evidence only: a repo's own list of who contributed what. Not scraped for people elsewhere. |
| CHAOSS GrimoireLab | GPL-3.0, 2026-11-18 | Python services, Elasticsearch | Heavy and copyleft. Metric definitions (CHAOSS) are borrowed as vocabulary; no code is linked. Augur is archived. |
| Good First Issue (DeepSource) | MIT, 2026-03-02 | Site plus `data/generated/repositories.json` | Source of repos with approachable issues for the build-on case; stale since March. |
| OpenSSF Scorecard (`ossf/scorecard`) | Apache-2.0, 2026-12-04 | CLI, public API `api.securityscorecards.dev` | Not queried; candidate evidence source for "is this tool maintained" (a fact per check, never folded into a rank). |
| deps.dev (`google/deps.dev`) | Apache-2.0 (API docs; data terms on the site) | REST API, no key | Dependents and dependencies of a package: "whether others use their tools". |
| Drips (`drips-network/app`) | GPL-3.0, 2026-12-05 | App, on-chain | Funding channel for credit (#606), not discovery. Copyleft: link out only. |
| Open Collective (`opencollective-api`) | MIT, 2026-12-07 | GraphQL API | Funding and community evidence for #606. |
| Polar (`polarsource/polar`) | Apache-2.0, 2026-12-07 | REST API | Funding channel for #606. |
| StackAid | no license file, last push 2022 | Web app | Abandoned; not used. |
| thanks.dev | no public repo found | Web service | Not checked beyond that; unverified, not used. |
| GitHub Sponsors Explore | GitHub terms | Web only, no search API | Human browsing aid; not automated. |
| Existing agent skills (`tomoncle/github-repo-finder`, `inigo99/repo-search`, both MIT) | MIT, 2026-07 and 2026-11 | Skill, search repos | Find repos, not people, and group nothing by theme; none carry an opt-out. Not adopted; the GitHub search call is the same. |

Not verified: terms of use for deps.dev data and the Scorecard API (read them before building anything stored on top), and any rate limit beyond GitHub's documented search limit.

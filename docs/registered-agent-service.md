# Registered agent service as agent-usable building blocks (#1281)

Status: research notes and a design sketch. No code. Provider facts below come from the issue's own links and were not re-verified in this pass unless marked checked.

## Open-source prior art (checked 2026-12-29, GitHub repository search)

Queries: `registered-agent`, `registered agent llc`, `service-of-process`, `annual report secretary of state`.

- No repository offers a registered agent, service-of-process intake, scan-and-notify or a compliance calendar. Nothing to build on or fork.
- Adjacent only: `emmettm1/registered-agent-prices` (open price data for registered agents and LLC state fees, all 50 states, dated change log; 0 stars) is a possible source for the fee column of the per-state table. Check its license before reuse.
- `workos/auth.md` (open protocol for agents to register for services on a user's behalf) is a pattern for the agent-facing signup step, not a registered agent.

Conclusion: the open-source gap in the issue is real. The commercial APIs and MCP servers the issue lists (Stable, Palm, Northwest, Swyft, CorpNet, doola, FileForms, Registered Agents Inc. wholesale, PostScan Mail) are the candidates for the physical layer. Reading their tool lists in full is still to do (first step 1 of the issue).

## Illinois rule (from the issue, statute text not re-read here)

805 ILCS 105/105.05: a not-for-profit's registered agent is an Illinois-resident individual whose business office is the registered office, or a for-profit entity authorized to do business in Illinois. A not-for-profit corporation cannot be the agent, and a corporation cannot be its own agent. So the agent of record is a for-profit entity or a named individual, and any open-source layer sits above that partner.

## Per-state table (shape)

One row per state, started with IL, kept as data (`docs/data/registered-agent-states.json` when built):

| field | IL |
|---|---|
| who may be agent (nonprofit) | IL-resident individual at the registered office, or authorized for-profit entity |
| who may not | the nonprofit itself, any not-for-profit corporation |
| street address required | yes, not a PO box |
| annual report due / fee | to fill from the Secretary of State, with source link |
| agent-change filing | to fill, with source link |

Each cell carries a source URL and a date checked.

## Pieces and a proposed split

| piece | who does it | build here? |
|---|---|---|
| 1 Address and service of process | for-profit partner (wholesale) | no, partner |
| 2 Intake, scan, notify | partner scan feed, or a mail-scanning API | thin adapter: webhook in, stored document, notify owner and attorney |
| 3 Compliance calendar | rules from the state table | yes: due dates and reminders |
| 4 Agent-facing interface | MCP tools: `order`, `list_documents`, `get_document`, `change_agent`, `cancel`, `due_dates` | yes: a `MailBackend`-style provider interface with one adapter per partner |
| 5 Pricing and eligibility | policy | decision for the owner |

The provider interface keeps the partner swappable (Stable, Northwest and the others differ in endpoints, not in shape). Orders, a change of agent and a cancel are outward-facing and billed, so they would use the same read-back and spoken-yes gate as agent email (`agent/src/mail.ts`) and never run on their own.

## Where it lives

Recommendation: a separate repository for the provider interface, the state table and the MCP server (it is useful with no Osborn), and an Osborn skill that calls it. Osborn's core does not gain a legal-service dependency, and the liability terms stay outside the voice agent's repo. This is the owner's call (see the issue's last open question).

## Decisions made

- Docs-only first pass: the open questions on partner, insurance, nonprofit funding and repo placement need the owner or a lawyer, and a spike against a paid API needs an account and spending approval.
- Separate repo recommended: the table and MCP server are not specific to Osborn.

## Not done

- Read Stable's and Northwest's MCP tool lists in full.
- Fill the Illinois row from primary sources (statute text, Secretary of State fee schedule).
- Spike: one provider adapter that orders service and polls for documents (needs a sandbox account).

# Registered agent service as agent-usable building blocks (#1281, #1284)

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

## Partner pricing (checked 2026-12-29 unless marked)

| partner | price | notes |
|---|---|---|
| FileForms (checked, fileforms.com/self-service-compliance-api) | $149 per annual report or registered agent, per state per year, plus state fees; wholesale from $99 per filing with a $5,000 prepaid balance | free staging keys and docs at docs.fileforms.com; webhooks; margin paid every 60 days; registered agent wholesale rate not published |
| Registered Agents Inc. wholesale (checked) | quote only, no public price | mentions a public API; no nonprofit terms |
| CorpNet, Stable, Palm, Northwest | from issue #1284, not re-verified | Stable about $25/mo per state; CorpNet resellers up to 30% off; Northwest $125 retail, MCP for its own account only |
| Retail floor | $49/yr (Illinois Registered Office, IncSmart, Passportology) | the auto-enrolled annual-report add-on is where the margin is |

Not obtained: a wholesale quote for registered agent service alone from any partner, and the Illinois Secretary of State fee page (403 to the fetcher). Both need the owner or a person with a browser.

## Software versus physical

- Physical, must be a partner: the street address, a person present in business hours, accepting papers, mail intake and scanning.
- Software, ours: provider interface and MCP tools, the per-state table, the deadline calendar and reminders, alert routing, the nonprofit eligibility check.

## Cost model (sketch, Illinois NFP, one entity)

- Agent cost to us: FileForms pay-as-you-go is $149 a year. The wholesale agent rate is not published, so assume $49 to $149 a year.
- A free nonprofit tier therefore costs roughly $49 to $149 per entity a year before software cost: 100 nonprofits is about $4,900 to $14,900 a year.
- A paid tier at $49 retail has no margin to cross-subsidize. Funding has to come from sponsors or grants, or from add-ons (filings) sold at cost plus.
- An eligibility check (501(c)(3) or state NFP status) is needed so the free tier is not drained.

## State limits

Illinois is the only state read, and only from the issue's statute citation. Fees for other states are unverified (`emmettm1/registered-agent-prices` is a candidate source). Each state needs its own who-may-be-agent row before the tier is offered there.

## Go / no-go

- Go on a software-only prototype: provider interface, one adapter (FileForms staging, free keys, synthetic data), the Illinois row, a deadline calendar. It spends nothing and handles no real papers, so it carries no liability.
- No-go for now on offering the service itself (real address, real papers, free tier) until a wholesale agent quote exists, liability and insurance terms are settled with a lawyer (a missed lawsuit notice can cost a client a default judgment), and the free tier has funding.

Question for owner: approve the software-only prototype (separate repo, FileForms staging adapter)? And who requests the wholesale quotes (Registered Agents Inc., FileForms agent rate, CorpNet, a local $49 agent)?

## Decisions made

- Docs-only first pass: the open questions on partner, insurance, nonprofit funding and repo placement need the owner or a lawyer, and a spike against a paid API needs an account and spending approval.
- Separate repo recommended: the table and MCP server are not specific to Osborn.

## Not done

- Read Stable's and Northwest's MCP tool lists in full.
- Fill the Illinois row from primary sources (statute text, Secretary of State fee schedule).
- Spike: one provider adapter that orders service and polls for documents (needs a sandbox account).

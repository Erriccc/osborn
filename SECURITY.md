# Security policy

## Reporting a vulnerability

Report anything sensitive through a private advisory: **Security → Report a vulnerability** on https://github.com/Erriccc/osborn/security/advisories/new. Do not open a public issue, post it in a pull request or discuss it in a stream or chat until it is fixed.

Include: what you found, the steps to reproduce it, what an attacker gains, and the commit or version you tested. Do not include real user data or other people's secrets; show that access is possible, then stop.

A normal public issue is fine for hardening ideas and bugs that give an attacker nothing (a missing header on a static page, a typo in a warning).

## What to expect

- We acknowledge a report within 3 working days and give a first assessment within 7.
- We fix and release before we publish details, and credit the reporter in the advisory unless they ask not to be named.
- A report made in good faith under this policy and the scope below is not pursued legally.

## Scope

In scope: this repository (`agent/`, `frontend/`, `mobile/`, `tests/voice-e2e/`, workflows and scripts), the packages it publishes, and its dependencies as used here.

Out of scope: other people's systems, including the machines, accounts and rooms of other Osborn users; denial of service and load testing; social engineering and physical attacks; third-party services (LiveKit, Supabase, Railway, Fly.io, model providers) beyond how this repo configures them; findings that need an already-compromised machine or account.

Test only against your own install and your own accounts. Weekend hackathon rules are in [docs/security-hackathon.md](docs/security-hackathon.md).

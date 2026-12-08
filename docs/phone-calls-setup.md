# Phone and WhatsApp calls: accounts and settings (#361)

What the owner sets up for #369 (Osborn calls you) and #368 (call Osborn from WhatsApp). The code is in place and stays off until these exist.

## Phase-0 test number: released (#370)

Owner decision (2026-12-08): the free LiveKit test number and its dispatch rule from the Phase-0 ring-time test are released, not kept. Production numbers come from the carrier (Telnyx) through a SIP trunk, not a LiveKit-native number (the 2026-11-19 decision). The number is never the production number.

Owner steps, since the agent has no LiveKit credentials and the IDs are not in the repo:
1. LiveKit Cloud dashboard → Telephony → Phone numbers: open the Phase-0 test number and release it (CLI: `lk number list`, then `lk number release --id <ID>`).
2. Telephony → Dispatch rules: delete the rule that number used (CLI: `lk sip dispatch list`, then `lk sip dispatch delete <RULE_ID>`). Delete only the Phase-0 rule: the `individual` rule with room prefix `call-` that the inbound code (`frontend/src/lib/phone.ts`) depends on belongs to the production trunk, so re-point it there first if the test number was its only user.
3. If `NEXT_PUBLIC_OSBORN_PHONE_NUMBER` still holds the test number, set it to the production number or unset it.

## Telnyx outbound trunk (#369)

Follow LiveKit's Telnyx guide (docs.livekit.io, SIP, "Telnyx"). Outbound needs an outbound trunk on LiveKit that authenticates to a Telnyx FQDN connection.

Accounts and settings:
1. Telnyx account, a US number we own (the caller ID), and a Telnyx credential connection with a username and password.
2. LiveKit outbound trunk (`lk sip outbound create`): address `sip.telnyx.com`, `numbers` = that number, the Telnyx username and password. Its id (`ST_…`) is the one secret below.
3. Legal check of the consent text (AI-voice calls, TCPA) before any call goes to a real user. Settings → Phone calls already stores the consent (`instances.call_consent_at`) and the box can be unticked at any time.

Frontend host secrets (Railway), never forwarded to user machines:
- `LIVEKIT_SIP_OUTBOUND_TRUNK_ID` — the `ST_…` id. Unset: no call is placed, the route answers `not-configured`.
- Already set for inbound: `LIVEKIT_URL` (or `NEXT_PUBLIC_LIVEKIT_URL`), `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`.

How it runs: when a keep-working task finishes, the agent asks `POST /api/phone/outbound` with its sync token. The frontend checks consent and the verified number, dials through the trunk and brings the agent into the `ocall-…` room (through the same helper inbound calls use), where the agent greets. At most one call per user in 10 minutes, 6 a day. A call for an approval waits for phone approvals (#362).

## WhatsApp calls in (#368)

Owner decision: Meta's SIP calling settings point at the existing LiveKit inbound SIP trunk, so the phone-caller checks (verified number, dispatch rule, `call-` rooms) apply unchanged.

Accounts and settings:
1. Meta business account with business verification, a WhatsApp Business number of our own, and the 2,000-recipients-per-day messaging tier (calling needs it). Business-initiated WhatsApp calls are blocked for US business numbers: this is inbound only.
2. In the WhatsApp Manager calling settings, turn calling on and choose SIP; set the SIP server to our LiveKit SIP URI and copy the credentials Meta shows.
3. On LiveKit, allow that number and Meta's credentials on the inbound trunk and keep the `individual` dispatch rule with room prefix `call-`.

Frontend host setting:
- `NEXT_PUBLIC_OSBORN_WHATSAPP_NUMBER` — the WhatsApp business number in US form. A call to it passes the same checks as one to `NEXT_PUBLIC_OSBORN_PHONE_NUMBER`; set but not a US number refuses every call.

Not verified: what Meta puts in the SIP From and To headers (the code reads the dialled number from `sipTrunkPhoneNumber` and the caller from `sipPhoneNumber`, as for a phone call). Needs one live call.

## Osborn texts you on WhatsApp (#679)

The agent's `send_whatsapp_message` tool posts to `/api/whatsapp/send` (sync token). It texts only the account's own verified US number, 20 an hour. A free-form text is tried first; when Meta answers error 131047 (the 24-hour window is closed) the approved template is sent instead.

1. In WhatsApp Manager create a utility template with one body variable, for example `Osborn: {{1}}`, and get it approved.
2. Frontend host settings: `META_WA_NOTIFY_TEMPLATE` (the template's name), `META_WA_TEMPLATE_LANG` (default `en_US`). `META_WA_TOKEN` and `META_WA_PHONE_ID` are the ones the verify hook already uses. Without the template, a message past the window is refused (`window`) and the agent says so.

Not verified: a live send, and that Meta's answer for a closed window is code 131047 on this number.

# Multistream relay

Sends one creator's camera to several platforms at once. The browser publishes
once over WHIP; the relay re-publishes to each destination over RTMP.

```
/live (browser, H.264)  --WHIP-->  relay  --ffmpeg #1-->  TikTok
                                          --ffmpeg #2-->  BIGO LIVE
```

The reasoning for each choice lives with the code it governs:
`frontend/src/lib/live-relay.ts`, `fanout.sh` and `frontend/src/app/live/page.tsx`.

## Why not LiveKit Egress

LiveKit is already in this stack and runs every voice session, and its
`EgressClient` fans one room out to several RTMP URLs with no relay, no WHIP,
no publish token and no UDP of our own. It was rejected on two counts:

- **It always re-encodes.** Passthrough cannot be combined with stream outputs,
  so every broadcast costs a full CPU core. Measured here on a 2017 dual-core
  i7: 1.02 cores re-encoding against 0.17 on the copy path this relay uses.
- **Cloud egress bills per minute**, and self-hosted egress cannot attach to
  LiveKit Cloud (the worker shares Redis with a self-hosted LiveKit server).
  This account exhausted its LiveKit connection minutes on 2026-12-22 and had
  to be migrated to another project; adding a per-minute meter to the same
  account was the wrong direction.

If those change — a paid LiveKit plan, or passthrough reaching stream outputs —
deleting this whole app is the right move.

## Deploy

Set the frontend vars **first**: the relay authorises every action against
`/api/live/auth`, which refuses everything until `OSBORN_RELAY_SECRET` exists.
These belong on Railway only — **not** in `platform-env.ts`, where every
`host-env` entry is auto-forwarded to all agent machines.

| var | value |
|---|---|
| `OSBORN_RELAY_URL` | `https://osborn-relay-k.fly.dev` |
| `OSBORN_RELAY_CONTROL_TOKEN` | a random string, also set below |
| `OSBORN_RELAY_SECRET` | a second random string; signs publish tokens |

Then the relay. The dedicated IPv4 is required, not optional: on a shared
address Fly serves non-80/443 only through the TLS handler, which ICE cannot
speak, so media would never connect.

```sh
fly apps create osborn-relay-k
fly ips allocate-v4 -a osborn-relay-k          # dedicated: ICE needs real UDP
fly secrets set -a osborn-relay-k \
  OSBORN_RELAY_CONTROL_TOKEN="<same as above>" \
  OSBORN_RELAY_AUTH_URL="https://www.voice-native.com/api/live/auth"
fly deploy -a osborn-relay-k --config fly.toml --remote-only --ha=false
```

## Security

- The control API is never public. Caddy exposes it under `/control/` and
  demands `OSBORN_RELAY_CONTROL_TOKEN`; only `/api/live` ever calls it.
- Publishing requires a token this app signed (`/api/live/auth`). Without that
  hook, anyone who learned a path name could publish into a creator's broadcast
  and their camera would go out to that creator's TikTok.
- Stream keys are never persisted to disk or to our database. They live in the
  relay's in-memory path config for the broadcast and go when the path is
  deleted — which `/live` does on End, on tab close and on navigating away.
  An unclean exit (crash, killed tab) leaves the path in memory until the next
  Go Live replaces it; the publish token that could reuse it expires in 4h.
  There is no reaper, which is the honest limit of this claim. They do appear in the
  ffmpeg process arguments on the relay host for the duration — acceptable only
  because nothing else runs on that host. Do not co-locate other workloads.
- MediaMTX runs hooks with `shellquote.Split` + `exec`, not a shell, so the
  exposure is argument injection rather than shell injection. `isSafeRtmpUrl`
  rejects quotes and whitespace, which closes it.

## Known-unverified

**No browser has published to this yet.** The chain was proven locally by
injecting an H.264+Opus stream over RTSP and confirming both destinations
received H.264 (untouched) plus AAC, and the auth hook's action set was
confirmed against v1.23.0 (`publish` once, `read` twice). What that did not
cover:

1. **ICE from a real client.** The UDP service needs the dedicated IPv4; if
   media still fails, check `fly ips list` shows v4 as dedicated.
2. **iPhone Safari H.264 negotiation.** The relay copies video, so H.264 is
   required rather than preferred: `/live` warns when it cannot pin it.
3. **Long broadcasts.** A 30s local run logged `[aac] Queue input is backward
   in time`, a timestamp-jitter warning on the RTSP hop. Harmless over 30s; it
   is the classic cause of A/V drift over hours. Soak-test first.

## Follow-ups

- The publish-token sign/verify pair is a third implementation of the same
  HMAC scheme (`api/watch/ack/[qid]/route.ts`, `lib/standard-webhook.ts`).
  Lift one parameterised pair into `standard-webhook.ts` and have all three
  call it. Out of scope here: this change touches neither file.
- No `[checks]` block, unlike `apps/dev-router`. A dead MediaMTX is caught
  only by `entrypoint.sh` exiting, which restarts the machine.

## Eligibility, before anyone builds on this

A relay cannot create permission to broadcast. TikTok issues stream keys only to
accounts with 1,000+ followers and grants them at its discretion; BIGO gates its
OBS/RTMP key behind settings many hosts report never seeing. Without a key for a
platform, no server-side anything helps — the only routes are that platform's
own desktop tool or its native app.

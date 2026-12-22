# Multistream relay

Sends one creator's camera to several platforms at once. The browser publishes
once over WHIP; the relay re-publishes to each destination over RTMP.

```
/live (browser, H.264)  --WHIP-->  relay  --ffmpeg #1-->  TikTok
                                          --ffmpeg #2-->  BIGO LIVE
```

## Why this shape

- **MediaMTX** (MIT) terminates WebRTC and hands the stream to ffmpeg. It never
  transcodes by itself, which is the point: video is copied through.
- **Audio is always re-encoded.** Browsers emit Opus; every RTMP ingest wants
  AAC. There is no design that avoids this.
- **Video is copied when the browser publishes H.264**, which `/live` pins with
  `setCodecPreferences`. Measured on a 2017 dual-core i7: **0.17 cores** per
  live streamer on the copy path, versus **1.02 cores** if video is re-encoded.
  That 6x is the whole reason for pinning the codec.
- **One ffmpeg per destination.** With a single `tee` output, one platform
  dropping the connection tears down the other leg too.

## Deploy

```sh
fly apps create osborn-relay-k
fly secrets set -a osborn-relay-k \
  OSBORN_RELAY_CONTROL_TOKEN="$(openssl rand -hex 32)" \
  OSBORN_RELAY_AUTH_URL="https://www.voice-native.com/api/live/auth"
fly deploy -a osborn-relay-k --config fly.toml
```

Then set on the frontend (Railway) — **not** in `platform-env.ts`, because every
`host-env` entry there is auto-forwarded to all agent machines and these belong
only to the web app:

| var | value |
|---|---|
| `OSBORN_RELAY_URL` | `https://osborn-relay-k.fly.dev` |
| `OSBORN_RELAY_CONTROL_TOKEN` | the same random string as above |
| `OSBORN_RELAY_SECRET` | a second random string; signs publish tokens |

## Security

- The control API is never public. Caddy exposes it under `/control/` and
  demands `OSBORN_RELAY_CONTROL_TOKEN`; only `/api/live` ever calls it.
- Publishing requires a token this app signed (`/api/live/auth`). Without that
  hook, anyone who learned a path name could publish into a creator's broadcast
  and their camera would go out to that creator's TikTok.
- Stream keys are never stored. They live in the relay's in-memory path config
  for the broadcast and vanish when the path is deleted. They do appear in the
  ffmpeg process arguments on the relay host for the duration — acceptable only
  because nothing else runs on that host. Do not co-locate other workloads.
- MediaMTX runs hooks with `shellquote.Split` + `exec`, not a shell, so the
  exposure is argument injection rather than shell injection. `isSafeRtmpUrl`
  rejects quotes and whitespace, which closes it.

## Known-unverified

**No browser has published to this yet.** The chain was proven end to end
locally by injecting an H.264+Opus stream over RTSP and confirming both
destinations received H.264 (untouched) plus AAC. What that did *not* cover:

1. **ICE over TCP.** Fly's shared IPv4 carries no UDP, so `webrtcLocalUDPAddress`
   is empty and media rides `:8189/tcp`. Documented, not proven. If it fails,
   the fix is a dedicated Fly IPv4 with UDP, or moving the relay to a plain VPS.
2. **iPhone Safari H.264 negotiation.** If Safari refuses the pinned codec,
   `/live` says so and the relay re-encodes at ~6x the CPU.
3. **Long broadcasts.** A 30s local run logged `[aac] Queue input is backward in
   time`, a timestamp-jitter warning on the RTSP hop. Harmless over 30s; it is
   the classic cause of A/V drift over hours. Soak-test before trusting it live.

## Eligibility, before anyone builds on this

A relay cannot create permission to broadcast. TikTok issues stream keys only to
accounts with 1,000+ followers and grants them at its discretion; BIGO gates its
OBS/RTMP key behind settings many hosts report never seeing. Without a key for a
platform, no server-side anything helps — the only routes are that platform's
own desktop tool or its native app.

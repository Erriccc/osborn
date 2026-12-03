# Could Cloudflare (or another host) replace Fly for Osborn? (#605)

Research only, no migration. Prices were read from vendor pages and third-party summaries on 2026-12-03 and several sources disagree (flagged below); confirm on the vendor page before committing money. Costs use 730 h/month.

## What runs today

| # | Workload | Where | Shape |
|---|---|---|---|
| 1 | Per-user sandbox: Node 22, Claude Code CLI, volume-backed, wake on demand | Fly Machines (`frontend/src/lib/machines.ts`, `performance` 2 vCPU / 8 GB) and Sprites | persistent disk, minutes-to-hours sessions |
| 2 | Browser Screen Recorder engine: Chromium, CDP screencast, audio capture | one shared Fly machine | CPU-starved today (#441, #522), datacenter IP (#602) |
| 3 | LiveKit agent: long-lived process, websockets | inside workload 1 | needs outbound websockets, no inbound ports except 8741 |
| 4 | Next.js frontend | Railway | stateless |
| 5 | Storage and auth | Supabase | keep |

## Prices found

| Provider | Unit price | Notes |
|---|---|---|
| Fly Machines | performance-2x (4 GB) about $0.086/h, $62/mo; extra RAM $5-6/GB/mo; stopped rootfs $0.15/GB/mo; volumes about $0.15/GB/mo | [pricing](https://fly.io/docs/about/pricing/), [2026 update](https://fly.io/pricing-update/); sources differ ($62 vs $66, RAM $5 vs $6) |
| Cloudflare Containers | memory $0.0000025/GiB-s, CPU $0.000020/vCPU-s (active use only since Nov 2025), disk $0.00000007/GB-s, plus $5/mo Workers Paid; egress $0.025/GB (NA/EU) | [pricing](https://developers.cloudflare.com/containers/pricing/). Largest size standard-4: 4 vCPU, 12 GiB, 20 GB disk ([limits](https://developers.cloudflare.com/containers/platform/limits/)) |
| Cloudflare Browser Run (Browser Rendering) | 10 h/mo included, then $0.09/h; 10 concurrent browsers included, then $2 each | [pricing](https://developers.cloudflare.com/browser-run/pricing/); concurrency cap shown as 120 or 200 depending on page |
| Cloudflare Realtime (SFU/TURN) | $0.05/GB egress, first 1000 GB free | [pricing](https://developers.cloudflare.com/realtime/sfu/pricing); not needed, LiveKit Cloud carries our audio |
| Railway | $20/vCPU/mo, $10/GB/mo, volumes $0.15/GB/mo, egress $0.05/GB; VMs beta $50/vCPU and $50/GB per month | [pricing](https://docs.railway.com/reference/pricing/plans) |
| Hetzner Cloud | repriced 2026-06-15: CX +33-38% (CX23 now about EUR 5.49), CCX13 EUR 15.99 to about EUR 42.99; IPv4 EUR 0.50/mo | [Hetzner notice](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/), figures from [secondary sources](https://wz-it.com/en/blog/hetzner-price-increase-june-2026-cpx-ccx-alternatives/); not verified on the vendor page |
| Modal Sandboxes | $0.00003942 per physical core-s (2 vCPU), $0.00000667/GiB-s | [docs](https://modal.com/docs/guide/sandbox-resources), about $0.14/core-h and $0.024/GiB-h |
| E2B | $0.000014/vCPU-s, $0.0000045/GiB-s; Pro $150/mo; paused sandboxes not billed; Pro sessions up to 24 h (one source) | [billing](https://docs.e2b.dev/billing) |
| Browserbase | Developer $20/mo, Startup $99/mo; overage about $0.10-0.12 per browser hour; proxies about $12/GB (third party) | [pricing](https://browserbase.com/pricing); included hours vary by source |
| Browserless | unit = 30 s of browser time; from $25/mo | [pricing](https://browserless.io/pricing.md) |

Not found in this pass: Render and Daytona/Vercel sandbox prices, and Cloudflare Containers' persistent-disk story (Containers disk is documented as per-instance; treat durable per-user state as needing R2 or an external volume until verified).

## Cost model for workload 1 (one 2 vCPU / 8 GB sandbox)

- Fly performance 2 vCPU / 8 GB: about $0.086/h plus 4 GB x $6/mo = about $0.119/h running (about $87/mo always on). Idle (stopped): disk only, about $0.15/GB/mo (a 10 GB rootfs is $1.50/mo).
- Cloudflare standard-3 (2 vCPU, 8 GiB, 16 GB): memory $0.072/h + disk $0.004/h + CPU only while busy ($0.144/h at 100% busy, about $0.014 at 10%). A normal hour is about $0.09, so roughly 25% under Fly on running time, and cheaper CPU-light hours. Includes 25 GiB-h of memory per month, which is about 3 sandbox-hours, so not material.
- Modal: 1 core (2 vCPU) $0.142/h + 8 GiB x $0.024 = about $0.34/h. About 3x Fly.
- E2B Pro: 2 vCPU $0.10/h + 8 GiB $0.13/h = about $0.23/h, plus $150/mo base.
- Hetzner: a fixed VM per user is the wrong shape for 1000 idle users; useful only as a shared host for the engine or for a dense pool.

Per-month at active time of 2 h/day (60 h) and the rest idle:

| Users | Fly Machines | Cloudflare Containers |
|---|---|---|
| 1 | about $7 + $1.50 disk = about $9 | about $5.40 + $5 plan = about $10 |
| 100 | about $900 | about $545 plus unresolved persistent-disk cost |
| 1000 | about $9,000 | about $5,400 plus disk |

These are compute only, assume 60 active hours per user per month, and exclude egress, LiveKit Cloud, and model/STT/TTS costs, which dominate and are the same on every host.

## Fit per workload

1. Per-user sandbox. Keep on Fly for now. Fly gives a persistent volume, stop/start of the same machine, root access and any process. Cloudflare Containers is cheaper per active hour and has no idle cost, but cold starts are on the order of seconds, a container is stopped after an idle sleep and its disk is not persisted by default, so every wake must restore `~/.claude` (JSONL sessions, credentials, DBs) from R2 or similar. That is the cost the org-migration skill already shows for volumes, plus a new wake path. Re-evaluate when Containers offer a durable volume.
2. Engine (Chromium plus CDP screencast plus audio capture). Move or add, in this order: (a) first fix the real problem, a CPU-starved shared machine, by giving it a `performance` machine on Fly (a few dollars a day); (b) add Cloudflare Browser Run or Browserbase only for read-only page fetches, not as a replacement: they run Chromium over CDP but give no live screencast we control, no mic capture and no persistent profile. The IP problem (#602) is not solved by Cloudflare as a host: Browser Run and Browserbase traffic is identified as automation and datacenter, and Cloudflare-protected sites treat it so. Browserbase proxies (about $12/GB) or a residential proxy for the engine is the lever that matters.
3. LiveKit agent. Keep inside the sandbox (workload 1). It needs a long-lived websocket and local filesystem access to Claude's JSONL; Workers cannot hold that, Durable Objects can hold websockets but not a Node subprocess.
4. Next.js frontend. Optional move: Cloudflare Workers hosting would be cheaper than Railway at low traffic, but the frontend already works on Railway and uses Node-only libraries; low value, skip.
5. Storage. Keep Supabase. R2 has no egress fee and is the right place for session backup if a Cloudflare sandbox is adopted later.

## Recommendation

- Keep Fly for sandboxes and the agent.
- Do not move the engine to Cloudflare. Resize it on Fly, add a proxy for blocked sites, and track #441 and #522 separately.
- Add Cloudflare R2 only if/when a snapshot-and-restore sandbox is built.
- Revisit Cloudflare Containers for sandboxes once persistent disk is generally available and wake times are measured against our 10-25 s Fly wake.

## Rough migration cost if the sandbox did move

About 2-3 engineer weeks: rewrite `machines.ts` provisioning as a Worker plus Container class, an R2-backed restore of `~/.claude` on every wake, new health and `/connect-room` routing through a Worker, sync of the volume-as-home design (`docs/volume-as-home.md`), plus a dual-run period. The saving at 1000 users is about $3,000/month by the model above, which pays back in well under a year only past a few hundred active users; below that, the migration costs more than it saves.

## Caveats

- Cloudflare price pages differ by mirror and date; the sandbox cost uses the published per-second rates.
- No latency was measured; wake times for Cloudflare Containers and Fly are not benchmarked here.
- The model assumes 60 active hours/user/month; at heavier use the gap grows in Cloudflare's favour.

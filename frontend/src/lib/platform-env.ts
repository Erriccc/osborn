/**
 * platform-env.ts — SINGLE SOURCE OF TRUTH for the environment variables that
 * get injected into every osborn agent machine, across ALL provisioning
 * backends (Fly Machines, Sprites, Daytona).
 *
 * WHY THIS FILE EXISTS
 * Before this module, the "canonical key set" was declared independently in
 * machines.ts, sprites.ts, and daytona.ts — three lists that had drifted out of
 * sync (Fly forwarded GROQ but not RECALL_REGION; sprites the reverse; daytona
 * was missing six keys). That drift is silent: a machine simply comes up without
 * a key and the feature that needs it fails at runtime. Consolidating here means
 * one list to read, one list to change.
 *
 * WHAT EACH BACKEND STILL OWNS
 * The *literals* legitimately differ per backend (port, HOME, workspace path) and
 * stay in each backend's getPlatformEnvVars. What they now SHARE is:
 *   • PLATFORM_FORWARD_KEYS — the union of keys forwarded from the frontend
 *     host's process.env onto the machine, and
 *   • the livekitRoom(userId) derivation.
 *
 * VISIBILITY (Phase 1 groundwork)
 * PLATFORM_ENV_SPEC classifies every injected key by scope (platform-owned vs
 * user-addable), whether it's required, and whether it's a secret to mask in UI.
 * This is the data a future "manage API keys / connected platforms" surface reads
 * to show operator-set keys read-only and let users add their own overrides.
 */

export type EnvScope = 'platform' | 'user'
export type EnvSource = 'host-env' | 'literal' | 'per-user'

export interface EnvKeySpec {
  key: string
  /** host-env: forwarded from the frontend host's process.env. literal: computed
   *  per-backend (port/room/paths). per-user: sourced from the user's stored config. */
  source: EnvSource
  /** platform = operator-set (shown read-only in UI). user = user can add/override. */
  scope: EnvScope
  /** true = the agent misbehaves or a core feature breaks without it. */
  required: boolean
  /** true = value must be masked in any UI and never logged. */
  secret: boolean
  description: string
}

/**
 * Every env var injected onto a machine. Keep this list authoritative — adding a
 * key the machine should receive means adding it here, not editing three files.
 * `source: 'literal'` entries are documented here for visibility but are built
 * per-backend (their values depend on backend-specific ports/paths).
 */
export const PLATFORM_ENV_SPEC: EnvKeySpec[] = [
  // ── LiveKit (voice transport) — platform-required ──
  { key: 'LIVEKIT_URL', source: 'host-env', scope: 'platform', required: true, secret: true, description: 'LiveKit server URL for the voice room.' },
  { key: 'LIVEKIT_API_KEY', source: 'host-env', scope: 'platform', required: true, secret: true, description: 'LiveKit API key (mints room tokens).' },
  { key: 'LIVEKIT_API_SECRET', source: 'host-env', scope: 'platform', required: true, secret: true, description: 'LiveKit API secret.' },
  { key: 'NEXT_PUBLIC_LIVEKIT_URL', source: 'host-env', scope: 'platform', required: false, secret: false, description: 'Public LiveKit URL for the browser client.' },
  // ── STT / TTS providers — platform-set ──
  { key: 'SONIOX_API_KEY', source: 'host-env', scope: 'platform', required: true, secret: true, description: 'Soniox STT and TTS, the default voice pipeline (agent config.ts DEFAULT_CONFIG; LiveKit Soniox plugin).' },
  { key: 'DEEPGRAM_API_KEY', source: 'host-env', scope: 'platform', required: false, secret: true, description: 'Deepgram STT/TTS, used on a machine only when OSBORN_STT_PROVIDER/OSBORN_TTS_PROVIDER selects it. The frontend host itself needs it for /api/notes/transcribe.' },
  { key: 'GROQ_API_KEY', source: 'host-env', scope: 'platform', required: false, secret: true, description: 'Groq inference (fast-brain / low-latency paths).' },
  { key: 'FIREWORKS_API_KEY', source: 'host-env', scope: 'platform', required: false, secret: true, description: 'Fireworks AI — fast-brain inference + embeddings (preferred over OpenRouter when set).' },
  // ── LLM providers ──
  { key: 'OPENAI_API_KEY', source: 'host-env', scope: 'platform', required: true, secret: true, description: 'OpenAI (realtime voice + pipeline STT/TTS fallbacks).' },
  { key: 'GOOGLE_API_KEY', source: 'host-env', scope: 'platform', required: false, secret: true, description: 'Google Gemini (realtime plugin, consumed implicitly).' },
  { key: 'ANTHROPIC_API_KEY', source: 'host-env', scope: 'user', required: false, secret: true, description: 'Anthropic API key — per-user Claude auth (users may bring their own; also settable via OAuth file).' },
  { key: 'OPENROUTER_API_KEY', source: 'host-env', scope: 'user', required: false, secret: true, description: 'OpenRouter key — alternate model routing for the agent.' },
  { key: 'Z_AI_PERSONAL_API_KEY', source: 'host-env', scope: 'platform', required: false, secret: true, description: 'z.ai house demo pass — routes unauthenticated-user model layer to the shared GLM subscription (see claude-auth applyAuthFallback).' },
  // ── Model routing (OSBORN_FORCE_PROVIDER / OSBORN_FALLBACK_MODEL) is deliberately
  //    NOT in this spec. Every source:'host-env' entry is auto-enrolled in
  //    PLATFORM_FORWARD_KEYS below, and updateOsborn/repointAndStartSandbox merge the
  //    forwarded host env OVER a machine's existing env — so listing them here would
  //    make the next image roll or pool claim silently overwrite a per-machine admin
  //    pin. They are written straight to the machine config by setMachineEnv()
  //    (lib/machines.ts) and listed in ROUTING_KEYS (lib/admin-secrets.ts). ──
  // ── Integrations ──
  { key: 'RECALL_API_KEY', source: 'host-env', scope: 'user', required: false, secret: true, description: 'Recall.ai meeting-bot token.' },
  { key: 'RECALL_REGION', source: 'host-env', scope: 'user', required: false, secret: false, description: 'Recall.ai regional endpoint selector (default us-west-2).' },
  { key: 'SMITHERY_API_KEY', source: 'host-env', scope: 'platform', required: false, secret: true, description: 'Smithery hosted-MCP catalog key.' },
  { key: 'OSBORN_HOUSEKEEPING_DRYRUN', source: 'host-env', scope: 'platform', required: false, secret: false, description: 'Housekeeping deletion switch forwarded to every machine: "0" enables live deletion of stale sub-agent transcripts + empty slug dirs; any other value / unset = dry-run (log only). Set on the host to flip the fleet.' },
  { key: 'OSBORN_DISK_CLEANUP', source: 'host-env', scope: 'platform', required: false, secret: false, description: 'Disk cleanup switch forwarded to every machine (#429): "on" lets the cleanup (every 6 h with housekeeping) delete idle checkouts under /workspace/wt and /workspace/lanes; unset = dry-run (log only). Independent of OSBORN_HOUSEKEEPING_DRYRUN. Set on the host to flip the fleet.' },
  { key: 'OSBORN_RECORDINGS_DIR', source: 'host-env', scope: 'platform', required: false, secret: false, description: 'Where session recordings are written and read (session-recorder.ts, lens-audio.ts). Unset = no recording even with OSBORN_RECORD_AUDIO=on, because lens-audio only looks here.' },
  { key: 'OSBORN_RECORD_CAP_MB', source: 'host-env', scope: 'platform', required: false, secret: false, description: 'Size cap in MB for the recordings directory (default 512; 0 or a malformed value also means 512, logged); oldest takes are pruned after each session. Shares the volume with the checkouts (#429).' },
  { key: 'OSBORN_WORK_LEDGER', source: 'host-env', scope: 'platform', required: false, secret: false, description: 'Work ledger kill switch forwarded to every machine (#686): the ledger is on by default; "off", "0", "false" or "no" turns delegated-work tracking and notices off. Set on the host to flip the fleet.' },
  { key: 'WATCH_ACK_SECRET', source: 'host-env', scope: 'platform', required: false, secret: true, description: 'HMAC secret verifying Pushover watch-ack callback links (/api/watch/ack, mobile Track 1). Same value as the agent machines\' WATCH_ACK_SECRET. NEVER exposed to the client.' },
  // ── Platform literals (built per-backend; listed here for visibility) ──
  { key: 'OSBORN_API_PORT', source: 'literal', scope: 'platform', required: true, secret: false, description: 'Port the agent HTTP server binds (8741 on Fly, 8080 on Sprites).' },
  { key: 'LIVEKIT_ROOM', source: 'literal', scope: 'platform', required: true, secret: false, description: 'Per-user LiveKit room name (osborn-<uid8>).' },
  { key: 'DEV_DOMAIN', source: 'literal', scope: 'platform', required: false, secret: false, description: 'Wildcard dev-routing domain.' },
  { key: 'DEV_APP_NAME', source: 'literal', scope: 'platform', required: false, secret: false, description: 'This machine\'s app name (dev-router routing).' },
  { key: 'OSBORN_OWNER_USER_ID', source: 'per-user', scope: 'platform', required: false, secret: false, description: 'Supabase user id of the machine owner. The agent only grants control to a participant whose signed token metadata userId matches; unset = single-tenant newest-joiner mode.' },
  { key: 'OSBORN_SYNC_TOKEN', source: 'per-user', scope: 'platform', required: false, secret: true, description: 'Per-user token authorizing the agent to call the frontend session export/import endpoints.' },
  { key: 'OSBORN_FRONTEND_URL', source: 'literal', scope: 'platform', required: false, secret: false, description: 'Frontend base URL the agent uploads artifacts to.' },
  // NOTE: the stateless-workspace store (Cloudflare R2) is deliberately NOT
  // forwarded. The bucket key is host-only (MACHINE_ENV_DENYLIST); machines get
  // a per-user presigned URL from GET /api/state/presign, authed by their own
  // OSBORN_SYNC_TOKEN, so one machine can reach only its owner's workspace.
]

/**
 * The union of keys forwarded from the frontend host's process.env onto every
 * machine. This REPLACES the three drifted per-backend forwardKeys arrays — all
 * backends now forward the same set (a key absent from the host env is simply
 * skipped, so forwarding a superset is safe).
 */
export const PLATFORM_FORWARD_KEYS: string[] = PLATFORM_ENV_SPEC
  .filter((s) => s.source === 'host-env')
  .map((s) => s.key)

/**
 * The public frontend URL machines call back to (artifact upload, state-sync
 * presign). OSBORN_PUBLIC_FRONTEND_URL is set in the deployment env; VERCEL_URL
 * is auto-populated on Vercel. '' when neither is set — the agent then falls
 * back to its own default.
 */
export function publicFrontendUrl(): string {
  return process.env.OSBORN_PUBLIC_FRONTEND_URL
    || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '')
}

/**
 * Frontend-host secrets that must NEVER live on a user machine. The agent and
 * the user's Claude subprocess run with full shell access on the machine, so
 * anything in its env is readable by the user. These keys are server-side only
 * (e.g. SUPABASE_SERVICE_ROLE_KEY bypasses RLS on every table; FLY_API_TOKEN
 * controls every machine in the org).
 *
 * Two guarantees:
 *   1. forwardHostEnv() refuses to forward them even if a key is later added to
 *      PLATFORM_ENV_SPEC by mistake.
 *   2. Every path that merges a machine's EXISTING env (Fly updateOsborn,
 *      repointAndStartSandbox) runs stripDeniedMachineEnv() so machines that
 *      were provisioned while a key was still forwarded get it removed.
 */
export const MACHINE_ENV_DENYLIST: readonly string[] = [
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_JWT_SECRET',
  'SUPABASE_PERSONAL_ACCESS_TOKEN',
  'FLY_API_TOKEN',
  // Bucket-wide R2 credential for the stateless-workspace store. Machines must
  // never hold it — it would let any user's agent read or overwrite every other
  // user's state/<userId>/workspace.tar.gz. They get per-user presigned URLs
  // from /api/state/presign instead.
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'SPRITES_API_TOKEN',
  'DAYTONA_API_KEY',
  'OSBORN_RAILWAY_API_KEY',
  'META_WA_TOKEN',
  'META_WA_PHONE_ID',
  'SUPABASE_SEND_SMS_HOOK_SECRET',
  'META_WA_APP_SECRET',
  'META_WA_WEBHOOK_VERIFY_TOKEN',
]

/** Delete every MACHINE_ENV_DENYLIST key from `env` in place; returns the keys removed. */
export function stripDeniedMachineEnv(env: Record<string, string>): string[] {
  const removed: string[] = []
  for (const key of MACHINE_ENV_DENYLIST) {
    if (key in env) {
      delete env[key]
      removed.push(key)
    }
  }
  return removed
}

/**
 * Read the given keys (default: all host-env platform keys) from the frontend
 * host's process.env, returning only those actually set. This is the one place
 * that reads host env for machine provisioning.
 */
export function forwardHostEnv(keys: readonly string[] = PLATFORM_FORWARD_KEYS): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of keys) {
    if (MACHINE_ENV_DENYLIST.includes(key)) continue
    const v = process.env[key]
    if (v) out[key] = v
  }
  return out
}

/** Per-user LiveKit room name — identical derivation across all backends. */
export function livekitRoom(userId: string): string {
  return `osborn-${userId.substring(0, 8)}`
}

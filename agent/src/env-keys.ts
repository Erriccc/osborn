/**
 * env-keys.ts — the agent's source-of-truth list of environment variables it
 * expects to find in process.env at runtime, mirroring the frontend's
 * platform-env.ts injection spec.
 *
 * Today the agent reads these directly from process.env (some explicitly, some
 * implicitly via the LiveKit plugin SDKs which read env internally). This module
 * gives that set ONE name so:
 *   • a future runtime path can hydrate process.env from a cloud/user config
 *     layer before the plugins read it, using this list as the set to fetch, and
 *   • startup can log which expected keys are missing for diagnosis.
 *
 * Keep in sync with frontend/src/lib/platform-env.ts (PLATFORM_ENV_SPEC).
 */

import type { STTProvider, TTSProvider } from './config.js'

export interface AgentEnvKey {
  key: string
  required: boolean
  /** true = read directly via process.env.X in agent source; false = consumed
   *  implicitly by a plugin SDK (Deepgram/Soniox/Gemini realtime) reading env. */
  explicit: boolean
  description: string
}

export const AGENT_ENV_KEYS: AgentEnvKey[] = [
  // Voice transport
  { key: 'LIVEKIT_URL', required: true, explicit: true, description: 'LiveKit server URL.' },
  { key: 'LIVEKIT_API_KEY', required: true, explicit: true, description: 'LiveKit API key.' },
  { key: 'LIVEKIT_API_SECRET', required: true, explicit: true, description: 'LiveKit API secret.' },
  // STT / inference (plugin-consumed unless noted)
  { key: 'SONIOX_API_KEY', required: true, explicit: false, description: 'Soniox STT and TTS, the default voice pipeline (config.ts DEFAULT_CONFIG; LiveKit plugin) and meeting TTS.' },
  { key: 'DEEPGRAM_API_KEY', required: false, explicit: false, description: 'Deepgram STT/TTS (LiveKit plugin); needed only when OSBORN_STT_PROVIDER or OSBORN_TTS_PROVIDER selects deepgram.' },
  { key: 'OSBORN_TTS_FALLBACK', required: false, explicit: false, description: "Set to 'off' to stop a voice call whose Soniox TTS fails from falling back to OpenAI TTS (on by default when OPENAI_API_KEY is set)." },
  { key: 'GROQ_API_KEY', required: false, explicit: true, description: 'Groq fast-brain inference.' },
  { key: 'FIREWORKS_API_KEY', required: false, explicit: true, description: 'Fireworks AI — fast-brain inference + embeddings (preferred over OpenRouter when set).' },
  { key: 'OPENAI_API_KEY', required: true, explicit: true, description: 'OpenAI realtime + pipeline.' },
  { key: 'GOOGLE_API_KEY', required: false, explicit: false, description: 'Google Gemini realtime (plugin).' },
  // LLM auth (Claude vs OpenRouter switch)
  { key: 'ANTHROPIC_API_KEY', required: false, explicit: true, description: 'Anthropic/Claude auth (per-user; may be OAuth file instead).' },
  { key: 'OPENROUTER_API_KEY', required: false, explicit: true, description: 'OpenRouter model routing.' },
  // Integrations
  { key: 'RECALL_API_KEY', required: false, explicit: true, description: 'Recall.ai meeting bot.' },
  { key: 'RECALL_REGION', required: false, explicit: true, description: 'Recall.ai region.' },
  { key: 'SMITHERY_API_KEY', required: false, explicit: true, description: 'Smithery hosted-MCP catalog.' },
  // Watch bridge (Track 1 — Pushover wrist yes/no)
  { key: 'PUSHOVER_TOKEN', required: false, explicit: true, description: 'Pushover app token — emergency permission pushes to the wrist (pushover.ts).' },
  { key: 'PUSHOVER_USER_KEY', required: false, explicit: true, description: 'Pushover user/group key receiving permission pushes.' },
  { key: 'NTFY_URL', required: false, explicit: true, description: 'ntfy server base (https://ntfy.sh or self-hosted) — second Track 1 provider with Approve/Deny buttons.' },
  { key: 'NTFY_TOPIC', required: false, explicit: true, description: 'ntfy topic permission asks are published to.' },
  { key: 'NTFY_TOKEN', required: false, explicit: true, description: 'Optional ntfy access token for protected topics.' },
  { key: 'WATCH_ACK_SECRET', required: false, explicit: true, description: 'HMAC secret signing watch-ack links; shared with the frontend /api/watch/ack route.' },
  { key: 'OSBORN_PUBLIC_URL', required: false, explicit: true, description: 'This machine\'s public base URL, embedded in signed watch-ack links so the callback knows where to forward.' },
  { key: 'WATCH_GATEWAY', required: false, explicit: true, description: 'Set "1" to start the Track 2 watchOS WS gateway (watch-gateway.ts) bridging the native watch app into the LiveKit room.' },
  { key: 'WATCH_GATEWAY_PORT', required: false, explicit: true, description: 'Port for the Track 2 watch gateway WS server (default 8742).' },
  // Platform / infra
  { key: 'OSBORN_API_PORT', required: true, explicit: true, description: 'Agent HTTP server port.' },
  { key: 'OSBORN_CWD', required: false, explicit: true, description: 'Agent working directory.' },
  { key: 'OSBORN_SYNC_TOKEN', required: false, explicit: true, description: 'Session export/import auth token.' },
  { key: 'OSBORN_OWNER_USER_ID', required: false, explicit: true, description: 'Machine owner user id; only a participant whose token metadata userId matches may control the agent. Unset = single-tenant newest-joiner mode.' },
  { key: 'OSBORN_FRONTEND_URL', required: false, explicit: true, description: 'Frontend base URL for artifact upload.' },
  { key: 'OSBORN_HOUSEKEEPING_DRYRUN', required: false, explicit: true, description: 'Set "0" to enable live housekeeping deletion; any other value / unset = dry-run (log only).' },
  { key: 'OSBORN_DISK_CLEANUP', required: false, explicit: true, description: 'Set "on" to let the disk cleanup (disk-cleanup.ts, Fly only, runs with housekeeping every 6 h) delete idle checkouts under /workspace/wt and /workspace/lanes; unset = dry-run (log only). Independent of OSBORN_HOUSEKEEPING_DRYRUN.' },
  { key: 'OSBORN_RECORD_AUDIO', required: false, explicit: true, description: 'Set "on" to record session audio to $OSBORN_RECORDINGS_DIR as <sessionId>.ogg + a <sessionId>.json sidecar (session-recorder.ts), which is what lens-audio.ts reads for exact clip offsets. Admin switch set on the MACHINE config only — deliberately absent from PLATFORM_ENV_SPEC, whose host-env entries are all auto-forwarded and would overwrite a per-machine setting on the next image roll (same reason as admin-secrets.ts ROUTING_KEYS). Recording a conversation needs every participant told.' },
  { key: 'OSBORN_RECORDINGS_DIR', required: false, explicit: true, description: 'Where session recordings are written and read (lens-audio.ts, session-recorder.ts). Unset = no recording, even with OSBORN_RECORD_AUDIO=on.' },
  { key: 'OSBORN_RECORD_CAP_MB', required: false, explicit: true, description: 'Size cap for the recordings directory in MB (default 512; 0 or a malformed value also means 512, logged); oldest takes are pruned after each session. Shares the volume with the checkouts (#429).' },
  { key: 'DEV_DOMAIN', required: false, explicit: true, description: 'Wildcard dev-routing domain.' },
]

/** Keys the agent treats as required — absence should be surfaced at startup. */
export const REQUIRED_AGENT_ENV_KEYS: string[] = AGENT_ENV_KEYS
  .filter((k) => k.required)
  .map((k) => k.key)

/** The key each voice provider (voice-io.ts) reads, for providers this manifest lists. */
const VOICE_PROVIDER_KEYS: Partial<Record<STTProvider | TTSProvider, string>> = {
  'soniox': 'SONIOX_API_KEY',
  'deepgram': 'DEEPGRAM_API_KEY',
  'deepgram-flux': 'DEEPGRAM_API_KEY',
  'groq-whisper': 'GROQ_API_KEY',
  'groq-orpheus': 'GROQ_API_KEY',
  'openai': 'OPENAI_API_KEY',
  'openai-whisper': 'OPENAI_API_KEY',
}

/**
 * Return the required keys that are missing from the given env (default process.env).
 * With `voice` (the resolved getDirectConfig providers), the STT/TTS key follows the providers in
 * use instead of the Soniox default, so an OSBORN_STT_PROVIDER=deepgram machine asks for Deepgram.
 */
export function missingRequiredEnv(
  env: NodeJS.ProcessEnv = process.env,
  voice?: { stt: STTProvider; tts: TTSProvider },
): string[] {
  const keys = new Set(REQUIRED_AGENT_ENV_KEYS)
  if (voice) {
    keys.delete('SONIOX_API_KEY')
    for (const p of [voice.stt, voice.tts]) if (VOICE_PROVIDER_KEYS[p]) keys.add(VOICE_PROVIDER_KEYS[p])
  }
  return [...keys].filter((k) => !env[k])
}

/**
 * Keys a user may add/rotate live (mid-session, no reboot) via the /secrets
 * endpoint. These are read by osborn's OWN code (not baked into a plugin SDK at
 * import time), so writing process.env[KEY] + persisting to the volume takes
 * effect on the next read — see secrets-store.ts. This is the allowlist: the
 * /secrets endpoint rejects any key not in this set, so a user can never inject
 * platform/infra keys (FLY_*, LIVEKIT_*, SMITHERY_API_KEY, tokens, etc.).
 *
 * Mirrors the scope:'user' entries in frontend/src/lib/platform-env.ts.
 */
export const USER_SECRET_KEYS: string[] = [
  'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY',
  'RECALL_API_KEY',
  'RECALL_REGION',
  // NOTE: the model-routing keys (OSBORN_FORCE_PROVIDER / OSBORN_FALLBACK_MODEL)
  // are deliberately NOT here — every key in this list is user-writable, because
  // /secrets authenticates with the machine's sync token, which the machine's USER
  // holds. They are set on the Fly machine config instead and read at boot; see
  // the trust-boundary note on setMachineEnv (frontend/src/lib/machines.ts).
]


/** An off-by-default feature flag: on only for on, 1 or true (any case). */
export const envFlagOn = (value: string | undefined): boolean => /^(on|1|true)$/i.test(String(value ?? '').trim())

/** An on-by-default feature flag: off only for off, 0, false or no (any case). */
export const envFlagUnlessOff = (value: string | undefined): boolean => !/^(off|0|false|no)$/i.test(String(value ?? '').trim())

/** A finite whole-number setting (digits only, surrounding spaces ignored), else undefined (a ~400-digit string overflows to Infinity). */
export function envWholeNumber(value: string | undefined): number | undefined {
  const v = String(value ?? '').trim()
  if (!/^\d+$/.test(v)) return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

/** Largest accepted AEC warm-up override in ms; anything above is treated as invalid. */
const AEC_WARMUP_MAX_MS = 60_000

/** OSBORN_AEC_WARMUP_MS: a whole number of ms in 0..AEC_WARMUP_MAX_MS, else undefined (leave the SDK default). */
export function parseAecWarmupMs(value: string | undefined): number | undefined {
  const n = envWholeNumber(value)
  return n !== undefined && n <= AEC_WARMUP_MAX_MS ? n : undefined
}

/** True if `key` is a user-manageable secret (allowlisted for /secrets writes). */
export function isUserSecretKey(key: string): boolean {
  return USER_SECRET_KEYS.includes(key)
}

/**
 * OSBORN_INTERRUPTION_MODE: the LiveKit interruption detector. Default 'vad' (the 1100 ms / 2 word rule decides;
 * the adaptive classifier otherwise holds STT text and calls overlaps backchannel, #720). 'adaptive' restores the
 * SDK's implicit choice (undefined = auto-detect).
 */
export function parseInterruptionMode(value: string | undefined): 'vad' | undefined {
  return String(value ?? '').trim().toLowerCase() === 'adaptive' ? undefined : 'vad'
}

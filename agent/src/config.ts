import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync, chmodSync, realpathSync, lstatSync, readlinkSync } from 'fs'
import { homedir } from 'os'
import { dirname, join, resolve } from 'path'
import { Document, isMap, parse, parseDocument, stringify } from 'yaml'
import type { McpServerConfig } from './claude-handler.js'
import { cleanTurnText } from './content/transcript-sanitizer.js'
import { projectPathToSlug } from './session-access.js'
import { DEFAULT_APPROVAL_MODE, isApprovalMode, type ApprovalMode } from './approval-policy.js'

// Config file paths
const CONFIG_DIR = join(homedir(), '.osborn')
const CONFIG_FILE = join(CONFIG_DIR, 'config.yaml')

// Voice mode — pipeline only
export type VoiceMode = 'pipeline'

// Legacy type aliases — kept for backward compatibility with session metadata
export type EditMode = 'read-only' | 'edit'
export type AgentMode = 'plan' | 'execute' | 'research'

// STT provider options
export type STTProvider = 'soniox' | 'deepgram' | 'deepgram-flux' | 'groq-whisper' | 'openai-whisper'

// TTS provider options
export type TTSProvider = 'soniox' | 'openai' | 'deepgram' | 'groq-orpheus' | 'fishaudio' | 'rime'

// Pipeline mode configuration (STT → Claude + parallel fast brain → TTS)
export interface DirectConfig {
  stt?: {
    provider?: STTProvider
    model?: string
    language?: string
  }
  tts?: {
    provider?: TTSProvider
    model?: string
    voice?: string
  }
}

export interface OsbornConfig {
  // Working directory for the coding agent
  workingDirectory?: string

  // MCP servers configuration
  mcpServers?: Record<string, McpServerConfigYaml>

  // Voice mode (pipeline only)
  voiceMode?: VoiceMode

  // STT/TTS provider config — admin-owned, not written to config.yaml
  direct?: DirectConfig

  // Tool approval mode (#364), set from the app; applies to browser and phone calls.
  approvalMode?: ApprovalMode

  // Lets recall reach other projects' history (#657); off when unset. No UI toggle yet: edit the file.
  crossProjectRecall?: boolean

  // Per-project privacy mode (#663), keyed by absolute project folder: { "/abs/folder": { mode: public, since: "<ISO time>" } }.
  projectModes?: Record<string, { mode?: string; since?: string; repo?: string }>
}

/** The config.yaml `projectModes` entry for this folder; throws when the file is unreadable. */
const projectEntry = (cwd: string, file: string) => (parse(readFileSync(file, 'utf-8')) as OsbornConfig | null)?.projectModes?.[resolve(cwd)]

/**
 * When the project was switched to public mode (config.yaml `projectModes`), as an ISO time; undefined
 * means incognito (the default, also for a missing or unreadable `since`). Follow-through files only
 * items recorded after this time, so switching never back-fills what piled up while incognito.
 */
export function readPublicSince(cwd: string, file = CONFIG_FILE): string | undefined {
  try {
    const m = projectEntry(cwd, file)
    return m?.mode === 'public' && typeof m.since === 'string' ? new Date(m.since).toISOString() : undefined
  } catch {
    return undefined
  }
}

/**
 * Why a `projectModes` entry that is not plainly incognito counts as incognito (#663): an unknown mode, a
 * non-map entry, or `public` with a missing or unparseable `since`. Undefined when there is no entry, the entry
 * is `incognito`, or the project is public. Only for the log line; `readPublicSince` decides the mode.
 */
export function ignoredModeReason(cwd: string, file = CONFIG_FILE): string | undefined {
  try {
    const m = projectEntry(cwd, file) as unknown
    if (m == null || readPublicSince(cwd, file)) return undefined
    if (typeof m !== 'object' || Array.isArray(m)) return 'projectModes entry is not a map'
    const { mode, since } = m as { mode?: unknown; since?: unknown }
    if (mode === undefined || mode === 'incognito') return undefined
    if (mode !== 'public') return `unknown mode ${JSON.stringify(String(mode)).slice(0, 40)}`
    return since === undefined ? 'public mode needs a since time' : 'since is not a valid time'
  } catch {
    return undefined
  }
}

/** The project's linked repo (#685, `projectModes.<dir>.repo`, `owner/name`, validated by the follow-through route); kept when filing is switched off. */
export function readProjectLink(cwd: string, file = CONFIG_FILE): string | undefined {
  try {
    const repo = projectEntry(cwd, file)?.repo
    return typeof repo === 'string' && repo.trim() ? repo.trim() : undefined
  } catch {
    return undefined
  }
}

export type ProjectMode = 'incognito' | 'public'
export const isProjectMode = (m: unknown): m is ProjectMode => m === 'incognito' || m === 'public'

/** The project's privacy mode as the picker shows it (#688): public only when `readPublicSince` says so. */
export function projectModeOf(cwd: string, file = CONFIG_FILE): ProjectMode {
  return readPublicSince(cwd, file) ? 'public' : 'incognito'
}

/** The saved cross-project recall opt-in (config.yaml `crossProjectRecall`); false when unset or unreadable. */
export function readCrossProjectRecall(file = CONFIG_FILE): boolean {
  try {
    return (parse(readFileSync(file, 'utf-8')) as OsbornConfig | null)?.crossProjectRecall === true
  } catch {
    return false
  }
}

/** Saves the cross-project recall switch (Settings, #657); false when config.yaml could not be written. */
export function writeCrossProjectRecall(on: boolean, configFile = CONFIG_FILE): boolean {
  return editConfigDoc((doc) => doc.set('crossProjectRecall', on), 'cross-project recall', configFile)
}

/** The saved approval mode (config.yaml `approvalMode`); 'ask' when unset or unreadable. */
export function readApprovalMode(file = CONFIG_FILE): ApprovalMode {
  try {
    const mode = (parse(readFileSync(file, 'utf-8')) as OsbornConfig | null)?.approvalMode
    return isApprovalMode(mode) ? mode : DEFAULT_APPROVAL_MODE
  } catch {
    return DEFAULT_APPROVAL_MODE
  }
}

/**
 * Edits config.yaml through `edit`. The YAML document is edited in
 * place, so every other key and its comments survive, and the file keeps its
 * permissions. Written to a temp file and renamed, so a crash never leaves a
 * half-written config. Refuses (false) when the existing file cannot be
 * parsed or is not a mapping, rather than overwrite it.
 */
function editConfigDoc(edit: (doc: Document) => void, what: string, configFile = CONFIG_FILE): boolean {
  try {
    // A symlinked config (dotfiles repo) is written through to its target; the link stays.
    let file = configFile
    try {
      if (lstatSync(configFile).isSymbolicLink()) {
        file = existsSync(configFile) ? realpathSync(configFile) : resolve(dirname(configFile), readlinkSync(configFile))
      }
    } catch { /* no file yet */ }
    let doc = new Document({})
    let fileMode = 0o600
    if (existsSync(file)) {
      doc = parseDocument(readFileSync(file, 'utf-8'))
      if (doc.errors.length) return false
      if (doc.contents !== null && !isMap(doc.contents)) return false
      if (doc.contents === null) doc.contents = doc.createNode({}) as typeof doc.contents
      fileMode = statSync(file).mode & 0o777
    } else {
      mkdirSync(dirname(file), { recursive: true })
    }
    edit(doc)
    const tmp = `${file}.tmp-${process.pid}`
    writeFileSync(tmp, String(doc), { encoding: 'utf-8', mode: fileMode })
    chmodSync(tmp, fileMode)
    renameSync(tmp, file)
    return true
  } catch (err) {
    console.error(`❌ Failed to save ${what}: ${(err as Error).message}`)
    return false
  }
}

export function writeApprovalMode(mode: ApprovalMode, configFile = CONFIG_FILE): boolean {
  return editConfigDoc((doc) => doc.set('approvalMode', mode), 'approval mode', configFile)
}

/**
 * Saves a project's privacy mode (#663, #688). Public records `since` now, so switching never back-fills
 * what piled up while incognito; incognito removes the entry (the default) but keeps a linked repo (#685).
 * `link` (public only) is the owner's confirmed repo (#685): saved as the link, keeping an earlier `since`.
 */
export function writeProjectMode(cwd: string, mode: ProjectMode, configFile = CONFIG_FILE, now = new Date(), link?: string): boolean {
  const dir = resolve(cwd)
  const repo = link ?? readProjectLink(dir, configFile)
  const since = readPublicSince(dir, configFile)
  return editConfigDoc((doc) => {
    if (mode === 'public') {
      if (since && !link) return
      if (!isMap(doc.get('projectModes'))) doc.set('projectModes', doc.createNode({}))
      doc.setIn(['projectModes', dir], doc.createNode({ mode: 'public', since: since ?? now.toISOString(), ...(repo ? { repo } : {}) }))
    } else if (doc.hasIn(['projectModes', dir])) {
      if (repo) doc.setIn(['projectModes', dir], doc.createNode({ mode: 'incognito', repo }))
      else doc.deleteIn(['projectModes', dir])
    }
  }, 'project privacy mode', configFile)
}

/** `owner/name` as GitHub spells it. */
export const isRepoSlug = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s) && !s.includes('..')

interface McpServerConfigYaml {
  enabled?: boolean
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string // For SSE/HTTP transport
  transport?: 'stdio' | 'sse' | 'http'
}

// ============================================================
// MCP SERVER CATALOG - Known MCP servers with metadata
// ============================================================

export interface McpCatalogEntry {
  name: string
  description: string
  serverKey: string
  category: 'code' | 'web' | 'data' | 'utility'
  // stdio transport (local)
  command?: string
  args?: string[]
  env?: Record<string, string>
  requiredEnvVars?: string[]
  // http/sse transport (cloud-hosted)
  transport?: 'stdio' | 'http' | 'sse'
  url?: string
  headers?: Record<string, string>
  requiredHeaders?: string[] // env var names needed for headers
}

export const MCP_CATALOG: McpCatalogEntry[] = [
  // ── Cloud-hosted via Smithery Connect (no local install) ──────
  // URLs are Smithery proxy endpoints: api.smithery.ai/connect/{namespace}/{connectionId}/mcp
  // Note: Claude Agent SDK's type:'http' has a known bug (#18296) that forces OAuth on all
  // HTTP MCP servers, so these are connected via in-process proxy (smithery-proxy.ts) as type:'sdk'.
  {
    name: 'GitHub', description: 'Repos, issues, PRs, code search (40 tools)',
    serverKey: 'github', category: 'code',
    transport: 'http',
    url: 'https://api.smithery.ai/connect/deer-y2fs/github-87nz/mcp',
    requiredHeaders: ['SMITHERY_API_KEY'],
  },
  {
    name: 'YouTube', description: 'Video search, transcripts, channels, playlists (7 tools)',
    serverKey: 'youtube', category: 'web',
    transport: 'http',
    url: 'https://api.smithery.ai/connect/deer-y2fs/youtube-mcp-sfiorini-TRmB/mcp',
    requiredHeaders: ['SMITHERY_API_KEY'],
  },
  // ── Local (stdio) ────────────────────────────────────────────
  {
    name: 'Filesystem', description: 'Access directories outside working dir',
    serverKey: 'filesystem', category: 'utility',
    command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
  },
  {
    name: 'Playwright', description: 'Browser automation & web scraping',
    serverKey: 'playwright', category: 'web',
    command: 'npx', args: ['-y', '@anthropic-ai/mcp-server-playwright'],
  },
]

export interface McpServerStatus {
  serverKey: string
  name: string
  description: string
  category: McpCatalogEntry['category']
  transport: 'stdio' | 'http' | 'sse'
  enabled: boolean
  available: boolean        // false when requiredEnvVars are missing
  missingEnvVars?: string[] // which env vars are missing
  source: 'catalog' | 'config' // where the definition came from
}

// Default config template
// Note: workingDirectory is intentionally OMITTED here. Baking process.cwd() into the
// default config at module-load time freezes whatever directory osborn happened to be
// invoked from on first boot — which on cloud sandboxes can be the npm install dir
// (`/usr/local/nvm/.../osborn`) and gets persisted to ~/.osborn/config.yaml forever.
// Leaving it undefined lets the runtime self-heal in index.ts resolve it on every boot
// from OSBORN_CWD → process.cwd() at the actual time the agent starts.
// ============================================================
// PROVIDER DEFAULTS — Single source of truth for STT and TTS.
// To switch provider: change `provider` (and model/voice) here.
// All alternatives are listed as comments. Env vars override without redeploy:
//   STT:       OSBORN_STT_PROVIDER, OSBORN_STT_MODEL, OSBORN_STT_LANGUAGE
//   TTS:       OSBORN_TTS_PROVIDER, OSBORN_TTS_MODEL, OSBORN_TTS_VOICE
// These are admin-owned defaults — NOT written to config.yaml on disk.
// ============================================================
const DEFAULT_CONFIG: OsbornConfig = {
  voiceMode: 'pipeline',
  direct: {
    stt: {
      // ── Active ─────────────────────────────────────────────────────────────
      provider: 'soniox',
      model: 'stt-rt-v4',
      // Semantic endpointing — ML model holds on incomplete thoughts, commits on
      // natural sentence ends. ~60% cheaper than nova-3 ($0.0017 vs $0.0043/min).
      // Needs SONIOX_API_KEY. See voice-io.ts createSTT for tuning params.
      //
      // ── Alternatives ───────────────────────────────────────────────────────
      // provider: 'deepgram', model: 'nova-3'
      //   Silence-based endpointing (550ms). Fast, reliable. $0.0043/min.
      // provider: 'deepgram-flux', model: 'flux-general-en'
      //   ML turn detection (server-side). Flux V2 has 30s silent keepalive bug.
      // provider: 'groq-whisper', model: 'whisper-large-v3-turbo'
      //   Batch STT via Groq (very fast). Requires VAD for turn detection.
      // provider: 'openai-whisper', model: 'whisper-1'
      //   Batch STT via OpenAI. Requires VAD. $0.006/min.
    },
    tts: {
      // ── Active ─────────────────────────────────────────────────────────────
      provider: 'soniox',
      model: 'tts-rt-v1',
      voice: 'Victoria',
      // WebSocket streaming, clean abort, speed control 0.7–1.3x, ~$4–16/M chars.
      // Victoria = en-GB female, refined. Also: Isla (en-GB, lively), Maya (en-US female).
      //
      // ── Alternatives ───────────────────────────────────────────────────────
      // provider: 'openai', model: 'tts-1-hd', voice: 'fable'
      //   $30/M chars, ~500ms TTFB, HTTP streaming. 6 voices.
      // provider: 'openai', model: 'tts-1', voice: 'fable'
      //   $15/M chars, slightly lower quality, same voices.
      // provider: 'deepgram', model: 'aura-2-asteria-en'
      //   $15/M chars, ~100ms TTFB, WebSocket. Voices: asteria luna stella hera orion arcas perseus angus orpheus.
      // provider: 'rime', model: 'mistv3', voice: 'cove'
      //   $30/M chars, 37ms TTFB, WebSocket (clean abort). Voices: aurora ember cove. Needs RIME_API_KEY.
      // provider: 'fishaudio', model: 's2-pro', voice: '<voice-id>'
      //   $15/M chars, voice cloning, HTTP streaming. Needs FISH_AUDIO_API_KEY.
      // provider: 'groq-orpheus', model: 'canopylabs/orpheus-v1-english', voice: 'autumn'
      //   $22/M chars, fast (Groq chips). Voices: autumn diana hannah austin daniel troy.
    },
  },
  mcpServers: {
    // ─────────────────────────────────────────────────────────────────────────
    // MCP Servers for Read-Only Plan Mode
    // These extend Claude's capabilities with external tools
    // Enable by setting 'enabled: true' and providing required env vars
    // ─────────────────────────────────────────────────────────────────────────

    // GitHub MCP - Repository browsing, issues, PRs, code search
    // Read-only tools: get_file_contents, list_issues, get_issue, list_pull_requests,
    //                  get_pull_request, search_repositories, search_code, get_commit, list_commits
    // Edit tools (blocked in read-only mode): create_issue, create_pull_request, push_files, etc.
    // github: {
    //   enabled: true,
    //   command: 'npx',
    //   args: ['-y', '@modelcontextprotocol/server-github'],
    //   env: {
    //     GITHUB_PERSONAL_ACCESS_TOKEN: '${GITHUB_TOKEN}',
    //   },
    // },

    // YouTube MCP - Fetch video transcripts for analysis
    // Read-only tools: get_transcript
    // Requires: yt-dlp installed (brew install yt-dlp or pip install yt-dlp)
    // youtube: {
    //   enabled: true,
    //   command: 'npx',
    //   args: ['mcp-youtube'],
    // },

    // Filesystem MCP - Access to specific directories
    // Read-only tools: read_file, list_directory, get_file_info
    // Edit tools (blocked in read-only mode): write_file, create_directory, delete_file
    // filesystem: {
    //   enabled: true,
    //   command: 'npx',
    //   args: ['-y', '@modelcontextprotocol/server-filesystem', '/allowed/path'],
    // },
  },
}

/**
 * Resolve environment variable references in a string
 * e.g., "${GITHUB_TOKEN}" becomes the value of process.env.GITHUB_TOKEN
 */
function resolveEnvVar(value: string): string {
  return value.replace(/\$\{([^}]+)\}/g, (_, envVar) => {
    return process.env[envVar] || ''
  })
}

/**
 * Resolve environment variables in an object of strings
 */
function resolveEnvVars(env?: Record<string, string>): Record<string, string> | undefined {
  if (!env) return undefined
  const resolved: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    resolved[key] = resolveEnvVar(value)
  }
  return resolved
}

/**
 * Load configuration from ~/.osborn/config.yaml
 * Creates default config if it doesn't exist
 */
export function loadConfig(): OsbornConfig {
  // Ensure config directory exists
  if (!existsSync(CONFIG_DIR)) {
    mkdirSync(CONFIG_DIR, { recursive: true })
    console.log(`📁 Created config directory: ${CONFIG_DIR}`)
  }

  // Create default config if it doesn't exist.
  // Exclude `direct` (STT/TTS) — admin-owned, not user config on disk.
  // Writing them to disk causes the file to permanently override npm package updates.
  if (!existsSync(CONFIG_FILE)) {
    const { direct: _d, ...persistable } = DEFAULT_CONFIG
    writeFileSync(CONFIG_FILE, stringify(persistable), 'utf-8')
    console.log(`📝 Created default config: ${CONFIG_FILE}`)
    return DEFAULT_CONFIG
  }

  // Load and parse config
  try {
    const content = readFileSync(CONFIG_FILE, 'utf-8')
    const config = parse(content) as OsbornConfig
    console.log(`📋 Loaded config from: ${CONFIG_FILE}`)
    return config
  } catch (err) {
    console.error(`❌ Failed to load config: ${(err as Error).message}`)
    return DEFAULT_CONFIG
  }
}

/**
 * Get enabled MCP servers in the format expected by Claude Agent SDK
 */
export function getMcpServers(config: OsbornConfig): Record<string, McpServerConfig> {
  const servers: Record<string, McpServerConfig> = {}

  if (!config.mcpServers) {
    return servers
  }

  for (const [name, serverConfig] of Object.entries(config.mcpServers)) {
    // Skip disabled servers
    if (serverConfig.enabled === false) {
      continue
    }

    // Build the McpServerConfig for Claude Agent SDK
    if (serverConfig.command) {
      servers[name] = {
        command: serverConfig.command,
        args: serverConfig.args,
        env: resolveEnvVars(serverConfig.env),
      }
    } else if (serverConfig.url) {
      servers[name] = {
        type: (serverConfig.transport || 'http') as 'http' | 'sse',
        url: serverConfig.url,
      }
    }
  }

  return servers
}

/**
 * Get list of enabled MCP server names (for display)
 */
export function getEnabledMcpServerNames(config: OsbornConfig): string[] {
  if (!config.mcpServers) return []

  return Object.entries(config.mcpServers)
    .filter(([_, serverConfig]) => serverConfig.enabled !== false && (serverConfig.command || serverConfig.url))
    .map(([name, _]) => name)
}


/**
 * Get voice mode from config (always pipeline)
 */
export function getVoiceMode(_config: OsbornConfig): VoiceMode {
  return 'pipeline'
}

/**
 * Get pipeline mode config with defaults merged
 */
export function getDirectConfig(_config: OsbornConfig): Required<DirectConfig> {
  const defaults = DEFAULT_CONFIG.direct!

  // STT/TTS settings are admin-owned defaults — they live in DEFAULT_CONFIG only.
  // config.yaml is intentionally NOT consulted here: writing provider settings
  // to the volume creates a stale file that permanently overrides npm updates.
  // To override without a redeploy, set OSBORN_STT_PROVIDER / OSBORN_TTS_PROVIDER
  // / OSBORN_TTS_VOICE / OSBORN_STT_MODEL / OSBORN_TTS_MODEL on the machine.
  return {
    stt: {
      provider: (process.env.OSBORN_STT_PROVIDER || defaults.stt!.provider!) as STTProvider,
      model: process.env.OSBORN_STT_MODEL || defaults.stt!.model,
      language: process.env.OSBORN_STT_LANGUAGE || 'en',
    },
    tts: {
      provider: (process.env.OSBORN_TTS_PROVIDER || defaults.tts!.provider!) as TTSProvider,
      model: process.env.OSBORN_TTS_MODEL || defaults.tts!.model,
      voice: process.env.OSBORN_TTS_VOICE || defaults.tts!.voice,
    },
  }
}

/**
 * Save config to file
 */
export function saveConfig(config: OsbornConfig): void {
  try {
    const yaml = stringify(config)
    writeFileSync(CONFIG_FILE, yaml, 'utf-8')
    console.log(`💾 Saved config to: ${CONFIG_FILE}`)
  } catch (err) {
    console.error(`❌ Failed to save config: ${(err as Error).message}`)
  }
}

/**
 * Get MCP tool patterns for allowedTools based on configured servers
 * Returns wildcard patterns like 'mcp__github__.*' for each enabled server
 */
export function getMcpToolPatterns(config: OsbornConfig): string[] {
  if (!config.mcpServers) return []

  return Object.entries(config.mcpServers)
    .filter(([_, serverConfig]) => serverConfig.enabled !== false && (serverConfig.command || serverConfig.url))
    .map(([name, _]) => `mcp__${name}__*`)
}

/**
 * Get MCP server status list — merges catalog entries with user config.
 * Checks env var availability so the UI can show disabled toggles.
 */
export function getMcpServerStatusList(config: OsbornConfig): McpServerStatus[] {
  const result: McpServerStatus[] = []
  const seenKeys = new Set<string>()

  // 1. Catalog entries — enriched with user config overrides
  for (const entry of MCP_CATALOG) {
    seenKeys.add(entry.serverKey)
    const userConfig = config.mcpServers?.[entry.serverKey]
    const transport = entry.transport || 'stdio'

    // Check required env vars (stdio) or required headers (http/sse)
    const requiredVars = transport === 'stdio'
      ? (entry.requiredEnvVars || [])
      : (entry.requiredHeaders || [])
    const missingVars = requiredVars.filter(v => !process.env[v])
    const available = missingVars.length === 0

    result.push({
      serverKey: entry.serverKey,
      name: entry.name,
      description: entry.description,
      category: entry.category,
      transport,
      enabled: userConfig?.enabled === true,
      available,
      missingEnvVars: missingVars.length > 0 ? missingVars : undefined,
      source: 'catalog',
    })
  }

  // 2. User-config-only entries (not in catalog)
  if (config.mcpServers) {
    for (const [key, serverConfig] of Object.entries(config.mcpServers)) {
      if (seenKeys.has(key)) continue
      if (!serverConfig.command && !serverConfig.url) continue
      const transport = serverConfig.transport || (serverConfig.url ? 'http' : 'stdio')

      result.push({
        serverKey: key,
        name: key,
        description: 'Custom MCP server',
        category: 'utility',
        transport,
        enabled: serverConfig.enabled !== false,
        available: true,
        source: 'config',
      })
    }
  }

  return result
}

/**
 * Build McpServerConfig records for a given set of enabled keys.
 * Merges catalog defaults with user config overrides.
 */
export function buildMcpServersForKeys(
  config: OsbornConfig,
  enabledKeys: string[]
): Record<string, McpServerConfig> {
  const servers: Record<string, McpServerConfig> = {}

  for (const key of enabledKeys) {
    // Try catalog first
    const catalogEntry = MCP_CATALOG.find(e => e.serverKey === key)
    // Then user config
    const userConfig = config.mcpServers?.[key]

    if (catalogEntry) {
      const transport = userConfig?.transport || catalogEntry.transport || 'stdio'
      if (transport === 'http' || transport === 'sse') {
        const resolvedHeaders = resolveEnvVars(catalogEntry.headers)
        const config: any = {
          type: transport,
          url: userConfig?.url || catalogEntry.url!,
        }
        if (resolvedHeaders && Object.keys(resolvedHeaders).length > 0) {
          config.headers = resolvedHeaders
        }
        console.log(`🔌 MCP config for ${key}:`, JSON.stringify(config))
        servers[key] = config
      } else {
        servers[key] = {
          command: userConfig?.command || catalogEntry.command!,
          args: userConfig?.args || catalogEntry.args,
          env: resolveEnvVars(userConfig?.env || catalogEntry.env),
        }
      }
    } else if (userConfig?.command) {
      servers[key] = {
        command: userConfig.command,
        args: userConfig.args,
        env: resolveEnvVars(userConfig.env),
      }
    } else if (userConfig?.url) {
      servers[key] = {
        type: (userConfig.transport || 'http') as 'http' | 'sse',
        url: userConfig.url,
      }
    }
  }

  return servers
}

// ============================================================
// SESSION MANAGEMENT - For resuming previous conversations
// ============================================================

import * as readline from 'readline'
import { createReadStream, statSync, readdirSync, openSync, readSync, closeSync } from 'fs'

/**
 * Session metadata for listing available sessions
 */
export interface SessionInfo {
  sessionId: string
  projectPath: string
  timestamp: Date
  lastMessage?: string
  /** Clean session topic: Claude Code's ai-title if present, else the first real user turn. */
  title?: string
  messageCount: number
  filePath: string
}

/**
 * Get the .claude projects directory
 */
export function getClaudeProjectsDir(): string {
  return join(homedir(), '.claude', 'projects')
}

/**
 * Get the session storage directory for a specific project
 */
export function getSessionDir(projectPath: string): string {
  const claudeFolderName = projectPathToSlug(projectPath)
  return join(getClaudeProjectsDir(), claudeFolderName)
}

/**
 * List all available sessions for the current project
 */
export async function listSessions(projectPath?: string): Promise<SessionInfo[]> {
  const targetPath = projectPath || process.cwd()
  const sessionDir = getSessionDir(targetPath)

  if (!existsSync(sessionDir)) {
    return []
  }

  const files = readdirSync(sessionDir)
  // Session files are UUIDs ending in .jsonl (no dashes except in UUID itself)
  const sessionFiles = files.filter(f =>
    f.endsWith('.jsonl') &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i.test(f)
  )

  const sessions: SessionInfo[] = []

  for (const file of sessionFiles) {
    const sessionId = file.replace('.jsonl', '')

    const filePath = join(sessionDir, file)

    try {
      const stats = statSync(filePath)
      // Only include non-empty sessions with real conversation (> 2 messages)
      if (stats.size > 0) {
        const info = await getSessionPreview(filePath, stats.size)
        if (info.messageCount > 2) {
          sessions.push({
            sessionId,
            projectPath: targetPath,
            timestamp: stats.mtime,
            lastMessage: info.lastMessage,
            title: info.title,
            messageCount: info.messageCount,
            filePath,
          })
        }
      }
    } catch {
      // Skip invalid sessions
    }
  }

  // Sort by timestamp, most recent first
  sessions.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())

  return sessions
}

/** Preview fields derived from a session JSONL (see getSessionPreview). */
export interface SessionPreview {
  /** Last real user turn, sanitized THEN truncated to 100 chars. */
  lastMessage?: string
  /** ai-title if present, else the first real user turn (sanitized, 120 chars). */
  title?: string
  /** Conversation turns: user turns with real text + assistant messages with text. */
  messageCount: number
  /** Timestamp of the first record carrying one. */
  firstTs?: string
  /** Timestamp of the last REAL user/assistant turn (not file mtime). */
  lastActivityAt?: string
  /** messageCount counts the whole file (a small file); otherwise it is a sampled lower bound. */
  exact?: boolean
}

interface PreviewAcc {
  count: number
  lastUser?: string
  firstUser?: string
  aiTitle?: string
  firstTs?: string
  lastTs?: string
  anyTs?: string // last timestamp on any record (tool results included)
  /** message.id of the last counted assistant record (split messages count once). */
  lastAsstId?: string
}

/** A large session's list preview reads this much from the start and from the end of the file. */
const PREVIEW_HEAD = 64 * 1024
const PREVIEW_TAIL = 128 * 1024
const PREVIEW_LAST_CHARS = 100
const PREVIEW_TITLE_CHARS = 120
/** How far a large-file preview reads past its head/tail samples when they hold no user turn. */
const PREVIEW_WIDEN = 4 * 1024 * 1024

/** User-entry text: string content, or the text parts of an array that is not a tool_result. */
export function previewUserText(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  if (content[0]?.type === 'tool_result') return null
  const texts = content.filter((p: any) => p?.type === 'text' && typeof p.text === 'string').map((p: any) => p.text)
  return texts.length ? texts.join('\n') : null
}

/**
 * Fold one parsed JSONL entry into the preview accumulator. ONE definition shared
 * by the small-file and the head/tail paths (UI#1: the old counter incremented on
 * every user/assistant record, i.e. tool round-trips and split assistant chunks).
 * Text is sanitized by the shared transcript sanitizer BEFORE truncation, so a
 * wrapped turn ([INTERRUPTED] puts the user's words last) still yields its words
 * and a notice-only turn ([favorited], [SYSTEM], ...) is not a title or a turn.
 */
function accumulatePreviewEntry(acc: PreviewAcc, entry: any): void {
  if (!entry || typeof entry !== 'object') return
  if (!acc.firstTs && typeof entry.timestamp === 'string' && entry.timestamp) acc.firstTs = entry.timestamp
  if (typeof entry.timestamp === 'string' && entry.timestamp) acc.anyTs = entry.timestamp
  if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string') {
    const t = cleanTurnText(entry.aiTitle, 'assistant')
    if (t) acc.aiTitle = t.substring(0, PREVIEW_TITLE_CHARS)
    return
  }
  if (entry.isMeta) return
  if (entry.type === 'user') {
    const raw = previewUserText(entry.message?.content)
    if (raw === null) return
    const clean = cleanTurnText(raw, 'user')
    if (!clean) return
    acc.count++
    acc.lastAsstId = undefined
    if (acc.firstUser === undefined) acc.firstUser = clean.substring(0, PREVIEW_TITLE_CHARS)
    acc.lastUser = clean.substring(0, PREVIEW_LAST_CHARS)
    if (typeof entry.timestamp === 'string' && entry.timestamp) acc.lastTs = entry.timestamp
  } else if (entry.type === 'assistant') {
    const content = entry.message?.content
    const hasText = typeof content === 'string'
      ? content.trim().length > 0
      : Array.isArray(content) && content.some((p: any) => p?.type === 'text' && typeof p.text === 'string' && p.text.trim())
    if (!hasText) return
    const id = typeof entry.message?.id === 'string' ? entry.message.id : undefined
    if (!(id && id === acc.lastAsstId)) acc.count++
    acc.lastAsstId = id
    if (typeof entry.timestamp === 'string' && entry.timestamp) acc.lastTs = entry.timestamp
  }
}

/** Parse JSONL text into a preview accumulator. */
function scanPreviewLines(text: string, skipFirstPartial: boolean): PreviewAcc {
  const lines = text.split('\n')
  const acc: PreviewAcc = { count: 0 }
  // A tail slice usually begins mid-line — drop that fragment so JSON.parse
  // doesn't choke on it (and never counts a half-record).
  for (let i = skipFirstPartial ? 1 : 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    try {
      accumulatePreviewEntry(acc, JSON.parse(line))
    } catch {
      // skip malformed / partial line
    }
  }
  return acc
}

/** Fold every record of a session file into a preview accumulator (exact counts; streams, never loads the file). */
function scanWholeFile(filePath: string): Promise<PreviewAcc | null> {
  return new Promise<PreviewAcc | null>((resolve) => {
    const acc: PreviewAcc = { count: 0 }
    const rl = readline.createInterface({ input: createReadStream(filePath), crlfDelay: Infinity })
    rl.on('line', (line) => {
      if (!line.trim()) return
      try { accumulatePreviewEntry(acc, JSON.parse(line)) } catch { /* skip */ }
    })
    rl.on('close', () => resolve(acc))
    rl.on('error', () => resolve(null))  // an unreadable file is not a count of 0
  })
}

/**
 * Get a preview of a session (title, last message, turn count, first/last activity).
 *
 * PERF (sub-second-connect initiative): this used to stream and JSON.parse the
 * ENTIRE transcript — which meant the dashboard session list read a 155–323MB
 * JSONL end-to-end per cold load (the ~30s dashboard stall measured in the
 * connect video). The preview only needs (a) enough to clear the ">2 messages"
 * gate and (b) the LAST user message. So: small files are read whole (exact);
 * large files read a bounded HEAD (gate + density sample + first turn/title) +
 * TAIL (last user message, last activity), turning a hundreds-of-MB parse into
 * ~192KB. messageCount becomes a lower bound for large files (the turns in
 * both samples) — it's display-only, and counts BOTH samples because a
 * compacted transcript can have no countable turn in the head at all.
 */
async function getSessionPreview(filePath: string, fileSize?: number): Promise<SessionPreview> {
  const HEAD = PREVIEW_HEAD
  const TAIL = PREVIEW_TAIL
  try {
    const size = fileSize ?? statSync(filePath).size
    if (size <= HEAD + TAIL) {
      // Small enough to read whole — exact count + last message (cheap).
      const whole = (await scanWholeFile(filePath)) ?? { count: 0 }
      return {
        lastMessage: whole.lastUser,
        title: whole.aiTitle ?? whole.firstUser,
        messageCount: whole.count,
        firstTs: whole.firstTs,
        lastActivityAt: whole.lastTs,
        exact: true,
      }
    }

    // Large file: bounded head + tail only.
    const fd = openSync(filePath, 'r')
    try {
      const headBuf = Buffer.alloc(HEAD)
      const hn = readSync(fd, headBuf, 0, HEAD, 0)
      const tailBuf = Buffer.alloc(TAIL)
      const tn = readSync(fd, tailBuf, 0, TAIL, Math.max(0, size - TAIL))
      const head = scanPreviewLines(headBuf.toString('utf8', 0, hn), false)
      const tail = scanPreviewLines(tailBuf.toString('utf8', 0, tn), true)
      // Samples with no user turn (a cut-off huge line, a tail of tool calls) widen once.
      let widened: PreviewAcc | undefined
      if (!tail.lastUser || !(tail.aiTitle ?? head.aiTitle ?? head.firstUser)) {
        const start = Math.max(0, size - TAIL - PREVIEW_WIDEN)
        const buf = Buffer.alloc(size - start)
        const n = readSync(fd, buf, 0, size - start, start)
        widened = scanPreviewLines(buf.toString('utf8', 0, n), start > 0)
      }
      const lastMessage = tail.lastUser ?? widened?.lastUser ?? head.lastUser
      // A lower bound: the turns in both samples, floored at 3 to clear the list gate.
      const messageCount = Math.max(3, head.count + tail.count)
      return {
        lastMessage,
        title: tail.aiTitle ?? head.aiTitle ?? head.firstUser ?? widened?.aiTitle ?? widened?.firstUser,
        messageCount,
        firstTs: head.firstTs,
        // No dated turn in the tail sample: any dated record there (a tool result), else unset
        // so callers use the file's mtime — never the head sample's turn.
        lastActivityAt: tail.lastTs ?? tail.anyTs,
      }
    } finally {
      closeSync(fd)
    }
  } catch {
    return { messageCount: 0 }
  }
}

/**
 * Get the most recent session ID for the current project
 */
export async function getMostRecentSessionId(projectPath?: string): Promise<string | null> {
  const sessions = await listSessions(projectPath)
  return sessions.length > 0 ? sessions[0].sessionId : null
}

/**
 * Check if a session exists
 */
export function sessionExists(sessionId: string, projectPath?: string): boolean {
  const targetPath = projectPath || process.cwd()
  const sessionDir = getSessionDir(targetPath)
  const sessionFile = join(sessionDir, `${sessionId}.jsonl`)
  return existsSync(sessionFile)
}

// ============================================================
// ALL-PROJECTS SESSION SCANNER — Lists every Claude session on the machine
// ============================================================

export interface ClaudeSessionEntry {
  sessionId: string
  projectSlug: string     // e.g., "-Users-foo-my-project"
  projectPath: string     // reverse slug → original path (best-effort)
  cwd: string             // actual cwd from JSONL first-line metadata
  timestamp: Date         // file mtime (most recent write)
  lastMessage?: string    // last real user message (sanitized, 100 chars)
  title?: string          // ai-title or first real user message (sanitized)
  messageCount: number    // conversation turns (real user turns + assistant text messages)
  firstTs?: string        // first record timestamp (session start)
  lastActivityAt?: string // last real turn's timestamp (a large file's undated tail: any dated record there); unset → mtime
  filePath: string        // full path to the .jsonl file
  fileSize: number        // bytes
}

/**
 * Reverse a project slug back to a path — LAST-RESORT fallback only.
 *
 * Claude's slug encoding (`/` → `-`, `.` → `-`) is LOSSY: you can't tell from a
 * slug whether a given `-` was originally `/`, `.`, or a literal `-` inside a
 * directory name like `pensive-bohr`. So this function cannot reliably
 * round-trip an arbitrary path.
 *
 * Strategy: produce the naive guess (with a small `--` → `/.` improvement for
 * dot-directories like `.claude`), then VALIDATE it with `existsSync`. If the
 * guess doesn't exist, return empty string — that way the caller knows the
 * reverse failed and can fall back cleanly instead of passing a broken path
 * to `child_process.spawn` and crashing with ENOENT.
 *
 * The primary source of cwd is `extractCwd()` which reads the actual cwd from
 * the JSONL file. This function is only reached when that fails.
 */
export function slugToPath(slug: string): string {
  // Naive reverse: leading `-` → `/`, `--` → `/.`, remaining `-` → `/`.
  // The `--` → `/.` pass handles dot-prefixed directories like `.claude`.
  const guess = slug
    .replace(/^-/, '/')
    .replace(/--/g, '/.')
    .replace(/-/g, '/')
  // Validate — lossy encoding means we cannot trust the guess.
  return existsSync(guess) ? guess : ''
}

const UUID_JSONL_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i

/**
 * Extract cwd from the first JSONL entry that carries a `cwd` field.
 *
 * Previously: read only the first 8KB and only accepted `type === 'user'`. That
 * broke for sessions whose first JSONL entry was larger than 8KB — e.g. a
 * `queue-operation` containing pasted email/page text. readline never emits the
 * `line` event for an incomplete final chunk, so the scan finds nothing,
 * `listAllClaudeSessions` falls through to the lossy `slugToPath` reverse, and
 * the mangled path ends up as a `cwd` passed to `child_process.spawn`, producing
 * the misleading "Claude Code executable not found" error (see MEMORY bug #11).
 *
 * Now: stream line-by-line with no byte cap, short-circuit on the first entry
 * with a `cwd` field regardless of `type` (every `user` / `attachment` /
 * `assistant` / `system` entry in a Claude JSONL session carries `cwd`, so the
 * scan finishes in the first few KB of any normal session).
 */
const EXTRACT_CWD_MAX_LINES = 50

export async function extractCwd(filePath: string): Promise<string> {
  return new Promise((resolve) => {
    const fileStream = createReadStream(filePath)
    const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity })
    let resolved = false
    let lines = 0
    const done = (value: string) => {
      if (resolved) return
      resolved = true
      try { rl.close() } catch {}
      try { fileStream.destroy() } catch {}
      resolve(value)
    }
    rl.on('line', (line) => {
      if (resolved) return
      // Capped: an old JSONL with no cwd must not stream whole on connect.
      if (++lines > EXTRACT_CWD_MAX_LINES) return done('')
      if (!line.trim()) return
      try {
        const obj = JSON.parse(line)
        if (typeof obj?.cwd === 'string' && obj.cwd.length > 0) {
          done(obj.cwd)
        }
      } catch {}
    })
    rl.on('close', () => done(''))
    rl.on('error', () => done(''))
  })
}

// In-memory cache for the session list — invalidated on new session creation or import.
// Avoids re-crawling all JSONL files on every agent connect / dashboard load.
// `scanned` is the scan limit the list was built with (Infinity once it covered every file): a
// list built for a small limit must not answer a larger one.
let _sessionListCache: { data: ClaudeSessionEntry[]; expiresAt: number; scanned: number; subagents: boolean } | null = null
const SESSION_LIST_TTL_MS = 300_000

export function invalidateSessionListCache(): void {
  _sessionListCache = null
  _sessionManifest = null  // re-read from disk, as after a restart
}

// ── Persisted session-list manifest (cold-boot dashboard fix) ──
// The in-memory `_sessionListCache` above is wiped on every machine restart, so
// the FIRST dashboard build after a cold boot re-reads every session file's
// head/tail from disk (slow — the "loading spinner on first visit in a while").
// This manifest persists each session's computed preview on the volume, keyed by
// the file's mtime+size, so a cold boot serves unchanged sessions instantly and
// only re-reads the handful that actually changed. Self-correcting: a stale
// (mtime/size-mismatched) entry is simply re-read; deleted files are pruned.
interface SessionManifestEntry {
  mtimeMs: number; size: number; lastMessage?: string; messageCount: number; cwd: string
  title?: string; firstTs?: string; lastActivityAt?: string
  /** messageCount counts the whole file (read whole, or counted in the background); valid while mtime+size match. */
  exact?: boolean
}
interface SessionManifest { v: number; entries: Record<string, SessionManifestEntry> }
// Older manifests are discarded on load. v2: sanitized preview fields. v3: the
// large-file messageCount estimate changed, and unchanged files are never re-read.
// v4: the large-file count is the sampled lower bound. v5: no head fallback for last activity.
// v6: large-file previews widen the window when the samples hold no user turn.
const SESSION_MANIFEST_VERSION = 6
function sessionManifestPath(): string {
  return join(homedir(), '.claude', 'session-manifest.json')
}
// One loaded copy, shared by the listing and the background count so neither saves over the other's entries.
let _sessionManifest: SessionManifest | null = null
function loadSessionManifest(): SessionManifest {
  if (_sessionManifest) return _sessionManifest
  try {
    const raw = readFileSync(sessionManifestPath(), 'utf-8')
    const m = JSON.parse(raw) as SessionManifest
    if (m && m.v === SESSION_MANIFEST_VERSION && m.entries && typeof m.entries === 'object') return (_sessionManifest = m)
  } catch { /* missing / corrupt → start fresh */ }
  return (_sessionManifest = { v: SESSION_MANIFEST_VERSION, entries: {} })
}
function saveSessionManifest(m: SessionManifest): void {
  try {
    const p = sessionManifestPath()
    const tmp = `${p}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(m))
    renameSync(tmp, p)  // atomic swap — a reader never sees a half-written file
  } catch { /* best-effort — a failed manifest write just means the next cold boot re-reads */ }
}

// A large session's list entry is sampled (head + tail), so a 400 MB session reads "9 msgs". A
// background pass counts each such file whole, one at a time, and the next listing serves the real
// number from the manifest. Only the dashboard's /sessions list starts it (never the voice-connect
// sweep), and a file written in the last few minutes is a live session and waits until idle.
const EXACT_COUNT_MAX_BYTES = 1024 * 1024 * 1024
const EXACT_COUNT_QUIET_MS = 5 * 60_000
const EXACT_COUNT_SAVE_MS = 10_000
const exactCountQueue: { filePath: string; mtimeMs: number; size: number }[] = []
async function drainExactCounts(): Promise<void> {
  // The file being counted stays at the head of the queue, so a listing meanwhile cannot queue it again.
  let lastSave = 0, unsaved = false
  for (let job = exactCountQueue[0]; job; job = exactCountQueue[0]) {
    const started = Date.now()
    try {
      const acc = await scanWholeFile(job.filePath)
      const manifest = loadSessionManifest()
      const hit = manifest.entries[job.filePath]
      if (acc && hit && hit.mtimeMs === job.mtimeMs && hit.size === job.size) {
        hit.messageCount = Math.max(acc.count, hit.messageCount)  // the sampled floor keeps a large session listed
        hit.exact = true
        unsaved = true
      }
      // Checked even when this file was skipped, so the last file never strands earlier unsaved counts.
      if (unsaved && (exactCountQueue.length === 1 || Date.now() - lastSave > EXACT_COUNT_SAVE_MS)) {
        saveSessionManifest(manifest)
        lastSave = Date.now()
        unsaved = false
        _sessionListCache = null  // the next listing reads the real counts
      }
      // Pause as long as the pass took before the next file.
      await new Promise((r) => setTimeout(r, Date.now() - started))
    } finally { exactCountQueue.shift() }
  }
}
function queueExactCount(filePath: string, mtimeMs: number, size: number): void {
  if (size <= PREVIEW_HEAD + PREVIEW_TAIL || size > EXACT_COUNT_MAX_BYTES || Date.now() - mtimeMs < EXACT_COUNT_QUIET_MS) return
  if (exactCountQueue.some((j) => j.filePath === filePath)) return
  if (exactCountQueue.push({ filePath, mtimeMs, size }) === 1) void drainExactCounts()
}

/**
 * Scan ALL Claude Code projects for sessions.
 * Returns lightweight metadata for every main session JSONL across all projects.
 * Uses existing getSessionPreview() for last message + message count.
 *
 * @param limit - Max sessions to return (default 100, sorted by recency)
 */
export async function listAllClaudeSessions(limit = 1000, includeSubagents = false, opts: { countInBackground?: boolean } = {}): Promise<ClaudeSessionEntry[]> {
  if (_sessionListCache && Date.now() < _sessionListCache.expiresAt
    && _sessionListCache.scanned >= limit
    && (_sessionListCache.subagents === includeSubagents || (_sessionListCache.scanned === Infinity && !includeSubagents))) {
    const cached = includeSubagents
      ? _sessionListCache.data
      : _sessionListCache.data.filter(s => !s.projectSlug.endsWith('-subagents'))
    return cached.slice(0, limit)
  }
  const projectsDir = getClaudeProjectsDir()
  if (!existsSync(projectsDir)) return []

  // 1. Discover all project folders — skip subagent slugs unless explicitly requested.
  //    Subagent sessions live in {workingDir}/subagents, which slugifies to a folder
  //    ending in "-subagents". Filtering here keeps the session limit budget for
  //    real user sessions and prevents subagent noise from crowding out other projects.
  const projectFolders = readdirSync(projectsDir).filter(name => {
    if (!includeSubagents && name.endsWith('-subagents')) return false
    const fullPath = join(projectsDir, name)
    try { return statSync(fullPath).isDirectory() } catch { return false }
  })

  // 2. Collect all JSONL files with stat info (fast — no file reads yet)
  const candidates: { filePath: string; slug: string; sessionId: string; mtime: Date; size: number }[] = []

  for (const slug of projectFolders) {
    const projectDir = join(projectsDir, slug)
    try {
      const files = readdirSync(projectDir)
      for (const file of files) {
        if (!UUID_JSONL_RE.test(file)) continue
        const fullPath = join(projectDir, file)
        try {
          const stats = statSync(fullPath)
          if (stats.size > 500) { // Skip trivially small files
            candidates.push({
              filePath: fullPath,
              slug,
              sessionId: file.replace('.jsonl', ''),
              mtime: stats.mtime,
              size: stats.size,
            })
          }
        } catch {}
      }
    } catch {}
  }

  // 3. Sort by mtime descending, take top N for detailed reads
  candidates.sort((a, b) => b.mtime.getTime() - a.mtime.getTime())
  const topCandidates = candidates.slice(0, limit)

  // 4. Read metadata in parallel (sequential was ~10ms × N files = seconds at scale).
  //    COLD-BOOT FIX: consult the persisted manifest first — a session whose
  //    file mtime+size is unchanged since last build is served from the manifest
  //    with NO file read. Only changed/new sessions pay the head/tail read. This
  //    is what makes the first dashboard build after a machine restart fast.
  const sessions: ClaudeSessionEntry[] = []
  const manifest = loadSessionManifest()
  let manifestDirty = false

  const results = await Promise.all(
    topCandidates.map(async (c) => {
      const hit = manifest.entries[c.filePath]
      if (hit && hit.mtimeMs === c.mtime.getTime() && hit.size === c.size) {
        // Unchanged since last build — reuse cached preview + cwd, skip the read.
        const preview: SessionPreview = {
          lastMessage: hit.lastMessage, title: hit.title, messageCount: hit.messageCount,
          firstTs: hit.firstTs, lastActivityAt: hit.lastActivityAt,
        }
        if (opts.countInBackground && !hit.exact) queueExactCount(c.filePath, c.mtime.getTime(), c.size)
        return { c, preview, cwd: hit.cwd }
      }
      try {
        const [preview, cwd] = await Promise.all([getSessionPreview(c.filePath, c.size), extractCwd(c.filePath)])
        // Session files only grow: any earlier count stays a floor, however many times the file grows.
        if (hit && c.size >= hit.size) preview.messageCount = Math.max(preview.messageCount, hit.messageCount)
        manifest.entries[c.filePath] = {
          mtimeMs: c.mtime.getTime(), size: c.size,
          lastMessage: preview.lastMessage, messageCount: preview.messageCount, cwd,
          title: preview.title, firstTs: preview.firstTs, lastActivityAt: preview.lastActivityAt, exact: preview.exact,
        }
        manifestDirty = true
        if (opts.countInBackground && !preview.exact) queueExactCount(c.filePath, c.mtime.getTime(), c.size)
        return { c, preview, cwd }
      } catch { return null }
    })
  )

  // Prune manifest entries for files that no longer exist on disk (deleted
  // sessions), keyed off the full candidate set so the manifest can't grow
  // unbounded or resurrect stale rows.
  const liveKeys = new Set(candidates.map(c => c.filePath))
  for (const key of Object.keys(manifest.entries)) {
    if (!liveKeys.has(key)) { delete manifest.entries[key]; manifestDirty = true }
  }
  // An invalidation mid-listing swaps the shared copy: saving this stale one would erase a count the drain just wrote.
  if (manifestDirty && _sessionManifest === manifest) saveSessionManifest(manifest)

  for (const r of results) {
    if (!r) continue
    const { c, preview, cwd } = r
    if (preview.messageCount < 2) continue

      // TWO FIELDS — two distinct purposes. The dashboard uses each for
      // exactly one thing:
      //
      //   `projectPath` ← content cwd from JSONL.
      //     What the session ORIGINALLY recorded as its working directory.
      //     For native fly sessions that's the same as the slug-derived
      //     path. For imported sessions (migrated from sprite, copied from
      //     Codespaces, synced from a Mac) it's the source machine's cwd —
      //     a path that may not exist on this host. The dashboard groups
      //     by this so a user who imported sessions from 4 different
      //     places sees 4 project cards, named after where each came from.
      //
      //   `cwd` ← slug-derived. File LOCATION on disk.
      //     Forwarded to the agent as `workingDirectory` so Claude Code's
      //     `--resume` finds the JSONL — Claude Code looks up sessions
      //     by slug folder, not by content cwd. Always points at the
      //     real on-disk location regardless of what the JSONL records.
      //
      // Why NOT use content cwd for routing too: imported sessions still
      // live in the LOCAL slug after migration. A session whose content
      // cwd is `/workspaces/codespaces-blank` was put in slug `-workspace/`
      // when we synced it onto fly, so `--resume` needs cwd=/workspace to
      // find it. Forwarding the content cwd would send Claude Code to a
      // slug that doesn't exist on this host.
      //
      // Why NOT use slug-derived path for grouping too: that collapses all
      // imported sessions into one "Workspace" card on the dashboard,
      // losing the "this came from Codespaces, that came from sprite"
      // organization the user thinks of when finding old conversations.
      //
      // Each field falls back to the other if its preferred source is
      // empty — slugToPath returns '' for ambiguous slug encodings, and
      // some old JSONL files don't carry a cwd field at all.
      const slugPath = slugToPath(c.slug)
      sessions.push({
        sessionId: c.sessionId,
        projectSlug: c.slug,
        projectPath: cwd || slugPath,    // display / group key (original cwd)
        // The recorded cwd when it encodes to this slug: the lossy decode can name another project (#181).
        cwd: (cwd && projectPathToSlug(cwd) === c.slug ? cwd : '') || slugPath || cwd,  // resume routing (file location)
        timestamp: c.mtime,
        lastMessage: preview.lastMessage,
        title: preview.title,
        messageCount: preview.messageCount,
        firstTs: preview.firstTs,
        lastActivityAt: preview.lastActivityAt,
        filePath: c.filePath,
        fileSize: c.size,
      })
  }

  _sessionListCache = {
    data: sessions, expiresAt: Date.now() + SESSION_LIST_TTL_MS,
    scanned: topCandidates.length < candidates.length ? limit : Infinity, subagents: includeSubagents,
  }
  return sessions.slice(0, limit)
}

/**
 * Session summary for context briefing when switching sessions
 */
export interface SessionSummary {
  sessionId: string
  messageCount: number
  lastMessages: string[]  // Last 3-5 user messages for context
}

/**
 * Get a summary of a session for context briefing
 * Extracts last few messages and mode info for realtime agent
 */
export async function getSessionSummary(
  sessionId: string,
  projectPath: string
): Promise<SessionSummary | null> {
  const sessionDir = getSessionDir(projectPath)
  const filePath = join(sessionDir, `${sessionId}.jsonl`)

  if (!existsSync(filePath)) return null

  // Parse JSONL to extract last messages
  const lastMessages: string[] = []
  const acc: PreviewAcc = { count: 0 }

  return new Promise((resolve) => {
    const fileStream = createReadStream(filePath)
    const rl = readline.createInterface({
      input: fileStream,
      crlfDelay: Infinity,
    })

    rl.on('line', (line) => {
      if (!line.trim()) return

      try {
        // Shared accumulator (L2b): real turns only (no tool round-trips, split
        // assistant messages once) and user text sanitized BEFORE truncation,
        // so notices / injected blocks are neither counted nor summarized.
        const entry = JSON.parse(line)
        const before = acc.count
        accumulatePreviewEntry(acc, entry)
        if (entry?.type === 'user' && acc.count > before && acc.lastUser !== undefined) {
          lastMessages.push(acc.lastUser)
        }
      } catch {
        // Skip malformed lines
      }
    })

    rl.on('close', () => {
      resolve({
        sessionId,
        messageCount: acc.count,
        lastMessages: lastMessages.slice(-5),  // Last 5 user messages
      })
    })

    rl.on('error', () => {
      resolve(null)
    })
  })
}

// ============================================================
// CONVERSATION HISTORY - For context sync on session switch
// ============================================================

/**
 * Represents a single exchange in the conversation
 */
export interface ConversationExchange {
  role: 'user' | 'assistant'
  content: string
  timestamp?: string
}

/**
 * Extract text content from a message (may be string or array of content blocks)
 * Handles both user and assistant messages with tool_use/tool_result blocks
 */
function extractTextContent(content: unknown): string | null {
  if (typeof content === 'string') {
    return content
  }
  if (Array.isArray(content)) {
    // Collect all text blocks, skip tool_use/tool_result/image blocks
    const texts: string[] = []
    for (const block of content) {
      if (block && typeof block === 'object' && 'type' in block) {
        if (block.type === 'text' && 'text' in block) {
          texts.push(String(block.text))
        }
      }
    }
    return texts.length > 0 ? texts.join('\n') : null
  }
  return null
}

/**
 * Get conversation history from a session file
 * Returns the last N exchanges (user/assistant pairs)
 */
export async function getConversationHistory(
  sessionId: string,
  projectPath: string,
  limit: number = 10
): Promise<ConversationExchange[]> {
  const sessionDir = getSessionDir(projectPath)
  const sessionFile = join(sessionDir, `${sessionId}.jsonl`)

  if (!existsSync(sessionFile)) {
    return []
  }

  try {
    const content = readFileSync(sessionFile, 'utf-8')
    const lines = content.trim().split('\n').filter(Boolean)
    const exchanges: ConversationExchange[] = []

    for (const line of lines) {
      try {
        const msg = JSON.parse(line)
        if (msg.isMeta) continue

        // Shared sanitizer (L2b): clean BEFORE truncating, and drop rows with
        // nothing real left (notices, injected blocks, tool_result-only user
        // rows), so they never take one of the `limit` slots.
        if (msg.type === 'user' && msg.message?.content) {
          const raw = previewUserText(msg.message.content)
          const text = raw === null ? null : cleanTurnText(raw, 'user')
          if (text) {
            exchanges.push({
              role: 'user',
              content: text.substring(0, 2000)  // Allow longer content for richer context
            })
          }
        }

        if (msg.type === 'assistant' && msg.message?.content) {
          const raw = extractTextContent(msg.message.content)
          const text = raw === null ? null : cleanTurnText(raw, 'assistant')
          if (text) {
            exchanges.push({
              role: 'assistant',
              content: text.substring(0, 2000)  // Allow longer content for richer context
            })
          }
        }
      } catch {
        // Skip malformed lines
      }
    }

    // Return last N exchanges
    return exchanges.slice(-limit)
  } catch {
    return []
  }
}

// ============================================================
// SESSION METADATA - For persisting mode state with sessions
// ============================================================

/**
 * Session metadata for persisting mode state
 */
export interface SessionMetadata {
  sessionId: string
  lastUpdated: string
  projectPath: string
  messageCount?: number
  lastMessages?: string[]   // Last 5 user messages (truncated to 100 chars)
  summary?: string          // First user message as session topic
  researchDir?: string
  researchArtifacts?: string[]
  // Legacy fields — kept for backward compat with old session metadata
  agentMode?: AgentMode
  editMode?: EditMode
}

/**
 * All sessions metadata storage
 */
interface SessionMetadataStore {
  sessions: Record<string, SessionMetadata>
}

/**
 * Get the session metadata file path for a project
 */
function getSessionMetadataPath(projectPath: string): string {
  const sessionDir = getSessionDir(projectPath)
  return join(sessionDir, '.session-meta.json')
}

/**
 * Load all session metadata for a project
 */
function loadSessionMetadataStore(projectPath: string): SessionMetadataStore {
  const metaPath = getSessionMetadataPath(projectPath)

  if (!existsSync(metaPath)) {
    return { sessions: {} }
  }

  try {
    const content = readFileSync(metaPath, 'utf-8')
    return JSON.parse(content) as SessionMetadataStore
  } catch {
    console.warn(`⚠️ Failed to load session metadata, starting fresh`)
    return { sessions: {} }
  }
}

/**
 * Save session metadata store to disk
 */
function saveSessionMetadataStore(projectPath: string, store: SessionMetadataStore): void {
  const metaPath = getSessionMetadataPath(projectPath)
  const sessionDir = getSessionDir(projectPath)

  // Ensure directory exists
  if (!existsSync(sessionDir)) {
    mkdirSync(sessionDir, { recursive: true })
  }

  try {
    writeFileSync(metaPath, JSON.stringify(store, null, 2), 'utf-8')
  } catch (err) {
    console.error(`❌ Failed to save session metadata: ${(err as Error).message}`)
  }
}

/**
 * Save metadata for a specific session
 */
export function saveSessionMetadata(projectPath: string, metadata: SessionMetadata): void {
  const store = loadSessionMetadataStore(projectPath)
  store.sessions[metadata.sessionId] = metadata
  saveSessionMetadataStore(projectPath, store)
  console.log(`💾 Saved session metadata: ${metadata.sessionId}`)
}

/**
 * Get metadata for a specific session
 */
export function getSessionMetadataById(projectPath: string, sessionId: string): SessionMetadata | null {
  const store = loadSessionMetadataStore(projectPath)
  return store.sessions[sessionId] || null
}

/**
 * Get metadata for the most recent session
 */
export async function getMostRecentSessionMetadata(projectPath: string): Promise<SessionMetadata | null> {
  const recentSessionId = await getMostRecentSessionId(projectPath)
  if (!recentSessionId) {
    return null
  }
  return getSessionMetadataById(projectPath, recentSessionId)
}

/**
 * Delete metadata for a specific session
 */
export function deleteSessionMetadata(projectPath: string, sessionId: string): void {
  const store = loadSessionMetadataStore(projectPath)
  if (store.sessions[sessionId]) {
    delete store.sessions[sessionId]
    saveSessionMetadataStore(projectPath, store)
    console.log(`🗑️ Deleted session metadata: ${sessionId}`)
  }
}

/**
 * Clean up metadata for sessions that no longer exist
 */
export async function cleanupOrphanedMetadata(projectPath: string): Promise<number> {
  const store = loadSessionMetadataStore(projectPath)
  let cleanedCount = 0

  for (const sessionId of Object.keys(store.sessions)) {
    if (!sessionExists(sessionId, projectPath)) {
      delete store.sessions[sessionId]
      cleanedCount++
    }
  }

  if (cleanedCount > 0) {
    saveSessionMetadataStore(projectPath, store)
    console.log(`🧹 Cleaned up ${cleanedCount} orphaned session metadata entries`)
  }

  return cleanedCount
}

// ============================================================
// SESSION WORKSPACE — Co-located with Claude's native JSONL
// ~/.claude/projects/{slug}/osb/{sessionId}/
// ============================================================

/**
 * Get the session workspace path.
 * @param workingDir - The project working directory (used to compute project slug)
 * @param sessionId - The session UUID
 */
export function getSessionWorkspace(workingDir: string, sessionId: string): string {
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  const slug = projectPathToSlug(workingDir)
  return join(claudeDir, 'projects', slug, 'osb', sessionId)
}

export function ensureSessionWorkspace(workingDir: string, sessionId: string): string {
  const dir = getSessionWorkspace(workingDir, sessionId)
  mkdirSync(dir, { recursive: true })
  // Create default spec.md if it doesn't exist (won't overwrite on resumed sessions)
  const specPath = join(dir, 'spec.md')
  if (!existsSync(specPath)) {
    writeFileSync(specPath, `# Session Spec

## Goal
<!-- What the user wants to achieve — the driving purpose of this session -->

## User Context
<!-- Where the user is at, what they have, their preferences, constraints, resources -->
<!-- e.g., budget, tools available, skill level, timeline -->

## Open Questions

### From User (unanswered)
<!-- Questions the user has asked that research hasn't answered yet -->
<!-- Format: - [ ] Question (asked at timestamp) -->
<!-- When answered: - [x] Question → Answer (source) -->

### From Agent (needs user input)
<!-- Clarifying questions the agent needs answered to proceed -->
<!-- Format: - [ ] Question (why it matters) [priority: high/medium/low] -->
<!-- When answered: - [x] Question → User's answer -->

## Decisions
<!-- Locked-in answers — moved from Open Questions when resolved -->
<!-- Format: - Decision (rationale / source) -->

## Findings & Resources
<!-- Key facts, patterns, links, code examples discovered during research -->
<!-- Concrete details: names, versions, URLs, configurations -->
<!-- Resources: websites to visit, tools to use, documentation links -->

## Plan
<!-- Step-by-step execution guide — the portable output -->
<!-- Actionable steps someone can follow to go from problem to solution -->
<!-- Include: what to do, what tools/resources needed, in what order -->
`, 'utf-8')
  }
  return dir
}

/**
 * Rename a session workspace folder to match the SDK session ID.
 * Returns the new path, or null if rename was not needed/possible.
 */
export function renameSessionWorkspace(workingDir: string, oldSessionId: string, newSessionId: string): string | null {
  if (oldSessionId === newSessionId) return null
  const oldDir = getSessionWorkspace(workingDir, oldSessionId)
  const newDir = getSessionWorkspace(workingDir, newSessionId)
  if (!existsSync(oldDir)) return null
  if (existsSync(newDir)) return null // target already exists
  try {
    renameSync(oldDir, newDir)
    return newDir
  } catch (err) {
    console.error(`Failed to rename workspace ${oldSessionId} → ${newSessionId}:`, err)
    return null
  }
}

// Deprecated aliases for backward compatibility
export function getResearchDir(workingDir: string, sessionId: string): string {
  return getSessionWorkspace(workingDir, sessionId)
}

export function ensureResearchDir(workingDir: string, sessionId: string): string {
  return ensureSessionWorkspace(workingDir, sessionId)
}

/**
 * Read the session spec document (spec.md) if it exists
 */
export function readSessionSpec(workingDir: string, sessionId: string): string | null {
  const specPath = join(getSessionWorkspace(workingDir, sessionId), 'spec.md')
  if (!existsSync(specPath)) return null
  try {
    return readFileSync(specPath, 'utf-8')
  } catch {
    return null
  }
}

/**
 * List files in the session library directory (deprecated — library removed)
 */
export function listLibraryFiles(_workingDir: string, _sessionId: string): string[] {
  return []
}

export interface ResearchArtifact {
  fileName: string
  filePath: string
  type: 'plan' | 'diagram' | 'notes' | 'image' | 'summary' | 'html' | 'other'
  size: number
  updatedAt: string
}

function classifyFile(fileName: string): ResearchArtifact['type'] {
  const ext = fileName.split('.').pop()?.toLowerCase() || ''
  if (fileName.includes('plan')) return 'plan'
  if (ext === 'mmd' || ext === 'mermaid') return 'diagram'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'md') return 'notes'
  if (['png', 'jpg', 'jpeg', 'svg', 'gif', 'webp'].includes(ext)) return 'image'
  if (fileName.includes('summary')) return 'summary'
  return 'other'
}

function scanDirForArtifacts(dir: string): ResearchArtifact[] {
  const results: ResearchArtifact[] = []
  function scan(scanPath: string) {
    try {
      for (const entry of readdirSync(scanPath)) {
        const fullPath = join(scanPath, entry)
        const stat = statSync(fullPath)
        if (stat.isDirectory()) {
          scan(fullPath)
        } else {
          // Skip internal index files, hidden files, and the session
          // transcript / recall store (JSONL + sqlite .db/-wal/-shm + subagent
          // .meta.json). These are NOT user-facing artifacts and were the bulk
          // of the 452-file resume payload that blew past the 49KB data-channel
          // limit (silently dropped). User research outputs — plans, diagrams,
          // notes, images, html, summaries — still pass through.
          if (entry.startsWith('search-index') || entry.startsWith('.')) continue
          if (/\.(jsonl|db|db-wal|db-shm|sqlite)$/i.test(entry) || entry.endsWith('.meta.json')) continue
          results.push({
            fileName: entry,
            filePath: fullPath,
            type: classifyFile(entry),
            size: stat.size,
            updatedAt: stat.mtime.toISOString(),
          })
        }
      }
    } catch { /* ignore */ }
  }
  scan(dir)
  return results
}

export function listResearchArtifacts(workingDir: string, sessionId: string): ResearchArtifact[] {
  return scanDirForArtifacts(getSessionWorkspace(workingDir, sessionId))
}

/**
 * List artifacts in a session workspace (osb/{sessionId}/ under Claude's project dir).
 */
export function listWorkspaceArtifacts(workingDir: string, sessionId?: string): ResearchArtifact[] {
  if (!sessionId) return []
  const dir = getSessionWorkspace(workingDir, sessionId)
  return scanDirForArtifacts(dir)
}

/**
 * SESSION ENGINE — a persistent, director-controlled browser session.
 *
 * The self-hostable core of the Browser Screen Recorder skill: launch ONE
 * browser and KEEP IT ALIVE, streaming live, holding its room connection,
 * waiting for commands. The director (a supervising agent or the user via
 * curl) drives it step by step and reads state between actions. Runs the same
 * on a laptop (headed Chrome) or any container/Fly machine (bundled headless
 * Chromium) — and the brain attaches over CDP, so a cloud browser vendor
 * (Browserbase etc.) can substitute for the local launch.
 *
 *   npx tsx scripts/session-engine.ts
 *
 * Control over HTTP (default :8781; live MJPEG viewer on :8080). When
 * OSBORN_ENGINE_TOKEN is set (ALWAYS set it on public deployments), every
 * request must carry `x-engine-token: <token>`.
 *   GET  /status              → ground truth: pageUrl, pageState, idlePaused,
 *                               brain ready/dead, lastFrameAgeMs, runDir,
 *                               ears (recording age vs decode cap), capturePaused
 *   GET  /tasks               → this run's task index (from the manifest)
 *   GET  /clip?n=N            → download task N's mp4 (video/mp4)
 *   GET  /artifact?n=N        → download task N's screenshot (image/jpeg)
 *   POST /act    {instruction}→ brain acts (Stagehand, cached). Returns clip.
 *   POST /say    {text}       → speak into the mic. Returns clip + heard reply.
 *   POST /hear   {lastMs}     → transcript of what the agent said recently
 *   POST /shot                → screenshot evidence link (base64 with inline:true;
 *                               an on-demand look, NOT the per-task proof — video is)
 *   POST /tab    {op,url,i}   → open | switch | list tabs
 *   POST /brain               → re-init a detached Stagehand brain in place
 *   POST /recover             → reload the active tab (unstick a blank page)
 *   POST /end                 → graceful leave + save audio + shut down (bounded)
 *
 * RESULTS MODEL (v2): every engine run gets its own folder
 *   <results>/runs/<stamp>/   (results dir: OSBORN_RESULTS_DIR or
 *                              test-results/session-engine — on Fly point it
 *                              at the /data volume)
 * VIDEO IS THE PROOF MEDIUM (user decision 2026-07-31): every /act and /say
 * returns its own mp4 clip from the live-stream ring buffer, delivered PER
 * TASK — never batched to run end. No per-task screenshots. manifest.json is
 * REWRITTEN ON EVERY EVENT — kill the engine at any point and the full task
 * index is already on disk. No continuous recordVideo (the old model grew
 * 1.3GB in 3 days and its index only wrote on a clean /end). Old runs are
 * pruned at startup (keep OSBORN_KEEP_RUNS, default 30).
 *
 * TWO MODES:
 *  - DIRECTED: the user/agent drives via /act & /say, video proof per task.
 *  - SELF-DRIVING (replay): every directed /act and /say also appends to this
 *    run's scenario.yaml (same shape as scenarios/*.yaml). Copy it into
 *    scenarios/ to canonize a workflow; the step-cache + knowledge/<site>/
 *    files are the per-site step memory that makes replays cheap (cache HIT =
 *    0 LLM calls) and self-healing on drift.
 *
 * Auth flow by default (profiles/<OSBORN_TEST_PROFILE>, default osborn-tester)
 * when a saved profile exists; guest link if not.
 */
import { chromium, devices, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { Stagehand } from '@browserbasehq/stagehand'
import { createServer } from 'http'
import { execFile } from 'child_process'
import { createHash, createHmac, randomBytes } from 'crypto'
import { promisify } from 'util'
import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, createReadStream, statSync, renameSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { freemem } from 'os'
import { installReactiveMic, speakText, warmUpSpeech, isNoMic } from '../lib/reactive-mic'
import { installActionVisualizer } from '../lib/action-visualizer'
import { startLiveStream } from '../lib/live-stream'
import { pickGeminiModel, openRouterModel, OPENROUTER_BASE_URL } from '../lib/brain-model'
import { artifactMissing } from '../lib/artifact-missing'
import { saveCapture, peekCapture, startElementCapture, installPageAudioTap, recordingMsAt, AUDIO_DECODE_CAP_MS, decodeBudgetMs, recordingAge, type AudioClock } from '../lib/audio-capture'
import { enterFreshRoom, ensureSessionLive } from '../lib/steps'
import { hearSince, hearFromWav } from '../lib/converse'
import { shouldRetryWithVision, summarizeVision, VISION_MAX_STEPS, viewportMatches, visionGate, visionInstruction } from '../lib/vision-retry'
import { metricsDelta, NO_USAGE, readTotals, type ActUsage, type MetricsTotals } from '../lib/brain-metrics'
import { actWithCache, brainPageFor, BRAIN_GONE, fencedCall, forgetCached, withTimeout, zombieGate } from '../lib/step-cache'
import { openTab, switchTab, closeTab, ownDefaultTab } from '../lib/tabs'
import { serialSaver, writeAtomic } from '../lib/profile-save'
import { attachDevtools, redactDiagnostics, redactJson, type DevtoolsBuffer } from '../lib/devtools'
import { saveJourney, listJourneys } from '../lib/knowledge'
import { mintProfileFromEnv } from '../lib/mint-profile'
import { optionalEnvKey } from '../lib/env'
import { inboxConfigured, waitForCode, lastInboxError } from '../lib/inbox-code'
import { canonicalDriverId, eventOwners, eventVisibleTo, isPersonDriver, ownerSeenBy, personMayTake, personOwns, seesTabOf, tabsFor } from '../lib/event-scope'
import { buildJourneyState, continuesRecovered, decideRecovery, retryDelayMs, type JourneyStateFile, type PersistedJourney } from '../lib/journey-store'

const lastSigninCodeBy = new Map<string, string>()  // a retry never types the code the last sign-in already used
const __dirname = dirname(fileURLToPath(import.meta.url))
const execFileP = promisify(execFile)
// Agent URL = the Voice Native machine the auto-joined chat talks to. NO
// hardcoded default (#49): the old default host (osborn-1b9d70e5-v2.fly.dev)
// left DNS when that agent machine was retired, and a dead default just wedges
// the boot chat on "Connecting…" forever. Empty = no agent configured → the
// engine skips the room join, opens a neutral page, and marks `agentUnreachable`
// on /status + the live view. Set OSBORN_AGENT_URL to a reachable agent to
// auto-join a chat.
const AGENT_URL = process.env.OSBORN_AGENT_URL || ''
const APP_URL = process.env.OSBORN_APP_URL || 'https://www.voice-native.com'
const CONTROL_PORT = Number(process.env.SESSION_ENGINE_PORT ?? 8781)
const CDP_PORT = 9280
const OUT_DIR = process.env.OSBORN_RESULTS_DIR || join(__dirname, '..', 'test-results', 'session-engine')
const RUNS_ROOT = join(OUT_DIR, 'runs')
const RUN_STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
// Which build is answering (#172): the commit baked in at deploy, the skill
// version it ships, and when this process started.
const ENGINE_BUILD = {
  commit: process.env.HARNESS_SHA || 'dev',
  skillVersion: (() => { try { return readFileSync(join(__dirname, '..', 'SKILL.served.md'), 'utf8').match(/^Version: (\d+)/m)?.[1] ?? null } catch { return null } })(),
  startedAt: new Date().toISOString(),
}
const RUN_DIR = join(RUNS_ROOT, RUN_STAMP)
mkdirSync(RUN_DIR, { recursive: true })

// Retention: keep the newest OSBORN_KEEP_RUNS run folders (counting this one),
// prune the rest at startup so the artifact dir can't balloon.
const KEEP_RUNS = Number(process.env.OSBORN_KEEP_RUNS ?? 30)
try {
  const old = readdirSync(RUNS_ROOT).filter((d) => d !== RUN_STAMP).sort()
  for (const d of old.slice(0, Math.max(0, old.length - (KEEP_RUNS - 1))))
    rmSync(join(RUNS_ROOT, d), { recursive: true, force: true })
} catch { /* first run */ }

// INCREMENTAL MANIFEST — the crash-proof task index. Rewritten on every mark
// and every task stamp; there is no end-of-run-only write anywhere.
const marks: { t: number; mark: string }[] = []
const tasks: Array<{ n: number; label: string; text?: string; heard?: string; startMs: number; endMs: number; rel0: number; rel1: number; clip?: string | null }> = []
const manifest: Record<string, unknown> = {
  run: RUN_STAMP, startedAt: Date.now(), model: 'per-task video + incremental manifest (v2)',
  agentUrl: AGENT_URL, appUrl: APP_URL, profile: null, useAuth: false, live: null,
  tasks, endedAt: null, audioCapture: null,
  // #120: when this process ADOPTED a journey from a process that died
  // mid-journey, this links back to the run that died (else null). Lets a
  // caller pull the pre-restart run's media via /clip?run=<previousRun>.
  previousRun: null,
}
const writeManifest = () => {
  try { writeFileSync(join(RUN_DIR, 'manifest.json'), redactJson({ ...manifest, marks: marks.slice(-200) }, 2)) } catch { /* ignore */ }
}
const mark = (m: string) => { marks.push({ t: Date.now(), mark: m }); writeManifest(); console.log(`[engine] ${m}`) }

// MODE-2 STEP MEMORY: every directed /act and /say also lands in this run's
// scenario.yaml (same shape as scenarios/*.yaml) — a directed session becomes
// a replayable workflow. Copy into scenarios/ to canonize.
const scenarioSteps: Array<{ kind: string; value: string }> = []
const writeScenario = () => {
  try {
    const y = [
      `name: run-${RUN_STAMP}`,
      `description: Auto-exported from a directed engine session (${RUN_STAMP}).`,
      `profile: ${manifest.profile ?? 'osborn-tester'}`,
      'steps:',
      ...scenarioSteps.map((s) => `  - ${s.kind}: ${redactJson(s.value)}`),
    ].join('\n')
    writeFileSync(join(RUN_DIR, 'scenario.yaml'), y + '\n')
  } catch { /* ignore */ }
}

// LAST-RESORT SAFETY NET: one stray rejection (a model API error surfacing from
// inside the brain library, a CDP call on a closed tab) must never take down
// the engine every driver shares. Log it, mark it, keep serving.
process.on('unhandledRejection', (e) => { mark(`unhandled rejection (engine kept alive): ${String((e as Error)?.message ?? e).slice(0, 160)}`) })
// A synchronous throw leaves the process in an unknown state: exit, so the
// machine restarts on the next request instead of answering as a zombie.
process.on('uncaughtException', (e) => { mark(`uncaught exception — exiting: ${String(e?.message ?? e).slice(0, 160)}`); writeManifest(); process.exit(1) })

async function main() {
  // Which voice-native test account the engine drives. Default osborn-tester
  // (osborn-tester@voice-native.com — the email/password account, so its
  // profile is script-mintable via scripts/login-test-user.ts) so the engine's
  // meeting/session doesn't collide with your own osbornojure usage. NOTE:
  // ozyjunks@gmail.com is Google-OAuth and can NEVER be minted headlessly.
  // Override with OSBORN_TEST_PROFILE. If no saved profile exists for it, the
  // engine falls back to the guest link (works, but not the real auth path).
  const profileName = process.env.OSBORN_TEST_PROFILE || 'osborn-tester'
  const profile = join(__dirname, '..', 'profiles', profileName, 'state.json')
  // Cloud auth: no profile on disk (images ship guest-only) but operator
  // provided creds via secrets → mint a fresh session right now. Runs every
  // boot, so the ~1h Supabase session is always fresh after a wake.
  if (!existsSync(profile)) await mintProfileFromEnv(profile, APP_URL)
  const useAuth = existsSync(profile)
  manifest.profile = profileName; manifest.useAuth = useAuth
  mark(`test account: ${profileName} (${useAuth ? 'auth profile found' : 'no profile → guest link'})`)
  // Launch modes:
  //  - Local Mac: real Chrome, headed (you see the real window yourself).
  //  - Container + OSBORN_DISPLAY (Xvfb running, set by fly-run.sh): bundled
  //    Chromium HEADFUL on the virtual display — the x11grab stream then shows
  //    the FULL browser (real tab strip, URL bar, navigation).
  //  - Container without a display: headless fallback (CDP capture + HUD).
  const IN_CONTAINER = !!process.env.OSBORN_TEST_CONTAINER
  const DISPLAY_MODE = !!process.env.OSBORN_DISPLAY
  // Recording the whole window (tab strip and address bar) is opt-in; see live-stream.ts.
  const FULL_WINDOW = DISPLAY_MODE && process.env.OSBORN_CAPTURE === 'display'
  // Display mode: start the stream server BEFORE the browser — a wake-up
  // visitor gets the viewer page in seconds and watches Chrome itself boot.
  let live: Awaited<ReturnType<typeof startLiveStream>> | null = null
  if (FULL_WINDOW) live = await startLiveStream(null).catch(() => null)
  const launchArgs = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', `--remote-debugging-port=${CDP_PORT}`]
  if (IN_CONTAINER) launchArgs.push('--no-sandbox') // container runs as root
  if (DISPLAY_MODE) launchArgs.push('--window-position=0,0', `--window-size=${(process.env.OSBORN_DISPLAY_SIZE || '1280x800').replace('x', ',')}`)
  // DevTools ON CAMERA: OSBORN_DEVTOOLS=1 auto-opens the DevTools panel for
  // every tab — console/network visible in the stream and clips.
  if (process.env.OSBORN_DEVTOOLS) launchArgs.push('--auto-open-devtools-for-tabs')
  // OSBORN_CHROMIUM_PATH: use an existing Chromium/Chrome binary instead of
  // Playwright's own download — for hosts whose preinstalled browser doesn't
  // match this package's pinned Playwright build ("Executable doesn't exist").
  const CHROMIUM_PATH = process.env.OSBORN_CHROMIUM_PATH || null
  const browser: Browser = await chromium.launch({
    ...(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH, headless: IN_CONTAINER ? !DISPLAY_MODE : false }
      : IN_CONTAINER ? { headless: !DISPLAY_MODE } : { channel: 'chrome', headless: false }),
    args: launchArgs,
  })
  // The shared profile's own saved sign-ins (see PROFILES below) win over the boot profile.
  // A freshly minted/re-run boot profile is newer and wins; a bad saved file is moved aside.
  const SHARED_PROFILE = join(OUT_DIR, 'profiles', 'shared.json')
  const sharedState = existsSync(SHARED_PROFILE) && (!useAuth || statSync(SHARED_PROFILE).mtimeMs > statSync(profile).mtimeMs)
    ? SHARED_PROFILE : useAuth ? profile : undefined
  // A saved profile file that cannot be read is moved aside (`.bad`) and the context opens with `fallback`.
  const openSaved = <S>(open: (s?: S) => Promise<BrowserContext>, state: S | undefined, file: string, fallback?: S): Promise<BrowserContext> =>
    open(state).catch(async (e) => {
      if (state !== file) throw e
      try { renameSync(file, `${file}.bad`) } catch { /* ignore */ }
      mark(`saved profile unreadable (${(e as Error).message.slice(0, 80)}) — moved aside`)
      return open(fallback)
    })
  const newShared = (state?: string) => browser.newContext({ permissions: ['microphone'], ...(state ? { storageState: state } : {}) })
  const context: BrowserContext = await openSaved(newShared, sharedState, SHARED_PROFILE, useAuth ? profile : undefined)
  // NO recordVideo — per-task clips from the live-stream ring buffer are
  // the video record (the continuous recording grew unbounded).
  // tsx/esbuild injects a __name helper that isn't defined in the browser's
  // evaluate context. CONTEXT-level so EVERY page gets it — page-level missed
  // tabs opened later (caught live by the devtools sense: "__name is not
  // defined" pageerror on tab 1's HUD evaluate).
  const prepareContext = async (c: BrowserContext) => {
    await c.addInitScript(() => { (globalThis as any).__name = (globalThis as any).__name || ((f: any) => f) })
    // Lets a page know it is inside the engine (the in-app Browser hides its own live view there).
    await c.addInitScript(() => { (globalThis as any).__osbornEngine = true })
    await installPageAudioTap(c)  // every tab and popup: WebAudio output reaches the ears
  }
  await prepareContext(context)
  // PROFILES: each person (the /browser panel's signed-in user) or agent that names
  // one (`x-profile`) gets its own Chrome profile — cookies and sign-ins isolated
  // from everyone else's and saved to the volume, so they survive restarts. No
  // profile = the shared one, as before. Tabs keep ONE index space across profiles,
  // in the order they were opened, so existing callers' tab numbers still hold.
  const PROFILES_DIR = join(OUT_DIR, 'profiles')
  mkdirSync(PROFILES_DIR, { recursive: true })
  const contexts = new Map<string, BrowserContext>([['', context]])
  const tabOrder: Page[] = []
  const pageProfile = new WeakMap<Page, string>()
  const trackContext = (c: BrowserContext, key: string) => c.on('page', (p) => {
    tabOrder.push(p); pageProfile.set(p, key)
    p.once('close', () => { const i = tabOrder.indexOf(p); if (i >= 0) tabOrder.splice(i, 1) })
  })
  trackContext(context, '')
  const allPages = () => tabOrder.filter((p) => !p.isClosed())
  const tabs = { pages: allPages } as unknown as BrowserContext  // the tab helpers only read pages()
  const profileFile = (key: string) => key ? join(PROFILES_DIR, `${createHash('sha256').update(key).digest('hex').slice(0, 20)}.json`) : SHARED_PROFILE
  // DEVICE EMULATION: /tab open with viewport "mobile" | "tablet" puts the tab in its own
  // context built from a Playwright device descriptor (touch, mobile user agent, device
  // pixel ratio, isMobile), so (hover:none) and (pointer:coarse) match. It starts with the
  // profile's current sign-ins; one context per profile and device, closed with its last
  // tab so its memory goes back. Sign-ins made inside it are not saved back to the profile.
  const DEVICE_PRESETS = { mobile: 'iPhone 13', tablet: 'iPad (gen 7)' } as const
  type DeviceKind = keyof typeof DEVICE_PRESETS
  const isDeviceKind = (v: unknown): v is DeviceKind => typeof v === 'string' && Object.hasOwn(DEVICE_PRESETS, v)
  const deviceContexts = new Map<string, BrowserContext>()
  const pageDevice = new WeakMap<Page, DeviceKind>()
  const deviceOf = (p: Page) => { const d = pageDevice.get(p); return d ? { device: d, emulates: DEVICE_PRESETS[d] } : {} }
  const contextFor = async (key: string, device?: DeviceKind): Promise<BrowserContext> => {
    const id = device ? `${key}\n${device}` : key
    const owned = device ? deviceContexts : contexts
    const have = owned.get(id)
    if (have) return have
    const file = profileFile(key)
    // A device context copies the profile's live sign-ins, or its saved file when no desktop tab has opened it.
    const signedIn = device ? contexts.get(key) : undefined
    const state = signedIn ? await signedIn.storageState().catch(() => undefined) : existsSync(file) ? file : undefined
    const open = (s?: typeof state) => browser.newContext({ ...(device ? devices[DEVICE_PRESETS[device]] : {}), permissions: ['microphone'], ...(s ? { storageState: s } : {}) })
    const c = await openSaved(open, state, file)
    if (device) c.on('page', (p) => {
      pageDevice.set(p, device)
      p.once('close', () => {
        if (c.pages().some((x) => x !== p && !x.isClosed())) return
        if (deviceContexts.get(id) === c) deviceContexts.delete(id)
        void c.close().catch(() => {})
        mark(`${device} device context closed (last tab gone)`)
      })
    })
    await prepareContext(c); trackContext(c, key); owned.set(id, c)
    mark(device ? `${device} device context opened (${DEVICE_PRESETS[device]})` : `profile opened${state ? ' (restored cookies + localStorage)' : ''}`)
    return c
  }
  // Cookies and localStorage (where most sites, Supabase included, keep a sign-in); IndexedDB is not kept.
  let ending = false  // set once a graceful end begins
  const profileSaver = serialSaver(async () => {
    for (const [key, c] of contexts) {
      // Bounded: one wedged tab must not stall the queue and lose the shutdown save.
      const st = await withTimeout(c.storageState(), 5000, 'storageState').catch(() => null)
      if (st) try { writeAtomic(profileFile(key), JSON.stringify(st)) } catch { /* volume full or gone: keep the last file */ }
    }
  }, () => ending)
  const saveProfiles = profileSaver.now
  setInterval(profileSaver.tick, 60000)
  let active: Page = await context.newPage()
  // DEVTOOLS SENSE per tab — console, page errors, failed network, websocket
  // lifecycle. Every task response carries the active tab's summary so the
  // DIRECTOR reviews debug state alongside the media before deciding the next
  // step; GET /logs serves the full buffers; devtools.txt persists per run.
  // Late-bound so watchPage (defined early) can emit webhooks (wired later).
  let notifyRef: (event: string, payload?: Record<string, unknown>) => void = () => {}
  const devtoolsBufs = new Map<Page, DevtoolsBuffer>()
  // Per-tab last-use for the staleness sweep (touched by act/say/eval/tab ops).
  const tabLastUsed = new Map<Page, number>()
  const touchTab = (p: Page) => tabLastUsed.set(p, Date.now())
  // MB the machine can still give out (on Linux freemem() is MemAvailable); null
  // elsewhere — macOS counts only unused pages, which would close tabs needlessly.
  const freeMemoryMb = (): number | null => process.platform === 'linux' ? Math.round(freemem() / 1048576) : null
  const watchPage = (p: Page) => {
    if (devtoolsBufs.has(p)) return
    devtoolsBufs.set(p, attachDevtools(p))
    touchTab(p)
    // Browser events → webhooks: navigations ("the browser got forwarded")
    // and page errors, tagged with the tab they happened on.
    p.on('framenavigated', (f) => { if (f === p.mainFrame()) notifyRef('navigation', { url: f.url(), tab: allPages().indexOf(p) }) })
    p.on('pageerror', (e) => notifyRef('page_error', { message: redactDiagnostics(e.message).slice(0, 300), tab: allPages().indexOf(p) }))
    // Meeting/agent activity → first-class events: the frontend logs its data
    // messages to console; promote transcripts and agent output so directors
    // detect activity on ONE stream instead of tailing three log sources.
    p.on('console', (m) => {
      const t = m.text()
      // Redact before cutting: a token cut short no longer looks like one to notify()'s redaction.
      if (/Meeting transcript|user_transcript/i.test(t)) notifyRef('transcript', { text: redactDiagnostics(t).slice(0, 250), tab: allPages().indexOf(p) })
      else if (t.includes('claude_output')) notifyRef('agent_output', { text: redactDiagnostics(t).slice(0, 200), tab: allPages().indexOf(p) })
    })
  }
  const writeDevtoolsFile = () => {
    try {
      const dump = allPages().map((p, i) => {
        const b = devtoolsBufs.get(p)
        return b ? `===== TAB ${i} — ${redactDiagnostics(p.url())}\n--- console\n${b.console.join('\n')}\n--- network\n${b.network.join('\n')}` : ''
      }).filter(Boolean).join('\n\n')
      writeFileSync(join(RUN_DIR, 'devtools.txt'), dump)
    } catch { /* ignore */ }
  }
  watchPage(active)
  await installReactiveMic(active)
  await installActionVisualizer(active)
  if (!live) live = await startLiveStream(active).catch(() => null)
  manifest.live = live?.url ?? null
  manifest.captureMode = FULL_WINDOW ? 'display (full browser window)' : 'page (CDP)'
  mark(`browser up (${useAuth ? 'auth' : 'guest'}${IN_CONTAINER ? ', container' : ''}, capture: ${FULL_WINDOW ? 'full-window' : 'page'}) — live: ${live?.url ?? 'n/a'}`)
  // Load speech code and look up its provider now; the logged time shows a cold synthesis (#206).
  void warmUpSpeech().then((w) => mark(`speech warm-up: ${w.provider} in ${w.ms}ms`)).catch((e) => mark(`speech warm-up failed: ${String(e).slice(0, 80)}`))

  // BRAIN — re-initializable in place. A double page reload detaches Stagehand
  // ("uninitialized Stagehand object") and previously killed /act for the rest
  // of the session; now POST /brain rebuilds it over the same CDP endpoint.
  let stagehand: Stagehand | null = null
  let brainAlive = false
  // WHY the brain is down (missing key, bad key, CDP attach failure) — carried
  // on /status and every refused /act so a director never has to guess.
  let brainError: string | null = null
  // BRAIN PROVIDER FALLBACK (ported from b8dd898 on
  // fix/engine-voice-deepgram-gemini): a single depleted key (Gemini prepay
  // ran dry, 402) must not leave the engine brainless. Probe each configured
  // key with a 1-token real completion and build the brain on the first
  // provider that answers: Gemini → Anthropic → z.ai → OpenRouter (Anthropic-compatible).
  // Keys travel in headers, never in a URL, so a failed probe can't leak one
  // into a log line.
  let brainModel = ''
  const pickBrainModel = async (): Promise<{ model: string; opts: Record<string, string> }> => {
    const tried: string[] = []
    const post = (url: string, headers: Record<string, string>, body: unknown) =>
      fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) }).catch(() => null)
    const probe = async (name: string, url: string, headers: Record<string, string>, body: unknown): Promise<boolean> => {
      const r = await post(url, headers, body)
      if (r?.ok) return true
      tried.push(`${name} ${r ? r.status : 'network'}`)
      mark(`brain: ${name} probe failed (${r ? r.status : 'network'}) — trying next provider`)
      return false
    }
    const anthropicBody = (model: string) => ({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] })
    const g = optionalEnvKey('GOOGLE_API_KEY') || optionalEnvKey('GEMINI_API_KEY')
    if (g) {
      // A retired model answers 404 (named in brainError so /status shows it); 401/402/429 go to the next provider.
      const picked = await pickGeminiModel(async (m) => {
        const r = await post(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { 'x-goog-api-key': g },
          { contents: [{ parts: [{ text: 'ok' }] }], generationConfig: { maxOutputTokens: 1 } })
        return r ? r.status : null
      })
      if (picked.model) {
        if (picked.tried.length) mark(`brain: ${picked.tried.join(', ')} — using ${picked.model}`)
        return { model: `google/${picked.model}`, opts: { apiKey: g } }
      }
      tried.push(...picked.tried)
      mark(`brain: ${picked.tried.join(', ')} — trying next provider`)
    }
    const a = optionalEnvKey('ANTHROPIC_API_KEY')
    if (a && await probe('anthropic', 'https://api.anthropic.com/v1/messages', { 'x-api-key': a, 'anthropic-version': '2023-06-01' }, anthropicBody('claude-haiku-5-5')))
      return { model: 'anthropic/claude-haiku-5-5', opts: { apiKey: a } }
    const z = optionalEnvKey('Z_AI_API_KEY') || optionalEnvKey('ZAI_API_KEY')
    if (z && await probe('z.ai', 'https://api.z.ai/api/anthropic/v1/messages', { 'x-api-key': z, 'anthropic-version': '2023-06-01' }, anthropicBody('glm-4.7')))
      return { model: 'anthropic/glm-4.7', opts: { apiKey: z, baseURL: 'https://api.z.ai/api/anthropic/v1' } }
    const o = optionalEnvKey('OPENROUTER_API_KEY')
    if (o) {
      const orModel = openRouterModel()
      // Probed the way the SDK calls it: Anthropic Messages on OpenRouter, key in x-api-key.
      if (await probe('openrouter', `${OPENROUTER_BASE_URL}/messages`, { 'x-api-key': o, 'anthropic-version': '2023-06-01' }, anthropicBody(orModel)))
        return { model: `anthropic/${orModel}`, opts: { apiKey: o, baseURL: OPENROUTER_BASE_URL } }
    }
    throw new Error(tried.length ? `no working brain key — ${tried.join(', ')}` : 'no brain key — set GOOGLE_API_KEY (or GEMINI_API_KEY), ANTHROPIC_API_KEY, Z_AI_API_KEY or OPENROUTER_API_KEY')
  }
  // TEST SEAM: OSBORN_BRAIN_STUB=1 swaps the brain for one that "acts" by
  // doing nothing. It exists to exercise everything AROUND the brain — effect
  // detection, warnings, the scroll fallback, clips — without a model key.
  const BRAIN_STUB = process.env.OSBORN_BRAIN_STUB === '1'
  const initBrain = async () => {
    brainAlive = false
    if (BRAIN_STUB) { brainAlive = true; brainError = null; brainModel = 'stub (does nothing)'; mark('brain STUB active — /act performs no action'); return }
    try {
      const picked = await pickBrainModel()
      const version: any = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json())
      if (picked.model.startsWith('google/')) process.env.GOOGLE_GENERATIVE_AI_API_KEY = picked.opts.apiKey
      // The Anthropic-compatible path (z.ai) lost its key when only passed as
      // a client option alongside a custom baseURL ("Anthropic API key is
      // missing" on every act). The provider SDK also reads these env vars,
      // so set them for whichever Anthropic-style provider was picked.
      if (picked.model.startsWith('anthropic/')) {
        process.env.ANTHROPIC_API_KEY = picked.opts.apiKey
        if (picked.opts.baseURL) process.env.ANTHROPIC_BASE_URL = picked.opts.baseURL; else delete process.env.ANTHROPIC_BASE_URL
      }
      stagehand = new Stagehand({
        env: 'LOCAL', localBrowserLaunchOptions: { cdpUrl: version.webSocketDebuggerUrl },
        model: picked.model as any, modelClientOptions: picked.opts, verbose: 0,
      })
      // Bounded: a Stagehand init that never settles would leave every later
      // revive joined to a promise that never ends (#327).
      const sh = stagehand
      await withTimeout(sh.init(), 60000, 'Stagehand init did not finish within 60s')
        .catch((e) => { void sh.close().catch(() => {}); throw e })
      brainAlive = true; brainError = null; brainModel = picked.model
      mark(`brain ready on ${picked.model}`)
    } catch (e) {
      brainError = ((e as Error).message || String(e)).slice(0, 200)
      throw e
    }
  }
  // A brain that can't start must NEVER take the whole engine down (it used to
  // be a fatal boot error: no control API, no stream, nothing to diagnose
  // with). Boot brainless: /eval /tab /shot /recover keep working, /act says
  // why it can't, and POST /brain retries once the key/CDP problem is fixed.
  await initBrain().catch(() => mark(`brain unavailable — ${brainError} — engine still drivable (/eval /tab /shot); POST /brain to retry`))
  // Speech-to-text key health, checked at boot and on POST /brain (#151).
  type SttHealth = { provider: string; ok: boolean; status: number | string }
  let sttHealth: SttHealth[] = []
  const probeStt = async () => {
    const out: SttHealth[] = []
    const check = async (provider: string, url: string, headers: Record<string, string>) => {
      try { const r = await fetch(url, { headers, signal: AbortSignal.timeout(10000) }); out.push({ provider, ok: r.ok, status: r.status }) }
      catch (e) { out.push({ provider, ok: false, status: String((e as Error).message).slice(0, 60) }) }
    }
    const sx = optionalEnvKey('SONIOX_API_KEY'); if (sx) await check('soniox', 'https://api.soniox.com/v1/files?limit=1', { Authorization: `Bearer ${sx}` })
    const dg = optionalEnvKey('DEEPGRAM_API_KEY'); if (dg) await check('deepgram', 'https://api.deepgram.com/v1/projects', { Authorization: `Token ${dg}` })
    sttHealth = out
    const bad = out.filter((h) => !h.ok)
    mark(out.length ? `ears: ${out.map((h) => `${h.provider} ${h.ok ? 'ok' : `FAILED (${h.status})`}`).join(', ')}` : 'ears: no speech-to-text key configured — /say and /hear cannot transcribe')
    if (out.length && bad.length === out.length) notify('stt_unavailable', { providers: out })
  }
  void probeStt()
  // Re-init a detached brain in place. Single-flight until the init settles (the
  // init itself is bounded). /act's automatic try (inside the action lock) starts
  // a revive and waits at most 20s for it; an /act that finds one already running
  // does not wait, and after a failure none starts another for a minute. Waiting
  // out the 20s is not a failure: the revive keeps going and its own result counts.
  let reviveFailedAt = 0
  let reviving: Promise<boolean> | null = null
  // One stuck command (a mouth whose voice services all hang, a page that never
  // settles) must not freeze every driver: after LOCK_MAX_MS the next command
  // may start, while the caller still waits for its own result.
  const LOCK_MAX_MS = Number(process.env.OSBORN_LOCK_MAX_MS) > 0 ? Number(process.env.OSBORN_LOCK_MAX_MS) : 240000
  // A timed-out brain call is waited for up to SETTLE_MS inside its own command;
  // one still running after that (its brain not yet closed) is a zombie the next
  // brain call or re-init waits out, for what is left of its command's action
  // lock (#421). One older than two lock spans is dropped, so it cannot wedge the brain.
  const SETTLE_MS = 15000
  const zombies = zombieGate({
    maxAgeMs: 2 * LOCK_MAX_MS,
    onDrop: (age) => mark(`brain: no longer waiting for a timed-out act still unsettled after ${Math.round(age / 1000)}s — it may still act`),
  })
  let lockDeadline = 0  // when the command holding the action lock may be overtaken; 0 outside the lock
  const zombieBudget = () => lockDeadline ? lockDeadline - Date.now() : SETTLE_MS
  const reviveBrain = async (auto = false): Promise<boolean> => {
    if (reviving && auto) return false  // another request is reviving: fail fast, keep the lock free
    if (!reviving) {
      if (auto && Date.now() - reviveFailedAt < 60000) return false
      reviving = (async () => {
        // A new brain must not start on a page a timed-out call may still act on (#421).
        try { await zombies.wait(zombieBudget(), 'brain re-init') }
        catch (e) { brainError = (e as Error).message; reviveFailedAt = Date.now(); mark(brainError); reviving = null; return false }
        if (stagehand) await withTimeout(stagehand.close(), 10000, 'close').catch(() => {})  // a hung close must not stall the revive
        try { await initBrain(); reviveFailedAt = 0; mark('brain re-initialized'); return true }
        catch { reviveFailedAt = Date.now(); mark(`brain re-init failed — ${brainError}`); return false }
        finally { reviving = null }
      })()
    }
    if (!auto) return reviving
    return withTimeout(reviving, 20000, 'still reviving').catch(() => false)
  }
  const brainDownMsg = () => reviving && zombies.pending ? 'a timed-out brain call is still running; the brain re-init is waiting for it to stop — retry shortly; /eval, /tab and /shot still work'
    : reviving ? 'the brain is re-initializing — retry in a few seconds; /eval, /tab and /shot still work'
    : `brain unavailable — ${brainError ?? 'detached'}. POST /brain to re-init; /eval, /tab and /shot still work`
  // `run` swaps the call under the fence (the vision retry); the default is the cached act.
  const brain = async (i: string, p: Page = active, run?: (sh: Stagehand, signal: AbortSignal) => Promise<Awaited<ReturnType<typeof actWithCache>> & { ran?: boolean; note?: string }>, maxMs?: number) => {
    if (BRAIN_STUB) return { cached: false, healed: false, did: 'stub: no action performed' }
    await zombies.wait(zombieBudget(), 'act')
    if (!stagehand || !brainAlive) throw new Error(brainDownMsg())
    // A value below 10s (say "120", meant as seconds) would time every act out at once.
    const BRAIN_TIMEOUT_MS = Number(process.env.OSBORN_BRAIN_TIMEOUT_MS) >= 10000 ? Number(process.env.OSBORN_BRAIN_TIMEOUT_MS) : 120000
    // A timed-out call is fenced (#174, #421): the abort stops it starting any action or writing
    // the action cache, its brain is closed and the lock held until both the call and the close
    // have finished (up to SETTLE_MS), and a call still running then is a zombie the next brain
    // call waits out. Stagehand 3.7's act/observe take no abort signal, so closing is the stop.
    const sh = stagehand
    const why = `brain call timed out after ${BRAIN_TIMEOUT_MS / 1000}s`
    const q = `"${i.slice(0, 60)}"`
    try {
      return await fencedCall((signal) => run ? run(sh, signal) : actWithCache(sh, p, i, signal), {
        timeoutMs: maxMs ? Math.min(BRAIN_TIMEOUT_MS, maxMs) : BRAIN_TIMEOUT_MS, settleMs: SETTLE_MS, why,
        onTimeout: (call) => {
          // A replacement brain has its own CDP connection; the revive that made it closed this one.
          if (stagehand !== sh) { zombies.track(call); return }
          brainAlive = false; brainError = why
          const closing = sh.close()
          zombies.track(call, closing)  // once closed, its connection is gone and it cannot act
          return closing
        },
        settled: (end, closed) => {
          if (end === 'running') mark(`brain: a timed-out act was still running ${SETTLE_MS / 1000}s after the deadline — the next brain call waits for it and is refused if it does not stop: ${q}`)
          if (!closed) mark(`brain: closing the timed-out brain did not finish within ${SETTLE_MS / 1000}s: ${q}`)
        },
        onLate: (l) => {
          if ('error' in l) mark(`brain: a timed-out act failed late, possibly after acting (${String((l.error as Error)?.message ?? l.error).slice(0, 100)}): ${q}`)
          else if (!l.value.noop) mark(`brain: a timed-out act finished late and acted (${l.value.did ?? 'unknown action'}), not cached: ${q}`)
        },
      })
    }
    catch (e) {
      if (BRAIN_GONE.test(String(e))) { brainAlive = false; brainError = 'detached from the browser'; mark('brain detached — POST /brain to re-init') }
      throw e
    }
  }

  const chatUrl = `${APP_URL}/chat?provider=gemini&voiceArch=pipeline&agent=claude&agentUrl=${encodeURIComponent(AGENT_URL)}`
  const url = useAuth ? `${APP_URL}/dashboard` : chatUrl
  // BOOT ORDER (v8): the room join happens in the BACKGROUND, after the
  // control server is listening. A wedged "Connecting..." must never leave
  // the engine headless — 2026-07-31 a platform-side guest-connect regression
  // did exactly that: no /status, no /shot, no way to see or steer the boot.
  let tCapture = Date.now()
  let roomReady = false
  // True only after the voice-room join actually succeeded (NOT for
  // OSBORN_ENTRY=none or the agent-unreachable neutral page).
  let joinedRoom = false
  // AGENT REACHABILITY (#49): null while the configured agent is reachable (or
  // before a join is attempted); set to a short "agent unreachable: <host>"
  // reason when the boot chat can't be joined, so /status and the live view say
  // WHY instead of the chat spinning on "Connecting…" forever.
  let agentUnreachable: string | null = null

  // Every reply, event and webhook is redacted like the public logs (#328); in-memory records and the journey restart state stay raw for replay.
  // A reply already sent (an open command answered on SIGTERM, #324) is never written twice.
  const json = (res: any, body: any, code = 200, raw = false) => { if (res.headersSent) return; res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(raw ? JSON.stringify(body) : redactJson(body)) }
  // goto with a clean error: 400 for a bad URL, 502 for a failed load (no ANSI codes),
  // and no error when the tab reached the page anyway (an interrupted-but-landed load).
  // Success carries redirectedTo when the tab settled on another URL of the same host
  // (http→https, a trailing slash, /login → /dashboard): a redirect is not a failure (#316).
  const badUrl = (raw: unknown): { status: number; body: any } | null => {
    let u: URL
    try { u = new URL(String(raw)) } catch { return { status: 400, body: { ok: false, code: 'bad_url', error: `not a URL: ${String(raw).slice(0, 200)}` } } }
    return /^https?:$/.test(u.protocol) ? null : { status: 400, body: { ok: false, code: 'bad_url', error: 'only http(s) URLs can be opened' } }
  }
  type NavFail = { status: number; body: any }
  const gotoChecked = async (page: Page, raw: unknown): Promise<NavFail | { redirectedTo: string | null }> => {
    const bad = badUrl(raw); if (bad) return bad
    const u = new URL(String(raw))
    const noHash = (h: string) => h.split('#')[0]
    const hostOf = (h: string) => (badUrl(h) ? null : new URL(h).hostname)
    const landed = () => { const now = page.url(); return { redirectedTo: noHash(now) === noHash(u.href) ? null : now } }
    const before = noHash(page.url())
    try { await page.goto(u.href, { timeout: 45000 }); return landed() } catch (e) {
      const msg = (e as Error).message.replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0]
      // An interrupted load that still reached the target, or a page of the same host it
      // redirected to (and was not already showing), is a success once navigation settles.
      await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {})
      const now = noHash(page.url())
      if (before !== now && (now === noHash(u.href) || hostOf(now) === u.hostname)) return landed()
      return { status: 502, body: { ok: false, code: 'nav_failed', netError: (msg.match(/net::[A-Z0-9_]+/) || [null])[0], error: msg.slice(0, 300) } }
    }
  }
  const readBody = (req: any): Promise<any> => new Promise((r) => { let b = ''; req.on('data', (c: any) => b += c); req.on('end', () => { try { r(JSON.parse(b || '{}')) } catch { r({ __badJson: true }) } }) })

  let reqN = 0
  const jobs = new Map<string, { done: boolean; path: string; startedAt: number; code?: number; body?: unknown }>()
  let jobN = 0
  // PROOF MEDIA PER TASK (user requirement 2026-07-31): every /act and /say
  // returns BOTH a video clip (ring buffer + heartbeat frames, so it is a
  // continuous wall-clock record) AND a screenshot, in the SAME response —
  // never batched to run end. Failures surface (clipError), they don't
  // silently degrade to "trust me".
  const reqClip = async (n: number, label: string, seconds = 20): Promise<{ clip: string | null; clipError: string | null }> => {
    if (!live?.clip) return { clip: null, clipError: 'live stream unavailable — no clips this session' }
    try {
      const p = join(RUN_DIR, `req-${String(n).padStart(3, '0')}-${label}.mp4`)
      const out = await live.clip(p, seconds)
      if (out) { mark(`clip: ${out}`); return { clip: out, clipError: null } }
      return { clip: null, clipError: live.clipFailure() ?? 'clip failed' }
    } catch (e) { return { clip: null, clipError: (e as Error).message } }
  }
  const reqShot = async (n: number, label: string, page: Page = active): Promise<string | null> => {
    const p = join(RUN_DIR, `req-${String(n).padStart(3, '0')}-${label}.jpg`)
    try { await page.screenshot({ path: p, type: 'jpeg', quality: 60, timeout: 5000 }); return p } catch { /* fall back */ }
    // FALLBACK (diag 2026-08-05: page.screenshot fails in headful display mode
    // → artifact:null → /artifact 404s). Use the live x11grab frame so the
    // screenshot field is NEVER null when a stream exists.
    try { const b64 = live?.latestFrame(page); if (b64) { writeFileSync(p, Buffer.from(b64, 'base64')); return p } } catch { /* ignore */ }
    return null
  }
  // ── AUDIO MUX (v23) ─────────────────────────────────────────────────────
  // The MJPEG stream + all clips are VIDEO-ONLY; the agent's voice is captured
  // separately (element-tap → MediaRecorder). Peek that recording and (a) serve
  // it as mp3 (GET /audio) and (b) mux a task's ALIGNED audio slice into its
  // video clip (GET /clip?n=N&audio=1). Alignment maps wall-clock → recording
  // time through the page's audio-clock samples (`clock`, see audio-capture):
  // the recording starts at the first tapped source, not when capture was
  // armed, and runs on the page's audio clock, which a throttled CPU slows
  // (0.37x measured on the Fly engine). The samples are taken in the page, so
  // the time spent copying the recording out does not skew them.
  // `page` defaults to the active tab; callers outside the action lock must
  // pass the tab they mean. Temp files are per call (two muxes used to share
  // `_peek.*` and could read each other's half-written audio).
  let peekSeq = 0
  const peekAudioToWav = async (page: Page = active, maxMs = AUDIO_DECODE_CAP_MS): Promise<{ wav: string; clock: AudioClock; durationMs: number } | null> => {
    let cleanup: string[] = []
    try {
      const { bytes, sinceStartMs, clock } = await peekCapture(page)
      if (!bytes.length) return null
      // Decoding the whole recording on every turn does not scale (a 2h
      // capture is ~30s of ffmpeg and ~700MB of wav). Past the cap, proof
      // clips go without the page-audio track rather than stall every /say.
      if (sinceStartMs > maxMs) { mark(`page-audio track skipped — recording is ${Math.round(sinceStartMs / 60000)}min long`); return null }
      const id = ++peekSeq
      const webm = join(RUN_DIR, `_peek-${id}.webm`)
      writeFileSync(webm, bytes)
      const wav = join(RUN_DIR, `_peek-${id}.wav`)
      cleanup = [webm, wav]
      // Full decode → wav: MediaRecorder opus can't be seeked directly (bad
      // packet headers — proven), so decode once and trim the wav reliably.
      await execFileP('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-c:a', 'pcm_s16le', '-ar', '48000', wav], { timeout: 30000 })
      const probe = await execFileP('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { timeout: 10000 }).catch(() => ({ stdout: '0' }))
      cleanup = [webm]
      return { wav, clock, durationMs: Math.round((Number(String(probe.stdout).trim()) || 0) * 1000) }
    } catch { return null }
    finally { for (const f of cleanup) try { rmSync(f, { force: true }) } catch { /* ignore */ } }
  }
  // Only a recording that overlaps the clip gives it sound: a seek past the
  // end muxes silence, which must not be reported as page audio.
  const overlapsClip = (a: { clock: AudioClock; durationMs: number }, startMs: number, endMs: number) =>
    recordingMsAt(a.clock, startMs) < a.durationMs - 100 && recordingMsAt(a.clock, endMs) > 0
  const muxClipAudio = async (videoPath: string, endMs: number, n: number, page: Page = active): Promise<string | null> => {
    const a = await peekAudioToWav(page)
    if (!a) return null
    try {
      const probe = await execFileP('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', videoPath])
      const dur = Math.max(1, Number(String(probe.stdout).trim()) || 14)
      // Clip video spans ~[endMs - dur, endMs] in wall-clock; map to recording time.
      // Recording started after the clip did (ears armed during the action):
      // delay the audio by the gap instead of pulling it to the clip's start.
      const offset = recordingMsAt(a.clock, endMs - dur * 1000) / 1000
      if (!overlapsClip(a, endMs - dur * 1000, endMs)) return null
      // Only what was recorded during the clip: on a slow audio clock the clip's
      // span is shorter in the recording, so later audio must not run on into it.
      const span = Math.max(0, recordingMsAt(a.clock, endMs) / 1000 - Math.max(0, offset))
      const seek = offset >= 0 ? ['-ss', String(offset), '-t', span.toFixed(3)] : ['-itsoffset', String(-offset), '-t', span.toFixed(3)]
      const out = join(RUN_DIR, `req-${String(n).padStart(3, '0')}-withaudio.mp4`)
      await execFileP('ffmpeg', ['-y', '-loglevel', 'error', '-i', videoPath, ...seek, '-i', a.wav,
        // apad: silence after the recorded span, so -shortest keeps the clip's full video.
        '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-af', 'apad', '-c:a', 'aac', '-b:a', '128k', '-shortest', out])
      return existsSync(out) ? out : null
    } catch { return null }
    finally { try { rmSync(a.wav, { force: true }) } catch { /* ignore */ } }
  }
  // EARS ON ANY TAB. Page-audio capture used to be armed only by the boot
  // room-join on tab 0, so a voice session in any other tab was deaf: /say
  // "succeeded" with an empty transcript and /hear threw. The ears now arm
  // themselves on whichever tab is spoken to or listened on, and every answer
  // says what state they were in, so "the agent was silent" can be told apart
  // from "nobody was listening".
  // `heardSince`: did the ears detect sound (speech-start, or still sounding)
  // since that time? `tapped`: was any page audio source ever recorded?
  const earsState = async (p: Page, since = 0): Promise<{ armed: boolean; startedAt: number | null; audioElements: number; playing: number; tapped?: boolean; heardSince?: boolean; audioClock?: number | null }> =>
    (await Promise.race([
      p.evaluate((since) => {
        const g = globalThis as any
        const c = g.__osbornCapture
        const els = [...document.querySelectorAll('audio,video')] as HTMLMediaElement[]
        const ev: Array<{ type: string; t: number }> = g.__osbornEars ?? []
        const last = ev[ev.length - 1]
        return { armed: !!c, startedAt: c?.startedAt ?? null, audioElements: els.length, playing: els.filter((e) => !e.paused && (e.srcObject || e.currentSrc)).length,
          tapped: !!g.__osbornAudioAnchor, heardSince: ev.some((e) => e.type === 'speech-start' && e.t >= since) || last?.type === 'speech-start',
          audioClock: g.__osbornClock?.rate?.() ?? null }
      }, since),
      new Promise<null>((r) => setTimeout(() => r(null), 3000)),
    ]).catch(() => null)) ?? { armed: false, startedAt: null, audioElements: 0, playing: 0, unknown: true }
  const ensureEars = async (p: Page) => {
    const before = await earsState(p) as Awaited<ReturnType<typeof earsState>> & { unknown?: boolean }
    // A page too busy to answer is NOT "unarmed": arming again would replace
    // the existing recording and orphan its recorder. Only arm on a clear no.
    if (before.armed || before.unknown) return { ...before, armedNow: false }
    await startElementCapture(p).catch(() => {})
    return { ...(await earsState(p)), armedNow: true }
  }
  // AUDIBLE PROOF for a spoken turn: the true-time video clip plus BOTH sides
  // of the audio — what the tester said (the synthesized utterance, placed at
  // the instant it was played into the mic) and what the page played back
  // (the ears' recording, aligned through its audio clock). Returns null when there is
  // no audio at all to add.
  const muxSayAudio = async (clip: { path: string; startMs: number; endMs: number }, saidWav: string | null, playStartMs: number, n: number, captions: { said: string; heard: string }, a: Awaited<ReturnType<typeof peekAudioToWav>>, timeoutMs = 45000): Promise<{ path: string; said: boolean; heard: boolean } | null> => {
    const args = ['-y', '-loglevel', 'error', '-i', clip.path]
    const filters: string[] = []; const labels: string[] = []
    let idx = 1
    const said = !!saidWav && existsSync(saidWav) && playStartMs > 0
    if (said) {
      const d = Math.round(playStartMs - clip.startMs)
      // d < 0: the clip starts AFTER the utterance began (a turn longer than
      // the frame buffer) — skip that much of the wav instead of pinning the
      // whole utterance to the start of the clip.
      if (d < 0) args.push('-ss', (-d / 1000).toFixed(3))
      args.push('-i', saidWav!); filters.push(`[${idx}:a]aresample=48000${d > 0 ? `,adelay=${d}:all=1` : ''}[s]`); labels.push('[s]'); idx++
    }
    // `a` is the recording the caller decoded once for this turn; the caller deletes it.
    const off = a ? recordingMsAt(a.clock, clip.startMs) / 1000 : 0
    const heard = !!a && overlapsClip(a, clip.startMs, clip.endMs)
    if (a && heard) {
      if (off >= 0) args.push('-ss', off.toFixed(3))
      args.push('-t', Math.max(0, recordingMsAt(a.clock, clip.endMs) / 1000 - Math.max(0, off)).toFixed(3))  // nothing recorded after the clip
      args.push('-i', a.wav)
      filters.push(`[${idx}:a]aresample=48000${off < 0 ? `,adelay=${Math.round(-off * 1000)}:all=1` : ''}[h]`); labels.push('[h]'); idx++
    }
    if (!labels.length) return null
    const out = join(RUN_DIR, `req-${String(n).padStart(3, '0')}-say-av.mp4`)
    // Bounded: an unbounded apad never ends once video is re-encoded.
    const clipDur = Math.max(1, (clip.endMs - clip.startMs) / 1000)
    // Players autoplay muted, so the clip SHOWS its sound: waveform + captions.
    // loudnorm resamples to 192kHz: back to 48kHz, or the waveform and AAC encode work on 4x the samples.
    filters.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:duration=longest,apad=whole_dur=${clipDur.toFixed(3)},atrim=0:${clipDur.toFixed(3)},loudnorm=I=-18:TP=-2,aformat=sample_rates=48000:channel_layouts=stereo,asplit=2[a][aw]`)
    // Same width as the clip (OSBORN_CLIP_WIDTH): this re-encode is the costliest step of a turn.
    const W = Number(process.env.OSBORN_CLIP_WIDTH ?? 640), k = W / 1280, px = (v: number) => Math.round(v * k)
    const WAVE_H = px(90) & ~1
    filters.push(`[aw]showwaves=s=${W}x${WAVE_H}:mode=cline:colors=0x46d38a,format=rgba,colorchannelmixer=aa=0.85[wav]`)
    let vchain = `[0:v]scale=${W}:-2,pad=${W}:ih+${WAVE_H}:0:0:black[base];[base][wav]overlay=0:H-${WAVE_H}:shortest=1`
    const capFiles: string[] = []
    if (captions) {
      const saidAt = said ? Math.max(0, (playStartMs - clip.startMs) / 1000) : 0
      const saidFor = said ? Math.max(1.5, (await execFileP('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', saidWav!]).then((r) => Number(String(r.stdout).trim()) || 3).catch(() => 3))) : 0
      const box = `box=1:boxcolor=black@0.65:boxborderw=${px(10)}:fontcolor=white:fontsize=${Math.max(12, px(24))}:x=${px(24)}`
      // Captions are burned into a public clip: redact first (the audio track itself cannot be).
      const wrap = (t: string) => redactDiagnostics(t).replace(/\s+/g, ' ').trim().slice(0, 220).replace(/(.{1,80})(\s|$)/g, '$1\n').trim()
      const cap = (name: string, text: string) => { const f = join(RUN_DIR, `_cap-${n}-${name}.txt`); writeFileSync(f, text); capFiles.push(f); return f.replace(/\\/g, '/').replace(/:/g, '\\:') }
      if (said) vchain += `,drawtext=textfile='${cap('said', `TESTER SAID: ${wrap(captions.said)}`)}':${box}:y=${px(24)}:enable='between(t\\,${saidAt.toFixed(2)}\\,${(saidAt + saidFor).toFixed(2)})'`
      const replyFrom = said ? saidAt + saidFor : 0
      vchain += `,drawtext=textfile='${cap('heard', captions.heard ? `HEARD BACK (transcript): ${wrap(captions.heard)}` : 'NO SPEECH TRANSCRIBED in reply (any sound is still in the audio and waveform)')}':${box}:y=h-${WAVE_H}-${px(24)}-th:enable='gte(t\\,${replyFrom.toFixed(2)})'`
    }
    filters.push(`${vchain}[v]`)
    try {
      await execFileP('ffmpeg', [...args, '-filter_complex', filters.join(';'), '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', '-shortest', out], { timeout: timeoutMs })
      return existsSync(out) ? { path: out, said, heard } : null
    } catch (e) { mark(`audio mux failed: ${(e as Error).message.slice(0, 100)}`); return null }
    finally { for (const f of capFiles) { try { rmSync(f, { force: true }) } catch { /* ignore */ } } }
  }
  // TAB HUD — ONLY for headless/CDP capture, where the screencast has no
  // browser chrome and tabs would be invisible. In full-window (display) mode
  // the REAL tab strip is on camera, so the injected badge is clutter on the
  // page — removed per user (2026-07-31).
  const updateTabHud = async () => {
    if (FULL_WINDOW) {
      await Promise.all(allPages().map((p) => p.evaluate(() => document.getElementById('__osb_tabhud')?.remove()).catch(() => {})))
      return
    }
    const pages = allPages()
    const activeI = pages.indexOf(active)
    await Promise.all(pages.map((p, i) => p.evaluate((info: { i: number; n: number; isActive: boolean }) => {
      let el = document.getElementById('__osb_tabhud')
      if (!el) {
        el = document.createElement('div'); el.id = '__osb_tabhud'
        Object.assign(el.style, { position: 'fixed', bottom: '6px', left: '6px', zIndex: '2147483647', background: 'rgba(15,15,20,0.72)', color: '#ffd479', font: '600 10px monospace', padding: '3px 8px', borderRadius: '6px', pointerEvents: 'none', border: '1px solid rgba(255,212,121,0.4)' })
        document.documentElement.appendChild(el)
      }
      el.textContent = `TAB ${info.i + 1}/${info.n}${info.isActive ? ' • ACTIVE' : ''} — ${location.host}${location.pathname}`
    }, { i, n: pages.length, isActive: i === activeI }).catch(() => { /* page navigating */ })))
  }
  // MULTI-AGENT TAB REGISTRY — several director agents can share one engine
  // without stepping on each other: a tab can be CLAIMED by an owner name;
  // /act & /say on a tab claimed by someone else are refused (409) unless the
  // matching owner is passed. Unclaimed tabs are free-for-all. The registry
  // travels in /status and persists across sleep with the tab state.
  const tabOwners = new Map<Page, { owner: string; claimedAt: number }>()
  const ownerOf = (p: Page) => tabOwners.get(p)?.owner ?? null

  // ── MULTI-AGENT RESILIENCE (v22) — one engine, many drivers, SAFE ──────────
  // Isolation-by-duplication (a 2nd engine) was a crutch; this makes ONE engine
  // safe for concurrent directors. Each driver is identified by the x-driver-id
  // header (default 'default'). Ownership is DEFAULT-ON, not opt-in: a tab is
  // owned by whoever opened it. An ACTION LOCK serializes bring-to-front + act
  // + capture so two drivers can't interleave in the single Chromium. Each
  // driver acts on ITS OWN tab, never a shared global one — so a foreign
  // /dashboard tab can never bleed into your run again.
  const driverId = (req: import('http').IncomingMessage): string => canonicalDriverId(req.headers['x-driver-id'])
  // Which profile a request's new tabs open in: an explicit x-profile, else the panel's
  // signed-in person (driver id person:<email>), else the shared profile.
  const profileOf = (req: import('http').IncomingMessage): string => {
    // Named profiles live in their own namespace: an x-profile can never open a person's profile.
    // The engine token is the trust boundary: whoever holds it can drive any tab anyway.
    const named = String(req.headers['x-profile'] || '').trim().toLowerCase().replace(/\s+/g, ' ')
    if (named) return `agent:${named}`
    const d = driverId(req)
    return d.startsWith('person:') && d.length > 7 ? d : ''
  }
  const driverActive = new Map<string, Page>()  // driver → its current tab
  let castBy: string | null = null  // who cast the tab the public live view shows
  // Any ownership change (release, takeover, handback, /end) ends a cast of that tab, so
  // a person who takes control is never broadcast; the new owner can cast it again.
  const endCastIf = (p: Page, why: string) => { if (live?.castTab() === p) { live.setCast(null); castBy = null; mark(`cast ended: ${why}`) } }
  // The driver's own tab: its current one, else the newest tab it owns.
  const driverTab = (driver: string): Page | undefined => {
    const t = driverActive.get(driver)
    return t && !t.isClosed() ? t : [...allPages()].reverse().find((p) => tabOwners.get(p)?.owner === driver)
  }
  const callerTab = (driver: string): Page => driverTab(driver) ?? active
  // What a no-index /tab close|navigate may touch: a tab the driver owns, never tab 0.
  const ownTab = (driver: string): Page | null => ownDefaultTab(allPages(), driverActive.get(driver), ownerOf, driver)
  // People in the /browser panel (driver person:<email>) see only their own tabs, tasks,
  // logs and audio. Token-holding agents keep the full view: a tester's supervisor reviews
  // the tester's clips and tabs.
  const seesTab = (driver: string, p: Page) => seesTabOf(ownerOf(p), driver)
  const seesTask = (driver: string, t: any) => eventVisibleTo([t?.tab?.owner ?? null], driver)
  // The driver's current tab only while it is theirs: what their /status, /stream and /audio show.
  const ownedTab = (driver: string): Page | null => { const t = driverTab(driver); return t && ownerOf(t) === driver ? t : null }
  // The tab list and one tab as `viewer` may see them (/status and every /tab reply).
  // `take`: whether the viewer may take control of the tab (personMayTake), so the /browser panel never copies the rule.
  const tabListFor = (viewer: string) => { const pages = allPages(); return tabsFor(pages, ownerOf, (p) => p.url(), viewer).map((t) => ({ ...t, ...deviceOf(pages[t.i]), take: personMayTake(viewer, t.i, ownerOf(pages[t.i]), pageProfile.get(pages[t.i])) })) }
  const tabSeenBy = (viewer: string, p: Page | null) => (!p ? null : { ...activeTab(p), owner: ownerSeenBy(ownerOf(p), viewer), ...(seesTab(viewer, p) ? {} : { url: '' }) })
  // When each driver last sent a command: a driver counts as still working for 10 minutes.
  const driverSeen = new Map<string, number>()
  const seenRecently = (d: string) => Date.now() - (driverSeen.get(d) ?? 0) < 600000
  const isWorking = (d: string) => seenRecently(d) && !!driverActive.get(d) && !driverActive.get(d)!.isClosed()
  let actionChain: Promise<unknown> = Promise.resolve()
  let inflight = 0  // commands running or queued; capture never pauses under one
  // A plain page scroll is done by the engine itself (mouse wheel), never the brain.
  const PLAIN_SCROLL = /^\s*(?:please\s+)?scroll\s+(?:(?:the\s+)?(?:page|window)\s+)?(?:(down|up)|(?:back\s+)?to\s+the\s+(?:very\s+)?(top|bottom|beginning|end|start))(?:\s+(?:of\s+)?(?:the\s+)?(?:page|window))?(?:\s+(?:by\s+)?(?:about\s+|roughly\s+)?(?:(\d+)\s*(?:px|pixels?)|(a|one|two|three|half\s+a)\s+(?:screen|page|viewport)s?|a\s+(?:bit|little)))?\s*\.?\s*$/i
  const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
    // The cap counts from when this command STARTS, not when it was queued, so
    // commands waiting behind a stuck one are released one at a time.
    let timer: NodeJS.Timeout | undefined
    let release!: () => void
    let deadline = 0
    const released = new Promise<void>((done) => { release = done })
    const start = () => { lockDeadline = deadline = Date.now() + LOCK_MAX_MS; timer = setTimeout(() => { mark(`a command held the action lock past ${LOCK_MAX_MS / 1000}s — letting the next one run`); release() }, LOCK_MAX_MS); return fn() }
    const run = actionChain.then(start, start)
    inflight++
    actionChain = released
    const done = () => { inflight--; clearTimeout(timer); if (lockDeadline === deadline) lockDeadline = 0; release() }
    run.then(done, done)
    return run as Promise<T>
  }
  // Point the module-level `active` at the driver's tab + bring it to front.
  // Called ONLY under withLock. /act and /say keep their own tab (`page`), so a
  // command still running past LOCK_MAX_MS never acts on the next driver's tab.
  const focusDriverTab = async (driver: string): Promise<void> => {
    driverSeen.set(driver, Date.now())
    await focusTab(driver, driverTab(driver) || allPages()[0])
  }
  // Make `tab` the driver's tab and the one on screen (front + live stream).
  const focusTab = async (driver: string, tab: Page): Promise<void> => {
    driverActive.set(driver, tab)
    active = tab
    await tab.bringToFront().catch(() => {})
    await live?.retarget(tab).catch(() => {})
  }
  // Enforced (not warned): a driver may not act on a tab OWNED BY ANOTHER.
  // SUPERVISOR TAKEOVER — a human (or supervising agent) borrows a driver's
  // tab and hands it back. While borrowed, the original driver's requests get
  // a 409 that says "paused, retry" (not "open your own tab"), and handback
  // restores its ownership so it resumes exactly where the supervisor left it.
  const takeovers = new Map<Page, { by: string; prevOwner: string | null; since: number; seen?: number }>()
  // When `driver` (a person) took control of `p`: their logs and audio start there.
  const takenSince = (driver: string, p: Page): number | null => { const tk = takeovers.get(p); return isPersonDriver(driver) && tk?.by === driver ? tk.since : null }
  // A takeover ends (handback, idle, /end, a person's release): the tab goes back to its
  // previous owner, or to nobody, and any cast of it ends.
  const endTakeover = (p: Page, tk: { prevOwner: string | null }, why: string) => {
    takeovers.delete(p)
    if (tk.prevOwner) tabOwners.set(p, { owner: tk.prevOwner, claimedAt: Date.now() }); else tabOwners.delete(p)
    endCastIf(p, why)
  }
  // A person who closes the panel while in control must not pause the agent
  // forever: a takeover with no input for 10 minutes is handed back.
  const TAKEOVER_IDLE_MS = 10 * 60 * 1000
  setInterval(() => {
    for (const [p, tk] of takeovers) {
      if (Date.now() - (tk.seen ?? tk.since) < TAKEOVER_IDLE_MS) continue
      endTakeover(p, tk, 'idle handback')
      mark(`tab HANDBACK (idle takeover by ${tk.by}): ${allPages().indexOf(p)}`); saveTabState()
      notify('handback', { i: allPages().indexOf(p), by: tk.by, owner: tk.prevOwner, url: p.url(), reason: 'idle' })
    }
  }, 60000).unref()
  const guardOwnership = (driver: string): Record<string, unknown> | null => {
    const t = callerTab(driver)
    const o = tabOwners.get(t)?.owner
    if (o === driver) return null
    // A person acts only on a tab they own (personOwns): never on tab 0 or another unowned tab by fallback.
    if (!o) return isPersonDriver(driver) && !personOwns(o, driver) ? { ok: false, code: 'no_own_tab', error: 'you have no tab of your own — open one (/tab {"op":"open","url":…}) or take control of one first' } : null
    const tk = takeovers.get(t)
    if (tk && tk.prevOwner === driver) return {
      ok: false, code: 'paused_by_supervisor', by: ownerSeenBy(tk.by, driver), since: tk.since, retryAfterSec: 5,
      error: `your tab is temporarily taken over by "${ownerSeenBy(tk.by, driver)}" — do NOT open a new tab; retry this same request every ~5s until it succeeds, then re-check the page (the supervisor may have navigated)`,
    }
    return { ok: false, code: 'tab_owned', owner: ownerSeenBy(o, driver), error: `that tab is owned by "${ownerSeenBy(o, driver)}" — you are "${driver}"; open your own tab (pass x-driver-id and /tab open)` }
  }

  // STATE ACROSS SLEEP — persist the tab layout (urls, active index, owners)
  // on every change; on boot, reopen it. The engine wakes where it left off.
  const TAB_STATE = join(OUT_DIR, 'last-tabs.json')
  const saveTabState = () => {
    try {
      const pages = allPages()
      writeFileSync(TAB_STATE, JSON.stringify({
        savedAt: Date.now(), activeIndex: pages.indexOf(active),
        tabs: pages.map((p) => ({ url: p.url(), owner: ownerOf(p), profile: pageProfile.get(p) || undefined, device: pageDevice.get(p), ...(live?.castTab() === p ? { cast: castBy } : {}) })),
      }, null, 2))
    } catch { /* ignore */ }
  }

  // Stamp a task into the manifest. rel0/rel1 are ms since audio-capture start
  // (the audio timeline), so transcript windows line up with task windows.
  // Every task records WHICH TAB it ran on ({i, url} at execution time) — the
  // per-tab memory that lets a director reconstruct what happened where.
  const activeTab = (p: Page = active) => ({ i: allPages().indexOf(p), url: p.url(), owner: ownerOf(p), ...deviceOf(p) })
  // Clips still encoding after their reply; GET /clip and /media wait on them.
  const pendingClips = new Map<number, Promise<unknown>>()
  const awaitClip = async (n: number) => { const p = pendingClips.get(n); if (p) await Promise.race([p, new Promise((r) => setTimeout(r, 90000))]) }
  const stampTask = (n: number, label: string, startMs: number, clip: string | null, artifact: string | null, text?: string, heard?: string, page: Page = active, clipPending = false) => {
    const endMs = Date.now()
    touchTab(page)
    const devtools = devtoolsBufs.get(page)?.summary(takenSince(ownerOf(page) ?? '', page) ?? undefined) ?? null
    const rec = { n, label, text, heard, tab: activeTab(page), startMs, endMs, rel0: Math.max(0, startMs - tCapture), rel1: Math.max(0, endMs - tCapture), clip, clipPending, artifact, devtools }
    tasks.push(rec); writeManifest(); writeDevtoolsFile(); saveTabState()
    // #120: snapshot journey progress on every task so a restart recovers a
    // journey that points at the work already done (saveJourneyState no-ops
    // when no journey is open).
    saveJourneyState('active')
    notifyRef('task', { task: { n, label, text, heard, tab: rec.tab }, clipUrl: clip || clipPending ? `${PUBLIC_BASE}/clip?n=${n}` : null, artifactUrl: artifact ? `${PUBLIC_BASE}/artifact?n=${n}` : null })
    return rec
  }

  // (room join + tab restore run in background after server.listen — see below)
  // Self-host auth: when OSBORN_ENGINE_TOKEN is set (always on public
  // deployments — Fly exposes the control port), every request must carry it.
  const TOKEN = process.env.OSBORN_ENGINE_TOKEN
  // The engine's public base (Fly app or OSBORN_ENGINE_PUBLIC_URL); '' on a local run.
  const PUBLIC_BASE = (process.env.OSBORN_ENGINE_PUBLIC_URL || (process.env.FLY_APP_NAME ? `https://${process.env.FLY_APP_NAME}.fly.dev/control` : '')).replace(/\/+$/, '')
  // Fail closed (#320): a public deployment with no token refuses every control
  // route (503 engine_token_missing) instead of serving them to anyone. Local
  // runs (no public base) stay open, as before.
  const TOKEN_MISSING = !TOKEN && !!PUBLIC_BASE
  // PUBLIC EVIDENCE LINKS — proof an agent can actually paste into an issue.
  // /clip and /artifact need the engine token, so a link to them is a 401 for
  // every reader (and for GitHub's image proxy): testers "had" evidence but
  // could not attach it. Each task now also gets signed, token-free URLs
  //   /media/<run>/<n>.jpg | .mp4 | .txt ?s=<signature>
  // that anyone holding the link can open, for as long as the run is kept
  // (newest OSBORN_KEEP_RUNS runs on the volume — they survive restarts). The
  // signature is an HMAC over run+file, so links cannot be guessed or walked.
  const SHARE_SECRET = process.env.OSBORN_SHARE_SECRET || (TOKEN ? createHmac('sha256', TOKEN).update('osborn-share-links').digest('hex') : randomBytes(24).toString('hex'))
  const shareSig = (run: string, file: string) => createHmac('sha256', SHARE_SECRET).update(`${run}/${file}`).digest('hex').slice(0, 24)
  const evidenceFor = (base: string, run: string, n: number, has: { clip?: boolean; shot?: boolean }) => {
    const u = (file: string) => `${base}/media/${run}/${file}?s=${shareSig(run, file)}`
    const screenshot = has.shot ? u(`${n}.jpg`) : null
    const clip = has.clip ? u(`${n}.mp4`) : null
    const log = u(`${n}.txt`)
    return {
      run, task: n, public: true, screenshot, clip, log,
      // Paste-ready: the image renders inline on GitHub, the rest are links.
      markdown: [screenshot ? `![task ${n} screenshot](${screenshot})` : null, clip ? `[task ${n} clip (mp4)](${clip})` : null, `[task ${n} console + network log](${log})`].filter(Boolean).join('\n'),
      note: `public links, no token needed; kept while run ${run} is among the newest ${KEEP_RUNS} runs — GET /evidence?run=${run}&n=${n} re-issues them`,
    }
  }
  const loadRunTasks = (run: string): any[] | null => {
    if (run === RUN_STAMP) return tasks as any[]
    try { return JSON.parse(readFileSync(join(RUNS_ROOT, run.replace(/[^A-Za-z0-9T:-]/g, ''), 'manifest.json'), 'utf8')).tasks ?? [] } catch { return null }
  }
  let lastActivity = Date.now()

  // MEETING AWARENESS (v14, from a real kill): the engine idle-stopped 10min
  // into a live Google Meet (driver hadn't opened a journey, so hold-awake
  // never engaged) and its shutdown clicked Disconnect — turning a survivable
  // participant blip into an explicit leave that nulled the agent's LLM while
  // the Recall bot sat deaf in the call. The engine now detects meeting state
  // from its own page and self-protects, no driver discipline required.
  const meetingActive = async (): Promise<boolean> => {
    try {
      return (await Promise.race([
        active.evaluate(() => /In Meeting|Joining…|Joining\.\.\./i.test(document.body?.innerText || '')),
        new Promise<boolean>((r) => setTimeout(() => r(false), 2500)),
      ])) as boolean
    } catch { return false }
  }

  // EVENT WEBHOOKS — push, not poll. When OSBORN_WEBHOOK_URL is set, the
  // engine POSTs JSON events there (fire-and-forget, 5s cap): task completions
  // (with media URLs), page navigations, tab changes, journey saves, page
  // errors, engine lifecycle. Optional OSBORN_WEBHOOK_TOKEN rides along as
  // x-engine-token. Failures mark once (no log spam) and never block work.
  const WEBHOOK_URL = process.env.OSBORN_WEBHOOK_URL || null
  const WEBHOOK_TOKEN = process.env.OSBORN_WEBHOOK_TOKEN || null
  let webhookFailures = 0
  // LIVE EVENT SUBSCRIPTION — the in-session twin of webhooks: GET /events is
  // an SSE stream on the same control connection. Subscribers get every event
  // the moment it happens (plus the last 25 on connect, so a reconnect misses
  // nothing recent). A sleeping engine says goodbye first (engine_stopping),
  // so subscribers KNOW the stream died on purpose. SSE listeners do NOT hold
  // the engine awake (commands and stream viewers do).
  // Each subscriber with its driver id: a /browser panel person gets only public
  // events and events about their own tabs (owners read when the event fires).
  const eventClients = new Map<import('http').ServerResponse, string>()
  const eventRing: Array<{ evt: string; owners: Array<string | null> }> = []
  const notify = (event: string, payload: Record<string, unknown> = {}) => {
    const evt = redactJson({ event, t: Date.now(), run: RUN_STAMP, ...payload })  // serialized once, already redacted
    const owners = eventOwners(payload, (i) => { const p = allPages()[i]; return p ? ownerOf(p) : null })
    eventRing.push({ evt, owners }); if (eventRing.length > 25) eventRing.shift()
    for (const [c, d] of eventClients) if (eventVisibleTo(owners, d)) { try { c.write(`data: ${evt}\n\n`) } catch { eventClients.delete(c) } }
    if (!WEBHOOK_URL) return
    fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(WEBHOOK_TOKEN ? { 'x-engine-token': WEBHOOK_TOKEN } : {}) },
      body: evt,
      signal: AbortSignal.timeout(5000),
    }).then(() => { webhookFailures = 0 })
      .catch(() => { if (++webhookFailures === 1) mark(`webhook delivery failing → ${WEBHOOK_URL}`) })
  }
  // Delivery-proof sink: point OSBORN_WEBHOOK_URL at this engine's own
  // /webhook-sink to verify the full HTTP push path, or read what an external
  // receiver would have gotten.
  const webhookSink: Array<Record<string, unknown>> = []
  notifyRef = notify
  notify('engine_ready', { live: live?.url, profile: manifest.profile, useAuth, captureMode: manifest.captureMode })

  // JOURNEY FRAMING — the "user feel" container around a test. A journey has
  // a name and a beginning; /journey end CLEANS UP (extra tabs closed,
  // default viewport restored) and PROMOTES the step sequence into
  // knowledge/<site>/journeys/ — the layer where a deployment learns each
  // site's real paths over time. A journey with an `owner` is also the
  // MISSION LOCK (v13, born of two real mid-mission machine kills — one from
  // each track): /status carries `mission` so any other driver/deployer sees
  // the engine is claimed, and idle-stop HOLDS while a mission is active
  // (capped at 2h so a forgotten journey can't hold the machine forever).
  let journey: { name: string; goal?: string; owner?: string; startStep: number; startTaskN: number; startUrl: string; startedAt: number; recovered?: boolean; recoveredOwner?: string } | null = null

  // ── #120: JOURNEY SURVIVES AN ENGINE RESTART ───────────────────────────────
  // `journey` and `RUN_STAMP` are process-memory only. A mid-journey restart
  // (crash / OOM / Fly machine recycle — observed at the Say step, where the
  // edge proxy returns an EMPTY 502 as the dying process drops the connection)
  // starts a fresh process that re-stamps the run id and nulls the journey, so
  // /status reads journey:null and /journey end 400s "no journey in progress".
  // Persist the active journey to a VOLUME-DURABLE file (the same OUT_DIR the
  // tab-state restore already survives sleep on) and ADOPT it on the next boot,
  // keeping run-id continuity (previousRun). Opt out with OSBORN_RECOVER_JOURNEY=0.
  const JOURNEY_STATE = join(OUT_DIR, 'journey-state.json')
  let restoredFromRun: string | null = null
  const saveJourneyState = (status: 'active' | 'ended') => {
    try {
      if (!journey) return
      const pj: PersistedJourney = { name: journey.name, goal: journey.goal, owner: journey.owner ?? journey.recoveredOwner, startUrl: journey.startUrl, startedAt: journey.startedAt, steps: scenarioSteps.slice(journey.startStep) }
      writeFileSync(JOURNEY_STATE, JSON.stringify(buildJourneyState(RUN_STAMP, status, pj, reqN, tasks.length, Date.now()), null, 2))
    } catch { /* never block the journey on a persistence miss */ }
  }
  const addStep = (kind: string, value: string) => { scenarioSteps.push({ kind, value }); writeScenario(); saveJourneyState('active') }
  if (process.env.OSBORN_RECOVER_JOURNEY !== '0') {
    try {
      const persisted = existsSync(JOURNEY_STATE) ? (JSON.parse(readFileSync(JOURNEY_STATE, 'utf8')) as JourneyStateFile) : null
      const decision = decideRecovery(persisted, { now: Date.now(), currentRun: RUN_STAMP })
      if (decision.recover && decision.journey) {
        // Re-home the step/task counters onto THIS process (the persisted
        // indices belonged to the dead process). Re-save under the new run id
        // so a SECOND restart chains from here, not from the stale run.
        // Steps done before the restart are carried over so /journey end can
        // still save them. The mission lock (owner) is NOT restored: a crash or
        // redeploy must not lock other drivers out for up to 2h. The old owner is
        // kept aside: only they may continue the journey (#171).
        const startStep = scenarioSteps.length
        scenarioSteps.push(...(decision.journey.steps ?? []))
        journey = { name: decision.journey.name, goal: decision.journey.goal, owner: undefined, startStep, startTaskN: reqN, startUrl: decision.journey.startUrl, startedAt: decision.journey.startedAt, recovered: true, recoveredOwner: decision.journey.owner }
        restoredFromRun = decision.previousRun ?? null
        manifest.previousRun = restoredFromRun
        saveJourneyState('active')
        mark(`journey RECOVERED across restart: "${journey.name}"${restoredFromRun ? ` (previous run ${restoredFromRun})` : ''} — ${decision.reason}`)
        notify('journey_recovered', { name: journey.name, owner: journey.owner ?? null, previousRun: restoredFromRun })
      } else if (persisted && persisted.status === 'active') {
        mark(`journey not recovered — ${decision.reason}`)
      }
    } catch (e) { mark(`journey recovery read failed: ${(e as Error).message.slice(0, 100)}`) }
  }

  // Fetch-nag (v13): clips that were returned but never downloaded — the
  // act-verify gate's teeth. GET /clip marks a task reviewed-able.
  const fetchedClips = new Set<number>()

  // PROCESS DEPTH (v19) — the infra signal for "action vs process". An
  // ACTION is one /act; a PROCESS is exploration that STACKS steps across
  // pages. We track distinct pages visited + action count so a thin,
  // robotic single-navigation is VISIBLE (depth:{pages:1,actions:1}) next to
  // a real exploration (pages:5,actions:12). Surfaced in /status live and
  // saved into each journey so the recipes self-classify action|process.
  const visitedPages = new Set<string>()
  let actionCount = 0
  const noteVisit = (p: Page) => { try { visitedPages.add(new URL(p.url()).pathname) } catch { /* ignore */ } }
  const depthNow = () => ({ pages: visitedPages.size, actions: actionCount, kind: actionCount <= 1 ? 'action' : 'process', thin: visitedPages.size <= 1 && actionCount <= 1 })
  // GRACEFUL SHUTDOWN — used by POST /end AND the idle watchdog. Every step
  // bounded + a hard watchdog: a hung Stagehand/CDP close must never wedge
  // the engine (the manifest's predecessor tasks.json was lost to exactly
  // that hang because it only wrote after a clean teardown).
  const gracefulEnd = async (reason: string) => {
    if (ending) return
    ending = true
    mark(`shutting down — ${reason}`)
    notify('engine_stopping', { reason })
    const watchdog = setTimeout(() => { console.log('[engine] teardown watchdog — force exit'); manifest.endedAt = Date.now(); writeManifest(); process.exit(0) }, 45000)
    const bounded = (p: Promise<unknown> | undefined | null, ms: number) =>
      p ? Promise.race([p.catch(() => null), new Promise((r) => setTimeout(() => r(null), ms))]) : Promise.resolve(null)
    if (pendingClips.size) await bounded(Promise.all(pendingClips.values()), 30000)  // /say clips still encoding
    // MEETING-AWARE SHUTDOWN (v14): while a meeting is active, do NOT click
    // Disconnect or POST /leave-room — an explicit leave kills the copilot
    // instantly, while a silent participant drop is absorbed by the agent's
    // 75s leave-grace (0.9.102), so a quick engine restart resumes cleanly.
    if (await meetingActive()) {
      mark('shutdown WITHOUT disconnect — meeting active; drop rides the agent leave-grace')
      notify('engine_stopping_meeting_active', { reason })
    } else if (joinedRoom) {
      // ONLY when a voice room was joined, and ONLY on the room tab (tab 0).
      // This used to run on every shutdown against whatever tab was active, so
      // an idle-stop on a third-party site told the brain to click that site's
      // "Leave"/"Disconnect"-looking button.
      const roomTab = allPages()[0]
      if (roomTab && !roomTab.isClosed()) active = roomTab
      await bounded(brain('Click the Disconnect or Leave button to end the voice session').catch(() => null), 12000)
      await active.waitForTimeout(2000).catch(() => {})
      await bounded(fetch(`${AGENT_URL}/leave-room`, { method: 'POST' }), 5000)
    }
    const audioOut = join(RUN_DIR, 'audio-capture.webm')
    const savedAudio = await bounded(saveCapture(active, audioOut).then(() => audioOut), 10000)
    manifest.audioCapture = savedAudio ? 'audio-capture.webm' : null
    await bounded(stagehand?.close(), 8000)
    await bounded(live?.stop(), 5000)
    await bounded(saveProfiles(), 8000)
    for (const c of contexts.values()) await bounded(c.close(), 8000)
    await bounded(browser.close(), 8000)
    manifest.endedAt = Date.now()
    writeManifest()
    clearTimeout(watchdog)
    server.close()
    console.log(`[engine] done — run artifacts in ${RUN_DIR}`)
    process.exit(0)
  }
  // A deploy or restart stops the process mid-command (#324). Every open command is answered with
  // a retryable 503 engine_restarting first, so the caller never gets the proxy's empty 502.
  const openCommands = new Set<import('http').ServerResponse>()
  const onStopSignal = (sig: NodeJS.Signals) => {
    mark(`${sig} received — answering ${openCommands.size} open command(s) with engine_restarting`)
    for (const r of openCommands) {
      json(r, { ok: false, code: 'engine_restarting', retryable: true, retryAfterSec: 30, run: RUN_STAMP, ...(journey ? { journey: journey.name } : {}),
        error: `the engine is restarting (${sig}) and this request did not finish — retry it in about 30s; an active journey is carried across the restart (/status shows previousRun and restartRecovered)` }, 503)
    }
    if (ending) return  // a graceful end is already on its way out
    writeManifest()
    setTimeout(() => process.exit(sig === 'SIGTERM' ? 143 : 130), 500)  // let the replies flush through the proxy
  }
  process.once('SIGTERM', onStopSignal)
  process.once('SIGINT', onStopSignal)
  const server = createServer(async (req, res) => {
    try {
      const path = (req.url || '').split('?')[0]
      // Media/result URLs in responses are ABSOLUTE when the request came in
      // through the stream-port passthrough (it tells us the public base), so
      // a remote agent can fetch them as-is instead of guessing what a
      // relative "/clip?n=1" is relative to. Direct :8781 callers get the
      // same relative paths as before.
      // Every link in a response (evidence, clipUrl, artifactUrl, resultUrl) uses one base,
      // absolute even for direct :8781 callers whenever the engine knows its public URL (#251).
      const mediaBase = (String(req.headers['x-control-base'] || '') || PUBLIC_BASE).replace(/\/+$/, '')
      // Liveness and the token posture only — never the token, never engine state.
      if (req.method === 'GET' && path === '/health') return json(res, { ok: true, tokenRequired: !!TOKEN || TOKEN_MISSING, tokenConfigured: !!TOKEN, ...(TOKEN_MISSING ? { code: 'engine_token_missing' } : {}) })
      // HEAD is answered like GET with no body, so link checkers see a good link (#251).
      if ((req.method === 'GET' || req.method === 'HEAD') && path.startsWith('/media/')) {
        // Signed public evidence — checked BEFORE the token gate on purpose.
        const m = path.match(/^\/media\/([A-Za-z0-9T:-]+)\/(\d+)\.(jpg|mp4|txt)$/)
        const sig = new URL(req.url || '', 'http://x').searchParams.get('s') || ''
        if (!m || sig !== shareSig(m[1], `${m[2]}.${m[3]}`)) return json(res, { error: 'bad or missing evidence signature' }, 403)
        if (m[1] === RUN_STAMP && m[3] === 'mp4') await awaitClip(Number(m[2]))
        const t = (loadRunTasks(m[1]) ?? []).find((t: any) => t.n === Number(m[2]))
        if (!t) return json(res, { error: `run ${m[1]} task ${m[2]} is no longer stored (runs are pruned to the newest ${KEEP_RUNS})` }, 404)
        if (m[3] === 'txt') {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' })
          if (req.method === 'HEAD') return res.end()
          return res.end(redactDiagnostics(`run ${m[1]} · task ${t.n} · ${t.label}\n${new Date(t.startMs).toISOString()} → ${new Date(t.endMs).toISOString()}\ntab: ${t.tab?.url ?? ''} (owner: ${t.tab?.owner ?? 'none'})\ninstruction/text: ${t.text ?? ''}\n${t.heard ? `heard: ${t.heard}\n` : ''}\n${t.devtools ?? '(no devtools summary recorded)'}\n`))
        }
        const file = m[3] === 'mp4' ? t.clip : t.artifact
        // A clip that failed after the reply carries its reason (#299): say it, not just "missing".
        if (!file || !existsSync(file)) return json(res, { error: `no ${m[3]} stored for run ${m[1]} task ${m[2]}`, ...(m[3] === 'mp4' && t.clipError ? { clipError: t.clipError } : {}) }, 404)
        if (m[3] === 'mp4' && m[1] === RUN_STAMP) fetchedClips.add(t.n)  // reviewing via the public link counts
        res.writeHead(200, { 'Content-Type': m[3] === 'mp4' ? 'video/mp4' : 'image/jpeg', 'Content-Length': statSync(file).size, 'Cache-Control': 'public, max-age=86400' })
        if (req.method === 'HEAD') return res.end()
        createReadStream(file).on('error', () => res.destroy()).pipe(res)
        return
      }
      if (TOKEN_MISSING) return json(res, { ok: false, code: 'engine_token_missing', error: 'this engine is publicly reachable but OSBORN_ENGINE_TOKEN is not set, so its control API is locked — set the token on the deployment (e.g. fly secrets set OSBORN_ENGINE_TOKEN=…)' }, 503)
      if (TOKEN && req.headers['x-engine-token'] !== TOKEN) return json(res, { error: 'unauthorized — x-engine-token required' }, 401)
      // Any authenticated director command counts as activity for idle-stop.
      // /status is excluded (pollers/health checks must not keep it awake).
      if (path !== '/status') lastActivity = Date.now()
      // A command resumes paused capture and holds it until its response is done.
      if (req.method === 'POST') { live?.resume(); inflight++; openCommands.add(res); res.once('close', () => { inflight--; openCommands.delete(res) }); if (req.headers['x-driver-id']) driverSeen.set(driverId(req), Date.now()) }
      if (req.method === 'GET' && path === '/status') {
        // GROUND TRUTH, not cached flags — the old `inRoom: true` reported a
        // healthy room while the page sat on the "Session paused" idle screen.
        // A person sees their own tab here (the one their stream shows), never the fronted one.
        const viewer = driverId(req)
        const shown: Page | null = isPersonDriver(viewer) ? ownedTab(viewer) : active
        let pageUrl = ''
        let pageState = 'unresponsive'
        let idlePaused = false
        let earsNow: Awaited<ReturnType<typeof earsState>> | null = null
        try {
          if (!shown) pageState = 'none'  // a person with no tab of their own: nothing to show, not frozen
          else {
          pageUrl = shown.url()
          pageState = (await Promise.race([
            shown.evaluate(() => document.readyState),
            new Promise((r) => setTimeout(() => r('unresponsive'), 3000)),
          ])) as string
          if (pageState !== 'unresponsive')
            idlePaused = await shown.evaluate(() => /session paused/i.test(document.body?.innerText || '')).catch(() => false)
          if (pageState !== 'unresponsive') earsNow = await earsState(shown)
          }
        } catch { /* page dead */ }
        // A person's stream is their own tab's recording, so its age is that tab's.
        const journeySeen = !!journey && (!isPersonDriver(viewer) || personOwns(journey.owner, viewer))
        const recAge = recordingAge(earsNow?.startedAt, Date.now())
        const lastFrame = isPersonDriver(viewer) ? (shown ? live?.tabFrameAt(shown) ?? null : null) : live?.lastFrameAt() ?? null
        return json(res, {
          build: ENGINE_BUILD, run: RUN_STAMP, runDir: RUN_DIR, roomReady, pageUrl, pageState, idlePaused,
          // The shown tab's page-audio recording: its age against the decode cap (#185).
          // capturePaused: screen capture is idle-paused; GET /status does not wake it (#214).
          ears: earsNow ? { armed: earsNow.armed, recordingMin: recAge?.minutes ?? null, decodeCapMin: AUDIO_DECODE_CAP_MS / 60000, overCap: !!recAge?.overCap } : null,
          capturePaused: live?.isPaused() ?? false,
          // #49: the in-app Browser panel (PR #51 proxy) and any watcher can see
          // whether the auto-joined chat is alive. agentUnreachable is null when
          // reachable, else "agent unreachable: <host>" (or the join error).
          agentUrl: AGENT_URL || null, agentUnreachable,
          freeMemoryMb: freeMemoryMb(), brain: brainAlive ? 'ready' : reviving ? 'reviving' : 'dead', brainModel: brainAlive ? brainModel : null, brainError: brainAlive ? null : brainError, stt: sttHealth, useAuth, live: live?.url,
          lastFrameAgeMs: lastFrame ? Date.now() - lastFrame : null,
          // A person sees only their own journey and the tasks they may see.
          taskCount: tasks.filter((t) => seesTask(viewer, t)).length, journey: journeySeen ? journey!.name : null,
          // #120: previousRun is set when THIS process adopted a journey from a
          // process that died mid-journey; restartRecovered lets a caller tell
          // "engine restarted (journey carried over)" apart from an app failure,
          // and reach the pre-restart media via /clip?run=<previousRun>.
          previousRun: restoredFromRun, restartRecovered: restoredFromRun != null,
          depth: depthNow(),
          // A person sees other people only as "person" (ownerSeenBy); agent ids stay.
          takeovers: [...takeovers.entries()].map(([p, t]) => ({ i: allPages().indexOf(p), by: ownerSeenBy(t.by, viewer), prevOwner: ownerSeenBy(t.prevOwner, viewer), since: t.since })),
          drivers: [...driverActive.keys()].filter((d) => ownerSeenBy(d, viewer) === d), tabsByOwner: allPages().map((p,i)=>({i, owner: ownerSeenBy(ownerOf(p), viewer)})),
          mission: journeySeen ? { name: journey!.name, owner: ownerSeenBy(journey!.owner, viewer), startedAt: journey!.startedAt } : null,
          activeTab: shown ? { i: allPages().indexOf(shown), url: shown.url() } : null,
          cast: live?.castTab() ? { i: allPages().indexOf(live.castTab()!), by: ownerSeenBy(castBy, viewer) } : null,
          // Another driver's tab is listed (so it can be taken over) without its URL.
          tabs: tabListFor(viewer), marks: isPersonDriver(viewer) ? [] : marks.slice(-12),
        })
      }
      if (req.method === 'GET' && path === '/stream') {
        // Live MJPEG of ONE tab the caller owns — never the fronted tab, which may be
        // someone else's signed-in page. ?tab=i picks one of yours; without it the
        // stream follows your current tab ("Nothing is being shared" while you have none).
        const driver = driverId(req)
        if (!live) return json(res, { ok: false, code: 'stream_unavailable', error: 'the live stream is not running in this engine' }, 503)
        const q = new URL(req.url || '', 'http://x').searchParams.get('tab')
        if (q != null) {
          const tab = allPages()[Number(q)]
          if (!tab) return json(res, { ok: false, code: 'no_tab', error: `no tab ${q} — ${allPages().length} tab(s) open (0-based)` }, 404)
          if (!seesTab(driver, tab)) return json(res, { ok: false, code: 'not_your_tab', owner: ownerSeenBy(ownerOf(tab), driver), error: `tab ${q} is not yours ("${driver}") — you can watch only tabs you opened or took over` }, 409)
          return live.serveFrames(() => (!tab.isClosed() && seesTab(driver, tab) ? tab : null), req, res)
        }
        // A person: their own tab only. Agents and the default driver: their current tab (tab 0 included).
        return live.serveFrames(() => (isPersonDriver(driver) ? ownedTab(driver) : callerTab(driver)), req, res)
      }
      if (req.method === 'GET' && path === '/runs') {
        // All runs on this volume, newest last — pair with /clip?run=.
        let runs: Array<Record<string, unknown>> = []
        try {
          runs = readdirSync(RUNS_ROOT).sort().map((stamp) => {
            try { const m = JSON.parse(readFileSync(join(RUNS_ROOT, stamp, 'manifest.json'), 'utf8')); return { run: stamp, startedAt: m.startedAt, endedAt: m.endedAt, tasks: (m.tasks ?? []).length } }
            catch { return { run: stamp } }
          })
        } catch { /* empty */ }
        return json(res, { current: RUN_STAMP, runs })
      }
      if (req.method === 'GET' && (path === '/clip' || path === '/artifact')) {
        // Retrieve task N's proof media — how a REMOTE director (or the
        // user's machine) pulls video (/clip) and screenshot (/artifact) off
        // a Fly-hosted engine. `run=<stamp>` reaches PAST runs (they persist
        // on the volume; before v13 they 404'd after every restart).
        const q = new URL(req.url || '', 'http://x').searchParams
        const n = Number(q.get('n'))
        const runParam = q.get('run')
        const pastRun = !!runParam && runParam !== RUN_STAMP
        if (!pastRun && path === '/clip') await awaitClip(n)
        const t = (loadRunTasks(pastRun ? runParam : RUN_STAMP) ?? []).find((t: any) => t.n === n)
        if (t && !seesTask(driverId(req), t)) return json(res, { ok: false, code: 'not_your_task', error: `task ${n} ran on another driver's tab` }, 403)
        let file: string | undefined = path === '/clip' ? t?.clip : t?.artifact
        if (!pastRun && path === '/clip' && file) fetchedClips.add(n)
        // audio=1: mux the task's ALIGNED audio slice into the (silent) video
        // clip so a remote/cloud director can HEAR the agent, not just see it.
        // Current run only (past runs' recording is gone).
        if (path === '/clip' && q.get('audio') === '1' && !runParam && file) {
          // A spoken-turn clip already carries both sides of the audio, aligned
          // when it was cut — re-muxing it here dropped the tester's track and
          // shifted the page audio by the transcription time. Serve it as is.
          const alreadyAudible = t?.clipAudio && (t.clipAudio.said || t.clipAudio.heard)
          // Otherwise mux from the tab the task ran on, not whichever tab
          // another driver has fronted since.
          const taskPage = allPages().find((p) => p.url() === t?.tab?.url && ownerOf(p) === (t?.tab?.owner ?? null))
          // No tab left that matches the task: no audio, rather than another tab's.
          if (t?.endMs && !alreadyAudible && taskPage) { const m = await muxClipAudio(file, t.endMs, n, taskPage); if (m) file = m }
          // Say whether audio made it in: no recording on the tab during the clip gives video only.
          res.setHeader('X-Clip-Audio', alreadyAudible || file !== t?.clip ? 'yes' : 'none')
        }
        if (!file || !existsSync(file)) {
          // A clip that failed after the reply carries its reason (#299).
          if (path === '/artifact') return json(res, { ok: false, ...artifactMissing(n, runParam, t) }, 404)
          const failed = t?.clipError
          return json(res, { error: failed ? `task ${n}'s clip failed: ${failed}` : `no ${path.slice(1)} for task ${n}${runParam ? ` in run ${runParam}` : ''} — GET /runs lists runs`, ...(failed ? { clipError: failed } : {}) }, 404)
        }
        res.writeHead(200, { 'Content-Type': path === '/clip' ? 'video/mp4' : 'image/jpeg', 'Content-Length': statSync(file).size })
        createReadStream(file).on('error', () => res.destroy()).pipe(res)
        return
      }
      if (req.method === 'GET' && path === '/logs') {
        // Full devtools state, all tabs — console, network, websockets.
        return json(res, {
          pages: allPages().flatMap((p, i) => {
            if (!seesTab(driverId(req), p)) return []
            const b = devtoolsBufs.get(p)
            // A person who took control sees only what happened since then.
            const from = takenSince(driverId(req), p)
            const lines = from == null ? b : b?.since(from)
            return [{ i, url: p.url(), console: lines?.console.slice(-80) ?? [], network: lines?.network.slice(-80) ?? [] }]
          }),
        })
      }
      if (req.method === 'GET' && path === '/audio') {
        // The whole run's captured audio as mp3 (the agent's voice — which is
        // ABSENT from the video-only clips/stream), from the caller's tab; on a
        // headless cloud engine this is the only way to hear the agent.
        const audioDriver = driverId(req)
        const audioPage = isPersonDriver(audioDriver) ? ownedTab(audioDriver) : callerTab(audioDriver)
        if (!audioPage) return json(res, { ok: false, code: 'no_own_tab', error: 'you have no tab of your own to hear' }, 409)
        const a = await peekAudioToWav(audioPage)
        if (!a) {
          // A GET only reports: arming happens on /act, /say and /hear.
          const ears = await earsState(audioPage)
          return json(res, { error: ears.armed ? 'no audio captured on this tab yet' : 'the ears are not armed on this tab — /act, /say or /hear arms them; then have the page play audio and call /audio again', ears }, 404)
        }
        const mp3 = join(RUN_DIR, `_run-audio-${++peekSeq}.mp3`)
        // A person who took control hears only what played since then.
        const audioFrom = takenSince(audioDriver, audioPage)
        const skipSec = audioFrom == null ? 0 : Math.max(0, recordingMsAt(a.clock, audioFrom) / 1000)
        try { await execFileP('ffmpeg', ['-y', '-loglevel', 'error', ...(skipSec ? ['-ss', skipSec.toFixed(3)] : []), '-i', a.wav, '-c:a', 'libmp3lame', '-q:a', '4', mp3]) }
        catch (e) { return json(res, { error: 'transcode failed: ' + (e as Error).message }, 500) }
        finally { try { rmSync(a.wav, { force: true }) } catch { /* ignore */ } }
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': statSync(mp3).size })
        createReadStream(mp3).on('error', () => res.destroy()).on('close', () => { try { rmSync(mp3, { force: true }) } catch { /* ignore */ } }).pipe(res)
        return
      }
      if (req.method === 'GET' && path === '/evidence') {
        // Re-issue the public evidence links for any stored task — today's run
        // or an earlier one — so evidence can be attached long after the action.
        // No n → every task of the run.
        const q = new URL(req.url || '', 'http://x').searchParams
        const run = q.get('run') || RUN_STAMP
        const list = loadRunTasks(run)
        if (!list) return json(res, { ok: false, code: 'no_run', error: `run ${run} is not stored — GET /runs lists runs` }, 404)
        const wanted = q.get('n') ? list.filter((t: any) => t.n === Number(q.get('n'))) : list
        if (!wanted.length) return json(res, { ok: false, code: 'no_task', error: `no task ${q.get('n')} in run ${run}` }, 404)
        return json(res, { ok: true, run, evidence: wanted.map((t: any) => ({ label: t.label, text: t.text ?? null, tab: t.tab ?? null, ...evidenceFor(mediaBase, run, t.n, { clip: !!(t.clip || t.clipPending), shot: !!t.artifact }) })) })
      }
      if (req.method === 'GET' && path === '/tasks') {
        // This run's task index — same data as manifest.json on disk.
        return json(res, { run: RUN_STAMP, runDir: RUN_DIR, model: 'per-task video; rel0/rel1 are ms on the audio-capture timeline', recordingStartedAt: tCapture, tasks: tasks.filter((t) => seesTask(driverId(req), t)) })
      }
      const body = await readBody(req)
      if (body?.__badJson) return json(res, { ok: false, code: 'bad_json', error: 'the request body is not valid JSON' }, 400)
      // LONG ACTIONS WITHOUT A HELD-OPEN REQUEST: {"async":true} on /act or
      // /say answers 202 with a job id at once and runs the action in the
      // background; GET /result?id=<job> returns pending or the exact response
      // the synchronous call would have given. Proxies in front of an agent
      // commonly cut requests at ~30s — the action kept running, the caller got
      // a 502, and a blind retry performed it twice.
      if (req.method === 'GET' && path === '/result') {
        const id = new URL(req.url || '', 'http://x').searchParams.get('id') || ''
        const j = jobs.get(id)
        if (!j) return json(res, { ok: false, code: 'no_job', error: `no job "${id}" in this run` }, 404)
        if (!j.done) return json(res, { ok: true, done: false, job: id, path: j.path, runningSec: Math.round((Date.now() - j.startedAt) / 1000) }, 202)
        return json(res, { done: true, job: id, status: j.code, ...(j.body as object) }, 200)
      }
      if (body.async === true && (path === '/act' || path === '/say')) {
        const id = `job-${RUN_STAMP.slice(-8)}-${++jobN}`
        jobs.set(id, { done: false, path, startedAt: Date.now() })
        if (jobs.size > 200) jobs.delete(jobs.keys().next().value as string)
        json(res, { ok: true, async: true, job: id, resultUrl: `${mediaBase}/result?id=${id}` }, 202)
        // Everything below now writes its response into the job record.
        let code = 200
        res = { writeHead: (c: number) => { code = c }, end: (b: string) => { let parsed: unknown = {}; try { parsed = JSON.parse(b) } catch { /* ignore */ } jobs.set(id, { done: true, path, startedAt: jobs.get(id)!.startedAt, code, body: parsed }) }, headersSent: false } as any
      }
      if (path === '/webhook-sink') {
        if (req.method === 'POST') { webhookSink.push(body); if (webhookSink.length > 20) webhookSink.shift(); return json(res, { ok: true }) }
        return json(res, { received: webhookSink })
      }
      if (req.method === 'GET' && path === '/events') {
        // Subscribe: SSE feed of everything the engine does, live.
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
        res.write(`: engine events — run ${RUN_STAMP}\n\n`)
        const subscriber = driverId(req)
        for (const e of eventRing) if (eventVisibleTo(e.owners, subscriber)) res.write(`data: ${e.evt}\n\n`)
        eventClients.set(res, subscriber)
        req.on('close', () => eventClients.delete(res))
        return
      }
      if (path === '/act') {
        const driver = driverId(req)
        // The lock covers the action only; clip, screenshot and record run after it.
        const post = await withLock(async () => {
          await focusDriverTab(driver)  // this driver acts on ITS tab, front + focused
          const page = active
          live?.trackPage?.(page)
          const owned = guardOwnership(driver)
          if (owned) return json(res, owned, 409)
          if (typeof body.instruction !== 'string' || !body.instruction.trim()) return json(res, { ok: false, code: 'bad_request', error: '/act needs {"instruction": "<what to do>"}' }, 400)
          if (body.instruction.length > 4000) return json(res, { ok: false, code: 'too_large', error: 'instruction is over 4000 characters — split it into steps' }, 413)
          // A brain-free action (a plain scroll) does not wait on, or fail for, the brain.
          if (!brainAlive && !PLAIN_SCROLL.test(String(body.instruction)) && !(await reviveBrain(true))) return json(res, { ok: false, code: 'brain_unavailable', error: brainDownMsg(), driver, ...NO_USAGE }, 503)
          // Ears on the acted tab, so its clip can carry what the page plays (/clip?n&audio=1).
          await ensureEars(page)
          const t0 = Date.now()
          await updateTabHud()
          // A model/API failure (quota, 429, 5xx, bad key) is an ANSWER, not a
          // crash: say what the provider said so the director can act on it.
          // GROUND TRUTH AROUND THE ACTION: `ok:true` only ever meant "the brain
          // did not throw". Snapshot the page before and after so the response
          // says what actually changed (url, title, scroll, form/text signature).
          const snap = () => Promise.race([
            page.evaluate(() => {
              const v = [...document.querySelectorAll('input,textarea,select')].slice(0, 200).map((e: any) => `${(e.value || '').length}:${e.checked ? 1 : 0}`).join(',')
              // Scroll position of inner scroll containers too (a page whose
              // window never scrolls can still scroll a panel).
              let inner = 0
              for (const e of Array.from(document.querySelectorAll('*')).slice(0, 4000)) { const t = (e as HTMLElement).scrollTop; if (t) inner += Math.round(t) }
              return {
                url: location.href, title: document.title, scrollY: Math.round((globalThis as any).scrollY || 0), innerScroll: inner,
                // Two signatures, kept apart: `form` (field values + focus) only
                // moves when something acts on the page; `text` (visible text
                // length) also moves by itself on animated pages.
                form: `${v}|${document.activeElement?.tagName || ''}`,
                text: (document.body?.innerText || '').length,
              }
            }),
            new Promise<null>((r) => setTimeout(() => r(null), 3000)),
          ]).catch((e) => { console.log(`[engine] page snapshot failed: ${String((e as Error)?.message ?? e).slice(0, 160)}`); return null }) as Promise<{ url: string; title: string; scrollY: number; innerScroll: number; form: string; text: number } | null>
          // VOLATILITY BASELINE (#146): sample the page twice BEFORE acting. If
          // its text changes with nobody touching it (a live widget, a ticker,
          // a typing animation), text is not evidence of anything and is left
          // out of the comparison. Without this an animated landing page made a
          // scroll that never moved report changed:true, with no warning, and
          // the dead recipe stayed in the action cache.
          const pre = await snap()
          await page.waitForTimeout(350).catch(() => {})
          let before = await snap()
          const textVolatile = !!pre && !!before && pre.text !== before.text
          let r: any
          let usageBefore: MetricsTotals | null = null
          const usageNow = async (): Promise<ActUsage> => usageBefore ? metricsDelta(usageBefore, await metricsNow()) : NO_USAGE
          const metricsNow = () => readTotals(stagehand)
          // A tab the action opens (target=_blank, window.open) becomes this driver's tab
          // after the act, so the next /act works where the click led.
          let popup: Page | null = null
          const onPopup = (p: Page) => { popup ??= p }
          page.on('popup', onPopup)
          // A failed act is still a task: it must not vanish from the run.
          const failAct = async (msg: string) => {
            page.off('popup', onPopup)
            mark(`act[${driver}] FAILED: ${msg.slice(0, 90)}`)
            const fn = ++reqN
            const fshot = await reqShot(fn, 'act', page)
            const failTask = stampTask(fn, 'act', t0, null, fshot, body.instruction, undefined, page)
            const failUsage = await usageNow()
            Object.assign(failTask, { tokens: failUsage.tokens, modelMs: failUsage.modelMs }); writeManifest()
            return json(res, { ok: false, code: brainAlive ? 'brain_error' : 'brain_unavailable', error: `the brain could not act: ${msg}`, driver, tokens: failUsage.tokens, modelMs: failUsage.modelMs, brain: brainAlive ? 'ready' : 'dead', brainModel: brainAlive ? brainModel : null, artifact: fshot, artifactUrl: fshot ? `${mediaBase}/artifact?n=${fn}` : null }, brainAlive ? 502 : 503)
          }
          // PLAIN PAGE SCROLLS ARE DONE BY THE ENGINE, NOT THE BRAIN. On the live
          // landing page the brain's scroll action first moved nothing and, on
          // the identical repeat, scrolled back UP to the top for "scroll down".
          // A scroll with no named target needs no model: it is a mouse-wheel
          // gesture of a known size and direction — exact, instant and free.
          const plainScroll = PLAIN_SCROLL.exec(String(body.instruction))
          if (plainScroll) {
            const vp = page.viewportSize() ?? { width: 1280, height: 720 }
            const [, dir, edge, px, screens] = plainScroll
            const size = px ? Number(px) : Math.round(vp.height * 0.9 * (screens ? ({ a: 1, one: 1, two: 2, three: 3 } as Record<string, number>)[screens.toLowerCase()] ?? 0.5 : /bit|little/i.test(plainScroll[0]) ? 0.3 : 1))
            const dy = edge ? (/top|beginning|start/i.test(edge) ? -1e6 : 1e6) : (dir.toLowerCase() === 'up' ? -size : size)
            await page.mouse.move(Math.round(vp.width / 2), Math.round(vp.height / 2)).catch(() => {})
            await page.mouse.wheel(0, dy).catch(() => {})
            r = { cached: false, healed: false, did: `engine mouse-wheel scroll ${edge ? `to the ${edge.toLowerCase()}` : `${dir.toLowerCase()} ${size}px`} (no model call)`, engine: true }
            mark(`act[${driver}]: ${r.did}`)
          } else
          try { usageBefore = await metricsNow(); r = await brain(body.instruction, page) }
          catch (e0) {
            let e = e0
            // The provider itself refused (credits ran out, key revoked, rate
            // limit) AFTER boot: re-pick a provider and retry the action once,
            // so a key dying mid-session heals itself instead of failing every
            // /act until someone POSTs /brain.
            const providerDown = /credit|quota|billing|RESOURCE_EXHAUSTED|rate.?limit|api.?key|unauthori|\b(401|402|403|429)\b/i.test(String((e0 as Error).message || e0))
            let healed = false
            if (providerDown) {
              const before = brainModel
              mark(`act[${driver}]: provider refused on ${before} — re-picking a brain provider`)
              await reviveBrain()
              if (brainAlive && brainModel !== before) {
                // The revive built a new brain whose totals start at zero: measure from it.
                try { usageBefore = await metricsNow(); r = await brain(body.instruction, page); healed = true } catch (e1) { e = e1 }
              }
            }
            if (!healed) return failAct(((e as Error).message || String(e)).slice(0, 300))
          }
          // VISION RETRY (#478): a no-op means the DOM held nothing to match (a canvas, an embedded
          // frame). Try once from a screenshot, under this same lock and a fresh fence, with a two-step
          // budget. Never cached: the recipe is a click at a coordinate, not a selector. Any failure keeps
          // the original no-op, with a note.
          let visionUsed = false  // the retry made one counted interaction
          let visionRan = false  // it did something that is not counted or not verified
          let visionNote: string | null = null
          const gate = visionGate(body)
          const retry = shouldRetryWithVision(r, gate)
          // Bounded by what is left of the lock, less the settle wait a timeout needs and the work after it.
          const visionMs = zombieBudget() - SETTLE_MS - (body.settleMs ?? 2500) - 3000
          const tabSize = page.viewportSize()
          // Only Gemini maps 0-1000 coordinates onto its configured viewport; other providers click in real pixels.
          const scaled = brainModel.startsWith('google/') && stagehand
          if (r?.noop && !gate.enabled && gate.why === 'instruction') visionNote = 'skipped: conditional or destructive wording; send "vision":true to allow'
          else if (retry && scaled && !viewportMatches(tabSize, stagehand!.configuredViewport)) visionNote = `skipped on a ${tabSize?.width}x${tabSize?.height} tab: the brain maps its coordinates onto ${stagehand!.configuredViewport.width}x${stagehand!.configuredViewport.height}`
          else if (retry && visionMs < 10000) visionNote = 'skipped: no time left on the action lock'
          else if (retry) {
            try {
              before = await snap()  // judge the vision effect against the page as the retry found it
              const v: { noop?: boolean; did?: string | null; ran?: boolean; note?: string } = await brain(body.instruction, page, async (sh, signal) => {
                signal.throwIfAborted()
                const on = await brainPageFor(sh, page)
                if (!on) return { cached: false, healed: false, noop: true, did: null, note: 'skipped: could not pin the brain to this tab, so it might act on another' }
                const res = await sh.agent({ mode: 'hybrid' }).execute({ instruction: visionInstruction(body.instruction), maxSteps: VISION_MAX_STEPS, highlightCursor: false, page: on as any })
                const s = summarizeVision(res)
                return { cached: false, healed: false, noop: !s.acted, did: s.acted ? s.did : null, ran: s.ran, note: s.note }
              }, visionMs)
              if (!v.noop) { r = v; visionUsed = true; mark(`act[${driver}]: DOM brain found nothing — ${v.did}`) }
              else { visionRan = !!v.ran; visionNote = v.note || 'a screenshot-based retry also found nothing to act on' }
            } catch (e) {
              visionNote = `the screenshot-based retry failed: ${((e as Error).message || String(e)).slice(0, 120)}`
              mark(`act[${driver}]: vision retry failed — ${visionNote}`)
              if (!brainAlive) return failAct(visionNote)
            }
          }
          const usage = await usageNow()
          mark(`act[${driver}]: ${String(body.instruction).slice(0, 55)}`)
          // POST-ACTION SETTLE: let the click's EFFECT paint before the clip cut.
          await page.waitForTimeout(body.settleMs ?? 2500).catch(() => {})
          page.off('popup', onPopup)
          const opened = popup as Page | null
          if (opened && !opened.isClosed()) {
            // The popup belongs to whoever owns the tab that opened it, so another driver can't reuse it.
            const owner = tabOwners.get(page)
            if (owner) tabOwners.set(opened, { owner: owner.owner, claimedAt: Date.now() })
            watchPage(opened); await focusTab(driver, opened)
            mark(`act[${driver}]: the action opened a new tab (${allPages().indexOf(opened)}) — it is now this driver's tab: ${opened.url().slice(0, 60)}`)
          }
          let after = await snap()
          const moved = (a: typeof before, b: typeof before) => !!a && !!b && (a.scrollY !== b.scrollY || a.innerScroll !== b.innerScroll)
          // SCROLL FALLBACK (#146): on some pages the brain's scroll action
          // resolves to an element that does not scroll, and nothing moves. A
          // scroll instruction that moved nothing is retried once as a real
          // mouse-wheel gesture over the viewport, which is what a person does.
          const scrollIntent = /\bscroll/i.test(String(body.instruction))
          let fallback: string | null = visionUsed ? 'vision' : null
          if (scrollIntent && !r?.engine && !visionUsed && before && after && before.url === after.url && !moved(before, after) && !r?.noop) {
            const ins = String(body.instruction).toLowerCase()
            const vp = page.viewportSize() ?? { width: 1280, height: 720 }
            const dy = /\b(top|beginning|start)\b/.test(ins) ? -1e6 : /\b(bottom|end)\b/.test(ins) ? 1e6 : (/\bup\b/.test(ins) ? -1 : 1) * Math.round(vp.height * 0.9)
            try {
              await page.mouse.move(Math.round(vp.width / 2), Math.round(vp.height / 2))
              await page.mouse.wheel(0, dy)
              await page.waitForTimeout(700)
              const again = await snap()
              if (moved(before, again)) { after = again; fallback = 'mouse-wheel' ; mark(`act[${driver}]: brain scroll moved nothing — mouse-wheel fallback scrolled the page`) }
            } catch { /* keep the original result */ }
          }
          const structural = !!opened || !!before && !!after && (before.url !== after.url || before.title !== after.title || moved(before, after) || before.form !== after.form)
          const textChanged = !!before && !!after && before.text !== after.text
          const changed = !before || !after ? null
            // A scroll instruction is judged on scroll position (or navigation) alone.
            : scrollIntent ? (before.url !== after.url || moved(before, after))
            : structural || (textChanged && !textVolatile)
          const effect = {
            changed, noop: !!r?.noop && !visionRan, visionActed: visionRan || (visionUsed && changed !== true), fallback, ...(visionNote ? { visionNote } : {}),
            // true when the page's text was already changing on its own before
            // the action, so text was not used as evidence of an effect.
            textVolatile,
            urlBefore: before?.url ?? null, urlAfter: after?.url ?? null,
            openedTab: opened && !opened.isClosed() ? activeTab(opened) : null,
            titleAfter: after?.title ?? null, scrollBefore: before?.scrollY ?? null, scrollAfter: after?.scrollY ?? null,
          }
          // Nothing observable changed: say so, and never keep the cached
          // recipe for it (a cached no-op was being replayed as a "success").
          let warning: string | null = null
          if (r?.noop) warning = `the brain found nothing on the page matching this instruction${visionRan ? ' — the screenshot-based retry did something, check the screenshot before retrying' : ' — no action was performed'}${visionNote ? ` (${visionNote})` : ''}`
          else if (changed === false) {
            warning = scrollIntent
              ? `the scroll did not move the page or any scrollable panel ${visionUsed ? '' : '(also tried a mouse-wheel gesture) '}— the page may already be at its limit, or the scrollable area is elsewhere; name the panel to scroll`
              : `${visionUsed ? 'the screenshot-based retry acted, but ' : ''}the action ran but nothing observable changed on the page (url, title, scroll, form values${textVolatile ? '; visible text was ignored because this page animates on its own' : ', text length'}) — verify with /eval or the clip; fine for clipboard/background effects, otherwise rephrase the instruction`
            if (before) forgetCached(before.url, String(body.instruction))
          }
          if (!warning && scrollIntent && before && after && before.url === after.url) {
            const ins = String(body.instruction).toLowerCase()
            const wantDown = /\b(down|bottom|end)\b/.test(ins), wantUp = /\b(up|top|beginning|start)\b/.test(ins)
            const delta = (after.scrollY - before.scrollY) || (after.innerScroll - before.innerScroll)
            if ((wantDown && !wantUp && delta < 0) || (wantUp && !wantDown && delta > 0)) {
              warning = `the page scrolled the OPPOSITE way to the instruction (scroll ${before.scrollY} → ${after.scrollY})`
              forgetCached(before.url, String(body.instruction))
            }
          }
          if (fallback && before) forgetCached(before.url, String(body.instruction))
          if (warning) mark(`act[${driver}] NO VISIBLE EFFECT: ${String(body.instruction).slice(0, 50)}`)
          // The highest-numbered non-shot task: a /shot in between must not hide an
          // unreviewed clip, and a task that stamped out of order must not be skipped (#262).
          const prevTask = tasks.reduce<(typeof tasks)[number] | undefined>((best, t) => t.label !== 'shot' && seesTask(driver, t) && (!best || t.n > best.n) ? t : best, undefined)
          const nag = (prevTask?.clip || (prevTask as any)?.clipPending) && !fetchedClips.has(prevTask.n) ? `task ${prevTask.n}'s clip was never fetched — review media before stacking more acts` : null
          actionCount++; noteVisit(page)
          const n = ++reqN
          return { page, opened, n, t0, r, effect, warning, nag, usage, endMs: Date.now() }
        })
        if (!post) return  // answered inside the lock (refused, invalid, or failed)
        const { page, opened, n, t0, r, effect, warning, nag, usage } = post
        const actFrom = Math.max(t0 - 1500, post.endMs - (body.clipSeconds ?? 45) * 1000, takenSince(driver, page) ?? 0)
        const actRange = body.clip !== false && live?.clipRange ? await live.clipRange(join(RUN_DIR, `req-${String(n).padStart(3, '0')}-act.mp4`), actFrom, post.endMs, page, isPersonDriver(driver)).catch(() => null) : null
        const clip = actRange?.path ?? null
        const clipError = clip || body.clip === false ? null : (live ? (live.clipFailure() ?? 'clip failed') : 'live stream unavailable — no clips this session')
        if (clip) mark(`clip: ${clip}`)
        const shot = await reqShot(n, 'act', opened && !opened.isClosed() ? opened : page)
        const window = stampTask(n, 'act', t0, clip, shot, body.instruction, undefined, page)
        Object.assign(window, { tokens: usage.tokens, modelMs: usage.modelMs, ...(effect.fallback === 'vision' ? { fallback: 'vision' } : {}) })
        if (clipError) (window as any).clipError = clipError
        writeManifest()
        addStep('act', String(body.instruction))
        return json(res, { ok: !effect.noop && !effect.visionActed, ...(effect.visionActed ? { code: 'unverified' } : effect.noop ? { code: 'noop' } : {}), task: n, result: r, effect, warning, evidence: evidenceFor(mediaBase, RUN_STAMP, n, { clip: !!clip, shot: !!shot }), brainModel, tokens: usage.tokens, modelMs: usage.modelMs, clip, clipError, artifact: shot, clipUrl: clip ? `${mediaBase}/clip?n=${n}` : null, audioClipUrl: clip ? `${mediaBase}/clip?n=${n}&audio=1` : null, artifactUrl: shot ? `${mediaBase}/artifact?n=${n}` : null, nag, driver, window })
      }
      if (path === '/say') {
        const driver = driverId(req)
        // Where the turn's time went, returned to the caller (#201).
        const tReq = Date.now(); const timings: Record<string, number> = {}; let voice = ''; let played: number | undefined
        let tStep = tReq; const lap = (name: string) => { const now = Date.now(); timings[name] = now - tStep; tStep = now }
        // The lock covers speaking only; listening, clip and transcript run after it.
        const spoken = await withLock(async () => {
          await focusDriverTab(driver)
          const page = active
          live?.trackPage?.(page)
          const ownedSay = guardOwnership(driver)
          if (ownedSay) return json(res, ownedSay, 409)
          if (typeof body.text !== 'string' || !body.text.trim()) return json(res, { ok: false, code: 'bad_request', error: '/say needs {"text": "<what to speak>"}' }, 400)
          const t0 = Date.now(); await updateTabHud()
          // ERROR PARITY (#102): /say is a drive action and must surface WHY it
          // failed — like /hear and /eval do — instead of throwing into the
          // generic 500 and showing the panel a reasonless error. The common
          // failure on a non-room page is the mic precondition (the tab never
          // opened a getUserMedia mic); name it and still stamp a (failed) task
          // so a Say attempt never vanishes from "This run's tasks".
          // #120: BOUNDED RETRY on a TRANSIENT speak failure. A one-shot throw
          // used to degrade straight to a structured 502; a momentary mic/
          // LiveKit hiccup is worth one or two in-process retries. A mic
          // PRECONDITION failure is NOT retried — it will not fix itself (the
          // tab never opened a getUserMedia mic). (A full process death can't be
          // retried here; the caller's re-attach — see drive.sh — covers that.)
          const ears = await ensureEars(page)
          const saidWav = join(RUN_DIR, `said-${Date.now()}.wav`)
          let playStartMs = 0
          const MAX_SAY_ATTEMPTS = Math.max(1, Number(process.env.OSBORN_SAY_RETRIES ?? 2))
          let sayErr: Error | null = null
          for (let attempt = 1; attempt <= MAX_SAY_ATTEMPTS; attempt++) {
            // Speaking must finish within 35s of the request; a timed-out attempt is
            // cancelled so it can't play later, and is not retried.
            let cancelled = false
            try {
              const st = await withTimeout(speakText(page, body.text, { keepWav: saidWav, onPlayStart: () => { if (cancelled) throw new Error('cancelled'); playStartMs = Date.now() } }),
                Math.max(1000, tReq + 35000 - Date.now()), 'speaking ran out of time').catch((e) => { cancelled = true; throw e })
              timings.synth = st.synthMs; timings.play = st.playMs; timings.audio = st.audioMs; played = st.playedMs; voice = st.provider
              sayErr = null; break
            }
            catch (e) {
              sayErr = e as Error
              const m = sayErr.message || ''
              if (isNoMic(sayErr) || /ran out of time/i.test(m)) break
              if (attempt < MAX_SAY_ATTEMPTS) {
                mark(`say[${driver}] transient fail (attempt ${attempt}/${MAX_SAY_ATTEMPTS}): ${m.slice(0, 60)} — retrying`)
                await page.waitForTimeout(retryDelayMs(attempt)).catch(() => {})
              }
            }
          }
          if (sayErr) {
            const msg = sayErr.message || 'speak failed'
            const noMic = isNoMic(sayErr)
            mark(`say[${driver}] FAILED after ${MAX_SAY_ATTEMPTS} attempt(s): ${msg.slice(0, 80)}`)
            try { rmSync(saidWav, { force: true }) } catch { /* ignore */ }
            timings.speak = Date.now() - tReq  // before the screenshot, so it isn't counted as speaking
            const fn = ++reqN
            const fshot = await reqShot(fn, 'say', page)
            const fw = stampTask(fn, 'say', t0, null, fshot, body.text, undefined, page)
            timings.total = Date.now() - tReq; (fw as any).timings = timings; writeManifest()
            return json(res, {
              ok: false,
              timings,
              code: noMic ? 'no_mic' : 'speak_failed',
              error: noMic
                ? `this page has not opened a microphone (getUserMedia) yet — start the page's mic or call first, then /say. (${msg})`
                : `could not speak: ${msg}`,
              artifact: fshot, artifactUrl: fshot ? `${mediaBase}/artifact?n=${fn}` : null, driver,
            }, noMic ? 422 : 502)
          }
          mark(`say[${driver}]: ${String(body.text).slice(0, 50)}`)
          return { page, t0, ears, saidWav, playStartMs, n: ++reqN }
        })
        if (!spoken) return  // answered inside the lock (refused, invalid, or no mic)
        const { page, t0, ears, saidWav, playStartMs, n } = spoken
        lap('speak')
        // One deadline for the whole request, under the panel's 90s cut-off (#201).
        const turnDeadline = tReq + 75000
        {
          await page.waitForTimeout(Math.min(Number(body.listenMs) || 6000, 15000)).catch(() => {})
          lap('listen')
          // Cut the clip NOW — speak start to end of the listen window — before
          // the (slow) transcription, so the spoken moment is always in it. It
          // used to be "the last 30s", which for a long turn showed only the tail.
          let clip: string | null = null; let clipError: string | null = null; let clipSpan: number[] | null = null
          let audio: { said: boolean; heard: boolean } = { said: false, heard: false }
          // The clip's frames are taken now; the encode and audio mix finish after
          // the reply (#215), and GET /clip?n waits for them. waitClip:true restores
          // the old in-reply clip.
          const tClip = Date.now()
          // clip:false asks for no clip: no frames are cut and nothing is encoded (#185).
          const wantClip = body.clip !== false
          const rangeJob = wantClip && live?.clipRange ? live.clipRange(join(RUN_DIR, `req-${String(n).padStart(3, '0')}-say.mp4`), Math.max(t0 - 1000, takenSince(driver, page) ?? 0), tClip, page, isPersonDriver(driver)).catch(() => null) : Promise.resolve(null)
          let hearError: string | null = null
          // Skip decoding and hearing when the ears clearly heard nothing this
          // turn: no page audio ever tapped, or no sound since speaking (#201).
          // A page too busy to answer is not "silent".
          const earsNow = await earsState(page, t0) as Awaited<ReturnType<typeof earsState>> & { unknown?: boolean }
          const nothingToHear = !earsNow.unknown && (!earsNow.tapped || !earsNow.heardSince)
          // Decode the recording once; the transcript and the clip's audio both use it (#165).
          // One deadline for the turn, under the panel's 90s cut-off (#199): each
          // step gets what is left, so a stuck page means "nothing heard", not a hang.
          const left = (min: number) => Math.max(min, turnDeadline - Date.now())
          // Copying and decoding the recording is bounded too (#199): it is skipped
          // under 15s left, and a decode that runs out of time skips hearing rather
          // than copying the whole recording a second time for the raw fallback.
          const decodeMs = nothingToHear ? null : decodeBudgetMs(left(0))
          // The decoded recording is copied right after this moment, so hearing covers
          // speaking until then, past the clip's cut (tClip) when the reply runs on.
          const tHear = Date.now()
          const decoding = decodeMs == null ? null : peekAudioToWav(page)
          const decoded = !decoding ? null : await withTimeout(decoding, decodeMs!, `decoding the recording ran out of time (${Math.round(decodeMs! / 1000)}s)`)
            .catch((e) => { hearError = (e as Error).message; void decoding.then((a) => { if (a) rmSync(a.wav, { force: true }) }); return null })
          lap('decode')
          const hearing = !nothingToHear && !hearError
          // null when hearing has to copy the recording again itself (no decode).
          const hearSpan = hearing && decoded ? [t0, tHear] : null
          const hearRaw = () => hearSince(page, Math.max(0, t0 - (ears.startedAt ?? tCapture)))
          const budget = left(5000)
          const heard = !hearing ? '' : await withTimeout(decoded ? hearFromWav(decoded.wav, recordingMsAt(decoded.clock, t0)).catch(hearRaw) : hearRaw(),
            budget, `hearing ran out of time (${Math.round(budget / 1000)}s left in the turn)`)
            .catch((e) => { hearError = (e as Error).message.slice(0, 160); return '' })
          lap('hear')
          const finishClip = async () => {
            const range = await rangeJob
            const clipWhy = range ? null : live?.clipFailure?.()  // read now: another request's clip overwrites it
            if (wantClip) {
              timings.clip = Date.now() - tClip
              const encodeMs = live?.lastEncodeMs?.(); if (encodeMs != null) timings.encode = encodeMs  // part of clip
            }
            if (!wantClip) { /* no clip to report or mix */ }
            else if (!range) clipError = live ? (clipWhy ?? 'clip failed') : 'live stream unavailable — no clips this session'
            else {
              clip = range.path; clipSpan = [range.startMs, range.endMs]
              const tMix = Date.now()
              const av = await muxSayAudio(range, saidWav, playStartMs, n, { said: String(body.text), heard }, decoded, 45000).catch(() => null)
              if (av) { clip = av.path; audio = { said: av.said, heard: av.heard } }
              timings.mix = Date.now() - tMix
              mark(`clip: ${clip}${av ? ' (with audio)' : ' (silent — no audio available)'}`)
            }
            for (const f of [saidWav, decoded?.wav]) if (f) try { rmSync(f, { force: true }) } catch { /* ignore */ }
          }
          const earsAfter = await earsState(page)
          // Past the decode cap the clip has no page audio and hearing reads the raw recording (#185).
          const age = recordingAge(ears.startedAt, Date.now())
          const capWarning = age?.overCap ? `this tab's page-audio recording is ${age.minutes}min old, past the ${AUDIO_DECODE_CAP_MS / 60000}min decode cap: the clip carries no page audio and hearing is slow — reload the tab to start a fresh recording` : null
          const sayWarning = heard ? null
            : hearError ? `nothing transcribed: ${hearError}`
            : !(optionalEnvKey('SONIOX_API_KEY') || optionalEnvKey('DEEPGRAM_API_KEY')) ? 'nothing transcribed: the engine has no speech-to-text key (SONIOX_API_KEY / DEEPGRAM_API_KEY) — listen to the clip instead'
            : earsAfter.audioElements === 0 ? 'nothing was heard, and the page has no audio/video element — no agent audio track is attached (the agent is probably not connected or not speaking)'
            : earsAfter.playing === 0 ? 'nothing was heard: the page has audio elements but none is playing'
            : ears.armedNow ? 'nothing was heard; the ears were armed on this tab just before speaking, so audio that started earlier was not captured'
            : 'nothing was heard in the listen window — raise listenMs if the reply comes late'
          const shot = await reqShot(n, 'say', page)
          const window = stampTask(n, 'say', t0, null, shot, body.text, heard, page, wantClip)
          ;(window as any).timings = timings; (window as any).voice = voice; (window as any).hearSpan = hearSpan
          const clipDone = finishClip().catch((e) => { clipError = `clip failed — ${(e as Error).message.slice(0, 120)}` }).then(() => {
            ;(window as any).clip = clip; (window as any).clipPending = false; (window as any).clipError = clipError; (window as any).clipAudio = audio; (window as any).clipSpan = clipSpan; writeManifest()
          }).finally(() => pendingClips.delete(n))
          pendingClips.set(n, clipDone)
          if (body.waitClip) await clipDone
          timings.total = Date.now() - tReq
          writeManifest()
          addStep('say', String(body.text))
          const clipPending = wantClip && !body.waitClip
          // How fast the page's audio ran (1 = real time). Under ~0.9 the page itself
          // heard and played audio slowed down: say so rather than hide it.
          const audioClock = earsAfter.audioClock ?? null
          // Playing the utterance runs on the mic's audio clock: play much longer
          // than the audio itself is the same starvation, seen from the mic side.
          // played: start-to-end inside the page, so transfer and decode don't count as slow audio.
          const playRate = timings.audio && played ? Math.round((timings.audio / played) * 100) / 100 : null
          const slowRate = audioClock != null && audioClock < 0.9 ? audioClock : playRate != null && playRate < 0.75 ? playRate : null
          const clockWarning = slowRate != null ? `audio in this tab ran at ${slowRate}x real time (CPU starved): speaking took ${Math.round((played ?? 0) / 100) / 10}s for ${Math.round((timings.audio ?? 0) / 100) / 10}s of audio, the recording is time-compressed against the video, and the page may have heard and played audio slowed down` : null
          return json(res, { ok: true, timings, voice, heardAnything: !!heard, warning: [sayWarning, capWarning, clockWarning].filter(Boolean).join('; ') || null, ears: { ...earsAfter, armedNow: ears.armedNow }, clipAudio: clipPending ? null : audio, clipPending, evidence: evidenceFor(mediaBase, RUN_STAMP, n, { clip: clipPending || !!clip, shot: !!shot }), clip, clipError, artifact: shot, clipUrl: wantClip ? `${mediaBase}/clip?n=${n}` : null, audioClipUrl: wantClip ? `${mediaBase}/clip?n=${n}&audio=1` : null, artifactUrl: shot ? `${mediaBase}/artifact?n=${n}` : null, heard, driver, window })
        }
      }
      if (path === '/hear') {
        // Errors surface — a silent catch here hid the timeline-skew bug for a day.
        const hearDriver = driverId(req)
        const hearPage = isPersonDriver(hearDriver) ? ownedTab(hearDriver) : callerTab(hearDriver)
        if (!hearPage) return json(res, { ok: false, code: 'no_own_tab', error: 'you have no tab of your own to hear' }, 409)
        const hearEars = await ensureEars(hearPage)
        if (hearEars.armedNow) return json(res, { heard: '', ears: hearEars, warning: 'the ears were not armed on this tab until this call, so nothing earlier was recorded — have the page play audio again (or /say), then call /hear' })
        const earsStart = hearEars.startedAt ?? tCapture
        const hearFrom = takenSince(hearDriver, hearPage)
        // A person who took control hears only what played since then.
        const since = Math.max(Date.now() - earsStart - (body.lastMs ?? 20000), hearFrom == null ? 0 : hearFrom - earsStart)
        try { const heard = await hearSince(hearPage, Math.max(0, since)); return json(res, { heard, ears: hearEars, warning: heard ? null : (hearEars.playing === 0 ? 'nothing heard: no audio element on the page is playing' : null) }) }
        catch (e) { mark(`hear failed: ${(e as Error).message}`); return json(res, { heard: '', error: (e as Error).message }) }
      }
      if (path === '/shot') {
        // A screenshot is a task too, so it carries public evidence links for an issue.
        const driver = driverId(req)
        return await withLock(async () => {
          await focusDriverTab(driver)
          const owned = guardOwnership(driver)
          if (owned) return json(res, owned, 409)
          live?.trackPage?.(active)  // the tab's own frames back a later shot whose screenshot times out
          const n = ++reqN, t0 = Date.now()
          const shot = await reqShot(n, 'shot', active)
          stampTask(n, 'shot', t0, null, shot, undefined, undefined, active)  // a failed shot is still a task (#261)
          if (!shot) return json(res, { ok: false, code: 'no_screenshot', error: 'the page could not be captured', task: n, evidence: evidenceFor(mediaBase, RUN_STAMP, n, {}), driver }, 500)
          return json(res, { ok: true, ...(body.inline === true || new URL(req.url || '', 'http://x').searchParams.get('inline') === '1' ? { jpegB64: readFileSync(shot).toString('base64') } : {}), task: n, evidence: evidenceFor(mediaBase, RUN_STAMP, n, { shot: true }), driver }, 200, true)
        })
      }
      if (path === '/eval') {
        const driver = driverId(req)
        return await withLock(async () => {
        await focusDriverTab(driver)
        const owned = guardOwnership(driver)
        if (owned) return json(res, owned, 409)
        if (typeof body.expression !== 'string' || !body.expression.trim()) return json(res, { ok: false, code: 'bad_request', error: '/eval needs {"expression": "<js>"}' }, 400)
        try {
          const value = await Promise.race([
            active.evaluate((expr: string) => { const r = (0, eval)(expr); return typeof r === 'object' ? JSON.stringify(r)?.slice(0, 4000) : String(r) }, String(body.expression)),
            new Promise((_, rej) => setTimeout(() => rej(new Error('eval timeout (10s)')), 10000)),
          ])
          mark(`eval[${driver}]: ${String(body.expression).slice(0, 45)}`)
          touchTab(active)
          // Evals are journey steps too — the cloud meeting run saved a
          // 0-step recipe because it was driven entirely via /eval.
          addStep('eval', String(body.expression).slice(0, 140))
          return json(res, { ok: true, value, driver }, 200, true)
        } catch (e) { return json(res, { ok: false, error: (e as Error).message }) }
        })
      }
      if (path === '/tab') {
        // open | switch | close | claim | release | list. RESILIENCE (v22):
        // the OWNER defaults to the calling driver (x-driver-id) — opening a
        // tab auto-owns it for you and makes it your active tab, so drivers
        // don't fight over one global active. The owner is always the caller's
        // own driver id: a body `owner` could claim to be someone else (#193).
        const driver = driverId(req)
        body.owner = driver
        const TAB_OPS = ['open', 'navigate', 'switch', 'close', 'claim', 'release', 'takeover', 'handback', 'cast', 'uncast', 'list']
        if (!TAB_OPS.includes(body.op)) return json(res, { ok: false, code: 'bad_request', error: `/tab op must be one of ${TAB_OPS.join(' | ')}` }, 400)
        if (body.op === 'open' && body.url) { const bad = badUrl(body.url); if (bad) return json(res, bad.body, bad.status) }
        if (body.op === 'open' && typeof body.viewport === 'string' && !isDeviceKind(body.viewport))
          return json(res, { ok: false, code: 'bad_request', error: `viewport must be ${Object.keys(DEVICE_PRESETS).map((k) => `"${k}"`).join(' | ')} or {"width":…,"height":…}` }, 400)
        const device: DeviceKind | undefined = body.op === 'open' && isDeviceKind(body.viewport) ? body.viewport : undefined
        // close with no i closes YOUR tab; it is resolved inside the lock, below.
        if (['switch', 'close', 'claim', 'release', 'takeover', 'handback', 'cast'].includes(body.op) && !(body.op === 'close' && body.i == null) && !allPages()[body.i])
          return json(res, { ok: false, code: 'no_tab', error: `no tab ${body.i} — ${allPages().length} tab(s) open (0-based); /tab {"op":"list"} shows them` }, 404)
        // Read-only: no need to queue behind a running action.
        if (body.op === 'list') return json(res, { ok: true, activeTab: tabSeenBy(driver, isPersonDriver(driver) ? ownedTab(driver) : callerTab(driver)), tabs: tabListFor(driver) })
        // Serialized with /act and /say so a tab change never lands mid-action.
        const noOwnTab = (what: string) => json(res, { ok: false, code: 'no_own_tab', error: `you have no tab of your own to ${what} — open one with /tab {"op":"open","url":…}, or pass "i" (/tab {"op":"list"} shows the tabs)` }, 409)
        let redirectedTo: string | null = null
        const who = (o: string | null | undefined) => ownerSeenBy(o, driver)
        // A person never claims, switches to or takes over another person's tab, even a released one.
        // THE RULE for an explicit index: a person navigates, closes or releases only a tab they own.
        const notPersonsOwn = (t: Page): boolean => {
          if (!isPersonDriver(driver) || personOwns(ownerOf(t), driver)) return false
          json(res, { ok: false, code: 'not_your_tab', error: `tab ${allPages().indexOf(t)} is not yours — you can act only on a tab you opened or took control of` }, 409)
          return true
        }
        // A takeover goes back to the tab's previous owner (the handback op, and a person's release).
        const handBackTab = (target: Page, tk: { by: string; prevOwner: string | null }) => {
          endTakeover(target, tk, 'handed back')
          driverActive.delete(driver)
          mark(`tab HANDBACK: ${allPages().indexOf(target)} by ${tk.by}${tk.prevOwner ? ` → ${tk.prevOwner}` : ''}`)
          notify('handback', { i: allPages().indexOf(target), by: tk.by, owner: tk.prevOwner, url: target.url() })
        }
        const othersPerson = (t: Page): boolean => {
          if (personMayTake(driver, allPages().indexOf(t), ownerOf(t), pageProfile.get(t))) return false
          if (allPages().indexOf(t) === 0) { json(res, { ok: false, code: 'room_tab', error: 'tab 0 holds the voice room — people cannot take, claim or switch to it' }, 409); return true }
          json(res, { ok: false, code: 'not_your_tab', error: `tab ${allPages().indexOf(t)} belongs to another person` }, 409)
          return true
        }
        // Close a tab and move every driver off it (#315): the caller lands on its next own
        // tab when it has one, so /tab list and this reply agree.
        const closeAt = async (i: number) => {
          const target = allPages()[i]
          if (target) { tabOwners.delete(target); takeovers.delete(target) }
          active = await closeTab(tabs, i)
          for (const [d, t] of driverActive) if (t === target) driverActive.delete(d)
          const next = driverTab(driver)
          if (next) await focusTab(driver, next); else await live?.retarget(active).catch(() => {})
        }
        return await withLock(async () => {
        // After ANY change of active tab the screencast is retargeted so the
        // live stream + clips show the tab work actually happens on.
        if (body.op === 'open') {
          // REUSE-BEFORE-OPEN (economy doctrine): an existing same-site tab
          // (not tab 0 — that holds the voice room — and unclaimed or ours)
          // gets NAVIGATED instead of stacking a new tab. reuse:false forces new.
          let reused = false
          if (body.reuse !== false && body.url) {
            try {
              const host = new URL(body.url).hostname
              const pages = allPages()
              const cand = pages.find((p, idx) => { try { return idx > 0 && pageProfile.get(p) === profileOf(req) && pageDevice.get(p) === device && new URL(p.url()).hostname === host && (isPersonDriver(driver) ? personOwns(ownerOf(p), driver) : (!ownerOf(p) || ownerOf(p) === body.owner)) } catch { return false } })
              if (cand) {
                // Owned BEFORE the load, so its navigation and console events are scoped to the caller.
                const was = tabOwners.get(cand)
                tabOwners.set(cand, { owner: String(body.owner), claimedAt: Date.now() })
                const nav = await gotoChecked(cand, body.url)
                // The reused tab tried the URL and failed: say so, and which tab now shows the error (#316).
                if ('status' in nav) { if (was) tabOwners.set(cand, was); else tabOwners.delete(cand); return json(res, { ...nav.body, reusedTab: allPages().indexOf(cand) }, nav.status) }
                active = cand; reused = true; redirectedTo = nav.redirectedTo
              }
            } catch { /* fall through to a fresh tab */ }
          }
          if (!reused) {
            const prev = active
            active = await openTab(await contextFor(profileOf(req), device))
            tabOwners.set(active, { owner: String(body.owner), claimedAt: Date.now() })  // before its first event
            watchPage(active)
            const nav = body.url ? await gotoChecked(active, body.url) : { redirectedTo: null }
            if ('status' in nav) { tabOwners.delete(active); await active.close().catch(() => {}); active = prev; return json(res, nav.body, nav.status) }
            redirectedTo = nav.redirectedTo
          }
          if (body.viewport?.width) await active.setViewportSize({ width: body.viewport.width, height: body.viewport.height })
          driverActive.set(driver, active)  // this becomes the driver's active tab
          touchTab(active)
          await live?.retarget(active).catch(() => {}); mark(`tab ${reused ? 'reuse' : 'open'}: ${body.url ?? ''}${body.owner ? ` [${body.owner}]` : ''}${device ? ` (${device}: ${DEVICE_PRESETS[device]})` : body.viewport?.width ? ` (${body.viewport.width}x${body.viewport.height})` : ''}`)
        }
        else if (body.op === 'navigate') {
          // Point an EXISTING tab at a new URL (the reuse primitive).
          // Default: the caller's own tab — never the global active tab, which another driver
          // may have fronted last, even when nobody owns it (#316).
          const target = body.i != null ? allPages()[body.i] : ownTab(driver)
          if (!target) return body.i != null ? json(res, { ok: false, code: 'no_tab', error: `no tab ${body.i}` }, 404) : noOwnTab('navigate')
          if (notPersonsOwn(target)) return
          const o = ownerOf(target)
          if (o && body.owner !== o) return json(res, { ok: false, code: 'tab_owned', owner: who(o), error: `tab is claimed by "${who(o)}"` }, 409)
          const nav = await gotoChecked(target, body.url)
          if ('status' in nav) return json(res, nav.body, nav.status)
          redirectedTo = nav.redirectedTo
          // The tab you navigate is the tab you work in: your next command and your working protection follow it.
          await focusTab(driver, target); touchTab(target); mark(`tab navigate: ${body.url}`)
        }
        else if (body.op === 'switch') {
          const so = ownerOf(allPages()[body.i])
          if (so && so !== body.owner) return json(res, { error: `tab ${body.i} is owned by "${who(so)}" — you are "${body.owner}"` }, 409)
          if (othersPerson(allPages()[body.i])) return
          await focusTab(driver, allPages()[body.i]); touchTab(active); mark(`tab switch: ${body.i}`)
        }
        else if (body.op === 'close') {
          // No i: YOUR tab, resolved here under the lock so another driver's close cannot
          // shift the index; tab 0 is treated exactly as an explicit {"i":0} would be (#316).
          if (body.i == null) { const mine = ownTab(driver); if (!mine) return noOwnTab('close'); body.i = allPages().indexOf(mine) }
          const target = allPages()[body.i]
          if (notPersonsOwn(target)) return
          const o = target ? ownerOf(target) : null
          if (o && body.owner !== o) return json(res, { error: `tab ${body.i} is claimed by "${who(o)}" — pass matching owner to close` }, 409)
          await closeAt(body.i)
          mark(`tab close: ${body.i}`)
        }
        else if (body.op === 'claim') {
          const target = allPages()[body.i]
          if (!target) return json(res, { error: `no tab ${body.i}` }, 404)
          const o = ownerOf(target)
          if (o && o !== body.owner) return json(res, { error: `tab ${body.i} already claimed by "${who(o)}"` }, 409)
          if (othersPerson(target)) return
          tabOwners.set(target, { owner: String(body.owner), claimedAt: Date.now() }); touchTab(target); mark(`tab claim: ${body.i} by ${body.owner}`)
        }
        else if (body.op === 'release') {
          // Only the owner may release. (It used to be open to anyone, which
          // made "release then claim" a silent way to steal a tab — use
          // takeover/handback for that, which the owner is told about.)
          const target = allPages()[body.i]
          const o = ownerOf(target)
          if (o && o !== body.owner) return json(res, { ok: false, code: 'tab_owned', owner: who(o), error: `tab ${body.i} is owned by "${who(o)}" — only its owner can release it; use {"op":"takeover"} to borrow it` }, 409)
          if (notPersonsOwn(target)) return
          endCastIf(target, 'released')
          const tk = takeovers.get(target)
          // A person releasing a tab they took control of hands it back to its previous owner.
          if (isPersonDriver(driver) && tk && tk.by === driver) handBackTab(target, tk)
          // A person's own-profile tab holds their sign-ins: releasing it closes it, never leaves it for others.
          else if (isPersonDriver(driver) && body.i > 0 && pageProfile.get(target) === driver) { await closeAt(body.i); mark(`tab release (closed, own profile): ${body.i}`) }
          else { tabOwners.delete(target); takeovers.delete(target); mark(`tab release: ${body.i}`) }
        }
        else if (body.op === 'cast') {
          // Share one of YOUR tabs on the public live view and its /stream (a meeting's camera).
          const target = allPages()[body.i]
          if (allPages().indexOf(target) === 0) return json(res, { ok: false, code: 'room_tab', error: 'tab 0 holds the voice room and is never cast — open your own tab and cast that' }, 409)
          if (ownerOf(target) !== body.owner) return json(res, { ok: false, code: 'not_your_tab', owner: who(ownerOf(target)), error: `tab ${body.i} is not yours — you can cast only a tab you opened or took over` }, 409)
          if (!live) return json(res, { ok: false, code: 'stream_unavailable', error: 'the live stream is not running in this engine' }, 503)
          live.setCast(target); castBy = String(body.owner); mark(`tab cast: ${body.i} by ${body.owner}`)
        }
        else if (body.op === 'uncast') {
          const shared = live?.castTab()
          if (shared && castBy !== body.owner && ownerOf(shared) !== body.owner) return json(res, { ok: false, code: 'not_your_tab', error: `the shared tab was cast by "${who(castBy)}" — only they or the tab's owner can stop it` }, 409)
          live?.setCast(null); castBy = null; mark(`tab uncast by ${body.owner}`)
        }
        else if (body.op === 'takeover') {
          const target = allPages()[body.i]
          const prev = ownerOf(target)
          if (takeovers.has(target)) return json(res, { ok: false, code: 'already_taken_over', by: who(takeovers.get(target)!.by), error: `tab ${body.i} is already taken over by "${who(takeovers.get(target)!.by)}"` }, 409)
          if (prev === body.owner) return json(res, { ok: false, code: 'bad_request', error: `tab ${body.i} is already yours` }, 400)
          if (othersPerson(target)) return
          takeovers.set(target, { by: String(body.owner), prevOwner: prev, since: Date.now() })
          tabOwners.set(target, { owner: String(body.owner), claimedAt: Date.now() })
          // A person taking control may sign in: never broadcast it. The owner re-casts after handback.
          endCastIf(target, 'taken over')
          touchTab(target); await focusTab(driver, target)
          mark(`tab TAKEOVER: ${body.i} by ${body.owner}${prev ? ` (from ${prev})` : ''}`)
          notify('takeover', { i: body.i, by: body.owner, prevOwner: prev })
        }
        else if (body.op === 'handback') {
          const target = allPages()[body.i]
          const tk = takeovers.get(target)
          if (!tk) return json(res, { ok: false, code: 'not_taken_over', error: `tab ${body.i} is not under a takeover` }, 400)
          if (tk.by !== body.owner) return json(res, { ok: false, code: 'tab_owned', owner: who(tk.by), error: `tab ${body.i} was taken over by "${who(tk.by)}" — only they can hand it back` }, 409)
          handBackTab(target, tk)
        }
        // Tab ops are journey steps too — a recipe missing "open the mobile
        // tab" is not a recipe (first saved journey had steps:1 for this).
        if (['open', 'switch', 'close', 'navigate'].includes(body.op)) {
          addStep('tab', `${body.op}${body.url ? ' ' + body.url : ''}${device ? ' viewport=' + device : body.viewport?.width ? ` viewport=${body.viewport.width}x${body.viewport.height}` : ''}${body.i != null ? ' i=' + body.i : ''}`)
          writeScenario()
        }
        await updateTabHud(); saveTabState()
        // About the caller (by), so a person's tab change reaches only them, never a released URL to all.
        // A person's tab event carries only their own tab (or none), never the fronted one.
        const ownNow = isPersonDriver(driver) ? ownedTab(driver) : active
        notify('tab', { op: body.op, by: driver, ...(ownNow ? { activeTab: activeTab(ownNow) } : {}), tabCount: allPages().length })
        return json(res, { ok: true, activeTab: tabSeenBy(driver, active), ...(redirectedTo ? { redirectedTo } : {}), cast: live?.castTab() ? allPages().indexOf(live.castTab()!) : null, tabs: tabListFor(driver) })
        })
      }
      if (path === '/journey') {
        body.owner = driverId(req)  // the mission owner is the caller, like a tab's (#193)
        const host = (() => { try { return new URL(active.url()).hostname } catch { return 'unknown' } })()
        if (body.op === 'start') {
          if (continuesRecovered(journey, body.name, body.owner)) {
            // Re-attaching after a restart: the caller takes the recovered journey back, steps and all (#171).
            journey!.owner = body.owner; journey!.recovered = false; delete journey!.recoveredOwner
            if (body.goal) journey!.goal = body.goal
            saveJourneyState('active')
            const steps = scenarioSteps.length - journey!.startStep
            mark(`journey continued after restart: ${journey!.name} [${journey!.owner}] — ${steps} step(s) kept`)
            return json(res, { ok: true, continued: true, steps, journey, knownJourneys: listJourneys(host) })
          }
          if (journey && journey.owner && body.owner !== journey.owner) return json(res, { error: `mission "${journey.name}" is active (owner: ${journey.owner}) — coordinate or wait for journey end`, mission: { name: journey.name, owner: journey.owner, startedAt: journey.startedAt } }, 409)
          journey = { name: String(body.name || 'unnamed'), goal: body.goal, owner: body.owner ? String(body.owner) : undefined, startStep: scenarioSteps.length, startTaskN: reqN, startUrl: active.url(), startedAt: Date.now() }
          saveJourneyState('active')  // #120: durable from the first moment
          mark(`journey start: ${journey.name}${journey.owner ? ` [${journey.owner}]` : ''}${journey.goal ? ` — ${journey.goal}` : ''}`)
          return json(res, { ok: true, journey, knownJourneys: listJourneys(host) })
        }
        if (body.op === 'end') {
          return await withLock(async () => {
          if (!journey) return json(res, { error: 'no journey in progress' }, 400)
          // Only its owner ends a journey while they are still sending commands; a journey whose
          // owner went quiet for 10 minutes can be ended by anyone, so it never blocks the engine.
          if (journey.owner && journey.owner !== body.owner && seenRecently(journey.owner)) return json(res, { ok: false, code: 'journey_owned', owner: ownerSeenBy(journey.owner, body.owner), error: `journey "${journey.name}" belongs to "${ownerSeenBy(journey.owner, body.owner)}", who is still working — only they can end it` }, 409)
          const steps = scenarioSteps.slice(journey.startStep)
          let saved: string | null = null
          if (body.save !== false && steps.length) {
            try { saved = saveJourney(host, journey.name, { goal: journey.goal ?? null, startUrl: journey.startUrl, auth: useAuth ? String(manifest.profile) : 'guest', savedAt: new Date().toISOString(), steps }) } catch { /* volume issue */ }
          }
          if (body.cleanup !== false) {
            // The journey owner's tabs and unclaimed leftovers (popups), never another driver's work.
            // A tab the owner borrowed goes back to its previous owner; one borrowed from them stays.
            const me = journey.owner ?? body.owner
            const busy = (p: Page) => [...driverActive.entries()].some(([d, t]) => t === p && d !== me && isWorking(d))
            for (const p of allPages().slice(1)) {
              const tk = takeovers.get(p)
              if (tk && ownerOf(p) === me) { endTakeover(p, tk, 'handed back at journey end'); continue }
              if (ownerOf(p) === me || (!ownerOf(p) && !busy(p))) await p.close().catch(() => {})
            }
            active = allPages()[0]
            await live?.retarget(active).catch(() => {})
            try { await active.setViewportSize({ width: 1280, height: 720 }) } catch { /* ignore */ }
            saveTabState()
          }
          const depth = depthNow()
          mark(`journey end: ${journey.name} (${steps.length} step(s), ${depth.kind}, ${depth.pages} page(s)${saved ? ', saved' : ''}${depth.thin ? ' — THIN: single navigation, not exploration' : ''})`)
          const done = { ok: true, name: journey.name, steps: steps.length, depth, saved, tasks: [journey.startTaskN + 1, reqN] }
          notify('journey_end', { name: journey.name, goal: journey.goal ?? null, owner: journey.owner ?? null, steps: steps.length, depth, saved: !!saved })
          saveJourneyState('ended')  // #120: mark ended BEFORE null so a later boot won't resurrect it
          journey = null
          return json(res, done)
          })
        }
        if (body.op === 'list') return json(res, { site: host, journeys: listJourneys(host) })
        return json(res, { error: 'op must be start | end | list' }, 400)
      }
      if (path === '/brain') {
        // Recover a detached Stagehand without restarting the whole engine.
        // Retire the brain under the action lock, so an in-flight /act finishes first
        // (#331); re-init outside it, so /eval, /tab and /shot keep answering meanwhile.
        if (!reviving) await withLock(async () => { brainAlive = false })
        if (!(await reviveBrain())) return json(res, { ok: false, brain: 'dead', code: 'brain_unavailable', error: brainDownMsg() }, 503)
        await probeStt()
        return json(res, { ok: true, brain: 'ready', brainModel, stt: sttHealth })
      }
      if (path === '/input') {
        // A person driving by hand from the live view (x,y = fractions of the streamed frame).
        const driver = driverId(req)
        return await withLock(async () => {
          await focusDriverTab(driver)
          const owned = guardOwnership(driver)
          if (owned) return json(res, owned, 409)
          const page = active
          // Never type or click into a tab the caller didn't open or take over (#198).
          if (ownerOf(page) !== driver) return json(res, { ok: false, code: 'not_your_tab', error: 'take control of a tab (or open your own) before sending input' }, 409)
          const kind = String(body.type || '')
          if (kind === 'click') {
            const fx = Number(body.x), fy = Number(body.y)
            if (!(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1)) return json(res, { ok: false, code: 'bad_request', error: 'click needs x and y as fractions 0..1 of the frame' }, 400)
            const win = await page.evaluate(() => ({ ow: window.outerWidth, oh: window.outerHeight, iw: window.innerWidth, ih: window.innerHeight })).catch(() => null)
            if (!win) return json(res, { ok: false, code: 'unresponsive', error: 'the page did not answer; reload the tab' }, 409)
            // Display mode streams the whole virtual screen (the window sits at 0,0); the
            // page starts after the window border and the browser's top bar.
            const parsed = (process.env.OSBORN_DISPLAY_SIZE || '').split('x').map(Number)
            const [dw, dh] = parsed.length === 2 && parsed.every((n) => n > 0) ? parsed : [1280, 800]
            const border = FULL_WINDOW ? (win.ow - win.iw) / 2 : 0
            const x = fx * (FULL_WINDOW ? dw : win.iw) - border
            const y = fy * (FULL_WINDOW ? dh : win.ih) - (FULL_WINDOW ? win.oh - win.ih - border : 0)
            if (y < 0) return json(res, { ok: false, code: 'browser_bar', error: 'that is the browser bar; use the address box or the tab bar instead' }, 400)
            if (!(x >= 0 && x < win.iw && y < win.ih)) return json(res, { ok: false, code: 'outside_page', error: 'that point is outside the page' }, 400)
            await page.mouse.click(x, y)
          } else if (kind === 'type') await page.keyboard.type(String(body.text ?? '').slice(0, 2000))
          else if (kind === 'key') await page.keyboard.press(String(body.key || '').slice(0, 40))
          else if (kind === 'scroll') await page.mouse.wheel(0, Math.max(-5000, Math.min(5000, Number(body.dy) || 0)))
          else return json(res, { ok: false, code: 'bad_request', error: 'type must be click | type | key | scroll' }, 400)
          touchTab(page)
          const tk = takeovers.get(page); if (tk) tk.seen = Date.now()
          return json(res, { ok: true, driver, url: page.url() })
        })
      }
      if (path === '/recover') {
        // Under the action lock, on the CALLER's tab: it used to reload the
        // global active tab — i.e. whatever another driver fronted last, even
        // mid-/act — so one driver's recover could wipe another's page.
        const driver = driverId(req)
        return await withLock(async () => {
          await focusDriverTab(driver)
          const owned = guardOwnership(driver)
          if (owned) return json(res, owned, 409)
          await active.reload({ timeout: 45000 }).catch(() => {})
          await active.waitForTimeout(4000)
          const shot = join(RUN_DIR, `recover-${Date.now()}.jpg`)
          await active.screenshot({ path: shot, type: 'jpeg', quality: 60 }).catch(() => {})
          mark(`recovered[${driver}] (page reloaded)`)
          return json(res, { ok: true, artifact: shot, brain: brainAlive ? 'ready' : 'dead', driver, activeTab: activeTab() })
        })
      }
      if (path === '/signin') {
        // #311: email-code sign-in end to end. The account address is the
        // OSBORN_TEST_EMAIL secret (as mint-profile) and the code is read from the test
        // inbox (lib/inbox-code.ts); neither is logged, marked or returned.
        const driver = driverId(req)
        const email = process.env.OSBORN_TEST_EMAIL
        if (!email) return json(res, { ok: false, code: 'not_configured', error: 'OSBORN_TEST_EMAIL is not set on this engine' }, 501)
        if (!inboxConfigured()) return json(res, { ok: false, code: 'not_configured', error: 'OSBORN_TEST_INBOX_CLIENT_ID / _CLIENT_SECRET / _REFRESH_TOKEN are not set on this engine' }, 501)
        return await withLock(async () => {
          await focusDriverTab(driver)
          const owned = guardOwnership(driver)
          if (owned) return json(res, owned, 409)
          // Pin the tab: the lock can time out during the inbox poll, and `active` then moves to another driver's tab.
          const page = active
          if (ownerOf(page) !== driver) return json(res, { ok: false, code: 'not_your_tab', error: 'sign-in runs only on a tab you opened or took over' }, 409)
          const fail = (code: string, error: string, status = 502) => json(res, { ok: false, code, error, url: page.url() }, status)
          try {
            await page.goto(`${APP_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 45000 })
            if (!new URL(page.url()).pathname.startsWith('/login')) return json(res, { ok: true, alreadySignedIn: true, driver, url: page.url() })
            await page.getByLabel('Email address').fill(email, { timeout: 15000 })
            const sentAt = Date.now() - 5000  // slack for clock skew between this machine and the mail server
            await page.getByRole('button', { name: 'Email me a code' }).click({ timeout: 10000 })
            await page.getByLabel('6-digit code').waitFor({ timeout: 20000 })
            const code = await waitForCode(sentAt, 60000, undefined, lastSigninCodeBy.get(driver))
            if (!code) return fail('no_code', `no sign-in code reached the test inbox within 60 s${lastInboxError ? ` (${lastInboxError})` : ''}`, 504)
            if (ownerOf(page) !== driver) return fail('not_your_tab', 'the tab changed hands while waiting for the code; nothing was typed', 409)
            lastSigninCodeBy.set(driver, code)
            await page.getByLabel('6-digit code').fill(code)  // six digits submit by themselves
            await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30000 })
          } catch (e) {
            const alert = await page.getByRole('alert').first().innerText({ timeout: 1000 }).catch(() => '')
            return fail('signin_failed', `${String((e as Error).message ?? e).split('\n')[0].slice(0, 200)}${alert ? ` | page: ${alert.slice(0, 120)}` : ''}`)
          }
          touchTab(page)
          void saveProfiles()
          const shot = join(RUN_DIR, `signin-${Date.now()}.jpg`)
          await page.screenshot({ path: shot, type: 'jpeg', quality: 60 }).catch(() => {})
          mark(`signin[${driver}] ok`)
          return json(res, { ok: true, driver, url: page.url(), artifact: shot })
        })
      }
      if (path === '/end') {
        // The engine is shared: /end closes the caller's tabs, and shuts the engine down
        // only when no other driver still has a tab open (or with {"shutdown": true}).
        const driver = driverId(req)
        const holders = (p: Page) => [ownerOf(p), takeovers.get(p)?.prevOwner].filter(Boolean) as string[]
        const othersNow = () => [...new Set([...allPages().flatMap(holders), ...[...driverActive.keys()].filter(isWorking)].filter((o) => o !== driver))]
        const others = othersNow()
        // A person never shuts the engine down under other drivers.
        if (isPersonDriver(driver) && body.shutdown === true && others.length)
          return json(res, { ok: false, code: 'engine_in_use', otherCount: others.length, error: `${others.length} other driver(s) still use the browser engine, so it was not shut down and nothing was closed — use "Close my tabs" instead` }, 409)
        if ((others.length || body.keep === true) && body.shutdown !== true) {  // keep: close my tabs, never stop the engine
          const done = await withLock(async () => {
            let closed = 0, handedBack = 0
            for (const [i, p] of allPages().entries()) {
              const tk = takeovers.get(p)
              // A tab of yours that someone borrowed is no longer handed back to you: you left.
              if (tk?.prevOwner === driver) { tk.prevOwner = null; continue }
              if (ownerOf(p) !== driver) continue
              if (tk) {  // a tab taken over from someone goes back to them, not into the bin
                endTakeover(p, tk, 'handed back at /end')
                handedBack++
              } else if (i === 0) { tabOwners.delete(p); endCastIf(p, 'released at /end') }  // tab 0 holds the voice room: release, never close
              else { await p.close().catch(() => {}); closed++ }
            }
            driverActive.delete(driver)
            if (active.isClosed()) active = allPages()[0]
            await live?.retarget(active).catch(() => {}); await updateTabHud(); saveTabState()
            return { others: othersNow(), closed, handedBack }  // who is still here, re-checked under the lock
          })
          void saveProfiles()
          mark(`end[${driver}]: closed ${done.closed}, handed back ${done.handedBack}; kept running for ${done.others.join(', ')}`)
          // A person learns only how many others still use the engine, never who.
          const shownOthers = isPersonDriver(driver) ? null : done.others.map((o) => ownerSeenBy(o, driver))
          const forWhom = !done.others.length ? '' : shownOthers ? ` for ${shownOthers.join(', ')}` : ` for ${done.others.length} other driver(s)`
          return json(res, { ok: true, msg: `closed your ${done.closed} tab(s)${done.handedBack ? `, handed back ${done.handedBack}` : ''}; the engine keeps running${forWhom} — pass {"shutdown": true} to stop it`, closed: done.closed, handedBack: done.handedBack, ...(shownOthers ? { others: shownOthers } : { otherCount: done.others.length }) })
        }
        json(res, { ok: true, msg: 'shutting down' })
        void gracefulEnd('end requested')
        return
      }
      json(res, { error: 'unknown', paths: ['/evidence?run=RUN&n=N', '/media/RUN/N.jpg|mp4|txt?s=SIG', '/result?id=JOB', '/status', '/tasks', '/clip?n=N', '/clip?n=N&audio=1', '/artifact?n=N', '/audio', '/logs', '/runs', '/events', '/act', '/say', '/hear', '/shot', '/eval', '/tab', '/journey', '/brain', '/recover', '/signin', '/end'] }, 404)
    } catch (e) { json(res, { error: (e as Error).message, brain: brainAlive ? 'ready' : 'dead' }, 500) }
  })
  server.listen(CONTROL_PORT, () => {
    console.log(`[engine] control API on http://127.0.0.1:${CONTROL_PORT}  (live: ${live?.url})${TOKEN ? '  [token-protected]' : ''}`)
    if (TOKEN_MISSING) console.error(`[engine] CONTROL API LOCKED — OSBORN_ENGINE_TOKEN is not set on a public deployment (${PUBLIC_BASE}); every control route answers 503 engine_token_missing until it is set`)
    else if (!TOKEN) console.warn('[engine] UNPROTECTED — OSBORN_ENGINE_TOKEN is not set; the control API is open to anyone who can reach this port (fine for a local run)')
  })

  // BOOT-TIME AGENT REACHABILITY PROBE (#49). The auto-joined chat only works
  // if the configured agent machine actually answers. A stale/empty
  // OSBORN_AGENT_URL (the old hardcoded default host left DNS when its machine
  // was retired) must NOT send the join flow spinning on "Connecting…" forever.
  // Probe /health once, bounded: if the host doesn't resolve/answer, report it
  // (the join is skipped). A reachable-but-not-yet-in-room agent is NOT a
  // failure — the normal join flow (connect-room) seats it.
  const probeAgent = async (): Promise<string | null> => {
    if (!AGENT_URL) return 'no agentUrl configured — set OSBORN_AGENT_URL to auto-join a chat'
    let host = AGENT_URL
    try { host = new URL(AGENT_URL).host } catch { /* keep raw */ }
    try {
      const r = await fetch(`${AGENT_URL}/health`, { signal: AbortSignal.timeout(6000) })
      if (!r.ok) return `agent unreachable: ${host} (/health ${r.status})`
      await r.json().catch(() => ({}))  // reachability is what matters here, not shape
      return null
    } catch { return `agent unreachable: ${host}` }
  }

  // BACKGROUND ROOM JOIN + tab restore — the engine is already fully
  // drivable (/status /shot /act /recover /eval) while this runs or wedges.
  void (async () => {
    // No reachable agent → open a neutral page (no room) so the browser tool
    // stays usable for plain browsing/testing, and say WHY on /status + the
    // live view instead of spinning on "Connecting…".
    const openNeutral = async (reason: string) => {
      try { await active.goto(APP_URL, { timeout: 60000 }) } catch (e) { mark(`neutral page goto failed: ${(e as Error).message.slice(0, 80)}`) }
      roomReady = true
      // No agent configured is plain browsing, not a fault: no banner for it.
      if (AGENT_URL) live?.setNotice(`${reason} — opened ${APP_URL} for plain browsing`)
      mark(`no room join — ${reason}; ${APP_URL} open for browsing`)
      notify('agent_unreachable', { agentUrl: AGENT_URL || null, reason })
    }
    // GENERIC ENTRY (open-source posture): OSBORN_ENTRY=none skips the
    // voice-native room flow entirely — just load APP_URL and be a browser.
    // Point the engine at ANY site: OSBORN_APP_URL=https://any.site OSBORN_ENTRY=none.
    if (process.env.OSBORN_ENTRY === 'none') {
      try { await active.goto(APP_URL, { timeout: 60000 }) } catch (e) { mark(`entry goto failed: ${(e as Error).message.slice(0, 80)}`) }
      roomReady = true
      mark(`entry: none — ${APP_URL} loaded, no room flow`)
      notify('room_ready', { entry: 'none' })
    } else {
      // #49: reachability gate BEFORE the join flow — never spin on a dead host.
      agentUnreachable = await probeAgent()
      if (agentUnreachable) {
        await openNeutral(agentUnreachable)
      } else try {
        const { captureStartedAt } = await enterFreshRoom(active, brain, useAuth ? chatUrl : url, { earsOn: true, agentUrl: AGENT_URL })
        await ensureSessionLive(active, brain, chatUrl, { agentUrl: AGENT_URL })
        tCapture = captureStartedAt ?? Date.now()
        roomReady = true; joinedRoom = true
        live?.setNotice(null)
        mark('in room — awaiting direction')
        notify('room_ready', {})
      } catch (e) {
        // The join flow still failed (agent died mid-flow, gate wedge, …).
        // Surface it the same way so passive stream viewers see WHY; the engine
        // stays drivable (/recover, /act) instead of a silent spinner.
        joinedRoom = true  // the agent may already be seated; let shutdown tell it to leave
        agentUnreachable = `room join failed: ${(e as Error).message.slice(0, 120)}`
        live?.setNotice(`agent chat failed to join — ${(e as Error).message.slice(0, 120)}`)
        mark(`room join FAILED: ${(e as Error).message.slice(0, 120)} — engine still drivable; use /recover or /act to steer`)
        notify('room_join_failed', { error: (e as Error).message.slice(0, 200) })
      }
    }
    // WAKE WHERE IT LEFT OFF: reopen the pre-sleep tab layout (urls + owners
    // + active tab). Index 0 is skipped — the boot flow rebuilt the chat tab.
    // Disable with OSBORN_RESTORE_TABS=0.
    if (process.env.OSBORN_RESTORE_TABS !== '0' && existsSync(TAB_STATE)) {
      try {
        const st = JSON.parse(readFileSync(TAB_STATE, 'utf8'))
        // Never restore chat/session tabs — the boot flow rebuilds the
        // session tab itself; restoring a saved one creates a SECOND room
        // participant (2026-08-02: double-join churn broke the session gate).
        const extra = (st.tabs ?? []).slice(1).filter((t: { url: string }) => {
          try { return new URL(t.url).pathname !== '/chat' } catch { return true }
        })
        // At most OSBORN_RESTORE_MAX (each tab is a renderer; six OOM'd a 2GB engine):
        // the active tab and owned tabs first, then the most recently opened; order kept.
        const wasActive = (st.tabs ?? [])[st.activeIndex ?? 0]
        const rank = (t: { owner?: string }) => (t === wasActive ? 2 : t.owner ? 1 : 0)
        const keep = new Set(extra.map((t: any, i: number) => ({ t, i })).sort((a: any, b: any) => rank(b.t) - rank(a.t) || b.i - a.i)
          .slice(0, Number(process.env.OSBORN_RESTORE_MAX ?? 3)).map((x: any) => x.t))
        let restoredActive: Page | null = null
        for (const t of extra.filter((t: any) => keep.has(t))) {
          active = await openTab(await contextFor(t.profile || '', isDeviceKind(t.device) ? t.device : undefined), t.url); watchPage(active)
          // Owners saved before driver ids were canonical (#243) get the canonical spelling.
          if (t.owner) tabOwners.set(active, { owner: canonicalDriverId(t.owner), claimedAt: Date.now() })
          if (t.cast && t.owner) { live?.setCast(active); castBy = canonicalDriverId(t.cast) }  // the cast survives a restart
          if (t === wasActive) restoredActive = active
        }
        if (keep.size) {
          const pages = allPages()
          active = await switchTab(tabs, restoredActive ? pages.indexOf(restoredActive) : 0)
          await live?.retarget(active).catch(() => {})
          mark(`restored ${keep.size} of ${extra.length} tab(s) from pre-sleep state`)
        }
      } catch (e) { mark(`tab restore failed: ${(e as Error).message.slice(0, 100)}`) }
    }
  })()

  // IDLE AUTO-STOP (user request 2026-07-31): after OSBORN_IDLE_STOP_MS with
  // no director commands AND nobody watching the live stream, shut down
  // gracefully — on Fly the machine stops (restart policy 'never') and
  // auto_start_machines boots it again on the next request. Default 10 min in
  // containers, disabled locally (set OSBORN_IDLE_STOP_MS to override; 0 = off).
  // 3h default: Fly shared CPUs bank burst credit only while running below their
  // allowance, and a fresh start has ~5s of it, so stopping after 15min meant every
  // session began throttled (#215). Idle capture is paused, so staying up is cheap.
  const IDLE_STOP_MS = Number(process.env.OSBORN_IDLE_STOP_MS ?? (IN_CONTAINER ? 3 * 3600000 : 0))
  const MISSION_MAX_MS = 2 * 60 * 60 * 1000
  // CAPTURE IDLE PAUSE (#209/#210): nothing running, no viewer, no command for
  // OSBORN_CAPTURE_IDLE_MS (default 2min; 0 = never) → stop screen capture.
  const CAPTURE_IDLE_MS = Number(process.env.OSBORN_CAPTURE_IDLE_MS ?? 120000)
  setInterval(() => {
    if (!ending && CAPTURE_IDLE_MS && !inflight && !journey && Date.now() - lastActivity > CAPTURE_IDLE_MS) live?.pause()
  }, 10000)
  setInterval(async () => {
    if (ending || !IDLE_STOP_MS) return
    if ((live?.viewerCount() ?? 0) > 0) { lastActivity = Date.now(); return }
    // HOLD-AWAKE during missions (v13): an open journey keeps the engine up
    // (a meeting mission dozing mid-call was a real failure) — capped at 2h.
    if (journey && Date.now() - journey.startedAt < MISSION_MAX_MS) { lastActivity = Date.now(); return }
    // MEETING HOLD-AWAKE (v14): journey or not, an active meeting on the page
    // holds the engine up — the 10-min idle once killed a live Meet copilot.
    if (Date.now() - lastActivity > IDLE_STOP_MS - 60000 && await meetingActive()) { lastActivity = Date.now(); mark('idle deferred — meeting active'); return }
    if (Date.now() - lastActivity > IDLE_STOP_MS) void gracefulEnd(`idle ${Math.round(IDLE_STOP_MS / 60000)}min — auto-stop`)
  }, 30000)

  // TAB STALENESS SWEEP (user request 2026-08-01): background tabs untouched
  // for OSBORN_TAB_STALE_MS (default 30min; 0 disables) get closed so tabs
  // never silently stack up. Tab 0 (the voice room) and the active tab are
  // exempt. Closes directly (no focus steal) and announces via events.
  // LOW MEMORY: under OSBORN_MIN_FREE_MB the least recently used of those same
  // tabs is closed at once, one per sweep — on a 2GB engine, six tabs left Chrome
  // with 46MB and every command and voice call timed out (2026-11-16).
  const TAB_STALE_MS = Number(process.env.OSBORN_TAB_STALE_MS ?? 1800000)
  const MIN_FREE_MB = Number(process.env.OSBORN_MIN_FREE_MB ?? 300)
  setInterval(async () => {
    if (ending) return
    const lowMemory = (freeMemoryMb() ?? Infinity) < MIN_FREE_MB
    if (!TAB_STALE_MS && !lowMemory) return
    const pages = allPages()
    const idle = (p: Page) => !(p === active || [...driverActive.entries()].some(([d, t]) => t === p && isWorking(d)))
    for (const p of pages) if (!tabLastUsed.has(p)) touchTab(p)  // a new popup is fresh, not the oldest
    // A tab owned by a driver who is still working is never the low-memory pick.
    const spare = (p: Page) => idle(p) && !(ownerOf(p) && isWorking(ownerOf(p)!))
    const oldest = lowMemory ? pages.slice(1).filter(spare).sort((a, b) => (tabLastUsed.get(a) ?? 0) - (tabLastUsed.get(b) ?? 0))[0] : undefined
    for (let i = pages.length - 1; i >= 1; i--) {
      const p = pages[i]
      if (!(p === oldest ? spare(p) : idle(p))) continue  // someone is working in it (re-checked: an earlier close awaited)
      if (p !== oldest) {
        if (!TAB_STALE_MS || Date.now() - (tabLastUsed.get(p) ?? 0) <= TAB_STALE_MS) continue
      }
      const url = p.url(); const owner = ownerOf(p)
      await p.close({ runBeforeUnload: false }).catch(() => {})
      if (!p.isClosed()) { mark(`stale tab ${i} refused to close: ${url.slice(0, 50)}`); continue }
      tabOwners.delete(p); tabLastUsed.delete(p)
      mark(`tab ${i} auto-closed (${p === oldest ? `low memory, ${freeMemoryMb()}MB free` : `stale ${Math.round(TAB_STALE_MS / 60000)}min`}): ${url.slice(0, 50)}`)
      notify('tab_stale_closed', { i, url, owner })
      saveTabState()
    }
  }, 60000)
}

main().catch((e) => { console.error('[engine] fatal:', e); process.exit(1) })

// The barge-in duck's echo floor (VoiceRoom): the leftover echo of the agent's voice in your mic.
// Invariant: the floor stays within (0, ONSET_MAX / 3], so the onset (floor * 3, clamped to
// [ONSET_MIN, ONSET_MAX]) keeps its meaning however long a sound sits just under the onset.
export const ONSET_MIN = 0.012, ONSET_MAX = 0.04
export const FLOOR_MAX = ONSET_MAX / 3
const FLOOR_DOWN_MS = 300, FLOOR_UP_MS = 4000 // quick to fall, slow to rise

export const duckOnset = (floor: number) => Math.min(ONSET_MAX, Math.max(ONSET_MIN, floor * 3))

/** One frame of learning from a mic level heard below the onset, dt ms after the last frame. */
export const learnEchoFloor = (floor: number, vol: number, dt: number) => {
  const tau = vol < floor ? FLOOR_DOWN_MS : FLOOR_UP_MS
  return Math.min(FLOOR_MAX, floor + (vol - floor) * (1 - Math.exp(-dt / tau)))
}

/** After a duck nobody kept talking through: lift the onset toward the level that tripped it. */
export const liftEchoFloor = (floor: number, tripped: number) => Math.min(FLOOR_MAX, Math.max(floor, (tripped * 1.2) / 3))

/** The barge-in timing line, or null unless a duck actually engaged (no timing for a natural stop).
 * The agent "stopped" at its last audible frame only if that came after the duck's onset. */
export const bargeInTiming = (duckedAt: number, duckOnsetAt: number, agentHeardAt: number): string | null => {
  if (!duckedAt) return null
  const stop = agentHeardAt >= duckOnsetAt ? `agent stopped ${Math.round(agentHeardAt - duckOnsetAt)}ms after your voice` : 'agent was already quiet'
  return `barge-in timing: duck ${Math.round(duckedAt - duckOnsetAt)}ms, ${stop}`
}

export const ANALYSER_RETRY_MS = 1000
/** A new agent track starts at full volume: the current duck level must be re-applied to it. */
export const trackSwapped = (track: unknown, seen: unknown) => track !== seen
/** Build (or retry building) the agent analyser: for a track not yet analysed, at most once per ANALYSER_RETRY_MS. */
export const shouldBuildAnalyser = (track: unknown, analysed: unknown, now: number, triedAt: number) =>
  track !== analysed && now - triedAt > ANALYSER_RETRY_MS

export type AgentTrackState = { seen: unknown; analysed: unknown; failedFor: unknown; triedAt: number }
/** One frame of agent-track handling: re-apply the duck volume to a new track, (re)build the analyser. */
export const planAgentTrack = (track: unknown, st: AgentTrackState, now: number) => ({
  reapplyVolume: trackSwapped(track, st.seen) && !!track,
  build: shouldBuildAnalyser(track, st.analysed, now, st.triedAt),
  next: { ...st, seen: track },
})
/** After a build attempt: mark the track analysed only on success; log a failure once per track (a dropped track is not one). */
export const afterAnalyserBuild = (st: AgentTrackState, track: unknown, ok: boolean, now: number) => {
  const logFailure = !ok && !!track && st.failedFor !== track
  return { next: { ...st, triedAt: now, analysed: ok ? track : null, failedFor: logFailure ? track : st.failedFor }, logFailure }
}

/** Browser duck restore rule (#720 item 4); must equal agent/src/duck.ts duckRestoreMs (agent/tests/duck.test.ts checks). Voice shorter than SUSTAINED_MS was a click or echo: restore at once; sustained speech holds, so a pause mid-sentence keeps the duck. */
export const SUSTAINED_MS = 600
export const QUIET_HOLD_MS = 1200
export const FALSE_TRIGGER_HOLD_MS = 250
export const duckRestoreHoldMs = (voicedMs: number) => (voicedMs >= SUSTAINED_MS ? QUIET_HOLD_MS : FALSE_TRIGGER_HOLD_MS)
/** After a restore, lift the echo floor only for a short burst, or while the agent is still audible (a real barge-in stops it). */
export const shouldLiftOnRestore = (voicedMs: number, agentAudible: boolean) => voicedMs < SUSTAINED_MS || agentAudible

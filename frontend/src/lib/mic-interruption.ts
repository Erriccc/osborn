/**
 * mic-interruption.ts — pure rule for an audio interruption on iOS Safari (#1125).
 *
 * Another app playing media takes the page's audio session: the mic's
 * MediaStreamTrack fires `mute` (the OS owns it), later `unmute`, or ends. The
 * LiveKit room stays up, so nothing else notices. The user's own mute button
 * never touches the MediaStreamTrack's `muted` flag, so it is not mistaken for
 * an interruption.
 */
export type MicTrackFacts = {
  /** MediaStreamTrack.readyState, or null when no mic is published. */
  readyState: 'live' | 'ended' | null
  /** MediaStreamTrack.muted: true while the OS holds the audio session. */
  osMuted: boolean
  /** The page is visible. */
  visible: boolean
  /** The user turned the mic off themselves. */
  userMuted: boolean
}

/**
 * wait: the OS still holds the mic, or nothing to do.
 * resume: the track is live again, restart audio playback and the capture.
 * reacquire: the track ended, publish a fresh one.
 */
export type MicRecovery = 'none' | 'wait' | 'resume' | 'reacquire'

export function micRecovery(f: MicTrackFacts): MicRecovery {
  if (f.userMuted || f.readyState === null) return 'none'
  if (!f.visible) return 'wait'
  if (f.readyState === 'ended') return 'reacquire'
  return f.osMuted ? 'wait' : 'resume'
}

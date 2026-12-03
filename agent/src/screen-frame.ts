// Latest screen-share frame, attached to a user turn only when the user speaks (#472).
// The stream is read while the share is live but only the newest frame is kept, and
// it is encoded only for a turn. The frame is dropped when the share stops.

import { llm } from '@livekit/agents'
import { TrackKind, TrackSource, VideoStream, type RemoteTrack } from '@livekit/rtc-node'
import { steersTurn, cleanTurnText } from './content/transcript-sanitizer.js'

const SCREEN_MAX_EDGE = 1280
const MAX_IMAGE_BASE64 = 5 * 1024 * 1024
/** Images per share; past this a turn goes without a frame until the user shares again. */
export const MAX_FRAMES_PER_SHARE = 20

/** Ceiling across shares in one session's history (counted per session id). */
export const MAX_TOTAL_FRAMES = MAX_FRAMES_PER_SHARE * 2
/** Base64 bytes of frames in one session's history, shares together: the API refuses a request over 32 MB and every frame stays in the session. */
export const MAX_TOTAL_FRAME_BYTES = 12 * 1024 * 1024

/** Frames already in a session's history, kept for the process so a rebuilt ClaudeLLM or a switch back still counts them. */
export const sessionFrameTotals = new Map<string, { frames: number; bytes: number }>()

let shareCount = 0
let lastShareSid = ''
/** Counts shares started in this process; a change means the user shared again. */
export function shareEpoch(): number { return shareCount }

/** A share is live, so a turn that carries no frame should say so. */
export function screenShareLive(): boolean { return !!current }

/** Only a turn with the user's own words takes a frame (not meeting chunks, notes, notifications, client notices, emergency stops). */
export function turnTakesFrame(text: string): boolean { return steersTurn(text) && cleanTurnText(text) !== null }

export interface ScreenImage { mediaType: string; data: string }

type Frame = { width: number; height: number }

let current: { sid: string; reader: ReadableStreamDefaultReader<any>; latest: Frame | null } | null = null

/** Readable names for the numeric track kind and source the room logs print. */
export function trackLabel(kind?: number, source?: number): string {
  const k = kind === TrackKind.KIND_VIDEO ? 'video' : kind === TrackKind.KIND_AUDIO ? 'audio' : `kind${kind}`
  const s = source === TrackSource.SOURCE_SCREENSHARE ? 'screen_share'
    : source === TrackSource.SOURCE_SCREENSHARE_AUDIO ? 'screen_share_audio'
    : source === TrackSource.SOURCE_CAMERA ? 'camera'
    : source === TrackSource.SOURCE_MICROPHONE ? 'microphone' : `source${source}`
  return `${k}/${s}`
}

export function isScreenShareVideo(track: { kind?: number } | undefined, publication: { source?: number } | undefined): boolean {
  return track?.kind === TrackKind.KIND_VIDEO && publication?.source === TrackSource.SOURCE_SCREENSHARE
}

/** Cap on encoded size: shrink the long edge to SCREEN_MAX_EDGE, keep the ratio. */
export function fitWithin(width: number, height: number, max = SCREEN_MAX_EDGE): { width: number; height: number } {
  const long = Math.max(width, height)
  if (long <= max) return { width, height }
  const k = max / long
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) }
}

/** Open a stream on a subscribed screen-share track and keep only its newest frame. */
export function startScreenCapture(track: RemoteTrack, sid: string): void {
  stopScreenCapture()
  if (sid !== lastShareSid) { shareCount++; lastShareSid = sid }  // a reconnect that re-subscribes the same track is not a new share
  const reader = new VideoStream(track).getReader()
  const entry = { sid, reader, latest: null as Frame | null }
  current = entry
  ;(async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done || current !== entry) break
        entry.latest = value.frame
      }
    } catch {}
    if (current === entry) current = null  // the stream ended without an unsubscribe: no stale frame
  })()
}

/** Drop the frame and close the stream. With a sid, only if that track is the one being read. */
export function stopScreenCapture(sid?: string): void {
  if (!current || (sid && current.sid !== sid)) return
  const { reader } = current
  current = null
  reader.cancel().catch(() => {})
}

/** The newest frame as an image block, or null when no share is live or it has no frame yet. */
export async function latestScreenImage(): Promise<ScreenImage | null> {
  const frame: any = current?.latest
  if (!frame) return null
  try {
    const { width, height } = fitWithin(frame.width, frame.height)
    const ser = await llm.serializeImage(llm.createImageContent({
      image: frame,
      inferenceWidth: width,
      inferenceHeight: height,
    }))
    if (!ser.base64Data) return null
    // The API refuses an image over 5 MB; send the turn without it rather than a turn that fails.
    if (ser.base64Data.length > MAX_IMAGE_BASE64) {
      console.warn(`⚠️ screen frame skipped: ${Math.round(ser.base64Data.length / 1024)} KB base64 is over the API's 5 MB image limit`)
      return null
    }
    return { mediaType: ser.mimeType || 'image/png', data: ser.base64Data }
  } catch (e) {
    console.warn(`⚠️ screen frame encode failed: ${(e as Error)?.message || e}`)
    return null
  }
}

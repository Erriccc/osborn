// Latest screen-share frame, attached to a user turn only when the user speaks (#472).
// The stream is read while the share is live but only the newest frame is kept, and
// it is encoded only for a turn. The frame is dropped when the share stops.

import { llm } from '@livekit/agents'
import { TrackKind, TrackSource, VideoStream, type RemoteTrack } from '@livekit/rtc-node'
import { steersTurn, cleanTurnText } from './content/transcript-sanitizer.js'

const SCREEN_MAX_EDGE = 1280
const MAX_IMAGE_BASE64 = 5 * 1024 * 1024
/** Images per ClaudeLLM instance; past this a turn goes without a frame. */
export const MAX_FRAMES_PER_SESSION = 20
/** Base64 bytes of frames per ClaudeLLM instance; the API refuses a request over 32 MB and every frame stays in the session. */
export const MAX_FRAME_BYTES_PER_SESSION = 12 * 1024 * 1024

/** Frames and bytes a share may add to one session's history; a new share (new track) starts a fresh budget. */
export const MAX_TOTAL_FRAMES = MAX_FRAMES_PER_SESSION * 2
export const MAX_TOTAL_FRAME_BYTES = MAX_FRAME_BYTES_PER_SESSION * 2

let shareCount = 0
/** Counts shares started in this process; a change means the user shared again. */
export function shareEpoch(): number { return shareCount }

/** A share is live, so a turn that carries no frame should say so. */
export function screenShareLive(): boolean { return !!current }

/** Only a turn with the user's own words takes a frame (not meeting chunks, notes, notifications, client notices, emergency stops). */
export function turnTakesFrame(text: string): boolean { return steersTurn(text) && cleanTurnText(text) !== null }

export interface ScreenImage { mediaType: string; data: string }

type Frame = { width: number; height: number }

let current: { sid: string; reader: ReadableStreamDefaultReader<any>; latest: Frame | null } | null = null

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
  shareCount++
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

// Latest screen-share frame, attached to a user turn only when the user speaks (#472).
// One frame in memory, no backlog, nothing sampled between turns. The frame is
// dropped when the share stops.

import { llm } from '@livekit/agents'
import { TrackKind, TrackSource, VideoStream, type RemoteTrack } from '@livekit/rtc-node'
import { steersTurn } from './content/transcript-sanitizer.js'

const SCREEN_MAX_EDGE = 1280
/** Images per ClaudeLLM instance; past this a turn goes without a frame. */
export const MAX_FRAMES_PER_SESSION = 20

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
    return { mediaType: ser.mimeType || 'image/png', data: ser.base64Data }
  } catch (e) {
    console.warn(`⚠️ screen frame encode failed: ${(e as Error)?.message || e}`)
    return null
  }
}

/** A voice or typed user turn (typed ones lead with "[time: …]", enriched ones with [INTERRUPTED]/[CONTEXT]).
 *  Meeting chunks, [SYSTEM notes, [NOTIFICATION]s (steersTurn) and [EMERGENCY STOP] never carry a frame. */
export function turnTakesFrame(userText: string): boolean {
  return steersTurn(userText) && !userText.startsWith('[EMERGENCY STOP]')
}

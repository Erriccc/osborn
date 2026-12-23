'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createSupabaseBrowser, getBrowserUser } from '@/lib/supabase-browser'

/**
 * /live — send this device's camera to the creator's own platforms at once.
 *
 * The browser publishes once, over WHIP, to our relay; the relay copies that
 * video to every destination. Publishing H.264 is what makes it cheap: the
 * relay copies the video through untouched and only re-encodes audio, so
 * H.264 is a requirement rather than an optimisation: fanout.sh is `-c:v copy`
 * unconditionally, and a VP8 publish would fail to mux into FLV.
 *
 * Three controls, per the mobile rule: the destinations, the camera, Go Live.
 */

type Phase = 'idle' | 'starting' | 'live' | 'ending'
type Row = { id: string; label: string; server: string; key: string }

/**
 * Where each platform hands out its server URL and stream key. Both fields
 * are meaningless to someone who has not been told where to look, so each
 * one carries the official page and a short walkthrough.
 */
const PLATFORMS = [
  {
    label: 'TikTok',
    where: 'https://livecenter.tiktok.com/producer',
    whereText: 'Open LIVE Center on a laptop',
    video: 'https://www.youtube.com/shorts/Calnav_vrm8',
    note: 'Needs 1,000+ followers. TikTok issues a new key for every broadcast, so copy a fresh one each time.',
  },
  {
    label: 'BIGO LIVE',
    where: 'https://www.bigo.tv/bigo-streamer/obs/',
    whereText: 'Personal Centre \u2192 Settings \u2192 turn the switch on',
    video: 'https://www.youtube.com/watch?v=LBrU_EeAGSs',
    note: 'No follower requirement. If the switch is not there, BIGO has not enabled it for the account.',
  },
] as const

const newRows = (): Row[] =>
  PLATFORMS.map((p, i) => ({ id: `${i}`, label: p.label, server: '', key: '' }))

/**
 * Ask for H.264 on the video sender. Whether we got it is decided by the
 * answer, not by this call — `setCodecPreferences` not throwing proves
 * nothing — so the caller checks the answered SDP instead.
 */
function preferH264(pc: RTCPeerConnection): void {
  const caps = RTCRtpSender.getCapabilities?.('video')
  if (!caps?.codecs) return
  const h264 = caps.codecs.filter((c) => /h264/i.test(c.mimeType))
  if (h264.length === 0) return
  for (const t of pc.getTransceivers()) {
    if (t.sender.track?.kind !== 'video' || !t.setCodecPreferences) continue
    try {
      t.setCodecPreferences([...h264, ...caps.codecs.filter((c) => !/h264/i.test(c.mimeType))])
    } catch {
      /* the answer check below is what actually decides this */
    }
  }
}

export default function LivePage() {
  const [rows, setRows] = useState<Row[]>(newRows)
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const pcRef = useRef<RTCPeerConnection | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const liveRef = useRef(false)
  const probeRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
  }, [])

  // Decide this before the camera is ever requested: a signed-out visitor
  // should not grant camera access and type a stream key only to meet a 401.
  useEffect(() => {
    let alive = true
    getBrowserUser(createSupabaseBrowser())
      .then((u) => { if (alive) setSignedIn(Boolean(u)) })
      .catch(() => { if (alive) setSignedIn(false) })
    return () => { alive = false }
  }, [])

  // One teardown for every way out of this page. pagehide covers closing the
  // tab; the unmount cleanup covers tapping Back, which pagehide never sees.
  // Either way the relay path — and the stream keys inside it — must go.
  useEffect(() => {
    const drop = () => {
      if (probeRef.current) { clearTimeout(probeRef.current); probeRef.current = null }
      pcRef.current?.close()
      pcRef.current = null
      stopCamera()
      if (liveRef.current) fetch('/api/live', { method: 'DELETE', keepalive: true }).catch(() => undefined)
    }
    window.addEventListener('pagehide', drop)
    return () => { window.removeEventListener('pagehide', drop); drop() }
  }, [stopCamera])

  const startCamera = useCallback(async (): Promise<MediaStream> => {
    if (streamRef.current) return streamRef.current
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1080 }, height: { ideal: 1920 }, frameRate: { ideal: 30 }, facingMode: 'user' },
      audio: { echoCancellation: true, noiseSuppression: true },
    })
    streamRef.current = stream
    if (videoRef.current) {
      videoRef.current.srcObject = stream
      videoRef.current.play().catch(() => undefined)
    }
    return stream
  }, [])

  const goLive = useCallback(async () => {
    setError(null)
    setNote(null)
    const filled = rows.filter((r) => r.server.trim() && r.key.trim())
    if (filled.length === 0) {
      setError('Add the server URL and stream key for at least one platform.')
      return
    }
    setPhase('starting')
    try {
      const stream = await startCamera()

      const res = await fetch('/api/live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ destinations: filled.map((r) => ({ server: r.server, key: r.key })) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Could not start the broadcast.')
      // The path — and the stream keys inside it — exist from here. Teardown
      // is gated on this flag, so leaving during the handshake must clean up.
      liveRef.current = true

      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] })
      pcRef.current = pc
      stream.getTracks().forEach((t) => pc.addTransceiver(t, { direction: 'sendonly', streams: [stream] }))
      // The relay copies video through untouched, so H.264 is required, not
      // merely preferred. Say so rather than promising a fallback we do not have.
      preferH264(pc)

      await pc.setLocalDescription(await pc.createOffer())
      await new Promise<void>((resolve) => {
        if (pc.iceGatheringState === 'complete') return resolve()
        const check = () => {
          if (pc.iceGatheringState === 'complete') {
            pc.removeEventListener('icegatheringstatechange', check)
            resolve()
          }
        }
        pc.addEventListener('icegatheringstatechange', check)
        setTimeout(resolve, 3000) // publish with what we have rather than hang
      })

      const whip = await fetch(data.whipUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/sdp' },
        body: pc.localDescription?.sdp || '',
      })
      if (!whip.ok) throw new Error(`The relay refused the connection (${whip.status}).`)
      const answer = await whip.text()
      // The answered SDP is the only evidence of what we are really sending.
      // The relay copies video through, so a non-H.264 answer cannot be muxed.
      if (!/h264/i.test(answer)) {
        setNote('This browser did not agree to send H.264, which the platforms require. Try Safari or Chrome — the broadcast may not reach them.')
      }
      await pc.setRemoteDescription({ type: 'answer', sdp: answer })
      setPhase('live')

      // The WHIP 2xx only means the relay took our camera. Confirm the fan-out
      // attached, so a wrong stream key does not masquerade as a live stream.
      probeRef.current = setTimeout(() => {
        fetch('/api/live')
          .then((r) => r.json())
          .then((s) => {
            // Say nothing if the creator already stopped, or if the H.264
            // warning is up — that one names the likelier cause.
            if (!liveRef.current || !s || s.fanningOut) return
            setNote((prev) => prev ?? 'Connected here, but nothing is reaching your platforms yet. Check the server URL and stream key — most platforms issue a new key for every broadcast.')
          })
          .catch(() => undefined)
      }, 6000)
    } catch (e) {
      liveRef.current = false
      if (probeRef.current) { clearTimeout(probeRef.current); probeRef.current = null }
      pcRef.current?.close()
      pcRef.current = null
      stopCamera()
      await fetch('/api/live', { method: 'DELETE' }).catch(() => undefined)
      setError(e instanceof Error ? e.message : 'Could not start the broadcast.')
      setPhase('idle')
    }
  }, [rows, startCamera, stopCamera])

  const endLive = useCallback(async () => {
    setPhase('ending')
    liveRef.current = false
    if (probeRef.current) { clearTimeout(probeRef.current); probeRef.current = null }
    pcRef.current?.close()
    pcRef.current = null
    await fetch('/api/live', { method: 'DELETE' }).catch(() => undefined)
    stopCamera()
    setPhase('idle')
  }, [stopCamera])

  const busy = phase === 'starting' || phase === 'ending'
  const live = phase === 'live'

  return (
    <main className="min-h-[100dvh] bg-[var(--background)] text-[var(--text-primary)] px-4 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="mx-auto w-full max-w-md py-6">
        <header className="flex items-center justify-between mb-5">
          <Link href="/dashboard" className="text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)]">← Back</Link>
          {live ? (
            <span className="flex items-center gap-2 text-sm text-red-400">
              <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" aria-hidden />Live
            </span>
          ) : null}
        </header>

        <h1 className="text-xl mb-1">Go live</h1>
        <p className="text-sm text-[var(--text-secondary)] mb-5">
          Send this camera to every platform at once. Paste the server URL and stream key each
          platform gives you — most issue a fresh key per broadcast, so we never store them.
        </p>

        <div className="rounded-xl overflow-hidden bg-black aspect-[9/16] mb-5">
          <video ref={videoRef} playsInline muted autoPlay className="w-full h-full object-cover" />
        </div>

        <div className="space-y-4 mb-5">
          {rows.map((row, i) => (
            <fieldset key={row.id} disabled={live || busy} className="space-y-2 disabled:opacity-60">
              <legend className="text-sm mb-1">{row.label}</legend>
              <p className="text-xs text-[var(--text-secondary)] -mt-1 mb-2">
                <a href={PLATFORMS[i].where} target="_blank" rel="noopener noreferrer"
                  className="underline min-h-11 inline-flex items-center">{PLATFORMS[i].whereText}</a>
                <span aria-hidden> · </span>
                <a href={PLATFORMS[i].video} target="_blank" rel="noopener noreferrer"
                  className="underline min-h-11 inline-flex items-center">watch how</a>
                <br />{PLATFORMS[i].note}
              </p>
              <input
                value={row.server}
                onChange={(e) => setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, server: e.target.value } : r)))}
                placeholder="rtmp://server-url"
                inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false}
                className="w-full min-h-11 rounded-lg bg-[var(--surface-2)] border border-[var(--border-subtle)] px-3 text-base sm:text-sm"
              />
              <input
                value={row.key}
                onChange={(e) => setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, key: e.target.value } : r)))}
                placeholder="Stream key" type="password"
                autoCapitalize="off" autoCorrect="off" spellCheck={false}
                className="w-full min-h-11 rounded-lg bg-[var(--surface-2)] border border-[var(--border-subtle)] px-3 text-base sm:text-sm"
              />
            </fieldset>
          ))}
        </div>

        {signedIn === false ? (
          <p role="alert" className="text-sm text-amber-400 mb-3">
            <Link href="/login?next=/live" className="underline">Sign in</Link> to go live.
          </p>
        ) : null}
        {error ? <p role="alert" className="text-sm text-red-400 mb-3">{error}</p> : null}
        {note ? <p className="text-sm text-amber-400 mb-3">{note}</p> : null}

        <button
          onClick={live ? endLive : goLive}
          disabled={busy || signedIn === false}
          className={`w-full min-h-12 rounded-xl text-sm font-medium transition-colors disabled:opacity-60 ${
            live ? 'bg-red-500/15 text-red-300 hover:bg-red-500/25' : 'bg-[var(--accent)] text-black hover:opacity-90'
          }`}
        >
          {phase === 'starting' ? 'Starting…' : phase === 'ending' ? 'Ending…' : live ? 'End broadcast' : 'Go live'}
        </button>
      </div>
    </main>
  )
}

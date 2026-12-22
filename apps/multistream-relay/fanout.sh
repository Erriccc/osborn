#!/bin/sh
# Fan one incoming stream out to every destination given as an argument.
#
# One ffmpeg per destination, deliberately: with a single `tee` output, one
# platform dropping the connection tears down the other leg too.
#
# Video is copied, never re-encoded — the browser is pinned to H.264 by
# /live, so this costs a few percent of a core instead of a whole one. Audio
# must be re-encoded regardless: browsers emit Opus and RTMP ingests want AAC.
set -eu

PATH_NAME="${MTX_PATH:-}"
[ -n "$PATH_NAME" ] || { echo "fanout: MTX_PATH unset" >&2; exit 1; }
[ "$#" -gt 0 ] || { echo "fanout: no destinations" >&2; exit 1; }

pids=""
for dest in "$@"; do
  ffmpeg -nostdin -loglevel warning \
    -rtsp_transport tcp -i "rtsp://127.0.0.1:8554/${PATH_NAME}" \
    -c:v copy \
    -c:a aac -b:a 128k -ar 48000 -ac 2 \
    -f flv "$dest" &
  pids="$pids $!"
done

# Exit as soon as any leg dies so MediaMTX's runOnAvailableRestart rebuilds the
# whole fan-out, rather than leaving a half-broadcast running. `wait -n` is not
# in busybox ash (the image is caddy:2-alpine), and plain `wait` would block
# until every leg ended, so poll instead.
while :; do
  for p in $pids; do
    kill -0 "$p" 2>/dev/null || { echo "fanout: a destination ended, restarting all" >&2; kill $pids 2>/dev/null; exit 1; }
  done
  sleep 2
done

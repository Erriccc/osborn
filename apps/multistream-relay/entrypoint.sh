#!/bin/sh
# Render the relay config, then run MediaMTX and Caddy together.
#
# MediaMTX does not expand ${VAR} inside its YAML (it takes MTX_* env
# overrides instead), so the placeholders are substituted here. Getting this
# wrong is silent in the worst way: Caddy still answers, and every request
# returns 502 from an upstream that never started. Hence the readiness probe.
set -eu
: "${OSBORN_RELAY_HOST:?set to the relay's public hostname}"
: "${OSBORN_RELAY_AUTH_URL:?set to the app's /api/live/auth}"
: "${OSBORN_RELAY_CONTROL_TOKEN:?set to a long random string}"
: "${OSBORN_RELAY_ORIGIN:=https://www.voice-native.com}"
export OSBORN_RELAY_ORIGIN OSBORN_RELAY_CONTROL_TOKEN

CONF=/tmp/mediamtx.yml
sed -e "s|\${OSBORN_RELAY_AUTH_URL}|${OSBORN_RELAY_AUTH_URL}|g" \
    -e "s|\${OSBORN_RELAY_HOST}|${OSBORN_RELAY_HOST}|g" \
    /etc/relay/mediamtx.yml > "$CONF"

mediamtx "$CONF" &
MTX=$!

# Do not advertise readiness until the control API actually answers.
i=0
while [ "$i" -lt 30 ]; do
  # Any HTTP status proves it is listening. The API requires auth under
  # authMethod: http, so a 401 here is still "ready" — do not demand 200.
  if wget -q -S -O /dev/null "http://127.0.0.1:9997/v3/paths/list" 2>&1 | grep -q "HTTP/"; then
    echo "relay: mediamtx ready"
    break
  fi
  kill -0 "$MTX" 2>/dev/null || { echo "relay: mediamtx exited during startup" >&2; exit 1; }
  i=$((i + 1))
  sleep 1
done
[ "$i" -lt 30 ] || { echo "relay: mediamtx never became ready" >&2; exit 1; }

caddy run --config /etc/caddy/Caddyfile --adapter caddyfile &
CADDY=$!

trap 'kill "$MTX" "$CADDY" 2>/dev/null || true' TERM INT
# Exit when either dies, so Fly restarts the machine instead of serving 502s.
while kill -0 "$MTX" 2>/dev/null && kill -0 "$CADDY" 2>/dev/null; do sleep 2; done
echo "relay: a component exited, shutting down" >&2
kill "$MTX" "$CADDY" 2>/dev/null || true
exit 1

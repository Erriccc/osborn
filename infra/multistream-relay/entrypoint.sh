#!/bin/sh
set -eu
: "${OSBORN_RELAY_HOST:?set to the relay's public hostname}"
: "${OSBORN_RELAY_AUTH_URL:?set to the app's /api/live/auth}"
: "${OSBORN_RELAY_CONTROL_TOKEN:?set to a long random string}"
: "${OSBORN_RELAY_ORIGIN:=https://www.voice-native.com}"
export OSBORN_RELAY_ORIGIN

mediamtx /etc/relay/mediamtx.yml &
MTX=$!
# If the relay dies, take the container down rather than serve 502s.
trap 'kill $MTX 2>/dev/null || true' TERM INT
caddy run --config /etc/caddy/Caddyfile --adapter caddyfile &
CADDY=$!
wait -n $MTX $CADDY
exit $?

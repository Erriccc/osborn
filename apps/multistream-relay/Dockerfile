# Relay image: MediaMTX (MIT) + ffmpeg for the audio transcode + Caddy as the
# only thing listening publicly.
# Pinned: an unpinned tag silently changes config-key and auth-hook behaviour
# on the next deploy. Plain variant — only /mediamtx is copied out.
FROM bluenviron/mediamtx:v1.23.0 AS relay

FROM caddy:2-alpine
RUN apk add --no-cache ffmpeg
COPY --from=relay /mediamtx /usr/local/bin/mediamtx
COPY mediamtx.yml /etc/relay/mediamtx.yml
COPY fanout.sh    /usr/local/bin/fanout.sh
COPY Caddyfile    /etc/caddy/Caddyfile
RUN chmod +x /usr/local/bin/fanout.sh /usr/local/bin/mediamtx

# MediaMTX expands ${VAR} in its own config, so the env vars reach it directly.
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh
EXPOSE 8080 8189
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]

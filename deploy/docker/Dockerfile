# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS frontend-build
WORKDIR /app/frontend
RUN npm install --global pnpm@11.25.0
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/public ./public
COPY frontend/src ./src
RUN pnpm build

FROM nginx:stable-alpine AS gui-dashboard
LABEL org.opencontainers.image.source="https://github.com/KKudroK/kkudrok_GUI"
COPY deploy/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=frontend-build /kkudrok_GUI-build/dist /usr/share/nginx/html
EXPOSE 8080

# A local bare repository can replace this empty stage using --build-context.
FROM scratch AS rrudrok-snapshot

FROM rust:1.100-bookworm AS backend-build
RUN apt-get update && apt-get install -y --no-install-recommends \
    git openssh-client libsqlite3-dev pkg-config \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV CARGO_TARGET_DIR=/build-target
ENV CARGO_NET_GIT_FETCH_WITH_CLI=true
COPY backend ./backend
COPY deploy/docker/github_known_hosts /etc/ssh/ssh_known_hosts
RUN --mount=type=ssh \
    --mount=type=bind,from=rrudrok-snapshot,target=/mnt/rrudrok-source \
    set -eu; \
    if [ -f /mnt/rrudrok-source/HEAD ]; then \
      git config --global url."file:///mnt/rrudrok-source".insteadOf "https://github.com/KKudroK/rrudrok.git"; \
      git config --global fetch.updateShallow true; \
    else \
      test -S "${SSH_AUTH_SOCK:-}" || { echo "Provide a GitHub SSH agent or a pinned rrudrok Git snapshot" >&2; exit 1; }; \
      git config --global url."git@github.com:".insteadOf "https://github.com/"; \
    fi; \
    cargo build --locked --release --manifest-path backend/Cargo.toml \
      -p rrudrok-dashboard -p rrudrok-ioc-worker

FROM debian:bookworm-slim AS gui-backend
LABEL org.opencontainers.image.source="https://github.com/KKudroK/kkudrok_GUI"
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl libsqlite3-0 \
    && rm -rf /var/lib/apt/lists/* && \
    useradd --system --uid 10001 --user-group --create-home --home-dir /home/dashboard dashboard && \
    mkdir -p /case /state && \
    chown dashboard:dashboard /state
COPY --from=backend-build /build-target/release/rrudrok-dashboard /usr/local/bin/
COPY --from=backend-build /build-target/release/rrudrok-ioc-worker /usr/local/bin/
ENV XDG_STATE_HOME=/state
USER dashboard
EXPOSE 8765
ENTRYPOINT ["rrudrok-dashboard"]
CMD ["--api-only", "--case-dir", "/case", "--ioc-db", "/state/ioc.db", "--bind", "0.0.0.0", "--port", "8765"]

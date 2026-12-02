# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS frontend
WORKDIR /app/frontend
RUN npm install --global pnpm@11.25.0
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/public ./public
COPY frontend/src ./src
RUN pnpm build

FROM rust:1.100-bookworm AS backend
RUN apt-get update && apt-get install -y --no-install-recommends \
    git openssh-client libsqlite3-dev pkg-config \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV CARGO_TARGET_DIR=/build-target
ENV CARGO_NET_GIT_FETCH_WITH_CLI=true
COPY backend ./backend
RUN --mount=type=ssh,required=true \
    mkdir -p /root/.ssh && \
    ssh-keyscan -H github.com >> /root/.ssh/known_hosts && \
    git config --global url."git@github.com:".insteadOf "https://github.com/" && \
    cargo build --locked --release --manifest-path backend/Cargo.toml \
      -p rrudrok-dashboard -p rrudrok-ioc-worker

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libsqlite3-0 \
    && rm -rf /var/lib/apt/lists/* && \
    useradd --system --uid 10001 --user-group --create-home --home-dir /home/dashboard dashboard && \
    mkdir -p /case /state /opt/dashboard/dist && \
    chown dashboard:dashboard /state
COPY --from=frontend /kkudrok_GUI-build/dist /opt/dashboard/dist
COPY --from=backend /build-target/release/rrudrok-dashboard /usr/local/bin/
COPY --from=backend /build-target/release/rrudrok-ioc-worker /usr/local/bin/
ENV XDG_STATE_HOME=/state
USER dashboard
EXPOSE 8765
CMD ["rrudrok-dashboard", "--case-dir", "/case", "--ioc-db", "/state/ioc.db", "--gui-dir", "/opt/dashboard/dist", "--bind", "0.0.0.0", "--port", "8765"]

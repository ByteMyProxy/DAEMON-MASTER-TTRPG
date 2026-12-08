# syntax=docker/dockerfile:1
# #439: npm runs only as unprivileged build users; install scripts run only for the allowlist, offline. Build with
# `docker compose build` (BuildKit): the legacy builder fails on `RUN --network`.

# Build stage: the toolchain for better-sqlite3 (native module, compiled via node-gyp) lives only here.
# ML deps (torch, OpenCV) moved to dedicated docling-serve sidecar (see docker-compose.yml).
FROM node:22.23.5-alpine AS deps
ENV npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false
RUN apk add --no-cache python3 make g++ \
    && addgroup -g 10001 builder && adduser -D -u 10001 -G builder -h /home/builder builder \
    && mkdir /build && chown builder:builder /build
WORKDIR /build
COPY package*.json ./
USER builder
RUN [ "$(id -u)" -ne 0 ] && npm ci --omit=dev --ignore-scripts
# Allowlisted install script (#439): better-sqlite3 compiles its binding (no Node 22 prebuild exists).
# Offline: node-gyp uses the base image's headers (nodedir), prebuild-install is skipped (build_from_source).
# The trailing chmod strips setuid/setgid and group/other write here; modes survive COPY --from.
RUN --network=none [ "$(id -u)" -ne 0 ] \
    && npm_config_build_from_source=true npm_config_nodedir=/usr/local npm rebuild better-sqlite3 \
    && chmod -R u-s,g-s,go-w /build/node_modules

# CLI stage: copies nothing from the build context, so it caches independently of package-lock.json.
FROM node:22.23.5-alpine AS cli
ENV npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false
RUN addgroup -g 10002 cli && adduser -D -u 10002 -G cli -h /home/cli cli
USER cli
WORKDIR /home/cli
# Install claude CLI (primary LLM provider — used by LLMClient for AI features and extract-gamedata dev command)
# SEC: pinned CLI version (A08). Its postinstall (install.cjs) is the only other allowed script, run below.
RUN [ "$(id -u)" -ne 0 ] \
    && npm install -g --prefix /home/cli/prefix --ignore-scripts --userconfig=/dev/null @anthropic-ai/claude-code@2.1.311
# install.cjs copies the native binary over the placeholder; the size and version checks catch a stub or a wrong binary.
RUN --network=none [ "$(id -u)" -ne 0 ] \
    && cd /home/cli/prefix/lib/node_modules/@anthropic-ai/claude-code \
    && node install.cjs \
    && [ "$(stat -c %s bin/claude.exe)" -gt 1000000 ] \
    && ./bin/claude.exe --version | grep -qx '2.1.311 (Claude Code)' \
    && chmod -R u-s,g-s,go-w /home/cli/prefix/lib/node_modules/@anthropic-ai/claude-code

FROM node:22.23.5-alpine

WORKDIR /app

# Create app user early so COPY --chown works below.
# node_modules stays root-owned; appuser only needs read access to it.
RUN addgroup --system appgroup && adduser --system --ingroup appgroup --home /home/appuser appuser

COPY package*.json ./
# libstdc++: better_sqlite3.node links it. No build toolchain in this stage (#439: it lives only in `deps`).
RUN apk add --no-cache libstdc++ qpdf util-linux-misc

# COPY --from keeps the source uid/gid, so every build-stage COPY sets root ownership (#439).
COPY --from=deps --chown=0:0 /build/node_modules ./node_modules

# Install uv (Python package manager — required for Docling MCP via uvx)
# SEC: Copy verified binary from official ghcr.io image instead of curl|sh (A08 supply chain mitigation)
# Pin to a specific version tag; update deliberately when upgrading uv.
COPY --from=ghcr.io/astral-sh/uv:0.6.3 /uv /uvx /usr/local/bin/

COPY --from=cli --chown=0:0 /home/cli/prefix/lib/node_modules/@anthropic-ai/claude-code /usr/local/lib/node_modules/@anthropic-ai/claude-code
# Modes survive COPY; the build stages strip them, this proves it (#439). No chmod here: it would copy the trees into a new layer.
RUN out="$(find /app/node_modules /usr/local/lib/node_modules/@anthropic-ai/claude-code \( ! -user root -o \( ! -type l -perm /6022 \) \) -print)" && [ -z "$out" ]
# SEC: build gate on the CLI binary (x64-musl, 2.1.311). A pin bump updates the version, this hash and src/main/dockerfile.test.ts together.
RUN echo "cd40dd327145ee47aa0deacd571801c1d782388f709d71242eee6b91de8ed11f  /usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe" | sha256sum -c - \
    && ln -s ../lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe /usr/local/bin/claude

# App files: owned by appuser so the process can read them without privilege.
# src/shared/ and dist/ are read-only at runtime; node_modules (root-owned) is also read-only.
COPY --chown=appuser:appgroup dist/ ./dist/
COPY --chown=appuser:appgroup src/shared/ ./src/shared/
COPY --chown=appuser:appgroup .mcp.json ./
COPY --chown=appuser:appgroup .claude/agents/ ./.claude/agents/

# Create only the directories the app writes to at runtime; leave node_modules root-owned.
# Write paths: data/ (SQLite, campaigns, sourcebook-md cache, expansions), pdfs/, temp-uploads/, .uv-cache/
RUN mkdir -p /app/data /app/pdfs /app/temp-uploads /app/.uv-cache \
    && chown appuser:appgroup /app/data /app/pdfs /app/temp-uploads /app/.uv-cache

# Embedding model managed by TEI sidecar service (see docker-compose.yml tei-embed)

USER appuser

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

# #273 (appendix §A.1): the main old space is bounded; the parent budget, slots and caps are sized against 1024 MiB.
CMD ["node", "--max-old-space-size=1024", "dist/main/server.js"]

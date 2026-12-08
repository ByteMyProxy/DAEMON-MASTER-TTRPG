# syntax=docker/dockerfile:1
FROM node:22-alpine

WORKDIR /app

# Create app user early so COPY --chown works below.
# npm ci still runs as root (required for node-gyp native module compilation).
# node_modules stays root-owned; appuser only needs read access to it.
RUN addgroup --system appgroup && adduser --system --ingroup appgroup --home /home/appuser appuser

COPY package*.json ./
# Build tools required by better-sqlite3 (native module, compiled via node-gyp).
# ML deps (torch, OpenCV) moved to dedicated docling-serve sidecar (see docker-compose.yml).
# --virtual groups build tools for clean removal; libstdc++ re-added explicitly because `apk del g++`
# would otherwise remove it as a transitive dep, breaking better-sqlite3.node at runtime.
RUN apk add --no-cache --virtual .build-deps python3 make g++ \
    && npm ci --omit=dev \
    && apk del .build-deps \
    && apk add --no-cache libstdc++ qpdf util-linux-misc

# Install uv (Python package manager — required for Docling MCP via uvx)
# SEC: Copy verified binary from official ghcr.io image instead of curl|sh (A08 supply chain mitigation)
# Pin to a specific version tag; update deliberately when upgrading uv.
COPY --from=ghcr.io/astral-sh/uv:0.6.3 /uv /uvx /usr/local/bin/

# Install claude CLI (primary LLM provider — used by LLMClient for AI features and extract-gamedata dev command)
# SEC: Pin to a specific version to avoid unexpected updates (A08 supply chain mitigation)
RUN npm install -g @anthropic-ai/claude-code@2.1.311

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

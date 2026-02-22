# syntax=docker/dockerfile:1
# Debian (not Alpine) required: Docling's ML dependencies (torch, docling-ibm-models) have no
# musl/Alpine wheels. Tracked for removal in issue #84 (dedicated Docling sidecar container).
FROM node:22-slim

WORKDIR /app

COPY package*.json ./
# Build tools required by better-sqlite3 (native module compiled via node-gyp)
# Runtime libs required by docling-ibm-models → OpenCV (cv2): libxcb1, libgl1, libglib2.0-0
# Tracked for removal in issue #84 (dedicated Docling sidecar removes need for cv2 in this image)
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ libxcb1 libgl1 libglib2.0-0 && rm -rf /var/lib/apt/lists/*
RUN npm ci --omit=dev
RUN apt-get purge -y make g++ && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

# Install uv (Python package manager — required for Docling MCP via uvx)
# SEC: Copy verified binary from official ghcr.io image instead of curl|sh (A08 supply chain mitigation)
# Pin to a specific version tag; update deliberately when upgrading uv.
COPY --from=ghcr.io/astral-sh/uv:0.6.3 /uv /uvx /usr/local/bin/

# Install claude CLI (AI assistant — used by ClaudeDoclingConverter for PDF conversion)
# SEC: Pin to a specific version to avoid unexpected updates (A08 supply chain mitigation)
RUN npm install -g @anthropic-ai/claude-code@2.1.50

COPY dist/ ./dist/
COPY src/shared/ ./src/shared/
COPY .mcp.json ./

RUN mkdir -p /app/data /app/pdfs /app/temp-uploads /app/.uv-cache

RUN addgroup --system appgroup && adduser --system --ingroup appgroup --home /home/appuser appuser
RUN chown -R appuser:appgroup /app

# Embedding model managed by Ollama sidecar service (see docker-compose.yml)

USER appuser

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

CMD ["node", "dist/main/server.js"]

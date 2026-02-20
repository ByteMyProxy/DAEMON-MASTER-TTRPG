# syntax=docker/dockerfile:1
FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
# Build tools required by better-sqlite3 (native module compiled via node-gyp)
RUN apk add --no-cache python3 make g++
RUN npm ci --omit=dev
RUN apk del make g++

# Install uv (Python package manager — required for Docling MCP via uvx)
# SEC: Copy verified binary from official ghcr.io image instead of curl|sh (A08 supply chain mitigation)
# Pin to a specific version tag; update deliberately when upgrading uv.
COPY --from=ghcr.io/astral-sh/uv:0.6.3 /uv /uvx /usr/local/bin/

# Install claude CLI (AI assistant — used by ClaudeDoclingConverter for PDF conversion)
# SEC: Pin to a specific version to avoid unexpected updates (A08 supply chain mitigation)
RUN npm install -g @anthropic-ai/claude-code@1.2.3

COPY dist/ ./dist/
COPY src/shared/ ./src/shared/

RUN mkdir -p /app/data /app/pdfs /app/temp-uploads /app/.uv-cache

RUN addgroup -S appgroup && adduser -S appuser -G appgroup
RUN chown -R appuser:appgroup /app

# Embedding model managed by Ollama sidecar service (see docker-compose.yml)

USER appuser

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

CMD ["node", "dist/main/server.js"]

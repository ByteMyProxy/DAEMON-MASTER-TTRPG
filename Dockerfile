# syntax=docker/dockerfile:1
FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY dist/ ./dist/
COPY src/shared/ ./src/shared/

RUN mkdir -p /app/data /app/pdfs /app/temp-uploads /app/.cache/transformers

RUN addgroup -S appgroup && adduser -S appuser -G appgroup
RUN chown -R appuser:appgroup /app

# Store the embedding model under /app so it is owned by appuser and baked into the image
ENV XENOVA_TRANSFORMERS_CACHE=/app/.cache/transformers

USER appuser

# Pre-download the embedding model at build time.
# This eliminates a runtime network dependency and removes the MITM window.
# The revision pin ensures we get the exact supply-chain-verified weights.
RUN node --input-type=module - <<'EOF'
import { TransformersEmbeddingFunction } from 'chromadb';
const ef = new TransformersEmbeddingFunction({
  model: 'mixedbread-ai/mxbai-embed-large-v1',
  revision: 'b33106f585b9ce46904ad7443a3b52b7a63e231c',
});
await ef.generate(['warmup']);
EOF

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

CMD ["node", "dist/main/server.js"]

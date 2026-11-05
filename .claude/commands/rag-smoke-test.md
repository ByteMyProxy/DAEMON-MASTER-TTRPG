# RAG Smoke Test

Validate the RAG pipeline end-to-end: upload → vectorize → search.

## Prerequisites

- `npm run dev` running (Express on port 3001)
- ChromaDB accessible (see docker-compose.override.yml)
- Verify ChromaDB reachable: `GET http://localhost:3001/api/rag/health` → `{"healthy":true}`

## API Reference

### 1. Upload a document

Global-scope writes (upload, vectorize, delete) need the import token when `ADMIN_TOKEN` is set; campaign-scope calls need no header.

```bash
TOKEN=$(docker compose exec daemon-master printenv ADMIN_TOKEN | tr -d '\r\n')

# PDF
curl -X POST http://localhost:3001/api/rag/upload \
  -F "document=@/path/to/file.pdf" \
  -F "scope=campaign" \
  -F "campaign_id=<uuid>"

# Markdown (global)
curl -X POST http://localhost:3001/api/rag/upload \
  -H "Authorization: Bearer $TOKEN" \
  -F "document=@/path/to/file.md" \
  -F "scope=global" \
  -F "source_name=<slug>"
```

**Field names (critical):**
- Multipart field: `document` (NOT `file`)
- Endpoint: `/api/rag/upload` (NOT `/api/rag/documents`)

### 2. Trigger vectorization

```bash
curl -X POST http://localhost:3001/api/rag/documents/<doc-id>/vectorize \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json"
```

### 3. Poll status

```bash
curl http://localhost:3001/api/rag/documents/<doc-id>
# Watch for: "status": "ready" (success) or "status": "error"
```

### 4. Search

```bash
# Campaign-scoped
curl -X POST http://localhost:3001/api/rag/search \
  -H "Content-Type: application/json" \
  -d '{"query":"<text>","target":{"scope":"campaign","campaignId":"<uuid>"},"maxResults":5}'

# Global-scoped
curl -X POST http://localhost:3001/api/rag/search \
  -H "Content-Type: application/json" \
  -d '{"query":"<text>","target":{"scope":"global","sourceName":"<slug>"},"maxResults":5}'
```

### 5. List global documents

```bash
curl "http://localhost:3001/api/rag/documents?scope=global"
```

### 6. Delete a document

```bash
curl -X DELETE http://localhost:3001/api/rag/documents/<doc-id> \
  -H "Authorization: Bearer $TOKEN"
```

## Smoke Test Checklist

- [ ] `GET /api/rag/health` → `{"healthy":true}`
- [ ] Upload returns `{"document":{...},"chunk_count":<N>}` with N > 0
- [ ] Vectorize returns `{"vectorized_chunks":<N>,"status":"ready"}`
- [ ] Poll shows `"status":"ready"` and `"error_message":null`
- [ ] Search with a known-good query returns matching chunks in top 5

## Common Pitfalls

| Mistake | Correct |
|---------|---------|
| `POST /api/rag/documents` | `POST /api/rag/upload` |
| `-F "file=@..."` | `-F "document=@..."` |
| `{"sourceName":"x"}` in search | field is `sourceName` (camelCase) in request body |
| Vectorizing before ChromaDB is healthy | Check `/api/rag/health` first |
| Server started before ChromaDB exposed | Restart `npm run dev` after exposing port |

## Dev Environment Setup

```bash
# 1. Start ChromaDB with host port exposed
cp docker-compose.override.yml.example docker-compose.override.yml
docker compose up -d chromadb

# 2. Verify ChromaDB reachable from host
curl http://localhost:8000/api/v2/heartbeat

# 3. Start dev server (AFTER ChromaDB is up)
npm run dev
```

**Critical**: Start `npm run dev` AFTER ChromaDB is accessible. If the server starts
before ChromaDB is reachable, the chromadb client object will have stale connection
state. Restart npm run dev to fix.

# RAG Smoke Test

Validate the RAG pipeline end-to-end: upload → vectorize → search.

## Prerequisites

- `npm run dev` running (Express on port 3001)
- ChromaDB accessible (see docker-compose.override.yml)
- Verify ChromaDB reachable: `GET http://localhost:3001/api/rag/health` → `{"healthy":true}`

## API Reference

### 1. Upload a document

Global-scope writes (upload, vectorize) need the import token when `ADMIN_TOKEN` is set; campaign-scope calls need no header. Global documents are deleted through the Sourcebooks route (section 6).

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

Campaign-scope document (no header needed):

```bash
curl -X DELETE http://localhost:3001/api/rag/documents/<doc-id>
```

Global-scope document: `DELETE /api/rag/documents/<id>` answers 409 for a global row (#366); use the Sourcebooks route.
It removes everything stored under that `source_name` (expansion JSON, staging, corrections), so smoke-test with a
throwaway slug, never a real book's name.

```bash
curl -X DELETE http://localhost:3001/api/sourcebooks/<doc-id> \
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
| `"limit"` or `"maxResults"` in `/api/rag/search` (ignored; default 8 results) | `"max_results"` (1-20) |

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

## Production container (read-only)

Checks against the live container on `localhost:3000` (never the dev server on 3001). Read-only: no uploads, vectorize
or deletes here; those belong to the dev sections above. No token is needed.

```bash
curl -s http://localhost:3000/api/rag/health                     # {"healthy":true}
curl -s "http://localhost:3000/api/rag/documents?scope=global"   # indexed books
curl -s http://localhost:3000/api/rag/search -X POST -H 'Content-Type: application/json' \
  -d '{"query":"Heavy Pistol damage","max_results":5}'
```

`/api/rag/search` reads `max_results` (1-20); `limit` is ignored.

### Book vs catalog hits (#253)

A hit is **book** text when `metadata.document_id` is set (filename `.pdf`/`.md`), and **catalog** (extracted JSON) when
`metadata.origin == "catalog"` (filename `Game data catalog — <category>`, empty `document_id`). Catalog hits are ranked
below book hits of similar relevance (weight 0.8, applied after the reranker). No hit's filename may contain
`Core Rulebook — ` (the pre-#253 catalog label) once the startup sync has finished
(`docker compose logs daemon-master | grep 'syncGameData: weapon-attachments complete'`).

### Smoke probe

Save as a script outside the repo (for example in your scratchpad) and run it with `python3 -I probe.py [base_url] > after.json`.
It sends only `POST /api/rag/search`.

```python
"""Read-only RAG smoke probe: POST /api/rag/search only."""
import json
import sys
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3000"
QUERIES = [
    "What is the damage of a Heavy Pistol?",
    "Kraken Black ICE PER SPD ATK DEF REZ",
    "Broken Arm critical injury effect and quick fix",
    "How many program slots does a standard cyberdeck have?",
    "Kevlar armor stopping power and penalty",
    "Autofire rules for assault rifles",
    "Basic skills list at character creation",
    "Humanity loss from cyberware installation",
    # Catalog-worded query: record whether an origin "catalog" hit appears (a spot-check note, not a failure).
    "Heavy Pistol cost 100eb damage 3d6 ROF 2",
]


def search(q):
    body = json.dumps({"query": q, "max_results": 5}).encode()
    req = urllib.request.Request(BASE + "/api/rag/search", data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def kind(md):
    if md.get("document_id"):
        return "book"
    return "catalog" if md.get("origin") == "catalog" else "other"


out = []
for q in QUERIES:
    try:
        res = search(q)
    except Exception as e:  # probe: report and continue
        out.append({"query": q, "error": type(e).__name__})
        continue
    rows = []
    for h in res.get("chunks", [])[:5]:
        md = h.get("metadata", {})
        sc = h.get("score")
        rows.append({"kind": kind(md), "file": md.get("filename"), "page": md.get("page_start"),
                     "score": round(sc, 3) if isinstance(sc, (int, float)) else sc})
    out.append({
        "query": q,
        "top5": rows,
        "book_hits": sum(1 for r in rows if r["kind"] == "book"),
        "catalog_hits": sum(1 for r in rows if r["kind"] == "catalog"),
        "old_label_hits": sum(1 for r in rows if "Core Rulebook — " in (r["file"] or "")),
    })
print(json.dumps(out, indent=1))
```

Comparing a run with a baseline (same queries), per query:
- the top-1 `file` is unchanged from the baseline, or is a book hit;
- `book_hits` does not drop;
- `old_label_hits` is 0.

A regression on either of the first two parks the change. For the catalog-worded query, record whether a
`catalog` hit appears; none is a spot-check note, not a failure.

### Collection label check (inside the container)

Reads five catalog chunks straight from ChromaDB: every `filename` starts with `Game data catalog — ` and none contains
`Core Rulebook — `.

```bash
docker compose exec -T daemon-master node --input-type=module -e "
import { ChromaClient } from 'chromadb';
const u = new URL(process.env.CHROMADB_URL);
const headers = process.env.CHROMADB_TOKEN ? { Authorization: 'Bearer ' + process.env.CHROMADB_TOKEN } : undefined;
const ssl = u.protocol === 'https:';
const client = new ChromaClient({ host: u.hostname, port: u.port ? Number(u.port) : (ssl ? 443 : 80), ssl, headers });
const col = await client.getCollection({ name: 'global_gamedata_chunks' });
const r = await col.get({ where: { data_type: 'gamedata' }, limit: 5, include: ['metadatas'] });
console.log(r.metadatas.map(m => m.filename));
"
```

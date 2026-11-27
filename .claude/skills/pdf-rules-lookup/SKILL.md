---
name: pdf-rules-lookup
description: Look up Cyberpunk Red rules, tables and game data in the indexed sourcebook PDFs via the RAG API before answering or implementing anything rules-related. Use whenever the conversation involves game rules, mechanics, stats, skills, combat, damage, armor, cyberware, netrunning, Improvement Points, character creation, or checking code/data against the PDF ("per the rulebook", "what does the PDF say", "verify against the PDF", "RTG", "Core Rulebook", page numbers).
---

# PDF rules lookup (RAG first)

The sourcebook PDFs are the authority for every game rule in this project. Do not answer from memory and do not trust the repo's JSON catalogs over the PDF. Query the RAG index first, quote what it returns, and say which source and page it came from.

## 1. Query RAG

The production container serves the API at `localhost:3000` (never `localhost:3001`, the dev server). No token is needed for search.

```bash
q() { curl -s http://localhost:3000/api/rag/search -X POST -H 'Content-Type: application/json' \
  -d "{\"query\": \"$1\", \"max_results\": ${2:-6}}" | python3 -I -c '
import json, sys
for c in json.load(sys.stdin).get("chunks", []):
    m = c["metadata"]
    origin = " origin=%s" % m["origin"] if m.get("origin") else ""
    print("--- [%.3f] %s p%s chunk %s%s ---" % (c["score"], m.get("filename"), m.get("page_start"), m.get("chunk_index"), origin))
    print(c["content"][:900])
'; }
q "critical injury table body roll quick fix treatment"
```

Query tips:
- Use the game's own words (table headings, skill and item names). Run several short queries instead of one long one.
- Check where a hit comes from. Hits with a `document_id` (filename `.pdf` or `.md`) are book text and authoritative. Hits with `origin: "catalog"` (filename `Game data catalog — <category>`) are the extracted JSON catalog and may contain extraction errors; when they conflict, the book wins. Search ranks catalog hits below book hits of similar relevance.
- A hit can be truncated (long tables). Fetch the neighbouring chunk or read the staged markdown (step 2).

## 2. Read the full text when a chunk is cut off

The Docling markdown of the Core Rulebook is staged in the container:

```bash
cd /home/bytemyproxy/dev/Daemon-Master && docker compose exec -T daemon-master sh -c \
  "grep -n -i 'keyword' /app/data/expansions/staging/cyberpunk-red.md | cut -c1-240 | head -30"
docker compose exec -T daemon-master sh -c "sed -n '7400,7410p' /app/data/expansions/staging/cyberpunk-red.md"
```

Use `grep -n` first, then `sed -n 'A,Bp'` around the hit. Other sourcebooks are in the same `staging/` folder.

## 3. Known gaps (do not guess)

- **Recovered blocks:** tables, stat blocks and legends that Docling saw only as pictures are rebuilt from the PDF text layer at import. Each such block starts with a visible label line beginning `[Recovered `, which names the kind of block, its PDF page and a confidence level, for example `[Recovered table, PDF p.412, high confidence]`. **High** and **medium** blocks are rebuilt tables; treat their cells as PDF text but say they were recovered. A **low** block is the region's lines in reading order, not a table: column alignment is lost, so check the printed page before you rely on which value belongs to which row or column, and mark the claim as not verified until then.
- A table that is still missing from RAG (not recovered, or truly an image) stays a gap: say so plainly and ask the user to read the printed page. Do not infer values and present them as verified.
- Page numbers from RAG are PDF pages, which can differ from the printed page numbers in the book. Recovered books also carry `pdf_page_start`/`pdf_page_end` in the chunk metadata (absolute PDF pages); prefer them over `page_start` when present. Cite both PDF and printed page when you know them.
- Headings and spacing are OCR-shaped ("boDy", "increased by 1 ."). Quote the rule, but clean up spacing when you write data or tests.

## 4. How to report

- Quote the rule briefly and name the source (file, page). Mark each claim as **verified in the PDF text**, **verified from a user-supplied page image**, or **inferred / not verifiable**.
- When code or data disagrees with the PDF, say so explicitly and propose the change that makes the code match the PDF.
- If RAG and the staged markdown disagree, report both and ask the user to check the printed page.

## 5. Rules of the road

- Never commit RTG prose or whole tables. Test fixtures use synthetic data or minimal excerpts; data files follow the plan for the issue.
- Never hit the dev server (`:3001`). If the container is down, tell the user and run `docker compose up -d` only if they ask.
- Search is read-only. Do not upload, vectorize or delete documents from this skill (those need the admin token and belong to `/rag-smoke-test`).

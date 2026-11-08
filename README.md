# DAEMON//MASTER

> AI-driven Game Master for solo Cyberpunk Red players

A self-hosted, privacy-first companion for running single-player Cyberpunk Red campaigns. DAEMON//MASTER uses Claude as your Game Master. It narrates the story, answers rules questions from your own sourcebooks, and tracks the mechanical state of your campaign so you can focus on playing. All campaign data stays on your machine.

## Features

**Play**
- **AI Game Master**: streaming, in-character chat with a configurable campaign tone. Each reply is grounded in retrieved sourcebook rules, world state, session history, and the NPCs in play.
- **Narrative pacing**: session beat charts (hook, development, cliffhanger, climax, resolution) generated with each mission and used for GM guidance.
- **Missions**: AI-generated datasteal, extraction, and sabotage missions with objectives, NPCs, complications, and rewards.
- **Characters**: a guided creation wizard (62 stat points, 86 skill points, 2550eb equipment and 800eb fashion budgets), a standalone character library, and campaign-bound characters.
- **Combat**: initiative, damage, armor ablation, and critical injuries.
- **Netrunning**: AI-generated NET architectures, floor navigation, ICE combat, program rezzing, brain damage, and dive logs.
- **NPCs and intel**: persistent NPCs with relationships, interaction history, and collected intel, injected into GM context when relevant.
- **Reputation and consequences**: reputation with faction modifiers, corporate heat with decay, and condition-based narrative consequences.
- **Inventory and Night Market**: purchase and resale pricing, plus Night Market availability rolls.
- **Improvement Points**: IP awarded per session across four playstyles (warrior, socializer, explorer, roleplayer) and spent on skill advancement, with an earned/spent history.
- **Dice tray**, **command palette** (Ctrl/Cmd+K), and a **windowed desktop-style UI** (Session Hub, Chat, Dossier, Combat, Netrunning, and more).

**Knowledge**
- **RAG over your sourcebooks**: import your own PDFs; they are converted, chunked, embedded, and searched with hybrid BM25 and semantic retrieval, cross-encoder reranking, HyDE query expansion, and query decomposition.
- **Game data extraction**: weapons, armor, cyberware, gear, fashion, programs, and vehicles are extracted from imported sourcebooks into catalogs, with a Sourcebook Audit page for reviewing and correcting results.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 18, Vite, Tailwind CSS v4, shadcn/ui, Zustand |
| Backend | Node.js 22, Express, TypeScript (ESM) |
| Database | SQLite (better-sqlite3, WAL mode, auto-migrating schema) |
| LLM | Claude CLI (primary, used in Docker). Anthropic SDK and OpenRouter as fallbacks |
| Vector DB | ChromaDB |
| Embeddings and reranking | Hugging Face Text Embeddings Inference (TEI): `mxbai-embed-large-v1` and `bge-reranker-v2-m3` |
| PDF conversion | Docling (docling-serve sidecar) |
| Deployment | Docker Compose |

## Architecture

```
┌────────────────────── Docker Compose (internal network) ──────────────────────┐
│                                                                               │
│  daemon-master  ── Express API + built React UI (127.0.0.1:3000)              │
│     │  ├── SQLite (data volume)                                               │
│     │  ├── Claude CLI subprocess ──► Anthropic (OAuth session in a volume)    │
│     │  ├── chromadb       vector store                                        │
│     │  ├── tei-embed      embeddings (GPU)                                    │
│     │  ├── tei-rerank     cross-encoder reranking (GPU)                       │
│     │  └── docling        PDF → markdown conversion (GPU)                     │
└───────────────────────────────────────────────────────────────────────────────┘
```

Only the app is published to the host, and only on `127.0.0.1`. The supporting services are reachable solely on the internal network.

## Project Structure

```
daemon-master/
├── src/
│   ├── main/                  # Express backend
│   │   ├── server.ts          # Service wiring, middleware, routes
│   │   ├── routes/            # REST endpoints under /api
│   │   ├── services/          # Domain services
│   │   │   ├── llm/           #   LLM client (Claude CLI / Anthropic / OpenRouter)
│   │   │   ├── rag/           #   Embedding, vector search, rerank, HyDE, decomposition
│   │   │   ├── pdf/           #   PDF conversion (Docling and fallbacks)
│   │   │   ├── database/      #   SQLite and migrations
│   │   │   ├── chat/ combat/ npc/ intel/ netrunning/ missions/
│   │   │   ├── reputation/ consequences/ inventory/ campaign/ character/ …
│   │   │   └── GameDataExtractor.ts, GameDataService.ts, IpService.ts, …
│   │   ├── middleware/        # Auth and rate limiting
│   │   └── utils/
│   ├── renderer/              # React SPA
│   │   ├── components/        # UI (layout, character, netrunning, npc, market, …)
│   │   ├── pages/             # Window content pages
│   │   ├── state/             # Zustand stores
│   │   └── lib/               # API client and helpers
│   └── shared/                # Types, schemas, dice, game data catalogs (both layers)
├── .claude/agents/            # GM persona and specialist agent prompts (shipped in the image)
├── .omc/                      # Project docs, research, plans, and workflow state
├── scripts/                   # setup.sh and worktree helpers
├── Taskfile.yml               # Task shortcuts
├── docker-compose.yml
└── Dockerfile
```

## Getting Started

### Prerequisites

- Docker with Docker Compose v2
- NVIDIA GPU with the NVIDIA Container Toolkit. TEI and Docling run on the GPU. The compose file targets Blackwell (RTX 50-series) TEI images; see the comments in `docker-compose.yml` for the right tag for other GPUs. Driver 570+ is required for the CUDA 12.9 images.
- A Claude account for the Claude CLI (`claude login`), or an Anthropic or OpenRouter API key
- Node.js 22 for local development (native modules are built for Node 22)
- Your own legally obtained Cyberpunk Red sourcebook PDFs

### Deploy with Docker

```bash
# 1. Generate .env with required secrets (idempotent, safe to re-run)
./scripts/setup.sh

# 2. Set VITE_ADMIN_TOKEN in .env to the same value as ADMIN_TOKEN.
#    It is baked into the UI bundle at build time.

# 3. Build the UI, then the images. The Dockerfile copies the local dist/ folder,
#    so skipping the build bakes a stale UI into the image.
npm install
npm run build && docker compose up -d --build

# 4. Authenticate the Claude CLI inside the container (once; persisted in a volume)
docker exec -it daemon-master-daemon-master-1 claude login

# 5. Open http://localhost:3000
```

First start downloads the embedding and reranking models, so allow a few minutes for the services to become healthy.

### Import sourcebooks

Use the Sourcebooks window in the UI, or the API:

```bash
TOKEN=$(docker compose exec daemon-master printenv ADMIN_TOKEN | tr -d '\r\n')
curl -X POST http://localhost:3000/api/sourcebooks/import \
  -H "Authorization: Bearer $TOKEN" \
  -F "source_name=cyberpunk-red" \
  -F "file=@pdfs/my-core-rulebook.pdf"

# Check progress
curl http://localhost:3000/api/sourcebooks/<id>/status
```

Importing converts the PDF, indexes it for search, and extracts game data. See [Extraction setup](.claude/docs/extraction-setup.md) for details.

### Local development

```bash
source ~/.nvm/nvm.sh && nvm use 22   # required for better-sqlite3

npm install
npm run dev          # Vite on :3000 (proxies /api) + Express on :3001, hot reload
```

You will still need ChromaDB, TEI, and Docling reachable (for example by running those services from `docker-compose.yml`) for RAG and import features.

```bash
npm test -- --run    # Vitest, single run
npm run typecheck    # Backend and renderer tsconfigs, both must pass
npm run build        # tsc + vite build
```

[Taskfile.yml](Taskfile.yml) wraps these along with Docker and log shortcuts (`task --list`).

## Configuration

Copy `.env.example` to `.env` (or run `./scripts/setup.sh`). Key variables:

| Variable | Purpose |
|---|---|
| `CHROMADB_TOKEN` | ChromaDB auth token (generated by setup.sh) |
| `ADMIN_TOKEN` | Protects `/api/admin/*`, sourcebook import/delete/enable/re-index, and global-scope `/api/rag` writes (upload, vectorize, delete, extract-entities, entity delete). Generated by setup.sh |
| `VITE_ADMIN_TOKEN` | Must match `ADMIN_TOKEN`; visible in the browser bundle, so keep the app on localhost |
| `CLAUDE_API_KEY`, `OPENROUTER_API_KEY` | Fallback LLM providers when the Claude CLI is unavailable |
| `ALLOWED_ORIGINS` | Browser origins allowed to call the API cross-origin (CORS) and to write; entries are normalised to scheme://host[:port] (path, query, userinfo, `*`, `null` are ignored with a startup warning). Their hostnames are also accepted as `Host`. Compose default: `http://localhost:${PORT}` |
| `ALLOWED_HOSTS` | Optional extra hostnames accepted in the `Host` header. localhost, 127.0.0.1 and [::1] are always accepted; any other Host gets 403 |
| `RERANKER_*`, `TEI_*` | Reranking and embedding tuning |
| `CLI_GAME_DATA_TIMEOUT_MS` | Timeout for game data extraction calls |

The server rejects requests from other sites and DNS-rebinding attacks (403): the `Host` header must be an allowed
hostname, `/api` requests marked cross-site by the browser (`Sec-Fetch-Site`) are refused, and every request other
than GET/HEAD/OPTIONS must come from the page's own origin or an `ALLOWED_ORIGINS` origin. Clients that send no
`Origin` or `Sec-Fetch-Site` header (curl, scripts, the healthcheck) are not affected. Accessing the app by anything
other than localhost needs configuration, depending on the deployment shape:

1. Direct LAN/Tailscale access by name or IP over plain HTTP (requires publishing the port beyond 127.0.0.1):
   `ALLOWED_HOSTS=<name>` alone (or `ALLOWED_ORIGINS=http://<name>:<port>`).
2. A reverse proxy that preserves `Host` (e.g. `tailscale serve`, nginx `proxy_set_header Host $host`):
   `ALLOWED_ORIGINS=<public origin>` alone.
3. A proxy that rewrites `Host` to the upstream name (nginx default `proxy_pass http://daemon-master:3000`): both
   `ALLOWED_HOSTS=<upstream name>` and `ALLOWED_ORIGINS=<public origin>`.

An `https://` public origin served by a TLS-terminating proxy must always be listed in `ALLOWED_ORIGINS`: the app sees
plain HTTP and ignores `X-Forwarded-Proto` (and `X-Forwarded-Host`/`Forwarded`). Rejections are logged as
`[origin-guard] rejected: ...` (at most one line per reason per minute, no header values).

`ALLOWED_ORIGINS` normalisation also applies to CORS: spellings such as `https://gm.example/`, `HTTP://LOCALHOST:3000`
or `https://gm.example:443` now match their origin (they never matched before), and a literal `null` entry no longer
matches `Origin: null`.

## Troubleshooting

### Containers fail to start after a crash or force-stop

If a GPU container exited uncleanly (OOM kill, SIGKILL, power loss), the NVIDIA runtime may hold a stale lock:

```bash
nvidia-smi                                  # look for processes holding the GPU
docker compose down --remove-orphans        # scoped to this project
docker compose up -d --build
```

If that does not resolve it, reload the NVIDIA kernel module (requires sudo):

```bash
sudo rmmod nvidia_drm nvidia_modeset nvidia && sudo modprobe nvidia
docker compose up -d --build
```

### Containers have no internet after a reboot or Docker restart

A kernel update or Docker daemon restart can flush the iptables FORWARD rules, so the app cannot reach the Anthropic API:

```bash
sudo systemctl restart docker && docker compose up -d
```

### The GM stops responding or the Claude session expired

The Claude OAuth session lives in the `claude-config` volume. To reset it:

```bash
docker exec daemon-master-daemon-master-1 rm -f /home/appuser/.claude/.claude.json
docker exec -it daemon-master-daemon-master-1 claude login
```

### ChromaDB stuck in "starting"

ChromaDB needs about 30 seconds on a cold start. If it stays unhealthy after 2 minutes:

```bash
docker compose logs chromadb          # look for auth errors (empty CHROMADB_TOKEN)
./scripts/setup.sh                     # regenerates missing tokens
docker compose down && docker compose up -d --build
```

### "Module did not self-register" on `npm run dev`

Wrong Node version. Run `source ~/.nvm/nvm.sh && nvm use 22`.

## Status and What's Next

The core play loop is implemented: GM chat with RAG, characters, combat, netrunning, missions and beat charts, NPCs, reputation, inventory and market, and IP. Work in progress and planned, tracked on [GitHub](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues):

- **GM chat retrieval**: a model-driven `rag_search` tool for the Claude CLI ([#247](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/247)), with the experiment in [#245](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/245) and a tool-surface security audit in [#246](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/246)
- **RAG accuracy**: pipeline improvements for rule retrieval ([#67](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/67)), Docling retry and circuit breaker ([#89](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/89))
- **Inventory, cyberware and market UX** overhaul ([#196](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/196))
- **Night Market**: timed events ([#121](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/121)) and barter flow ([#122](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/122))
- **Frontend suite**: mission board, world knowledge panel, agent dashboard ([#16](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/16), [#117](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/117))
- **Maps**: ingestion from sourcebooks and data packs ([#50](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/50))

## Contributing and Project Docs

Feature-by-feature documentation lives in [.omc/00_docs/](.omc/00_docs/). [CLAUDE.md](CLAUDE.md) describes the architecture, conventions, and workflow used when developing with Claude Code.

## License

Released under the [Apache License 2.0](LICENSE). Redistributions and derivative works, including hosted services, must retain the [NOTICE](NOTICE) file and credit the original project.

DAEMON//MASTER is unofficial content provided under the Homebrew Content Policy of R. Talsorian Games and is not approved or endorsed by R. Talsorian Games. It references materials that are the property of R. Talsorian Games and its licensees. This project does not distribute RTG sourcebooks; bring your own PDFs. If you build on it, you are responsible for following the [Homebrew Content Policy](https://rtalsoriangames.com/homebrew-content-policy/), which among other things requires that homebrew content be free.

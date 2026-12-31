# DAEMON//MASTER

> AI-driven Game Master for solo Cyberpunk Red players

A self-hosted, privacy-first companion for running single-player Cyberpunk Red campaigns. DAEMON//MASTER uses Claude as your Game Master. It narrates the story, answers rules questions from your own sourcebooks, and tracks the mechanical state of your campaign so you can focus on playing. Campaign data and the item catalogs extracted from your PDFs are stored on your machine. PDF conversion (Docling, in the Docker setup), embeddings and the search index run locally. Anything that uses AI sends text to the LLM provider (the Claude CLI, your Anthropic account): sourcebook text during import (chunk tagging, game-data extraction, table recovery) and your queries, campaign text and sourcebook excerpts during play (GM chat, rules search, missions, NPCs, netrunning, session titles) and when you use the Sourcebook Audit tools.

## Features

**Play**
- **AI Game Master**: streaming, in-character chat with a configurable campaign tone and your own lines and veils (subjects that never come up, or are never described). Each reply is grounded in retrieved sourcebook rules, world state, session history, and the NPCs in play.
- **Narrative pacing**: a Session Planner window with the beat chart of the running session (hook, development, cliffhanger, climax, resolution). Have one written for the length you want to play or write it yourself, edit it, and move through it. The Game Master reads the chart and moves on to the next beat when the story does.
- **Mission Board**: ask for a datasteal, extraction or sabotage gig, take it or turn it down, follow what you know of its objectives and people, and settle it for its pay. The GM knows the rest of the job and brings it out in the story.
- **Characters**: a guided creation wizard with the three creation methods of the rulebook (Streetrat and Edgerunner roll the STATs on your role's template, use its skill list and get its starting kit plus 500eb, the Complete Package buys everything: 62 stat points for a starting character or the points of another rank you pick, 86 skill points, 2550eb equipment and 800eb fashion budgets, and an optional patron who pays for cyberware in return for service), a standalone character library, and campaign-bound characters. Character creation and sheets unlock once your Core Rulebook is imported.
- **Combat**: initiative, damage, armor ablation, and critical injuries. Unlocks once your Core Rulebook is imported.
- **Consequences**: what your character does can catch up with them. The Game Master plans it for a day in the game or for when the corporate heat gets high enough, the app keeps track, and you find out when it happens.
- **Street encounters**: say where the character is and how dangerous the place is, then roll on your rulebook's table for the time of day with the dice in view. When it comes to a fight, the opponents your book gives numbers for join the board. Unlocks once your Core Rulebook is imported.
- **Netrunning**: AI-generated NET architectures, floor navigation, ICE combat, program rezzing, brain damage, and dive logs. Unlocks once your Core Rulebook is imported.
- **NPCs and intel**: persistent NPCs, written by hand, by the AI or from a stat block of your book, with relationships, interaction history, and collected intel, injected into GM context when relevant.
- **Reputation**: a Reputation for your deeds, faction modifiers, and corporate heat with decay.
- **Inventory and Night Market**: purchase pricing, sales to a Fixer (an opposed Trading check or consignment), plus Night Markets with rolled shelves, where the host also takes gear in trade. The market, inventory and cyberdeck tabs of the character sheet unlock once your Core Rulebook is imported.
- **Making a living**: missions pay by how dangerous they are, and a free week can go into a hustle: the server rolls on the table of the character's Role and pays by rank.
- **Services and the hospital**: drinks, rides and hired help at the printed price, offered by the GM or picked on the sheet; a hospital visit is billed by its hardest treatment, and what the money does not cover is due next month.
- **Agent**: your character's phone, one page that leads to contacts, jobs, places, notes and books and searches through them.
- **Improvement Points**: IP awarded per session across four playstyles (warrior, socializer, explorer, roleplayer) and spent on skill advancement, with an earned/spent history.
- **Dice tray**, **command palette** (Ctrl/Cmd+K), and a **windowed desktop-style UI** (Session Hub, Chat, Dossier, Combat, Netrunning, and more) with a character quick view beside every window.

**Knowledge**
- **RAG over your sourcebooks**: import your own PDFs; they are converted, chunked, embedded, and searched with hybrid BM25 and semantic retrieval, cross-encoder reranking, HyDE query expansion, and query decomposition.
- **Maps**: maps in your sourcebooks are found at import and cropped from the PDF. The Maps window lists them by book, shows each with its page and the labels read from it, and lets you search by name or label. When a retrieved passage sits on a map, the GM is told which map.
- **Game data extraction**: weapons, armor, cyberware, gear, fashion, programs, vehicles, skills, critical injuries, ammunition, weapon attachments, lifepath tables, NPC stat blocks, street encounter tables and more are extracted from imported sourcebooks into catalogs, with a Sourcebook Audit page for reviewing and correcting results. The catalogs come only from your own PDFs: no item data ships with the app, so they are empty until you import a sourcebook.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 18, Vite, Tailwind CSS v4, shadcn/ui, Zustand |
| Backend | Node.js 22, Express, TypeScript (ESM) |
| Database | SQLite (better-sqlite3, WAL mode, auto-migrating schema) |
| LLM | Claude CLI (the only provider) |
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
│   │   │   ├── llm/           #   LLM client (Claude CLI)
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
│   └── shared/                # Types, schemas, dice, validators (both layers); no catalog data (generated into data/expansions/ at import)
├── .claude/agents/            # GM persona and specialist agent prompts (shipped in the image)
├── .omc/                      # Local project docs and workflow state (gitignored, not shipped)
├── scripts/                   # setup.sh and worktree helpers
├── docker-compose.yml
└── Dockerfile
```

## Getting Started

### Prerequisites

- Docker with Docker Compose v2
- NVIDIA GPU with the NVIDIA Container Toolkit. TEI and Docling run on the GPU. The compose file targets Blackwell (RTX 50-series) TEI images; see the comments in `docker-compose.yml` for the right tag for other GPUs. Driver 570+ is required for the CUDA 12.9 images.
- A Claude account for the Claude CLI (`claude login`)
- Node.js 22 for local development (native modules are built for Node 22)
- Your own legally obtained Cyberpunk Red sourcebook PDFs

### Deploy with Docker

```bash
# 1. Get the code
git clone https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG.git daemon-master
cd daemon-master

# 2. Generate .env with required secrets (idempotent, safe to re-run)
./scripts/setup.sh

# 3. Set VITE_ADMIN_TOKEN in .env to the same value as ADMIN_TOKEN.
#    It is baked into the UI bundle at build time.

# 4. Build the UI, then the images. The Dockerfile copies the local dist/ folder,
#    so skipping the build bakes a stale UI into the image.
npm install
npm run build && docker compose up -d --build

# 5. Authenticate the Claude CLI inside the container (once; persisted in a volume)
docker compose exec daemon-master claude login

# 6. Open http://localhost:3000
```

First start downloads the embedding and reranking models, so allow a few minutes for the services to become healthy.

### Import sourcebooks

Import your Core Rulebook first. Until it is imported and its game data is extracted, character creation, character sheets (with the market, inventory/gear and cyberdeck tabs), combat and netrunning are locked and point you to the Sourcebooks window; they unlock by themselves once the Core Rulebook data is available. Everything else stays open, including Sourcebooks, settings, dice, campaigns and sessions, GM chat (with a reminder), Missions, World, Reputation, Maps, NPCs, Journal, IP, Adjust EB and Agents.

Use the Sourcebooks window in the UI, or the API. In the upload form, the slug (`source_name`) and display name come from the filename (a known-book hint table is checked first). The form asks you to tick a confirmation box before uploading when the book would replace an imported book with the same slug and a different filename, when the filename contains the Core Rulebook slug but is not an exact match, or when the list of imported books could not be loaded.

```bash
TOKEN=$(docker compose exec daemon-master printenv ADMIN_TOKEN | tr -d '\r\n')
curl -X POST http://localhost:3000/api/sourcebooks/import \
  -H "Authorization: Bearer $TOKEN" \
  -F "source_name=cyberpunk-red" \
  -F "file=@pdfs/my-core-rulebook.pdf"

# Check progress
curl http://localhost:3000/api/sourcebooks/<id>/status
```

`source_name` is the book's slug; `cyberpunk-red` is the Core Rulebook. An API import skips the upload form's confirmation boxes.

Importing converts the PDF, indexes it for search, and extracts game data. See [Extraction setup](.claude/docs/extraction-setup.md) for details.

### Local development

```bash
source ~/.nvm/nvm.sh && nvm use 22   # required for better-sqlite3

npm install
npm run dev          # Vite on :3000 (proxies /api) + Express on :3001, hot reload
```

You will still need ChromaDB, TEI, and Docling reachable (for example by running those services from `docker-compose.yml`) for RAG and import features. Without `DOCLING_URL`, PDF conversion runs through the Claude CLI when it is installed, so the whole book is sent to the LLM provider.

```bash
npm test -- --run    # Vitest, single run
npm run typecheck    # Backend and renderer tsconfigs, both must pass
npm run build        # tsc + vite build
```
## Configuration

Copy `.env.example` to `.env` (or run `./scripts/setup.sh`). Key variables:

| Variable | Purpose |
|---|---|
| `CHROMADB_TOKEN` | ChromaDB auth token (generated by setup.sh) |
| `ADMIN_TOKEN` | Protects `/api/admin/*`, sourcebook import/delete/enable/re-index, and global-scope `/api/rag` writes (upload, vectorize, delete, extract-entities, entity delete). Generated by setup.sh |
| `VITE_ADMIN_TOKEN` | Must match `ADMIN_TOKEN`; visible in the browser bundle, so keep the app on localhost |
| `CLAUDE_API_KEY`, `OPENROUTER_API_KEY` | Not used: the Claude CLI is the only LLM provider. These are unused leftovers; their removal is tracked in [#406](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/406) |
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
docker compose exec daemon-master rm -f /home/appuser/.claude/.claude.json
docker compose exec daemon-master claude login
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

The core play loop is implemented: GM chat with RAG, characters, combat, netrunning, beat charts, missions, street encounters, NPCs, reputation, inventory and market, and IP. Work in progress and planned, tracked on [GitHub](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues):

- **GM chat retrieval**: a model-driven `rag_search` tool for the Claude CLI ([#247](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/247)), with the experiment in [#245](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/245) and a tool-surface security audit in [#246](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/246)
- **RAG accuracy**: pipeline improvements for rule retrieval ([#67](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/67)), Docling retry and circuit breaker ([#89](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/89))
- **Inventory, cyberware and market UX** overhaul ([#196](https://github.com/ByteMyProxy/DAEMON-MASTER-TTRPG/issues/196))

## Contributing and Project Docs

[CLAUDE.md](CLAUDE.md) describes the architecture (including the "Game Data Layer" section on the runtime catalog), conventions, and workflow used when developing with Claude Code.

## License

Released under the [Apache License 2.0](LICENSE). Redistributions and derivative works, including hosted services, must retain the [NOTICE](NOTICE) file and credit the original project.

DAEMON//MASTER is unofficial content provided under the Homebrew Content Policy of R. Talsorian Games and is not approved or endorsed by RTG. This content references materials that are the property of R. Talsorian Games and its licensees. This project does not distribute RTG sourcebooks; bring your own PDFs. No R. Talsorian sourcebooks or item catalogs are included; code and docs cite rule numbers and short rule phrases with page references. Catalogs are extracted from your own PDFs at import and stored locally under `data/`. PDF conversion (Docling, in the Docker setup), embeddings and the search index run locally. Anything that uses AI sends text to the LLM provider (the Claude CLI, your Anthropic account): sourcebook text during import (chunk tagging, game-data extraction, table recovery) and your queries, campaign text and sourcebook excerpts during play (GM chat, rules search, missions, NPCs, netrunning, session titles) and when you use the Sourcebook Audit tools. If you build on it, you are responsible for following the [Homebrew Content Policy](https://rtalsoriangames.com/homebrew-content-policy/), which among other things requires that homebrew content be free.

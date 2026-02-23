# DAEMON//MASTER

> AI-driven Game Master for solo Cyberpunk Red players

An intelligent, self-hosted companion for running single-player Cyberpunk Red campaigns. DAEMON//MASTER uses AI to act as your Game Master, managing rules, narrative, NPCs, and combat for immersive solo TTRPG experiences.

## Features

- **AI Game Master**: Claude-powered narrative generation and rule adjudication
- **RAG-Enhanced Rules**: Vector database integration for accurate rulebook queries
- **Character Management**: Auto-calculated stats, inventory, and progression tracking
- **Combat System**: Initiative tracking, damage workflows, and armor ablation
- **Mission Generator**: AI-generated gigs with contextual details
- **NPC System**: Persistent AI personalities with relationship tracking
- **Self-Hosted**: Docker deployment on your own server (privacy-first)

## Tech Stack

**Frontend**: React + Vite, Tailwind CSS + shadcn/ui, Zustand
**Backend**: Node.js + Express, SQLite, Claude CLI (primary LLM), Anthropic SDK / OpenRouter (fallbacks)
**Vector DB**: Chroma or Qdrant
**Deployment**: Docker + Docker Compose (Unraid optimized)

## Project Structure

```
daemon-master/
├── src/
│   ├── main/              # Node.js backend
│   │   ├── llm/           # LLM client (Claude CLI primary; SDK/OpenRouter fallbacks)
│   │   ├── rag/           # Vector DB, embeddings
│   │   ├── pdf/           # PDF ingestion
│   │   ├── db/            # SQLite operations
│   │   └── rules/         # Game rules engine
│   ├── renderer/          # React frontend
│   │   ├── components/    # UI components
│   │   ├── pages/         # Route pages
│   │   └── state/         # Zustand stores
│   └── shared/            # Types, constants
├── docker-compose.yml
├── Dockerfile
└── package.json
```

## Game Data Extraction

DAEMON//MASTER includes a repeatable pipeline for extracting game data (weapons, armor, cyberware, etc.) from Cyberpunk Red sourcebook PDFs into typed JSON files.

**Quick Start:**
```bash
# Extract weapons from Core Rulebook
/extract-gamedata weapons

# Extract cyberware from Black Chrome supplement
/extract-gamedata cyberware black-chrome
```

**Pipeline Overview:**
1. PDF → Markdown cache (via Docling MCP)
2. AI-driven extraction with validation
3. Human review gate
4. TypeScript-validated JSON output

**Supported Categories:** `weapons`, `armor`, `cyberware`, `skills`, `gear`, `fashion`, `lifepath`

**Documentation:**
- [Command Reference](.claude/commands/extract-gamedata.md) - Full 5-step workflow
- [Setup Guide](.claude/docs/extraction-setup.md) - Prerequisites and first-run walkthrough

**Why This Matters:** Once the dev pipeline consistently produces clean extractions, the same prompts can power player-facing imports at runtime (e.g., "import my homebrew weapon").

## Getting Started

### Prerequisites

- Docker and Docker Compose
- Node.js 22+ (for local development)
- [Ollama](https://ollama.com/download) (for local development)
  - Run once after install: `ollama pull mxbai-embed-large`
  - In Docker: pulled automatically on first startup
- Claude CLI authenticated (`claude login`) — primary LLM provider in Docker
- Claude API key or OpenRouter API key — fallbacks for non-Docker environments

### Development

```bash
npm install
npm run dev          # Vite + Node hot reload
# Access at localhost:3000
```

### Deploy to Unraid/Docker

```bash
# Generate .env with required secrets (idempotent — safe to re-run)
./scripts/setup.sh

# Build and run
docker-compose up -d --build

# Access at http://your-server:3000
```

## Troubleshooting

### Containers fail to start after crash or force-stop

If Ollama exited uncleanly (OOM kill, SIGKILL, power loss), the NVIDIA runtime may
hold a stale lock on the GPU device:

```bash
# Check for zombie processes holding the GPU
nvidia-smi

# Scoped cleanup (removes only this project's containers and networks)
docker-compose down --remove-orphans

# Restart
docker-compose up -d --build
```

If `docker-compose down` doesn't resolve it:
```bash
# Reload the NVIDIA kernel module (requires sudo)
sudo rmmod nvidia_drm nvidia_modeset nvidia && sudo modprobe nvidia
docker-compose up -d --build
```

### ChromaDB stuck in "starting" health check

ChromaDB requires ~30s to initialize on cold starts. If it remains unhealthy after 2 minutes:
```bash
docker logs chromadb   # Check for auth errors (empty CHROMADB_TOKEN)
./scripts/setup.sh     # Regenerates missing tokens
docker-compose down && docker-compose up -d --build
```

## Roadmap

**Phase 1 - Core Loop (MVP)**
- Character sheet management
- Basic oracle system
- Combat tracker
- Simple mission generator

**Phase 2 - AI Enhancement**
- NPC dialogue and personality
- Scene generation
- Rule lookup via RAG
- Session continuity

**Phase 3 - Advanced Features**
- Netrunning visualization
- AI party management
- Campaign arc tracking
- Map generation

See [.omc/01_research/DAEMON-MASTER-Groundwork.md](.omc/01_research/DAEMON-MASTER-Groundwork.md) for full architectural details.

## License

(To be determined)

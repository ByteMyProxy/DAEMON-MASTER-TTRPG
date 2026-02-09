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
**Backend**: Node.js + Express, SQLite, Anthropic SDK, OpenRouter
**Vector DB**: Chroma or Qdrant
**Deployment**: Docker + Docker Compose (Unraid optimized)

## Project Structure

```
daemon-master/
├── src/
│   ├── main/              # Node.js backend
│   │   ├── llm/           # API clients (Claude, OpenRouter)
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

## Getting Started

### Prerequisites

- Docker and Docker Compose
- Node.js 18+ (for local development)
- Claude API key or OpenRouter API key

### Development

```bash
npm install
npm run dev          # Vite + Node hot reload
# Access at localhost:3000
```

### Deploy to Unraid/Docker

```bash
# Copy .env.example to .env and configure API keys
cp .env.example .env

# Build and run
docker-compose up -d --build

# Access at http://your-server:3000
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

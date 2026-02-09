# DAEMON//MASTER - Project Groundwork Document

## Project Overview

**Project Name:** DAEMON//MASTER
- Display name: `DAEMON//MASTER` (with double-slash styling)
- Repository name: `daemon-master`
- Purpose: AI-driven Game Master for solo Cyberpunk Red players

**Core Concept:**
Solo-play TTRPG companion that uses AI to act as GM, managing rules, narrative, NPCs, and combat for single-player Cyberpunk Red campaigns.

---

## Technical Stack Decisions

### Platform & Deployment
**Decision: Web Interface + Docker Self-Hosting**
- Primary deployment: Docker container on user's Unraid server
- Access pattern: Local network via browser
- Development: Standard web stack (user's comfort zone)
- Future: Optional public hosting capability

**Rationale:**
- User runs own Unraid server with networking/Docker proficiency
- Web interface is cross-compatible across devices
- Simpler development than Electron
- No distribution overhead
- Private testing before public release

### Technology Stack

**Frontend:**
- React + Vite
- Tailwind CSS + shadcn/ui components
- Zustand (state management)
- React Router
- React Markdown (for GM responses)

**Backend:**
- Node.js + Express
- better-sqlite3 (SQLite database)
- pdf-parse (PDF text extraction)
- @anthropic-ai/sdk (Claude API)
- openai SDK (OpenRouter compatible)
- Chroma or Qdrant (vector database)

**Infrastructure:**
- Docker + Docker Compose
- Unraid host server
- Volume mounts for data persistence
- Optional reverse proxy integration (Nginx/Traefik)

---

## Architecture Decisions

### LLM Integration
**Decision: User-Configurable Multi-Provider**
- OAuth: Anthropic (Claude), OpenAI, potentially Google (Gemini)
- API Key: OpenRouter, local Ollama, Groq, etc.
- Security: Encrypted credential storage locally
- Local LLM: Optional long-term feature (not priority)

**Priority:** Cloud APIs (Claude/OpenRouter) over local LLM

### Data Management

**Storage Strategy:**
- **Runtime:** SQLite database
- **Export:** JSON files for user portability
- **Location:** Docker persistent volumes

**Database Schema (Conceptual):**
```sql
characters (id, name, role, stats_json, created_at)
sessions (id, character_id, created_at, summary)
scenes (id, session_id, location, npcs_json, map_ascii)
game_state (session_id, inventory_json, conditions_json)
party_members (id, session_id, name, role, is_ai, stats_json)
```

### RAG Implementation

**Hybrid Context Strategy:**
- **RAG for rulebooks:** Vector DB with semantic search
- **Full context for:** Character sheet + active scene state + recent conversation

**Rulebook Ingestion:**
- **PDF:** Primary format (majority of users)
  - Library: pymupdf (PyMuPDF) or pdfplumber
  - OCR fallback: tesseract-ocr for scanned PDFs
  - Chunking: Semantic chunks by section/subsection with metadata
- **Markdown:** Supported for homebrew content
  - Easier parsing and version control

**Vector DB Details:**
- Candidate: Chroma (in-process) or Qdrant (separate container)
- Embedding model: OpenAI's text-embedding-3-small or local alternative
- Chunk metadata: chapter, page number, rule category

---

## Feature Roadmap

### Phase 1 - Core Loop (MVP)
1. **Character Sheet Management**
   - Auto-calculated derived stats
   - Inventory tracking
   - Skills & stats display
   - Humanity/Empathy tracking
   - Export/import capability

2. **Basic Oracle System**
   - AI-powered yes/no questions with context
   - Open-ended question resolution
   - Contextual rule interpretation

3. **Combat Tracker**
   - Initiative management
   - HP/armor tracking
   - Damage application workflow (step-by-step)
   - Armor ablation

4. **Simple Mission Generator**
   - Mission templates using RAG on rulebook
   - AI fills in contextual details
   - Basic gig framework

### Phase 2 - AI Enhancement
1. **NPC System**
   - AI-generated dialogue
   - Personality consistency across sessions
   - NPC stat block generation
   - Relationship tracking

2. **Scene Generation**
   - Atmospheric location descriptions
   - Environmental details
   - Dynamic events/complications

3. **Rule Lookup & Adjudication**
   - RAG-based rule retrieval
   - Contextual rule application
   - Complex interaction resolution

4. **Session Continuity**
   - AI remembers past events
   - Story thread tracking
   - Character development arc management

### Phase 3 - Advanced Features
1. **Netrunning Visualization**
   - ASCII NET architecture maps
   - ICE representation
   - Program/daemon tracking

2. **AI Party Management**
   - AI-controlled party members (Solo, Netrunner, Tech, etc.)
   - Role-specific behaviors
   - Tactical action suggestions
   - Individual inventories/conditions

3. **Campaign Arc Tracking**
   - Long-term narrative threads
   - Faction relationships
   - Consequence tracking

4. **Map Generation**
   - **Default:** Theater of mind (text-based zones)
   - **On request:** Procedural building/dungeon generation
   - ASCII visualization
   - Algorithms: BSP for buildings, cellular automata for organic spaces

5. **Export Compatibility**
   - Export to Cyberpunk Red Companion app format
   - Interoperability with existing tools

---

## Implementation Patterns from Research

### From Cyberpunk Red Companion App
- ✅ Automatic stat derivation (rules engine)
- ✅ Step-by-step damage workflow
- ✅ Character export/import
- ✅ Session state persistence
- ✅ Real-time multiplayer patterns (future consideration)

### From Single Player Mode
- ✅ Oracle mechanics (AI-enhanced)
- ✅ Clock system for time pressure
- ✅ Mission templates with AI detail generation
- ✅ Extensive random tables (AI-generated vs static)

### AI Advantages Over Existing Tools
- **Dynamic oracles:** Nuanced contextual answers vs binary yes/no
- **Narrative continuity:** Cross-session memory and story tracking
- **Natural language:** "I hack the server" → AI handles mechanics
- **Adaptive difficulty:** AI adjusts encounters to player performance
- **Rich descriptions:** Prose generation vs bullet points

---

## Docker Architecture

### Container Structure
```yaml
services:
  daemon-master:
    build: .
    ports:
      - "3000:3000"
    volumes:
      - ./data:/app/data              # SQLite, user data
      - ./pdfs:/app/pdfs              # Uploaded rulebooks
      - ./vector-db:/app/vector-db    # Embeddings
    environment:
      - NODE_ENV=production
      - CLAUDE_API_KEY=${CLAUDE_API_KEY}
      - OPENROUTER_API_KEY=${OPENROUTER_API_KEY}
    restart: unless-stopped

  # Optional: Separate vector DB
  chromadb:
    image: chromadb/chroma:latest
    ports:
      - "8000:8000"
    volumes:
      - ./chroma-data:/chroma/chroma
    restart: unless-stopped
```

### File Structure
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

---

## Development Workflow

**Local Development:**
```bash
npm run dev  # Vite + Node hot reload
# Access at localhost:3000
```

**Deploy to Unraid:**
```bash
# Sync code to Unraid
rsync -avz ./ unraid:/mnt/user/appdata/daemon-master/

# Build and run
ssh unraid "cd /mnt/user/appdata/daemon-master && docker-compose up -d --build"
```

---

## Key Design Principles

1. **User owns their data:** All storage local, exportable
2. **Offline-capable:** Core features work without internet (rules cached)
3. **Rule-accurate:** RAG ensures canon compliance
4. **Narrative-focused:** AI enhances storytelling, not just mechanics
5. **Extensible:** Plugin architecture for homebrew content
6. **Privacy-first:** Encrypted credentials, no telemetry

---

## Next Steps for Implementation

1. **Initialize project structure**
2. **Set up Docker development environment**
3. **Implement LLM provider abstraction layer**
4. **Build PDF ingestion pipeline + RAG system**
5. **Create character sheet data model + UI**
6. **Develop GM response engine (oracle + narrative)**
7. **Implement combat tracker**
8. **Build mission generation system**

---

## Open Questions / Future Considerations

- **Embedding model selection:** Cloud vs local for cost/privacy balance
- **Voice interface:** Text-to-speech for GM narration (Phase 4?)
- **Mobile companion:** Lightweight mobile view for character sheet access
- **Collaborative play:** Multi-player sessions with single GM (Phase 4?)
- **Marketplace:** User-created mission packs/homebrew sharing

---

This document represents all architectural and feature decisions made during planning. Ready for implementation in Claude Code.

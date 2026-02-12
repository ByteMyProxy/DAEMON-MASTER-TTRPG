# DAEMON//MASTER

AI-driven Game Master for solo Cyberpunk Red players.

## Quick Start

```bash
# IMPORTANT: This project requires Node 22 (nvm default is 20)
source ~/.nvm/nvm.sh && nvm use 22

# Development
npm install
npm run dev          # Vite + Node hot reload (localhost:3000)

# Docker deployment
cp .env.example .env  # Configure API keys
docker-compose up -d --build

# Testing
npm test
npm run typecheck    # TypeScript validation
```

**Node version**: Native modules (`better-sqlite3`) are compiled for Node 22 (MODULE_VERSION 127). Always run `source ~/.nvm/nvm.sh && nvm use 22` before any npm commands. Wrong Node version causes "Module did not self-register" errors.

## Structure

- `src/main/` - Node.js backend (Express, SQLite, LLM clients, RAG)
- `src/renderer/` - React frontend (Vite, Tailwind, shadcn/ui, Zustand)
- `src/shared/` - Shared types and constants
- `data/` - SQLite database (Docker volume, gitignored)
- `pdfs/` - Uploaded rulebooks (Docker volume, gitignored)
- `vector-db/` - Embeddings storage (Docker volume, gitignored)

## Workflow

For complex features: `/hl-research` -> `/hl-plan` -> `/hl-review` -> `/hl-implement` -> `/hl-ship`

Or use the orchestrator: `/from-issue <number>` (sequences all phases automatically)

### HumanLayer Workflow vs Plan Mode

**Two separate planning systems exist - DO NOT CONFLATE:**

#### HumanLayer (Preferred for Complex Features)
- **Commands**: `/hl-research` → `/hl-plan` → `/hl-review` → `/hl-implement` → `/hl-ship` (available globally from `~/.claude/commands/`)
- **Locations**: `.omc/01_research/`, `.omc/02_plans/`, `.omc/03_milestones/`
- **Not plan mode** - full tool access, no user approval gates
- Persistent artifacts in .omc/ folder structure
- Research-driven approach with phase-by-phase execution
- Commands are user-level and available in all projects

#### Claude Code Plan Mode
- **Triggered by**: `EnterPlanMode` tool
- **Location**: `~/.claude/plans/`
- Read-only with user approval gates
- Use for: Simple features when user requests explicit planning
- Temporary plan file, discarded after execution

**Default**: Use HumanLayer workflow for this project.

**Note**: HumanLayer commands (`/hl-research`, `/hl-plan`, `/hl-review`, `/hl-implement`, `/hl-ship`, `/from-issue`, `/to-issues`, `/gh-sync`) are installed globally at the user level (`~/.claude/commands/`) and are available in all projects without per-project setup.

### .omc Folder Structure

```
.omc/
  01_research/                # Discovery, investigation
  01_research/resolved/       # Completed research
  02_plans/                   # Implementation plans (how to build)
  02_plans/resolved/          # Superseded/completed plans
  03_milestones/              # Approved specs (active work)
  03_milestones/resolved/     # Completed milestones
  04_security-review/         # Unresolved findings (active)
  04_security-review/resolved/ # Verified fixes
  state/                      # OMC execution mode state (JSON)
  skills/                     # Learned skill patterns
```

File naming: `YYYY-MM-DD_{description}.md` (e.g., `2026-02-08_character-creation.md`).

**Lifecycle rules** (MOVE, not copy):

| Artifact Type | Active Location | Resolved Location | When to Move |
|--------------|-----------------|-------------------|--------------|
| Research | `01_research/` | `01_research/resolved/` | When planning begins |
| Plans | `02_plans/` | `02_plans/resolved/` | When all items complete |
| Milestones | `03_milestones/` | `03_milestones/resolved/` | When implementation verified |
| Security findings | `04_security-review/` | `04_security-review/resolved/` | After fix verified |
| Ralplan reviews | *same as source* | *source*/resolved/ | After consensus reached |

**Ralplan review placement**: Ralplan reviews stay in the same directory hierarchy as the source they reviewed. A ralplan on a security finding stays in `04_security-review/`, not `02_plans/`.

Status tracked in `.omc/status.md`.

### Task Persistence Protocol

**Source of Truth:** `.omc/state/tasks.json`

Tasks must be tracked in BOTH TodoWrite (UI visibility) AND persistent storage (session resume).

**File Format:**
```json
{
  "session_id": "conversation-id",
  "updated_at": "2026-02-08T10:00:00Z",
  "tasks": [
    {"id": "1", "content": "Task description", "activeForm": "Working on task", "status": "in_progress"}
  ],
  "workflow": {
    "type": "ralph|ultrawork|from-issue|hl-implement",
    "state_file": ".omc/state/workflow-state.json"
  }
}
```

**Protocol Rules:**
1. When creating tasks via TodoWrite, ALSO write to `.omc/state/tasks.json`
2. When updating task status, update BOTH systems
3. When a workflow activates, set `workflow.type` and `workflow.state_file`
4. On completion/cancellation, clear workflow link and mark all tasks completed

### Session Resume Protocol

At conversation start, BEFORE any work:
1. Check for `.omc/state/tasks.json`
2. If exists with incomplete tasks → rehydrate TodoWrite
3. Announce: "📋 Resumed N tasks from previous session"
4. If `workflow.type` exists, read corresponding state file for context

## Conventions

### Tech Stack
- **Frontend**: React 18+, TypeScript, Vite, Tailwind CSS, shadcn/ui
- **Backend**: Node.js 18+, Express, TypeScript
- **Database**: SQLite (better-sqlite3)
- **LLM**: Anthropic SDK (Claude), OpenAI SDK (OpenRouter compatible)
- **Vector DB**: Chroma or Qdrant
- **Deployment**: Docker + Docker Compose (Unraid optimized)

### Code Style
- TypeScript strict mode enabled
- ESLint + Prettier for formatting
- Component-based architecture
- Zustand for state management (not Redux)
- API routes follow REST conventions

### Game System
- Cyberpunk Red ruleset (R. Talsorian Games)
- RAG-enhanced rule lookup from PDF rulebooks
- Solo play mechanics with AI-driven oracle system
- Privacy-first: all data stored locally

## Working Style

- Only make changes that are explicitly requested
- Don't hide/show/remove features based on assumptions about platform needs
- If conversation context shows active work on a feature for a platform, that feature should remain available there
- When unsure about scope, ask first rather than making "helpful" additions
- **Planning interviews**: Use conversational plain-text questions, NOT the AskUserQuestion tool. The user prefers interview-style back-and-forth over clickable prompt UIs.

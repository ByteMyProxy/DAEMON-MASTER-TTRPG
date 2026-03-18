# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

DAEMON//MASTER is an AI-driven Game Master for solo Cyberpunk Red TTRPG players. Self-hosted, privacy-first, all data stored locally.

## Quick Start

```bash
# IMPORTANT: This project requires Node 22 (nvm default is 20)
source ~/.nvm/nvm.sh && nvm use 22

# Development
npm install
npm run dev          # Vite (port 3000) + Express (port 3001) with hot reload

# Testing
npm test                                       # Vitest (watch mode)
npm test -- --run                              # Single run (no watch)
npm test -- src/main/routes/campaigns.test.ts  # Single test file
npm run typecheck                              # Both tsconfigs: backend + renderer

# Build
npm run build        # tsc + vite build

# Docker deployment
cp .env.example .env  # Configure API keys
# IMPORTANT: npm run build must precede docker compose build — the Dockerfile copies
# the local dist/ folder. Skipping the build step bakes stale UI into the image.
npm run build && docker compose up -d --build
```

### Node Version Requirement

Native modules (`better-sqlite3`) are compiled for Node 22 (MODULE_VERSION 127). Always run `source ~/.nvm/nvm.sh && nvm use 22` before any npm commands. Wrong Node version causes "Module did not self-register" errors.

### TypeScript Validation

Two separate tsconfig files — both must pass:
- `tsconfig.json` — backend: `src/main/` + `src/shared/`
- `tsconfig.renderer.json` — frontend: `src/renderer/` + `src/shared/`

### Vitest Configuration

- `globals: true` — `describe`, `it`, `expect` available without imports
- `environment: 'node'` — backend-focused tests
- Rate limit env vars set to 10000 in test config to prevent rate limiting during tests
- Test files co-located: `src/**/*.test.ts`

## Architecture

### Three-Layer Monorepo

```
src/main/       → Express backend (port 3001 in dev)
src/renderer/   → React SPA (Vite, port 3000 in dev, proxies /api → 3001)
src/shared/     → Types, schemas, data, dice — imported by both layers
```

### Path Aliases

| Alias | Resolves To | Used In |
|-------|-------------|---------|
| `@/*` | `src/renderer/*` | Frontend only |
| `@shared/*` | `src/shared/*` | Frontend only (via tsconfig paths + Vite alias) |

Backend imports use relative paths with `.js` extensions (ESM).

### Backend Service Architecture

Services are instantiated in `src/main/server.ts` and injected into Express requests via middleware as `(req as ServiceRequest).services`. Route handlers access services through this typed interface.

Key services:
- `DatabaseService` — SQLite with auto-migration (schema_version table, currently v5). WAL mode, foreign keys enabled.
- `LLMClient` — Primary: Claude CLI (subprocess, Docker production path). Fallbacks: Anthropic SDK, OpenAI SDK (OpenRouter). Auto-detects from env vars; CLI takes precedence when available.
- `CampaignManager` / `SessionManager` — Campaign lifecycle, session CRUD
- `CharacterManager` — Character library (standalone characters, assignable to campaigns)
- `CombatService` — Initiative, damage, armor ablation, critical injuries
- `PDFExtractor` / `VectorizationService` / `RAGSearchService` — PDF ingestion → ChromaDB → semantic search

> **ChromaDB version pinning**: npm client major version must match server major version.
> npm v1.x ↔ server v0.x (`/api/v1`). npm v2.x ↔ server v1.x (`/api/v2`).
> When the server major version increments, bump the npm client major version together.
> Current: npm `^2.4.6` ↔ server `1.0.0`.

- `CognitiveRenderingService` — AI narrative rendering
- `NetrunningService` / `MissionService` — LLM-backed generation with rate limiting

### Frontend State Management

Zustand stores in `src/renderer/state/`:
- `appStore` — Sidebar collapse, UI preferences
- `campaignStore` — Active campaign, campaign list
- `sessionStore` — Active session state
- `characterStore` — Campaign-bound character + reputation
- `characterLibraryStore` — Standalone character CRUD

API client at `src/renderer/lib/api.ts` — thin fetch wrapper with typed `ApiError`. Error data allowlisted to prevent backend info leaks.

### Character Creation Wizard

Multi-step wizard at `src/renderer/components/character/create/`:
- `WizardShell.tsx` — Step orchestrator
- `wizardState.ts` — `useReducer`-based state with `WizardAction` union type
- Steps: Basics → Stats → Skills → Gear/Weapons → Armor → Cyberware → Review
- `compliance.ts` / `randomize.ts` — Validation and auto-fill helpers
- Budget system: 2550eb equipment + 800eb fashion, 62 stat points, 86 skill points

### Game Data Layer

Static JSON catalogs in `src/shared/data/cyberpunk-red/`:
- `weapons.json`, `armor.json`, `skills.json`, `cyberware.json`, `critical-injuries.json`
- Types in `src/shared/types/gamedata.ts`
- Accessor functions in `src/shared/data/GameDataLoader.ts`

### Game Data Extraction Pipeline

> **Dev/troubleshooting only** — this pipeline runs locally and requires Claude CLI + uvx.
> It is not part of the production Docker workflow (PDF conversion uses the Docling sidecar).

To extract or enrich game data from sourcebook PDFs, use `/extract-gamedata <category>`:

```
/extract-gamedata weapons              # Extract from Core Rulebook (default)
/extract-gamedata armor black-chrome   # Extract from Black Chrome
```

Pipeline: cache check → Docling/web extraction → reference doc → human validation → JSON output.

- **Reference docs**: `.omc/reference/{category}-reference.md` (intermediate, human-validated)
- **Template**: `.omc/reference/_template.md` (category field mappings for all 7 data types)
- **PDF cache**: `.omc/cache/{sourcebook}.md` (persisted Docling markdown exports)
- **JSON output**: `src/shared/data/cyberpunk-red/{category}.json`

Note: The extraction command produces JSON files only. Integration into `GameDataLoader.ts` is handled by the consuming issue, not the extraction command.

### Error Hierarchy

`src/shared/errors.ts` — `AppError` base with subclasses: `ValidationError` (400), `NotFoundError` (404), `ConflictError` (409), `PayloadTooLargeError` (413), `ServiceUnavailableError` (503). Server error handler uses class-based whitelist + message whitelist to prevent info leaks.

### Input Validation

`src/shared/schemas/character-library.ts` — Ajv JSON schema validation for character data. Used by `CharacterManager` for create/update operations.

### Security Hardening

- CORS with explicit origin whitelist (from `ALLOWED_ORIGINS` env var)
- CSP, HSTS, X-Content-Type-Options, X-Frame-Options headers
- Tiered rate limiting: general (200/min), read (60/min), write (30/min), LLM (5/min)
- 64kb body size limit, UUID validation on route params
- Sanitized error responses (no stack traces in production)

### GitHub Repository

Remote: `git@github.com:ByteMyProxy/DAEMON-MASTER-TTRPG.git`

**Note**: Local directory is `Daemon-Master` but GitHub repo name is `DAEMON-MASTER-TTRPG`. Use `DAEMON-MASTER-TTRPG` in all GitHub API calls.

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

#### Claude Code Plan Mode
- **Triggered by**: `EnterPlanMode` tool
- **Location**: `~/.claude/plans/`
- Read-only with user approval gates
- Use for: Simple features when user requests explicit planning

**Default**: Use HumanLayer workflow for this project.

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

**Ralplan review placement**: Ralplan reviews stay in the same directory hierarchy as the source they reviewed.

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
3. If `workflow.type` exists, read corresponding state file for context

## Conventions

- TypeScript strict mode, ESM (`"type": "module"`)
- Zustand for state management (not Redux)
- shadcn/ui components in `src/renderer/components/ui/`
- Tailwind CSS v4 (via `@tailwindcss/vite` plugin)
- API routes follow REST conventions under `/api/`
- Cyberpunk Red ruleset (R. Talsorian Games)
- **Planning interviews**: Use conversational plain-text questions, NOT the AskUserQuestion tool

## Security Review Hard Rules

The `hl-security` skill protocol states: **no exceptions, no deferrals, no justifications for skipping — every finding gets a code change.**

### The rationalization trap

When `hl-security` surfaces a vulnerability, the failure mode is:
1. Quote the "no deferrals" rule
2. Immediately construct a justification to defer anyway ("pre-existing", "not introduced by this branch", "belongs in a separate PR", "transitive dependency")
3. Create a GitHub issue and call it "tracked"

**Creating a GitHub issue is not a code change. It is a deferral.**

### What must actually happen

- `npm audit` reports vulnerabilities → run `npm audit fix`, run tests, fix regressions, include in this PR
- `npm audit fix --force` is needed (breaking changes) → STOP and ask the user. This is the only legitimate gate.
- Semgrep or LLM review finds an issue → fix the code. Not a comment, not a nosemgrep suppression without justification, not an issue.

The fact that a vulnerability is pre-existing or transitive does not change this. If it is found during a security review of this branch, it is this branch's responsibility to fix it.

## Working Style

- Only make changes that are explicitly requested
- Don't hide/show/remove features based on assumptions about platform needs
- When unsure about scope, ask first rather than making "helpful" additions

## Path Handling

**Obsidian Vault directories**: This project lives in an Obsidian Vault with spaces and dots in the path (`10-19 Hobbies/12 Online/12.07 Hacking/...`). The full path is long and error-prone to type manually.

**Rules (in priority order):**

1. **File reads: always use the `Read` tool** — never `bash cat/head/tail`. The `Read` tool accepts the absolute path directly without shell escaping.

2. **File existence checks with fallback: use `Read` and handle the error** — avoid `bash cat ... || echo "NO_STATE_FILE"` patterns. If you must use bash, `cd` into the project root first (quoted), then use relative paths:
   ```bash
   cd "/home/bytemyproxy/Documents/Obsidian-Vault/10-19 Hobbies/12 Online/12.07 Hacking/Repos/Personal/Daemon-Master" && cat .omc/state/file.json
   ```

3. **Never type the full project path by hand in bash** — it contains spaces in multiple segments and is easy to mistype. Use the working directory from the env context, or `cd` first and work with relative paths.

4. **When using `cd`: always quote the full path.**

## GH Issues Scope Guideline
The user makes github issues just so they don't forget what work needs to be done. When or where we work on a feature or bugs matters less from a scope creep perspective. If we identify work that is low-medium effort, and we understand the RCA and fix the user would rather resolve it now instead of yak shaving yet another issue.
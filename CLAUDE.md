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
- Test files run in **parallel**, each with its own database: `vitest.setup.ts` (`setupFiles`) creates a per-file `DATA_DIR` inside the run-wide temp dir (`DAEMON_TEST_ROOT`, from `vitest.global-setup.ts`) before the file's imports, and removes it in `afterAll`. The ~13 files that import the `server.ts` app singleton therefore no longer share a SQLite file (before #262 they raced with `database is locked`; `fileParallelism: false` was the interim fix). Full suite ~80s wall (#426: codec.test.ts heap cases ~78s, the longest file). Never re-add `fileParallelism: false` to paper over a failure: fix the shared state. `vitest.config.ts` also pins `NODE_ENV=test` and an unreachable `CHROMADB_URL`; `server.ts` skips its import-time ChromaDB init/sync and stranded-book scan when `NODE_ENV === 'test'` (`isTestRun`).
- `vitest.global-setup.ts` points `DATA_DIR` at a throwaway temp dir for the whole run, so tests never touch the real `./data`. Never hard-code `./data` in code or tests: use `getDataDir()` (below), or a temp dir + the injectable `GameDataService` options (`baseDataDir`, `expansionsDir`). A checksum of `./data` must be identical before and after a full test run.
- Live-LLM integration tests (`src/main/services/netrunning/integration.test.ts`, `src/main/services/missions/integration.test.ts`) are opt-in: they run only with `RUN_LIVE_LLM_TESTS=1` and the `claude` CLI on PATH, so the default suite makes no LLM calls. They must assert invariants, never an exact model-output count (a 3-floor request can return 4 elements, e.g. `2a`/`2b`).
- Test files are outside both tsconfigs: `npm run typecheck` does not compile them, so run them to check them. IDE diagnostics on test files and `@/`/`@shared/` imports are often stale; trust the command exit codes.

### Runtime Data Directory

`src/main/utils/dataDir.ts` — `getDataDir()` returns `DATA_DIR` (env, if set and non-empty) else `./data`. The SQLite DB, campaigns, expansions, staging and sourcebook cache all derive from it. Unset in Docker, so the container keeps using `/app/data` on the `data` volume. `server.ts` imports `dotenv/config` as its first import, so a `DATA_DIR` in `.env` is visible to module-level path constants; keep that import first.

### Dependency Notes

- `package.json` `overrides` pin transitive packages to patched versions (`qs`, `esbuild`, `rollup`, `fast-xml-parser`, `path-to-regexp`). An old exact pin there can block `npm audit fix`, so re-check overrides when an advisory will not clear.
- npm 10.9.4 can crash on `npm audit fix` / `npm install` in arborist (`Cannot read properties of null (reading 'edgesOut')`, `#loadPeerSet`). Workaround that worked: `npm audit fix --legacy-peer-deps --package-lock-only`, then `npm ci`, and confirm the lockfile is valid under default settings with `npm ci --dry-run`. Never use `--force` without asking (project rule below).
- Re-run typecheck, build and the full test suite after any dependency change.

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
- `DatabaseService` — SQLite with auto-migration (schema_version table, currently v39). WAL mode, foreign keys enabled.
- `LLMClient` — Claude CLI only (subprocess, provider `'cli'`; `detectProvider` throws when the CLI is not on PATH). The `@anthropic-ai/sdk`/`openai` dependencies and the `CLAUDE_API_KEY`/`OPENROUTER_API_KEY` env keys are unused leftovers (#406). CLI runs with `--tools "" --strict-mcp-config --disable-slash-commands --no-session-persistence`, `Read` deny rules for `~/.claude/**`, `~/.claude.json`, the data dir and `/proc` (`--settings`), and an allowlisted env (PATH, HOME, USER, LANG, TZ, NODE_EXTRA_CA_CERTS; auth is OAuth under HOME). `--tools ""` only removes the model's tools; the CLI itself can still read files: it inlines any `@<path>` mention in the stdin prompt, so `complete`/`completeStream` replace every ASCII `@` with the fullwidth `＠` (U+FF20) before writing stdin (never remove this; a zero-width-space escape is bypassable with `@a/../../etc/hostname`). `--disable-slash-commands` (plus the leading-`/` neutralisation) is what stops player text such as `/config` from running as a CLI command. `--dangerously-skip-permissions` stays required for the no-TTY spawn. The system prompt (`--system-prompt`, `systemPromptForCliArg`) gets the same `@` replacement and every line separator (`\n \v \f \r`, `\x1c-\x1e`, U+0085, U+2028, U+2029) flattened to a space (#436; regex written with escapes only), the CLI runs in an empty private cwd with `--setting-sources ''` (no CLAUDE.md, memory or hooks), and `ClaudeDoclingConverter` reuses `cliEnv()`/`cliSettings()`/`cliCwd()` (its CLI stderr is logged as fixed text plus a byte count only, #436). After bumping the CLI pin (`Dockerfile`), re-check in the container that `@/etc/hostname` and `@a/../../etc/hostname` (stdin and system prompt) and `/usage` do not attach a file or run a command, and that a system prompt with each flattened separator does not split the turn: the mitigations depend on CLI parsing. Also check that a logged-out CLI exits non-zero or emits `is_error` (`LLMClient.complete` rejects): extraction outage detection (#415) relies on it (an empty exit-0 answer counts as rejected; non-empty prose counts as a response, accepted residual).
- `CampaignManager` / `SessionManager` — Campaign lifecycle, session CRUD
- `CharacterManager` — Character library (standalone characters, assignable to campaigns). `create(input, { skipInventorySeed })`: the option is server-only (campaign export, which clones the campaign inventory instead); never set it from request data.
- `CombatService` — Initiative, damage, armor ablation, critical injuries (reads injuries from the injected `GameDataService`)
- `GameDataService` — The single game-data catalog source (see Game Data Layer). Injected into `CombatService`, `NetrunningService`, `VectorizationService`, `GameDataExtractor`; backend code must not import `GameDataLoader`.
- `PDFExtractor` / `VectorizationService` / `RAGSearchService` — PDF ingestion → ChromaDB → semantic search
- Game-data index (#253): `VectorizationService.syncGameData(category?)` is single-flight (runs never overlap; requests during a run merge into one trailing run, 'all' subsumes categories) and resolves, never rejects, a `GameDataSyncReport` (`synced`/`partial`/`failed`/`skipped`, `reason`, per-category lists, filtered to the caller). Each run checks ChromaDB health first (5 s bound; unhealthy keeps the old index, nothing deleted), wraps the whole body in try/catch/finally (a run can never stall the queue) and each waiter resolves `timeout` `GAMEDATA_SYNC_RUN_DEADLINE_MS` (10 min) after it was queued, while the runs themselves finish. Each category embeds all its items before deleting its old chunks, so a TEI (embedding) outage fails the category and keeps the old index. Every catalog reload goes through `reloadAndSync` (`rag/gameDataSync.ts`: synchronous reload, then the sync; never rejects); never pair `reloadGameData()` and `syncGameData()` by hand. Catalog chunks are labelled `Game data catalog — <category>` (no extension, never "Rulebook"), carry `origin: 'catalog'` on search hits (derived from `data_type === 'gamedata'`) and `origin="catalog"` with no `pages` in the GM context, and are weighted `CATALOG_SOURCE_WEIGHT` (0.8); source weights are applied after the cross-encoder reranker. MMR (GM chat) relevance is the reranked weighted score, or cosine x source weight when the rerank did not apply; `RerankService` uses a TEI response only if it scores every candidate exactly once, else RRF order; TEI `/embed` errors carry fixed text only and its answer must be equal-length finite vectors; MMR with all-NaN scores falls back to relevance order. FAQ books (`source_name` matching `/faq/i`, e.g. `corebookfaqv13`) are weighted `FAQ_SOURCE_WEIGHT` (1.1): FAQs clarify or correct the sourcebooks, so they rank above book text of similar relevance (#349, owner decision). `POST /api/admin/sync-gamedata` answers 200 only when every requested category synced, else 503 with fixed text and `failed_categories`.

> **ChromaDB version pinning**: the npm client must be compatible with the server API version.
> npm v1.x ↔ server v0.x (`/api/v1`). npm v2.x ↔ server v1.x (`/api/v2`).
> npm v3.x ↔ server v1.0.6+ (`/api/v2`) — 3.x is not tied to a server major (per the chroma-core client README).
> Check the client's documented server compatibility before bumping either side.
> Current: npm `^3.5.0` ↔ server image `chromadb/chroma:1.4.1` (pinned by digest in `docker-compose.yml`).
> 3.x specifics in `src/main/services/rag/chromadb.ts`: connect with `host`/`port`/`ssl` (not `path`); send `CHROMADB_TOKEN` as an `Authorization: Bearer` header (the deprecated `auth` option drops `AUTHORIZATION` tokens); embedding functions implement `EmbeddingFunction` and need a static `buildFromConfig`.

- `CognitiveRenderingService` — AI narrative rendering
- `NetrunningService` / `MissionService` — LLM-backed generation with rate limiting

### Frontend State Management

Zustand stores in `src/renderer/state/`:
- `appStore` — Sidebar collapse, UI preferences
- `campaignStore` — Active campaign, campaign list
- `sessionStore` — Active session state
- `characterStore` — Campaign-bound character + reputation
- `characterLibraryStore` — Standalone character CRUD
- `catalogStore` — Fetches `/api/catalog` and hydrates the `GameDataLoader` snapshot (single-flight fetch with one trailing refresh, 15s abort on every request, `snapshotVersion` set only from the catalog body). Refreshed after sourcebook import/delete/toggle and admin corrections, and on window focus via `/api/catalog/version`. Not to be confused with the older numeric `sourcebookStore.catalogVersion`.
- `onboardingStore` — Single-flight fetch (15s abort, never rejects) of `GET /api/sourcebooks/onboarding` → `{ core_rulebook: 'loaded'|'no_items'|'not_imported' }` (one fixed word from `GameDataService.getCoreStatus()`, reads no rows); malformed or failed → `null`. A call during a fetch schedules one trailing fetch (later calls join it); `settled` turns true after the first attempt settles. `computeOnboarding`/`onboardingText` (`components/onboarding/onboardingState.ts`) drive the fixed-text `OnboardingPanel`, stacked above the catalog notice in `CatalogStatusBanner`. `isImportActive` (`src/shared/types/rag.ts`) is the one "import active" rule.
- **Core hard gate (#353)**: until the signal reads `loaded`, character creation, sheets (with market, inventory/gear, cyberdeck tabs), combat and netrunning show `CoreGate` (fixed text plus Open Sourcebooks) and unlock by themselves on the next signal fetch. Rules in `components/onboarding/featureGate.ts`: `WindowFrame` gates the `GATED_WINDOW_KEYS` windows; `CharacterPage` gates only the wizard and both `CharacterSheet` renders (campaign management stays open). Open: Sourcebooks, settings, dice, campaign/session management, GM chat (fixed non-dismissible `CHAT_REMINDER` while the signal is `not_imported`/`no_items`). Fail-open: "checking" until the first fetch settles, then a `null` signal (failed fetch) opens the gate. The gate is UI only; server refusals (#252 409s) stay. Zustand v5: read `signal`/`settled` with separate scalar selectors.
- Sourcebook names (#255): `src/shared/data/sourcebook-registry.json` is an optional hint table (slug, display name, publisher, categories, `consolidated_in`), read only through `src/renderer/lib/sourcebookRegistry.ts` (`findHint`, `hintMatch`, `deriveSlug`, `displayNameFor`, `rowConfirm`, `uploadBlocked`). The upload form derives each slug from the filename (exact hint, else contained hint with Core dropped when another hint matches, else `filenameToSlug` cut to 45; reserved names give `''`) and blocks Upload all until `sourcebookStore.listStatus` is `loaded` (`'loading'` initially; set only by `fetchSourcebooks` and a successful `resumeActiveImports`; read via `useShallow(selectListState)`), and until each row's needed confirmation (`unverified` after a failed list fetch, `replace` when the slug names an imported book with another filename stem, `core` for a contained match onto `cyberpunk-red`) is ticked for that exact `{reason, name}`. Display text goes through `stripInvisible` (`src/shared/utils/displayText.ts`, the only copy); `GET /api/sourcebooks` and the `/api/rag/documents` readers return `filename` only via `projectFilename` and never `file_hash`.
- `sourcebookStore` import polling is one store-level tick: one `GET /api/sourcebooks` per 3 s for all polled ids, backoff to 60 s on errors, 30 s while hidden; it outlives the Sourcebooks window and `CatalogGate` resumes in-progress imports at start and on focus. Never add per-id intervals.

`CatalogGate` (wraps the app in `App.tsx`) holds the first render until the first catalog load settles, then always renders children; `CatalogStatusBanner` reports load failure, an empty catalog and dropped items with fixed text only.

API client at `src/renderer/lib/api.ts` — thin fetch wrapper with typed `ApiError`. Error data allowlisted to prevent backend info leaks.

### Character Creation Wizard

Multi-step wizard at `src/renderer/components/character/create/`:
- `WizardShell.tsx` — Step orchestrator
- `wizardState.ts` — `useReducer`-based state with `WizardAction` union type
- Steps: Basics → Stats → Skills → Gear/Weapons → Armor → Cyberware → Review
- `compliance.ts` / `randomize.ts` — Validation and auto-fill helpers
- Budget system: 2550eb equipment + 800eb fashion, 62 stat points, 86 skill points
- Catalog (#251): steps read the hydrated snapshot only through `useWizardCatalog()` (memoised on `catalogStore.snapshotVersion`, so an import shows up without a reload); never fetch a catalog endpoint from a step. Any memo over `computeEquipmentBudget`/`checkCompliance` must include `snapshotVersion` in its deps (they price from the snapshot). Each section shows `CatalogNotice` (loading, error, empty, examples-only, sourcebook filter with no match; fixed text, code-supplied label). The examples-only state is unreachable since #353 (`catalogAvailability.ts` returns it only when every row has `source === 'template'`, which import, corrections and `template.json` all refuse); its removal is tracked in #404. Selections missing from the catalog are counted as `unpriced` (one `info` `catalogPricing` warning, count only, never blocks Finish), stay visible and removable, and `startingMoney()` never refunds their cost

### Game Data Layer

The catalog is generated at runtime and served by the backend; the renderer no longer bundles any catalog JSON.

- **Source**: `GameDataService` (`src/main/services/GameDataService.ts`) merges `data/expansions/*.json` with the correction overlay (`gamedata_corrections`: field_patch, item_upsert, item_remove). No catalog data is committed (#255): the catalog is empty until a sourcebook is imported, and `GameDataService` reads no base directory unless a test passes `baseDataDir` (the base layer and Core fallback below are test-only; removal tracked in #404). `.gitignore` blocks `src/shared/data/cyberpunk-red/*.json`; only `SCHEMA.md` stays there. Tests get catalog rows from `writeSyntheticCore(dir, overrides?)` (`src/shared/data/__fixtures__/syntheticCatalog.ts`: invented rows, every category non-empty; exceptions: head injury roll 9 `Cracked Skull`, which `CombatService` names, and the `ICE_TYPES` Black ICE names). It writes only inside `DAEMON_TEST_ROOT` (containment checked before any mkdir, symlinks refused), so seeded dirs live under the per-file `DATA_DIR`; route tests seed `getDataDir()/expansions` in a file-scope `beforeAll` and call `gameDataService.reloadGameData()`. `__fixtures__` is excluded from both tsconfigs and `.dockerignore`. 12 categories, hyphenated keys: `weapons`, `armor`, `cyberware`, `gear`, `fashion`, `programs`, `vehicles`, `skills`, `critical-injuries`, `ammunition`, `weapon-attachments`, `lifepath` (last). The list lives in `CATALOG_CATEGORIES` (`src/shared/types/gamedata.ts`); derive lists and counts from it, never a literal.
- **API**: `GET /api/catalog[?category=a,b]` → `{ catalogVersion, categories }` (allowlisted keys, 400 otherwise; ETag + 304). `GET /api/catalog/version` → `{ catalogVersion }`. `catalogVersion` is an opaque string (`<bootEpoch>-<reloadCount>`): compare with equality only.
- **Renderer**: `GameDataLoader.ts` keeps its sync accessors (`getWeapons`, `getProgramByName`, ...) over a snapshot filled by `setCatalogSnapshot()`; it imports no JSON and starts empty (an empty read before hydration warns once per category). Validators drop and count invalid items (`getCatalogReport()`), they never throw.
- **Validators**: `src/shared/data/catalogGuards.ts` (`CATALOG_VALIDATORS`, `KEY_DENY`, `validCost`, `stripProtoKeys`) are shared by the server and the loader. They must never be stricter than the extractor schemas' `required` arrays, and they reject prototype-named keys (`__proto__`, `constructor`, ...), non-finite numbers, and the numeric ranges the extractor schemas enforce (negative costs and counts; armor/gear `penalty` outside -10..0, armor `sp` outside 0-50). `skill_bonus.bonus` is unbounded, as in the schema. Free-form catalog strings must never be used as plain-object map keys in the UI: use `Object.create(null)`.
- **Critical injuries** are a flat array of named records `{ name, location: 'body'|'head', roll 2-12 (2d6), effect, quick_fix, treatment, death_save_penalty 0-10 }` (the Core tables have 22 rows (11 body + 11 head, 2d6), extracted verbatim at import). The legacy d6 `{body, head}` table is no longer read (`normalizeCriticalInjuries` returns `[]`). Corrections address them as `location:name` (`catalogItemKey` in `src/shared/types/gamedata.ts`).
- **Core-rulebook override**: (test-only since #255, with an injected `baseDataDir`) when `data/expansions/cyberpunk-red.json` exists, the base files are skipped for every category; a category the core file yields 0 valid items for (supplement items do not count) falls back to its base file, prepended. In production a Core category with 0 valid rows stays empty. The core file loads before supplements, and one precedence pass (`dedupByPrecedence`, before the overlay, in both modes) keeps the first injury per `location|roll`, the first skill per lowercase name and the first program per `programNameKey` name, so supplements never shadow core/base rows (a core-file program row the guard drops still blocks a same-name supplement row); overlay upserts/patches that would re-create such a collision are marked stale (`invalid_item`).
- **Programs (#261)**: stats come from the PDF program tables (exact PER/SPD/ATK/DEF/REZ headers); the table wins on `stats`/`class`/combat `type`, `slot_cost` is derived (Black ICE 2, other combat programs 1, Core Rulebook p.371), and an existing install needs a targeted `programs` Re-extract: until then, if the core file holds at least one valid program, its stat-less combat programs are dropped and netrunning answers 409 (with zero valid core programs the category is empty and netrunning also answers 409). Name-based `item_remove` program corrections keep removing re-extracted rows by name (`applyOverlay` marks a miss applied, never stale), so stale removals must be deleted by the owner (never auto-staled: live data).
- **Pricing**: `getItemByKey` only resolves the 7 purchasable categories, and checkout rejects non-finite or negative costs.
- **Corrections (#359)**: every overlay phase (`item_remove`, `item_upsert`, `field_patch`) touches only rows whose `source` equals the correction's `sourcebook_slug`; upserts carry `source: <slug>`; collisions are still checked against all rows. Corrections of a slug with no loaded `<slug>.json` (disabled, deleted, never imported, or a file that fails the object-shape check) are skipped (neither applied nor staled), and so is an own-row miss whose key the slug's raw file held (dropped by the guard, the program S1b filter or `dedupByPrecedence`). Untagged base/fallback rows are never a correction's target. A sourcebook DELETE that removes the name's files and leaves no row with the name deletes its corrections (`CorrectionStoreService.deleteBySlug`, in one transaction with the row DELETE); disable never does. The DELETE and disable resyncs retry a partial/failed sync 3 times (30 s, 2 min, 8 min; `reloadAndSyncWithRetry`, `rag/gameDataSync.ts`). `apply-gamedata-correction` validates the patched row with `CATALOG_VALIDATORS` (fixed 400 text) using the overlay's coercion (`applyFieldPatch`), and refuses (fixed 400) a stored row that fails the guard as loaded (source-tagged, proto keys stripped), which the overlay would skip forever; approve/remove-duplicates record their correction before awaiting the resync. `apply-gamedata-correction` targets the first same-key row that passes the guard and is not dropped by precedence, and both it and `approve-reextracted-item` refuse (fixed 409, `CORRECTION_SHADOWED_ERROR`) a row the last load drops by precedence (`GameDataService.precedenceShadowed`, load-order aware, fail-open for unknown slugs/keys; #374). The retry chain stops early only on a synced full sync whose reload came at or after the chain's own (reload sequence numbers). Upserts and patches also obey lifepath table ownership and the S1b core program names (`breaksPrecedence`, `invalid_item`). Extraction checkpoints never show a category emptier than the previous file (a full run reads it too), and a finished category's checkpoint also keeps the previous rows its own pre-routing answer lacks (`withPreviousRows`: catalog key and dedup key both absent; lifepath tables whole, a previous table only when the answer has none of it), since a reload over a checkpoint (or a boot after a crash) would stale that book's field_patches for good.
- **Lifepath** (#260): extracted at import from the player's Core Rulebook; no lifepath data ships and there is no base fallback (`readCategory('lifepath')` is `[]`). Flat rows `{ table, table_label, role?, die 6|10, roll_min, roll_max, result, detail? }`, no `name`: key `table:roll_min`, precedence `table|roll_min` (the first source owns a whole table), not purchasable. Evidence-gated on a Lifepath heading (no LLM call otherwise); Core completeness = all 19 `LIFEPATH_GENERIC_TABLES` complete (`isCompleteLifepathTable`) and no present table (role tables too, `incompleteLifepathTables`) with a gap, else `suspicious`; the Core lifepath auto-retry is merged per table with the first pass (`mergeLifepathPasses`: first complete version wins, else more rows), never a wholesale replace (#311). Role-table identity comes from the rows, not the LLM slug (#419, `canonicaliseRoleTables`, `src/shared/data/lifepathCanon.ts`: split a slug at a roll-1 restart or a die/role change, rejoin chunk repeats, collapse same role+die tables whose result sets overlap >= `ROLE_TABLE_OVERLAP` 0.8, extra tables named `<slug>__<n>`, over `ROLE_CANON_MAX_PARTS` 64 parts pass through), applied before the LLM dedup, after the retry merge and in checkpoints; `UPGRADE_VERSION` 5 re-extracts lifepath for a file it would change. `validateItem` adds the shared guard (admin replace/approve). The wizard's Roll Lifepath button (`lifepathRoller.ts`, Basics step) follows the PDF count rules (p.52-53). Existing installs: targeted Re-extract of the Core Rulebook with `categories: ['lifepath']` (`NORMALIZATION_VERSION` unchanged). Details: `SCHEMA.md` Lifepath section.
- Types in `src/shared/types/gamedata.ts`.
- **Missing catalog data (#252)**: never invent a mechanic or number to cover a missing row.
  - Black ICE stats come from the catalog row, then (load paths only, range-checked) the node's stored values (`resolveIceStats`, `services/netrunning/catalogFallbacks.ts`). If a stat is still missing, generation, GM import, jack-in, dive start and the ICE roll sites refuse with `ConflictError(BLACK_ICE_DATA_MISSING_ERROR)` (409, `src/shared/data/iceStats.ts`).
  - The ICE type and status lists are `ICE_TYPES`/`ICE_STATUSES` in `src/shared/types/netrun.ts`, the only copy.
  - No runtime template fill (#353): `src/shared/data/templates/` is fixtures and schema examples only; the catalog is empty until import. Hand-made #258 template rows (`source === 'template'`) still never drive mechanics: critical injuries (`CombatService.injuryRows`, `withoutTemplates`) and dive programs (`deriveActivePrograms`) skip them.
  - Renderer consumers memoise catalog reads on `catalogStore.snapshotVersion`. They fall back to stored `item_data` for display, with "(not in catalog)", and show `components/catalog/CatalogNotice.tsx` (fixed text).
  - Skill levels in `/api/game/attack` and `/roll` are 0-10 (`validateSkillLevel`; level 0 is RAW "When You Don't Have A Skill").
- **Shields** (#286, Core Rulebook p.723/p.725): a shield is an armor row with `hp` (integer 0-100) and no `sp`; a "shield row" is always `item_category === 'armor' && isShield(parsed item_data)`, checked with `shieldRowHp(row)` (`src/shared/data/shields.ts`), never bare `isShield`. Each shield has its own HP in `item_data.current_hp` (no column, no migration; absent means full, reads floor and clamp to `[0, hp]` via `shieldHp`, never accepted from a client), so checkout inserts one row per shield unit (like cyberware); a legacy row with `quantity > 1` counts as one shield. `setEquipped` puts a shield in slot `'shield'` (at most one equipped, never evicts head/body armor); Drop is unequip (`equipped:false`, item kept). `POST /api/game/damage` with `interpose_shield: true` sends the whole hit to the equipped shield in one SQLite transaction (no world-state write, 400 when none equipped or at 0 HP); `GET /api/game/combat-status/:campaignId` returns `shields` and `inventory_character_id`, and the combat page reads shield state only from there. The wizard stores `armor.shield_name`, seeded unequipped by `seedFromCreation`. `Weapon.hands` and the `two_handed_weapon` equip warning are dormant until catalog weapons carry `hands`. `POST /api/game/repair-shield` (`campaign_id`, `inventory_id`) restores one owned shield to max HP (Core Rulebook PDF p.723, p.480 Item Repair: 'perfect condition'; full = no-op) in one transaction; the TECH check, DV and time are not enforced, only shown from `availability` via `src/shared/data/shieldRepair.ts` (`combat-status.shield_repair`).

### Game Data Extraction Pipeline

Pipeline (`sourcebooks/importPipeline.ts`): import → Docling conversion + image-table recovery (`sourcebook-md/<name>.md` and companions) → chunk and embed into ChromaDB (plus LLM chunk tagging, `VectorizationService.classifyChunks`) → staging copy `expansions/staging/<name>.md` → `extractStaged` / `GameDataExtractor` → `data/expansions/<slug>.json` (12 categories) → `reloadAndSync` → `/api/catalog`.

- **Legacy manual flow** (local only): `.omc/reference/{category}-reference.md`, `.omc/reference/_template.md` and `.omc/cache/{sourcebook}.md` belong to the old manual reference-doc flow; it no longer writes JSON into the repo. `.omc/cache/<slug>.md` is still the input of `/audit-sourcebook`.
- **Routed armor** (#282): a gear row labelled Armor is re-validated against `ARMOR_SCHEMA` (needs `covers`). `normalizeRoutedArmor` (`src/main/utils/routedArmor.ts`) infers `covers` from the row's `name` only (head words -> `['head']`, head and body words -> `['head','body']`, else `['body']`; never from description) and the armor metadata gets `derived_fields: ['covers']`. A shield row with `hp` is kept; one named like a shield that carries `sp` and no `hp` is dropped with a reason, never converted. The gear-vs-costed-categories dedup uses `meaningNameKey` (#357; it includes the `dedupNameKey` folding of ®/™/©/℠, NFKC, whitespace and case) so "Kevlar®" does not re-appear next to "Kevlar ®". In a targeted run, a row routed to a category outside the run is listed in `gear.dropped_routing_items` with `target category not in this run`.
- **Set armor** (#379, Core Rulebook p.350): `deriveFields('armor')` gives a Bodyweight Suit (by name, or by a printed type `Bodyweight Suit (Body & Head)` in `category`/`notes`/`description`, `isBodyweightSuit`) `covers: ['head','body']` and `is_set: true`, and drops any LLM `is_set` elsewhere; routed armor gets the same rule. `ARMOR_SCHEMA` allows `is_set`. `UPGRADE_VERSION` 2 re-extracts `armor` for a file whose suit lacks `is_set: true`.
- **Fashion price table** (#362, Core Rulebook p.103/p.357): `parseFashionMatrix` (`extractorRules.ts`) reads the style x slot table (header = the 9 `FASHION_SLOTS`) from the markdown *before* `normalizeDoclingMarkdown` (T2.4 drops the style-only rows, e.g. "Gang Colors" above its priced "Dangerous Violent Rebellious" row). A priced row takes the one `CORE_FASHION_STYLES` name in its label, else the style of the empty row just before it. When every priced row resolves (9 parsed cells, no repeat with another price) fashion is table-only with no LLM call, and gear-routed fashion rows are dropped and listed (`fashion owned by its price table`; the gear pass reads the same table and can name a descriptor as the style, #257); otherwise the LLM pass runs as before. The Core Rulebook has 10 styles (90 rows); "Dangerous" is a Gang Colors descriptor. `UPGRADE_VERSION` 3 re-extracts Core `fashion` holding a style outside the 10. The programs pass drops Bodyweight Suit rows and cyberarm rows (`CYBERARM_RE`).
- **LLM outage (#415)**: `isLlmOutage` (`attempted > 0 && (responded === 0 || skipped > 0)`; an empty answer is a rejection) and the breaker is on for every run and latched (3 settled rejections with no response stop the run's calls; at most 4 start; validation calls run only once a response came). An outage run writes nothing (no checkpoint, final file, stamp or attempt count) and `extract()` returns `{ wrote: false, outage: true }`: no readable previous file -> `extraction_failed` + `OUTAGE_ERROR`; a readable one stays byte-identical -> `outageKeptStatus` (`extraction_failed` when it has no items or a `failed`/missing non-lifepath entry, else `extraction_complete`) + `OUTAGE_KEPT_MESSAGE` (informational, not retried). The finally write touches `error_message` only when it holds a `GD_OWNED_MESSAGES` text (`expansionMetadata.ts`, bound parameters). A category whose LLM chunks all failed but which has table rows is `suspicious` (`SUSPICIOUS_REASON_LLM_FAILED`, no `error`). Startup Phase C pass 2 (`runOutageRetries`, after the pool, one at a time): an enabled `extraction_failed` book with an unusable `<name>.json`, no `.json.disabled` and its staging file gets one full re-extract (`claimForRenorm` `outageRetry`, `enabled` re-read after the CAS); any Phase C outage that boot (`outageSeen`) stops the rest, so at most one failing retry per boot. Onboarding shows `core_error` (with the CLI login advice) for an `extraction_failed` Core; the release gate treats an OUTAGE text as `inconclusive`/`cli`, never a pass.
- **Game-data status `no_game_data`** (#285): `extract()` ends `no_game_data` (not `extraction_failed`) when every category array is empty AND every *written* metadata entry (12) is `success` (read after `reconcileExpansionMetadata`), e.g. a text-only errata PDF; the library shows it as neutral ("No item data, reference only"). `extraction_failed` stays for real failures: an LLM chunk that throws, returns unparsable output, a prose answer or a non-array answer is counted in `failed_chunks`, and a category with no items and failed chunks becomes `failed` with the fixed text `error: 'LLM extraction failed for <n> of <m> chunks'` (a `suspicious` category stays `suspicious` so the auto-retry still runs). Persisted metadata `error` text is always fixed (`'Category extraction failed'` for a whole-category throw); exception detail goes to the server log only, because `/api/sourcebooks/:id/status` and `/extraction-summary` are unauthenticated. Expansion files written before this change may still hold raw error text or a `success`/0 entry that hid a silent chunk failure; a re-extract rewrites them. `isGameDataFinished` (`src/shared/types/rag.ts`) is the one "finished" rule for routes and renderer. Startup: Phase C (`claimForRenorm`, `src/main/utils/startupExtraction.ts`) claims with a compare-and-swap and restores the book's own status on every skip (it used to force `extraction_complete`, hiding every `extraction_failed` book after a restart); Phase B (and `parkDisabledExtracting`) use `strandedDoneStatus`: an all-empty file is `no_game_data` only when every present metadata entry is `success` after `reconcileExpansionMetadata` (a missing entry or missing metadata counts as clean), else `extraction_failed` (#307). Phase C does not select `no_game_data` books (an LLM pass per normalization bump is not worth it); Re-extract re-checks one. A run whose items were all dropped by schema validation can also end `no_game_data`; the review card then still shows the per-category table so the loss is visible.
- **Delete/ingest exclusion by `source_name`** (#289): files, the Chroma collection and the catalog are keyed by `source_name`, not by row, so `src/main/utils/extractionGuard.ts` holds in-process (empty after a restart) guards: a refcounted name-keyed delete claim (`beginDelete(id, name)`/`endDelete`, `rejectIfDeleting`, `rejectIfDeletingName`), `deleteBlocker`/`rejectIfNameBusyForDelete` ('import' while the row's own or any same-name ingest run is live in the registry, else 'extract' while a same-name row has `game_data_status = 'extracting'`, at most one `get`; the DB statuses uploaded/chunking/vectorizing/staged do not block by themselves, so a row stranded by a crash never blocks a sibling's DELETE after a restart), and a name-aware ingest registry (`beginIngest(id, name)`/`endIngest`, always paired in a `finally`; `isIngesting(id)`, `isIngestingName(name)`). Ingest claim holders: import (key = its row id), re-index, global manual vectorize and the global-scope `POST /api/rag/upload` (key = the row id it preassigns for `processUpload`); `MarkdownExtractor.processUpload` re-checks `isDeletingName` synchronously right before its INSERT. `DELETE /api/rag/documents/:id` refuses a global row (409 `RAG_GLOBAL_DELETE_ERROR`, after import auth; #366): global documents are deleted only by `DELETE /api/sourcebooks/:id`, and `DELETE /api/sourcebooks/:id/cache` answers 409 while the name is ingesting. DELETE, re-extract, re-index, enable, import, manual vectorize, admin `writeExpansionSafe` and startup Phase A/C check them synchronously right before the write they protect (never leave an `await` between a guard and the status write it protects). Re-extract answers 409 (`SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR`) while the row or its name is ingesting; the import pipeline re-checks `rejectIfExtracting` right before the staging write and right before `extract()`, and on a same-name 'extracting' row ends its own row `game_data_status = 'error'` (fixed text). At the first check that happens before staging is touched; at the second the import has already written `staging/<name>.md`, so only the second extractor is prevented. `vectorizeDocument` with ChromaDB unhealthy ends the row `error` ('ChromaDB is not available') for import and re-index; only the manual vectorize route opts in (`restoreStatusIfUnavailable`) to put a previous `ready` status back (no other status is restored). Startup Phase C reads the staging hash only up to the import text cap (`maxExtractedTextBytes`, as DELETE does). Startup Phase C queues at most one row per `source_name` (`pickRenormRows`: the row whose `file_hash` matches the staging hash, else the newest; the others are never claimed) and skips a name `deleteBlocker` reports busy. Deleting one of two rows that share a `source_name` hashes the shared `staging/<name>.md` (`markdownFileHash`) and re-extracts the sibling whose `file_hash` matches; any other case ends the survivor `error` with fixed text, and `<name>.json` is removed only when the staging hash equals the deleted row's. Import answers 409 while a DELETE holds its name.
- **One row per item (#357)**: non-precedence categories dedup LLM rows and join table rows on `meaningItemKey` (`meaningNameKey`, `src/shared/types/gamedata.ts`: `&`/and, punctuation, stopwords `and or other another the a an`, plural `s`, word order; first occurrence wins); the merge key must stay the same function as the LLM dedup key (`llmByKey` is last-wins). Repeated table rows are skipped for every category (`dedupeTableRows`; armor's hp/sp/covers guards are `armorTableRules`), a matched table row keeps its printed `cost`/`availability` (`tableCost`), and `parseTableItems` caps each category at `MAX_TABLE_ROWS_PER_CATEGORY`. The programs precedence key is `programNameKey` (`dedupNameKey` without whitespace, #257), used by the extractor, `dedupByPrecedence`, the S1b core-name rule and overlay collision checks: the Core table's "DNALock" and an LLM "DNA Lock" are one row, and a table match found only that way keeps the table spelling. For named stat-block categories (`NAMED_BLOCK_CATEGORIES`) the LLM prompt says not to output a row for a heading whose stat block names a different item (#257: Docling placed the AV-4 block under an "Orbital Transport" heading); items that merely share numbers stay separate. Programs rows of type `cyberdeck` are renamed to `Cyberdeck (<Poor|Standard|Excellent> Quality)` (`canonicalCyberdeckName`). Cyberware rows naming the cyberarm deck ("Cyberdeck Cyberarm Option", "Cyberarm Cyberdeck") are renamed to `Cyberdeck` (`canonicalCyberarmDeckName`, #311), and `upgradeCategories` counts those spellings as one name (`UPGRADE_VERSION` 4). The gear cross-category dedup keys claims by `gearClaimKey` (`meaningNameKey` without word breaks, so gear "DNA Lock" meets programs "DNALock", #311; programs also claim the canonical deck name) and keeps a gear row claimed only by cyberware when its own label/fields say gear (`isGearSideOfCyberwareName`: no routing label, no cyberware word, no `install`/`humanity_loss`/cyberware `type`), e.g. the 500eb gear Bug Detector next to the 100eb cyberaudio one. Claims come only from the run's categories, so a targeted re-extract that touches gear must include every costed category.
- **Startup upgrade (#358)**: Phase C also re-extracts a book whose file is current by `normalization_version` but whose `extraction_metadata.upgrade_version` is below `UPGRADE_VERSION` (`GameDataExtractor.ts`), for only the categories `upgradeCategories` (`src/main/utils/extractionUpgrade.ts`) reads from its data: `lifepath` (no lifepath entry), `programs` (Core only, a combat program without stats), every costed category (same-meaning duplicate rows). The stamp is written by a full run or a run covering every needed category (other runs keep the old value), never in checkpoints; upgrade runs and startup Phase B resumes (#364, `resumeStrandedExtraction`; any snapshot-readable stranded file resumes as a targeted run over its non-`success` categories, `phaseBResumeTargets`, so a full-coverage resume also keeps rows) pass `keepSnapshotOnFailure` (a failed, partly failed (`failed_chunks > 0`) or empty category keeps its previous items, in checkpoints too; decided from the category's own answer before gear dedup/routing, a kept category's gear claims come from its snapshot rows and a gear row routed into it is dropped and listed; when gear itself is kept, routing still runs, this run's routing drops are listed on a copy of the kept gear metadata and the kept gear rows are deduped against this run's fresh categories (#377: final merge only, kept categories do not claim against kept gear; prior drop lists validated, merged first-wins and capped at 1000)); one attempt per `UPGRADE_VERSION`, except that the stamp is withheld (retried next boot) when a needed category was kept because it failed, at most `UPGRADE_MAX_ATTEMPTS` (3) times per `UPGRADE_VERSION` (`extraction_metadata.upgrade_attempts { version, count }`; `upgradeCategories` then returns `[]`); a run in which no LLM extraction call returned a response (CLI outage: every `complete` rejected) does not count (#376), and every run stops calling the LLM once 3 calls have rejected with no response (#415, latched; settled rejections only; with 2 workers at most 4 calls start; such a run is an outage and writes nothing); the stamp decision uses the needs without the cap (`upgradeCategories(..., { ignoreAttemptCap: true })` in `readExpansionSnapshot`), so a run after the cap stamps only when it covers them. Bump `UPGRADE_VERSION` (and add the signal) instead of `NORMALIZATION_VERSION` when an extractor change needs existing files re-extracted for specific categories only.
- **Metadata invariant**: `extraction_metadata[cat].count` always equals the written array length. `reconcileExpansionMetadata` (`src/main/utils/expansionMetadata.ts`) enforces it at every write point (extractor checkpoint and final merge, admin `writeExpansionSafe`): a stale count is replaced and the old value kept in `count_corrected_from`; a `success` category left with no items becomes `suspicious`. Categories a targeted re-extract keeps from the previous file carry `carried_from_snapshot: true`. Entries are copied, never mutated (snapshot entries are frozen).
- **Disabled books stay offline (#359)**: re-extract answers 409 (`SOURCEBOOK_DISABLED_ERROR`) when the row is disabled or `<name>.json.disabled` exists. Startup Phase B parks a stranded `extracting` row of a disabled book (`parkDisabledExtracting`, `sourcebooks/startupRecovery.ts`): status from `.json.disabled` (`strandedDoneStatus`; all-empty with a non-success reconciled entry -> `extraction_failed`; unreadable -> `extraction_failed`; absent -> `pending`), and, only when the row's own `enabled = 0` and no same-name row is enabled, a stray active `<name>.json` is moved to `<name>.json.stray-<ms>` (never deleted; not loaded).

Note: The extraction command produces JSON files only. Extracted data is picked up automatically by `GameDataService` (reload after extraction) and reaches the renderer through `/api/catalog`; there is no per-category integration step in `GameDataLoader.ts`.

### Image-table recovery (#273)

Tables, stat blocks and legends that Docling sees only as pictures are rebuilt from the PDF text layer at import; the player only imports the PDF.

- **Pipeline**: `DoclingHttpConverter` (placeholder mode: absolute `## Page N` markers and `<!-- dm:pic <id> -->` tokens; chunks read one at a time by `pdfChunks`) -> mupdf text-layer child (`pdf/textlayer/`, run by `runIsolated`) -> `compose()` in a child (`recovery/compose.child.ts`) -> derived md with blocks between nonce sentinels (`<!-- dm:block <nonce> <regionId> -->`, visible `[Recovered table, PDF p.N, ... confidence]` label). Book text cannot forge sentinels or page markers (`neutraliseDoclingMd`, `safeText`). Files per book in `sourcebook-md/`: `<name>.md`, `.docling.md`, `.textlayer.json.gz`, `.regions.json` (sidecar); the PDF is kept at `<pdfs volume>/<sha256>.pdf`. Schema v35: `document_picture_regions`, `document_retrieval_checks`, `chunk_regions`, `swap_journal`. Coordinates are integer tenths of a point.
- **Versioning**: any change to compose output or to the chunk output of a nonce book bumps `RECOVERY_VERSION` (`recovery/version.ts`, 5 since #422); startup Phase R rebuilds every book at the new version from its stored companions (no Docling) and runs the retrieval self-test (`rag/SelfTest.ts`, results in `GET /api/sourcebooks/:id/recovery` and the Audit page Recovery tab).
- **Native tables (#334)**: for nonce books (`blockNonce !== null`) `parseSections(md, trackPages, normalize)` normalises each line (`normalizeNonceSection`: whitespace, `\r` before a line end, separator rows with 4+ dashes compacted; guarded, so unchanged text is not copied; the separator regex `SEP_BODY` is pinned, CWE-1333, never the `-*-{4}-*` or lazy form; the `\r` strip is `(?<!\r)\r+`, never bare `\r+` (quadratic); every separator regex runs only on lines <= `SEPARATOR_LINE_MAX_CHARS` (64 KiB), since a ~3 MB line overflows the regexp stack), so parent sections are stored normalised (`llmAssist/replace.ts` matches the raw block, then the normalised one). `chunkSections` turns Docling pipe-table runs in plain segments into table chunks: T1 (line 2 a separator) -> T3 (header carried over a `## Page N` break when the previous section ended with that table and every row has its cell count) -> T2 (>= 2 lines of >= 3 `|`); anything else is prose. A table of at most 1200 chars is one chunk with up to 300 chars of caption; a larger one is split on rows with label (<= 120) and header repeated (prefix > 600 -> left to the window). Budgets N <= 2W + 16, B <= B0 + 19200 + ceil(P/8), H <= ceil(0.25 M) + 1 MiB: `captions` -> `noCaptions` -> `off` (= the #273 output) with one fixed warning; passes record offsets only (`lastTableReport` has the numbers). Heap (#426, every codec heap fixture <= `HEAP_PER_MD_BYTE` no-GC, no allowance): `parseSections` walks with `indexOf('\n')` (no line array) and its sections are zero-copy slices of one source string, md or one normalised copy built by the batched writer (`textWriter`, 8192 parts per batch; never one large join or a whole-source replace); whitespace runs collapse only through `pushCollapsedRuns` (a kept global-regex replace result is a ~16 B/char rope); over-cap nonce lines run the three normalisation steps by hand in order (`normalizeNonceLine`, the single code site of the length rule); `chunkSections` reuses the source as `sourceText` after `matchesJoin`; recovered blocks are offsets (`findBlockSpans`, allocation-free sentinel tests); CRLF is stripped on the read Buffer (`stripCrBeforeLf`) and `markdownFileHash` hashes without a replaced copy; heading lines with `\r`/U+2028/U+2029 use the linear `headingCapture` (CWE-1333); md with more than `max(4096, len/256)` H1/H2 lines (`headingCap`; the plan's `/128` moved to `/256` by its stop rule, Core ~3.4x below; `/512` forbidden) is refused with `HEADING_CAP_ERROR` (fixed text, in SAFE_MESSAGES) on import and fails a rebuild to `error`; section paths are built only at bind time by `sectionPath(s)`. Measure with `src/main/services/recovery/__fixtures__/heapStageWorker.mts`.
- **Boilerplate (#422)**: `recovery/boilerplate.ts` ports the #273 research template rule: a region is a candidate when it has >= 3 kept lines and a research signature (unique lines folded to `[a-z0-9]`, sorted, joined by `|`) of >= 20 characters, with no unique-line cap; the grouping key is a SHA-256 of the sorted unique `normText` set; >= 4 pages and the high-grid exclusion as before. `textWords` counts letter words of 3+ characters and any token with a digit (first-copy keep and `suppressed_content_words`); a group with more than 12 unique lines (`TEMPLATE_ALWAYS_KEEP_ABOVE_LINES`) always keeps its first copy; all template high-grid checks of one compose share `COMPOSE_TEMPLATE_GRID_OPS` (spent -> not high-grid). Check a change with `npm run harness -- eval --book bc,core,nc --mode both` (0 suppressed content words per book). The research partial strip is not ported.
- **R2 attempts (#334)**: R2 waits for ChromaDB (down -> no attempt, returns), counts a file-mode attempt before rebuilding (`phaseRAttempts`, validated, fails closed), and puts the raw `phase_r_attempts`/`phase_r_skipped_version` back on rebuild `busy`, on `chroma_unavailable` only when ChromaDB is down at the re-probe, and on compose `queue_timeout`/`budget`; the transient branch puts its marker back on the same rule. A transient `convertAndCompose` throw unlinks the tmp companions, puts the marker back and counts (#430). For a docling-http converter only, Docling down, the Docling hang record, a Phase D throw this boot (`doclingFailed`) or a Phase D give-up at the current signature skip transient books uncounted (nothing written), and the first throw stops them for the boot; other converters count every throw and continue. R2 re-reads the row synchronously before its claim (skipped unless still `ready` with the same sha) and rebuilds with `expect: { pdfSha }`. A `RECOVERY_VERSION` bump re-chunks and re-embeds every R2-eligible book; md and game data are unchanged except for books whose #335 OCR cache already holds text (R2's compose reads the OCR overlay, so their md changes once and that rebuild pays one game-data re-extraction). A bump that changes compose output (e.g. #422) also changes the md of every affected book, and each such book pays one game-data re-extraction on that rebuild (accepted for #422, owner decision 2026-12-04).
- **Harness (#336)**: before trusting a new sourcebook's recovered md, run `npm run harness -- run --book <key> --pdf <path>` (or `export --companions --name <n>`: `docker compose cp` companions into `.omc/region-harness/<book>/in/`, one named file per command (`<name>.docling.md`, `<name>.textlayer.json.gz`), never a directory copy) and label its review sheet; outputs stay under the gitignored `.omc/region-harness/` (book-derived, never committed). Pure logic in `recovery/harness/`; how-to in `.omc/region-harness/HOWTO.md`.
- **Memory**: main heap is `--max-old-space-size=1024`; `recovery/caps.ts` asserts the budget at module load (9b). Whole-book work runs under `indexingSlot` (one at a time; the self-test's local part too, its network part after release), Docling under `doclingSlot`, children under `childSemaphore`; a nested acquire of the same slot throws. Keep per-book structures bounded by caps (`MAX_REGIONS_PER_BOOK` is a record cap) and measure new whole-book code against a 32 MiB md.
- **Claims**: any path that starts an extraction holds `beginIngest(id, name)` until the extraction settles (import, PATCH `/:id/enabled`, re-index, swap, Phase R); `extractStaged` re-checks the delete guards right before `extract()`. Startup Phase A/B take their scans before `listen` and resume a row only if `strandedRowIdle` holds.
- **Startup order**: S -> R1 (forced rebuilds) -> A -> B -> C -> D (#333) -> R2 (versioned rebuilds) -> R3 (self-tests) -> M -> L -> O (#335) (`server.ts` `startIife`). Every phase after C waits for the one before it; nothing waits on O.
- **Editions**: a new hash under an existing name is an edition swap (`sourcebooks/editionSwap.ts`, crash-safe via `swap_journal`); a same-hash re-upload rebuilds in place. DELETE drops the row's `committed` journal row (`new_id` match only, in the row-DELETE transaction; sibling branch: the previous edition's vectors removed by `old_id` when it has no row) and, unless a same-name import is live (synchronous `deleteBlocker` re-check), unlinks the name's `.tmp` set; Phase S replay of a `committed` row whose `new_id` row is gone unlinks the `.tmp` set and drops the row, `cleanupVectors` renames nothing for it, and a `tested` row with both ids gone rolls back (#430). A disabled book keeps `game_data_status = 'pending'` (no extraction) until enabled; enabling a pending own-staging row deletes the previous edition's `<name>.json.disabled` and extracts once.

### Re-conversion (#333)

Books converted by an older Docling or converter are re-converted from the kept PDF at startup (Phase D, `runReconversions` in `sourcebooks/startupRecovery.ts`); the player does nothing.

- **Stamps**: a full conversion writes `converter_kind`, `docling_format`, `textlayer_format`, and for docling-http output `docling_version`, `converter_version`, `textlayer_version` into the sidecar (`conversionStamp`); file-mode rebuilds carry them unchanged. An absent stamp means `CONVERSION_BASELINE` (`recovery/version.ts`, never edit it). `isSidecarCurrent` is recovery currency only; `isConversionCurrent` is conversion currency (unknown kinds fail closed).
- **When to bump** (`recovery/version.ts`): `DOCLING_SERVE_VERSION` together with the docling-serve pin in `docker-compose.yml` (a test parses the pin); `CONVERTER_VERSION` for any change under `pdf/` that changes output, Docling request options, `neutraliseDoclingMd` or the placeholder grammar; `TEXTLAYER_VERSION` for text-layer extraction changes. Conversion-side security fixes (`neutraliseDoclingMd`, `stripBase64Images`) need a `CONVERTER_VERSION` bump, not `RECOVERY_VERSION`, and never reach no-PDF, gave-up or non-docling books; compose-side fixes ride `RECOVERY_VERSION` and reach every book.
- **Fallback converter (#423)**: `PDF_CONVERTER=pdf-parse` (and the no-Docling, no-CLI fallback) is `MupdfTextConverter`: per-page text from the isolated mupdf child `pdf/pagetext.child.ts` (never mupdf in the backend; path rule `pdf/inputPath.ts`, shared with Docling; each page cleaned and passed through `neutraliseDoclingMd` before its own `## Page N`). The kind string stays `pdf-parse`; pdf-parse, pdfjs-dist and @napi-rs/canvas are gone. Its output changes bump `CONVERTER_VERSION`, which re-converts only docling-http books: `pdf-parse`-kind books keep their old md even on a same-hash re-import (`conversionReusable`); only a new hash or deleted companions re-convert them.
- **Scope and ownership**: Phase D runs only when the active converter is docling-http (`activeConverterKind()`, `pdf/index.ts`, the single home of the env precedence) and Docling answers its health probe; it takes `ready` rows with a kept `<sha>.pdf` and a conversion-stale docling-http sidecar (`phaseDOwns`), skips the ids R1 rebuilt this boot and busy names, and converts one book at a time under `beginIngest` through `convertAndCompose` with `PHASE_D_SLOT_WAIT_MS` (30 s) on `doclingSlot` (imports queue FIFO with it). It returns `claimed` (R2 skips these) and `selfTestedIds` (R3 skips these). A book with no kept PDF, or one Phase D gave up on, still gets R2 file-mode rebuilds with its old stamps.
- **Attempts**: `phase_d_attempts { signature, count }` per `conversionSignature()`, counted before converting; 3 failures or `over_cap` write `phase_d_skipped_signature` (Audit: "stopped after 3 attempts"). A Docling slot timeout (`busy`), a rebuild `busy`, a rebuild `chroma_unavailable` with ChromaDB down at the re-probe (the loop stops), Docling down or the Docling hang record before a conversion (the loop stops), and Chroma down at boot never count; a `chroma_unavailable` with ChromaDB healthy counts (`[phase-d] rebuild failed`). A converter throw counts and stops the loop for the boot whatever the after-probe says (one counted Docling throw per boot), and sets `doclingFailed` so R2 skips its docling-http transient books (#430). Every Docling probe is `doclingHealthy().catch(() => false)`. The Phase R O10 path likewise does not count a slot `busy` in `phase_r_attempts`.
- **Docling hang record (#430)**: `pdf/doclingHang.ts`, persisted as `$DATA_DIR/docling-hang.json` `{"v":1,"at":<ms>}`. Set by any docling-http conversion (import, swap, Phase D, R2) that ends in a client timeout abort, an undici headers/body timeout (found by `code` on `err`/`cause`, not retried) or a non-2xx answer after >= `TIMEOUT_MS - 60 s` (any status, checked before the 502/503 retry). Cleared by a validated 2xx chunk answer (`noteDoclingAnswered`, after the `md_content` checks), or after one boot that carried it (`endCarriedHang` after R2; a newer record of this process survives). `loadDoclingHang()` is the first statement of `startIife`. While set, Phase D and R2 skip docling-http conversions uncounted (`convertAndCompose` `stopOnDoclingHang` -> `busy` once the slot is held; Phase D checks again in its claim block). Read through an fd (`O_RDONLY|O_NOFOLLOW|O_NONBLOCK`, `fstat` regular file, <= 64 B, exact keys `v`/`at`, safe-integer `at` not in the future); anything else is ignored and removed (`[docling] hang record ignored`); written tmp `wx` 0600 + rename; never book data, fixed log text, never throws. A carried record logs `[docling] hang record carried; restart the docling container if conversions keep timing out`: restarting the docling container ends a wedge (a compose rebuild of the backend does not). A book whose own conversion always times out is capped within 2 x `PHASE_R_MAX_ATTEMPTS` - 1 boots; k such books within 6k-1 non-outage boots.
- **Cost**: a same-sha re-conversion (Phase D, O10) reuses the sidecar nonce, so unchanged Docling output gives a byte-identical md and no LLM re-extraction; game data is re-extracted only when the md changed. #332 answers are re-asked only for regions whose text changed.
- **Audit**: `GET /:id/recovery` adds booleans only (`source_pdf_kept`, `conversion_current`, `conversion_retry_stopped`, `conversion_runs_here`); `auditHelpers.ts` maps them to fixed "Source PDF" / "Conversion" phrases.

### Map ingestion (#50)

Regions that #273's classifier labels `map` become maps automatically; the player only imports the PDF.

- **Data**: schema v36 `document_maps` (title/labels/markers from the region's text-layer lines via `maps/mapMeta.ts`, the title cleaned with `cleanAndCap` (#430), `image_status` pending|ready|failed|too_large, `attempts`, `render_version`) and PNG crops at `$DATA_DIR/maps/<pdf_sha>/<region_id>.png`. Both are derived data; any change to crop output bumps `MAP_RENDER_VERSION` (`maps/version.ts`), never `RECOVERY_VERSION` (that re-extracts every book).
- **Rendering**: only `maps/mapPass.ts`, after an import commit, a rebuild (`RebuildDeps.onRebuilt`), an edition swap, and startup Phase M (after Phase D and Phase R). Passes go through `scheduleMapPass` (one at a time process-wide, import/rebuild ahead of Phase M); never call `runMapPass` directly from new code. Crops render in the isolated mupdf child `maps/render.child.ts` under `childSemaphore` with a per-pass child budget; a region failing twice at one render version stays `failed`. Never render on an HTTP request.
- **Paths and cleanup**: build map paths only with `mapPngPath`/`mapDir` (64-hex + `confinedPath`). Map files are removed by `pdfStore.releaseIfUnreferenced` (the PDF's lifecycle), the pass's stale cleanup (union of region ids over every document sharing the sha) and `sweepOrphans` at startup.
- **API**: `GET /api/maps[?q=&document_id=&limit=]`, `/:documentId/:regionId`, `/:documentId/:regionId/image`; every reader filters `status='ready' AND enabled=1`. `?q=` uses `RAGSearchService.mapRetrieve` (vector + BM25, no LLM) and has its own 60/min limiter. The GM context adds `map="<title> (<book> p.N)"` to chunks linked to a map (`mapsForChunks`).
- **Legends (#339)**: `deriveMapMeta` links in-region `#<n> <name> (page N)` lines (wrapped `(page N)` lines joined) to the marker with the same number and stores optional `name`, `ref_page`, `near` (nearest non-legend label) and `area` on that `markers_json` entry (`maps/mapLegend.ts`; at most 100 markers, no migration). Metadata is re-derived on every map pass, so a metadata change needs no `MAP_RENDER_VERSION` bump. `area` is one of `MAP_AREAS` (thirds of the marker-centre extent, never the region bbox or compass words); stray scale/grid numbers widen that extent. `src/shared/utils/mapMarkers.ts` is the only map-text cleaner (`cleanMapText`: tabs/newlines to space, lone surrogates, `stripInvisible`, collapse, trim; write side cleans, caps, then trims) and the only `markers_json` reader (`parseMapMarkers`: clamps x/y, drops any legend field that is over its cap, changed by `cleanMapText`, or on a non-marker label). Parsing is bounded (gate, 120-code-point lines, 200 entries, 300 ref lines, 200 near candidates; CWE-1333). `getGMContext(query, maxLength, { mapLegends: true })` (only the player chat query, `routes/chat.ts`) adds one escaped `<map_legend>` per map (12 entries, 700 chars, query-named entries first) only with budget left after every plain item; without the option no markers query runs. The Maps window draws marker rings and a Locations list (React text only).

### LLM region escalation (#332)

Low-confidence recovered regions (`lines_low`, `table_medium` of an LLM class) are rebuilt by the Claude CLI in the background; the player does nothing.

- **Queue** (`recovery/llmAssist/queue.ts`): one FIFO, its own `LLMClient` with `maxRetries: LLM_ASSIST_CLI_RETRIES` (0), so every CLI run (asks and the classification of replaced chunks, via `ReplaceDeps.classifyLlm`) is paid for by one `takeAsk`/`takeDayAsk`. Caps: `LLM_ASSIST_MAX_ASKS_PER_DOC` (600), `LLM_ASSIST_MAX_ASKS_PER_DAY` (400); either set to 0 is the off switch. Never ask during, or within 120 s of, a GM chat request (`gmActivity`). Import/re-index chunk classification (`vectorizeDocument`, #340) has its own controls: only chunks with `content_type` NULL count, the same off switch, a per-run call ceiling `LLM_CLASSIFY_MAX_CALLS_PER_IMPORT` (200) and a per-UTC-day budget `LLM_CLASSIFY_MAX_CALLS_PER_DAY` (2000, table `llm_classify_day_calls`) reserved all or nothing, so a document is refused before any call (fixed log; the import completes); the off check runs before planning, and whole-doc call counts stay ceil(pending/50) because items are bounded (#436); own `maxRetries: 0` client; a malformed `LLM_ASSIST_MAX_ASKS_*`/`LLM_CLASSIFY_MAX_CALLS_*` means 0. Started by `scheduleRegionAssist` after `endIngest` (import, re-index, enable, swap) and by startup Phase L (after Phase M). A `cli_unavailable` pause arms a probe (#416): one fixed `PROBE_PROMPT` call paid by `takeDayAsk`, first after `LLM_ASSIST_PROBE_MS` (15 min), the delay doubling per probe that reaches the CLI up to `LLM_ASSIST_PROBE_MAX_MS` (6 h) and reset only by a region JSON answer; GM activity or a claimed extraction re-arms with the same delay, a refused day ask waits for the next UTC midnight; `{"ok":true}` resumes the queue, caches prose held at a not_json pause as `failed/not_json`, and re-opens each current-key `failed/cli_error` row at most once per process (`reopenOutageFailures`, also at Phase L). #436: classification items are <= `CLASSIFY_ITEM_MAX_BYTES` (4094 B serialized, so 50 fit the 200 KiB `CLASSIFY_PROMPT_MAX_BYTES` client) and batches are packed by the bytes `sanitizePrompt` measures (`planClassifyBatches`, `rag/classifyBatches.ts`, <= the client cap, `LLM_ASSIST_CLIENT_MAX_PROMPT_BYTES` 64 KiB on the live path, <= 50 items); an over-cap batch (never expected) is skipped before any charge on the live path, while on the whole-doc path its reserved call is forfeited (reservation is all or nothing, never refunded); a batch failure logs a fixed reason word (`size` | `cli` | `parse`), never `err.message`; answers apply only integer in-batch ids (first duplicate wins); step-7 classification takes no day ask and makes no call while the queue is `cli_unavailable` (`ApplyOptions.cliUnavailable`; those chunks stay NULL until a re-index or import); a held prose region is not re-asked in-process (matched on doc and hash; held prose is never persisted, so 1-2 persistently-prose regions are re-asked once per boot), and a JSON answer drops same-hash held entries before the flush; recovery keeps per-region attempts; the queue pauses only for GM chat and a claimed extraction. Never call the CLI on an HTTP request.
- **Guard** (`guard.ts`): an answer is accepted only if it reorders the region's own whole lines into one table (same folded tokens, left-to-right cells, top-to-bottom rows); the stored cells are the original line texts, never the model's text. The model's `class` is discarded.
- **Cache**: `region_llm_answers` keyed by (content hash, prompt version, model); an accepted answer is never re-asked. Bump `PROMPT_VERSION` (`prompt.ts`) when the prompt changes; that re-asks only rejected/failed regions.
- **Overlay**: `compose()` takes `llmOverlay`; an answer is substituted only when the region's `kept_hash` equals its `content_hash` and text is conserved. An empty overlay is byte-identical, so overlay changes never bump `RECOVERY_VERSION`. Regions recovered before v37 have `kept_hash` NULL: their answers apply after the book's next file-mode rebuild (re-index or Phase R).
- **Replacement** (`replace.ts`, `journal.ts`): patches only the block's chunks (md, parent section, vectors), under `beginIngest` + `indexingSlot`, with `docLive` re-checked synchronously before every write. Chroma adds/deletes go through `llm_patch_journal`, replayed at the next apply or Phase L; a journal row of a deleted document removes its vectors by `document_id` (`committed`: a refusal keeps the row; `pending`: best effort) (#430). Any path that deletes a `documents` row calls `sweepOrphanAnswers`.

### OCR of no-text regions (#335)

A picture region compose leaves class `unknown` / outcome `no_text` (no text-layer line) is OCR'd from the kept PDF; the player does nothing.

- **Module** `recovery/ocr/`: pure pre-filter (`prefilter.ts`: art and map-like crops never reach the engine; map-like is #421), self-check (`selfCheck.ts`: confidence >= 60, >= 3 words, else `ocr_*` rejected), reply validation (`reply.ts`, shape first), run budget (`budget.ts`), and the isolated child `ocr.child.ts` (mupdf gray crop at 300 DPI, longest side 2400 px, then tesseract.js 7.0.0 WASM; 512 MiB heap, `OCR_RSS_CAP_BYTES`, empty cwd `$DATA_DIR/ocr-tmp`, writes no file). The parent always recomputes accept/reject.
- **Offline**: local `langPath` from `@tesseract.js-data/eng` (`4.0.0_best_int`), `cacheMethod: 'none'`, crops passed as a `Buffer`, and a `fetch` stub that rejects (`ocrWorker.ts` in the worker thread, the child entry in its main thread). Exact pins in package.json; a test compares them with `version.ts`.
- **Cache** (v38): `region_ocr_results` (crop hash + engine key, accepted|rejected only, an accepted row never overwritten) and `region_ocr_regions` (pdf sha, region id, engine key). Cleaned by `sweepOrphanOcr` beside every `sweepOrphanAnswers` and by `removeOcrFor` in `pdfStore.releaseIfUnreferenced`. `OCR_VERSION` (render, pre-filter, self-check, PSM) is part of `OCR_ENGINE_KEY`: a bump re-runs OCR via Phase O, never `RECOVERY_VERSION`.
- **Compose**: one overlay source `ocrOverlayForPdf` (shares `LLM_ASSIST_OVERLAY_MAX_BYTES`, LLM first, in parent and child) for import, Phase D and file mode; the block is `[Recovered text (OCR), PDF p.N, low confidence]`, outcome `text_ocr`, never a table, never counted as emitted for template suppression. An empty overlay is byte-identical. Import and Phase D run an OCR pass after the first compose on a separate `ImportScheduler` (`OCR_IMPORT_BUDGET_MS`, same `childSemaphore`; its reasons never reach the sidecar) and compose once more only when it accepted new text, into `<name>.md.tmp.ocr` + `staging/<name>.md.tmp.ocr`, renamed both or the conversion fails (a crash leftover is swept at Phase S).
- **Phase O** (last, claim-free, low priority behind import passes, re-checks row, sha, busy name and `<sha>.pdf` before each write) only caches text for existing books; it is applied at the book's next natural compose (re-index, Phase R, Phase D, re-import), which changes the md once and pays one LLM game-data re-extraction (A9, owner decision). Never on an HTTP request.
- **Off switch**: `OCR_MAX_REGIONS_PER_BOOK` (engine runs per book per pass, default 200, clamped to 1000; `0` = no render, no child). Audit (`GET /:id/recovery`) adds `ocr` counts only.

### Error Hierarchy

`src/shared/errors.ts` — `AppError` base with subclasses: `ValidationError` (400), `NotFoundError` (404), `ConflictError` (409), `PayloadTooLargeError` (413), `ServiceUnavailableError` (503). Server error handler uses class-based whitelist + message whitelist to prevent info leaks.

### Input Validation

`src/shared/schemas/character-library.ts` — Ajv JSON schema validation for character data. Used by `CharacterManager` for create/update operations.

### Security Hardening

- CORS with explicit origin whitelist (from `ALLOWED_ORIGINS` env var, normalised by `parseAllowedOrigins`, shared with the origin guard)
- Request origin guard (#319, `src/main/middleware/requestOrigin.ts`), mounted right after `cors()` and before `express.json`, every limiter, router, `/health` and static: raw `Host` hostname must be localhost/127.0.0.1/[::1], an `ALLOWED_ORIGINS` hostname or an `ALLOWED_HOSTS` entry (403 `Host not allowed`); `/api` requests with `Sec-Fetch-Site` cross-site/same-site/unknown and a non-allowlisted Origin, and any non-GET/HEAD/OPTIONS request whose Origin is neither allowlisted nor same-origin (scheme from `req.socket.encrypted`) or that has no Origin and a cross-site `Sec-Fetch-Site`, get 403 `Cross-origin request rejected`. Header-less clients (curl, supertest, healthcheck) pass. Never read `req.hostname`, `req.protocol`, `req.secure` or `X-Forwarded-*` there (`trust proxy` makes them attacker-settable). Non-localhost deployments: direct by name -> `ALLOWED_HOSTS`; Host-preserving proxy -> `ALLOWED_ORIGINS=<public origin>`; Host-rewriting proxy -> both; an https origin behind TLS termination is always listed in `ALLOWED_ORIGINS`. Rejection log lines are fixed text, throttled to one per reason per minute; compose `logging:` rotates at 10m x 3. `GET /api/chat/:campaignId/export-training-data` has its own limiter (`trainingExportRateLimit`)
- CSP, HSTS, X-Content-Type-Options, X-Frame-Options headers
- Tiered rate limiting (env defaults): general 500/min, read 300/min, write 100/min, LLM 20/min
- 64kb body size limit, UUID validation on route params
- `trust proxy` (#273, O20): rate-limit keys and `req.ip` trust `X-Forwarded-For` only for `TRUST_PROXY_HOPS` hops (default 0, max 10; an invalid value logs `[server] TRUST_PROXY_HOPS invalid, using 0`), so a direct client cannot spoof its address
- Sanitized error responses (no stack traces in production)
- Global-scope `/api/rag` writes require the import token when `ADMIN_TOKEN` is set (`src/main/middleware/importAuth.ts`); this only protects deployments that do not ship `VITE_ADMIN_TOKEN` in the SPA bundle
- Unauthenticated sourcebook metadata (#359): `/api/sourcebooks/:id/status` and `/extraction-summary` return counts, the status enum and fixed text only (`projectStatusMetadata`, `projectSummaryMetadata` in `utils/expansionMetadata.ts`): reasons outside the exported templates become a fixed fallback, `derived_fields` is allowlisted, warning/drop arrays are `{}` x length (max 1000), names and `normalization_warnings` are dropped. A new reason template or derived field must be added there. The admin `expansion-metadata` route keeps the full metadata.

### GitHub Repository

Remote: `git@github.com:ByteMyProxy/DAEMON-MASTER-TTRPG.git`

**Note**: Local directory is `Daemon-Master` but GitHub repo name is `DAEMON-MASTER-TTRPG`. Use `DAEMON-MASTER-TTRPG` in all GitHub API calls.

## Workflow

For complex features: `/hl-research` -> `/hl-plan` -> `/hl-review` -> `/hl-implement` -> `/hl-ship`

Or use the orchestrator: `/from-issue <number>` (sequences all phases automatically)

Unattended epic run: `/from-epic <epic-number> [--dry-run] [--security-budget <n>]` runs `/from-issue <child> --auto` for each child in dependency order. Start from a clean master; type the `/goal` line it prints once when asked. That goal is satisfied by the run's own result file, `.omc/state/epic-<N>-result.json` (outcome `done`, `needs_human` or `halt`), so a run always ends by itself. The ultragoal plan (`epic-<N>`) and `.omc/state/epic-<N>-ledger.json` are bookkeeping for resuming; ultragoal checkpoints are best-effort (they reject any `/goal` that is not the plan's aggregate objective), so ultragoal status is not the definition of done. PRs merge automatically. Children that need a human decision are parked (`status:blocked`, with the reason). The batch review `.omc/state/batch-review/epic-<N>.md` starts with a status block (`READY_TO_CLOSE`, `NEEDS_HUMAN` or `HALTED`, PRs, issues created, items owed by you) and holds the epic security audit, deferred manual checks and ranked assumptions. The final review gate is bounded (2 rounds, integration seams only, a decided-findings ledger; leftover findings are recorded as accepted with findings, never as an approval). Follow-up issues are created as findings are triaged, labelled `epic-<N>-followup`; cheap understood fixes are made in the run instead. The run never closes the epic; you close it after the owed checks. Declare dependencies in `.omc/state/<slug>-issues.json` (`depends_on`), not by checklist order. Halts on a red master or an unresolved security finding.

### Runtime verification (container)

For changes that must be checked against the live app (extraction, catalog, UI), including unattended `--auto` runs. The production container is `localhost:3000`; never use the dev server on 3001.

- **Rebuild and start**: `task docker:build` (local Taskfile, not tracked; runs `npm run build` under Node 22, then `docker compose up -d --build`). Run it in the background with a 15-minute limit. Ready when `curl -sf localhost:3000/api/catalog/version` succeeds.
- **Never interactive**: never run `claude login` or any command that waits for input. If the container's Claude CLI session is not logged in, stop and park or report with that as the reason.
- **Re-extraction**: upload through `POST /api/sourcebooks/import` with the token from `docker compose exec daemon-master printenv ADMIN_TOKEN`; never print or log the token. Poll `GET /api/sourcebooks/:id/status` with a limit (about 20 minutes), then check `GET /api/catalog?category=<category>` returns a non-zero count of items that pass the validator.
- **UI checks (Playwright MCP)**: read-only against the live container. Browse and screenshot; do not submit forms that create characters or campaigns on the real data volume unless the run cleans them up. Save screenshots under `.omc/state/batch-review/`.
- **Values vs the PDF**: use the `pdf-rules-lookup` skill and compare against chunks whose filename is the PDF only (JSON-derived chunks are not authoritative). A mismatch parks the issue. A match is still listed in the batch review as a spot-check.
- **Human PDF validation** (for example the armor table) cannot happen unattended: defer it to the batch review and list it first.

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
- **RTG Homebrew Content Policy** (https://rtalsoriangames.com/homebrew-content-policy/): never commit text, tables or stat blocks copied from R. Talsorian books (docs, SCHEMA.md examples, agent prompts, tests, fixtures). Name the rule, summarise it in your own words and cite the PDF page (PDF page numbering, the same as a chunk's `pages=`); exact values come at runtime from the player's imported PDF (RAG chunks) or catalog rows. Examples and fixtures use invented `[EXAMPLE]` data. The required disclaimer lives in NOTICE, README and Settings > About (`src/renderer/lib/legalNotice.ts`, wording pinned by its test).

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
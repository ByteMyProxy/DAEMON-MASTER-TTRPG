// Must be the first import: ES module imports are hoisted and evaluated before any statement
// in this file, so module-level reads of process.env (e.g. DATA_DIR in .env) only see values
// loaded by a side-effect import that runs first.
import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import fs from 'fs/promises';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { DatabaseService } from './services/database/sqlite.js';
import { CampaignManager } from './services/campaign/CampaignManager.js';
import { CharacterManager } from './services/character/CharacterManager.js';
import { afterRestore } from './services/campaign/afterRestore.js';
import { tableRules } from './services/campaign/tableRules.js';
import { SessionManager } from './services/campaign/SessionManager.js';
import { ChromaDBService } from './services/rag/chromadb.js';
import { PDFExtractor } from './services/pdf/PDFExtractor.js';
import { HEADING_CAP_ERROR, MarkdownExtractor } from './services/markdown/MarkdownExtractor.js';
import { VectorizationService } from './services/rag/VectorizationService.js';
import { LLMClient } from './services/llm/LLMClient.js';
import { EntityExtractor } from './services/rag/EntityExtractor.js';
import { RAGSearchService } from './services/rag/RAGSearchService.js';
import { HyDEService } from './services/rag/HyDEService.js';
import { QueryDecompositionService } from './services/rag/QueryDecompositionService.js';
import { RerankService } from './services/rag/RerankService.js';
import { CombatService } from './services/combat/CombatService.js';
import { EncounterService } from './services/combat/EncounterService.js';
import { EnemyTurnService } from './services/combat/EnemyTurnService.js';
import { TurnUndoService } from './services/combat/TurnUndoService.js';
import { setDiceSource } from '../shared/dice/index.js';
import { oneOperation, turnDice } from './utils/turnDice.js';
import { PlaceService } from './services/world/PlaceService.js';
import { StreetEncounterService } from './services/combat/StreetEncounterService.js';
import encounterRoutes from './routes/encounters.js';
import { ReputationService } from './services/reputation/ReputationService.js';
import { CognitiveRenderingService } from './services/rendering/CognitiveRenderingService.js';
import { ConsequenceService } from './services/consequences/ConsequenceService.js';
import { NetrunningService } from './services/netrunning/NetrunningService.js';
import { MissionService } from './services/missions/MissionService.js';
import { GameDataService } from './services/GameDataService.js';
import { CorrectionStoreService } from './services/CorrectionStoreService.js';
import { GameDataExtractor, NORMALIZATION_VERSION, UPGRADE_VERSION } from './services/GameDataExtractor.js';
import { statBlockPages } from './services/sourcebooks/statBlockPages.js';
import { CATEGORY_ERROR, type CatalogCategory } from '../shared/types/gamedata.js';
import { InventoryService } from './services/inventory/InventoryService.js';
import { LivingService } from './services/inventory/LivingService.js';
import { BarterService } from './services/market/BarterService.js';
import { NightMarketService } from './services/market/NightMarketService.js';
import { waitForChromaDB } from './services/rag/chromaReady.js';
import { reloadAndSync } from './services/rag/gameDataSync.js';
import v8 from 'v8';
import { BACKEND_BASELINE_HEAP_MB, LLM_ASSIST_CLI_RETRIES, LLM_ASSIST_CLIENT_MAX_PROMPT_BYTES, MiB, RECOVERY_PARENT_HEAP_MAX } from './services/recovery/caps.js';
import { CLASSIFY_PROMPT_MAX_BYTES } from './services/recovery/llmAssist/budget.js';
import {
  bootSequence, runForceRebuilds, runPhaseSSync, runReconversions, runSelfTestsOnly, runVersionedRebuilds, startPhaseSAsync, strandedRowIdle, parkDisabledStaged,
  parkDisabledExtracting, readDisabledExpansion,
  type PhaseSAsync, type PhaseSResult, type StartupDeps,
} from './services/sourcebooks/startupRecovery.js';
import { DIRS, extractStaged, mapDepsFor, pdfStoreFor, pipelineHooks, runSelfTestFor } from './services/sourcebooks/importPipeline.js';
import { confinedPath } from './services/sourcebooks/dirs.js';
import { runPhaseM, scheduleMapPass } from './services/maps/mapPass.js';
import { doclingBaseUrl } from './services/pdf/DoclingHttpConverter.js';
import { endCarriedHang, loadDoclingHang } from './services/pdf/doclingHang.js';
import { configureRegionAssist, liveExtraction, regionAssistStatus, runPhaseL } from './services/recovery/llmAssist/queue.js';
import { runPhaseO } from './services/recovery/ocr/ocrPass.js';
import { ValidationError, NotFoundError, AppError } from '../shared/errors.js';
import campaignRoutes from './routes/campaigns.js';
import sessionRoutes from './routes/sessions.js';
import ragRoutes from './routes/rag.js';
import gameRoutes from './routes/game.js';
import renderingRoutes from './routes/rendering.js';
import consequenceRoutes from './routes/consequences.js';
import { createNetrunningRouter } from './routes/netrunning.js';
import missionRoutes from './routes/missions.js';
import characterRoutes from './routes/characters.js';
import sourcebookRoutes from './routes/sourcebooks.js';
import mapRoutes from './routes/maps.js';
import worldRoutes from './routes/world.js';
import { WorldReader } from './services/world/WorldReader.js';
import adminRoutes from './routes/admin.js';
import inventoryRoutes from './routes/inventory.js';
import catalogRoutes from './routes/catalog.js';
import chatRoutes from './routes/chat.js';
import { ChatService } from './services/chat/ChatService.js';
import { NpcService } from './services/npc/NpcService.js';
import { IntelService } from './services/intel/IntelService.js';
import { IpService } from './services/IpService.js';
import { buildSkillCatalogMap, resolveCatalogSkill } from '../shared/rules/improvement.js';
import { SessionBeatService } from './services/SessionBeatService.js';
import npcRoutes from './routes/npcs.js';
import intelRoutes from './routes/intel.js';
import ipRoutes from './routes/ip.js';
import beatsRoutes from './routes/beats.js';
import beatChartRoutes from './routes/beat-chart.js';
import { getDataDir } from './utils/dataDir.js';
import { isDeleting, isDeletingName, deleteBlocker } from './utils/extractionGuard.js';
import {
  claimForRenorm, phaseBPlan, readStrandedExpansion, pickRenormRows, readStagingHash, resumeStrandedExtraction,
  runOutageRetries, runRenormJob, outageRetryCandidate, resumeStagedExtraction, type PhaseCState, type RenormJob,
} from './utils/startupExtraction.js';
import { STAGING_MISSING_MESSAGE, gameDataMessageUpdate } from './utils/expansionMetadata.js';
import { sanitizeLog } from './utils/sanitizeLog.js';
import { detectPrlimit } from './utils/prlimit.js';
import { createRequestOriginGuard, parseAllowedHosts, parseAllowedOrigins } from './middleware/requestOrigin.js';

// I-4: Typed service request interface (replaces `any` on req)
export interface ServiceRequest extends Request {
  services: {
    db: DatabaseService;
    campaignManager: CampaignManager;
    sessionManager: SessionManager;
    chromadb: ChromaDBService;
    pdfExtractor: PDFExtractor;
    markdownExtractor: MarkdownExtractor;
    vectorService: VectorizationService;
    llmClient: LLMClient;
    entityExtractor: EntityExtractor;
    ragSearch: RAGSearchService;
    combatService: CombatService;
    encounterService: EncounterService;
    enemyTurnService: EnemyTurnService;
    turnUndoService: TurnUndoService;
    reputationService: ReputationService;
    placeService: PlaceService;
    streetEncounterService: StreetEncounterService;
    renderingService: CognitiveRenderingService;
    consequenceService: ConsequenceService;
    missionService: MissionService;
    characterManager: CharacterManager;
    gameDataService: GameDataService;
    gameDataExtractor: GameDataExtractor;
    correctionStore: CorrectionStoreService;
    inventoryService: InventoryService;
    livingService: LivingService;
    nightMarketService: NightMarketService;
    barterService: BarterService;
    chatService: ChatService;
    extractionLlmClient: LLMClient;  // high-rate-limit client (60 req/min) for batch LLM operations
    netrunningService: NetrunningService;
    npcService: NpcService;
    intelService: IntelService;
    ipService: IpService;
    sessionBeatService: SessionBeatService;
    worldReader: WorldReader | null;  // #25: null under tests
  };
}

// H-1: UUID format validation for route parameters (#438: one copy, in src/shared/utils/uuid.ts)
export { isValidUUID } from '../shared/utils/uuid.js';

const app = express();
app.disable('x-powered-by'); // nosemgrep: helmet_header_x_powered_by -- this call IS the mitigation: Express no longer sends X-Powered-By
const PORT = parseInt(process.env.PORT || '3000', 10);

// #273 (O20, F8-3): `trust proxy` comes from TRUST_PROXY_HOPS (default 0, max 10). With 0, req.ip and every
// rate-limit key come from the socket, so X-Forwarded-For from a direct client is ignored.
export function parseTrustProxyHops(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 0;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    if (n <= 10) return n;
  }
  console.warn('[server] TRUST_PROXY_HOPS invalid, using 0');
  return 0;
}
app.set('trust proxy', parseTrustProxyHops(process.env.TRUST_PROXY_HOPS));

// TIER 1 Fix #6: CORS Validation - Explicit origin whitelist. #319: entries are normalised to scheme://host[:port]
// by the helper the origin guard uses too; ignored entries are only counted, never logged.
const { origins: allowedOrigins, dropped: droppedOrigins } = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
if (droppedOrigins > 0) {
  console.warn(`[origin-guard] ALLOWED_ORIGINS: ${droppedOrigins} entries ignored (not an http(s) origin)`);
}
const allowedHosts = parseAllowedHosts(process.env.ALLOWED_HOSTS);
const droppedHosts = (process.env.ALLOWED_HOSTS ?? '').split(',').filter(s => s.trim() !== '').length - allowedHosts.length;
if (droppedHosts > 0) {
  console.warn(`[origin-guard] ALLOWED_HOSTS: ${droppedHosts} entries ignored (not a hostname)`);
}
const corsOptions: cors.CorsOptions = {
  origin: allowedOrigins,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization']
};
app.use(cors(corsOptions));

// #319: Host allowlist (DNS rebinding), Fetch-Metadata on /api, Origin on non-safe methods. Before body parsing,
// every limiter and route, /health and static included.
app.use(createRequestOriginGuard({ allowedOrigins, allowedHosts }));

// M-3: Tighter body size limit (no endpoint needs more than 64kb)
app.use(express.json({ limit: '64kb' }));

// Security headers (TIER 1 Fix #2 + L-1, L-2, L-3 hardening)
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; " +
    "script-src 'self'; " +
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +  // L-3: Required by Tailwind CSS + Google Fonts
    "img-src 'self' data:; " +
    "font-src 'self' https://fonts.gstatic.com; " +
    "connect-src 'self'; " +
    "object-src 'none'; " +
    "base-uri 'self'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  // L-2: Disable deprecated XSS auditor (CSP provides protection)
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // L-1: HSTS for reverse proxy deployments — only set over HTTPS to avoid poisoning
  // plain-HTTP clients (Tailscale, localhost) into upgrade loops with no TLS server.
  if (_req.secure || _req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// TIER 1 Fix #1: Rate Limiting (general)
// Defaults tuned for single-user self-hosted deployment (chat-heavy workload).
const generalRateLimit = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '60000', 10),
  max: parseInt(process.env.RATE_LIMIT_MAX || '500', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please slow down' }
});

// M-4: Stricter write rate limit for mutation endpoints
const writeRateLimit = rateLimit({
  windowMs: 60000,
  max: parseInt(process.env.RATE_LIMIT_WRITE_MAX || '100', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many write requests, please slow down' }
});

const readRateLimit = rateLimit({
  windowMs: 60000,
  max: parseInt(process.env.RATE_LIMIT_READ_MAX || '300', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many read requests, please slow down' }
});

// SEC-4: Stricter rate limit for LLM-backed endpoints (chat + netrunning/mission generation)
const llmRateLimit = rateLimit({
  windowMs: 60000,
  max: parseInt(process.env.RATE_LIMIT_LLM_MAX || '20', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many LLM requests, please slow down' }
});

// #289: a sourcebook DELETE can start an LLM survivor re-extraction. Own instance with the LLM max, so DELETEs do not
// spend the shared chat/NPC/netrunning/missions budget.
const sourcebookDeleteRateLimit = rateLimit({
  windowMs: 60000,
  max: parseInt(process.env.RATE_LIMIT_LLM_MAX || '20', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many delete requests, please slow down' }
});

// #319: GET /api/chat/:campaignId/export-training-data is a read; own instance with the write max (it used to spend
// writeRateLimit), so export GETs never drain the write budget.
const trainingExportRateLimit = rateLimit({
  windowMs: 60000,
  max: parseInt(process.env.RATE_LIMIT_WRITE_MAX || '100', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many export requests, please slow down' }
});

app.use('/api', generalRateLimit);

// L-4: Request logging with sanitized paths (strip control characters)
app.use((req: Request, _res: Response, next: NextFunction) => {
  const sanitizedPath = req.path.replace(/[\x00-\x1f\x7f]/g, '');
  console.log(`${req.method} ${sanitizedPath}`);
  next();
});

// Vitest sets NODE_ENV=test (vitest.config.ts also pins it). Skip best-effort import-time work that
// reaches outside the process (ChromaDB) or resumes jobs from the database, so test files that
// import this singleton neither touch a real index nor run startup scans unexpectedly (#262).
const isTestRun = process.env.NODE_ENV === 'test';

// #437: detect /usr/bin/prlimit once at boot (compose child address-space cap); one fixed log line when absent
if (!isTestRun) detectPrlimit();

// Initialize services
const db = new DatabaseService();
const correctionStore = new CorrectionStoreService(db);
const gameDataService = new GameDataService(correctionStore);
gameDataService.init();
const inventoryService = new InventoryService(db, gameDataService);
const livingService = new LivingService(db, inventoryService);
const campaignManager = new CampaignManager(db, getDataDir(), inventoryService);
const characterManager = new CharacterManager(db, inventoryService);
const encounterService = new EncounterService(db);
const combatService = new CombatService(db, campaignManager, gameDataService, getDataDir(), inventoryService, encounterService);
const reputationService = new ReputationService(db, campaignManager);
const placeService = new PlaceService(campaignManager); // #636
const renderingService = new CognitiveRenderingService(db, campaignManager);
const consequenceService = new ConsequenceService(campaignManager);

const chromadb = new ChromaDBService(
  process.env.CHROMADB_URL || 'http://localhost:8000'
);
// Background: heartbeat ChromaDB + start Ollama model pull (non-blocking)
if (!isTestRun) {
  chromadb.initialize().catch(err =>
    console.warn('[Server] ChromaDB initialization warning:', err instanceof Error ? err.message : String(err))
  );
}

const pdfExtractor = new PDFExtractor(db, {
  pdfDir: process.env.PDF_DIR || './pdfs',
  maxFileSizeMB: parseInt(process.env.MAX_PDF_SIZE_MB || '200', 10),
  maxPageCount: parseInt(process.env.MAX_PAGE_COUNT || '1000', 10),
  maxExtractedTextMB: parseInt(process.env.MAX_EXTRACTED_TEXT_MB || '500', 10)
});

const markdownExtractor = new MarkdownExtractor(db, {
  maxFileSizeMB: parseInt(process.env.MAX_MARKDOWN_SIZE_MB || '200', 10),
  maxExtractedTextMB: parseInt(process.env.MAX_EXTRACTED_TEXT_MB || '500', 10)
});

const DEFAULT_EXTRACTION_TIMEOUT_MS = 300_000; // 5 min
const MIN_EXTRACTION_TIMEOUT_MS = 10_000;      // 10 sec floor
const MAX_EXTRACTION_TIMEOUT_MS = 1_800_000;   // 30 min ceiling

function parseExtractionTimeout(): number {
  const raw = process.env.CLI_GAME_DATA_TIMEOUT_MS;
  if (raw == null) return DEFAULT_EXTRACTION_TIMEOUT_MS;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < MIN_EXTRACTION_TIMEOUT_MS || parsed > MAX_EXTRACTION_TIMEOUT_MS) {
    console.warn(
      `[server] CLI_GAME_DATA_TIMEOUT_MS="${raw}" is invalid (must be ${MIN_EXTRACTION_TIMEOUT_MS}–${MAX_EXTRACTION_TIMEOUT_MS}). ` +
      `Falling back to ${DEFAULT_EXTRACTION_TIMEOUT_MS} ms.`
    );
    return DEFAULT_EXTRACTION_TIMEOUT_MS;
  }
  return parsed;
}

const GAME_DATA_CLI_TIMEOUT_MS = parseExtractionTimeout();
const extractionLlmClient = new LLMClient({ rateLimitMaxRequests: 60, maxPromptBytes: 200 * 1024, cliTimeout: GAME_DATA_CLI_TIMEOUT_MS });
// #340: whole-document chunk classification gets its own client. `maxRetries: 0`, so one reserved call is one CLI run
// (the per-run ceiling and the daily budget bound every run); 30/min, half the extraction client's 60, because both
// spawn the same local CLI during an import and classification must not crowd out game-data extraction.
const classifyLlmClient = new LLMClient({ rateLimitMaxRequests: 30, maxPromptBytes: CLASSIFY_PROMPT_MAX_BYTES, cliTimeout: GAME_DATA_CLI_TIMEOUT_MS, maxRetries: 0 });
const vectorService = new VectorizationService(chromadb, db, gameDataService, extractionLlmClient, classifyLlmClient);

// Non-blocking startup sync — runs after ChromaDB is ready (#253: waits for it first; the catalog is already loaded,
// so no reload). syncGameData never rejects and waitForChromaDB resolves a boolean; the catch is defence in depth.
if (!isTestRun) {
  void waitForChromaDB(chromadb)
    .then(ok => {
      if (ok) return vectorService.syncGameData();
      console.warn('[Server] ChromaDB not reachable at startup; game data index not synced');
      return undefined;
    })
    .catch(() => console.warn('[Server] Startup game data sync failed'));
}

const llmClient = new LLMClient();
const hydeLlmClient = new LLMClient({ rateLimitMaxRequests: 10 });
const hydeService = new HyDEService(hydeLlmClient);
const decompositionLlmClient = new LLMClient({ rateLimitMaxRequests: 5 });
const decompositionService = new QueryDecompositionService(decompositionLlmClient);
const rerankerService = new RerankService();
rerankerService.initialize();
const sessionManager = new SessionManager(db, campaignManager, getDataDir(), llmClient);
const entityExtractor = new EntityExtractor(llmClient, db);
const ragSearch = new RAGSearchService(vectorService, db, hydeService, decompositionService, rerankerService);
const chatService = new ChatService(db, llmClient, ragSearch, sessionManager);
// #472: the routes' CombatService, so Black ICE brain damage and fire share its one player hit writer
const netrunningService = new NetrunningService(db, campaignManager, llmClient, gameDataService, getDataDir(), combatService, encounterService);
// #787: the player waits for these answers, so one try and a short timeout; whoever gets none plays the Turn by hand
const streetEncounterService = new StreetEncounterService(campaignManager, netrunningService, encounterService, gameDataService, chatService, inventoryService); // #638
const enemyTurnService = new EnemyTurnService(db, combatService, encounterService, gameDataService, chatService, netrunningService, new LLMClient({ maxRetries: 0, cliTimeout: 60_000, rateLimitMaxRequests: 20 }));
// #789: an undo that a crash cut off is done before anything else reads the campaign
const turnUndoService = new TurnUndoService(db, getDataDir());
turnUndoService.resume();
for (const id of sessionManager.resumeRestores()) { // #812: likewise a restore
  await afterRestore(id, { campaignManager, combatService, encounterService, inventoryService }).catch(() => { console.error('[session] the work after a finished restore failed'); });
}
setDiceSource(turnUndoService.roll);
const npcService = new NpcService(db, llmClient, gameDataService);
const nightMarketService = new NightMarketService(db, campaignManager, gameDataService, inventoryService, npcService);
// #122: the host's answer is waited for, like an enemy's Turn
const barterService = new BarterService(combatService, inventoryService, livingService, npcService, new LLMClient({ maxRetries: 0, cliTimeout: 60_000, rateLimitMaxRequests: 20 }), (id) => tableRules(db, id));
sessionManager.onGameOver = (campaignId) => nightMarketService.sessionOver(campaignId); // #121
const intelService = new IntelService(db);
// Merged catalog (base + expansions + corrections) on every spend, so IP costs follow corrections.
const ipService = new IpService(db, {
  resolveSkill: (name) => resolveCatalogSkill(buildSkillCatalogMap(gameDataService.getAll().skills), name),
  economy: () => gameDataService.getEconomy(),
});
const sessionBeatService = new SessionBeatService(db);
const missionService = new MissionService(db, campaignManager, llmClient, gameDataService, inventoryService);
// gameDataService is optional in the constructor signature but REQUIRED here: without it the extractor
// silently seeds no catalog names into its RAG retry queries (#250).
const gameDataExtractor = new GameDataExtractor(db, extractionLlmClient, vectorService, gameDataService,
  { statBlockPages: (id) => statBlockPages(db, id) }); // #634

// #273 (O9, plan §5.6): the startup recovery deps; Phase S runs synchronously in `bootSequence` at the end of this
// module, then the IIFE below (forceRebuild rebuilds first, Phase A..C, #333 Phase D re-conversions, then Phase R
// parts 2-3, Phase M, Phase L, then the #335 Phase O OCR cache pass), then listen.
const startupDeps: StartupDeps = {
  db, dirs: DIRS, pdfStore: pdfStoreFor(db), vectorService, markdownExtractor,
  waitForChromaDB: () => waitForChromaDB(chromadb),
  converterFactory: () => pipelineHooks.converterFactory(),
  doclingHealthy: probeDocling,
  runSelfTest: (id) => runSelfTestFor(services(), id),
  extract: (id, stagingPath) => extractStaged(services(), id, sourceNameOf(id), stagingPath),
  onRebuilt: (id) => { void scheduleMapPass(mapDepsFor(db), id); },
};
/**
 * #333 Phase D: one docling-serve health probe. Operator env only (no request input), no redirects, the reply reduced
 * to a boolean; never logs the URL or the error (the URL may carry credentials).
 */
async function probeDocling(): Promise<boolean> {
  try {
    const r = await fetch(`${doclingBaseUrl()}/health`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    await r.body?.cancel();
    return r.status >= 200 && r.status < 300;
  } catch {
    return false;
  }
}
function sourceNameOf(id: string): string {
  const row = db.getDatabase().prepare('SELECT source_name FROM documents WHERE id = ?').get(id) as { source_name: string } | undefined;
  return row?.source_name ?? '';
}
// #332 (plan Phase 4, A8): the background region-assist queue, with its own CLI client. Not wired under tests.
// `maxRetries: 0`: the queue's own counted backoff is the only retry, so every CLI run (asks and the classification of
// replaced chunks, which uses the same client) is paid for by one `takeAsk`/`takeDayAsk` and the spend caps hold exactly.
let worldReader: WorldReader | null = null;
if (!isTestRun) {
  // #25: its own client without retries, so one `takeReaderAsk` pays for one CLI run
  worldReader = new WorldReader({
    db,
    llm: new LLMClient({ rateLimitMaxRequests: 10, maxPromptBytes: LLM_ASSIST_CLIENT_MAX_PROMPT_BYTES, maxRetries: 0 }),
    busy: () => regionAssistStatus() === 'cli_unavailable' || liveExtraction(db),
  });
  const assistLlm = new LLMClient({ rateLimitMaxRequests: 10, maxPromptBytes: LLM_ASSIST_CLIENT_MAX_PROMPT_BYTES, maxRetries: LLM_ASSIST_CLI_RETRIES });
  configureRegionAssist({
    db,
    llm: assistLlm,
    replaceDeps: { db, dirs: DIRS, vectorService, markdownExtractor, classifyLlm: assistLlm },
    startupDeps,
  });
}

/** #273 boot checks (appendix §A): fixed lines only, never a throw. */
export function logHeapChecks(stats: { heapLimit: number; heapUsed: number }, log: (line: string) => void = (l) => console.warn(l)): void {
  if (stats.heapLimit < 3 * RECOVERY_PARENT_HEAP_MAX) log('[recovery] heap limit below 3x RECOVERY_PARENT_HEAP_MAX');
  if (stats.heapUsed > BACKEND_BASELINE_HEAP_MB * MiB) log('[recovery] backend heap above BACKEND_BASELINE_HEAP_MB');
}

// Startup resilience: re-trigger extraction for sourcebooks stranded at 'staged' by a prior
// server restart or hot-reload that killed processSourcebook mid-execution. The staging file
// is intentionally retained (see sourcebooks.ts), so we can safely resume from disk.
const startIife = async (phaseS: PhaseSResult, phaseSAsync: PhaseSAsync): Promise<void> => {
  // #430 (Adv-6): the Docling hang record of the previous boot, loaded before every startup phase (and so before listen).
  loadDoclingHang();
  // Security run-3: the Phase A/B scans are taken here, before the first await (so before listen), so they see only
  // rows stranded by the previous process; each row is re-checked with strandedRowIdle right before it is resumed.
  const staged = db.getDatabase()
    .prepare("SELECT id, source_name FROM documents WHERE scope='global' AND game_data_status='staged'")
    .all() as Array<{ id: string; source_name: string }>;
  const strandedExtracting = db.getDatabase()
    .prepare("SELECT id, source_name FROM documents WHERE scope='global' AND game_data_status='extracting'")
    .all() as Array<{ id: string; source_name: string }>;
  // Phase R part 1 (B1) before Phase A and the Phase C pool. Its ok ids are skipped by Phase D this boot (#333).
  let r1Ids: Set<string> = new Set();
  try {
    r1Ids = await runForceRebuilds(startupDeps, phaseS.forceRebuild, phaseSAsync.cleanupByName);
  } catch (err: unknown) {
    console.warn('[Server] Startup rebuilds failed:', err instanceof Error ? err.message : String(err));
  }
  try {
    const stagingDir = path.resolve(`${getDataDir()}/expansions/staging`);
    const expansionDir = path.resolve(`${getDataDir()}/expansions`);

    // ── Phase A: Stranded at 'staged' ────────────────────────────────────────
    // These never started extraction — run all categories from scratch.
    for (const doc of staged) {
      const stagingPath = path.join(stagingDir, path.basename(doc.source_name) + '.md'); // nosemgrep: path-join-resolve-traversal
      if (!path.resolve(stagingPath).startsWith(path.resolve(stagingDir) + path.sep)) { continue; }
      try {
        await fs.readFile(stagingPath, { flag: 'r' });  // existence check — TOCTOU-safe (codebase convention)
      } catch (existErr: unknown) {
        const code = (existErr as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          if (!strandedRowIdle(db, doc.id, doc.source_name, 'staged')) continue; // security run-3: a live request owns it now
          console.warn(`[Server] Staging file missing for stranded book ${doc.source_name} — marking error`);
          db.getDatabase()
            .prepare("UPDATE documents SET game_data_status = 'error', error_message = ? WHERE id = ?")
            .run(STAGING_MISSING_MESSAGE, doc.id);
          continue;
        }
        throw existErr;  // re-throw unexpected errors (EACCES, etc.)
      }
      // SEC (#289 C-1): the readFile above awaited; a DELETE may have claimed this row or name since. extract() writes
      // 'extracting' synchronously at entry, so no await lies between this check and that claim.
      if (!strandedRowIdle(db, doc.id, doc.source_name, 'staged')) continue;
      if (parkDisabledStaged(db, doc.id, path.join(expansionDir, path.basename(doc.source_name) + '.json.disabled'))) continue; // nosemgrep: path-join-resolve-traversal -- basename of a DB source_name under the fixed expansions dir
      console.log(`[Server] Resuming extraction for stranded book: ${doc.source_name}`);
      // #464: no reload after an outage that wrote nothing (resumeStagedExtraction)
      resumeStagedExtraction(gameDataExtractor, doc.id, stagingPath, () => { void reloadAndSync({ gameDataService, vectorService }); })
        .catch((err: unknown) =>
          console.error(`[Server] Startup re-extraction failed for ${doc.source_name}:`, err instanceof Error ? err.message : String(err))  // nosemgrep: unsafe-formatstring -- template literal is server-side startup log; doc.source_name is DB-internal, no external exploit path
        );
    }

    // ── Phase B: Stranded at 'extracting' ────────────────────────────────────
    // These were mid-extraction when the server was killed (container restart, rebuild, OOM).
    // Read the expansion JSON to find which categories already completed in a prior run,
    // then re-extract only the remaining ones. This preserves all completed category data.
    // Every catalog category (phaseBSplit); a file from before lifepath (#260) resumes lifepath only.
    // A resume keeps a failed or empty category's previous rows (#364): any readable file gives a targeted run over its
    // non-`success` categories (phaseBResumeTargets), run through resumeStrandedExtraction.
    // #395: <name>.json is read through one fd (readStrandedExpansion) and the decision is phaseBPlan's; an oversize file
    // gets a full run without being parsed.
    for (const doc of strandedExtracting) {
      let stagingFilePath: string;
      try { stagingFilePath = confinedPath(stagingDir, path.basename(doc.source_name) + '.md'); } catch { continue; }
      try {
        await fs.readFile(stagingFilePath, { flag: 'r' });
      } catch (existErr: unknown) {
        const code = (existErr as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          if (!strandedRowIdle(db, doc.id, doc.source_name, 'extracting')) continue; // security run-3: a live request owns it now
          console.warn(`[Server] Staging file missing for stranded-extracting book ${doc.source_name} — marking error`);
          db.getDatabase()
            .prepare("UPDATE documents SET game_data_status = 'error', error_message = ? WHERE id = ?")
            .run(STAGING_MISSING_MESSAGE, doc.id);
          continue;
        }
        throw existErr;
      }

      // #359 (decision 5): a disabled book is parked (status restored from <name>.json.disabled), never extracted. The
      // size-capped .json.disabled read happens before the idle check; no await between that check and the park writes.
      let disabledPathB: string;
      try { disabledPathB = confinedPath(expansionDir, path.basename(doc.source_name) + '.json.disabled'); } catch { continue; }
      const disabledRead = await readDisabledExpansion(disabledPathB);
      if (!strandedRowIdle(db, doc.id, doc.source_name, 'extracting')) continue;
      if (parkDisabledExtracting(db, doc, { expansionsDir: expansionDir }, disabledRead)) continue;

      // Determine which categories completed in the last successful write of the expansion JSON.
      // Categories with status:'success' are preserved; everything else is re-extracted.
      let targetCategories: CatalogCategory[] | undefined;
      let jsonPath: string | null = null;
      try { jsonPath = confinedPath(expansionDir, doc.source_name + '.json'); } catch { /* escapes: full extraction */ }
      if (jsonPath) {
        // #395: one fd read (no symlink/FIFO, bounded, decoded-size cap); the decision is phaseBPlan's
        const plan = phaseBPlan(await readStrandedExpansion(jsonPath));
        if (plan.action === 'status') {
          if (!strandedRowIdle(db, doc.id, doc.source_name, 'extracting')) continue;
          // All categories already done — just fix the stuck status. A file with no items at all is no_game_data (#285), unless its reconciled metadata shows a loss (extraction_failed, #307).
          // #415: a stale game-data owned error_message (outage texts included) is cleared, as at the end of a run.
          const message = gameDataMessageUpdate(null);
          db.getDatabase()
            .prepare(`UPDATE documents SET game_data_status = ?, ${message.sql} WHERE id = ?`)
            .run(plan.status, ...message.params, doc.id);
          console.log(`[Server] Stranded-extracting ${sanitizeLog(doc.source_name)}: all categories already complete, status corrected`); // nosemgrep: unsafe-formatstring
          continue;
        }
        if (plan.action === 'targeted') {
          targetCategories = plan.categories;
          if (plan.done.length > 0) {
            console.log(`[Server] Resuming partial extraction for ${sanitizeLog(doc.source_name)}: keeping [${plan.done.join(', ')}], re-extracting [${plan.pending.join(', ')}]`); // nosemgrep: unsafe-formatstring
          } else {
            console.log(`[Server] Resuming extraction of every category for ${sanitizeLog(doc.source_name)}: none completed; previous rows kept on failure`); // nosemgrep: unsafe-formatstring
          }
        } else {
          const why = plan.why === 'unusable' ? 'expansion data unusable as a snapshot'
            : plan.why === 'absent' ? 'no prior expansion data' : 'expansion data unreadable';
          console.log(`[Server] Resuming full extraction for ${sanitizeLog(doc.source_name)}: ${why}`); // nosemgrep: unsafe-formatstring
        }
      }

      if (!strandedRowIdle(db, doc.id, doc.source_name, 'extracting')) continue;
      resumeStrandedExtraction(gameDataExtractor, doc.id, stagingFilePath, targetCategories)
        .then((outcome) => {
          // #415: an outage run wrote nothing, so there is nothing to reload
          if (outcome.wrote) void reloadAndSync({ gameDataService, vectorService });
        })
        .catch((err: unknown) =>
          console.error(`[Server] Resumed extraction failed for ${doc.source_name}:`, err instanceof Error ? err.message : String(err))  // nosemgrep: unsafe-formatstring -- server-side startup log; doc.source_name is DB-internal
        );
    }

    // ── Phase C: Auto-re-normalization ───────────────────────────────────────
    // Scan extraction_complete/failed sourcebooks whose expansion JSON has
    // normalization_version < NORMALIZATION_VERSION and re-extract them; a file that is current but not stamped with
    // UPGRADE_VERSION is re-extracted for only the categories its data shows are affected (#358, upgradeCategories).
    // no_game_data books are not selected:
    // they hold no items, so an LLM pass per normalization bump is not worth it (Re-extract re-checks one).
    // claimForRenorm (utils/startupExtraction.ts) claims with a compare-and-swap and restores the book's own status on every skip.
    const outdatedCandidates = db.getDatabase()
      .prepare("SELECT id, source_name, game_data_status, file_hash, uploaded_at, enabled, gd_retry_md_hash, gd_retry_count FROM documents WHERE scope='global' AND game_data_status IN ('extraction_complete','extraction_failed')")
      .all() as Array<{ id: string; source_name: string; game_data_status: string; file_hash: string | null; uploaded_at: string | null; enabled: number | null;
        gd_retry_md_hash: unknown; gd_retry_count: unknown }>;

    // At most one row per source_name (pickRenormRows): same-name rows share staging/<name>.md and <name>.json, so two
    // extractors must never run for one name. Rows not picked are never claimed and keep their own status.
    const stagingHashes = new Map<string, string | null>();
    for (const name of new Set(outdatedCandidates.map(d => d.source_name))) {
      stagingHashes.set(name, await readStagingHash(stagingDir, name, markdownExtractor.maxExtractedTextBytes));
    }
    const renormCandidates = pickRenormRows(outdatedCandidates, name => stagingHashes.get(name) ?? null);

    // Build work queue: claim each document atomically and check version before queueing.
    const renormQueue: RenormJob[] = [];
    // #415: picked extraction_failed rows pass 1 did not queue: pass 2 checks them for the no-file outage retry.
    // #464: also picked rows owing an md-change retry (outageRetryCandidate; claimForRenorm re-reads the record).
    const retryCandidates: typeof renormCandidates = [];
    const phaseC: PhaseCState = { outageSeen: false };
    const busy = (doc: { id: string; source_name: string }): boolean =>
      isDeleting(doc.id) || isDeletingName(doc.source_name) || deleteBlocker(db, doc.source_name, doc.id) !== null;

    for (const doc of renormCandidates) {
      // SEC (#259, #289): a DELETE is removing this book or its source_name; extracting would re-create its file.
      // deleteBlocker: a same-name row is extracting (e.g. resumed by Phase B) or an ingest run holds the name.
      // Synchronous, right before claimForRenorm's synchronous CAS.
      if (busy(doc)) continue;
      const job = await claimForRenorm(db.getDatabase(), doc, { expansionDir, stagingDir }, NORMALIZATION_VERSION, UPGRADE_VERSION);
      if (job) renormQueue.push(job);
      else if (outageRetryCandidate(doc)) retryCandidates.push(doc);
    }

    if (renormQueue.length > 0) {
      // Sliding-window pool: RENORM_CONCURRENCY workers share one iterator.
      // Each worker immediately picks up the next book when its current one finishes —
      // no waiting for its partner. Caps concurrent LLM saturation (each book = 7 category
      // extractions) while keeping throughput higher than strict sequential processing.
      const RENORM_CONCURRENCY = 2;
      const iter = renormQueue[Symbol.iterator]();

      const renormWorker = async () => {
        for (const job of iter) {
          if (job.categories) {
            // #358 upgrade: categories come from the fixed CATALOG_CATEGORIES list only.
            console.log(`[Server] Upgrading ${job.source_name}: re-extracting ${job.categories.join(', ')}`);  // nosemgrep: unsafe-formatstring -- server-side startup log; source_name is DB-internal, validated at import
          } else {
            console.log(`[Server] Re-normalizing ${job.source_name} (version ${job.version} < ${NORMALIZATION_VERSION})`);  // nosemgrep: unsafe-formatstring -- server-side startup log; source_name is DB-internal, validated at import
          }
          try {
            // #415: an outage sets phaseC.outageSeen; the catalog is reloaded only when a file was written.
            await runRenormJob(job, { extractor: gameDataExtractor, state: phaseC, onWrote: () => { void reloadAndSync({ gameDataService, vectorService }); } });
          } catch (err: unknown) {
            console.error(`[Server] Re-normalization failed for ${job.source_name}:`, err instanceof Error ? err.message : String(err));  // nosemgrep: unsafe-formatstring -- server-side startup log; source_name is DB-internal
          }
        }
      };

      await Promise.all(Array.from({ length: RENORM_CONCURRENCY }, renormWorker));
    }

    // #415 pass 2: books an LLM outage left with no usable catalog file get one full re-extraction, one at a time,
    // after the pool; none after any Phase C outage this boot (at most one failing retry per boot). Race safety relies
    // on PATCH /:id/enabled holding its beginIngest claim (see runOutageRetries).
    await runOutageRetries(retryCandidates, {
      database: db.getDatabase(),
      dirs: { expansionDir, stagingDir },
      extractor: gameDataExtractor,
      state: phaseC,
      busy,
      onWrote: () => { void reloadAndSync({ gameDataService, vectorService }); },
    });
  } catch (err: unknown) {
    console.warn('[Server] Startup staged-book scan failed:', err instanceof Error ? err.message : String(err));
  }
  // #333 Phase D: re-conversion from the kept PDF for conversion-stale docling-http books, after the Phase C pool
  // and before Phase R part 2. Order: S -> R1 -> A -> B -> C -> D -> R2 -> R3 -> M -> L -> O.
  let phaseD = { claimed: new Set<string>(), selfTestedIds: new Set<string>(), doclingFailed: false };
  try {
    phaseD = await runReconversions(startupDeps, { skipIds: r1Ids });
  } catch {
    console.warn('[Server] Startup Phase D failed');
  }
  // Phase R parts 2-3 once the Phase C pool and Phase D have drained; they skip the rows Phase D claimed/self-tested.
  try {
    await runVersionedRebuilds(startupDeps, { skipIds: phaseD.claimed, doclingFailed: phaseD.doclingFailed });
    await runSelfTestsOnly(startupDeps, { skipIds: phaseD.selfTestedIds });
  } catch (err: unknown) {
    console.warn('[Server] Startup Phase R failed:', err instanceof Error ? err.message : String(err));
  }
  // #430 (A12): a record carried from the previous boot costs exactly one skip boot, whatever R2 did.
  endCarriedHang();
  // #50 Phase M: map passes (low priority, behind any import or rebuild trigger), then the orphan sweep.
  try {
    await runPhaseM(mapDepsFor(db));
  } catch {
    console.warn('[Server] Startup Phase M failed');
  }
  // #332 Phase L: journal repair, cached LLM answers applied, then the region-assist queue opens.
  try {
    await runPhaseL();
  } catch {
    console.warn('[Server] Startup Phase L failed');
  }
  // #25: looks for lore nobody has read yet, now and every few minutes. Not waited for.
  worldReader?.start();
  // #335 Phase O (last; nothing waits on it): OCR text cached for existing books, claim-free, low priority behind any
  // import pass; applied at each book's next natural compose (A9).
  try {
    await runPhaseO({ db, pdfStore: pdfStoreFor(db) });
  } catch {
    console.warn('[Server] Startup Phase O failed');
  }
};

// Attach services to request (I-4: properly typed middleware)
const services = (): ServiceRequest['services'] => ({ db, campaignManager, sessionManager, chromadb, pdfExtractor, markdownExtractor, vectorService, llmClient, entityExtractor, ragSearch, combatService, encounterService, enemyTurnService, turnUndoService, reputationService, placeService, streetEncounterService, renderingService, consequenceService, missionService, characterManager, gameDataService, gameDataExtractor, inventoryService, chatService, extractionLlmClient, netrunningService, correctionStore, npcService, intelService, ipService, sessionBeatService, livingService, nightMarketService, barterService, worldReader });
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as ServiceRequest).services = { db, campaignManager, sessionManager, chromadb, pdfExtractor, markdownExtractor, vectorService, llmClient, entityExtractor, ragSearch, combatService, encounterService, enemyTurnService, turnUndoService, reputationService, placeService, streetEncounterService, renderingService, consequenceService, missionService, characterManager, gameDataService, gameDataExtractor, inventoryService, chatService, extractionLlmClient, netrunningService, correctionStore, npcService, intelService, ipService, sessionBeatService, livingService, nightMarketService, barterService, worldReader };
  next();
});

// Apply write rate limit to mutation routes
app.post('/api/campaigns', writeRateLimit);
app.patch('/api/campaigns/:id', writeRateLimit);
app.delete('/api/campaigns/:id', writeRateLimit);
app.post('/api/campaigns/:id/activate', writeRateLimit);
app.post('/api/sessions/*/beat-chart/generate', llmRateLimit); // #632: asks the model
app.post('/api/sessions/*', writeRateLimit);
app.put('/api/sessions/*', writeRateLimit);
app.patch('/api/sessions/*', writeRateLimit);
app.delete('/api/sessions/*', writeRateLimit);
app.get('/api/sessions/*', readRateLimit);
app.delete('/api/rag/entities/:id', writeRateLimit);
app.post('/api/game/encounter/:campaignId/enemy-turn', llmRateLimit);
app.post('/api/game/encounter/:campaignId/enemy-turn/story', llmRateLimit);
app.post('/api/game/night-market/:campaignId/trade', llmRateLimit); // #122
app.post('/api/game/*', writeRateLimit);
app.get('/api/game/*', readRateLimit);
app.patch('/api/game/*', writeRateLimit);
app.put('/api/game/*', writeRateLimit);
app.delete('/api/game/*', writeRateLimit);
app.post('/api/consequences/*', writeRateLimit);
app.post('/api/rendering/*', writeRateLimit);
app.get('/api/rendering/*', readRateLimit);
app.post('/api/netrunning/generate/*', llmRateLimit);
app.post('/api/netrunning/*', writeRateLimit);
app.put('/api/netrunning/*', writeRateLimit);
app.patch('/api/netrunning/*', writeRateLimit);
app.delete('/api/netrunning/*', writeRateLimit);
app.get('/api/netrunning/*', readRateLimit);
app.post('/api/missions/generate/*', llmRateLimit);
app.post('/api/missions/*', writeRateLimit);
app.get('/api/missions/*', readRateLimit);
app.post('/api/characters', writeRateLimit);
app.put('/api/characters/:id', writeRateLimit);
app.patch('/api/characters/:id/sheet', writeRateLimit);
app.post('/api/characters/:id/role-rank', writeRateLimit);
app.delete('/api/characters/:id', writeRateLimit);
app.get('/api/characters', readRateLimit);
app.get('/api/characters/:id', readRateLimit);
app.get('/api/sourcebooks', readRateLimit);
app.get('/api/sourcebooks/cache', readRateLimit);
app.get('/api/sourcebooks/*', readRateLimit);
// #50: maps list/detail/image; `?q=` also has the map search limiter inside routes/maps.ts
app.get('/api/maps', readRateLimit);
app.get('/api/maps/*', readRateLimit);
// #25: the search has its own limiter as well
app.get('/api/world/*', readRateLimit);
app.post('/api/sourcebooks/:id/re-extract', llmRateLimit);
// #438 item 7: a re-index re-runs LLM chunk classification, so it shares the LLM tier with re-extract
app.post('/api/sourcebooks/:id/re-index', llmRateLimit);
// Epic #435 final review: document vectorize runs the same whole-document LLM classification as re-index.
app.post('/api/rag/documents/:id/vectorize', llmRateLimit);
app.delete('/api/sourcebooks/:id', writeRateLimit, sourcebookDeleteRateLimit);
app.delete('/api/sourcebooks/:id/cache', writeRateLimit);
app.patch('/api/sourcebooks/*', writeRateLimit);
// SEC: Admin LLM endpoints — must precede wildcard writeRateLimit (LOW-2 from ralplan review)
app.post('/api/admin/audit-gamedata', llmRateLimit);
app.post('/api/admin/reextract-dropped-item', llmRateLimit);
app.get('/api/admin/expansion-metadata/:slug', readRateLimit);
app.get('/api/admin/find-duplicates/:slug', readRateLimit);
app.post('/api/admin/*', writeRateLimit);
app.get('/api/catalog', readRateLimit);
app.get('/api/catalog/version', readRateLimit);
app.get('/api/inventory/:characterId/balance', readRateLimit);
app.get('/api/inventory/:characterId/items', readRateLimit);
app.get('/api/inventory/:characterId/items/:inventoryId/price', readRateLimit);
app.get('/api/inventory/:characterId/transactions', readRateLimit);
app.get('/api/inventory/:characterId/wishlist', readRateLimit);
app.post('/api/inventory/:characterId/checkout', writeRateLimit);
app.post('/api/inventory/:characterId/sell', writeRateLimit);
app.post('/api/inventory/:characterId/wishlist', writeRateLimit);
app.delete('/api/inventory/:characterId/wishlist/:id', writeRateLimit);
app.patch('/api/inventory/:characterId/balance', writeRateLimit);
app.patch('/api/inventory/:characterId/items/:inventoryId', writeRateLimit);
app.post('/api/inventory/:characterId/cyberware/:inventoryId/install', writeRateLimit);
app.post('/api/inventory/:characterId/cyberware/:inventoryId/uninstall', writeRateLimit);
app.post('/api/inventory/:characterId/cyberware/:inventoryId/hl-roll', writeRateLimit);
app.post('/api/inventory/:characterId/cyberware/:inventoryId/chip-skill', writeRateLimit);
app.post('/api/inventory/:characterId/cyberware/:inventoryId/hold', writeRateLimit);
app.post('/api/inventory/:characterId/worn/:hostId/option', writeRateLimit);
app.post('/api/inventory/:characterId/vehicles/:inventoryId/upgrade', writeRateLimit);
app.post('/api/inventory/:characterId/vehicles/:inventoryId/switch', writeRateLimit);
app.post('/api/inventory/:characterId/vehicles/:inventoryId/mount', writeRateLimit); // #594
app.post('/api/inventory/:characterId/vehicles/:inventoryId/gift', writeRateLimit);
app.post('/api/inventory/:characterId/vehicles/:inventoryId/strips', writeRateLimit); // #595
app.post('/api/inventory/:characterId/motorpool', writeRateLimit);
app.post('/api/inventory/:characterId/weapons/:inventoryId/attach', writeRateLimit);
app.post('/api/inventory/:characterId/weapons/:inventoryId/detach', writeRateLimit);
app.post('/api/inventory/:characterId/weapons/:inventoryId/reload', writeRateLimit);
app.post('/api/inventory/:characterId/weapons/:inventoryId/coat', writeRateLimit);
app.post('/api/inventory/:characterId/weapons/:inventoryId/key', writeRateLimit);
app.post('/api/inventory/:characterId/cyberware/:inventoryId/release', writeRateLimit);
app.post('/api/inventory/:characterId/cyberware/:inventoryId/coat', writeRateLimit);
app.post('/api/inventory/:characterId/programs/:inventoryId/install', writeRateLimit);
app.post('/api/inventory/:characterId/programs/:inventoryId/uninstall', writeRateLimit);
app.post('/api/inventory/:characterId/humanity/therapy', writeRateLimit);
app.post('/api/inventory/:characterId/bodysculpt', writeRateLimit);
app.put('/api/inventory/:characterId/combat-awareness', writeRateLimit); // #505
app.put('/api/inventory/:characterId/lifestyle', writeRateLimit);
app.post('/api/inventory/:characterId/home', writeRateLimit);
app.put('/api/inventory/:characterId/trauma-team', writeRateLimit);
app.put('/api/inventory/:characterId/corporation', writeRateLimit);
app.put('/api/inventory/:characterId/pay-first', writeRateLimit);
app.post('/api/inventory/:characterId/pay-bill', writeRateLimit);
app.post('/api/inventory/:characterId/cyberware/:inventoryId/destroy', writeRateLimit);
app.post('/api/inventory/:characterId/cyberware/:inventoryId/medical-grade', writeRateLimit);
app.post('/api/inventory/:characterId/cyberware/:inventoryId/shorted', writeRateLimit);
app.post('/api/chat/*/message', llmRateLimit);
app.get('/api/chat/:campaignId/messages', readRateLimit);
app.get('/api/chat/:campaignId/export-training-data', trainingExportRateLimit);
app.patch('/api/chat/*', writeRateLimit);
// SEC: NPC generate/preview endpoints — must precede wildcard writeRateLimit
app.post('/api/campaigns/*/npcs/generate', llmRateLimit);
app.post('/api/campaigns/*/npcs/preview', llmRateLimit);
app.post('/api/campaigns/*/npcs*', writeRateLimit);
app.get('/api/campaigns/*/npcs*', readRateLimit);
app.patch('/api/campaigns/*/npcs*', writeRateLimit);
app.delete('/api/campaigns/*/npcs*', writeRateLimit);
app.post('/api/campaigns/*/intel', writeRateLimit);
app.get('/api/campaigns/*/intel*', readRateLimit);
app.patch('/api/campaigns/*/intel*', writeRateLimit);
app.post('/api/campaigns/*/ip/moments', writeRateLimit);
app.post('/api/campaigns/*/ip/award', writeRateLimit);
app.post('/api/campaigns/*/ip/spend', writeRateLimit);
app.post('/api/campaigns/*/ip/name-skill', writeRateLimit);
app.get('/api/campaigns/*/ip*', readRateLimit);
app.post('/api/campaigns/*/beats', writeRateLimit);
app.get('/api/campaigns/*/beats', readRateLimit);
app.get('/api/encounters/*', readRateLimit); // #638
app.post('/api/encounters/*', writeRateLimit);

// Routes
app.use('/api', oneOperation); // #789
app.use('/api/campaigns', campaignRoutes);
app.use('/api/sessions', beatChartRoutes);
app.use('/api/sessions', sessionRoutes);
app.use('/api/rag', ragRoutes);
app.use('/api/game', turnDice('game'), gameRoutes);
app.use('/api/encounters', turnDice('encounters'), encounterRoutes);
app.use('/api/rendering', renderingRoutes);
app.use('/api/consequences', consequenceRoutes);
app.use('/api/netrunning', turnDice('netrunning'), createNetrunningRouter(netrunningService));
app.use('/api/missions', missionRoutes);
app.use('/api/characters', characterRoutes);
app.use('/api/sourcebooks', sourcebookRoutes);
app.use('/api/maps', mapRoutes);
app.use('/api/world', worldRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/inventory', turnDice('inventory'), inventoryRoutes);
app.use('/api/catalog', catalogRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/campaigns', npcRoutes);
app.use('/api/campaigns', intelRoutes);
app.use('/api/campaigns', ipRoutes);
app.use('/api/campaigns', beatsRoutes);

// Health check
app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

// Serve frontend in production
if (process.env.NODE_ENV === 'production') {
  const frontendPath = new URL('../../dist/renderer', import.meta.url).pathname;
  app.use(express.static(frontendPath, {
    dotfiles: 'deny',
    index: false,
    maxAge: '1y',
    immutable: true,
  }));
  // SPA catch-all: serve index.html for all non-API routes
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/health') {
      return next();
    }
    res.sendFile('index.html', { root: frontendPath });
  });
}

// TIER 1 Fix #3: Error Sanitization - Hybrid whitelist approach
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  // L-5: Only log stack traces in non-production environments
  if (process.env.NODE_ENV === 'production') {
    console.error('[Internal Error]:', err.message);
  } else {
    console.error('[Internal Error]:', err.stack);
  }

  // Multer error handling
  if (err && 'code' in err && (err as { code: string }).code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'File too large. Exceeds the maximum allowed size for this endpoint.' });
  }

  // Class-based whitelist
  if (err instanceof ValidationError) {
    return res.status(400).json({ error: err.message });
  }
  if (err instanceof NotFoundError) {
    return res.status(404).json({ error: err.message });
  }
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({ error: err.message });
  }

  // Message whitelist for known safe messages
  const SAFE_MESSAGES = new Set([
    'Campaign not found',
    'Invalid campaign name',
    'Session not found',
    'Snapshot not found',
    'Active campaign required',
    'Missing required fields',
    'Invalid tone',
    'Invalid tone value',
    'campaign_id required',
    'File required (PDF or Markdown)',
    'Only PDF and Markdown files are accepted',
    'File must be valid UTF-8 encoded text',
    'query required',
    'query must be <= 1000 characters',
    'Invalid document ID format',
    'Invalid campaign_id format',
    'Entity not found',
    'Invalid entity ID format',
    'Document has no text chunks for extraction',
    'Document has too many chunks for extraction (max 50)',
    'Extraction already in progress for this document',
    'Entity extraction rate limit exceeded. Try again later.',
    'entity_type must be one of: npc, location, corporation, gear',
    'Search query required',
    'entity_types must be an array',
    'Invalid document_filter format',
    'scope must be "campaign" or "global"',
    'source_name required for global documents',
    'source_name must be lowercase alphanumeric with hyphens, max 45 chars',
    'source_name cannot be a reserved word',
    'Document missing source_name for global scope',
    'Document missing campaign_id for campaign scope',
    'entity_types cannot have more than 4 values',
    'campaign_id must be a string',
    'source_name required',
    'file required',
    'Invalid sourcebook ID format',
    CATEGORY_ERROR,
    HEADING_CAP_ERROR,
    'Re-extraction already in progress',
    'categories must be an array of valid category names',
  ]);

  if (SAFE_MESSAGES.has(err.message)) {
    return res.status(400).json({ error: err.message });
  }

  // Sanitize everything else
  res.status(500).json({ error: 'Internal server error' });
});

// I-1: No CSRF tokens because there are no cookies or sessions. Cross-site writes, cross-site /api reads and DNS
//      rebinding are blocked by createRequestOriginGuard (src/main/middleware/requestOrigin.ts, #319): Host allowlist
//      on every request; Fetch-Metadata (Sec-Fetch-Site) on /api; Origin or Sec-Fetch-Site on every method other than
//      GET/HEAD/OPTIONS. JSON is NOT required (express.json leaves {} for text/plain and bodiless POSTs), so the CORS
//      preflight is not the protection. Accepted residuals: local non-browser processes and pages on an
//      ALLOWED_ORIGINS origin are trusted; SPA XSS is same-origin (CSP is the control); a browser that sends neither
//      Origin nor Sec-Fetch-Site is covered by the Host rule only (its cross-site GETs can spend the general/read/
//      export budgets, never the write budget); the guard's 403 carries no CSP/XFO/HSTS (fixed JSON body); OPTIONS
//      preflights are answered by cors() before the guard. GET routes must stay side-effect free.
//      If cookie-based auth is added later, implement CSRF tokens.
// I-2: No authentication layer for local single-player play. When ADMIN_TOKEN is set, sourcebook
//      import/delete/enable/re-index and every global-scope /api/rag write (upload, vectorize, delete,
//      extract-entities, entity delete) require the Bearer token (src/main/middleware/importAuth.ts).
//      That token is also compiled into the SPA bundle as VITE_ADMIN_TOKEN (renderer api.ts), so it is not a
//      secret from anyone who can load the UI: MUST NOT be exposed to untrusted networks.
//      NOTE: Global documents (scope='global') affect ALL campaigns simultaneously.
// NEW-5: Rate limiters use in-memory store - correct for single-process deployment.
//        Switch to external store (Redis) if multi-process scaling is needed.

// Only start listening if this file is run directly (not imported for testing).
// #273 (O9): the synchronous Phase S block completes before the IIFE and app.listen.
if (!isTestRun) {
  // Boot checks (appendix §A): the heap limit, and the baseline drift only in compiled runs (under tsx the loader
  // inflates heapUsed far above the measured baseline; .omc/state/issue-273-measurements.md §4, §8b).
  const compiled = import.meta.url.endsWith('.js');
  logHeapChecks({
    heapLimit: v8.getHeapStatistics().heap_size_limit,
    heapUsed: compiled ? process.memoryUsage().heapUsed : 0,
  });
  bootSequence({
    phaseS: () => {
      try {
        return runPhaseSSync(startupDeps);
      } catch (err: unknown) {
        console.warn('[Server] Startup Phase S failed:', err instanceof Error ? err.message : String(err));
        return { forceRebuild: [], cleanups: [] };
      }
    },
    startIife: (phaseS) => {
      inventoryService.supplyAllShields();
      const phaseSAsync = startPhaseSAsync(startupDeps, phaseS);
      void startIife(phaseS, phaseSAsync);
    },
    listen: () => {
      app.listen(PORT, () => {
        console.log(`DAEMON//MASTER server running on http://localhost:${PORT}`);
      });
    },
  });
}

export { app, db, campaignManager, sessionManager, combatService, encounterService, enemyTurnService, turnUndoService, reputationService, placeService, streetEncounterService, renderingService, consequenceService, netrunningService, missionService, characterManager, chromadb, pdfExtractor, markdownExtractor, vectorService, llmClient, entityExtractor, ragSearch, gameDataService, inventoryService, chatService, ipService, nightMarketService, barterService };
export default app;

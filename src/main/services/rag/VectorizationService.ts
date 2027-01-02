import { exoticRuleLines } from '../../../shared/combat/exoticRules.js';
import { createHash } from 'crypto';
import { ChromaDBService, ChromaQueryResult } from './chromadb.js';
import { DatabaseService } from '../database/sqlite.js';
import { ValidationError, ServiceUnavailableError } from '../../../shared/errors.js';
import type { TextChunk, ChunkResult, ChunkMetadata, GameDataSyncReport } from '../../../shared/types/rag.js';
import { NET_RATINGS } from '../../../shared/types/netrun.js';
import { groupText, rangeText } from '../../../shared/combat/encounters.js';
import { CATALOG_CATEGORIES, ECONOMY_KINDS, ENCOUNTER_TABLES, MEDICAL_SERVICE_KINDS, type CatalogCategory, type EconomyRow, type EncounterRow, type RoleAbilityRow, type HazardRow, type NpcStatBlockRow, type MedicalServiceKind, type ItemRepairRow, type VehicleRepairRow, type MedicalServiceRow, type NetArchitectureRow, RANGE_MODES, type RangeTableRow, SpecialMoveRow, type RoleTemplate, meaningNameKey } from '../../../shared/types/gamedata.js';
import { isDefenseRow } from '../../../shared/netrunning/defenseStats.js';
import type { GameDataService } from '../GameDataService.js';
import { LLMClient } from '../llm/LLMClient.js';
import { RESERVED_SOURCE_NAMES, RESERVED_IMPORT_NAMES } from '../../../shared/data/reservedSourceNames.js';
import { publicErrorMessage } from '../../utils/publicError.js';
import { CLASSIFY_PROMPT_MAX_BYTES, classificationGate, reserveClassifyCalls } from '../recovery/llmAssist/budget.js';
import { LLM_ASSIST_CLIENT_MAX_PROMPT_BYTES } from '../recovery/caps.js';
import { classifyItem, planClassifyBatches, type ClassifyPlan } from './classifyBatches.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import { upgradeRuleText } from '../../../shared/data/vehicleUpgrades.js';
import { CHARACTER_STATS } from '../../../shared/data/catalogGuards.js';
import { capCodePoints, stripInvisible } from '../../../shared/utils/displayText.js';
import { wellFormed } from '../../../shared/utils/wellFormed.js';

/** #476 security review: every line separator in a descriptor word becomes a space before stripInvisible (which would
 * delete it and join two words); escape-only regex, linear. */
const DESCRIPTOR_BREAK_RE = /[\n\v\f\r\x1c-\x1e\u0085\u2028\u2029]+/g;

/**
 * #253 (T1-1), #350: per-waiter deadline. Each `syncGameData` caller is resolved with `timeout` this long after it was
 * queued (whether its run is in flight, queued behind a stuck run, or not started); the runs themselves keep going.
 */
export const GAMEDATA_SYNC_RUN_DEADLINE_MS = 10 * 60 * 1000;
/** #253 (T1-1): bound on the ChromaDB health check that opens each sync run. */
const GAMEDATA_SYNC_HEALTH_TIMEOUT_MS = 5000;

type GameDataSyncWaiter = { cats: Set<CatalogCategory> | 'all'; resolve: (report: GameDataSyncReport) => void };
type GameDataSyncBatch = { cats: Set<CatalogCategory> | 'all'; waiters: GameDataSyncWaiter[] };


// Exported so routes, extractors, and RAGSearchService can construct targets
export type CollectionTarget =
  | { scope: 'campaign'; campaignId: string }
  | { scope: 'global'; sourceName: string };

export const SOURCE_NAME_REGEX = /^[a-z0-9-]{1,45}$/;

/**
 * #260: max characters of one lifepath RAG chunk. The smallest getGMContext budget is 2000 chars for the whole XML
 * context; a header (label <= 120) plus one maximal row (result + detail <= 1000) always fits in one part.
 */
export const LIFEPATH_CHUNK_MAX_CHARS = 1300;
/** #637: the longest line of an encounter table in its chunk. */
const ENCOUNTER_LINE_MAX_CHARS = 300;
/** #634: one line of a stat block; the Skill Bases of a long block need about half of it. */
const BLOCK_LINE_MAX_CHARS = 2000;
export { RESERVED_SOURCE_NAMES, RESERVED_IMPORT_NAMES };

const ALLOWED_CONTENT_TYPES = new Set(['rule', 'table', 'example', 'lore', 'mechanic', 'other', 'index']);
const ALLOWED_TAGS = new Set(['combat', 'skill', 'cyberware', 'weapon', 'armor', 'vehicle', 'netrunning', 'equipment', 'character', 'social', 'economy', 'world']);
const CLASSIFICATION_SYSTEM_PROMPT = `You are a content classifier for a Cyberpunk Red tabletop RPG sourcebook.
Classify each chunk of text with a content_type and up to 5 tags.
content_type must be exactly one of: rule, table, example, lore, mechanic, other, index
Use 'index' for table-of-contents, glossary, separator, and navigational chunks that contain no rule content.
tags must be from: combat, skill, cyberware, weapon, armor, vehicle, netrunning, equipment, character, social, economy, world
Return JSON: {"results": [{"id": 0, "content_type": "rule", "tags": ["combat", "skill"]}]}`;

/** #273: a usable absolute PDF page (integer >= 1). */
function isPdfPage(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/** #273: a Chroma metadata page string (`'1'`..`'99999'`) as a number, else undefined. */
function parsePdfPage(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^[0-9]{1,5}$/.test(value)) return undefined;
  const n = Number(value);
  return isPdfPage(n) ? n : undefined;
}

export class VectorizationService {
  private chromadb: ChromaDBService;
  private db: DatabaseService;
  private gameDataService?: GameDataService;
  private llmClient?: LLMClient;
  /** #340: whole-document classification client (production: `maxRetries: 0`); defaults to `llmClient`. */
  private classifyLlm?: Pick<LLMClient, 'complete' | 'parseJSON'>;
  /** #253: the in-flight game-data sync run, and the requests merged into the one trailing run. */
  private gameDataSyncRunning: Promise<void> | null = null;
  private gameDataSyncPending: GameDataSyncBatch | null = null;

  constructor(
    chromadb: ChromaDBService,
    db: DatabaseService,
    gameDataService?: GameDataService,
    llmClient?: LLMClient,
    classifyLlm?: Pick<LLMClient, 'complete' | 'parseJSON'>,
  ) {
    this.chromadb = chromadb;
    this.db = db;
    this.gameDataService = gameDataService;
    this.llmClient = llmClient;
    this.classifyLlm = classifyLlm ?? llmClient;
  }

  private getCollectionName(target: CollectionTarget): string {
    if (target.scope === 'campaign') {
      if (!isValidUUID(target.campaignId)) {
        throw new ValidationError('Invalid campaign ID format');
      }
      // campaign_{uuid_no_dashes}_chunks = 52 chars (within 63 char limit)
      return `campaign_${target.campaignId.replace(/-/g, '')}_chunks`;
    }
    // global scope
    if (!SOURCE_NAME_REGEX.test(target.sourceName)) {
      throw new ValidationError(
        'source_name must be lowercase alphanumeric with hyphens, max 45 chars'
      );
    }
    if (RESERVED_SOURCE_NAMES.has(target.sourceName)) {
      throw new ValidationError('source_name cannot be a reserved word');
    }
    // global_{source_name}_chunks — max 59 chars (within 63 char limit)
    return `global_${target.sourceName}_chunks`;
  }

  async vectorizeDocument(
    target: CollectionTarget,
    documentId: string,
    chunks: TextChunk[],
    filename: string,
    options: { restoreStatusIfUnavailable?: boolean; leaveStatus?: boolean } = {}
  ): Promise<void> {
    // #273 (A2, B-1): with leaveStatus the row stays 'vectorizing' on success; the caller sets 'ready' inside its own
    // transaction (fresh import commit, rebuildDocument H.3 step 2). Without it the behaviour is unchanged.
    // SEC (#289 N-1): the synchronous prefix (collection name, then the status claim) runs in the caller's tick, before
    // the first await, so a caller's delete guard and this status write form one await-free block. A reserved name throws
    // before any write. With restoreStatusIfUnavailable (manual vectorize route only), an unhealthy ChromaDB puts a
    // previous 'ready' status back (read in the same synchronous block), so a searchable document is not turned into
    // 'error' by a failed health check. Import and re-index do not opt in: their row ends 'error' with the fixed text.
    const collectionName = this.getCollectionName(target);

    const previous = this.db.getDatabase()
      .prepare('SELECT status FROM documents WHERE id = ?')
      .get(documentId) as { status?: string } | undefined;
    // Update status to vectorizing
    this.db.getDatabase().prepare(
      'UPDATE documents SET status = ? WHERE id = ?'
    ).run('vectorizing', documentId);

    let unhealthy = false;
    try {
      const healthy = await this.chromadb.isHealthy();
      if (!healthy) {
        unhealthy = true;
        throw new ServiceUnavailableError('ChromaDB is not available');
      }

      await this.embedAndAdd(collectionName, chunks, filename);

      // Classify chunks for content_type / tags (graceful: failure never blocks vectorization). #340: gated.
      if (this.classifyLlm) {
        await this.classifyWholeDocument(documentId, chunks);
      }

      // Update status to ready (unless the caller commits it itself, #273 leaveStatus)
      if (!options.leaveStatus) {
        this.db.getDatabase().prepare(
          'UPDATE documents SET status = ? WHERE id = ?'
        ).run('ready', documentId);
      }
    } catch (error) {
      if (unhealthy && options.restoreStatusIfUnavailable && previous?.status === 'ready') {
        // Guarded on 'vectorizing' so a status another writer set in the meantime is never overwritten
        this.db.getDatabase().prepare(
          "UPDATE documents SET status = 'ready' WHERE id = ? AND status = 'vectorizing'"
        ).run(documentId);
        throw error;
      }
      // SEC: error_message is returned by unauthenticated endpoints; persist only our own AppError text. The error is
      // rethrown and logged by the caller.
      const sanitizedMessage = publicErrorMessage(error, 'Vectorization failed. See server logs for details.');
      this.db.getDatabase().prepare(
        'UPDATE documents SET status = ?, error_message = ? WHERE id = ?'
      ).run('error', sanitizedMessage, documentId);
      throw error;
    }
  }

  /**
   * Embeds `chunks` and adds them to `collectionName` in batches, then stores each chunk's `content_hash` (a no-op for
   * ids not yet in `text_chunks`). No status write, no classification (#332: shared by `vectorizeDocument` and
   * `addChunkVectors`).
   */
  private async embedAndAdd(collectionName: string, chunks: TextChunk[], filename: string): Promise<void> {
    const BATCH_SIZE = 100;
    // Ollama /api/embed is called with at most EMBED_BATCH_SIZE texts per request.
    // Sending all 100 at once can exceed the 120s timeout for large sourcebooks like
    // the Core Rulebook. Smaller sub-batches keep each Ollama call well within the limit.
    const EMBED_BATCH_SIZE = 25;

    for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
      const batch = chunks.slice(i, i + BATCH_SIZE);

      const documents = batch.map(c => c.content);
      const metadatas = batch.map(c => ({
        document_id: c.document_id,
        chunk_index: String(c.chunk_index),
        page_start: String(c.page_start),
        page_end: String(c.page_end),
        filename,
        // #273 (D6): absolute PDF pages only when known (a recovered-nonce book); absent, never 0, otherwise.
        ...(isPdfPage(c.pdf_page_start) && isPdfPage(c.pdf_page_end)
          ? { pdf_page_start: String(c.pdf_page_start), pdf_page_end: String(c.pdf_page_end) }
          : {}),
      }));
      const ids = batch.map(c => c.id);

      // Build enriched text for embedding generation (not stored in ChromaDB).
      // Explicit caps here make vectorizeDocument() self-defending regardless of caller.
      //
      // Both the section title prefix and the content are ASCII-normalized before embedding.
      // Unicode symbols extracted from PDFs (navigation arrows ▶◀, bullet points •, CJK
      // characters from OCR artifacts, etc.) tokenize extremely densely in BERT — a single
      // codepoint can expand to many subword tokens, pushing otherwise reasonable-length
      // inputs over mxbai-embed-large's hard 512-token context window.
      //
      // The original content is always stored clean in ChromaDB (the `documents` field);
      // normalization is applied only to the embedding input. Semantic meaning is preserved
      // because BERT derives it from words and phrases, not presentation symbols.
      //
      // HTML entities are decoded to their ASCII equivalents first so meaningful characters
      // like '&' survive the non-ASCII strip. A final truncate:true in generateEmbeddings
      // acts as a safety net for any edge case that slips through.
      const safeFilename = filename.slice(0, 255);

      // Shared normalizer: decode HTML entities → strip non-ASCII → collapse whitespace.
      const normalizeForEmbed = (text: string): string =>
        text
          .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
          .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'").replace(/&[a-z]+;/gi, ' ')
          .replace(/[^\x00-\x7F]/g, '')
          .replace(/\s+/g, ' ')
          .trim();

      const enrichedTexts = batch.map(c => {
        const sectionInfo = normalizeForEmbed(c.section_path || c.section_title || '').slice(0, 200);
        const prefix = sectionInfo ? `Source: ${safeFilename} | Section: ${sectionInfo}\n\n` : '';
        return `${prefix}${normalizeForEmbed(c.content)}`;
      });

      // Pre-compute embeddings in sub-batches to avoid Ollama timeout on large documents.
      const embeddings: number[][] = [];
      for (let j = 0; j < enrichedTexts.length; j += EMBED_BATCH_SIZE) {
        const subBatch = enrichedTexts.slice(j, j + EMBED_BATCH_SIZE);
        const subEmbeddings = await this.chromadb.generateEmbeddings(subBatch);
        embeddings.push(...subEmbeddings);
      }
      await this.chromadb.addDocuments(collectionName, documents, metadatas, ids, embeddings);

      // Compute and store content hashes for overlap detection
      const hashStmt = this.db.getDatabase().prepare(
        'UPDATE text_chunks SET content_hash = ? WHERE id = ?'
      );
      this.db.getDatabase().transaction(() => {
        for (const chunk of batch) {
          const hash = createHash('sha256').update(chunk.content).digest('hex');
          hashStmt.run(hash, chunk.id);
        }
      })();
    }
  }

  /**
   * #332 (A16, plan Phase 3 step 7): classifies a subset of a document's chunks (new chunks of a live patch). Before
   * each CLI batch it waits, abortably, until `gmIdle()` holds (polling every `pollMs`), then takes one day ask with
   * `takeDayAsk()`; an abort or a refused ask skips the rest (those chunks keep `content_type` NULL). Never throws.
   * #436: batches are packed by bytes for `maxPromptBytes` (the client's prompt cap), so no batch fails on the cap.
   */
  async classifyChunkSubset(
    documentId: string,
    chunks: TextChunk[],
    opts: {
      gmIdle: () => boolean;
      takeDayAsk: () => boolean;
      signal?: AbortSignal;
      pollMs?: number;
      /** #332: the region-assist client (no internal retries), so one `takeDayAsk` pays for exactly one CLI run. */
      llm?: Pick<LLMClient, 'complete' | 'parseJSON'>;
      /** #436: the prompt cap of `llm`; default the region-assist client's. */
      maxPromptBytes?: number;
    },
  ): Promise<void> {
    const pollMs = opts.pollMs ?? 1000;
    const sleep = (ms: number): Promise<boolean> => new Promise((resolve) => {
      if (opts.signal?.aborted) return resolve(false);
      const timer = setTimeout(() => { opts.signal?.removeEventListener('abort', onAbort); resolve(true); }, ms);
      timer.unref?.();
      const onAbort = (): void => { clearTimeout(timer); resolve(false); };
      opts.signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const plan = planClassifyBatches(chunks, opts.maxPromptBytes ?? LLM_ASSIST_CLIENT_MAX_PROMPT_BYTES);
      await this.classifyChunks(documentId, chunks, plan, async () => {
        while (!opts.gmIdle()) {
          if (!(await sleep(pollMs))) return false;
        }
        if (opts.signal?.aborted) return false;
        return opts.takeDayAsk();
      }, opts.llm);
    } catch {
      console.warn('[VectorizationService] classifyChunkSubset failed');
    }
  }

  /**
   * #340 (owner decision on the issue): whole-document classification with its own spend controls. Only chunks whose
   * `content_type` is still NULL count (a repeat run over a classified document costs nothing). Before any call: the
   * off switch and the per-run call ceiling (`classificationGate`), then an all-or-nothing reservation from the
   * per-day call budget (`reserveClassifyCalls`). A refusal logs one fixed line and classifies nothing (the import
   * itself completes; NULL is handled by search). A batch that fails once started leaves its chunks NULL; they count
   * again, inside the budget, on the next run. Campaign-scope vectorizes run one at a time (`campaignIndexSlot`) and,
   * since #395, under the document's ingest claim; the daily budget bounds any repeat reservation over the same chunks.
   * #436: the off switch is checked before planning (no pass over the book when off); the call count is the number of
   * byte-packed batches (`planClassifyBatches`), which stays ceil(pending / 50) because items are bounded (A1).
   */
  private async classifyWholeDocument(documentId: string, chunks: TextChunk[]): Promise<void> {
    if (chunks.length === 0) return;
    const nullIds = new Set(
      (this.db.getDatabase()
        .prepare('SELECT id FROM text_chunks WHERE document_id = ? AND content_type IS NULL')
        .all(documentId) as Array<{ id: string }>).map((r) => r.id),
    );
    const pending = chunks.filter((c) => nullIds.has(c.id));
    if (pending.length === 0) return;
    const offGate = classificationGate(0);
    if (!offGate.ok && offGate.reason === 'off') {
      console.warn('[VectorizationService] chunk classification off');
      return;
    }
    const plan = planClassifyBatches(pending, CLASSIFY_PROMPT_MAX_BYTES);
    const calls = plan.ranges.length;
    const gate = classificationGate(calls);
    if (!gate.ok) {
      console.warn(gate.reason === 'off'
        ? '[VectorizationService] chunk classification off'
        : '[VectorizationService] chunk classification skipped: over the per-run call ceiling');
      return;
    }
    if (!reserveClassifyCalls(this.db.getDatabase(), calls, Date.now())) {
      console.warn('[VectorizationService] chunk classification skipped: daily classification budget reached');
      return;
    }
    await this.classifyChunks(documentId, pending, plan, undefined, this.classifyLlm);
  }

  /**
   * Classifies `chunks` batch by batch along `plan`. #436: each batch is rebuilt with the planner's item function, then
   * size-checked BEFORE `beforeBatch` (the per-batch charge on the live path), so an over-cap batch (never expected:
   * planned bytes equal sent bytes) is skipped with no charge and no call. On the whole-document path the call was
   * reserved up front (all or nothing, never refunded), so a skipped batch forfeits its reserved call. A failed batch
   * logs a fixed reason word (`size` | `cli` | `parse`), never the error text (it can carry CLI or model output).
   * Answers apply only integer in-batch ids in `[0, batch.length)`; for a duplicate id the first entry wins.
   */
  private async classifyChunks(
    documentId: string,
    chunks: TextChunk[],
    plan: ClassifyPlan,
    beforeBatch?: () => Promise<boolean>,
    llmOverride?: Pick<LLMClient, 'complete' | 'parseJSON'>,
  ): Promise<void> {
    const llm = llmOverride ?? this.llmClient;
    if (!llm) return;
    const stmt = this.db.getDatabase().prepare(
      'UPDATE text_chunks SET content_type = ?, tags = ? WHERE id = ?'
    );
    for (const [start, end] of plan.ranges) {
      const batch = chunks.slice(start, end);
      const user = JSON.stringify(batch.map((c, localId) => classifyItem(c.content, localId, plan.itemMaxBytes)));
      if (Buffer.byteLength(user, 'utf8') > plan.maxPromptBytes) {
        console.warn('[VectorizationService] classifyChunks: batch over prompt cap, skipped');
        continue;
      }
      if (beforeBatch && !(await beforeBatch())) return;
      let stage: 'cli' | 'parse' = 'cli';
      try {
        const response = await llm.complete(CLASSIFICATION_SYSTEM_PROMPT, user);
        stage = 'parse';
        const parsed = llm.parseJSON(response.text) as { results?: unknown[] };
        if (!parsed?.results || !Array.isArray(parsed.results)) {
          console.warn('[VectorizationService] classifyChunks: unexpected LLM response shape, skipping batch');
          continue;
        }
        const updateBatch = this.db.getDatabase().transaction(() => {
          // #436 item 2: only integer in-batch ids apply (no "0" coercion, no inherited names); first duplicate wins.
          const seen = new Set<number>();
          for (const entry of parsed.results!) {
            if (typeof entry !== 'object' || entry === null) continue;
            const result = entry as { id?: unknown; content_type?: string; tags?: unknown };
            const id = result.id;
            if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id >= batch.length || seen.has(id)) continue;
            seen.add(id);
            const chunk = batch[id];
            const contentType = ALLOWED_CONTENT_TYPES.has(result.content_type ?? '')
              ? result.content_type!
              : 'other';
            const tags = Array.isArray(result.tags)
              ? result.tags.filter((t): t is string => typeof t === 'string' && ALLOWED_TAGS.has(t)).slice(0, 5)
              : [];
            stmt.run(contentType, JSON.stringify(tags), chunk.id);
          }
        });
        updateBatch();
      } catch (err) {
        // SEC (#436 S1): fixed reason word only; err.message can hold CLI stderr or model output (log forging).
        const reason = stage === 'cli' && err instanceof Error && /exceeds maximum size/.test(err.message) ? 'size' : stage;
        console.warn('[VectorizationService] classifyChunks: batch failed for doc:', documentId, reason);
        // Graceful degradation: continue to next batch
      }
    }
  }

  async search(
    target: CollectionTarget,
    query: string,
    maxResults: number = 5,
    documentFilter?: string
  ): Promise<ChunkResult[]> {
    const trimmedQuery = query.trim().slice(0, 1000);
    if (!trimmedQuery) {
      throw new ValidationError('Query cannot be empty');
    }

    const clampedResults = Math.min(Math.max(1, maxResults), 20);
    const collectionName = this.getCollectionName(target);

    if (documentFilter && !isValidUUID(documentFilter)) {
      throw new ValidationError('Invalid document filter format');
    }
    const where = documentFilter ? { document_id: documentFilter } : undefined;

    let result: ChromaQueryResult;
    try {
      result = await this.chromadb.query(collectionName, trimmedQuery, clampedResults, where);
    } catch {
      return [];
    }

    if (!result.ids[0] || result.ids[0].length === 0) {
      return [];
    }

    return result.ids[0].map((id, index) => {
      const meta = result.metadatas[0][index];
      const pdfPageStart = parsePdfPage(meta?.pdf_page_start);
      const pdfPageEnd = parsePdfPage(meta?.pdf_page_end);
      return {
        chunk_id: id,
        content: result.documents[0][index] || '',
        score: (() => {
          const distance = result.distances?.[0]?.[index];
          return distance !== undefined ? 1 - distance : 0;
        })(),  // Convert distance to similarity
        metadata: {
          document_id: meta?.document_id || '',
          chunk_index: parseInt(meta?.chunk_index || '0', 10),
          page_start: parseInt(meta?.page_start || '0', 10),
          page_end: parseInt(meta?.page_end || '0', 10),
          filename: meta?.filename || '',
          // #253: game-data catalog chunks (old or new label) are marked by their existing data_type; book hits never are.
          ...(meta?.data_type === 'gamedata' ? { origin: 'catalog' as const } : {}),
          // #273 (D6): only a well-formed pair of pages >= 1 is passed on; anything else is dropped.
          ...(pdfPageStart !== undefined && pdfPageEnd !== undefined
            ? { pdf_page_start: pdfPageStart, pdf_page_end: pdfPageEnd }
            : {}),
        } as ChunkMetadata,
      };
    });
  }

  /** #332 (plan Phase 3 step 4): embeds and adds `chunks` to the target's collection. No status write, no classify; throws. */
  async addChunkVectors(target: CollectionTarget, chunks: TextChunk[], filename: string): Promise<void> {
    await this.embedAndAdd(this.getCollectionName(target), chunks, filename);
  }

  /** #332 (plan Phase 3 steps 4, 6; journal replay): deletes the vectors `ids` from the target's collection; throws. */
  async removeChunkVectors(target: CollectionTarget, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.chromadb.deleteDocuments(this.getCollectionName(target), ids);
  }

  async removeDocument(target: CollectionTarget, documentId: string): Promise<void> {
    const chunks = this.db.getDatabase().prepare(
      'SELECT id FROM text_chunks WHERE document_id = ?'
    ).all(documentId) as Array<{ id: string }>;

    if (chunks.length > 0) {
      const collectionName = this.getCollectionName(target);
      try {
        await this.chromadb.deleteDocuments(collectionName, chunks.map(c => c.id));
      } catch {
        // ChromaDB may be unavailable - log but don't fail delete
      }
    }
  }

  /**
   * #273 (R2): delete every vector whose metadata `document_id` is `documentId`, whether or not `text_chunks` rows
   * still exist (after a row cascade `removeDocument` finds no ids and deletes nothing). Never creates a missing
   * collection (no-op). Unlike `removeDocument`, a Chroma failure is thrown.
   */
  async removeVectorsByDocumentId(target: CollectionTarget, documentId: string): Promise<void> {
    const collectionName = this.getCollectionName(target);
    await this.chromadb.deleteWhereIfExists(collectionName, { document_id: documentId });
  }

  /** #273 (R3): vectors of one document in its collection (0 when the collection is missing; never creates it). */
  async countByDocumentId(target: CollectionTarget, documentId: string): Promise<number> {
    return this.chromadb.countByDocumentId(this.getCollectionName(target), documentId);
  }

  /** #273 (orphan sweep): one page (limit <= 1000) of the distinct `document_id`s in a collection. */
  async listDocumentIds(
    target: CollectionTarget,
    opts: { offset: number; limit: number }
  ): Promise<{ documentIds: string[]; hasMore: boolean }> {
    return this.chromadb.listDocumentIds(this.getCollectionName(target), opts);
  }

  async removeCampaign(campaignId: string): Promise<void> {
    const target: CollectionTarget = { scope: 'campaign', campaignId };
    const collectionName = this.getCollectionName(target);
    try {
      await this.chromadb.getOrCreateCollection(collectionName);
      const count = await this.chromadb.countDocuments(collectionName);
      if (count > 0) {
        const allChunks = this.db.getDatabase().prepare(
          `SELECT tc.id FROM text_chunks tc
           JOIN documents d ON tc.document_id = d.id
           WHERE d.campaign_id = ?`
        ).all(campaignId) as Array<{ id: string }>;

        if (allChunks.length > 0) {
          await this.chromadb.deleteDocuments(collectionName, allChunks.map(c => c.id));
        }
      }
    } catch {
      // ChromaDB may be unavailable
    }
  }

  async healthCheck(): Promise<{ healthy: boolean; collectionCount?: number }> {
    const healthy = await this.chromadb.isHealthy();
    if (!healthy) {
      return { healthy: false };
    }
    return { healthy: true };
  }

  /**
   * #253: re-indexes the game-data catalog into the gamedata collection. Single-flight: runs never overlap (so an
   * older snapshot's upsert can never land after a newer run's delete), and requests made while a run is in flight
   * are merged into one trailing run ('all' subsumes any category). Resolves, never rejects, with a report filtered
   * to the caller's categories. An unknown category is a no-op (`synced`, nothing written).
   */
  syncGameData(category?: string): Promise<GameDataSyncReport> {
    if (!this.gameDataService) {
      console.warn('[VectorizationService] syncGameData: no GameDataService injected, skipping');
      return Promise.resolve({ status: 'skipped', reason: 'no_game_data_service', synced: [], failed: [] });
    }
    let cats: Set<CatalogCategory> | 'all';
    if (!category) {
      cats = 'all';
    } else {
      const known = CATALOG_CATEGORIES.find(c => c === category);
      if (!known) return Promise.resolve({ status: 'synced', synced: [], failed: [] });
      cats = new Set([known]);
    }
    return new Promise<GameDataSyncReport>((resolve) => {
      const own: CatalogCategory[] = cats === 'all'
        ? [...CATALOG_CATEGORIES]
        : CATALOG_CATEGORIES.filter(c => (cats as Set<CatalogCategory>).has(c));
      let done = false;
      // The batch this waiter is in (the pending batch object becomes the running batch, so one reference suffices).
      let batch: GameDataSyncBatch;
      const finish = (report: GameDataSyncReport): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(report);
      };
      // #350: the deadline starts at enqueue. On timeout the waiter leaves its batch (the batch's categories stay, so
      // the queued run still executes); the run is not cancelled.
      const timer = setTimeout(() => {
        if (done) return;
        const i = batch.waiters.indexOf(waiter);
        if (i !== -1) batch.waiters.splice(i, 1);
        console.warn('[VectorizationService] syncGameData: waiter timed out');
        finish({ status: 'failed', reason: 'timeout', synced: [], failed: own });
      }, GAMEDATA_SYNC_RUN_DEADLINE_MS);
      timer.unref?.();
      const waiter: GameDataSyncWaiter = { cats, resolve: finish };
      if (this.gameDataSyncRunning) {
        const pending = this.gameDataSyncPending;
        if (!pending) {
          batch = { cats: cats === 'all' ? 'all' : new Set(cats), waiters: [waiter] };
          this.gameDataSyncPending = batch;
        } else {
          if (cats === 'all' || pending.cats === 'all') pending.cats = 'all';
          else for (const c of cats) pending.cats.add(c);
          pending.waiters.push(waiter);
          batch = pending;
        }
        return;
      }
      batch = { cats, waiters: [waiter] };
      this.startGameDataRun(batch);
    });
  }

  private startGameDataRun(batch: GameDataSyncBatch): void {
    this.gameDataSyncRunning = this.runGameDataSync(batch);
  }

  /**
   * #253 (T1-1): one sync run. The whole body is inside try/catch/finally so the runner can never stall: `finally`
   * clears `running`, resolves every remaining waiter and starts the pending run (only from `finally`, so runs never
   * overlap). #350: each waiter's deadline starts when it is queued (`syncGameData`); a waiter that timed out has left
   * the batch, and the run itself keeps going. A ChromaDB call that never settles stalls the index until a restart
   * (there is no app-level ChromaDB request timeout: it would break "runs never overlap").
   */
  private async runGameDataSync(batch: GameDataSyncBatch): Promise<void> {
    const requested: CatalogCategory[] = batch.cats === 'all'
      ? [...CATALOG_CATEGORIES]
      : CATALOG_CATEGORIES.filter(c => (batch.cats as Set<CatalogCategory>).has(c));
    const synced = new Set<CatalogCategory>();
    const failed = new Set<CatalogCategory>();
    let reason: GameDataSyncReport['reason'];
    try {
      if (!(await this.chromaHealthyWithin(GAMEDATA_SYNC_HEALTH_TIMEOUT_MS))) {
        // Keep the old index: no deletes while ChromaDB is unreachable.
        reason = 'chroma_unavailable';
        for (const c of requested) failed.add(c);
      } else {
        await this.syncGameDataCategories(requested, synced, failed);
      }
    } catch (err) {
      // Fixed line; the exception text goes to the server log only, never into a report.
      console.warn('[VectorizationService] syncGameData: run failed', err instanceof Error ? err.message : String(err));
      reason = 'internal';
      synced.clear();
      for (const c of requested) failed.add(c);
    } finally {
      for (const w of [...batch.waiters]) {
        const cats = w.cats === 'all' ? requested : requested.filter(c => (w.cats as Set<CatalogCategory>).has(c));
        const s = cats.filter(c => synced.has(c));
        const f = cats.filter(c => failed.has(c));
        const status = f.length === 0 ? 'synced' : s.length === 0 ? 'failed' : 'partial';
        w.resolve({ status, ...(reason ? { reason } : {}), synced: s, failed: f });
      }
      this.gameDataSyncRunning = null;
      const next = this.gameDataSyncPending;
      this.gameDataSyncPending = null;
      if (next) this.startGameDataRun(next);
    }
  }

  /** #253 (T1-1): `isHealthy()` bounded by `ms`; a rejection or a timeout counts as unhealthy. */
  private async chromaHealthyWithin(ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
      timer.unref?.();
    });
    try {
      return await Promise.race([
        Promise.resolve().then(() => this.chromadb.isHealthy()).then(ok => ok === true, () => false),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The per-category sync of one run: each requested category is added to `synced` or `failed`. */
  private async syncGameDataCategories(
    requested: readonly CatalogCategory[],
    synced: Set<CatalogCategory>,
    failed: Set<CatalogCategory>,
  ): Promise<void> {
    const gameDataService = this.gameDataService;
    if (!gameDataService) return;
    const wanted = new Set<string>(requested);
    const want = (c: CatalogCategory): boolean => wanted.has(c);

    // SEC: Strip control chars (except tab/newline), enforce max 200 chars on metadata strings
    const sanitizeMeta = (s: string): string =>
      s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').slice(0, 200);

    const toSlug = (name: string): string =>
      name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

    const collectionName = this.getCollectionName({ scope: 'global', sourceName: 'gamedata' });
    const BATCH_SIZE = 50;

    // TEI /embed hard limit: 32 items per request. Keep sub-batches well below that.
    const EMBED_BATCH_SIZE_GAMEDATA = 25;

    const syncCategory = async (
      catName: string,
      items: Array<{ id: string; text: string; name: string }>
    ): Promise<void> => {
      // Deduplicate by ID — same item appears in multiple sourcebooks (Core + Night Market etc.). The id as it is stored
      // (#889): two that differ only in half a character would be equal at ChromaDB, which refuses duplicates.
      const seen = new Set<string>();
      items = items.map(it => ({ ...it, id: wellFormed(it.id) })).filter(it => seen.has(it.id) ? false : (seen.add(it.id), true));
      // #253: embed every item BEFORE touching the index. If TEI is down, generateEmbeddings throws here and
      // the category's existing chunks are kept (the category is reported failed) instead of being emptied.
      const embeddings: number[][] = [];
      for (let j = 0; j < items.length; j += EMBED_BATCH_SIZE_GAMEDATA) {
        const subBatch = items.slice(j, j + EMBED_BATCH_SIZE_GAMEDATA).map(it => it.text);
        embeddings.push(...await this.chromadb.generateEmbeddings(subBatch));
      }
      // Then clear the category, even when it is now empty or all-template: stale chunks from a previous sync
      // (for example items that were removed or replaced by templates) must not linger in the index.
      await this.chromadb.deleteWhere(collectionName, { data_type: 'gamedata', source: catName });
      if (items.length === 0) return;
      for (let i = 0; i < items.length; i += BATCH_SIZE) {
        const batch = items.slice(i, i + BATCH_SIZE);
        const ids = batch.map(it => it.id);
        const documents = batch.map(it => it.text);
        const metadatas = batch.map(it => ({
          data_type: 'gamedata',
          source: catName,
          item_name: sanitizeMeta(it.name),
          // Map to filename so VectorizationService.search() renders a non-empty source= attribute
          // in the XML world context. #253: the label must not claim a book (these are extracted catalog items),
          // and it has no extension so GameDataExtractor's .pdf/.md validation filter keeps excluding it.
          // catName is a code-list category, never a catalog string.
          filename: `Game data catalog — ${catName}`,
        }));
        // Embeddings were computed above (sub-batched to stay within TEI's max batch size of 32)
        await this.chromadb.upsertDocuments(collectionName, documents, metadatas, ids, embeddings.slice(i, i + BATCH_SIZE));
      }
      console.log(`[VectorizationService] syncGameData: ${catName} complete (${items.length} items)`);
    };

    // Build category→items map
    // #253: read synchronously right before the first deleteWhere, so a trailing run always indexes the newest catalog.
    const allData = gameDataService.getAll() as unknown as Record<string, unknown[]>;

    type CategoryDef = { name: CatalogCategory; items: Array<{ id: string; text: string; name: string }> };

    // Example templates (#258) are placeholders, not sourcebook rules: never index them. They would otherwise be
    // labelled "Core Rulebook" in the vector store and could be cited by the GM.
    const real = (k: string): unknown[] => (allData[k] ?? []).filter(i => (i as Record<string, unknown>).source !== 'template');

    const buildCategories = (): CategoryDef[] => {
      const cats: CategoryDef[] = [];

      // ── GameDataService categories — returns unknown[], use defensive access ──

      const defStr = (item: unknown, key: string, fallback = ''): string => {
        const r = item as Record<string, unknown>;
        return typeof r[key] === 'string' ? r[key] as string :
               typeof r[key] === 'number' ? String(r[key]) : fallback;
      };
      const defNum = (item: unknown, key: string, fallback = 0): number => {
        const r = item as Record<string, unknown>;
        return typeof r[key] === 'number' ? r[key] as number : fallback;
      };

      // weapons
      if (want('weapons')) {
        cats.push({ name: 'weapons', items: real('weapons').map(item => {
          const name = defStr(item, 'name', 'Unknown Weapon');
          const type = defStr(item, 'type');
          const damage = defStr(item, 'damage');
          const rof = defNum(item, 'rof');
          const cost = defNum(item, 'cost');
          const skill = defStr(item, 'skill');
          const concealable = (item as Record<string, unknown>)['concealable'] === true;
          const availability = defStr(item, 'availability');
          const description = defStr(item, 'description');
          const flavorText = defStr(item, 'flavorText');
          const extra = [description, flavorText].filter(Boolean).join(' ');
          const text = [
            `${name} — ${type.charAt(0).toUpperCase() + type.slice(1)} Weapon`,
            `Damage: ${damage || '—'} | ROF: ${rof} | Cost: ${cost}eb | Skill: ${skill}`,
            `${concealable ? 'Concealable' : 'Not concealable'} | Availability: ${availability}`,
            exoticRuleLines(item).join('. ').slice(0, 600), // #598
            extra,
          ].filter(Boolean).join('\n');
          return { id: `gamedata:weapons:${toSlug(name)}`, text, name };
        })});
      }

      // armor
      if (want('armor')) {
        cats.push({ name: 'armor', items: real('armor').map(item => {
          const name = defStr(item, 'name', 'Unknown Armor');
          const sp = defNum(item, 'sp');
          const penalty = defNum(item, 'penalty');
          const r = item as Record<string, unknown>;
          const covers = Array.isArray(r['covers']) ? (r['covers'] as string[]).join(', ') : '';
          const cost = defNum(item, 'cost');
          const availability = defStr(item, 'availability');
          const description = defStr(item, 'description');
          const text = [
            `${name} — Armor`,
            `SP: ${sp} | Penalty: ${penalty} | Covers: ${covers} | Cost: ${cost}eb`,
            `Availability: ${availability}`,
            description,
          ].filter(Boolean).join('\n');
          return { id: `gamedata:armor:${toSlug(name)}`, text, name };
        })});
      }

      // cyberware
      if (want('cyberware')) {
        cats.push({ name: 'cyberware', items: real('cyberware').map(item => {
          const name = defStr(item, 'name', 'Unknown Cyberware');
          const type = defStr(item, 'type');
          const humanityLoss = defStr(item, 'humanity_loss');
          const cost = defNum(item, 'cost');
          const install = defStr(item, 'install');
          const description = defStr(item, 'description');
          const r = item as Record<string, unknown>;
          const foundational = r['foundational'] === true ? ' Foundational.' : '';
          const requires = defStr(item, 'requires');
          const requiresStr = requires ? ` Requires: ${requires}.` : '';
          const text = [
            `${name} — ${type} (Cyberware)`,
            `Humanity Loss: ${humanityLoss} | Cost: ${cost}eb | Install: ${install}`,
            `${foundational}${requiresStr}`,
            description,
          ].filter(Boolean).join('\n');
          return { id: `gamedata:cyberware:${toSlug(name)}`, text, name };
        })});
      }

      // gear
      if (want('gear')) {
        cats.push({ name: 'gear', items: real('gear').map(item => {
          const name = defStr(item, 'name', 'Unknown Gear');
          const cat = defStr(item, 'category');
          const cost = defNum(item, 'cost');
          const availability = defStr(item, 'availability');
          const description = defStr(item, 'description');
          const text = [
            `${name} — ${cat} (Gear)`,
            `Cost: ${cost}eb | Availability: ${availability}`,
            description,
          ].filter(Boolean).join('\n');
          return { id: `gamedata:gear:${toSlug(name)}`, text, name };
        })});
      }

      // fashion
      if (want('fashion')) {
        cats.push({ name: 'fashion', items: real('fashion').map(item => {
          const name = defStr(item, 'name', 'Unknown Fashion');
          const cat = defStr(item, 'category');
          const style = defStr(item, 'style');
          const cost = defNum(item, 'cost');
          const availability = defStr(item, 'availability');
          const description = defStr(item, 'description');
          // #476 (R-S3): at most 20 descriptor words, invisible characters removed, line separators flattened (an LLM
          // row's words cannot open a forged chunk line), the line cut to 300 code points.
          const raw = (item as Record<string, unknown>)['style_descriptors'];
          const words = Array.isArray(raw)
            ? raw.slice(0, 20).filter((w): w is string => typeof w === 'string').map(w => stripInvisible(w.replace(DESCRIPTOR_BREAK_RE, ' ')).trim()).filter(Boolean)
            : [];
          const descriptors = words.length > 0 ? Array.from(`Descriptors: ${words.join(', ')}`).slice(0, 300).join('') : '';
          const text = [
            `${name} — ${cat} (Fashion, ${style} style)`,
            `Cost: ${cost}eb | Availability: ${availability}`,
            descriptors,
            description,
          ].filter(Boolean).join('\n');
          return { id: `gamedata:fashion:${toSlug(name)}`, text, name };
        })});
      }

      // programs
      if (want('programs')) {
        cats.push({ name: 'programs', items: real('programs').map(item => {
          const name = defStr(item, 'name', 'Unknown Program');
          const type = defStr(item, 'type');
          const cls = defStr(item, 'class');
          const cost = defNum(item, 'cost');
          const slotCost = defNum(item, 'slot_cost');
          const availability = defStr(item, 'availability');
          const effect = defStr(item, 'effect');
          const r = item as Record<string, unknown>;
          const stats = r['stats'] as Record<string, unknown> | undefined;
          const statsStr = stats
            ? `ATK: ${stats['atk'] ?? 0} | DEF: ${stats['def'] ?? 0} | REZ: ${stats['rez'] ?? 0}${stats['per'] !== undefined ? ` | PER: ${stats['per']}` : ''}${stats['spd'] !== undefined ? ` | SPD: ${stats['spd']}` : ''}`
            : '';
          // #476: the Demon stat line, only when demon_stats holds all four numbers
          const demon = r['demon_stats'];
          const demonStr = typeof demon === 'object' && demon !== null && !Array.isArray(demon)
            && ['rez', 'interface', 'net_actions', 'combat_number'].every(k => typeof (demon as Record<string, unknown>)[k] === 'number')
            ? `REZ: ${defNum(demon, 'rez')} | Interface: ${defNum(demon, 'interface')} | NET Actions: ${defNum(demon, 'net_actions')} | Combat Number: ${defNum(demon, 'combat_number')}`
            : '';
          const notes = defStr(item, 'notes');
          // Include notes only when it adds information beyond the effect text
          const notesLine = notes && notes !== effect ? `Notes: ${notes}` : '';
          const text = [
            `${name} — ${cls} (Netrunning Program)`,
            `Cost: ${cost}eb | Slot Cost: ${slotCost} | Availability: ${availability}`,
            statsStr,
            demonStr,
            effect,
            notesLine,
          ].filter(Boolean).join('\n');
          return { id: `gamedata:programs:${toSlug(name)}`, text, name };
        })});
      }

      // vehicles (include even if empty, for completeness)
      if (want('vehicles')) {
        cats.push({ name: 'vehicles', items: real('vehicles').map(item => {
          const name = defStr(item, 'name', 'Unknown Vehicle');
          const cost = defNum(item, 'cost');
          const description = defStr(item, 'description');
          // #476: printed vehicle numbers, each part only when its field is a number
          const r = item as Record<string, unknown>;
          const num = (k: string) => typeof r[k] === 'number';
          const stats = [
            num('sdp') ? `SDP: ${r['sdp']}` : '',
            num('seats') ? `Seats: ${r['seats']}${r['per_room'] === true ? ` per room${num('min_rooms') ? `, at least ${r['min_rooms']} rooms` : ''}` : ''}` : '',
            num('combat_move') ? `MOVE: ${r['combat_move']}` : '',
            num('narrative_mph') && num('narrative_kph') ? `Speed: ${r['narrative_mph']} MPH / ${r['narrative_kph']} KPH` : '',
          ].filter(Boolean).join(' | ');
          const text = [`${name} — Vehicle`, `Cost: ${cost}eb`, stats, description].filter(Boolean).join('\n');
          return { id: `gamedata:vehicles:${toSlug(name)}`, text, name };
        })});
      }

      // ── Catalog categories added in #250 (4) — read from GameDataService.getAll(), defensive access ──

      // skills
      if (want('skills')) {
        cats.push({ name: 'skills', items: real('skills').map(item => {
          const name = defStr(item, 'name', 'Unknown Skill');
          const text = [
            `${name} — Skill (${defStr(item, 'stat')})`,
            `Category: ${defStr(item, 'category')}`,
            defStr(item, 'description'),
          ].filter(Boolean).join('\n');
          return { id: `gamedata:skills:${toSlug(name)}`, text, name };
        })});
      }

      // critical-injuries (flat records: { name, location, roll 2-12, effect, quick_fix, treatment, ... })
      if (want('critical-injuries')) {
        cats.push({ name: 'critical-injuries', items: real('critical-injuries').map(item => {
          const name = defStr(item, 'name', 'Unknown Injury');
          const location = defStr(item, 'location');
          const roll = defStr(item, 'roll');
          const deathSave = defNum(item, 'death_save_penalty');
          const quickFix = defStr(item, 'quick_fix');
          const treatment = defStr(item, 'treatment');
          const text = [
            `${name} — Critical Injury (${location}, roll ${roll})`,
            defStr(item, 'effect'),
            deathSave ? `Death Save Penalty: ${deathSave}` : '',
            quickFix ? `Quick Fix: ${quickFix}` : '',
            treatment ? `Treatment: ${treatment}` : '',
          ].filter(Boolean).join('\n');
          return { id: `gamedata:critical-injuries:${location}-${toSlug(name)}`, text, name: `${name} (${location} ${roll})` };
        })});
      }

      // ammunition
      if (want('ammunition')) {
        cats.push({ name: 'ammunition', items: real('ammunition').map(item => {
          const name = defStr(item, 'name', 'Unknown Ammunition');
          const costUnit = defStr(item, 'cost_unit') === 'per_10_units' ? 'per 10 units' : 'per unit';
          const types = (item as Record<string, unknown>)['compatible_ammo_types'];
          const compatible = Array.isArray(types) ? types.join(', ') : '';
          const text = [
            `${name} — Ammunition`,
            `Cost: ${defNum(item, 'cost')}eb ${costUnit} | Availability: ${defStr(item, 'availability')}`,
            compatible ? `Compatible: ${compatible}` : '',
            defStr(item, 'description'),
            // #599: what the round does; book text on one line each
            ...(['effect', 'requirements'] as const).map((k) => capCodePoints(stripInvisible(defStr(item, k).slice(0, 2000).replace(/\s+/g, ' ')).trim(), 600)),
          ].filter(Boolean).join('\n');
          return { id: `gamedata:ammunition:${toSlug(name)}`, text, name };
        })});
      }

      // weapon-attachments
      if (want('weapon-attachments')) {
        cats.push({ name: 'weapon-attachments', items: real('weapon-attachments').map(item => {
          const name = defStr(item, 'name', 'Unknown Attachment');
          const r = item as Record<string, unknown>;
          const eligible = Array.isArray(r['eligible_weapons']) ? (r['eligible_weapons'] as unknown[]).join(', ') : '';
          const text = [
            `${name} — Weapon Attachment`,
            `Cost: ${defNum(item, 'cost')}eb | Slot Cost: ${defNum(item, 'slot_cost')} | Availability: ${defStr(item, 'availability')}`,
            eligible ? `Eligible: ${eligible}` : '',
            r['prevents_concealment'] === true ? 'Prevents concealment' : '',
            defStr(item, 'effect'),
          ].filter(Boolean).join('\n');
          return { id: `gamedata:weapon-attachments:${toSlug(name)}`, text, name };
        })});
      }

      // lifepath (#260): rows have no name; one chunk per table (A11), never one per row. Grouped with a Map
      // (table slugs are catalog strings, never plain-object keys). Without this block a requested lifepath sync
      // would report `synced` while nothing was indexed.
      if (want('lifepath')) {
        const tables = new Map<string, unknown[]>();
        for (const item of real('lifepath')) {
          const table = defStr(item, 'table');
          if (!table) continue;
          const rows = tables.get(table);
          if (rows) rows.push(item); else tables.set(table, [item]);
        }
        // Each part stays within LIFEPATH_CHUNK_MAX_CHARS so it fits the smallest getGMContext budget (2000 chars
        // including XML); rows are never split. The id uses the validated slug verbatim (toSlug would fold `a__b` and
        // `a_b` together), with a 0-based `:<part>` suffix only when a table needs several parts.
        cats.push({ name: 'lifepath', items: [...tables].flatMap(([table, rows]) => {
          const first = rows[0];
          const label = defStr(first, 'table_label', table);
          const role = defStr(first, 'role');
          const header = `${label} — Lifepath table (${role || 'generic'}, roll 1d${defNum(first, 'die')})`;
          const parts: string[][] = [];
          let cur: string[] = [];
          let len = header.length;
          for (const r of rows) {
            const min = defNum(r, 'roll_min');
            const max = defNum(r, 'roll_max', min);
            const detail = defStr(r, 'detail');
            const line = `${min === max ? min : `${min}-${max}`}: ${defStr(r, 'result')}${detail ? ` — ${detail}` : ''}`;
            if (cur.length > 0 && len + 1 + line.length > LIFEPATH_CHUNK_MAX_CHARS) {
              parts.push(cur);
              cur = [];
              len = header.length;
            }
            cur.push(line);
            len += 1 + line.length;
          }
          if (cur.length > 0) parts.push(cur);
          return parts.map((lines, i) => ({
            id: parts.length === 1 ? `gamedata:lifepath:${table}` : `gamedata:lifepath:${table}:${i}`,
            text: [header, ...lines].join('\n'),
            name: label,
          }));
        })});
      }

      // situational-modifiers (#468): one chunk for the whole category (`<name>: <value>` per row), split into parts
      // only when it would exceed LIFEPATH_CHUNK_MAX_CHARS (the smallest getGMContext budget, as for lifepath).
      if (want('situational-modifiers')) {
        const header = 'Situational modifiers — roll modifier table';
        const parts: string[][] = [];
        let cur: string[] = [];
        let len = header.length;
        for (const item of real('situational-modifiers')) {
          const value = defNum(item, 'value');
          const description = defStr(item, 'description');
          const line = `${defStr(item, 'name')}: ${value > 0 ? `+${value}` : value}${description ? ` — ${description}` : ''}`;
          if (cur.length > 0 && len + 1 + line.length > LIFEPATH_CHUNK_MAX_CHARS) {
            parts.push(cur);
            cur = [];
            len = header.length;
          }
          cur.push(line);
          len += 1 + line.length;
        }
        if (cur.length > 0) parts.push(cur);
        cats.push({ name: 'situational-modifiers', items: parts.map((lines, i) => ({
          id: parts.length === 1 ? 'gamedata:situational-modifiers' : `gamedata:situational-modifiers:${i}`,
          text: [header, ...lines].join('\n'),
          name: 'Situational modifiers',
        })) });
      }

      // role-templates (#484-#486): one chunk per role and kind (at most 20 short lines, or one kit text).
      if (want('role-templates')) {
        cats.push({ name: 'role-templates', items: real('role-templates').map(item => {
          const name = defStr(item, 'name');
          const t = item as unknown as RoleTemplate;
          return {
            id: `gamedata:role-templates:${toSlug(`${defStr(item, 'role')}-${defStr(item, 'kind')}`)}`,
            text: (t.kind === 'stats'
              ? [`${name} (roll 1d10)`, ...t.rows.map((r, i) => `${i + 1}: ${CHARACTER_STATS.map(st => `${st} ${r[st]}`).join(', ')}`)]
              : t.kind === 'skills'
                ? [`${name} (Streetrat levels; an Edgerunner buys the levels)`, ...t.skills.map(s => `${s.name} ${s.level}`)]
                : [`${name} (Streetrat and Edgerunner; "or": pick one)`, t.text,
                  ...(t.humanity_loss !== undefined ? [`Humanity Loss ${t.humanity_loss}`] : [])]).join('\n'),
            name,
          };
        }) });
      }

      // net-architecture (#573): one chunk per table column (kind and rating), at most 16 short lines, and one for the prices (#585).
      if (want('net-architecture')) {
        const rows = real('net-architecture') as unknown as NetArchitectureRow[];
        const chunk = (id: string, title: string, lines: string[]) =>
          lines.length === 0 ? [] : [{ id: `gamedata:net-architecture:${id}`, text: [title, ...lines].join('\n'), name: title }];
        cats.push({ name: 'net-architecture', items: [
          ...chunk('difficulty', 'NET Architecture difficulty ratings', rows.flatMap(r => (r.kind === 'difficulty'
            ? [`${r.rating}: Password/File/Control Node DV${r.dv}; Interface ${r.rank} has a fighting chance${r.risky_rank === undefined ? '' : `, ${r.risky_rank} or less might die`}`]
            : []))),
          ...chunk('lobby', 'NET Architecture first two floors (the Lobby, roll 1d6)', rows.flatMap(r => (r.kind === 'lobby' ? [`${r.roll}: ${r.text}`] : []))),
          ...NET_RATINGS.flatMap(rating => chunk(`body-${rating}`, `NET Architecture other floors, ${rating} (roll 3d6)`,
            rows.flatMap(r => (r.kind === 'body' && r.rating === rating ? [`${r.roll}: ${r.text}`] : [])))),
          // #585: what one of the character's own costs
          ...chunk('prices', 'Buying a NET Architecture: prices', rows.flatMap(r => (r.kind === 'price-floors'
            ? [`${r.min_floors} to ${r.max_floors} floors: ${r.cost}eb per floor, ${r.portable ? 'portable' : 'not portable'}, ${r.max_control_nodes === undefined ? 'any number of' : `at most ${r.max_control_nodes}`} Control Nodes`]
            : r.kind === 'price-feature' ? [`Password, File or Control Node with DV${r.dv}: ${r.cost}eb`]
            : r.kind === 'price-defense' ? [`Defense countered at DV${r.dv}: ${r.cost}eb`] : []))),
          // #582: one chunk per Defense a Control Node can run
          ...rows.filter(isDefenseRow).flatMap(r => chunk(`defense-${meaningNameKey(r.name)}`, `${r.name} (${r.kind} NET Architecture Defense)`,
            [r.description, ...(r.trigger ? [`Default trigger: ${r.trigger}`] : []), r.data])),
        ] });
      }

      // item-repair (#495): one chunk, a line per Price Category
      if (want('item-repair')) {
        const lines = (real('item-repair') as unknown as (ItemRepairRow | VehicleRepairRow)[]).map(r => ('damage' in r)
          ? `A vehicle, ${r.damage === 'destroyed' ? 'Destroyed' : `${r.damage === 'major' ? 'Major' : 'Minor'} Damage`}: DV${r.dv}, ${r.hours} hours`
          : `${r.category.replace(/_/g, ' ')}: DV${r.dv}, ${r.hours} hours${r.per_eb === undefined ? '' : ` for every ${r.per_eb}eb of its price`}`);
        const title = 'Repairing an item: DV and time by its Price Category';
        cats.push({ name: 'item-repair', items: lines.length === 0 ? [] : [{ id: 'gamedata:item-repair:all', text: [title, ...lines].join('\n'), name: title }] });
      }

      // medical-services (#556): one chunk per kind, a line per row
      if (want('medical-services')) {
        const rows = real('medical-services') as unknown as MedicalServiceRow[];
        const line = (r: MedicalServiceRow): string => (r.kind === 'trauma' ? `${r.name}: Humanity Loss ${r.humanity_loss}. ${r.description}`
          : r.kind === 'team-call' ? `${r.name}: 1d${r.sides} Rounds after the call`
          : r.kind === 'team' ? `${r.name}${r.count > 1 ? ` (x${r.count})` : ''}: Combat Number ${r.combat_number}, SP ${r.sp}, HP ${r.hp}, MOVE ${r.move}, BODY ${r.body}; carries ${r.carries.join(', ')}${r.skills.length > 0 ? `; Combat Number also for ${r.skills.join(', ')}` : ''}`
          : `${r.name}: ${r.cost}eb${'venue' in r ? ` at a ${r.venue}` : ''}, or a Medtech's check against DV${r.dv}${'materials' in r ? ` with materials for ${r.materials}eb` : ''}`
            + `${r.kind === 'therapy' && r.dice ? `; gives back ${r.dice} Humanity` : ''}${r.kind === 'bodysculpt' && r.humanity_loss ? `; Humanity Loss ${r.humanity_loss}` : ''}`);
        const titles: Record<MedicalServiceKind, string> = {
          therapy: 'Therapy: price, DV and effect', install: 'Installing cyberware: price and surgery DV by place',
          bodysculpt: 'Bodysculpting: price, surgery DV and Humanity Loss', trauma: 'Mental trauma: Humanity Loss',
          team: 'Trauma Team members', 'team-call': 'Trauma Team: when they arrive',
        };
        cats.push({ name: 'medical-services', items: MEDICAL_SERVICE_KINDS.flatMap((kind) => {
          const lines = rows.filter((r) => r.kind === kind).map(line);
          return lines.length === 0 ? [] : [{ id: `gamedata:medical-services:${kind}`, text: [titles[kind], ...lines].join('\n'), name: titles[kind] }];
        }) });
      }

      // range-table (#519): one chunk per table, a line per weapon type
      if (want('range-table')) {
        const rows = real('range-table') as unknown as RangeTableRow[];
        const line = (r: RangeTableRow): string => `${r.weapon}: ${r.bands.map((b) => `${b.from} to ${b.to} m/yds ${b.dv === null ? 'out of range' : `DV${b.dv}`}`).join(', ')}`;
        const titles = { single: 'Range table: DV of a single shot by weapon type and range', autofire: 'Range table: DV of Autofire by weapon type and range' };
        cats.push({ name: 'range-table', items: RANGE_MODES.flatMap((mode) => {
          const lines = rows.filter((r) => r.mode === mode).map(line);
          return lines.length === 0 ? [] : [{ id: `gamedata:range-table:${mode}`, text: [titles[mode], ...lines].join('\n'), name: titles[mode] }];
        }) });
      }

      // special-moves (#527): one chunk with all of them
      if (want('special-moves')) {
        const line = (r: SpecialMoveRow): string => [
          `${r.name} (${r.form})`, r.dv === undefined ? '' : `DV${r.dv}`, r.requires ? `needs ${r.requires.stat} ${r.requires.min}` : '',
          r.injury ? `Critical Injury ${r.injury}` : '', r.head_injury ? `at the head ${r.head_injury}` : '', r.ablate === undefined ? '' : `all worn armor loses ${r.ablate} more SP`,
          r.moved === undefined ? '' : `after moving ${r.moved} m/yds`, r.reach === undefined ? '' : `reach ${r.reach} m/yds`,
        ].filter(Boolean).join(', ');
        const lines = (real('special-moves') as unknown as SpecialMoveRow[]).map(line);
        const name = 'Martial Arts Special Moves: requirements and effects';
        cats.push({ name: 'special-moves', items: lines.length === 0 ? [] : [{ id: 'gamedata:special-moves:all', text: [name, ...lines].join('\n'), name }] });
      }

      // economy (#616): one chunk per table
      if (want('economy')) {
        const rows = real('economy') as unknown as EconomyRow[];
        const eb = (v: number | null | undefined, none: string): string => (v === undefined ? 'not readable' : v === null ? none : `${v}eb`);
        const line = (r: EconomyRow): string => (r.kind === 'lifestyle' ? `${r.name}: ${r.cost}eb per month. ${r.description}`
          : r.kind === 'housing' ? `${r.name}: rent per month ${r.corporate ? 'none, given by a Corporation' : eb(r.rent, 'none')}, to buy ${eb(r.price, 'not for sale')}`
          : r.kind === 'corporate-home' ? `From Teamwork Rank ${r.rank}: ${r.homes.join(' or ')}`
          : r.kind === 'operator' ? `Operator Rank ${r.from}${r.to > r.from ? `-${r.to}` : ''}: ${[r.reach && `sources items up to ${r.reach.replace('_', ' ')}`, r.night_market && 'can set up a Night Market', r.haggle_percent && `Haggle moves a price by ${r.haggle_percent}%`].filter(Boolean).join('; ')}`
          : r.kind === 'market-type' ? `d6 ${r.roll}: ${r.name}. ${r.description}`
          : r.kind === 'service' ? `${r.name}: ${r.cost}eb${r.treatment_dv !== undefined ? ' for the whole hospital visit, by its hardest treatment' : ''}`
          : r.kind === 'weapon-quality' ? `A weapon of ${r.cost}eb: Poor Quality ${r.poor}eb, Excellent Quality ${r.excellent}eb`
          : r.kind === 'motorpool' ? `Moto Rank ${r.from}-${r.to}: ${r.vehicles.join(', ')}`
          : r.kind === 'vehicle-upgrade' ? `${r.name}, from Moto Rank ${r.rank}, ${r.cost}eb on the open market, for ${upgradeRuleText(r)}`
          : r.kind === 'job-pay' ? `${r.name}: ${r.pay}eb per person. ${r.description}`
          : r.kind === 'hustle' ? `${r.role}, by d6: ${r.results.map((e, i) => `${i + 1} ${e.text} ${r.bands.map((b, k) => `Rank ${b.from}-${b.to} ${e.pay[k]}eb`).join(', ')}`).join('; ')}`
          : r.kind === 'market-stock' ? `${r.goods}: ${r.entries.map((e) => `${e.from}-${e.to} ${e.text}`).join('; ')}`
          : `${r.who === 'exec' ? 'An Exec' : 'Everyone else'} starts in: ${r.housing}, Lifestyle ${r.lifestyle}`);
        const titles = { lifestyle: 'Lifestyles: monthly cost and what they cover', housing: 'Housing: monthly rent and purchase price', start: 'Starting home and Lifestyle', 'corporate-home': 'Homes a Corporation gives an Exec, by Teamwork rank', operator: 'What a Fixer can source, by Operator rank', 'market-type': 'Night Market generator: goods, by d6', 'market-stock': 'Night Market generator: what the shelves have, by d100', 'job-pay': 'What a job pays per person, by danger', hustle: 'The weekly hustle: what a free week of work pays, by Role and Role Ability rank', service: 'Services and entertainment: what they cost', 'weapon-quality': 'Weapons of Poor and Excellent Quality: cost by the standard price', motorpool: 'Family Motorpool: vehicles a Nomad can have, by Moto rank', 'vehicle-upgrade': 'Nomad vehicle upgrades: the Moto rank, the price, the vehicles they fit and how often' };
        cats.push({ name: 'economy', items: ECONOMY_KINDS.flatMap((kind) => {
          const lines = rows.filter((r) => r.kind === kind).map(line);
          return lines.length === 0 ? [] : [{ id: `gamedata:economy:${kind}`, text: [titles[kind], ...lines].join('\n'), name: titles[kind] }];
        }) });
      }

      // hazards (#537): one chunk with all of them
      if (want('hazards')) {
        const line = (r: HazardRow): string => {
          switch (r.kind) {
            case 'fire': return `${r.name}: ${r.damage} damage direct to HP at the end of each Turn`;
            case 'vacuum': return `${r.name}: ${r.dice} off INT, REF and DEX at the end of each Turn without air`;
            case 'electrocution': return `${r.name}: ${r.dice} damage at once and at the end of each Turn at the source`;
            case 'radiation': return `${r.name}: like a ${r.as} fire that cannot be put out inside`;
            case 'exposure': return `${r.name}: ${r.dice} damage direct to HP at the end of each day`;
            case 'fall': return `${r.name}: DV${r.edge_dv} Athletics to catch an edge; from ${r.from} m/yds on ${r.dice} for every ${r.per} m/yds, DV${r.landing_dv} Athletics against a Broken Leg; two Cyberlegs help up to ${r.cyberleg_limit} m/yds`;
            case 'poison': return `${r.name}: Resist Torture/Drugs DV${r.dv}, else ${r.dice} damage direct to HP`;
            case 'drug': return `${r.name}: Resist Torture/Drugs DV${r.dv}, else ${r.effect}`;
            case 'ram': return `${r.name}: ${r.dice} damage to the vehicle and to what it hits, and everybody in the crash suffers ${r.injury}; on foot DEX + Evasion DV${r.dodge_dv} dodges it`;
          }
        };
        const lines = (real('hazards') as unknown as HazardRow[]).map(line);
        const name = 'Hazards: fire, vacuum, electrocution, radiation, exposure, falling, poisons, drugs and ramming';
        cats.push({ name: 'hazards', items: lines.length === 0 ? [] : [{ id: 'gamedata:hazards:all', text: [name, ...lines].join('\n'), name }] });
      }

      // npc-stat-blocks (#634): one chunk per opponent
      if (want('npc-stat-blocks')) {
        const text = (r: NpcStatBlockRow): string => [
          `${r.name}: stock NPC stat block${r.tier ? ` (${r.tier.replace('_', ' ')})` : ''}`,
          `${Object.entries(r.stats).map(([s, v]) => `${s} ${v}`).join(', ')}${r.armor_penalty ? `; armor lowers REF, DEX and MOVE by ${-r.armor_penalty}` : ''}`,
          `HP ${r.hp}, ${r.armor.name}: head SP${r.armor.head}, body SP${r.armor.body}`,
          `Weapons: ${r.weapons.map((w) => `${w.name} ${w.damage}`).join(', ')}`,
          r.role ? `${r.role}, Role Ability Rank ${r.role_ability_rank}` : '',
          `Skill Bases (STAT + Skill): ${r.skill_bases.map((b) => `${b.name} ${b.base}`).join(', ')}`,
          r.programs ? `Programs: ${r.programs.join(', ')}` : '', r.gear ? `Gear: ${r.gear}` : '',
        ].filter(Boolean).map((line) => capCodePoints(stripInvisible(line), BLOCK_LINE_MAX_CHARS)).join('\n');
        cats.push({ name: 'npc-stat-blocks', items: (real('npc-stat-blocks') as unknown as NpcStatBlockRow[]).map((r) => ({ id: `gamedata:npc-stat-blocks:${meaningNameKey(r.name)}`, text: text(r), name: r.name })) });
      }

      // encounters (#637): one chunk per table, cut between rows; names as printed, since the stat blocks can change without this category
      if (want('encounters')) {
        const rows = real('encounters') as unknown as EncounterRow[];
        cats.push({ name: 'encounters', items: ENCOUNTER_TABLES.flatMap((table) => {
          const header = `Street encounters, ${table} (roll 1d100)`;
          const parts: string[][] = [[]];
          let len = header.length;
          for (const r of rows.filter((x) => x.table === table)) {
            const line = capCodePoints(stripInvisible([`${rangeText(r)}: ${r.title}${r.sides ? ' (two sides)' : ''}${r.groups ? `: ${r.groups.map((g) => groupText(g)).join('; ')}` : ''}`, r.follow_up ? 'then a 1d10' : ''].filter(Boolean).join('; ')), ENCOUNTER_LINE_MAX_CHARS);
            if (parts.at(-1)!.length > 0 && len + 1 + line.length > LIFEPATH_CHUNK_MAX_CHARS) { parts.push([]); len = header.length; }
            parts.at(-1)!.push(line);
            len += 1 + line.length;
          }
          return parts.filter((lines) => lines.length > 0).map((lines, n) => ({ id: `gamedata:encounters:${table}${parts.length > 1 ? `:${n}` : ''}`, text: [header, ...lines].join('\n'), name: header }));
        }) });
      }

      // role-abilities (#502): one chunk per class of Team Members, per band of ranks and per audience (#504) and per ability of a Solo (#505)
      if (want('role-abilities')) {
        cats.push({ name: 'role-abilities', items: (real('role-abilities') as unknown as RoleAbilityRow[]).map((r) => {
          const ranks = (x: { from: number; to: number }): string => (x.from === x.to ? `rank ${x.from}` : `ranks ${x.from}-${x.to}`);
          const lines = r.kind === 'team-member'
            ? [`${r.name} (Team Member of an Exec, Teamwork)`, r.job, `Skills: ${r.skills.map((s) => `${s.name} ${s.level}`).join(', ')}`, ...(r.role ? [`${r.role} Role Ability at rank ${r.role_ability_rank}`] : []), `Cyberware: ${r.cyberware.join(', ')}`, `Gear: ${r.gear.join(', ')}`]
            : r.kind === 'backup'
              ? [`Backup of a Lawman, ${ranks(r)}: ${r.name}`, `${r.count} arrive. Combat Number ${r.combat_number}, SP ${r.sp}, HP ${r.hp}, MOVE ${r.move}, BODY ${r.body}`, r.text]
              : r.kind === 'impact'
              ? [`Charismatic Impact of a Rockerboy: ${r.name}`, `DV ${r.dv}${r.up_to ? `, up to ${r.up_to} people` : ''}`]
              : r.kind === 'awareness'
              ? [`Combat Awareness of a Solo: ${r.name}`, `${r.cost} ${r.cost === 1 ? 'point' : 'points'} of the rank for each step${r.max ? `, at most ${r.max} ${r.max === 1 ? 'step' : 'steps'}` : ''}`]
              : [`Operator of a Fixer, ${ranks(r)}`, `Contacts & Clients: ${r.contacts}`, `Haggle: ${r.haggle}`, `Grease: ${r.grease}`];
          const clean = lines.map((l) => stripInvisible(l));
          return { id: `gamedata:role-abilities:${r.kind}:${r.kind === 'team-member' ? meaningNameKey(r.name) : r.kind === 'impact' ? r.audience : r.kind === 'awareness' ? r.ability : r.from}`, text: capCodePoints(clean.join('\n'), LIFEPATH_CHUNK_MAX_CHARS), name: clean[0] };
        }) });
      }

      return cats;
    };

    const categories = buildCategories();
    for (const { name: catName, items } of categories) {
      try {
        await syncCategory(catName, items);
        synced.add(catName);
      } catch (err) {
        failed.add(catName);
        console.warn(
          '[VectorizationService] syncGameData: category failed (non-fatal):',
          catName,
          err instanceof Error ? err.message : String(err)
        );
      }
    }
  }

  async generateEmbeddings(texts: string[]): Promise<number[][]> {
    return this.chromadb.generateEmbeddings(texts);
  }
}

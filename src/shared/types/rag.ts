export type DocumentSourceType = 'pdf' | 'markdown';

export type DocumentStatus =
  | 'uploaded'
  | 'extracting'
  | 'chunking'
  | 'vectorizing'
  | 'ready'
  | 'error';

/** Tracks the GameData pipeline independently of the RAG pipeline status. */
export type GameDataStatus =
  | 'pending'
  | 'staged'
  | 'extracting'
  | 'extraction_complete'
  | 'extraction_failed'   // all arrays empty and at least one category failed or looked suspicious
  | 'no_game_data'        // all categories ran clean and found 0 items (text-only book, #285)
  | 'error';

/** Terminal outcomes of the game-data extraction that wrote an expansion file (the book is done, whatever the result). */
const GAME_DATA_FINISHED: readonly string[] = ['extraction_complete', 'extraction_failed', 'no_game_data'];

/** True when the extraction reached a terminal outcome (complete, failed, or no game data). 'error' is not included. */
export function isGameDataFinished(status: string | null | undefined): boolean {
  return typeof status === 'string' && GAME_DATA_FINISHED.includes(status);
}

/** Core-rulebook catalog state from what GameDataService loaded (#254). One fixed word, never row data. */
export type CoreRulebookStatus = 'loaded' | 'no_items' | 'not_imported';

/**
 * True while a book is being imported or its catalog extracted (#254). `extracting` is live server truth for
 * every extraction path. An ingest claim (`stage`) also counts, except on a disabled book (never extracts, so a
 * claim there is a rebuild), on `error`, or on a `ready` book whose extraction already finished (re-index, rebuilds,
 * LLM region replacement hold claims too).
 */
export function isImportActive(r: { status: string; game_data_status: string | null | undefined; stage?: unknown; enabled?: boolean }): boolean {
  const gds = r.game_data_status;
  if (gds === 'extracting') return true;
  return r.stage !== undefined
    && r.enabled !== false
    && gds !== 'error'
    && !(r.status === 'ready' && isGameDataFinished(gds));
}

export type ExtractionCategoryStatus = 'success' | 'failed' | 'suspicious';

export interface ValidationWarning {
  item_name: string;
  field: string;         // 'effect' | 'description' | 'notes'
  discrepancies: string; // <=200 chars from LLM, HTML-stripped
  fallback?: boolean;    // true: LLM call failed, length-ratio used instead
}

export interface ExtractionCategoryMetadata {
  status: ExtractionCategoryStatus;
  count: number;
  dropped_count?: number;        // items that failed Ajv schema validation
  low_confidence_count?: number; // items with confidence < CONFIDENCE_THRESHOLD (0.7 initial)
  table_only_count?: number;     // items sourced from price table with no LLM match
  error?: string;                // present on 'failed'
  suspicious_reason?: string;    // present on 'suspicious' (e.g. "0 items for likely-covered category")
  auto_retried?: boolean;        // true when category was retried after suspicious detection
  validation_warnings?: ValidationWarning[];
  dropped_routing_items?: Array<{ name: string; target: string; ajv_errors: string }>;  // items dropped at gear-routing destination schema check
  dropped_dedup_items?: Array<{ name: string; winning_category: string }>;              // gear items removed by cross-category dedup
  truncated_count?: number;      // items silently cut by mergeTableAndLlmItems cap
  incomplete_reason?: string;    // fewer rows than the source is known to hold (22 injuries, 66 core skills)
  derived_fields?: string[];     // fields computed in code rather than read from the source (e.g. ['cost_unit'])
  failed_chunks?: number;        // LLM chunks that threw, returned unparsable output, or a non-array answer (#285)
  carried_from_snapshot?: boolean; // untouched category copied from the previous file by a targeted re-extract (#281)
  count_corrected_from?: number;   // stale recorded count replaced by the real array length at write time (#281)
  table_conflict_names?: string[];   // programs (#261): names whose table copies disagree on stats (max 50, <=200 chars)
  unverified_stats_names?: string[]; // programs (#261): names whose stats came only from the LLM (max 50, <=200 chars)
  unresolved_counterpart_names?: string[]; // weapons (#475): exotics with no counterpart, no damage or own non-dice damage (max 50, <=200 chars)
}

export interface NormalizationWarning {
  type: 'merged_row';
  rawLine: string;         // sanitized, max 500 chars, control chars stripped
  costCell: string;        // sanitized, max 500 chars
  candidate_names?: string[];  // item names extracted from rawLine pipe-split; enables Merged Rows tab correlation
}

export interface ExtractionMetadata {
  weapons: ExtractionCategoryMetadata;
  cyberware: ExtractionCategoryMetadata;
  gear: ExtractionCategoryMetadata;
  armor: ExtractionCategoryMetadata;
  fashion: ExtractionCategoryMetadata;
  programs?: ExtractionCategoryMetadata;   // optional: absent in pre-v111 expansion files
  vehicles?: ExtractionCategoryMetadata;   // optional: absent in pre-v111 expansion files
  // #259 categories: optional, absent in expansion files extracted before they existed
  skills?: ExtractionCategoryMetadata;
  'critical-injuries'?: ExtractionCategoryMetadata;
  ammunition?: ExtractionCategoryMetadata;
  'weapon-attachments'?: ExtractionCategoryMetadata;
  lifepath?: ExtractionCategoryMetadata;   // #260: optional, absent in files extracted before lifepath existed
  'situational-modifiers'?: ExtractionCategoryMetadata;   // #468: optional, absent in files extracted before it existed
  'role-templates'?: ExtractionCategoryMetadata;          // #484: likewise
  'net-architecture'?: ExtractionCategoryMetadata;        // #573: likewise
  'item-repair'?: ExtractionCategoryMetadata;             // #495: likewise
  'medical-services'?: ExtractionCategoryMetadata;        // #556: likewise
  'range-table'?: ExtractionCategoryMetadata;             // #519: likewise
  'special-moves'?: ExtractionCategoryMetadata;           // #527: likewise
  economy?: ExtractionCategoryMetadata;                   // #616: likewise
  hazards?: ExtractionCategoryMetadata;                   // #537: likewise
  encounters?: ExtractionCategoryMetadata;                // #637: likewise
  'role-abilities'?: ExtractionCategoryMetadata;          // #502: likewise
  'npc-stat-blocks'?: ExtractionCategoryMetadata;         // #634: likewise
  extracted_at: string;          // ISO timestamp
  expected_categories?: string[];  // categories detected by RAG probe
  normalization_version?: number;
  upgrade_version?: number;   // #358: startup upgrade stamp (see UPGRADE_VERSION)
  upgrade_attempts?: { version: number; count: number };   // epic #361: failed upgrade runs at `version` (cap 3)
  source_md_hash?: string;   // #464: markdownFileHash of the staging md this catalog was extracted from (never public)
  normalization_warnings?: NormalizationWarning[];
}

export type DocumentScope = 'campaign' | 'global';

export interface RAGDocument {
  id: string;
  scope: DocumentScope;
  campaign_id: string | null;   // null for global docs
  source_name: string | null;   // e.g. 'core-rulebook'; null for campaign docs
  filename: string;
  file_hash: string;
  page_count: number;
  file_size_bytes: number;
  uploaded_at: string;
  status: DocumentStatus;
  game_data_status: GameDataStatus;
  error_message: string | null;
  enabled?: number;  // 1 = enabled (default), 0 = disabled; only used for global sourcebook docs
  source_type: DocumentSourceType;
  /** ISO timestamp when processSourcebook began; null for docs that predate v5 or aren't global sourcebooks. */
  processing_started_at?: string | null;
  /** JSON-encoded SourcebookStageTimings written on pipeline completion; null while in-progress. */
  stage_timings_json?: string | null;
  /** Number of catalog categories extracted so far. Set to 0 at extraction start, incremented per category. */
  extraction_categories_done?: number | null;
  /** Total catalog categories to extract (currently 7: weapons, cyberware, gear, armor, fashion, programs, vehicles). */
  extraction_categories_total?: number | null;
  /** Filesystem path of the persisted Docling markdown (`<name>.md`); null until a conversion completes. */
  md_cache_path?: string | null;
  /** SHA-256 hex of the source PDF; null for markdown uploads. */
  pdf_source_hash?: string | null;
  /**
   * #273 (O24): on `GET /api/sourcebooks` rows and `GET /:id/status` only. `'queued'` while the import waits on
   * `doclingSlot` or `indexingSlot`, `'active'` while its ingest claim is live, otherwise absent. Never stored.
   */
  stage?: 'queued' | 'active';
}

/** Per-stage wall-clock timings for the sourcebook import pipeline. */
export interface SourcebookStageTimings {
  pdf_conversion_ms: number;   // PDF → markdown (0 for markdown uploads)
  chunking_ms: number;          // MarkdownExtractor → text_chunks
  vectorization_ms: number;     // ChromaDB embedding + upsert
  game_data_ms: number;         // staging + game-data pipeline
  total_ms: number;             // wall clock from pipeline start to completion
}

// Legacy aliases for backward compatibility during transition
export type PDFDocument = RAGDocument;
export type PDFStatus = DocumentStatus;

export interface TextChunk {
  id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  page_start: number;
  page_end: number;
  token_count: number;
  section_title?: string;   // H1/H2 header; "Page N" for PDFs
  section_path?: string;    // "H1 > H2" full breadcrumb; undefined for PDFs
  content_type?: string;    // 'rule'|'table'|'example'|'lore'|'mechanic'|'other'|'index'
  tags?: string[];          // parsed from JSON; undefined until classified
  /** #273: absolute PDF page range from `## Page N` markers; absent (never 0) for legacy and markdown uploads. */
  pdf_page_start?: number;
  pdf_page_end?: number;
  /** #273: ids of the recovered blocks (`dm:block`) the chunk contains; persisted to `chunk_regions`. */
  region_ids?: string[];
}

export interface ChunkMetadata {
  document_id: string;
  chunk_index: number;
  page_start: number;
  page_end: number;
  filename: string;
  content_type?: string;    // null until classified
  tags?: string;            // raw JSON string from DB
  // Trace fields populated when parent-child swap fires. Intentionally included in API
  // responses for debugging (e.g. surfacing which child chunk triggered a parent hit).
  // DAEMON//MASTER is self-hosted; these UUIDs carry no secret value.
  child_chunk_id?: string;    // child chunk that triggered this result (after parent swap)
  child_chunk_index?: number; // child chunk_index for tracing
  /** #273 (D6): absolute PDF page range; absent (never 0) for legacy chunks. Flows through search and the GM context. */
  pdf_page_start?: number;
  pdf_page_end?: number;
  /** #253: 'catalog' on game-data catalog chunks (extracted item data, not sourcebook text); absent on book chunks. */
  origin?: 'catalog';
}

/** #253: result of `VectorizationService.syncGameData`, filtered to the caller's categories (code-list names only). */
export interface GameDataSyncReport {
  status: 'synced' | 'partial' | 'failed' | 'skipped';
  reason?: 'chroma_unavailable' | 'internal' | 'timeout' | 'no_game_data_service';
  synced: string[];
  failed: string[];
}

export interface ChunkResult {
  chunk_id: string;
  content: string;
  score: number;
  metadata: ChunkMetadata;
}

export type EntityType = 'npc' | 'location' | 'corporation' | 'gear';

/** Valid entity types as a Set, for runtime validation in application code */
export const VALID_ENTITY_TYPES = new Set<EntityType>(['npc', 'location', 'corporation', 'gear']);

export type ContentType = 'rule' | 'table' | 'example' | 'lore' | 'mechanic' | 'other' | 'index';

/** Valid content_type values as a Set, for runtime validation */
export const VALID_CONTENT_TYPES = new Set<ContentType>(['rule', 'table', 'example', 'lore', 'mechanic', 'other', 'index']);

export interface NPCProperties {
  role?: string;
  faction?: string;
  stats?: Record<string, number>;
}

export interface LocationProperties {
  district?: string;
  type?: string;
  dangerLevel?: string;
}

export interface CorporationProperties {
  industry?: string;
  size?: string;
  reputation?: string;
}

export interface GearProperties {
  category?: string;
  cost?: string;
  availability?: string;
}

export type EntityProperties = NPCProperties | LocationProperties | CorporationProperties | GearProperties;

export interface Entity {
  id: string;
  document_id: string;
  chunk_id: string | null;
  name: string;
  entity_type: EntityType;
  description: string;
  properties: EntityProperties;
  source_text: string;
  created_at: string;
}

export interface ExtractionResult {
  entities: Array<{
    name: string;
    entity_type: EntityType;
    description: string;
    properties: EntityProperties;
    source_text: string;
  }>;
}

// === Unified Search Types ===

export interface SearchQuery {
  query: string;
  campaign_id?: string;         // optional: omit for global-only search
  max_results?: number;
  entity_types?: EntityType[];
  document_filter?: string;
  content_type?: string;        // optional pre-filter: 'rule'|'table'|'example'|'lore'|'mechanic'|'other'
  mmr_lambda?: number;          // 0=max diversity, 1=pure relevance; MMR only applied when explicitly provided
}

export interface EntitySearchResult {
  entity: Entity;
  match_type: 'name' | 'description';
  relevance: number;
}

export interface UnifiedSearchResult {
  chunks: ChunkResult[];
  entities: EntitySearchResult[];
  query: string;
  total_results: number;
}

/** Alias for acceptance criteria naming */
export type SearchResult = UnifiedSearchResult;

// === Game Data Corrections ===

export type StaleReason = 'item_not_found' | 'field_not_found' | 'value_changed' | 'invalid_item';
export type CorrectionType = 'field_patch' | 'item_upsert' | 'item_remove';

export interface GameDataCorrection {
  id: string;
  correction_type: CorrectionType;  // default 'field_patch' for legacy rows
  sourcebook_slug: string;
  category: string;
  item_name: string;
  field: string;           // empty string for item_upsert / item_remove
  old_value: string;       // empty string for item_upsert / item_remove
  new_value: string;       // empty string for item_upsert / item_remove
  item_json: string | null;// full item JSON for item_upsert; null otherwise
  source: string;
  approved_at: string;
  applied_at: string | null;
  stale: number;           // 0 = active, 1 = stale
  stale_reason: StaleReason | null;
}

import { ValidationError } from '../../../shared/errors.js';
import { VALID_ENTITY_TYPES, VALID_CONTENT_TYPES, type ContentType } from '../../../shared/types/rag.js';
import type { VectorizationService, CollectionTarget } from './VectorizationService.js';
import { detectNamedEntityPhrase, type HyDEService } from './HyDEService.js';
import type { QueryDecompositionService } from './QueryDecompositionService.js';
import type { RerankService } from './RerankService.js';
import type { DatabaseService } from '../database/sqlite.js';
import { legendMarkersFor, mapsForChunks } from '../maps/mapQueries.js';
import { entriesNamedIn } from '../world/worldQueries.js';
import { formatMapLegend } from '../maps/legendContext.js';
import { isValidUUID, isUuidShaped } from '../../../shared/utils/uuid.js';
import type {
  SearchQuery,
  UnifiedSearchResult,
  EntitySearchResult,
  ChunkResult,
  Entity,
  EntityType,
} from '../../../shared/types/rag.js';

/**
 * Escapes SQL LIKE wildcard characters to prevent wildcard abuse.
 * Escapes \ first, then % and _, so that previously-escaped characters
 * are not double-escaped.
 */
export function escapeLikePattern(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

/**
 * Escapes XML special characters and strips XML 1.0 invalid control characters.
 * Control chars 0x00-0x08, 0x0B-0x0C, 0x0E-0x1F are invalid in XML 1.0.
 */
export function escapeXml(input: string): string {
  return input
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Sanitizes a free-text query for safe use in FTS5 MATCH expressions.
 * Removes FTS5 special characters, phrase-quotes each token, skips
 * single-char tokens (FTS5 minimum term length), and caps token count.
 * Returns empty string if no usable tokens remain -- caller skips FTS5.
 *
 * Phrase-quoting each token (e.g. "sell" "item") neutralizes FTS5 operators
 * like AND, OR, NOT, NEAR -- they are treated as literal phrase searches
 * when quoted, so no explicit operator stripping is needed.
 */
export function sanitizeFtsQuery(query: string): string {
  const entity = detectNamedEntityPhrase(query);
  if (entity) {
    // Entity path scrubs more punctuation than the tokenization path below because
    // detectNamedEntityPhrase preserves trailing "," "!" "?" ";" ":" in returned phrases.
    // Guards against FTS5 injection if the entity detector is later relaxed to allow
    // apostrophes, hyphens, or Unicode.
    const scrubbed = entity.replace(/[^A-Za-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (scrubbed.length >= 2) return `"${scrubbed}"`;
  }
  const tokens = query
    .replace(/['"*:(){}[\]^!+\-.]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 2)
    .slice(0, 20);
  if (tokens.length === 0) return '';
  return tokens.map(t => `"${t}"`).join(' ');
}

interface BM25Result {
  chunk_id: string;
  content: string;
  document_id: string;
  chunk_index: number;
  page_start: number;
  page_end: number;
  filename: string;
  content_type: string | null;
  tags: string | null;
  /** #273: absolute PDF pages (NULL for legacy chunks). */
  pdf_page_start?: number | null;
  pdf_page_end?: number | null;
}

export const RRF_K = 60;

/** #273 (D6): a usable absolute PDF page: an integer >= 1. Anything else (NaN, 0, a string) is not a page. */
export function isPdfPage(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/** #273: `{ pdf_page_start, pdf_page_end }` when both are usable pages, else `{}` (absent, never 0). */
function pdfPages(start: unknown, end: unknown): { pdf_page_start?: number; pdf_page_end?: number } {
  return isPdfPage(start) && isPdfPage(end) ? { pdf_page_start: start, pdf_page_end: end } : {};
}

/** #273: cap of global sources queried per search (one Chroma query each), in `source_name` order. */
export const MAX_GLOBAL_SOURCES = 32;

/**
 * Per-source score multipliers applied after the cross-encoder reranker (#253; before it, the reranker replaced the
 * weighted score and erased them), or after RRF merge when no reranker is configured.
 * #349 (owner decision): FAQ/errata sources clarify or correct the sourcebooks, so their chunks rank above book text
 * of similar relevance. A FAQ is recognised by its source_name (`FAQ_SOURCE_RE`, e.g. the imported `corebookfaqv13`),
 * never by an exact slug. Effective order: FAQ (1.1) > other book text (1.0) > catalog (0.8).
 */
const FAQ_SOURCE_RE = /faq/i;
export const FAQ_SOURCE_WEIGHT = 1.1;
const DEFAULT_SOURCE_WEIGHT = 1.0;
/**
 * #253: multiplier for game-data catalog hits (`metadata.origin === 'catalog'`): extracted JSON ranks below book text
 * of similar relevance (PDF over JSON). With cross-encoder scores in [0, 1] a book hit wins when its score is at least
 * 0.8x the catalog hit's; a catalog hit more than 25% more relevant still ranks first. For single-list RRF (no
 * reranker), 0.8/61 < 1/(61+15), so a rank-0 catalog hit falls below every book hit in a pool of 16 or fewer. The
 * bound does not hold for larger pools (a failed reranker leaves 20 candidates, so a top catalog hit can outrank book
 * hits at ranks 15-19) nor for the decomposed `rrfMergeMulti` path, which sums ranks across lists.
 * #350: MMR (GM chat) applies it too, so it can change the selected set: relevance is the reranked weighted score, or
 * cosine x this weight when the rerank did not apply.
 */
export const CATALOG_SOURCE_WEIGHT = 0.8;

export function rrfMerge(
  vectorResults: ChunkResult[],
  bm25Results: BM25Result[],
  maxResults: number
): ChunkResult[] {
  const scores = new Map<string, { score: number; chunk: ChunkResult }>();

  vectorResults.forEach((chunk, i) => {
    scores.set(chunk.chunk_id, {
      score: 1 / (RRF_K + i + 1),
      chunk,
    });
  });

  bm25Results.forEach((result, i) => {
    const rrf = 1 / (RRF_K + i + 1);
    if (scores.has(result.chunk_id)) {
      scores.get(result.chunk_id)!.score += rrf;
    } else {
      scores.set(result.chunk_id, {
        score: rrf,
        chunk: {
          chunk_id: result.chunk_id,
          content: result.content,
          score: rrf,
          metadata: {
            document_id: result.document_id,
            chunk_index: result.chunk_index,
            page_start: result.page_start,
            page_end: result.page_end,
            filename: result.filename,
            content_type: result.content_type ?? undefined,
            tags: result.tags ?? undefined,
            ...pdfPages(result.pdf_page_start, result.pdf_page_end),
          },
        },
      });
    }
  });

  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults)
    .map(({ score, chunk }) => ({ ...chunk, score }));
}

/**
 * N-way RRF merge: merges results from multiple sub-query RRF-merged lists.
 * Each input list is already an rrfMerge output (vector+BM25 combined).
 * The double-RRF is intentional — the first pass merges within each sub-query,
 * this pass merges across sub-queries by rank position.
 */
export function rrfMergeMulti(lists: ChunkResult[][], maxResults: number): ChunkResult[] {
  const scores = new Map<string, { score: number; chunk: ChunkResult }>();

  for (const list of lists) {
    list.forEach((chunk, i) => {
      const rrf = 1 / (RRF_K + i + 1);
      if (scores.has(chunk.chunk_id)) {
        scores.get(chunk.chunk_id)!.score += rrf;
      } else {
        scores.set(chunk.chunk_id, { score: rrf, chunk });
      }
    });
  }

  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults)
    .map(({ score, chunk }) => ({ ...chunk, score }));
}

export const MMR_CANDIDATE_POOL = 20;
export const MMR_LAMBDA_DEFAULT = 0.7;

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Maximal Marginal Relevance selection.
 * candidates[i] corresponds to chunkEmbeddings[i] (and to relevance[i] when given).
 * Returns up to k chunks balancing relevance and diversity. #350: `relevance` (index-aligned) replaces the cosine
 * to the query as the relevance term; a missing or non-finite entry falls back to the cosine.
 */
export function mmrSelect(
  candidates: ChunkResult[],
  queryEmbedding: number[],
  chunkEmbeddings: number[][],
  k: number,
  lambda: number = MMR_LAMBDA_DEFAULT,
  relevance?: readonly number[]
): ChunkResult[] {
  if (candidates.length === 0) return [];
  const selected: number[] = [];
  const remaining = new Set(candidates.map((_, i) => i));

  while (selected.length < k && remaining.size > 0) {
    let bestIdx = -1;
    let bestScore = -Infinity;

    for (const i of remaining) {
      const given = relevance?.[i];
      const rel = given !== undefined && Number.isFinite(given)
        ? given
        : cosineSimilarity(chunkEmbeddings[i], queryEmbedding);
      const maxSim = selected.length === 0
        ? 0
        : Math.max(...selected.map(j => cosineSimilarity(chunkEmbeddings[i], chunkEmbeddings[j])));
      const mmrScore = lambda * rel - (1 - lambda) * maxSim;
      if (mmrScore > bestScore) { bestScore = mmrScore; bestIdx = i; }
    }

    // Every score NaN (e.g. NaN embeddings): no index wins. Fill the rest in relevance (input) order instead of
    // selecting -1 (an undefined chunk).
    if (bestIdx === -1) {
      for (const i of remaining) {
        if (selected.length >= k) break;
        selected.push(i);
      }
      break;
    }

    remaining.delete(bestIdx);
    selected.push(bestIdx);
  }

  return selected.map(i => candidates[i]);
}

/** #25: world entries in one GM context, and the share of its space they may take. */
const GM_ENTRIES_MAX = 4;
const GM_ENTRIES_SHARE = 0.25;

export class RAGSearchService {
  private vectorService: VectorizationService;
  private db: DatabaseService;
  private hydeService?: HyDEService;
  private decompositionService?: QueryDecompositionService;
  private rerankerService?: RerankService;

  constructor(vectorService: VectorizationService, db: DatabaseService, hydeService?: HyDEService, decompositionService?: QueryDecompositionService, rerankerService?: RerankService) {
    this.vectorService = vectorService;
    this.db = db;
    this.hydeService = hydeService;
    this.decompositionService = decompositionService;
    this.rerankerService = rerankerService;
  }

  async search(query: SearchQuery): Promise<UnifiedSearchResult> {
    // Input validation
    if (!query.query || typeof query.query !== 'string') {
      throw new ValidationError('Search query required');
    }
    if (query.query.length > 1000) {
      throw new ValidationError('query must be <= 1000 characters');
    }

    // campaign_id is optional — validate format only if provided
    if (query.campaign_id !== undefined && query.campaign_id !== null) {
      if (typeof query.campaign_id !== 'string') {
        throw new ValidationError('campaign_id must be a string');
      }
      if (!isValidUUID(query.campaign_id)) {
        throw new ValidationError('Invalid campaign_id format');
      }
    }

    // Validate entity_types if provided
    if (query.entity_types) {
      if (!Array.isArray(query.entity_types)) {
        throw new ValidationError('entity_types must be an array');
      }
      if (query.entity_types.length > 4) {
        throw new ValidationError('entity_types cannot have more than 4 values');
      }
      for (const et of query.entity_types) {
        if (!VALID_ENTITY_TYPES.has(et)) {
          throw new ValidationError('entity_type must be one of: npc, location, corporation, gear');
        }
      }
    }

    // Validate document_filter format if provided
    if (query.document_filter && !isValidUUID(query.document_filter)) {
      throw new ValidationError('Invalid document_filter format');
    }

    // Validate content_type against allowlist (defense-in-depth; SQL already uses parameterized query)
    if (query.content_type && !VALID_CONTENT_TYPES.has(query.content_type as ContentType)) {
      throw new ValidationError('content_type must be one of: rule, table, example, lore, mechanic, other, index');
    }

    const maxResults = Math.min(Math.max(1, query.max_results ?? 8), 20);
    // When reranker is active, fetch a wider candidate pool so the cross-encoder
    // has more to choose from. candidateCount >= maxResults always holds.
    // SEC: clamp with Math.max(1, ...) to guard against NaN/negative from invalid env var.
    const rawCandidates = parseInt(process.env.RERANKER_CANDIDATES || '20', 10);
    const naturalCandidateCount = this.rerankerService?.isEnabled()
      ? Math.min(Math.max(1, rawCandidates || 20), 20)
      : maxResults;
    // Widen upstream retrieval pool when MMR is requested so diversity selection has headroom.
    // Trade-off: when mmr_lambda is provided and naturalCandidateCount < MMR_CANDIDATE_POOL,
    // upstream fetches more candidates than it otherwise would (e.g., 20 instead of 6).
    const candidateCount = query.mmr_lambda !== undefined
      ? Math.max(naturalCandidateCount, MMR_CANDIDATE_POOL)
      : naturalCandidateCount;

    // Build vector search promises: one per global source + campaign (if provided)
    const targets: CollectionTarget[] = this.globalSourceNames().map((source_name) => ({
      scope: 'global' as const,
      sourceName: source_name,
    }));
    // Always include game data collection — stored directly in ChromaDB, not via documents table
    targets.push({ scope: 'global', sourceName: 'gamedata' });
    if (query.campaign_id) {
      targets.push({ scope: 'campaign', campaignId: query.campaign_id });
    }

    // Decomposed path: compound multi-mechanic queries fan out into per-sub-query retrievals.
    // Checked before HyDE expansion — if we take the decomposed early-return, vectorQuery is unused.
    if (this.decompositionService) {
      const subQueries = await this.decompositionService.decompose(query.query, query.campaign_id ?? undefined);
      if (subQueries.length > 1) {
        // Entity search always runs on the original query — campaign session state, not rulebook mechanics
        const entityRows = this.searchEntities(query);

        const subQueryChunks = await Promise.all(
          subQueries.map(async (subQuery) => {
            // HyDE intentionally not applied to sub-queries — they are already LLM-refined
            const subChunkArrays = await Promise.all(
              targets.map(target =>
                this.vectorService.search(target, subQuery, candidateCount, query.document_filter)
                  .catch((): ChunkResult[] => [])
              )
            );
            // Deduplicate vector results per sub-query
            const seenSubIds = new Set<string>();
            const subVectorChunks: ChunkResult[] = [];
            for (const arr of this.dropNonReadyHits(subChunkArrays)) {
              for (const chunk of arr) {
                if (!seenSubIds.has(chunk.chunk_id)) {
                  seenSubIds.add(chunk.chunk_id);
                  subVectorChunks.push(chunk);
                }
              }
            }
            subVectorChunks.sort((a, b) => b.score - a.score);
            // BM25 skip for conceptual sub-queries (mirrors line 228 behavior on normal path)
            const subBm25 = this.hydeService?.isConceptualQuery(subQuery)
              ? []
              : this.bm25Search({ ...query, query: subQuery }, candidateCount);
            return rrfMerge(subVectorChunks, subBm25, candidateCount);
          })
        );

        // Multi-list RRF across sub-queries (intentional double-RRF: each input already merged)
        let chunks = rrfMergeMulti(subQueryChunks, candidateCount);
        chunks = this.backfillClassification(chunks);
        const ranked = await this.rerank(query.query, chunks, candidateCount);
        chunks = ranked.chunks;
        // #253: weights after the reranker, which replaces scores (weights applied before it were erased)
        const weights = this.sourceWeights(chunks);
        chunks = this.applySourceWeights(chunks, weights);
        // Only apply MMR when explicitly requested
        if (query.mmr_lambda !== undefined) {
          chunks = await this.applyMmr(query.query, chunks, maxResults, query.mmr_lambda, ranked.reranked, weights);
        } else {
          chunks = chunks.slice(0, maxResults);
        }
        const resolvedChunks = this.resolveParentSections(chunks);
        const entities = this.scoreEntities(entityRows, query.query);
        return {
          chunks: resolvedChunks,
          entities,
          query: query.query,
          total_results: resolvedChunks.length + entities.length,
        };
      }
    }

    // HyDE: expand conceptual queries before vector search; BM25 always uses raw query
    const vectorQuery = this.hydeService ? await this.hydeService.expand(query.query) : query.query;

    // Fire all vector searches + entity query in parallel
    const [chunkArrays, entityRows] = await Promise.all([
      Promise.all(
        targets.map(target =>
          this.vectorService.search(target, vectorQuery, candidateCount, query.document_filter)
            .catch((): ChunkResult[] => [])
        )
      ),
      this.searchEntities(query),
    ]);

    // Flatten and deduplicate vector results
    const seenIds = new Set<string>();
    const vectorChunks: ChunkResult[] = [];
    for (const arr of this.dropNonReadyHits(chunkArrays)) {
      for (const chunk of arr) {
        if (!seenIds.has(chunk.chunk_id)) {
          seenIds.add(chunk.chunk_id);
          vectorChunks.push(chunk);
        }
      }
    }

    // Sort by cosine similarity score so RRF ranks reflect actual relevance
    vectorChunks.sort((a, b) => b.score - a.score);

    // BM25 keyword search via FTS5 — skipped for conceptual/lore queries where
    // term-frequency matching adds noise rather than precision (broad-token table
    // and TOC chunks dominate BM25 for semantic queries). When hydeService is
    // unavailable, falls back to always running BM25.
    const bm25Results = this.hydeService?.isConceptualQuery(query.query)
      ? []
      : this.bm25Search(query, candidateCount);

    // Reciprocal Rank Fusion merge
    let chunks = rrfMerge(vectorChunks, bm25Results, candidateCount);

    // Backfill content_type/tags for vector-only hits (BM25 hits already carry these from SQL)
    chunks = this.backfillClassification(chunks);

    // Cross-encoder reranking: re-scores the candidate pool against the original query.
    // Passes candidateCount so MMR has a full pool to select from when requested.
    // When reranker is disabled or unavailable, falls through to the existing RRF order.
    const ranked = await this.rerank(query.query, chunks, candidateCount);
    chunks = ranked.chunks;
    // #253: source weights after the reranker (it replaces scores, so weights applied before it were erased)
    const weights = this.sourceWeights(chunks);
    chunks = this.applySourceWeights(chunks, weights);
    // Only apply MMR when explicitly requested
    if (query.mmr_lambda !== undefined) {
      chunks = await this.applyMmr(query.query, chunks, maxResults, query.mmr_lambda, ranked.reranked, weights);
    } else {
      chunks = chunks.slice(0, maxResults);
    }

    // Resolve parent sections: swap child chunk content for full parent section context.
    // This is the small-to-big retrieval step — child chunks are scored for precision,
    // but the LLM receives the complete parent section they belong to.
    const resolvedChunks = this.resolveParentSections(chunks);

    // Score and format entity results
    const entities = this.scoreEntities(entityRows, query.query);

    return {
      chunks: resolvedChunks,
      entities,
      query: query.query,
      total_results: resolvedChunks.length + entities.length,
    };
  }

  /**
   * #273: the global `source_name`s a search queries: `ready` rows, `ORDER BY source_name`, at most
   * `MAX_GLOBAL_SOURCES` (each source is one Chroma query, so the fan-out stays bounded). The one definition, also
   * used by the retrieval self-test ("is the book among the searched sources").
   */
  globalSourceNames(): string[] {
    const rows = this.db.getDatabase().prepare(
      `SELECT DISTINCT source_name FROM documents WHERE scope = 'global' AND status = 'ready'
       ORDER BY source_name LIMIT ?`
    ).all(MAX_GLOBAL_SOURCES) as Array<{ source_name: string }>;
    return rows.map((r) => r.source_name);
  }

  /**
   * #273: drop vector hits that name a document (a UUID `document_id`) whose row is missing or not `ready` (a
   * placeholder, a row mid-rebuild, an errored row, or vectors orphaned by a cascade). Hits with no document (game
   * data carries no UUID `document_id`) are kept. One prepared `IN (...)` per call.
   */
  private dropNonReadyHits(arrays: ChunkResult[][]): ChunkResult[][] {
    const ids = new Set<string>();
    let anyUuidShaped = false;
    for (const arr of arrays) {
      for (const c of arr) {
        const id = c.metadata?.document_id;
        if (isUuidShaped(id)) anyUuidShaped = true;
        if (isValidUUID(id)) ids.add(id as string);
      }
    }
    // #438: return early only when no hit names a document; a batch holding only non-v4 UUID-shaped ids is filtered
    // against an empty ready set (fail-closed), never returned unchecked.
    if (!anyUuidShaped) return arrays;
    const list = [...ids];
    const ready = new Set(
      list.length === 0 ? [] : (this.db.getDatabase().prepare(
        `SELECT id FROM documents WHERE status = 'ready' AND id IN (${list.map(() => '?').join(', ')})`
      ).all(...list) as Array<{ id: string }>).map((r) => r.id)
    );
    return arrays.map((arr) => arr.filter((c) => {
      const id = c.metadata?.document_id;
      // #438: a non-v4 UUID-shaped id is never in `ready`, so it is dropped (fail-closed).
      return !isUuidShaped(id) || ready.has(id as string);
    }));
  }

  /**
   * #273 (P6 self-test): retrieval scoped to one document, whatever its status: a vector search of its collection
   * filtered by `document_id`, plus BM25 over its chunks, merged by RRF. No HyDE, no decomposition, no reranker, no
   * parent swap, so no LLM call. Returns at most `k` child chunks, best first; an unknown id gives `[]`.
   */
  async selfTestRetrieve(docId: string, query: string, k: number): Promise<ChunkResult[]> {
    if (!isValidUUID(docId)) throw new ValidationError('Invalid document id');
    const text = typeof query === 'string' ? query.trim().slice(0, 1000) : '';
    if (!text) return [];
    const limit = Math.min(Math.max(1, Math.floor(k) || 1), 20);
    const row = this.db.getDatabase().prepare(
      'SELECT scope, source_name, campaign_id FROM documents WHERE id = ?'
    ).get(docId) as { scope: string; source_name: string | null; campaign_id: string | null } | undefined;
    if (!row) return [];
    const target: CollectionTarget | null = row.scope === 'global' && row.source_name
      ? { scope: 'global', sourceName: row.source_name }
      : row.scope === 'campaign' && row.campaign_id
        ? { scope: 'campaign', campaignId: row.campaign_id }
        : null;
    if (!target) return [];
    const vector = await this.vectorService.search(target, text, limit, docId).catch((): ChunkResult[] => []);
    vector.sort((a, b) => b.score - a.score);
    const bm25 = this.bm25Search({ query: text, document_filter: docId }, limit, { anyStatus: true });
    return rrfMerge(vector, bm25, limit);
  }

  /**
   * #273 (P6 self-test probe rule): BM25 over one document's chunks, whatever its status. Returns at most `k`
   * (1..20) child chunk ids, best first; an unknown id gives `[]`; a non-UUID id throws `ValidationError`.
   */
  selfTestBm25(docId: string, query: string, k: number): string[] {
    if (!isValidUUID(docId)) throw new ValidationError('Invalid document id');
    const text = typeof query === 'string' ? query.trim().slice(0, 1000) : '';
    if (!text) return [];
    const limit = Math.min(Math.max(1, Math.floor(k) || 1), 20);
    return this.bm25Search({ query: text, document_filter: docId }, limit, { anyStatus: true }).map((r) => r.chunk_id);
  }

  /**
   * #50 (map search, `GET /api/maps?q=`): retrieval over the ready global sources with no LLM call: one vector query
   * per source (no `gamedata`), BM25 over ready global chunks, RRF merge. No HyDE, no decomposition, no reranker, no
   * MMR, no parent swap, so the results are raw child chunks. `k` is clamped to 1..20. `documentId` keeps to one book (#25).
   */
  async mapRetrieve(query: string, k: number, documentId?: string): Promise<ChunkResult[]> {
    const text = typeof query === 'string' ? query.trim().slice(0, 1000) : '';
    if (!text) return [];
    const limit = Math.min(Math.max(1, Math.floor(k) || 1), 20);
    const arrays = await Promise.all(
      this.globalSourceNames().map((sourceName) =>
        this.vectorService.search({ scope: 'global', sourceName }, text, limit, documentId).catch((): ChunkResult[] => [])
      )
    );
    const seen = new Set<string>();
    const vector: ChunkResult[] = [];
    for (const arr of this.dropNonReadyHits(arrays)) {
      for (const chunk of arr) {
        if (seen.has(chunk.chunk_id)) continue;
        seen.add(chunk.chunk_id);
        vector.push(chunk);
      }
    }
    vector.sort((a, b) => b.score - a.score);
    const bm25 = this.bm25Search({ query: text, document_filter: documentId }, limit);
    return rrfMerge(vector, bm25, limit);
  }

  /**
   * Delegates to RerankService when available and enabled.
   * Falls back to slicing the input to topK (already in RRF order; source weights are applied after this)
   * when no reranker is configured or when the reranker is disabled.
   * #350: `reranked` says whether the cross-encoder scores were applied (false without a reranker, when it is
   * disabled, or when it fell back), so MMR knows which score scale it got.
   */
  private async rerank(
    query: string, chunks: ChunkResult[], topK: number,
  ): Promise<{ chunks: ChunkResult[]; reranked: boolean }> {
    if (!this.rerankerService) return { chunks: chunks.slice(0, topK), reranked: false };
    return this.rerankerService.rerankWithStatus(query, chunks, topK);
  }

  /**
   * #350: MMR over the weighted pool. Relevance is the reranked weighted score when the cross-encoder scored the pool;
   * otherwise (RRF scores, ~0.016, would be swamped by the cosine diversity term) it is cosine to the query x source
   * weight, the weight applied only to a positive cosine (a weight never promotes). `weights` is keyed by chunk_id
   * because `applySourceWeights` re-sorts the pool.
   */
  private async applyMmr(
    query: string,
    chunks: ChunkResult[],
    k: number,
    lambda: number | undefined,
    reranked: boolean,
    weights: ReadonlyMap<string, number>,
  ): Promise<ChunkResult[]> {
    if (chunks.length === 0) return [];
    try {
      const texts = [query, ...chunks.map(c => c.content)];
      const embeddings = await this.vectorService.generateEmbeddings(texts);
      const queryEmbedding = embeddings[0];
      const chunkEmbeddings = embeddings.slice(1);
      const relevance = reranked
        ? chunks.map(c => c.score)
        : chunks.map((c, i) => {
          const cos = cosineSimilarity(chunkEmbeddings[i], queryEmbedding);
          return cos > 0 ? cos * (weights.get(c.chunk_id) ?? DEFAULT_SOURCE_WEIGHT) : cos;
        });
      return mmrSelect(chunks, queryEmbedding, chunkEmbeddings, k,
        lambda !== undefined ? Math.min(Math.max(0, lambda), 1) : MMR_LAMBDA_DEFAULT, relevance);
    } catch (err) {
      console.warn('[RAGSearchService] applyMmr: embedding failed, falling back to relevance order:', (err as Error).message);
      return chunks.slice(0, k);
    }
  }

  /**
   * Backfills content_type and tags for vector-only hits.
   * BM25 hits already carry these fields from SQL; vector hits need a second lookup.
   */
  private backfillClassification(chunks: ChunkResult[]): ChunkResult[] {
    const missingClassification = chunks.filter(c => c.metadata.content_type == null);
    if (missingClassification.length === 0) return chunks;

    const ids = missingClassification.map(c => c.chunk_id);
    const placeholders = ids.map(() => '?').join(', ');
    const rows = this.db.getDatabase().prepare(
      `SELECT id, content_type, tags FROM text_chunks WHERE id IN (${placeholders})`
    ).all(...ids) as Array<{ id: string; content_type: string | null; tags: string | null }>;
    const classMap = new Map(rows.map(r => [r.id, r]));
    return chunks.map(c => {
      if (c.metadata.content_type != null) return c;
      const row = classMap.get(c.chunk_id);
      if (!row) return c;
      return {
        ...c,
        metadata: {
          ...c.metadata,
          content_type: row.content_type ?? undefined,
          tags: row.tags ?? undefined,
        },
      };
    });
  }

  /**
   * Applies per-source score multipliers after the reranker (or after RRF merge without one).
   * Demotes secondary sources (FAQ, errata) so primary rulebook chunks rank higher
   * when both cover the same mechanic, and game-data catalog hits (#253) below book text.
   * Multiplicative weights demote only non-negative scores (RRF and the sigmoid reranker scores are >= 0); a
   * non-positive score is left unweighted so a weight can never promote it.
   */
  private applySourceWeights(chunks: ChunkResult[], weights: ReadonlyMap<string, number>): ChunkResult[] {
    if (chunks.length === 0) return chunks;
    const weighted = chunks.map(c => {
      if (!(c.score > 0)) return c;
      const weight = weights.get(c.chunk_id) ?? DEFAULT_SOURCE_WEIGHT;
      return weight === DEFAULT_SOURCE_WEIGHT ? c : { ...c, score: c.score * weight };
    });
    return weighted.sort((a, b) => b.score - a.score);
  }

  /**
   * Per-chunk source weight, keyed by chunk_id (one `documents` query per search; #350 reuses it for MMR).
   * #253: catalog hits are weighted from their metadata; only book hits need the source_name lookup.
   */
  private sourceWeights(chunks: ChunkResult[]): Map<string, number> {
    const weights = new Map<string, number>();
    if (chunks.length === 0) return weights;
    const ids = [...new Set(chunks.filter(c => c.metadata.origin !== 'catalog').map(c => c.metadata.document_id))];
    const sourceMap = new Map<string, string | null>();
    if (ids.length > 0) {
      const placeholders = ids.map(() => '?').join(', ');
      const rows = this.db.getDatabase().prepare(
        `SELECT id, source_name FROM documents WHERE id IN (${placeholders})`
      ).all(...ids) as Array<{ id: string; source_name: string | null }>;
      for (const r of rows) sourceMap.set(r.id, r.source_name);
    }
    for (const c of chunks) {
      let weight = DEFAULT_SOURCE_WEIGHT;
      if (c.metadata.origin === 'catalog') {
        weight = CATALOG_SOURCE_WEIGHT;
      } else {
        const sourceName = sourceMap.get(c.metadata.document_id) ?? null;
        if (sourceName !== null && FAQ_SOURCE_RE.test(sourceName)) weight = FAQ_SOURCE_WEIGHT;
      }
      weights.set(c.chunk_id, weight);
    }
    return weights;
  }

  /**
   * Post-retrieval parent section resolution.
   *
   * For each child chunk result, looks up its parent_sections row in SQLite and
   * replaces the chunk content with the parent section text. Multiple child hits
   * within the same parent are deduplicated — only the highest-scoring child is kept,
   * and its score is used for the parent result.
   *
   * Chunks with no parent (game data / ChromaDB-only, legacy data) are returned as-is.
   *
   * SECURITY: chunk IDs are validated against UUID format before being used in the
   * IN clause, guarding against a compromised ChromaDB returning arbitrary strings.
   * Parameterized placeholders prevent SQL injection regardless.
   *
   * NOTE: The IN clause is bounded by maxResults (currently 20) via the rerank trim step
   * (or rrfMerge directly when the reranker is disabled).
   */
  private resolveParentSections(chunks: ChunkResult[]): ChunkResult[] {
    if (chunks.length === 0) return chunks;

    // TIER 1 security: validate UUID format on ChromaDB-sourced chunk IDs
    const validChunks = chunks.filter(c => isValidUUID(c.chunk_id));
    const invalidChunks = chunks.filter(c => !isValidUUID(c.chunk_id));

    if (validChunks.length === 0) return chunks;

    const ids = validChunks.map(c => c.chunk_id);
    const placeholders = ids.map(() => '?').join(', ');
    const rows = this.db.getDatabase().prepare(`
      SELECT tc.id AS child_id, tc.chunk_index AS child_index,
             ps.id AS parent_id, ps.content AS parent_content,
             ps.page_start, ps.page_end, ps.pdf_page_start, ps.pdf_page_end
      FROM text_chunks tc
      LEFT JOIN parent_sections ps ON tc.parent_chunk_id = ps.id
      WHERE tc.id IN (${placeholders})
    `).all(...ids) as Array<{
      child_id: string; child_index: number;
      parent_id: string | null; parent_content: string | null;
      page_start: number; page_end: number;
      pdf_page_start: number | null; pdf_page_end: number | null;
    }>;

    const parentMap = new Map(rows.map(r => [r.child_id, r]));

    // Deduplicate: keep highest-scoring child per parent section
    const seen = new Map<string, ChunkResult>();

    // Pass through invalid-ID chunks unchanged (dedup by chunk_id)
    for (const chunk of invalidChunks) {
      if (!seen.has(chunk.chunk_id)) seen.set(chunk.chunk_id, chunk);
    }

    for (const chunk of validChunks) {
      const row = parentMap.get(chunk.chunk_id);
      if (!row?.parent_id) {
        // No parent: game data chunks (no text_chunks row → parentMap miss) or
        // legacy chunks with NULL parent_chunk_id → return as-is, dedup by chunk_id
        if (!seen.has(chunk.chunk_id)) seen.set(chunk.chunk_id, chunk);
        continue;
      }
      const existing = seen.get(row.parent_id);
      if (!existing || chunk.score > existing.score) {
        seen.set(row.parent_id, {
          chunk_id: row.parent_id,
          content: row.parent_content!,
          score: chunk.score,
          metadata: {
            ...chunk.metadata,
            page_start: row.page_start,
            page_end: row.page_end,
            // #273: the parent section's PDF pages when known, else the child's (from the search metadata)
            ...(isPdfPage(row.pdf_page_start) && isPdfPage(row.pdf_page_end)
              ? { pdf_page_start: row.pdf_page_start, pdf_page_end: row.pdf_page_end }
              : {}),
            child_chunk_id: chunk.chunk_id,
            child_chunk_index: row.child_index,
          },
        });
      }
    }

    return [...seen.values()].sort((a, b) => b.score - a.score);
  }

  private searchEntities(
    query: SearchQuery
  ): Array<Record<string, unknown>> {
    const escapedQuery = escapeLikePattern(query.query);
    const likePattern = `%${escapedQuery}%`;

    const entityTypeFilter = (query.entity_types && query.entity_types.length > 0)
      ? `AND e.entity_type IN (${query.entity_types.map(() => '?').join(', ')})`
      : '';

    let sql: string;
    const params: unknown[] = [];

    if (query.campaign_id) {
      // Campaign scope: include campaign docs + all global docs
      sql = `
        SELECT e.* FROM entities e
        JOIN documents d ON e.document_id = d.id
        WHERE (d.campaign_id = ? OR (d.scope = 'global' AND d.status = 'ready' AND d.enabled = 1))
        AND (e.name LIKE ? ESCAPE '\\' OR e.description LIKE ? ESCAPE '\\')
        ${entityTypeFilter}
        ORDER BY e.name LIKE ? ESCAPE '\\' DESC, e.name LIMIT ?
      `;
      params.push(query.campaign_id, likePattern, likePattern);
    } else {
      // Global-only: no campaign filter
      sql = `
        SELECT e.* FROM entities e
        JOIN documents d ON e.document_id = d.id
        WHERE d.scope = 'global' AND d.status = 'ready' AND d.enabled = 1
        AND (e.name LIKE ? ESCAPE '\\' OR e.description LIKE ? ESCAPE '\\')
        ${entityTypeFilter}
        ORDER BY e.name LIKE ? ESCAPE '\\' DESC, e.name LIMIT ?
      `;
      params.push(likePattern, likePattern);
    }

    if (query.entity_types && query.entity_types.length > 0) {
      params.push(...query.entity_types);
    }
    params.push(likePattern, 20);

    return this.db.getDatabase().prepare(sql).all(...params) as Array<Record<string, unknown>>;
  }

  private scoreEntities(
    rows: Array<Record<string, unknown>>,
    queryText: string
  ): EntitySearchResult[] {
    const queryLower = queryText.toLowerCase();

    return rows.map((row) => {
      // Parse properties from JSON string
      let properties: Record<string, unknown> = {};
      try {
        properties = JSON.parse(row.properties as string);
      } catch {
        properties = {};
      }

      const entity: Entity = {
        id: row.id as string,
        document_id: row.document_id as string,
        chunk_id: (row.chunk_id as string) || null,
        name: row.name as string,
        entity_type: row.entity_type as EntityType,
        description: row.description as string,
        properties,
        source_text: row.source_text as string,
        created_at: row.created_at as string,
      };

      const nameLower = entity.name.toLowerCase();
      let relevance: number;
      let match_type: 'name' | 'description';

      if (nameLower === queryLower) {
        // Exact name match
        relevance = 1.0;
        match_type = 'name';
      } else if (nameLower.includes(queryLower)) {
        // Partial name match
        relevance = 0.8;
        match_type = 'name';
      } else {
        // Description-only match
        relevance = 0.5;
        match_type = 'description';
      }

      return { entity, match_type, relevance };
    });
  }

  private bm25Search(
    query: SearchQuery,
    maxResults: number,
    // #273 (self-test only): any row status; the document filter is the whole scope.
    selfTest?: { anyStatus: true }
  ): BM25Result[] {
    const ftsQuery = sanitizeFtsQuery(query.query);
    if (!ftsQuery) return [];

    const params: unknown[] = [ftsQuery];
    // SECURITY: scopeFilter MUST only contain hardcoded SQL fragments.
    // All user-derived values MUST be in the params array as ? placeholders.
    let scopeFilter: string;

    if (selfTest) {
      // The document filter below is the whole scope
      scopeFilter = '';
    } else if (query.campaign_id) {
      // Campaign scope: global docs + this campaign's docs
      scopeFilter = `AND (d.scope = 'global' OR d.campaign_id = ?)`;
      params.push(query.campaign_id);
    } else {
      // Global-only
      scopeFilter = `AND d.scope = 'global'`;
    }

    if (query.document_filter) {
      scopeFilter += ` AND tc.document_id = ?`;
      params.push(query.document_filter);
    }
    // SECURITY: hardcoded fragment; the self-test reads a row that may not be 'ready' yet (swap step 4).
    const statusFilter = selfTest ? '' : `AND d.status = 'ready'`;

    // Content type filter — inserted before maxResults (milestone note §4: LIMIT is always last param)
    let contentTypeFilter = '';
    if (query.content_type) {
      contentTypeFilter = `AND tc.content_type = ?`;
      params.push(query.content_type);
    }

    // SECURITY: indexExcludeFilter is a hardcoded SQL fragment with no user input —
    // consistent with the scopeFilter pattern above. Index chunks are navigational
    // (TOC, glossary, separators) and match every query broadly without containing
    // rule content. Permanently excluded from BM25 regardless of caller.
    const indexExcludeFilter = `AND (tc.content_type IS NULL OR tc.content_type != 'index')`;

    params.push(maxResults);

    try {
      return this.db.getDatabase().prepare(`
        SELECT cf.chunk_id, cf.content, cf.document_id,
               tc.chunk_index, tc.page_start, tc.page_end, d.filename,
               tc.content_type, tc.tags, tc.pdf_page_start, tc.pdf_page_end
        FROM chunks_fts cf
        JOIN text_chunks tc ON cf.chunk_id = tc.id
        JOIN documents d ON tc.document_id = d.id
        WHERE chunks_fts MATCH ?
          ${statusFilter}
          ${scopeFilter}
          ${contentTypeFilter}
          ${indexExcludeFilter}
        ORDER BY cf.rank
        LIMIT ?
      `).all(...params) as BM25Result[];
    } catch (err) {
      // FTS5 MATCH can throw on malformed queries -- degrade gracefully, but log for monitoring
      console.warn('[RAGSearchService] bm25Search: FTS5 MATCH error (sanitization may need review):', (err as Error).message);
      return [];
    }
  }

  /**
   * Detect which game data categories are likely present in a sourcebook
   * by probing its ChromaDB collection with category-specific semantic queries.
   *
   * Called after vectorization, before game data extraction. Non-fatal:
   * errors return an empty set and extraction proceeds without this signal.
   *
   * @param documentId - UUID used as document_filter in vector search
   * @param sourceName - Sourcebook slug (e.g. 'black-chrome-plus'), used to
   *                     target the correct collection
   * @param threshold  - Min cosine similarity score to consider a category
   *                     present (default 0.45; tune after initial testing)
   */
  async detectExpectedCategories(
    documentId: string,
    sourceName: string,
    threshold = 0.45,
  ): Promise<Set<string>> {
    const CATEGORY_PROBES: Record<string, string> = {
      weapons:   'weapon damage eurodollars cost ranged melee firearm',
      armor:     'armor stopping power penalty covers head body protection',
      cyberware: 'cyberware humanity loss installation clinic hospital',
      gear:      'gear equipment electronics tools drugs cost eurodollars',
      fashion:   'fashion clothing style outfit hats tops bottoms eurodollars',
      // #259: costed categories only; skills and critical injuries are gated by text evidence in the extractor
      ammunition:           'ammunition rounds basic smart armor-piercing incendiary grenades rockets cost per 10',
      'weapon-attachments': 'weapon attachment scope bayonet underbarrel slot smartgun link cost',
    };

    const target: CollectionTarget = { scope: 'global', sourceName };
    const expected = new Set<string>();

    await Promise.allSettled(
      Object.entries(CATEGORY_PROBES).map(async ([category, probe]) => {
        try {
          const chunks = await this.vectorService.search(target, probe, 3, documentId);
          const topScore = chunks[0]?.score ?? 0;
          if (topScore >= threshold) {
            expected.add(category);
          }
        } catch {
          // Non-fatal — category detection failure does not block extraction
        }
      })
    );

    return expected;
  }

  /**
   * `options.mapLegends` (#339, A12): only the player chat query sets it. A chunk linked to a map with legend entries
   * may then carry a `<map_legend>`, placed only with budget left after every plain item; without it no markers query
   * runs and the output is unchanged.
   */
  async getGMContext(query: SearchQuery, maxLength: number = 4000, options: { mapLegends?: boolean } = {}): Promise<string> {
    const results = await this.search(query);
    const escapedQuery = escapeXml(query.query);
    // #25: entries come in by their name in the message, never by a LIKE over the whole message ("no" is in a lot of words)
    let named: ReturnType<typeof entriesNamedIn> = [];
    try {
      named = entriesNamedIn(this.db, query.query, GM_ENTRIES_MAX);
    } catch {
      console.warn('[RAGSearchService] getGMContext: world entry lookup failed');
    }

    if (results.chunks.length === 0 && named.length === 0) {
      // escapeXml() sanitizes &, <, >, ", ' -- output is LLM XML context, not browser HTML
      // nosemgrep: javascript.express.security.injection.raw-html-format.raw-html-format
      return `<world_context query="${escapedQuery}"></world_context>`;
    }

    // Collect all items with relevance for prioritized truncation
    type ScoredItem = { content: string; relevance: number; mapKey?: string; legendContent?: string };
    const items: ScoredItem[] = [];

    // #50 (Phase 4): the first map linked to each chunk (enabled, ready books only); a lookup failure adds no attribute.
    let chunkMaps: ReturnType<typeof mapsForChunks> = new Map();
    try {
      chunkMaps = mapsForChunks(this.db, results.chunks, 3);
    } catch {
      console.warn('[RAGSearchService] getGMContext: map lookup failed');
    }
    // #339 (A11, A12): legend markers of each chunk's first map, opt-in; a failure keeps every map= attribute.
    let legendMarkers: ReturnType<typeof legendMarkersFor> = new Map();
    if (options.mapLegends === true && chunkMaps.size > 0) {
      try {
        const keys = new Map<string, { document_id: string; region_id: string }>();
        for (const maps of chunkMaps.values()) {
          const m = maps[0];
          if (m) keys.set(`${m.document_id}/${m.region_id}`, { document_id: m.document_id, region_id: m.region_id });
        }
        legendMarkers = legendMarkersFor(this.db, [...keys.values()]);
      } catch {
        legendMarkers = new Map();
        console.warn('[RAGSearchService] getGMContext: legend lookup failed');
      }
    }

    for (const chunk of results.chunks) {
      const escapedContent = escapeXml(chunk.content);
      const escapedFilename = escapeXml(chunk.metadata.filename);
      // #273 (D6): the absolute PDF pages only when both are integers >= 1 (metadata is never interpolated raw);
      // otherwise the section values, as before.
      const usePdf = isPdfPage(chunk.metadata.pdf_page_start) && isPdfPage(chunk.metadata.pdf_page_end);
      const pageStart = usePdf ? chunk.metadata.pdf_page_start : chunk.metadata.page_start;
      const pageEnd = usePdf ? chunk.metadata.pdf_page_end : chunk.metadata.page_end;
      const pages = pageStart === pageEnd ? `${pageStart}` : `${pageStart}-${pageEnd}`;
      // #253: catalog chunks are extracted item data with no book pages: mark them and omit the pages attribute.
      const isCatalog = chunk.metadata.origin === 'catalog';
      const originAttr = isCatalog ? ' origin="catalog"' : '';
      const pagesAttr = isCatalog ? '' : ` pages="${pages}"`;
      const typeAttr = chunk.metadata.content_type
        ? ` type="${escapeXml(chunk.metadata.content_type)}"`
        : '';
      let tagsAttr = '';
      if (chunk.metadata.tags) {
        try {
          const tagArr = JSON.parse(chunk.metadata.tags) as string[];
          if (Array.isArray(tagArr) && tagArr.length > 0) {
            tagsAttr = ` tags="${escapeXml(tagArr.join(','))}"`;
          }
        } catch { /* skip malformed tags */ }
      }
      const firstMap = chunkMaps.get(chunk.chunk_id)?.[0];
      // Title (<= 200 chars), book and page are book-derived text: escapeXml covers the whole value.
      const mapAttr = firstMap
        ? ` map="${escapeXml(`${firstMap.title.slice(0, 200)} (${firstMap.book} p.${firstMap.page})`)}"`
        : '';
      const openTag = `    <chunk source="${escapedFilename}"${originAttr}${pagesAttr} relevance="${Number.isFinite(chunk.score) ? chunk.score.toFixed(2) : '0.00'}"${typeAttr}${tagsAttr}${mapAttr}>\n      ${escapedContent}`;
      const item: ScoredItem = { content: `${openTag}\n    </chunk>`, relevance: chunk.score };
      const mapKey = firstMap ? `${firstMap.document_id}/${firstMap.region_id}` : undefined;
      const legendEntries = mapKey ? legendMarkers.get(mapKey) : undefined;
      const legendBody = legendEntries ? formatMapLegend(legendEntries, query.query) : null;
      if (mapKey && legendBody !== null) {
        // Every legend field is book-derived: escapeXml covers the whole body; the tags are code literals.
        const body = escapeXml(legendBody).split('\n').join('\n        ');
        item.mapKey = mapKey;
        // nosemgrep: javascript.express.security.injection.raw-html-format.raw-html-format -- LLM prompt XML, not an HTTP response; every book-derived field is escapeXml'd above, tags are code literals
        item.legendContent = `${openTag}\n      <map_legend>\n        ${body}\n      </map_legend>\n    </chunk>`;
      }
      items.push(item);
    }

    const entryItems = named.map((e) => {
      const facts = Object.entries(e.facts).map(([k, v]) => `${escapeXml(k)}="${escapeXml(v)}"`).join(' ');
      const pageAttr = e.page === null ? '' : ` pages="${e.page}"`;
      return `    <${e.type} name="${escapeXml(e.name)}" source="${escapeXml(e.book)}"${pageAttr}>\n      <description>${escapeXml(e.description)}</description>${facts ? `\n        <properties ${facts} />` : ''}\n    </${e.type}>`;
    });

    // Sort by relevance (highest first) for prioritized inclusion
    items.sort((a, b) => b.relevance - a.relevance);

    // Build output with truncation budget -- escapedQuery is XML-safe (escapeXml called above)
    const header = `<world_context query="${escapedQuery}">`; // nosemgrep: javascript.express.security.injection.raw-html-format.raw-html-format
    const footer = '\n</world_context>';
    const rulesHeader = '\n  <relevant_rules>';
    const rulesFooter = '\n  </relevant_rules>';
    const entitiesHeader = '\n  <entities>';
    const entitiesFooter = '\n  </entities>';

    const chunks: string[] = [];
    const entities: string[] = [];
    let currentLength = header.length + footer.length;

    // Reserve space for section tags
    if (items.length > 0) currentLength += rulesHeader.length + rulesFooter.length;

    // #25: entries take at most a quarter of the space, set aside before the chunks fill it
    let entryLength = entitiesHeader.length + entitiesFooter.length;
    for (const entry of entryItems) {
      if (entryLength + entry.length + 1 > maxLength * GM_ENTRIES_SHARE) continue;
      entryLength += entry.length + 1;
      entities.push('\n' + entry);
    }
    if (entities.length > 0) currentLength += entryLength;

    const placedChunks: Array<{ index: number; item: ScoredItem }> = [];
    for (const item of items) {
      const itemWithNewline = '\n' + item.content;
      if (currentLength + itemWithNewline.length > maxLength) continue;

      currentLength += itemWithNewline.length;
      placedChunks.push({ index: chunks.length, item });
      chunks.push(itemWithNewline);
    }

    // #339 (A11): legends only after every plain item is placed, in relevance order, one per map, with leftover budget,
    // so a legend never displaces an item.
    const shownMaps = new Set<string>();
    for (const { index, item } of placedChunks) {
      if (item.legendContent === undefined || item.mapKey === undefined || shownMaps.has(item.mapKey)) continue;
      const delta = item.legendContent.length - item.content.length;
      if (currentLength + delta > maxLength) continue;
      chunks[index] = '\n' + item.legendContent;
      currentLength += delta;
      shownMaps.add(item.mapKey);
    }

    let output = header;
    if (chunks.length > 0) {
      output += rulesHeader + chunks.join('') + rulesFooter;
    }
    if (entities.length > 0) {
      output += entitiesHeader + entities.join('') + entitiesFooter;
    }
    output += footer;

    return output;
  }
}

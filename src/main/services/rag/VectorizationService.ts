import { ChromaDBService, ChromaQueryResult } from './chromadb.js';
import { DatabaseService } from '../database/sqlite.js';
import { ValidationError, ServiceUnavailableError } from '../../../shared/errors.js';
import type { TextChunk, ChunkResult, ChunkMetadata } from '../../../shared/types/rag.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Exported so routes, extractors, and RAGSearchService can construct targets
export type CollectionTarget =
  | { scope: 'campaign'; campaignId: string }
  | { scope: 'global'; sourceName: string };

export const SOURCE_NAME_REGEX = /^[a-z0-9-]{1,45}$/;
export const RESERVED_SOURCE_NAMES = new Set(['null', 'undefined', 'true', 'false']);

export class VectorizationService {
  private chromadb: ChromaDBService;
  private db: DatabaseService;

  constructor(chromadb: ChromaDBService, db: DatabaseService) {
    this.chromadb = chromadb;
    this.db = db;
  }

  private getCollectionName(target: CollectionTarget): string {
    if (target.scope === 'campaign') {
      if (!UUID_REGEX.test(target.campaignId)) {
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
    filename: string
  ): Promise<void> {
    const healthy = await this.chromadb.isHealthy();
    if (!healthy) {
      throw new ServiceUnavailableError('ChromaDB is not available');
    }

    // Update status to vectorizing
    this.db.getDatabase().prepare(
      'UPDATE documents SET status = ? WHERE id = ?'
    ).run('vectorizing', documentId);

    const collectionName = this.getCollectionName(target);
    const BATCH_SIZE = 100;

    try {
      for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
        const batch = chunks.slice(i, i + BATCH_SIZE);

        const documents = batch.map(c => c.content);
        const metadatas = batch.map(c => ({
          document_id: c.document_id,
          chunk_index: String(c.chunk_index),
          page_start: String(c.page_start),
          page_end: String(c.page_end),
          filename,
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

        // Pre-compute embeddings from enriched text; store original documents clean
        const embeddings = await this.chromadb.generateEmbeddings(enrichedTexts);
        await this.chromadb.addDocuments(collectionName, documents, metadatas, ids, embeddings);
      }

      // Update status to ready
      this.db.getDatabase().prepare(
        'UPDATE documents SET status = ? WHERE id = ?'
      ).run('ready', documentId);
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : 'Vectorization failed';
      const sanitizedMessage = rawMessage.replace(/\/[^\s]+/g, '[path]').slice(0, 200);
      this.db.getDatabase().prepare(
        'UPDATE documents SET status = ?, error_message = ? WHERE id = ?'
      ).run('error', sanitizedMessage, documentId);
      throw error;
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

    if (documentFilter && !UUID_REGEX.test(documentFilter)) {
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

    return result.ids[0].map((id, index) => ({
      chunk_id: id,
      content: result.documents[0][index] || '',
      score: (() => {
        const distance = result.distances?.[0]?.[index];
        return distance !== undefined ? 1 - distance : 0;
      })(),  // Convert distance to similarity
      metadata: {
        document_id: result.metadatas[0][index]?.document_id || '',
        chunk_index: parseInt(result.metadatas[0][index]?.chunk_index || '0', 10),
        page_start: parseInt(result.metadatas[0][index]?.page_start || '0', 10),
        page_end: parseInt(result.metadatas[0][index]?.page_end || '0', 10),
        filename: result.metadatas[0][index]?.filename || '',
      } as ChunkMetadata,
    }));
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
}

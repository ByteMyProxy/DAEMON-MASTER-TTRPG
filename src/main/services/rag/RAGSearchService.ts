import { ValidationError } from '../../../shared/errors.js';
import { VALID_ENTITY_TYPES } from '../../../shared/types/rag.js';
import type { VectorizationService } from './VectorizationService.js';
import type { DatabaseService } from '../database/sqlite.js';
import type {
  SearchQuery,
  UnifiedSearchResult,
  EntitySearchResult,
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

export class RAGSearchService {
  private vectorService: VectorizationService;
  private db: DatabaseService;

  constructor(vectorService: VectorizationService, db: DatabaseService) {
    this.vectorService = vectorService;
    this.db = db;
  }

  async search(query: SearchQuery): Promise<UnifiedSearchResult> {
    // Input validation
    if (!query.query || typeof query.query !== 'string') {
      throw new ValidationError('Search query required');
    }
    if (query.query.length > 1000) {
      throw new ValidationError('query must be <= 1000 characters');
    }
    if (!query.campaign_id || typeof query.campaign_id !== 'string') {
      throw new ValidationError('campaign_id required');
    }

    // Validate campaign_id format
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(query.campaign_id)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    // Validate entity_types if provided
    if (query.entity_types) {
      if (!Array.isArray(query.entity_types)) {
        throw new ValidationError('entity_types must be an array');
      }
      for (const et of query.entity_types) {
        if (!VALID_ENTITY_TYPES.has(et)) {
          throw new ValidationError('entity_type must be one of: npc, location, corporation, gear');
        }
      }
    }

    // Validate document_filter format if provided
    if (query.document_filter && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(query.document_filter)) {
      throw new ValidationError('Invalid document_filter format');
    }

    const maxResults = Math.min(Math.max(1, query.max_results ?? 5), 20);

    // Fire vector and entity queries in parallel
    const [chunks, entityRows] = await Promise.all([
      this.vectorService.search(
        query.campaign_id,
        query.query,
        maxResults,
        query.document_filter
      ),
      this.searchEntities(query),
    ]);

    // Score and format entity results
    const entities = this.scoreEntities(entityRows, query.query);

    return {
      chunks,
      entities,
      query: query.query,
      total_results: chunks.length + entities.length,
    };
  }

  private searchEntities(
    query: SearchQuery
  ): Array<Record<string, unknown>> {
    const escapedQuery = escapeLikePattern(query.query);
    const likePattern = `%${escapedQuery}%`;

    let sql = `
      SELECT e.* FROM entities e
      JOIN pdf_documents pd ON e.document_id = pd.id
      WHERE pd.campaign_id = ?
      AND (e.name LIKE ? ESCAPE '\\' OR e.description LIKE ? ESCAPE '\\')
    `;

    const params: unknown[] = [query.campaign_id, likePattern, likePattern];

    if (query.entity_types && query.entity_types.length > 0) {
      const placeholders = query.entity_types.map(() => '?').join(', ');
      sql += ` AND e.entity_type IN (${placeholders})`;
      params.push(...query.entity_types);
    }

    sql += ' ORDER BY e.name LIMIT ?';
    params.push(20);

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

  async getGMContext(query: SearchQuery, maxLength: number = 4000): Promise<string> {
    const results = await this.search(query);
    const escapedQuery = escapeXml(query.query);

    if (results.total_results === 0) {
      return `<world_context query="${escapedQuery}"></world_context>`;
    }

    // Collect all items with relevance for prioritized truncation
    type ScoredItem = { type: 'chunk' | 'entity'; content: string; relevance: number };
    const items: ScoredItem[] = [];

    for (const chunk of results.chunks) {
      const escapedContent = escapeXml(chunk.content);
      const escapedFilename = escapeXml(chunk.metadata.filename);
      const pages = chunk.metadata.page_start === chunk.metadata.page_end
        ? `${chunk.metadata.page_start}`
        : `${chunk.metadata.page_start}-${chunk.metadata.page_end}`;
      items.push({
        type: 'chunk',
        content: `    <chunk source="${escapedFilename}" pages="${pages}" relevance="${chunk.score.toFixed(2)}">\n      ${escapedContent}\n    </chunk>`,
        relevance: chunk.score,
      });
    }

    for (const entityResult of results.entities) {
      const entity = entityResult.entity;
      const escapedName = escapeXml(entity.name);
      const escapedDesc = escapeXml(entity.description);
      const tag = entity.entity_type;

      // Build properties attributes
      const props = entity.properties as Record<string, unknown>;
      const propAttrs = Object.entries(props)
        .map(([k, v]) => `${escapeXml(k)}="${escapeXml(String(v))}"`)
        .join(' ');
      const propsTag = propAttrs ? `\n        <properties ${propAttrs} />` : '';

      items.push({
        type: 'entity',
        content: `    <${tag} name="${escapedName}" relevance="${entityResult.relevance.toFixed(2)}">\n      <description>${escapedDesc}</description>${propsTag}\n    </${tag}>`,
        relevance: entityResult.relevance,
      });
    }

    // Sort by relevance (highest first) for prioritized inclusion
    items.sort((a, b) => b.relevance - a.relevance);

    // Build output with truncation budget
    const header = `<world_context query="${escapedQuery}">`;
    const footer = '\n</world_context>';
    const rulesHeader = '\n  <relevant_rules>';
    const rulesFooter = '\n  </relevant_rules>';
    const entitiesHeader = '\n  <entities>';
    const entitiesFooter = '\n  </entities>';

    const chunks: string[] = [];
    const entities: string[] = [];
    let currentLength = header.length + footer.length;

    // Reserve space for section tags
    const hasChunks = items.some(i => i.type === 'chunk');
    const hasEntities = items.some(i => i.type === 'entity');
    if (hasChunks) currentLength += rulesHeader.length + rulesFooter.length;
    if (hasEntities) currentLength += entitiesHeader.length + entitiesFooter.length;

    for (const item of items) {
      const itemWithNewline = '\n' + item.content;
      if (currentLength + itemWithNewline.length > maxLength) continue;

      currentLength += itemWithNewline.length;
      if (item.type === 'chunk') {
        chunks.push(itemWithNewline);
      } else {
        entities.push(itemWithNewline);
      }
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

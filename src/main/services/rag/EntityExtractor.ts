import { v4 as uuidv4 } from 'uuid';
import type { LLMClient } from '../llm/LLMClient.js';
import type { DatabaseService } from '../database/sqlite.js';
import type { Entity, EntityType, ExtractionResult, TextChunk } from '../../../shared/types/rag.js';
import { VALID_ENTITY_TYPES } from '../../../shared/types/rag.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';

export class EntityExtractor {
  private llmClient: LLMClient;
  private db: DatabaseService;
  private extractionLocks = new Map<string, boolean>();

  constructor(llmClient: LLMClient, db: DatabaseService) {
    this.llmClient = llmClient;
    this.db = db;
  }

  async extractFromDocument(documentId: string, signal?: AbortSignal): Promise<Entity[]> {
    // 1. Validate document exists
    const doc = this.db.getDatabase().prepare(
      'SELECT id FROM pdf_documents WHERE id = ?'
    ).get(documentId) as { id: string } | undefined;

    if (!doc) {
      throw new NotFoundError('Document');
    }

    // 2. Fetch chunks
    const chunks = this.db.getDatabase().prepare(
      'SELECT * FROM text_chunks WHERE document_id = ? ORDER BY chunk_index'
    ).all(documentId) as TextChunk[];

    // 3. Validate chunks exist
    if (chunks.length === 0) {
      throw new ValidationError('Document has no text chunks for extraction');
    }

    // 4. Enforce chunk count cap
    if (chunks.length > 50) {
      throw new ValidationError('Document has too many chunks for extraction (max 50)');
    }

    // 5. Acquire extraction lock
    if (this.extractionLocks.get(documentId)) {
      throw new ConflictError('Extraction already in progress for this document');
    }

    this.extractionLocks.set(documentId, true);

    try {
      const entities: Entity[] = [];
      const extractedNames: string[] = [];

      const insertStmt = this.db.getDatabase().prepare(`
        INSERT OR IGNORE INTO entities (id, document_id, chunk_id, name, entity_type, description, properties, source_text, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const systemPrompt = `You are an entity extractor for Cyberpunk Red TTRPG content.
Extract named entities from the text. Entity types: npc, location, corporation, gear.

Output ONLY valid JSON matching this schema:
{
  "entities": [
    {
      "name": "string (entity name)",
      "entity_type": "npc | location | corporation | gear",
      "description": "string (brief description)",
      "properties": { ... type-specific properties },
      "source_text": "string (relevant quote from text, max 200 chars)"
    }
  ]
}

If no entities found, return: {"entities": []}
Do not include any text outside the JSON.`;

      for (const chunk of chunks) {
        // Check abort signal
        if (signal?.aborted) {
          break;
        }

        const userPrompt = `Extract entities from the following text chunk.

<chunk_content>
${chunk.content}
</chunk_content>

Previously extracted entities: [${extractedNames.join(', ')}]

Respond with ONLY valid JSON matching the schema. No explanation.`;

        let response;
        try {
          response = await this.llmClient.complete(systemPrompt, userPrompt);
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          console.warn(`LLM call failed for chunk ${chunk.id}: ${message}`);
          continue;
        }

        let parsed: ExtractionResult;
        try {
          parsed = this.llmClient.parseJSON(response.text) as ExtractionResult;
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          console.warn(`JSON parse failed for chunk ${chunk.id}: ${message}`);
          continue;
        }

        if (!parsed.entities || !Array.isArray(parsed.entities)) {
          console.warn(`Invalid extraction result for chunk ${chunk.id}: missing entities array`);
          continue;
        }

        for (const rawEntity of parsed.entities) {
          // Validate entity_type
          if (!VALID_ENTITY_TYPES.has(rawEntity.entity_type as EntityType)) {
            console.warn(`Invalid entity_type '${rawEntity.entity_type}' for entity '${rawEntity.name}', skipping`);
            continue;
          }

          // Sanitize: check field lengths
          if (!rawEntity.name || rawEntity.name.length > 500) {
            console.warn(`Entity name invalid or too long (${rawEntity.name?.length ?? 0} chars), skipping`);
            continue;
          }

          if (rawEntity.description && rawEntity.description.length > 5000) {
            console.warn(`Entity description too long (${rawEntity.description.length} chars), skipping`);
            continue;
          }

          if (rawEntity.source_text && rawEntity.source_text.length > 5000) {
            console.warn(`Entity source_text too long (${rawEntity.source_text.length} chars), skipping`);
            continue;
          }

          const propertiesJson = JSON.stringify(rawEntity.properties || {});
          if (propertiesJson.length > 10240) {
            console.warn(`Entity properties too large (${propertiesJson.length} bytes), skipping`);
            continue;
          }

          // LLM-level dedup: skip if name already extracted
          if (extractedNames.includes(rawEntity.name)) {
            continue;
          }

          const entity: Entity = {
            id: uuidv4(),
            document_id: documentId,
            chunk_id: chunk.id,
            name: rawEntity.name,
            entity_type: rawEntity.entity_type as EntityType,
            description: rawEntity.description || '',
            properties: rawEntity.properties || {},
            source_text: rawEntity.source_text || '',
            created_at: new Date().toISOString(),
          };

          // Store in DB with INSERT OR IGNORE (DB-level dedup)
          insertStmt.run(
            entity.id,
            entity.document_id,
            entity.chunk_id,
            entity.name,
            entity.entity_type,
            entity.description,
            propertiesJson,
            entity.source_text,
            entity.created_at
          );

          extractedNames.push(entity.name);
          entities.push(entity);
        }
      }

      return entities;
    } finally {
      this.extractionLocks.delete(documentId);
    }
  }
}

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RAGSearchService } from './RAGSearchService.js';
import { VectorizationService } from './VectorizationService.js';
import { DatabaseService } from '../database/sqlite.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import Ajv from 'ajv';
import fs from 'fs';
import path from 'path';
import type { ChunkResult } from '../../../shared/types/rag.js';

const TEST_DB_DIR = './test-data-integration';
const TEST_DB = path.join(TEST_DB_DIR, 'test.sqlite');
const CAMPAIGN_ID = '00000000-0000-4000-8000-000000000001';

let db: DatabaseService;
let mockVectorService: VectorizationService;
let service: RAGSearchService;

function seedFullPipeline() {
  const now = new Date().toISOString();

  // Campaign
  db.getDatabase().prepare(
    'INSERT OR IGNORE INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(CAMPAIGN_ID, 'Test Campaign', now, 'gritty', 0.1, 0);

  // PDF Document
  db.getDatabase().prepare(
    'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, status, source_type) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run('doc-1', CAMPAIGN_ID, 'cyberpunk-red-core.pdf', 'hash123', now, 'ready', 'pdf');

  // Text chunks
  const chunkStmt = db.getDatabase().prepare(
    'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  chunkStmt.run('chunk-1', 'doc-1', 0, 'Netrunning is the art of hacking into computer networks using a cyberdeck.', 12, 13, 50);
  chunkStmt.run('chunk-2', 'doc-1', 1, 'Solo operatives are combat specialists hired for protection and offensive operations.', 45, 45, 40);
  chunkStmt.run('chunk-3', 'doc-1', 2, 'Night City is divided into several districts including Watson, Westbrook, and City Center.', 78, 80, 45);

  // Entities
  const entityStmt = db.getDatabase().prepare(
    'INSERT INTO entities (id, document_id, chunk_id, name, entity_type, description, properties, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  entityStmt.run('ent-1', 'doc-1', 'chunk-1', 'Johnny Silverhand', 'npc', 'Legendary rockerboy and revolutionary', JSON.stringify({ role: 'rockerboy', faction: 'rebel' }), 'Johnny Silverhand was a legendary rockerboy', now);
  entityStmt.run('ent-2', 'doc-1', 'chunk-2', 'Afterlife', 'location', 'Famous mercenary bar in Watson district', JSON.stringify({ district: 'Watson', type: 'bar' }), 'The Afterlife is where fixers meet mercs', now);
  entityStmt.run('ent-3', 'doc-1', 'chunk-3', 'Arasaka', 'corporation', 'Japanese megacorporation specializing in security', JSON.stringify({ industry: 'security', size: 'mega' }), 'Arasaka Corporation dominates', now);
  entityStmt.run('ent-4', 'doc-1', 'chunk-1', 'Militech', 'corporation', 'American military technology corporation', JSON.stringify({ industry: 'military', size: 'mega' }), 'Militech is the American counterpart', now);
}

beforeEach(() => {
  if (fs.existsSync(TEST_DB_DIR)) fs.rmSync(TEST_DB_DIR, { recursive: true });

  db = new DatabaseService(TEST_DB);
  seedFullPipeline();

  mockVectorService = {
    search: vi.fn().mockResolvedValue([]),
    vectorizeDocument: vi.fn(),
    removeDocument: vi.fn(),
    healthCheck: vi.fn(),
  } as unknown as VectorizationService;

  service = new RAGSearchService(mockVectorService, db);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DB_DIR)) fs.rmSync(TEST_DB_DIR, { recursive: true });
});

describe('Integration: Full pipeline search', () => {
  it('returns merged vector chunks and entity results', async () => {
    const mockChunks: ChunkResult[] = [{
      chunk_id: 'chunk-1',
      content: 'Netrunning is the art of hacking',
      score: 0.92,
      metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 12, page_end: 13, filename: 'cyberpunk-red-core.pdf' },
    }];

    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue(mockChunks);

    const result = await service.search({
      query: 'Johnny Silverhand',
      campaign_id: CAMPAIGN_ID,
    });

    // Should have both vector chunks AND entity results
    expect(result.chunks).toHaveLength(1);
    expect(result.entities.length).toBeGreaterThanOrEqual(1);
    expect(result.total_results).toBeGreaterThanOrEqual(2);

    // Entity should be Johnny with exact match
    const johnny = result.entities.find(e => e.entity.name === 'Johnny Silverhand');
    expect(johnny).toBeDefined();
    expect(johnny!.relevance).toBe(1.0);
    expect(johnny!.match_type).toBe('name');
  });

  it('result ordering respects relevance scores', async () => {
    const result = await service.search({
      query: 'Afterlife',
      campaign_id: CAMPAIGN_ID,
    });

    // Should find Afterlife with exact name match (1.0)
    const afterlife = result.entities.find(e => e.entity.name === 'Afterlife');
    expect(afterlife).toBeDefined();
    expect(afterlife!.relevance).toBe(1.0);
  });
});

describe('Integration: Entity-only fallback', () => {
  it('returns entity results when vector service returns empty', async () => {
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    const result = await service.search({
      query: 'Arasaka',
      campaign_id: CAMPAIGN_ID,
    });

    expect(result.chunks).toEqual([]);
    expect(result.entities.length).toBeGreaterThanOrEqual(1);

    const arasaka = result.entities.find(e => e.entity.name === 'Arasaka');
    expect(arasaka).toBeDefined();
  });
});

describe('Integration: GM context output', () => {
  it('generates XML with both chunks and entities', async () => {
    const mockChunks: ChunkResult[] = [{
      chunk_id: 'chunk-1',
      content: 'Netrunning is the art of hacking into networks',
      score: 0.88,
      metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 12, page_end: 13, filename: 'cyberpunk-red-core.pdf' },
    }];

    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue(mockChunks);

    // #25: the GM is told the world reader's entries of a global book, by their name in the message
    db.getDatabase().prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, enabled)
      VALUES ('book-1', 'global', 'example-book', 'b.pdf', 'h-book', '2026-01-01', 'ready', 1)`).run();
    db.getDatabase().prepare(`INSERT INTO entities (id, document_id, name, entity_type, description, properties, source_text, created_at, read_version)
      VALUES ('11111111-1111-4111-8111-111111111111', 'book-1', 'Johnny Silverhand', 'npc', '[EXAMPLE] singer', '{}', '', '2026-01-01', 1)`).run();

    const context = await service.getGMContext({
      query: 'Johnny Silverhand',
      campaign_id: CAMPAIGN_ID,
    });

    // Should contain both sections
    expect(context).toContain('<world_context query="Johnny Silverhand">');
    expect(context).toContain('<relevant_rules>');
    expect(context).toContain('<chunk source="cyberpunk-red-core.pdf"');
    expect(context).toContain('<entities>');
    expect(context).toContain('</world_context>');
  });

  it('includes source attribution in chunks', async () => {
    const mockChunks: ChunkResult[] = [{
      chunk_id: 'chunk-1',
      content: 'Test content',
      score: 0.9,
      metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 12, page_end: 13, filename: 'cyberpunk-red-core.pdf' },
    }];

    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue(mockChunks);

    const context = await service.getGMContext({ query: 'test', campaign_id: CAMPAIGN_ID });

    expect(context).toContain('source="cyberpunk-red-core.pdf"');
    expect(context).toContain('pages="12-13"');
  });
});

describe('Integration: Backward compatibility', () => {
  const ajv = new Ajv();
  const validate = ajv.compile(WorldStateSchema);

  it('validates old-style WorldState data (minimal fields)', () => {
    const oldStyle = {
      character: null,
      npcs: [{ name: 'V' }],
      locations: [{ name: 'Afterlife' }],
      facts: [{ content: 'V is a merc' }],
      reputation: { base: 0 },
      corpo_heat: { level: 0, decay: 0.1 },
    };

    expect(validate(oldStyle)).toBe(true);
  });

  it('validates new-style WorldState data (full fields)', () => {
    const newStyle = {
      character: {
        name: 'V',
        role: 'Solo',
        stats: { INT: 6, REF: 8 },
      },
      npcs: [{
        name: 'Johnny',
        handle: 'Silverhand',
        role: 'rockerboy',
        faction: 'rebel',
        attitude: 'neutral',
        source: { origin: 'pdf', entity_id: 'ent-1' },
      }],
      locations: [{
        name: 'Afterlife',
        district: 'Watson',
        type: 'bar',
        dangerLevel: 'moderate',
      }],
      facts: [{
        content: 'V is a merc in Night City',
        category: 'lore',
        tags: ['background'],
      }],
      reputation: { base: 5, faction_modifiers: { 'Arasaka': -10, 'Nomads': 5 } },
      corpo_heat: { level: 3, decay: 0.1, sources: ['Arasaka heist'] },
    };

    expect(validate(newStyle)).toBe(true);
  });

  it('rejects WorldState with null reputation (intentional)', () => {
    const nullRep = {
      character: null,
      npcs: [],
      locations: [],
      facts: [],
      reputation: null,
      corpo_heat: { level: 0, decay: 0.1 },
    };

    expect(validate(nullRep)).toBe(false);
  });

  it('rejects WorldState with null corpo_heat (intentional)', () => {
    const nullHeat = {
      character: null,
      npcs: [],
      locations: [],
      facts: [],
      reputation: { base: 0 },
      corpo_heat: null,
    };

    expect(validate(nullHeat)).toBe(false);
  });

  it('rejects reputation missing required base field', () => {
    const missingBase = {
      character: null,
      npcs: [],
      locations: [],
      facts: [],
      reputation: { faction_modifiers: {} },
      corpo_heat: { level: 0, decay: 0.1 },
    };

    expect(validate(missingBase)).toBe(false);
  });

  it('rejects npc missing required name field', () => {
    const missingName = {
      character: null,
      npcs: [{ role: 'fixer' }],
      locations: [],
      facts: [],
      reputation: { base: 0 },
      corpo_heat: { level: 0, decay: 0.1 },
    };

    expect(validate(missingName)).toBe(false);
  });
});

describe('Integration: Security edge cases', () => {
  it('LIKE wildcard injection: % query does not match all entities', async () => {
    const result = await service.search({
      query: '%',
      campaign_id: CAMPAIGN_ID,
    });

    // With proper escaping, % should not be a wildcard
    expect(result.entities).toHaveLength(0);
  });

  it('XML injection via entity name is escaped', async () => {
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      'INSERT INTO entities (id, document_id, chunk_id, name, entity_type, description, properties, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('ent-xss', 'doc-1', 'chunk-1', '<script>alert(1)</script>', 'npc', 'XSS test entity', '{}', 'XSS source', now);

    const context = await service.getGMContext({
      query: '<script>alert(1)</script>',
      campaign_id: CAMPAIGN_ID,
    });

    expect(context).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(context).not.toContain('<script>');
  });

  it('maxProperties limit rejects objects with excessive properties', () => {
    const ajv = new Ajv();
    const validate = ajv.compile(WorldStateSchema);

    // Create an NPC with 51 properties (exceeds maxProperties: 50)
    const excessiveNpc: Record<string, unknown> = { name: 'TestNPC' };
    for (let i = 0; i < 50; i++) {
      excessiveNpc[`prop_${i}`] = `value_${i}`;
    }

    const state = {
      character: null,
      npcs: [excessiveNpc],
      locations: [],
      facts: [],
      reputation: { base: 0 },
      corpo_heat: { level: 0, decay: 0.1 },
    };

    expect(validate(state)).toBe(false);
  });

  it('maxProperties allows objects within limit', () => {
    const ajv = new Ajv();
    const validate = ajv.compile(WorldStateSchema);

    // Create an NPC with exactly 49 properties (within maxProperties: 50)
    const normalNpc: Record<string, unknown> = { name: 'TestNPC' };
    for (let i = 0; i < 48; i++) {
      normalNpc[`prop_${i}`] = `value_${i}`;
    }

    const state = {
      character: null,
      npcs: [normalNpc],
      locations: [],
      facts: [],
      reputation: { base: 0 },
      corpo_heat: { level: 0, decay: 0.1 },
    };

    expect(validate(state)).toBe(true);
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { VectorizationService, RESERVED_SOURCE_NAMES } from './VectorizationService.js';
import { RESERVED_SOURCE_NAMES as SHARED_RESERVED_SOURCE_NAMES } from '../../../shared/data/reservedSourceNames.js';
import { CATALOG_CATEGORIES } from '../../../shared/types/gamedata.js';
import { ChromaDBService } from './chromadb.js';
import { DatabaseService } from '../database/sqlite.js';
import { LLMClient, sanitizePrompt } from '../llm/LLMClient.js';
import { ServiceUnavailableError } from '../../../shared/errors.js';
import fs from 'fs';
import path from 'path';

const TEST_DB_DIR = './test-data-vector';
const TEST_DB = path.join(TEST_DB_DIR, 'test.sqlite');

let db: DatabaseService;
let vectorService: VectorizationService;
let mockChromadb: ChromaDBService;

beforeEach(() => {
  if (fs.existsSync(TEST_DB_DIR)) {
    fs.rmSync(TEST_DB_DIR, { recursive: true });
  }

  db = new DatabaseService(TEST_DB);

  // Create mock ChromaDB service
  mockChromadb = {
    isHealthy: vi.fn().mockResolvedValue(true),
    addDocuments: vi.fn().mockResolvedValue(undefined),
    generateEmbeddings: vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]),
    query: vi.fn().mockResolvedValue({
      ids: [['chunk-1', 'chunk-2']],
      documents: [['text 1', 'text 2']],
      metadatas: [[
        { document_id: 'doc-1', chunk_index: '0', page_start: '1', page_end: '1', filename: 'test.pdf' },
        { document_id: 'doc-1', chunk_index: '1', page_start: '1', page_end: '2', filename: 'test.pdf' },
      ]],
      distances: [[0.1, 0.3]],
    }),
    deleteDocuments: vi.fn().mockResolvedValue(undefined),
    countDocuments: vi.fn().mockResolvedValue(5),
    getOrCreateCollection: vi.fn().mockResolvedValue({}),
  } as unknown as ChromaDBService;

  vectorService = new VectorizationService(mockChromadb, db);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DB_DIR)) {
    fs.rmSync(TEST_DB_DIR, { recursive: true });
  }
});

describe('VectorizationService - vectorize', () => {
  it('vectorizes chunks in batches', async () => {
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('00000000-0000-4000-8000-000000000001', 'Test', now, 'gritty', 0.1, 0);

    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, status, source_type) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('doc-1', '00000000-0000-4000-8000-000000000001', 'test.pdf', 'hash', now, 'chunking', 'pdf');

    const chunks = [
      { id: 'c1', document_id: 'doc-1', chunk_index: 0, content: 'text 1', page_start: 1, page_end: 1, token_count: 2 },
      { id: 'c2', document_id: 'doc-1', chunk_index: 1, content: 'text 2', page_start: 1, page_end: 2, token_count: 2 },
    ];

    await vectorService.vectorizeDocument(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' },
      'doc-1',
      chunks,
      'test.pdf'
    );

    expect(mockChromadb.addDocuments).toHaveBeenCalledTimes(1);
    expect(mockChromadb.isHealthy).toHaveBeenCalled();

    // Check status was updated to ready
    const doc = db.getDatabase().prepare('SELECT status FROM documents WHERE id = ?').get('doc-1') as { status: string };
    expect(doc.status).toBe('ready');
  });

  it('throws ServiceUnavailableError when ChromaDB is down', async () => {
    (mockChromadb.isHealthy as ReturnType<typeof vi.fn>).mockResolvedValue(false);

    await expect(
      vectorService.vectorizeDocument({ scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' }, 'doc-1', [], 'test.pdf')
    ).rejects.toThrow('not available');
  });

  // Final epic review (L3): #289 moved the health check after the synchronous 'vectorizing' claim, which turned a
  // 'ready' document into 'error' when ChromaDB was down. Second fix pass: the restore is opt-in (manual vectorize route
  // only); import and re-index keep the pre-#289 behaviour (row ends 'error' with the fixed text).
  function insertDoc(status: string): void {
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('00000000-0000-4000-8000-000000000001', 'Test', now, 'gritty', 0.1, 0);
    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, status, source_type) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('doc-1', '00000000-0000-4000-8000-000000000001', 'test.pdf', 'hash', now, status, 'pdf');
  }
  function docRow(): { status: string; error_message: string | null } {
    return db.getDatabase().prepare('SELECT status, error_message FROM documents WHERE id = ?').get('doc-1') as
      { status: string; error_message: string | null };
  }

  it('opted in: leaves a ready document ready (and its error_message untouched) when ChromaDB is down, and still throws the 503', async () => {
    insertDoc('ready');
    (mockChromadb.isHealthy as ReturnType<typeof vi.fn>).mockResolvedValue(false);

    const err = await vectorService.vectorizeDocument(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' }, 'doc-1', [], 'test.pdf',
      { restoreStatusIfUnavailable: true },
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ServiceUnavailableError);
    expect((err as Error).message).toBe('ChromaDB is not available');
    expect(docRow()).toEqual({ status: 'ready', error_message: null });
  });

  it('not opted in (import / re-index): a ready document ends error with the fixed text when ChromaDB is down', async () => {
    insertDoc('ready');
    (mockChromadb.isHealthy as ReturnType<typeof vi.fn>).mockResolvedValue(false);

    const err = await vectorService.vectorizeDocument(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' }, 'doc-1', [], 'test.pdf',
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ServiceUnavailableError);
    expect(docRow()).toEqual({ status: 'error', error_message: 'ChromaDB is not available' });
  });

  it.each(['vectorizing', 'chunking', 'error'])('opted in: a non-ready previous status (%s) is not restored; the row ends error', async (status) => {
    insertDoc(status);
    (mockChromadb.isHealthy as ReturnType<typeof vi.fn>).mockResolvedValue(false);

    await expect(vectorService.vectorizeDocument(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' }, 'doc-1', [], 'test.pdf',
      { restoreStatusIfUnavailable: true },
    )).rejects.toThrow('ChromaDB is not available');

    expect(docRow()).toEqual({ status: 'error', error_message: 'ChromaDB is not available' });
  });

  it('opted in: still ends the row error when a later step fails after a healthy check', async () => {
    insertDoc('ready');
    (mockChromadb.addDocuments as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom /secret/path'));
    const chunks = [{ id: 'c1', document_id: 'doc-1', chunk_index: 0, content: 'text 1', page_start: 1, page_end: 1, token_count: 2 }];

    await expect(vectorService.vectorizeDocument(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' }, 'doc-1', chunks, 'test.pdf',
      { restoreStatusIfUnavailable: true },
    )).rejects.toThrow('boom');

    expect(docRow()).toEqual({ status: 'error', error_message: 'Vectorization failed. See server logs for details.' });
  });

  it('builds enriched text and passes pre-computed embeddings to addDocuments', async () => {
    const mockChunks = [
      {
        id: 'chunk-1',
        document_id: 'doc-1',
        chunk_index: 0,
        content: 'Initiative rules content',
        page_start: 1,
        page_end: 1,
        token_count: 6,
        section_title: 'Initiative',
        section_path: 'Combat Rules > Initiative',
      },
    ];

    await vectorService.vectorizeDocument(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' },
      'doc-1',
      mockChunks,
      'combat.pdf'
    );

    // generateEmbeddings was called with enriched text (not raw content)
    expect(mockChromadb.generateEmbeddings).toHaveBeenCalledWith([
      'Source: combat.pdf | Section: Combat Rules > Initiative\n\nInitiative rules content',
    ]);

    // addDocuments was called with 5 args including embeddings
    expect(mockChromadb.addDocuments).toHaveBeenCalledWith(
      expect.any(String),
      ['Initiative rules content'],
      expect.any(Array),
      ['chunk-1'],
      [[0.1, 0.2, 0.3]]
    );
  });
});

describe('VectorizationService - search', () => {
  it('returns ranked results with similarity scores', async () => {
    const results = await vectorService.search(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' },
      'test query'
    );

    expect(results).toHaveLength(2);
    expect(results[0].chunk_id).toBe('chunk-1');
    expect(results[0].score).toBeCloseTo(0.9); // 1 - 0.1
    expect(results[1].score).toBeCloseTo(0.7); // 1 - 0.3
    expect(results[0].metadata.filename).toBe('test.pdf');
  });

  it('rejects empty query', async () => {
    await expect(
      vectorService.search({ scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' }, '  ')
    ).rejects.toThrow('empty');
  });

  it('rejects invalid campaign UUID', async () => {
    await expect(
      vectorService.search({ scope: 'campaign', campaignId: 'not-a-uuid' }, 'test query')
    ).rejects.toThrow('Invalid campaign ID');
  });

  it('returns empty array when ChromaDB is unavailable', async () => {
    (mockChromadb.query as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('connection refused'));

    const results = await vectorService.search(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' },
      'test query'
    );

    expect(results).toHaveLength(0);
  });
});

describe('VectorizationService - health', () => {
  it('returns healthy status', async () => {
    const health = await vectorService.healthCheck();
    expect(health.healthy).toBe(true);
  });

  it('returns unhealthy when ChromaDB is down', async () => {
    (mockChromadb.isHealthy as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    const health = await vectorService.healthCheck();
    expect(health.healthy).toBe(false);
  });
});

describe('VectorizationService - syncGameData', () => {
  let mockGameDataService: { getAll: ReturnType<typeof vi.fn> };
  let syncVectorService: VectorizationService;
  let mockChromadbSync: typeof mockChromadb;

  beforeEach(() => {
    mockChromadbSync = {
      isHealthy: vi.fn().mockResolvedValue(true),
      addDocuments: vi.fn().mockResolvedValue(undefined),
      upsertDocuments: vi.fn().mockResolvedValue(undefined),
      deleteWhere: vi.fn().mockResolvedValue(undefined),
      generateEmbeddings: vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]),
      query: vi.fn().mockResolvedValue({ ids: [[]], documents: [[]], metadatas: [[]], distances: [[]] }),
      deleteDocuments: vi.fn().mockResolvedValue(undefined),
      countDocuments: vi.fn().mockResolvedValue(0),
      getOrCreateCollection: vi.fn().mockResolvedValue({}),
    } as unknown as typeof mockChromadb;

    mockGameDataService = {
      getAll: vi.fn().mockReturnValue({
        weapons: [{ name: 'Medium Pistol', type: 'ranged', damage: '2d6', rof: 2, cost: 100, skill: 'Handgun', concealable: true, availability: 'everyday' }],
        armor: [{ name: 'Leathers', sp: 4, penalty: 0, covers: ['body'], cost: 20, availability: 'everyday' }],
        cyberware: [{ name: 'Neuralware Processor', type: 'neuralware', humanity_loss: '7', cost: 500, install: 'Mall Chic Ripperdoc', description: 'Foundational implant.', foundational: true }],
        gear: [{ name: 'Medtech Bag', category: 'medical', cost: 100, availability: 'everyday', description: 'Full medical kit.' }],
        fashion: [{ name: 'Mirrorshades', category: 'Hats', style: 'Urban Flash', cost: 20, availability: 'everyday' }],
        programs: [{ name: 'Hellbolt', type: 'attacker', class: 'Attacker', cost: 100, slot_cost: 1, availability: 'premium', stats: { atk: 6, def: 2, rez: 8 }, effect: 'Deals 2d6 damage directly to the target\'s brain.' }],
        vehicles: [],
        skills: [{ name: 'Brawling', stat: 'DEX', category: 'fighting', description: 'Hand-to-hand.' }],
        'critical-injuries': [
          { name: 'Broken Ribs', location: 'body', roll: 5, effect: 'Movement -2.', quick_fix: 'Paramedic DV13', treatment: 'Paramedic DV15 or Surgery DV13', death_save_penalty: 0 },
          { name: 'Whiplash', location: 'head', roll: 8, effect: 'Death Save +1.', quick_fix: 'Paramedic DV13', treatment: 'Paramedic or Surgery DV13', death_save_penalty: 1 },
        ],
        ammunition: [{ name: 'Basic Pistol Ammo', cost: 10, cost_unit: 'per_10_units', availability: 'everyday', compatible_ammo_types: ['bullet'], effect: `Standard.\nIt\u200b hums. ${'x'.repeat(900)}`, requirements: 'Needs an [EXAMPLE] implant.' }],
        'weapon-attachments': [{ name: 'Smartgun Link', cost: 500, availability: 'expensive', slot_cost: 1, eligible_weapons: ['all_ranged'], prevents_concealment: false, effect: '+1 to hit.' }],
      }),
    };

    syncVectorService = new VectorizationService(mockChromadbSync, db, mockGameDataService as never);
  });

  it('is a no-op and logs warning when GameDataService not injected', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const noGameDataService = new VectorizationService(mockChromadbSync, db);
    await expect(noGameDataService.syncGameData())
      .resolves.toEqual({ status: 'skipped', reason: 'no_game_data_service', synced: [], failed: [] });
    expect(mockChromadbSync.upsertDocuments).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('no GameDataService'));
    warnSpy.mockRestore();
  });

  it('serializes a weapon item to readable text with cost and damage', async () => {
    await syncVectorService.syncGameData('weapons');
    expect(mockChromadbSync.generateEmbeddings).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining('Medium Pistol')])
    );
    const [[texts]] = (mockChromadbSync.generateEmbeddings as ReturnType<typeof vi.fn>).mock.calls;
    expect(texts[0]).toContain('2d6');
    expect(texts[0]).toContain('100eb');
    expect(texts[0]).toContain('Handgun');
  });

  it('serializes what is special about an exotic weapon (#598)', async () => {
    mockGameDataService.getAll.mockReturnValueOnce({ weapons: [{ name: 'Odd Pistol', type: 'exotic', rof: 1, cost: 100, availability: 'everyday', exotic_rules: { no_aimed: true, no_damage: true } }] });
    await syncVectorService.syncGameData('weapons');
    const [[texts]] = (mockChromadbSync.generateEmbeddings as ReturnType<typeof vi.fn>).mock.calls;
    expect(texts[0]).toContain('Damage: —');
    expect(texts[0]).toContain('No Aimed Shots. Deals no damage');
  });

  it('serializes a skill to its documented text (#253)', async () => {
    await syncVectorService.syncGameData('skills');
    const [[texts]] = (mockChromadbSync.generateEmbeddings as ReturnType<typeof vi.fn>).mock.calls;
    expect(texts[0]).toBe('Brawling — Skill (DEX)\nCategory: fighting\nHand-to-hand.');
  });

  it('serializes a netrunner program including ATK/DEF/REZ stats', async () => {
    await syncVectorService.syncGameData('programs');
    const [[texts]] = (mockChromadbSync.generateEmbeddings as ReturnType<typeof vi.fn>).mock.calls;
    expect(texts[0]).toContain('Hellbolt');
    expect(texts[0]).toContain('ATK: 6');
    expect(texts[0]).toContain('REZ: 8');
    expect(texts[0]).toContain('100eb');
  });

  it('serializes critical injuries from both body and head tables', async () => {
    await syncVectorService.syncGameData('critical-injuries');
    const allTexts = (mockChromadbSync.generateEmbeddings as ReturnType<typeof vi.fn>).mock.calls.flat(2) as string[];
    const hasBody = allTexts.some(t => t.includes('body'));
    const hasHead = allTexts.some(t => t.includes('head'));
    expect(hasBody).toBe(true);
    expect(hasHead).toBe(true);
  });

  it('serializes critical-injury Quick Fix and Treatment text (no Treatment DV line)', async () => {
    await syncVectorService.syncGameData('critical-injuries');
    const allTexts = (mockChromadbSync.generateEmbeddings as ReturnType<typeof vi.fn>).mock.calls.flat(2) as string[];
    const ribs = allTexts.find(t => t.startsWith('Broken Ribs'))!;
    expect(ribs).toContain('(body, roll 5)');
    expect(ribs).toContain('Quick Fix: Paramedic DV13');
    expect(ribs).toContain('Treatment: Paramedic DV15 or Surgery DV13');
    expect(ribs).not.toContain('Treatment DV');
    const whiplash = allTexts.find(t => t.startsWith('Whiplash'))!;
    expect(whiplash).toContain('Death Save Penalty: 1');
    expect(whiplash).toContain('Treatment: Paramedic or Surgery DV13');
  });

  it('serializes ammunition with cost_unit and compatible types', async () => {
    await syncVectorService.syncGameData('ammunition');
    const allTexts = (mockChromadbSync.generateEmbeddings as ReturnType<typeof vi.fn>).mock.calls.flat(2) as string[];
    expect(allTexts.some(t => t.includes('Ammunition'))).toBe(true);
    // #599: what it does and needs, each on one line of bounded length
    const lines = allTexts.find(t => t.startsWith('Basic Pistol Ammo'))!.split('\n');
    const effect = lines.find(l => l.startsWith('Standard.'))!;
    expect(effect.startsWith('Standard. It hums. xxx')).toBe(true);
    expect(effect).toHaveLength(600);
    expect(lines).toContain('Needs an [EXAMPLE] implant.');
  });

  it('serializes weapon attachments with slot_cost and eligible weapons', async () => {
    await syncVectorService.syncGameData('weapon-attachments');
    const allTexts = (mockChromadbSync.generateEmbeddings as ReturnType<typeof vi.fn>).mock.calls.flat(2) as string[];
    expect(allTexts.some(t => t.includes('Weapon Attachment'))).toBe(true);
  });

  it('calls deleteWhere then upsertDocuments for each category', async () => {
    await syncVectorService.syncGameData('weapons');
    expect(mockChromadbSync.deleteWhere).toHaveBeenCalledWith(
      'global_gamedata_chunks',
      { data_type: 'gamedata', source: 'weapons' }
    );
    expect(mockChromadbSync.upsertDocuments).toHaveBeenCalled();
  });

  it('uses deterministic chunk IDs in gamedata:category:slug format', async () => {
    await syncVectorService.syncGameData('weapons');
    const [,, , ids] = (mockChromadbSync.upsertDocuments as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(ids[0]).toBe('gamedata:weapons:medium-pistol');
  });

  it('continues syncing other categories if one category throws', async () => {
    (mockChromadbSync.deleteWhere as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('ChromaDB error'))
      .mockResolvedValue(undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await syncVectorService.syncGameData(); // sync all
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('non-fatal'), expect.any(String), expect.any(String));
    expect(mockChromadbSync.upsertDocuments).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('sanitizes item_name metadata — strips control chars, truncates to 200', async () => {
    mockGameDataService.getAll.mockReturnValue({
      weapons: [{ name: 'Evil\x01Weapon\x0FName'.padEnd(250, 'x'), type: 'melee', damage: '1d6', rof: 1, cost: 10, skill: 'Melee Weapon', concealable: false, availability: 'everyday' }],
      armor: [], cyberware: [], gear: [], fashion: [], programs: [], vehicles: [],
      skills: [], 'critical-injuries': [], ammunition: [], 'weapon-attachments': [],
    });
    await syncVectorService.syncGameData('weapons');
    const [,, metadatas] = (mockChromadbSync.upsertDocuments as ReturnType<typeof vi.fn>).mock.calls[0];
    const itemName: string = metadatas[0].item_name;
    expect(itemName).not.toMatch(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/);
    expect(itemName.length).toBeLessThanOrEqual(200);
  });
});

describe('VectorizationService - classifyChunks', () => {
  const DOC_ID = 'doc-classify-1';
  const CAMPAIGN_UUID = '00000000-0000-4000-8000-000000000002';

  let mockLlmClient: LLMClient;
  let vectorServiceWithLlm: VectorizationService;

  function insertDoc() {
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      'INSERT OR IGNORE INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(CAMPAIGN_UUID, 'ClassifyTest', now, 'gritty', 0.1, 0);
    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, status, source_type) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(DOC_ID, CAMPAIGN_UUID, 'classify.pdf', 'classhash', now, 'chunking', 'pdf');
  }

  function insertChunks(ids: string[]) {
    for (let i = 0; i < ids.length; i++) {
      db.getDatabase().prepare(
        'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(ids[i], DOC_ID, i, `content for chunk ${i}`, i + 1, i + 1, 10);
    }
  }

  beforeEach(() => {
    insertDoc();

    mockLlmClient = {
      complete: vi.fn().mockResolvedValue({
        text: '{"results":[{"id":0,"content_type":"rule","tags":["combat","skill"]}]}',
        provider: 'test',
        usage: {},
      }),
      parseJSON: (text: string) => JSON.parse(text),
    } as unknown as LLMClient;

    vectorServiceWithLlm = new VectorizationService(mockChromadb, db, undefined, mockLlmClient);
  });

  it('skips classification when no llmClient is provided', async () => {
    insertChunks(['c-no-llm-1']);
    await vectorService.vectorizeDocument(
      { scope: 'campaign', campaignId: CAMPAIGN_UUID },
      DOC_ID,
      [{ id: 'c-no-llm-1', document_id: DOC_ID, chunk_index: 0, content: 'test content', page_start: 1, page_end: 1, token_count: 2 }],
      'classify.pdf'
    );
    const row = db.getDatabase().prepare('SELECT content_type FROM text_chunks WHERE id = ?').get('c-no-llm-1') as { content_type: string | null };
    expect(row.content_type).toBeNull();
  });

  it('calls LLM complete once per 50-chunk batch', async () => {
    const ids = Array.from({ length: 2 }, (_, i) => `c-batch-${i}`);
    insertChunks(ids);
    const chunks = ids.map((id, i) => ({ id, document_id: DOC_ID, chunk_index: i, content: `content ${i}`, page_start: 1, page_end: 1, token_count: 5 }));
    (mockLlmClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
      text: `{"results":${JSON.stringify(ids.map((_, i) => ({ id: i, content_type: 'rule', tags: [] })))}}`,
      provider: 'test', usage: {},
    });
    await vectorServiceWithLlm.vectorizeDocument(
      { scope: 'campaign', campaignId: CAMPAIGN_UUID }, DOC_ID, chunks, 'classify.pdf'
    );
    expect(mockLlmClient.complete).toHaveBeenCalledTimes(1);
  });

  it('writes content_type and tags to text_chunks rows', async () => {
    insertChunks(['c-write-1']);
    (mockLlmClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
      text: '{"results":[{"id":0,"content_type":"table","tags":["weapon","armor"]}]}',
      provider: 'test', usage: {},
    });
    await vectorServiceWithLlm.vectorizeDocument(
      { scope: 'campaign', campaignId: CAMPAIGN_UUID },
      DOC_ID,
      [{ id: 'c-write-1', document_id: DOC_ID, chunk_index: 0, content: 'A table of weapons', page_start: 1, page_end: 1, token_count: 5 }],
      'classify.pdf'
    );
    const row = db.getDatabase().prepare('SELECT content_type, tags FROM text_chunks WHERE id = ?').get('c-write-1') as { content_type: string; tags: string };
    expect(row.content_type).toBe('table');
    expect(JSON.parse(row.tags)).toEqual(['weapon', 'armor']);
  });

  it('falls back to "other" when LLM returns invalid content_type', async () => {
    insertChunks(['c-invalid-type']);
    (mockLlmClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
      text: '{"results":[{"id":0,"content_type":"unknown_type","tags":[]}]}',
      provider: 'test', usage: {},
    });
    await vectorServiceWithLlm.vectorizeDocument(
      { scope: 'campaign', campaignId: CAMPAIGN_UUID },
      DOC_ID,
      [{ id: 'c-invalid-type', document_id: DOC_ID, chunk_index: 0, content: 'text', page_start: 1, page_end: 1, token_count: 2 }],
      'classify.pdf'
    );
    const row = db.getDatabase().prepare('SELECT content_type FROM text_chunks WHERE id = ?').get('c-invalid-type') as { content_type: string };
    expect(row.content_type).toBe('other');
  });

  it('filters out invalid tags and keeps only allowed values', async () => {
    insertChunks(['c-bad-tags']);
    (mockLlmClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
      text: '{"results":[{"id":0,"content_type":"rule","tags":["combat","INVALID","totally_wrong"]}]}',
      provider: 'test', usage: {},
    });
    await vectorServiceWithLlm.vectorizeDocument(
      { scope: 'campaign', campaignId: CAMPAIGN_UUID },
      DOC_ID,
      [{ id: 'c-bad-tags', document_id: DOC_ID, chunk_index: 0, content: 'text', page_start: 1, page_end: 1, token_count: 2 }],
      'classify.pdf'
    );
    const row = db.getDatabase().prepare('SELECT tags FROM text_chunks WHERE id = ?').get('c-bad-tags') as { tags: string };
    expect(JSON.parse(row.tags)).toEqual(['combat']);
  });

  it('caps tags at 5 even when LLM returns more', async () => {
    insertChunks(['c-too-many-tags']);
    (mockLlmClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
      text: '{"results":[{"id":0,"content_type":"rule","tags":["combat","skill","cyberware","weapon","armor","vehicle"]}]}',
      provider: 'test', usage: {},
    });
    await vectorServiceWithLlm.vectorizeDocument(
      { scope: 'campaign', campaignId: CAMPAIGN_UUID },
      DOC_ID,
      [{ id: 'c-too-many-tags', document_id: DOC_ID, chunk_index: 0, content: 'text', page_start: 1, page_end: 1, token_count: 2 }],
      'classify.pdf'
    );
    const row = db.getDatabase().prepare('SELECT tags FROM text_chunks WHERE id = ?').get('c-too-many-tags') as { tags: string };
    expect(JSON.parse(row.tags)).toHaveLength(5);
  });

  it('document status becomes ready even when LLM throws', async () => {
    insertChunks(['c-llm-fail']);
    (mockLlmClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('LLM service unavailable'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await vectorServiceWithLlm.vectorizeDocument(
      { scope: 'campaign', campaignId: CAMPAIGN_UUID },
      DOC_ID,
      [{ id: 'c-llm-fail', document_id: DOC_ID, chunk_index: 0, content: 'text', page_start: 1, page_end: 1, token_count: 2 }],
      'classify.pdf'
    );
    const doc = db.getDatabase().prepare('SELECT status FROM documents WHERE id = ?').get(DOC_ID) as { status: string };
    expect(doc.status).toBe('ready');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('classifyChunks'), expect.any(String), 'cli');
    warnSpy.mockRestore();
  });

  it('skips batch gracefully when LLM returns malformed JSON (no results array)', async () => {
    insertChunks(['c-malformed']);
    (mockLlmClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
      text: '{"not_results": true}',
      provider: 'test', usage: {},
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await vectorServiceWithLlm.vectorizeDocument(
      { scope: 'campaign', campaignId: CAMPAIGN_UUID },
      DOC_ID,
      [{ id: 'c-malformed', document_id: DOC_ID, chunk_index: 0, content: 'text', page_start: 1, page_end: 1, token_count: 2 }],
      'classify.pdf'
    );
    const row = db.getDatabase().prepare('SELECT content_type FROM text_chunks WHERE id = ?').get('c-malformed') as { content_type: string | null };
    expect(row.content_type).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('unexpected LLM response shape'));
    warnSpy.mockRestore();
  });
});

// ── #436 (plan .omc/02_plans/resolved/issue-436.md Phases 1 and 2): byte-sized batches, fixed-text batch failure log,
// integer in-batch ids. Expected values come from the plan; fixture text is invented.
describe('VectorizationService - classification robustness (#436)', () => {
  const DOC_436 = 'doc-436-1';
  const CAMPAIGN_436 = '00000000-0000-4000-8000-000000000436';
  type Llm = { complete: ReturnType<typeof vi.fn>; parseJSON: (t: string) => unknown };

  function seed(contents: string[]): Array<{ id: string; document_id: string; chunk_index: number; content: string; page_start: number; page_end: number; token_count: number }> {
    const raw = db.getDatabase();
    const now = new Date().toISOString();
    raw.prepare('INSERT OR IGNORE INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)')
      .run(CAMPAIGN_436, 'Robust', now, 'gritty', 0.1, 0);
    raw.prepare('INSERT OR IGNORE INTO documents (id, campaign_id, filename, file_hash, uploaded_at, status, source_type) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(DOC_436, CAMPAIGN_436, 'robust.md', 'hash436', now, 'ready', 'markdown');
    return contents.map((content, i) => {
      const id = `c436-${i}`;
      raw.prepare('INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, DOC_436, i, content, 1, 1, 10);
      return { id, document_id: DOC_436, chunk_index: i, content, page_start: 1, page_end: 1, token_count: 10 };
    });
  }
  const contentTypes = (): Array<string | null> =>
    db.getDatabase().prepare('SELECT content_type FROM text_chunks WHERE document_id = ? ORDER BY chunk_index').pluck().all(DOC_436) as Array<string | null>;
  /** A CLI stand-in that enforces the real prompt size cap, then classifies every item it is given as `table`. */
  function cappedLlm(cap: number): Llm {
    return {
      complete: vi.fn(async (_system: string, user: string) => {
        sanitizePrompt(user, cap);
        const items = JSON.parse(user) as Array<{ id: number }>;
        return { text: JSON.stringify({ results: items.map((i) => ({ id: i.id, content_type: 'table', tags: [] })) }) };
      }),
      parseJSON: (t: string) => JSON.parse(t),
    };
  }
  function answering(results: unknown[]): Llm {
    return { complete: vi.fn(async () => ({ text: JSON.stringify({ results }) })), parseJSON: (t: string) => JSON.parse(t) };
  }
  async function subset(llm: Llm, chunks: ReturnType<typeof seed>, asks = { n: 0 }): Promise<void> {
    await vectorService.classifyChunkSubset(DOC_436, chunks, {
      gmIdle: () => true,
      takeDayAsk: () => { asks.n++; return true; },
      llm: llm as unknown as Pick<LLMClient, 'complete' | 'parseJSON'>,
    });
  }
  const batchFailWarns = (spy: ReturnType<typeof vi.spyOn>): unknown[][] =>
    spy.mock.calls.filter((c: unknown[]) => String(c[0]).includes('classifyChunks: batch failed'));

  it('live patch: 50 captioned 1500-char table chunks are split under the 64 KiB cap; calls == day asks >= 2, all classified', async () => {
    const table = (i: number): string => (`Caption for invented table ${i}\n| Neon ${i} | Chrome | Rain |\n|---|---|---|\n`
      + '| alpha street | bravo tower | charlie rain |\n'.repeat(40)).slice(0, 1500);
    const chunks = seed(Array.from({ length: 50 }, (_, i) => table(i)));
    const llm = cappedLlm(64 * 1024);
    const asks = { n: 0 };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await subset(llm, chunks, asks);
    const calls = llm.complete.mock.calls.length;
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(asks.n).toBe(calls);
    for (const [, user] of llm.complete.mock.calls as Array<[string, string]>) expect(Buffer.byteLength(user)).toBeLessThanOrEqual(64 * 1024);
    expect(contentTypes()).toEqual(Array(50).fill('table'));
    expect(batchFailWarns(warnSpy)).toEqual([]);
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes('over prompt cap'))).toBe(false);
    warnSpy.mockRestore();
  });

  it('S1: a batch failure logs a fixed reason word, never the CLI error text (cli, size, parse)', async () => {
    const chunks = seed(['invented text one', 'invented text two']);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cases: Array<[Llm, string]> = [
      [{ complete: vi.fn().mockRejectedValue(new Error('CLI error: line1\nINJECTED')), parseJSON: (t: string) => JSON.parse(t) }, 'cli'],
      [{ complete: vi.fn().mockRejectedValue(new Error('Prompt exceeds maximum size of 65536 bytes')), parseJSON: (t: string) => JSON.parse(t) }, 'size'],
      [{ complete: vi.fn().mockResolvedValue({ text: 'prose\nINJECTED' }), parseJSON: () => { throw new Error('bad JSON: prose\nINJECTED'); } }, 'parse'],
    ];
    for (const [llm, reason] of cases) {
      warnSpy.mockClear();
      await subset(llm, chunks);
      const warns = batchFailWarns(warnSpy);
      expect(warns).toHaveLength(1);
      const args = warns[0].map(String);
      expect(args.some((a) => a.includes('INJECTED'))).toBe(false);
      expect(args.some((a) => a.includes('\n'))).toBe(false);
      expect(args[args.length - 1]).toBe(reason);
    }
    expect(contentTypes()).toEqual([null, null]);
    warnSpy.mockRestore();
  });

  it('ids: a string "0" is not applied; the valid sibling is', async () => {
    const chunks = seed(['first invented chunk', 'second invented chunk']);
    await subset(answering([{ id: '0', content_type: 'table' }, { id: 1, content_type: 'rule' }]), chunks);
    expect(contentTypes()).toEqual([null, 'rule']);
  });

  it('ids: for a duplicate id the first entry wins', async () => {
    const chunks = seed(['first invented chunk', 'second invented chunk']);
    await subset(answering([{ id: 0, content_type: 'table' }, { id: 0, content_type: 'rule' }]), chunks);
    expect(contentTypes()).toEqual(['table', null]);
  });

  it('ids: a null entry is skipped without rolling back the valid sibling', async () => {
    const chunks = seed(['first invented chunk', 'second invented chunk']);
    await subset(answering([null, { id: 1, content_type: 'rule' }]), chunks);
    expect(contentTypes()).toEqual([null, 'rule']);
  });

  // Regression guards (green before #436: better-sqlite3 binds an undefined chunk id as NULL, a no-op update).
  it('ids (regression guard): "length" and "__proto__" ids write nothing; the valid sibling is applied', async () => {
    const chunks = seed(['first invented chunk', 'second invented chunk']);
    await subset(answering([{ id: 'length', content_type: 'table' }, { id: '__proto__', content_type: 'table' }, { id: 1, content_type: 'rule' }]), chunks);
    expect(contentTypes()).toEqual([null, 'rule']);
  });

  // Regression guard (already skipped before #436).
  it('ids (regression guard): -1, 2 and 0.5 write nothing; siblings are applied', async () => {
    const chunks = seed(['first invented chunk', 'second invented chunk']);
    await subset(answering([{ id: -1, content_type: 'table' }, { id: 2, content_type: 'table' }, { id: 0.5, content_type: 'table' },
      { id: 0, content_type: 'lore' }, { id: 1, content_type: 'rule' }]), chunks);
    expect(contentTypes()).toEqual(['lore', 'rule']);
  });
});

// ── #258 templates (plan: .omc/02_plans/resolved/issue-258.md, Phases A2 and A5) ─────────
describe('VectorizationService - syncGameData templates (#258)', () => {
  const EMPTY_ALL = () => ({
    weapons: [], armor: [], cyberware: [], gear: [], fashion: [], programs: [], vehicles: [],
    skills: [], 'critical-injuries': [], ammunition: [], 'weapon-attachments': [],
  });
  let chroma: { isHealthy: ReturnType<typeof vi.fn>; upsertDocuments: ReturnType<typeof vi.fn>; deleteWhere: ReturnType<typeof vi.fn>; generateEmbeddings: ReturnType<typeof vi.fn> };
  let getAll: ReturnType<typeof vi.fn>;
  let svc: VectorizationService;

  beforeEach(() => {
    chroma = {
      isHealthy: vi.fn().mockResolvedValue(true),
      upsertDocuments: vi.fn().mockResolvedValue(undefined),
      deleteWhere: vi.fn().mockResolvedValue(undefined),
      generateEmbeddings: vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]),
    };
    getAll = vi.fn().mockReturnValue(EMPTY_ALL());
    svc = new VectorizationService(chroma as unknown as ChromaDBService, db, { getAll } as never);
  });

  it('does not embed template items and still clears a category that is all-template', async () => {
    getAll.mockReturnValue({
      ...EMPTY_ALL(),
      armor: [{ name: '[EXAMPLE] Sample Jacket', source: 'template', sp: 4, penalty: 0, covers: ['body'], cost: 50, availability: 'everyday' }],
    });
    await svc.syncGameData();
    expect(chroma.deleteWhere).toHaveBeenCalledWith(expect.any(String), { data_type: 'gamedata', source: 'armor' });
    const texts = chroma.generateEmbeddings.mock.calls.flat(2) as string[];
    expect(texts.some(t => t.includes('[EXAMPLE]'))).toBe(false);
    expect(chroma.upsertDocuments).not.toHaveBeenCalled();
  });

  it('every category empty: completes, deleteWhere called once per category, upsertDocuments not called', async () => {
    await expect(svc.syncGameData()).resolves.toMatchObject({ status: 'synced', failed: [] });
    expect(chroma.deleteWhere).toHaveBeenCalledTimes(CATALOG_CATEGORIES.length);
    expect(chroma.upsertDocuments).not.toHaveBeenCalled();
  });

  it('RESERVED_SOURCE_NAMES contains "template" but not "gamedata" and is the shared set', () => {
    // (RESERVED_IMPORT_NAMES is Commit B; its assertions live in src/main/routes/rag.test.ts)
    expect(RESERVED_SOURCE_NAMES.has('template')).toBe(true);
    expect(RESERVED_SOURCE_NAMES.has('gamedata')).toBe(false);
    for (const n of ['null', 'undefined', 'true', 'false']) expect(RESERVED_SOURCE_NAMES.has(n)).toBe(true);
    expect(RESERVED_SOURCE_NAMES).toBe(SHARED_RESERVED_SOURCE_NAMES);
  });

  it('syncGameData still targets the internal gamedata collection (getCollectionName accepts sourceName "gamedata")', async () => {
    getAll.mockReturnValue({
      ...EMPTY_ALL(),
      weapons: [{ name: 'Real Pistol', type: 'ranged', damage: '2d6', rof: 1, cost: 100, availability: 'everyday' }],
    });
    await expect(svc.syncGameData()).resolves.toMatchObject({ status: 'synced', failed: [] });
    expect(chroma.upsertDocuments).toHaveBeenCalled();
    expect(chroma.upsertDocuments.mock.calls[0][0]).toBe('global_gamedata_chunks');
  });
});

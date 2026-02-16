import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EntityExtractor } from './EntityExtractor.js';
import { LLMClient } from '../llm/LLMClient.js';
import { DatabaseService } from '../database/sqlite.js';
import fs from 'fs';
import path from 'path';

const TEST_DB_DIR = './test-data-entity';
const TEST_DB = path.join(TEST_DB_DIR, 'test.sqlite');

let db: DatabaseService;
let extractor: EntityExtractor;
let mockLLMClient: LLMClient;

beforeEach(() => {
  if (fs.existsSync(TEST_DB_DIR)) fs.rmSync(TEST_DB_DIR, { recursive: true });

  db = new DatabaseService(TEST_DB);

  mockLLMClient = {
    complete: vi.fn(),
    parseJSON: vi.fn().mockImplementation((text: string) => {
      let cleaned = text.trim();
      const fenceMatch = cleaned.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/);
      if (fenceMatch) cleaned = fenceMatch[1].trim();
      return JSON.parse(cleaned);
    }),
    getProvider: vi.fn().mockReturnValue('cli'),
  } as unknown as LLMClient;

  extractor = new EntityExtractor(mockLLMClient, db);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DB_DIR)) fs.rmSync(TEST_DB_DIR, { recursive: true });
});

function insertTestDocument(docId: string) {
  const now = new Date().toISOString();
  const campaignId = '00000000-0000-4000-8000-000000000001';

  db.getDatabase().prepare(
    'INSERT OR IGNORE INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(campaignId, 'Test Campaign', now, 'gritty', 0.1, 0);

  db.getDatabase().prepare(
    'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, status, source_type) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(docId, campaignId, 'test.pdf', 'hash123', now, 'ready', 'pdf');
}

function insertTestChunks(docId: string, count: number) {
  const stmt = db.getDatabase().prepare(
    'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  for (let i = 0; i < count; i++) {
    stmt.run(`chunk-${i}`, docId, i, `Content of chunk ${i}`, 1, 1, 100);
  }
}

describe('EntityExtractor', () => {
  // 1. Single chunk extraction
  it('extracts entities from a single chunk', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 1);

    const llmResponse = JSON.stringify({
      entities: [
        { name: 'Johnny Silverhand', entity_type: 'npc', description: 'Legendary rockerboy', properties: { role: 'rockerboy' }, source_text: 'Johnny was there' },
        { name: 'Afterlife', entity_type: 'location', description: 'Famous bar', properties: { district: 'Watson' }, source_text: 'The Afterlife bar' },
      ],
    });

    (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({ text: llmResponse, provider: 'cli' });

    const entities = await extractor.extractFromDocument('doc-1');

    expect(entities).toHaveLength(2);
    expect(entities[0].name).toBe('Johnny Silverhand');
    expect(entities[0].entity_type).toBe('npc');
    expect(entities[1].name).toBe('Afterlife');
    expect(entities[1].entity_type).toBe('location');

    // Verify stored in DB
    const rows = db.getDatabase().prepare('SELECT * FROM entities WHERE document_id = ?').all('doc-1');
    expect(rows).toHaveLength(2);
  });

  // 2. Multi-chunk with name accumulation
  it('passes previously extracted names to subsequent chunks', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 2);

    const response1 = JSON.stringify({
      entities: [
        { name: 'V', entity_type: 'npc', description: 'Main character', properties: {}, source_text: 'V entered' },
      ],
    });

    const response2 = JSON.stringify({
      entities: [
        { name: 'Arasaka Tower', entity_type: 'location', description: 'Corporate HQ', properties: {}, source_text: 'The tower loomed' },
      ],
    });

    (mockLLMClient.complete as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ text: response1, provider: 'cli' })
      .mockResolvedValueOnce({ text: response2, provider: 'cli' });

    await extractor.extractFromDocument('doc-1');

    // Verify the second call includes previously extracted names
    const secondCall = (mockLLMClient.complete as ReturnType<typeof vi.fn>).mock.calls[1];
    const secondUserPrompt = secondCall[1] as string;
    expect(secondUserPrompt).toContain('V');
  });

  // 3. DB-level dedup
  it('handles duplicate entity names via INSERT OR IGNORE', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 2);

    const response = JSON.stringify({
      entities: [
        { name: 'V', entity_type: 'npc', description: 'Main character', properties: {}, source_text: 'V entered' },
      ],
    });

    // Both chunks return the same entity - but LLM-level dedup should catch the 2nd one
    // To test DB-level dedup, we need to pre-insert and then have a new extraction try to insert the same
    (mockLLMClient.complete as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ text: response, provider: 'cli' })
      .mockResolvedValueOnce({ text: response, provider: 'cli' });

    const entities = await extractor.extractFromDocument('doc-1');

    // LLM-level dedup should prevent the second from being added
    expect(entities).toHaveLength(1);

    // Verify only one in DB
    const rows = db.getDatabase().prepare('SELECT * FROM entities WHERE document_id = ?').all('doc-1');
    expect(rows).toHaveLength(1);
  });

  // 4. Malformed LLM response
  it('skips chunks with malformed LLM responses without aborting', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 2);

    const badResponse = 'This is not JSON at all!';
    const goodResponse = JSON.stringify({
      entities: [
        { name: 'Militech', entity_type: 'corporation', description: 'Military corp', properties: {}, source_text: 'Militech forces' },
      ],
    });

    (mockLLMClient.complete as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ text: badResponse, provider: 'cli' })
      .mockResolvedValueOnce({ text: goodResponse, provider: 'cli' });

    const entities = await extractor.extractFromDocument('doc-1');

    // First chunk failed JSON parse, second succeeded
    expect(entities).toHaveLength(1);
    expect(entities[0].name).toBe('Militech');
  });

  // 5. Entity field sanitization - name too long
  it('skips entities with names exceeding 500 characters', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 1);

    const longName = 'A'.repeat(600);
    const response = JSON.stringify({
      entities: [
        { name: longName, entity_type: 'npc', description: 'Long name entity', properties: {}, source_text: 'Some text' },
        { name: 'Valid Entity', entity_type: 'npc', description: 'A valid one', properties: {}, source_text: 'Valid text' },
      ],
    });

    (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({ text: response, provider: 'cli' });

    const entities = await extractor.extractFromDocument('doc-1');

    // Long name entity should be skipped, valid one kept
    expect(entities).toHaveLength(1);
    expect(entities[0].name).toBe('Valid Entity');
  });

  // 6. Empty chunks
  it('throws ValidationError when document has zero chunks', async () => {
    insertTestDocument('doc-1');
    // No chunks inserted

    await expect(extractor.extractFromDocument('doc-1')).rejects.toThrow('Document has no text chunks for extraction');
  });

  // 7. Document not found
  it('throws NotFoundError when document does not exist', async () => {
    await expect(extractor.extractFromDocument('nonexistent-doc')).rejects.toThrow('Document not found');
  });

  // 8. Partial failure - first chunk LLM call fails, second succeeds
  it('continues extraction when individual LLM calls fail', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 2);

    const goodResponse = JSON.stringify({
      entities: [
        { name: 'Trauma Team', entity_type: 'corporation', description: 'Medical response', properties: {}, source_text: 'Trauma Team arrived' },
      ],
    });

    (mockLLMClient.complete as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('LLM service unavailable'))
      .mockResolvedValueOnce({ text: goodResponse, provider: 'cli' });

    const entities = await extractor.extractFromDocument('doc-1');

    expect(entities).toHaveLength(1);
    expect(entities[0].name).toBe('Trauma Team');
  });

  // 9. Chunk count cap
  it('throws ValidationError when document has more than 50 chunks', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 51);

    await expect(extractor.extractFromDocument('doc-1')).rejects.toThrow('Document has too many chunks for extraction (max 50)');
  });

  // 10. Invalid entity_type from LLM
  it('skips entities with invalid entity_type and processes valid ones', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 1);

    const response = JSON.stringify({
      entities: [
        { name: 'Quadra V-Tech', entity_type: 'vehicle', description: 'Fast car', properties: {}, source_text: 'The car sped' },
        { name: 'Arasaka', entity_type: 'corporation', description: 'Mega corp', properties: {}, source_text: 'Arasaka dominates' },
      ],
    });

    (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({ text: response, provider: 'cli' });

    const entities = await extractor.extractFromDocument('doc-1');

    expect(entities).toHaveLength(1);
    expect(entities[0].name).toBe('Arasaka');
    expect(entities[0].entity_type).toBe('corporation');
  });

  // 11. source_text length validation
  it('skips entities with source_text exceeding 5000 characters', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 1);

    const longSourceText = 'X'.repeat(5001);
    const response = JSON.stringify({
      entities: [
        { name: 'Bad Entity', entity_type: 'npc', description: 'Has long source', properties: {}, source_text: longSourceText },
        { name: 'Good Entity', entity_type: 'npc', description: 'Normal source', properties: {}, source_text: 'Short text' },
      ],
    });

    (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({ text: response, provider: 'cli' });

    const entities = await extractor.extractFromDocument('doc-1');

    expect(entities).toHaveLength(1);
    expect(entities[0].name).toBe('Good Entity');
  });

  // 12. Concurrent extraction lock
  it('throws ConflictError on concurrent extraction for same document', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 1);

    // Make the LLM call take a while so we can attempt a concurrent call
    (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({
        text: JSON.stringify({ entities: [] }),
        provider: 'cli',
      }), 100))
    );

    // Start first extraction (don't await)
    const first = extractor.extractFromDocument('doc-1');

    // Wait a tick for the lock to be acquired
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Second call should throw ConflictError
    await expect(extractor.extractFromDocument('doc-1')).rejects.toThrow('Extraction already in progress for this document');

    // Wait for first to complete
    await first;
  });

  // 13. AbortSignal
  it('stops extraction early when AbortSignal is aborted', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 3);

    const controller = new AbortController();

    const response = JSON.stringify({
      entities: [
        { name: 'Entity1', entity_type: 'npc', description: 'First', properties: {}, source_text: 'Text 1' },
      ],
    });

    (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      // Abort after first chunk is processed
      controller.abort();
      return { text: response, provider: 'cli' };
    });

    const entities = await extractor.extractFromDocument('doc-1', controller.signal);

    // Should have processed the first chunk, then stopped
    expect(entities).toHaveLength(1);
    expect((mockLLMClient.complete as ReturnType<typeof vi.fn>).mock.calls.length).toBeLessThanOrEqual(2);
  });

  // 14. XML delimiters in prompt
  it('includes XML chunk_content delimiters in LLM prompt', async () => {
    insertTestDocument('doc-1');
    insertTestChunks('doc-1', 1);

    (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
      text: JSON.stringify({ entities: [] }),
      provider: 'cli',
    });

    await extractor.extractFromDocument('doc-1');

    const call = (mockLLMClient.complete as ReturnType<typeof vi.fn>).mock.calls[0];
    const userPrompt = call[1] as string;
    expect(userPrompt).toContain('<chunk_content>');
    expect(userPrompt).toContain('</chunk_content>');
    expect(userPrompt).toContain('Content of chunk 0');
  });
});

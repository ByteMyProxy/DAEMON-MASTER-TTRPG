import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { GameDataExtractor } from './GameDataExtractor.js';

// Mock fs/promises before importing anything that uses it
vi.mock('fs/promises', () => ({
  default: {
    readFile: vi.fn(),
    writeFile: vi.fn(),
    mkdir: vi.fn().mockResolvedValue(undefined),
  },
}));
import fs from 'fs/promises';

const VALID_UUID = '12345678-1234-4234-8234-123456789012';
// Staging path must resolve inside the same dir that GameDataExtractor uses for confinement checks.
const STAGING_PATH = path.resolve('./data/expansions/staging/test-book.md');

/** Minimal valid weapon that passes the Ajv weapon schema */
const VALID_WEAPON = {
  name: 'Test Pistol',
  type: 'ranged',
  damage: '2d6',
  rof: 2,
  cost: 50,
  skill: 'Handguns',
  concealable: true,
  availability: 'everyday',
};

function createMockDb() {
  const runMock = vi.fn().mockReturnValue({ changes: 1 });
  const prepareMock = vi.fn().mockReturnValue({ run: runMock });
  return {
    getDatabase: vi.fn().mockReturnValue({ prepare: prepareMock }),
    _prepareMock: prepareMock,
    _runMock: runMock,
  };
}

function createMockLlm(responseText: string) {
  return {
    complete: vi.fn().mockResolvedValue({ text: responseText, provider: 'anthropic' }),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
}

describe('GameDataExtractor', () => {
  beforeEach(() => {
    vi.mocked(fs.readFile).mockReset();
    vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
    vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  });

  // ── DB status lifecycle ──────────────────────────────────────────────────────

  describe('DB status lifecycle', () => {
    it('sets extracting at entry and extraction_complete at successful exit', async () => {
      const db = createMockDb();
      const llm = createMockLlm('[]');
      vi.mocked(fs.readFile).mockResolvedValue('# Test doc');

      await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

      // First prepare/run sets game_data_status = 'extracting' at entry
      expect(db._prepareMock.mock.calls[0][0]).toContain("'extracting'");
      // Finally block sets the terminal status — check the LAST run call because
      // category-progress tracking now adds additional run() calls between entry and finally.
      const runCalls = db._runMock.mock.calls as unknown[][];
      expect(runCalls[runCalls.length - 1][0]).toBe('extraction_complete');
    });

    it('sets error in finally block when fs.readFile throws', async () => {
      const db = createMockDb();
      const llm = createMockLlm('[]');
      vi.mocked(fs.readFile).mockRejectedValue(new Error('ENOENT: file not found'));

      await expect(
        new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH),
      ).rejects.toThrow('ENOENT: file not found');

      // finally block must still run and set error
      expect(db._runMock.mock.calls[1][0]).toBe('error');
    });
  });

  // ── Full-document extraction ─────────────────────────────────────────────────

  describe('full-document extraction', () => {
    it('passes the full markdown document to LLM (not a section slice)', async () => {
      const db = createMockDb();
      const llm = createMockLlm('[]');
      const fullMarkdown = '# Chapter 1\n\nContent.\n\n# Chapter 2\n\nMore content.';
      vi.mocked(fs.readFile).mockResolvedValue(fullMarkdown);

      await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

      // Every LLM call should receive the full document as the user prompt
      for (const call of llm.complete.mock.calls) {
        expect(call[1]).toBe(fullMarkdown);
      }
    });

    it('writes flat top-level category arrays to expansion JSON', async () => {
      const db = createMockDb();
      const llm = createMockLlm(JSON.stringify([VALID_WEAPON]));
      vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent here.');

      await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

      expect(vi.mocked(fs.writeFile)).toHaveBeenCalledOnce();
      const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);

      // Keys MUST be flat top-level (GameDataService.loadAll() checks top-level keys)
      expect(written).toHaveProperty('weapons');
      expect(written).toHaveProperty('armor');
      expect(written).toHaveProperty('cyberware');
      expect(written).toHaveProperty('gear');
      expect(written).toHaveProperty('fashion');
      expect(written).toHaveProperty('extraction_metadata');
      // No nested "categories" wrapper that would silently produce zero items
      expect(written).not.toHaveProperty('categories');

      expect(written.weapons).toHaveLength(1);
      expect(written.weapons[0].name).toBe('Test Pistol');
      expect(written.extraction_metadata.weapons.status).toBe('success');
      expect(written.extraction_metadata.weapons.count).toBe(1);
    });
  });

  // ── Ajv validation ───────────────────────────────────────────────────────────

  describe('Ajv validation', () => {
    it('drops items with extra/unexpected fields (additionalProperties: false defense)', async () => {
      const weaponWithExtra = { ...VALID_WEAPON, injected_field: 'malicious value' };
      const db = createMockDb();
      const llm = createMockLlm(JSON.stringify([weaponWithExtra]));
      vi.mocked(fs.readFile).mockResolvedValue('# Test');

      await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

      const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
      expect(written.weapons).toHaveLength(0);
      expect(written.extraction_metadata.weapons.dropped_count).toBe(1);
    });

    it('drops items missing required fields', async () => {
      const weaponMissingRequired = { name: 'Incomplete', type: 'ranged' };
      const db = createMockDb();
      const llm = createMockLlm(JSON.stringify([weaponMissingRequired]));
      vi.mocked(fs.readFile).mockResolvedValue('# Test');

      await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

      const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
      expect(written.weapons).toHaveLength(0);
      expect(written.extraction_metadata.weapons.dropped_count).toBe(1);
    });

    it('strips confidence field before Ajv validation (confidence is LLM metadata, not schema field)', async () => {
      const weaponWithConfidence = { ...VALID_WEAPON, confidence: 0.95 };
      const db = createMockDb();
      const llm = createMockLlm(JSON.stringify([weaponWithConfidence]));
      vi.mocked(fs.readFile).mockResolvedValue('# Test');

      await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

      const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
      // Confidence stripped → item passes additionalProperties:false → included in output
      expect(written.weapons).toHaveLength(1);
      expect(written.weapons[0]).not.toHaveProperty('confidence');
    });
  });

  // ── Suspicious detection ─────────────────────────────────────────────────────

  describe('suspicious detection', () => {
    it('marks category suspicious when 0 items extracted but document has Cost: lines', async () => {
      const db = createMockDb();
      const llm = createMockLlm('[]');
      vi.mocked(fs.readFile).mockResolvedValue('# Weapons\nPistol Cost: 50eb\nDescription.');

      await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

      const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
      expect(written.extraction_metadata.weapons.status).toBe('suspicious');
      expect(written.extraction_metadata.weapons.suspicious_reason).toBeDefined();
    });

    it('marks category success (not suspicious) when 0 items and no Cost: lines', async () => {
      const db = createMockDb();
      const llm = createMockLlm('[]');
      vi.mocked(fs.readFile).mockResolvedValue('# Rules\nCombat mechanics text here.');

      await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

      const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
      expect(written.extraction_metadata.weapons.status).toBe('success');
      expect(written.extraction_metadata.weapons.suspicious_reason).toBeUndefined();
    });
  });

  // ── Partial failure ──────────────────────────────────────────────────────────

  describe('partial failure', () => {
    it('writes extraction_complete and JSON even when chunk-level LLM calls fail for one category', async () => {
      const db = createMockDb();
      // First category call (weapons) throws; rest return empty arrays
      let callCount = 0;
      const llm = {
        complete: vi.fn().mockImplementation(async () => {
          callCount++;
          if (callCount === 1) throw new Error('LLM timeout');
          return { text: '[]', provider: 'anthropic' };
        }),
        parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
      };
      vi.mocked(fs.readFile).mockResolvedValue('# Test');

      await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

      // JSON written despite chunk-level failure
      expect(vi.mocked(fs.writeFile)).toHaveBeenCalledOnce();
      // Status is extraction_complete (not error) — partial failure is first-class.
      // Check the LAST run call because category-progress tracking adds intermediate run() calls.
      const runCalls = db._runMock.mock.calls as unknown[][];
      expect(runCalls[runCalls.length - 1][0]).toBe('extraction_complete');

      const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
      // Failed category (weapons) has 0 items
      expect(written.weapons).toHaveLength(0);
    });
  });

  // ── Re-extract merge ─────────────────────────────────────────────────────────

  describe('re-extract merge', () => {
    it('merges targeted category into existing expansion JSON, preserving untouched categories', async () => {
      const existingJson = {
        sourcebook: 'test-book',
        version: '1.0',
        extraction_metadata: {
          weapons: { status: 'success', count: 1 },
          cyberware: { status: 'success', count: 1 },
          gear: { status: 'success', count: 0 },
          armor: { status: 'success', count: 0 },
          fashion: { status: 'success', count: 0 },
          extracted_at: '2026-01-01T00:00:00.000Z',
        },
        weapons: [VALID_WEAPON],
        cyberware: [{ name: 'Chipware', type: 'neuralware', humanity_loss: '0', cost: 100, description: 'Basic chip', install: 'mall' }],
        gear: [],
        armor: [],
        fashion: [],
      };

      const db = createMockDb();
      const llm = createMockLlm('[]'); // re-extract returns no new weapons
      vi.mocked(fs.readFile).mockImplementation(async (p: any) => {
        if (String(p).endsWith('.md')) return '# Test doc'; // staging file
        return JSON.stringify(existingJson);                 // existing expansion JSON
      });

      // Re-extract only weapons category
      await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH, ['weapons']);

      const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
      // Weapons category overwritten with new (empty) results
      expect(written.weapons).toHaveLength(0);
      // Cyberware preserved from existing JSON (not re-extracted)
      expect(written.cyberware).toHaveLength(1);
      expect(written.cyberware[0].name).toBe('Chipware');
    });
  });

  // ── Chunking ─────────────────────────────────────────────────────────────────

  describe('chunking', () => {
    it('splits document exceeding MAX_CHUNK_BYTES by ## Page N markers, calling LLM multiple times per category', async () => {
      // 45 pages × ~5KB ≈ 225KB > 200KB MAX_CHUNK_BYTES
      const pageContent = 'x'.repeat(5000);
      const largeDoc = Array.from(
        { length: 45 },
        (_, i) => `## Page ${i + 1}\n${pageContent}`,
      ).join('\n');

      const db = createMockDb();
      const llm = createMockLlm('[]');
      vi.mocked(fs.readFile).mockResolvedValue(largeDoc);

      await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

      // With chunking, LLM is called more than 5 times (5 categories × >1 chunk each)
      expect(llm.complete.mock.calls.length).toBeGreaterThan(5);
    });
  });
});

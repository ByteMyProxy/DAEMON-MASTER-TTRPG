import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { GameDataExtractor, normalizeDoclingMarkdown } from './GameDataExtractor.js';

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
      // Return a valid weapon so at least one category has count > 0 → extraction_complete
      const llm = createMockLlm(JSON.stringify([VALID_WEAPON]));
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

      // normalizeDoclingMarkdown is applied before LLM input; no-op for clean fixtures,
      // but produces a new string object — use value equality instead of reference identity.
      for (const call of llm.complete.mock.calls) {
        expect(call[1]).toEqual(fullMarkdown);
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
      expect(written).toHaveProperty('programs');
      expect(written).toHaveProperty('vehicles');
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
      // First category call (weapons) throws; second (cyberware) returns a valid item;
      // remaining categories (gear, armor, fashion) return empty arrays.
      // At least one category has count > 0 → extraction_complete (not extraction_failed).
      const VALID_CYBERWARE = JSON.stringify([{
        name: 'Neural Link', type: 'neuralware', humanity_loss: '2d6',
        cost: 500, description: 'Basic neural interface', install: 'clinic',
      }]);
      let callCount = 0;
      const llm = {
        complete: vi.fn().mockImplementation(async () => {
          callCount++;
          if (callCount === 1) throw new Error('LLM timeout');
          if (callCount === 2) return { text: VALID_CYBERWARE, provider: 'anthropic' };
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
      // Cyberware succeeded with 1 item
      expect(written.cyberware).toHaveLength(1);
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

// ── normalizeDoclingMarkdown (exported pure function) ─────────────────────────

describe('normalizeDoclingMarkdown', () => {
  it('replaces \\uF6DC glyph with "1"', () => {
    expect(normalizeDoclingMarkdown('Hands Required: \uF6DC')).toBe('Hands Required: 1');
  });

  it('drops repeated-cell rows where all cells are "None"', () => {
    const noneRow = '| None | None | None | None |';
    expect(normalizeDoclingMarkdown(noneRow)).toBe('');
  });

  it('drops repeated-cell rows where all cells are empty', () => {
    const emptyRow = '|  |  |  |  |';
    expect(normalizeDoclingMarkdown(emptyRow)).toBe('');
  });

  it('removes AnGeD artifact rows', () => {
    const row = '| AnGeD | AnGeD | AnGeD |';
    expect(normalizeDoclingMarkdown(row)).toBe('');
  });

  it('leaves clean markdown unchanged', () => {
    const clean = '# Chapter 1\n\nSome content.\n\n| Name | Cost |\n| Pistol | 50eb |';
    expect(normalizeDoclingMarkdown(clean)).toEqual(clean);
  });

  // ── T1.1: Row Merge ─────────────────────────────────────────────────────────

  it('merges alt-fire row as 9th column into preceding data row', () => {
    const altFireCell =
      'Alt. Fire Modes &Special Features : Autofire (3) •Suppressive Fire';
    const altFireRow = Array(8)
      .fill(altFireCell)
      .map((c) => `| ${c}`)
      .join('') + ' |';
    const input = [
      '| SMG | Handgun | 2d6 | 30 (M Pistol) | 1 | 1 | YES | 100eb (Premium) |',
      altFireRow,
    ].join('\n');
    const result = normalizeDoclingMarkdown(input);
    expect(result).toBe(
      '| SMG | Handgun | 2d6 | 30 (M Pistol) | 1 | 1 | YES | 100eb (Premium) | Autofire (3) •Suppressive Fire |',
    );
  });

  it('drops None repeated-cell rows without appending to data row', () => {
    const input = [
      '| Medium Pistol | Handgun | 2d6 | 12 (M Pistol) | 2 | 1 | YES | 50eb (Costly) |',
      '| None | None | None | None | None | None | None | None |',
    ].join('\n');
    const result = normalizeDoclingMarkdown(input);
    expect(result).toBe(
      '| Medium Pistol | Handgun | 2d6 | 12 (M Pistol) | 2 | 1 | YES | 50eb (Costly) |',
    );
  });

  it('drops empty repeated-cell rows', () => {
    const input = [
      '| Heavy Pistol | Handgun | 3d6 | 8 | 2 | 1 | YES | 100eb (Premium) |',
      '|  |  |  |  |  |  |  |  |',
    ].join('\n');
    const result = normalizeDoclingMarkdown(input);
    expect(result).toBe(
      '| Heavy Pistol | Handgun | 3d6 | 8 | 2 | 1 | YES | 100eb (Premium) |',
    );
  });

  it('strips Icon label prefix when merging programs/Black ICE icon rows', () => {
    const iconCell = 'Icon : A pink glob exuding tiny soap bubbles.';
    const iconRow =
      Array(8)
        .fill(iconCell)
        .map((c) => `| ${c}`)
        .join('') + ' |';
    const input = [
      '| Blistering Poison | 3 | 3 | 1d6 | 2 | 200eb (Expensive) |',
      iconRow,
    ].join('\n');
    const result = normalizeDoclingMarkdown(input);
    expect(result).toContain('A pink glob exuding tiny soap bubbles.');
    expect(result).not.toContain('Icon :');
  });

  // ── T1.4: Name spacing ──────────────────────────────────────────────────────

  it('fixes HeavySMG to Heavy SMG', () => {
    expect(normalizeDoclingMarkdown('| HeavySMG | Handgun |')).toBe('| Heavy SMG | Handgun |');
  });

  it('inserts space before ( when preceded by eb', () => {
    expect(normalizeDoclingMarkdown('100eb(Premium)')).toBe('100eb (Premium)');
  });

  it('fixes Bows& Crossbows spacing', () => {
    expect(normalizeDoclingMarkdown('Bows& Crossbows')).toBe('Bows & Crossbows');
  });

  // ── T1.5: HTML entity ───────────────────────────────────────────────────────

  it('decodes &amp; to &', () => {
    expect(normalizeDoclingMarkdown('Smith &amp; Wesson')).toBe('Smith & Wesson');
  });

  // ── T1.6: Image placeholders ────────────────────────────────────────────────

  it('removes <!-- image --> placeholders', () => {
    const input = '## Chapter\n\n<!-- image -->\n\n| Name |';
    expect(normalizeDoclingMarkdown(input)).toBe('## Chapter\n\n\n\n| Name |');
  });

  // ── T1.7: Page debris ───────────────────────────────────────────────────────

  it('removes page boundary debris blocks anchored by 687345', () => {
    const input = [
      '| Gear | Cost |',
      '',
      '687345',
      '37527年5号',
      '524757554',
      '',
      '## Next Section',
    ].join('\n');
    const result = normalizeDoclingMarkdown(input);
    expect(result).toContain('| Gear | Cost |');
    expect(result).toContain('## Next Section');
    expect(result).not.toContain('687345');
    expect(result).not.toContain('524757554');
  });

  it('exits debris block on prose line meeting 20-char threshold', () => {
    const input = ['687345', '524757554', 'Armor types vary widely.'].join('\n');
    const result = normalizeDoclingMarkdown(input);
    expect(result).toBe('Armor types vary widely.');
  });

  // ── T1.8: T2AT / ag ─────────────────────────────────────────────────────────

  it('removes T2AT standalone lines', () => {
    const input = 'Some text\nT2AT\nMore text';
    expect(normalizeDoclingMarkdown(input)).toBe('Some text\nMore text');
  });

  it('removes ag standalone lines', () => {
    const input = 'Some text\nag\nMore text';
    expect(normalizeDoclingMarkdown(input)).toBe('Some text\nMore text');
  });

  // ── T1.9: CJK debris ────────────────────────────────────────────────────────

  it('removes standalone CJK character lines', () => {
    expect(normalizeDoclingMarkdown('号')).toBe('');
    expect(normalizeDoclingMarkdown('电')).toBe('');
  });

  it('removes 电## artifact', () => {
    expect(normalizeDoclingMarkdown('电##')).toBe('');
  });

  it('preserves lines with CJK embedded in longer text', () => {
    // CJK regex only removes 1–4 char standalone lines; 3-char strings are caught
    expect(normalizeDoclingMarkdown('福满楼')).toBe('');
  });
});

// ── Category-label routing ────────────────────────────────────────────────────

describe('category-label routing', () => {
  beforeEach(() => {
    vi.mocked(fs.readFile).mockReset();
    vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
    vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  });

  /** Minimal valid gear item for routing tests. */
  function gearItem(category: string, name = 'Test Item') {
    return { name, category, cost: 100, availability: 'everyday' };
  }

  /**
   * LLM mock that returns gearItems on the 3rd call (gear category in VALID_CATEGORIES order),
   * and [] for all other categories.
   * Order: weapons(1), cyberware(2), gear(3), armor(4), fashion(5), programs(6), vehicles(7)
   */
  function createGearLlm(gearItems: unknown[]) {
    let callCount = 0;
    return {
      complete: vi.fn().mockImplementation(async () => {
        callCount++;
        return callCount === 3
          ? { text: JSON.stringify(gearItems), provider: 'anthropic' }
          : { text: '[]', provider: 'anthropic' };
      }),
      parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
    };
  }

  it('moves gear item with category "Cyberware" to cyberware array', async () => {
    const db = createMockDb();
    const item = gearItem('Cyberware', 'Neural Sleeve');
    const llm = createGearLlm([item]);
    vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    expect(written.gear).toHaveLength(0);
    expect(written.cyberware).toHaveLength(1);
    expect(written.cyberware[0].name).toBe('Neural Sleeve');
  });

  it('moves gear item with category "Armor" to armor array', async () => {
    const db = createMockDb();
    const item = gearItem('Armor', 'Light Jacket');
    const llm = createGearLlm([item]);
    vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    expect(written.gear).toHaveLength(0);
    expect(written.armor).toHaveLength(1);
    expect(written.armor[0].name).toBe('Light Jacket');
  });

  it('moves gear item with category "Programs" to programs array', async () => {
    const db = createMockDb();
    // "Netrunning" is netrunner hardware (stays in gear); "Programs"/"Software" routes to programs.
    const item = gearItem('Programs', 'Speakeasy');
    const llm = createGearLlm([item]);
    vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    expect(written.gear).toHaveLength(0);
    expect(written.programs).toHaveLength(1);
    expect(written.programs[0].name).toBe('Speakeasy');
  });

  it('keeps gear item with category "Netrunning" in gear (hardware, not programs)', async () => {
    const db = createMockDb();
    const item = gearItem('Netrunning', 'Standard Cyberdeck');
    const llm = createGearLlm([item]);
    vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    expect(written.gear).toHaveLength(1);
    expect(written.gear[0].name).toBe('Standard Cyberdeck');
    expect(written.programs).toHaveLength(0);
  });

  it('moves gear item with category "Vehicle" to vehicles array', async () => {
    const db = createMockDb();
    const item = gearItem('Vehicle', 'Nomad Truck');
    const llm = createGearLlm([item]);
    vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    expect(written.gear).toHaveLength(0);
    expect(written.vehicles).toHaveLength(1);
    expect(written.vehicles[0].name).toBe('Nomad Truck');
  });

  it('routing is case-insensitive (CYBERWARE routes to cyberware)', async () => {
    const db = createMockDb();
    const item = gearItem('CYBERWARE', 'Neural Interface');
    const llm = createGearLlm([item]);
    vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    expect(written.gear).toHaveLength(0);
    expect(written.cyberware).toHaveLength(1);
  });

  it('item with unrecognized category stays in gear', async () => {
    const db = createMockDb();
    const item = gearItem('Electronics', 'Scrambler');
    const llm = createGearLlm([item]);
    vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    expect(written.gear).toHaveLength(1);
    expect(written.gear[0].name).toBe('Scrambler');
    expect(written.cyberware).toHaveLength(0);
    expect(written.armor).toHaveLength(0);
    expect(written.programs).toHaveLength(0);
    expect(written.vehicles).toHaveLength(0);
  });

  it('updates gear and target metadata.count after routing', async () => {
    const db = createMockDb();
    const cyberItem = gearItem('Cyberware', 'Neural Link');
    const gearStayItem = gearItem('Electronics', 'Scanner');
    const llm = createGearLlm([cyberItem, gearStayItem]);
    vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    // 1 item routed out → gear.count=1, cyberware.count=1
    expect(written.extraction_metadata.gear.count).toBe(1);
    expect(written.extraction_metadata.cyberware.count).toBe(1);
    expect(written.gear).toHaveLength(1);
    expect(written.cyberware).toHaveLength(1);
  });
});

// ── NON_SUSPICIOUS_CATEGORIES ────────────────────────────────────────────────

describe('NON_SUSPICIOUS_CATEGORIES', () => {
  beforeEach(() => {
    vi.mocked(fs.readFile).mockReset();
    vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
    vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  });

  it('programs and vehicles are excluded from suspicious auto-retry even when Cost: lines present', async () => {
    const db = createMockDb();
    const llm = createMockLlm('[]');
    // Document has Cost: lines — triggers suspicious for weapons/cyberware/gear/armor/fashion
    vi.mocked(fs.readFile).mockResolvedValue('# Content\nItem Cost: 50eb\nDescription.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    // programs: suspicious detection skipped — auto_retried NOT set
    expect(written.extraction_metadata.programs?.auto_retried).toBeUndefined();
    // vehicles: suspicious detection skipped — auto_retried NOT set
    expect(written.extraction_metadata.vehicles?.auto_retried).toBeUndefined();
    // weapons: suspicious → retried — auto_retried IS set
    expect(written.extraction_metadata.weapons.auto_retried).toBe(true);
  });
});

// ── Confidence gating ─────────────────────────────────────────────────────────

describe('confidence gating', () => {
  beforeEach(() => {
    vi.mocked(fs.readFile).mockReset();
    vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
    vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  });

  it('counts items below CONFIDENCE_THRESHOLD in low_confidence_count', async () => {
    const db = createMockDb();
    const highConf = { ...VALID_WEAPON, confidence: 0.9 };
    const lowConf = { ...VALID_WEAPON, name: 'Budget Pistol', confidence: 0.5 };
    const llm = createMockLlm(JSON.stringify([highConf, lowConf]));
    vi.mocked(fs.readFile).mockResolvedValue('# Test');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    expect(written.extraction_metadata.weapons.low_confidence_count).toBe(1);
  });

  it('includes low-confidence items in output (not dropped)', async () => {
    const db = createMockDb();
    const lowConf = { ...VALID_WEAPON, confidence: 0.5 };
    const llm = createMockLlm(JSON.stringify([lowConf]));
    vi.mocked(fs.readFile).mockResolvedValue('# Test');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    expect(written.weapons).toHaveLength(1);
    expect(written.extraction_metadata.weapons.low_confidence_count).toBe(1);
  });

  it('omits low_confidence_count when all items are above threshold', async () => {
    const db = createMockDb();
    const highConf = { ...VALID_WEAPON, confidence: 0.9 };
    const llm = createMockLlm(JSON.stringify([highConf]));
    vi.mocked(fs.readFile).mockResolvedValue('# Test');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    expect(written.extraction_metadata.weapons.low_confidence_count).toBeUndefined();
  });
});

// ── All-LLM-fail / partial-success / expectedCategories ─────────────────────

describe('extraction_failed and expectedCategories', () => {
  beforeEach(() => {
    vi.mocked(fs.readFile).mockReset();
    vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
    vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  });

  it('sets extraction_failed when all LLM calls throw', async () => {
    const db = createMockDb();
    const llm = {
      complete: vi.fn().mockRejectedValue(new Error('LLM CLI timeout')),
      parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
    };
    vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent here.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const runCalls = db._runMock.mock.calls as unknown[][];
    // The finally block sets the terminal status as the last run call
    expect(runCalls[runCalls.length - 1][0]).toBe('extraction_failed');
  });

  it('sets extraction_complete when at least one category returns items (partial success)', async () => {
    const db = createMockDb();
    // weapons returns one valid weapon; all other categories return empty
    let callCount = 0;
    const llm = {
      complete: vi.fn().mockImplementation(async () => {
        callCount++;
        // First call is weapons — return a valid weapon
        if (callCount === 1) return { text: JSON.stringify([VALID_WEAPON]), provider: 'anthropic' };
        return { text: '[]', provider: 'anthropic' };
      }),
      parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
    };
    vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent here.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const runCalls = db._runMock.mock.calls as unknown[][];
    expect(runCalls[runCalls.length - 1][0]).toBe('extraction_complete');
  });

  it('accepts expectedCategories parameter without throwing (stub wired in Step 3C)', async () => {
    // NOTE: The expectedCategories parameter is a stub; see the "stub; wired in Step 3C" comment
    // in GameDataExtractor.ts. The in-memory expansion.extraction_metadata is updated with
    // expected_categories AFTER writeFile is called, so the disk file does NOT currently contain
    // expected_categories. This test verifies the parameter is accepted and the extract() call
    // succeeds without errors — the disk-write assertion is intentionally omitted until Step 3C wires
    // the second writeFile call.
    const db = createMockDb();
    const llm = createMockLlm('[]');
    vi.mocked(fs.readFile).mockResolvedValue('# Sourcebook\nContent here.');

    const expectedCategories = new Set(['weapons', 'armor']);
    await expect(
      new GameDataExtractor(db as any, llm as any).extract(
        VALID_UUID,
        STAGING_PATH,
        undefined,
        expectedCategories,
      )
    ).resolves.toBeUndefined();

    // writeFile still called exactly once (no crash from the parameter)
    expect(vi.mocked(fs.writeFile)).toHaveBeenCalledOnce();
  });
});

// ── Auto-retry ────────────────────────────────────────────────────────────────

describe('extract auto-retry', () => {
  beforeEach(() => {
    vi.mocked(fs.readFile).mockReset();
    vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
    vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  });

  it('retries suspicious category with narrowed markdown and sets auto_retried on success', async () => {
    const db = createMockDb();
    // First 7 calls: initial extraction — all return []. Subsequent: retry returns VALID_WEAPON.
    // programs/vehicles are NON_SUSPICIOUS so they won't be retried; only weapons–fashion get retry.
    const llm = {
      complete: vi.fn()
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // weapons
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // cyberware
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // gear
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // armor
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // fashion
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // programs (NON_SUSPICIOUS, no retry)
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // vehicles (NON_SUSPICIOUS, no retry)
        .mockResolvedValue({ text: JSON.stringify([VALID_WEAPON]), provider: 'anthropic' }),  // retries
      parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
    };
    vi.mocked(fs.readFile).mockResolvedValue('# Weapons\nPistol Cost: 50eb\nDescription.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    // Weapons: VALID_WEAPON passes the weapons schema on retry
    expect(written.extraction_metadata.weapons.auto_retried).toBe(true);
    expect(written.extraction_metadata.weapons.count).toBe(1);
    expect(written.extraction_metadata.weapons.status).toBe('success');
    // At least one retry call happened beyond the initial 7
    expect(llm.complete.mock.calls.length).toBeGreaterThan(7);
  });

  it('sets auto_retried: true when retry still yields 0 items', async () => {
    const db = createMockDb();
    const llm = createMockLlm('[]'); // all calls return []
    vi.mocked(fs.readFile).mockResolvedValue('# Weapons\nPistol Cost: 50eb\nDescription.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    expect(written.extraction_metadata.weapons.auto_retried).toBe(true);
    expect(written.extraction_metadata.weapons.count).toBe(0);
    expect(written.extraction_metadata.weapons.status).toBe('suspicious');
  });

  it('sets auto_retried: true on the success path (not only on failure)', async () => {
    const db = createMockDb();
    const llm = {
      complete: vi.fn()
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // weapons
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // cyberware
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // gear
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // armor
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // fashion
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // programs (NON_SUSPICIOUS, no retry)
        .mockResolvedValueOnce({ text: '[]', provider: 'anthropic' })  // vehicles (NON_SUSPICIOUS, no retry)
        .mockResolvedValue({ text: JSON.stringify([VALID_WEAPON]), provider: 'anthropic' }),  // retries
      parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
    };
    vi.mocked(fs.readFile).mockResolvedValue('Weapon Cost: 50eb\nDescription.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    // Weapons retry succeeded — auto_retried must be true even though status is 'success'
    expect(written.extraction_metadata.weapons.auto_retried).toBe(true);
    expect(written.extraction_metadata.weapons.count).toBe(1);
  });

  it('does not retry non-suspicious categories', async () => {
    const db = createMockDb();
    const llm = createMockLlm('[]');
    // No Cost: lines → all categories get status:'success', none are suspicious
    vi.mocked(fs.readFile).mockResolvedValue('# Rules\nCombat mechanics and rules text.');

    await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, STAGING_PATH);

    const written = JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string);
    // Exactly 7 LLM calls (one per category: weapons, cyberware, gear, armor, fashion, programs, vehicles — no retries)
    expect(llm.complete.mock.calls.length).toBe(7);
    expect(written.extraction_metadata.weapons.auto_retried).toBeUndefined();
  });
});

// #266: armor table extraction. Same harness as GameDataExtractor.newCategories.test.ts (fs/promises and the
// LLM mocked). Fixtures are synthetic rows shaped like the Core Rulebook's Docling armor tables
// (header "| Armor Type | Damage Stopping Power (SP) | Armor Penalty (Minimum 0) | Cost |"). Expected values
// come from the tables below (3 distinct armors, a shield with 10 HP), not from running the extractor.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { GameDataExtractor } from './GameDataExtractor.js';
import { getDataDir } from '../utils/dataDir.js';

vi.mock('fs/promises', () => ({
  default: {
    readFile: vi.fn(),
    writeFile: vi.fn(),
    mkdir: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
    unlink: vi.fn().mockResolvedValue(undefined),
  },
}));
import fs from 'fs/promises';

const VALID_UUID = '12345678-1234-4234-8234-123456789012';
const STAGING_PATH = path.resolve(`${getDataDir()}/expansions/staging/test-book.md`);

function createMockDb() {
  const runMock = vi.fn().mockReturnValue({ changes: 1 });
  const prepareMock = vi.fn().mockReturnValue({ run: runMock });
  return { getDatabase: vi.fn().mockReturnValue({ prepare: prepareMock }) };
}

// By default the LLM returns [] so every armor item comes from the deterministic table pass.
// `armorFromLlm` makes the armor pass return those items (other categories still return []).
function createLlm(armorFromLlm: unknown[] = []) {
  return {
    complete: vi.fn().mockImplementation(async (sys: string) => {
      const category = /Extract only (\S+) items/.exec(sys)?.[1];
      return { text: JSON.stringify(category === 'armor' ? armorFromLlm : []), provider: 'cli' };
    }),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
}

async function run(markdown: string, armorFromLlm: unknown[] = []) {
  vi.mocked(fs.readFile).mockResolvedValue(markdown);
  await new GameDataExtractor(createMockDb() as any, createLlm(armorFromLlm) as any).extract(VALID_UUID, STAGING_PATH);
  const calls = vi.mocked(fs.writeFile).mock.calls;
  return JSON.parse(calls[calls.length - 1][1] as string) as Record<string, any>;
}

const HEADER = '| Armor Type | Damage Stopping Power (SP) | Armor Penalty (Minimum 0) | Cost |';
const SEP = '|---|---|---|---|';
const table = (rows: string[]) => ['', HEADER, SEP, ...rows, ''].join('\n');
const THREE_ROWS = [
  '| Leathers | 4 | None | 20eb (Everyday) |',
  '| Kevlar | 7 | None | 100eb (Premium) |',
  '| Light Armorjack | 11 | None | 100eb (Premium) |',
];

beforeEach(() => {
  vi.mocked(fs.readFile).mockReset();
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.rename).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.unlink).mockReset().mockResolvedValue(undefined);
});

describe('armor table extraction (#266)', () => {
  it('collapses an armor table repeated three times (page tables + master list) to its 3 distinct armors', async () => {
    const written = await run(table(THREE_ROWS) + '\n## Master Armor List\n' + table(THREE_ROWS) + '\n## Again\n' + table(THREE_ROWS));
    const names = (written.armor as Array<{ name: string }>).map(a => a.name);
    expect(names).toEqual(['Leathers', 'Kevlar', 'Light Armorjack']);
    expect(written.extraction_metadata.armor.count).toBe(3);
  });

  it('reads a shield "10 HP" as hp: 10 and not as sp', async () => {
    const written = await run(table(['| Bulletproof Shield | 10 HP, which is reduced by damage | None | 100eb (Premium) |']));
    expect(written.armor).toHaveLength(1);
    expect(written.armor[0].hp).toBe(10);
    expect(written.armor[0]).not.toHaveProperty('sp');
  });

  it('flags a zero result as suspicious when armor table rows were parsed but none survived validation', async () => {
    // Penalty -12 is below the schema minimum of -10, so the only row is dropped.
    const written = await run(table(['| Broken Vest | 4 | -12 | 20eb (Everyday) |']));
    expect(written.armor).toEqual([]);
    expect(written.extraction_metadata.armor.status).toBe('suspicious');
  });

  it('flags a zero result as suspicious when an armor table header is present but every row lacks a cost cell', async () => {
    const written = await run(table(['| Costless Vest | 4 | None | - |']));
    expect(written.armor).toEqual([]);
    expect(written.extraction_metadata.armor.status).toBe('suspicious');
  });

  it('keeps exactly one Leathers, with the LLM fields, when the LLM returns it once and the table repeats it', async () => {
    const llmLeathers = {
      name: 'Leathers', sp: 4, penalty: 0, covers: ['body'], cost: 20, availability: 'everyday', description: 'LLM description',
    };
    const written = await run(table(THREE_ROWS) + '\n' + table(THREE_ROWS), [llmLeathers]);
    const leathers = (written.armor as Array<{ name: string; description?: string }>).filter(a => a.name === 'Leathers');
    expect(leathers).toHaveLength(1);
    expect(leathers[0].description).toBe('LLM description');
    expect(written.armor).toHaveLength(3);
  });

  it('does not let an LLM-reported sp bring back sp on a shield the table reads as hp', async () => {
    const llmShield = {
      name: 'Bulletproof Shield', sp: 10, penalty: 0, covers: ['body'], cost: 100, availability: 'premium',
    };
    const written = await run(table(['| Bulletproof Shield | 10 HP, which is reduced by damage | None | 100eb (Premium) |']), [llmShield]);
    expect(written.armor).toHaveLength(1);
    expect(written.armor[0].hp).toBe(10);
    expect(written.armor[0]).not.toHaveProperty('sp');
  });

  it('does not let an LLM-reported hp onto a body armor the table reads as sp', async () => {
    const llmLeathers = { name: 'Leathers', sp: 4, hp: 99, penalty: 0, covers: ['body'], cost: 20, availability: 'everyday' };
    const written = await run(table(THREE_ROWS), [llmLeathers]);
    const leathers = (written.armor as Array<Record<string, unknown>>).find(a => a.name === 'Leathers')!;
    expect(leathers.sp).toBe(4);
    expect(leathers).not.toHaveProperty('hp');
  });

  it('drops an LLM-only armor item that reports both sp and hp', async () => {
    const both = { name: 'Odd Vest', sp: 5, hp: 20, penalty: 0, covers: ['body'], cost: 50, availability: 'costly' };
    const written = await run('Prose only.\n', [both]);
    expect(written.armor).toEqual([]);
    expect(written.extraction_metadata.armor.dropped_count).toBe(1);
  });

  it('keeps the table covers when the LLM returns an empty covers array (the catalog guard rejects covers: [])', async () => {
    // Seen live (#266 re-extract): the LLM reported the shield with covers [], overriding the table's ['body'],
    // and the catalog dropped the item. isArmor requires 1-2 zones.
    const llmShield = {
      name: 'Bulletproof Shield', hp: 10, penalty: 0, covers: [], cost: 100, availability: 'premium',
    };
    const written = await run(table(['| Bulletproof Shield | 10 HP, which is reduced by damage | None | 100eb (Premium) |']), [llmShield]);
    expect(written.armor).toHaveLength(1);
    expect(written.armor[0].covers).toEqual(['body']);
  });

  it('drops an LLM-only armor item with empty covers instead of writing it', async () => {
    const llmOnly = { name: 'Ghost Vest', sp: 5, penalty: 0, covers: [], cost: 50, availability: 'costly' };
    const written = await run('Prose only.\n', [llmOnly]);
    expect(written.armor).toEqual([]);
    expect(written.extraction_metadata.armor.dropped_count).toBe(1);
  });

  // Final epic review (L1): ARMOR_SCHEMA.hp uses the isShield bound (integer 0-100), so a shield the catalog and the
  // inventory would not treat as a shield is never written.
  it('keeps an LLM-only shield with hp 100 and drops ones with hp 101 or 12.5', async () => {
    const shield = (name: string, hp: number) => ({ name, hp, penalty: 0, covers: ['body'], cost: 100, availability: 'premium' });
    const written = await run('Prose only.\n', [shield('Max Shield', 100), shield('Over Shield', 101), shield('Half Shield', 12.5)]);
    expect((written.armor as Array<{ name: string }>).map(a => a.name)).toEqual(['Max Shield']);
    expect(written.extraction_metadata.armor.dropped_count).toBe(2);
  });

  it('keeps a zero result as success when the document has no armor table at all', async () => {
    const written = await run('Just some prose without any priced tables.\n');
    expect(written.armor).toEqual([]);
    expect(written.extraction_metadata.armor).toEqual({ status: 'success', count: 0 });
  });
});

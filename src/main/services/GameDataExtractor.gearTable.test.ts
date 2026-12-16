// #476 Phase 2: the gear table pass reads tables whose name column is headed `Item` (exact header, gear only), keeps
// a description only up to the GEAR_SCHEMA cap and takes the printed availability tier from the cost cell. Every
// table below is invented ([EXAMPLE] caption). Same harness as GameDataExtractor.weaponTable.test.ts.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { GameDataExtractor } from './GameDataExtractor.js';
import { tierFromCostCell } from './extractorRules.js';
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

type LlmRows = Partial<Record<string, unknown[]>>;

function createLlm(rows: LlmRows) {
  return {
    complete: vi.fn().mockImplementation(async (sys: string) => {
      const category = /Extract only (\S+) items/.exec(sys)?.[1] ?? '';
      return { text: JSON.stringify(rows[category] ?? []), provider: 'cli' };
    }),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
}

async function run(markdown: string, rows: LlmRows = {}) {
  vi.mocked(fs.readFile).mockResolvedValue(markdown);
  await new GameDataExtractor(createMockDb() as any, createLlm(rows) as any).extract(VALID_UUID, STAGING_PATH);
  const calls = vi.mocked(fs.writeFile).mock.calls;
  return JSON.parse(calls[calls.length - 1][1] as string) as Record<string, any>;
}

/** The private table pass on its own (no LLM, no file). */
const tableRows = (markdown: string, category: string): Array<Record<string, unknown>> =>
  (new GameDataExtractor({} as never, {} as never) as any).parseTableItems(markdown, category);

const sep = (header: string) => '|' + header.split('|').slice(1, -1).map(() => '---').join('|') + '|';
const table = (header: string, rows: string[]) => ['', '[EXAMPLE] table', '', header, sep(header), ...rows, ''].join('\n');

const DATA_HEADER = '| Item | Description &Data | Cost |';
const PLAIN_HEADER = '| Item | Description | Cost |';
const PROBE = '| Widget Probe | Scans things. | 100eb (Premium) |';

beforeEach(() => {
  vi.mocked(fs.readFile).mockReset();
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.rename).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.unlink).mockReset().mockResolvedValue(undefined);
});

describe('#476 gear table: `Item` name column', () => {
  it.each([DATA_HEADER, PLAIN_HEADER])('%s gives one table-only gear row', async header => {
    const written = await run(table(header, [PROBE]));
    expect(written.gear).toEqual([
      { name: 'Widget Probe', category: 'Gear', cost: 100, availability: 'premium', description: 'Scans things.' },
    ]);
    expect(written.extraction_metadata.gear.table_only_count).toBe(1);
  });

  it('a printed tier that disagrees with the price band wins; a cell with no tier falls back to the band', async () => {
    const written = await run(table(PLAIN_HEADER, [
      '| Odd Lamp | Lights. | 100eb (Everyday) |',
      '| Plain Lamp | Lights. | 100eb |',
    ]));
    const byName = new Map((written.gear as Array<Record<string, unknown>>).map(r => [r.name, r]));
    expect(byName.get('Odd Lamp')).toMatchObject({ cost: 100, availability: 'everyday' });
    expect(byName.get('Plain Lamp')).toMatchObject({ cost: 100, availability: 'premium' });
  });

  it('a 2001-character description cell is left out; the row is kept', async () => {
    const written = await run(table(PLAIN_HEADER, [`| Long Probe | ${'d'.repeat(2001)} | 100eb (Premium) |`]));
    expect(written.gear).toEqual([{ name: 'Long Probe', category: 'Gear', cost: 100, availability: 'premium' }]);
  });

  it('a 2000-character description cell is kept', () => {
    const rows = tableRows(table(PLAIN_HEADER, [`| Long Probe | ${'d'.repeat(2000)} | 100eb (Premium) |`]), 'gear');
    expect(rows).toHaveLength(1);
    expect((rows[0].description as string).length).toBe(2000);
  });

  it('a continuation row with no cost cell is skipped', () => {
    const rows = tableRows(table(PLAIN_HEADER, [PROBE, '| | continued text of the row above | |']), 'gear');
    expect(rows.map(r => r.name)).toEqual(['Widget Probe']);
  });
});

describe('#476 gear table guards are unchanged', () => {
  it.each([
    '| Item | Install | Description &Data | Cost |',
    '| Item | Description | SDP | Cost |',
  ])('%s gives no gear rows', header => {
    const cells = header.split('|').slice(1, -1).map((_, i, a) => (i === 0 ? 'Widget Probe' : i === a.length - 1 ? '100eb (Premium)' : 'x'));
    const row = '| ' + cells.join(' | ') + ' |';
    expect(tableRows(table(header, [row]), 'gear')).toEqual([]);
  });

  it('`Itemized` is not an `item` header (exact match only)', () => {
    expect(tableRows(table('| Itemized | Description | Cost |', [PROBE]), 'gear')).toEqual([]);
  });

  it('an `Item` header in a weapons table is not read (gear only)', async () => {
    const md = table('| Item | Damage | ROF | Cost |', ['| Pocket Zapper | 2d6 | 2 | 100eb (Premium) |']);
    expect(tableRows(md, 'weapons')).toEqual([]);
    const written = await run(md);
    expect(written.weapons).toEqual([]);
  });
});

describe('#476 gear table merge and claims', () => {
  it('an LLM twin keeps its category and description and takes the table cost and tier', async () => {
    const written = await run(table(DATA_HEADER, [PROBE]), {
      gear: [{ name: 'Widget Probe', category: 'Electronics', cost: 90, availability: 'premium', description: 'LLM prose here.' }],
    });
    expect(written.gear).toHaveLength(1);
    expect(written.gear[0]).toMatchObject({
      name: 'Widget Probe', category: 'Electronics', cost: 100, availability: 'premium', description: 'LLM prose here.',
    });
    expect(written.extraction_metadata.gear.table_only_count).toBeUndefined();
  });

  it('#311 claim pin: gear table row "Code Latch" is dropped for the programs row "CodeLatch"', async () => {
    const written = await run(table(PLAIN_HEADER, [
      '| Code Latch | Locks things. | 100eb (Premium) |',
      '| Tool Roll | Holds tools. | 50eb (Costly) |',
    ]), {
      programs: [{ name: 'CodeLatch', type: 'utility', cost: 100, availability: 'premium' }],
    });
    expect((written.gear as Array<{ name: string }>).map(r => r.name)).toEqual(['Tool Roll']);
    expect(written.extraction_metadata.gear.dropped_dedup_items).toEqual([{ name: 'Code Latch', winning_category: 'programs' }]);
    expect((written.programs as Array<{ name: string }>).map(r => r.name)).toEqual(['CodeLatch']);
  });
});

describe('#476 tierFromCostCell', () => {
  it.each([
    ['100eb (Premium)', 'premium'],
    ['1,000eb (V. Expensive)', 'very_expensive'],
    ['20eb (Everyday)', 'everyday'],
    ['30,000eb (Super Luxury)', 'super_luxury'],
  ])('%s -> %s', (cell, tier) => {
    expect(tierFromCostCell(cell)).toBe(tier);
  });

  it.each(['100eb', '100eb (Bargain)', 'see text', '', '100eb (Premium) each'])('%j -> undefined', cell => {
    expect(tierFromCostCell(cell)).toBeUndefined();
  });

  it('caps the cell before matching (structural: a long cell is never a tier)', () => {
    expect(tierFromCostCell('9'.repeat(10000))).toBeUndefined();
    expect(tierFromCostCell('9'.repeat(10000) + 'eb (Premium)')).toBeUndefined();
    // The cap cuts trailing padding before the trim, so a real cell with padding still reads.
    expect(tierFromCostCell('100eb (Premium)' + ' '.repeat(300))).toBe('premium');
  });
});

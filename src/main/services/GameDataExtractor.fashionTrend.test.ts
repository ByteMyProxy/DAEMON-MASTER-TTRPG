// #476 Phase 3: the Fashion Trend table (Core PDF p.329) sets `style_descriptors` on every fashion row of a style it
// lists; the table wins over the LLM, it is parsed once per run, and gear-routed fashion rows reuse the same map.
// Every table, style word and price below is invented ([EXAMPLE] caption, invented header). Harness as
// GameDataExtractor.gearTable.test.ts.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { GameDataExtractor } from './GameDataExtractor.js';
import { getDataDir } from '../utils/dataDir.js';
import * as rules from './extractorRules.js';

vi.mock('./extractorRules.js', async orig => {
  const actual = await orig<typeof import('./extractorRules.js')>();
  return { ...actual, parseFashionTrendTable: vi.fn(actual.parseFashionTrendTable) };
});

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

const TREND_HEAD = '| [EXAMPLE] Trend | Style Words |';
const TREND = ['', '[EXAMPLE] trend table', '', TREND_HEAD, '|---|---|', '| Bohemian | Shiny Loud Brash |', ''].join('\n');
const MATRIX_HEAD = '|  | Bottoms | Top | Jacket | Footwear | Jewelry | Mirrorshades | Glasses | Contact Lenses | Hats |';
const PRICES = ' 50eb (Costly) | 20eb (Everyday) | 50eb (Costly) | 20eb (Everyday) | 50eb (Costly) | 20eb (Everyday) | 20eb (Everyday) | 10eb (Cheap) | 10eb (Cheap) |';
const MATRIX = ['', '## Fashion', '', MATRIX_HEAD, '|---|---|---|---|---|---|---|---|---|---|',
  `| Bohemian |${PRICES}`, `| Urban Flash |${PRICES}`, ''].join('\n');
const SHINY = ['Shiny', 'Loud', 'Brash'];

beforeEach(() => {
  vi.mocked(fs.readFile).mockReset();
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.rename).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.unlink).mockReset().mockResolvedValue(undefined);
  vi.mocked(rules.parseFashionTrendTable).mockClear();
});

describe('#476 Fashion Trend table -> style_descriptors', () => {
  it('a complete matrix: every row of a listed style carries the words, other styles none; derived_fields lists it', async () => {
    const written = await run(`${MATRIX}\n${TREND}`);
    const fashion = written.fashion as Array<Record<string, unknown>>;
    expect(fashion).toHaveLength(18);
    const bohemian = fashion.filter(r => r.style === 'Bohemian');
    expect(bohemian).toHaveLength(9);
    for (const r of bohemian) expect(r.style_descriptors).toEqual(SHINY);
    const urban = fashion.filter(r => r.style === 'Urban Flash');
    expect(urban).toHaveLength(9);
    for (const r of urban) expect(Object.hasOwn(r, 'style_descriptors')).toBe(false);
    expect(written.extraction_metadata.fashion.derived_fields).toContain('style_descriptors');
    // the in-memory map is never written
    expect(JSON.stringify(written)).not.toContain('fashionTrend');
  });

  it('no trend table: no row has the field and derived_fields lacks it', async () => {
    const written = await run(MATRIX);
    expect((written.fashion as Array<Record<string, unknown>>).some(r => Object.hasOwn(r, 'style_descriptors'))).toBe(false);
    expect(written.extraction_metadata.fashion.derived_fields ?? []).not.toContain('style_descriptors');
  });

  it('LLM pass (no complete matrix): the table words replace the LLM words; a style with no entry keeps its own', async () => {
    const md = `## Fashion\n\nClothing for every style. Cost: 10eb.\n${TREND}`;
    const written = await run(md, {
      fashion: [
        { name: 'Bohemian Hats', category: 'Hats', style: 'Bohemian', cost: 10, availability: 'cheap', style_descriptors: ['X'] },
        { name: 'Urban Flash Hats', category: 'Hats', style: 'Urban Flash', cost: 10, availability: 'cheap', style_descriptors: ['Neat'] },
      ],
    });
    const byName = new Map((written.fashion as Array<Record<string, unknown>>).map(r => [r.name, r]));
    expect(byName.get('Bohemian Hats')?.style_descriptors).toEqual(SHINY);
    expect(byName.get('Urban Flash Hats')?.style_descriptors).toEqual(['Neat']);
  });

  it('(R-A6) one parse per run; a gear-routed fashion row of a listed style gets the words', async () => {
    const md = `## Fashion\n\nClothing for every style. Cost: 10eb.\n${TREND}\n## Gear\nGear list. Cost: 20eb.`;
    const written = await run(md, {
      fashion: [{ name: 'Urban Flash Hats', category: 'Hats', style: 'Urban Flash', cost: 10, availability: 'cheap' }],
      gear: [
        { name: 'Bohemian Scarf', category: 'Fashion', style: 'Bohemian', cost: 10, availability: 'cheap' },
        { name: 'Synthetic Rope', category: 'Gear', cost: 20, availability: 'everyday' },
      ],
    });
    expect(vi.mocked(rules.parseFashionTrendTable)).toHaveBeenCalledTimes(1);
    const byName = new Map((written.fashion as Array<Record<string, unknown>>).map(r => [r.name, r]));
    expect(byName.get('Bohemian Scarf')?.style_descriptors).toEqual(SHINY);
    expect(Object.hasOwn(byName.get('Urban Flash Hats')!, 'style_descriptors')).toBe(false);
    expect((written.gear as Array<Record<string, unknown>>).map(r => r.name)).toEqual(['Synthetic Rope']);
    expect(written.extraction_metadata.fashion.derived_fields).toContain('style_descriptors');
  });

});

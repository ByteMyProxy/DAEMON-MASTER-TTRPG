// #519: the two range tables: reading them, the guard, the extraction and the lookup. Every table here is invented.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { CORE_RANGE_ROW_COUNT, parseRangeTables } from './rangeTables.js';
import { chunkHasEvidence } from './extractorRules.js';
import { GameDataExtractor, RANGE_TABLE_GUARD_ERROR, UPGRADE_VERSION } from './GameDataExtractor.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { getDataDir } from '../utils/dataDir.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { bandAt, rangeRowByLabel, rangeRowFor, throwRow } from '../../shared/combat/rangeTable.js';
import { precedenceKey, type RangeTableRow } from '../../shared/types/gamedata.js';
import { SYN_RANGE_DVS, SYN_RANGE_TABLE, atDv } from '../../shared/data/__fixtures__/syntheticCatalog.js';

const CAT = 'range-table';
const table = (head: string[], ...rows: string[][]): string => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
const WEAPONS = ['Puffer', 'Long Puffer', 'Bows &Slings', 'Tube (Solid)', 'Coil Rifle', 'Net Thrower', 'Hose', 'Kite'];
const HEAD = ['Weapon Type', '0 to 4 m/yds', '5to19 m/yds', '20 to 90 m/yds'];
const SINGLE = table(HEAD, ...WEAPONS.map((w, i) => [w, String(3 + i), String(30 - i), i % 2 ? 'N/A' : 'DV 41']));
const AUTO = table(HEAD.slice(0, 3), ['Puffers', '31', '7'], ['Coil Rifle', '8', '32']);
const BOOK = `## ▶ sinGle shot Dvs Based on Range\n\n## Page 7\n\n${SINGLE}\n\ntext\n\n## ▶ Autofi re Dvs Based on Range\n\n${AUTO}\n`;

describe('parseRangeTables', () => {
  it('reads both tables, by the heading above each', () => {
    const rows = parseRangeTables(BOOK);
    expect(rows).toHaveLength(CORE_RANGE_ROW_COUNT);
    expect(rows[0]).toEqual({ name: 'Single Shot Range (Puffer)', mode: 'single', weapon: 'Puffer', bands: [{ from: 0, to: 4, dv: 3 }, { from: 5, to: 19, dv: 30 }, { from: 20, to: 90, dv: 41 }] });
    expect(rows[1].bands[2]).toEqual({ from: 20, to: 90, dv: null });
    expect(rows[2].weapon).toBe('Bows & Slings');
    expect(rows.slice(8).map((r) => [r.mode, r.weapon])).toEqual([['autofire', 'Puffers'], ['autofire', 'Coil Rifle']]);
    expect(rows.every((r) => CATALOG_VALIDATORS[CAT](r))).toBe(true);
    expect(new Set(rows.map((r) => precedenceKey(CAT, r))).size).toBe(rows.length);
  });

  it('leaves a table out when one cell, band or heading is unclear, and takes a later whole copy', () => {
    for (const [from, to] of [['| 30 |', '| ? |'], ['| 30 |', '|  |'], ['5to19', '6to19'], ['5to19', 'far'], ['Long Puffer', 'Puffer'], ['Weapon Type', 'Vehicle'], ['Dvs Based on Range', 'examples']]) {
      const broken = BOOK.replace(from, to);
      expect(broken, from).not.toBe(BOOK);
      expect(parseRangeTables(broken).filter((r) => r.mode === 'single'), `${from} -> ${to}`).toEqual([]);
      if (from !== 'Dvs Based on Range') expect(parseRangeTables(`${broken}\n${BOOK}`)).toHaveLength(CORE_RANGE_ROW_COUNT);
    }
  });

  it('stays linear on long text', () => {
    const start = Date.now();
    parseRangeTables(`${'# '.repeat(200_000)}\n${'|'.repeat(400_000)}\n${`${HEAD.join('|')}\n`.repeat(20_000)}${'| 1 to '.repeat(100_000)}`);
    expect(Date.now() - start).toBeLessThan(2000);
  });
});

describe('range-table guard', () => {
  const row = SYN_RANGE_TABLE[0];
  const [a, b] = row.bands;
  it.each([
    [{ ...row, mode: 'burst' }], [{ ...row, weapon: '' }], [{ ...row, weapon: 'constructor' }], [{ ...row, bands: [] }], [{ ...row, bands: [b] }],
    [{ ...row, bands: [a, { ...b, from: b.from + 1 }] }], [{ ...row, bands: [{ ...a, dv: 0 }] }], [{ ...row, bands: [{ ...a, dv: 51 }] }],
    [{ ...row, bands: [{ from: 0, to: 4 }] }], [{ ...row, bands: [{ ...a, more: 1 }] }], [{ ...row, dv: 3 }], [{ ...row, bands: [{ from: 0, to: 1.5, dv: 3 }] }],
  ])('refuses %j', (bad) => { expect(CATALOG_VALIDATORS[CAT](bad)).toBe(false); });
});

describe('the lookup', () => {
  const rows = parseRangeTables(BOOK);
  const of = (...names: (string | undefined)[]) => rangeRowFor(rows, names)?.weapon;
  it('finds the weapon type by its words, the counterpart before the name, most words first', () => {
    expect([of('Heavy Puffer'), of('Long Puffer Mk 2'), of('Bow & Sling'), of('Tube'), of(undefined, 'Coil Rifles')]).toEqual(['Puffer', 'Long Puffer', 'Bows & Slings', 'Tube (Solid)', 'Coil Rifle']);
    expect(of('Tube', 'Kite Puffer')).toBe('Tube (Solid)');
    expect(of('Bow', 'Glow Lance')).toBeUndefined();
    expect(of('Kite Puffer')).toBeUndefined(); // two types fit equally well
    expect(rangeRowFor(rows, ['Coil Rifle'], 'autofire')?.mode).toBe('autofire');
    expect(rangeRowByLabel(rows, 'tube (solid)')?.weapon).toBe('Tube (Solid)');
    expect(rangeRowByLabel(rows, 'Tube')).toBeUndefined();
  });

  it('finds the band at both of its ends, none beyond the last', () => {
    const row = rows[1] as RangeTableRow;
    expect([0, 4, 5, 19, 20, 90].map((d) => bandAt(row, d)?.dv)).toEqual([4, 4, 29, 29, null, null]);
    expect(bandAt(row, 91)).toBeUndefined();
    for (const dv of SYN_RANGE_DVS) expect(bandAt(SYN_RANGE_TABLE[0], atDv(dv))?.dv).toBe(dv);
  });
});

it('a throw goes by the row of the Grenade Launcher, cut off at 25 m/yds; without that row there is none (#497)', () => {
  const bands = [{ from: 0, to: 9, dv: 6 }, { from: 10, to: 40, dv: 9 }, { from: 41, to: 90, dv: 12 }];
  const row = { name: '[EXAMPLE] x', mode: 'single' as const, weapon: 'Grenade Launcher', bands };
  expect(throwRow([...SYN_RANGE_TABLE, row])?.bands).toEqual([bands[0], { from: 10, to: 25, dv: 9 }]);
  expect(throwRow([...SYN_RANGE_TABLE, { ...row, mode: 'autofire' }])).toBeUndefined();
});

describe('range-table extraction', () => {
  const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
  const complete = vi.fn(async () => ({ text: '[]', provider: 'cli' }));
  const extractor = () => {
    const stmt = { run: vi.fn(() => ({ changes: 1 })), get: vi.fn(() => undefined), all: vi.fn(() => []) };
    return new GameDataExtractor({ getDatabase: () => ({ prepare: () => stmt }) } as never, { complete, parseJSON: (t: string) => JSON.parse(t) } as never);
  };
  async function extract(slug: string, text: string): Promise<Record<string, any>> {
    const staging = path.join(EXPANSIONS, 'staging', `${slug}.md`);
    const output = path.join(EXPANSIONS, `${slug}.json`);
    await fs.mkdir(path.dirname(staging), { recursive: true });
    await fs.writeFile(staging, text, 'utf-8');
    await extractor().extract('12345678-1234-4234-8234-123456789012', staging, [CAT]);
    const out = JSON.parse(await fs.readFile(output, 'utf-8'));
    await fs.rm(staging, { force: true });
    await fs.rm(output, { force: true });
    return out;
  }
  beforeEach(() => {
    complete.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('no LLM call; the Core without both tables is suspicious with fixed public texts, another book is not', async () => {
    expect(chunkHasEvidence(CAT, SINGLE.split('\n')[0])).toBe(true);
    expect(chunkHasEvidence(CAT, '| Weapon Type | Weapon Skill |')).toBe(false);
    const out = await extract('cyberpunk-red', BOOK);
    expect(out[CAT]).toHaveLength(CORE_RANGE_ROW_COUNT);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: CORE_RANGE_ROW_COUNT });
    const part = await extract('cyberpunk-red', BOOK.replace('| 31 |', '| ? |'));
    const shown = (projectStatusMetadata(part.extraction_metadata) as Record<string, any>)[CAT];
    expect(shown).toMatchObject({ status: 'suspicious', count: 8 });
    expect([shown.suspicious_reason, shown.incomplete_reason]).toEqual([part.extraction_metadata[CAT].suspicious_reason, part.extraction_metadata[CAT].incomplete_reason]);
    expect((await extract('example-supplement', '# Empty')).extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    expect(complete).not.toHaveBeenCalled();
  });

  it('an admin row the guard refuses gets a fixed text', () => {
    const v = extractor();
    const row = SYN_RANGE_TABLE[0];
    expect(v.validateItem(CAT, row).valid).toBe(true);
    expect(v.validateItem(CAT, { ...row, bands: row.bands.slice(1) }).errors).toEqual([RANGE_TABLE_GUARD_ERROR]);
  });

  it('UPGRADE_VERSION 20 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBeGreaterThanOrEqual(20);
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'net-architecture': {}, 'item-repair': {}, 'medical-services': {}, 'special-moves': {}, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, upgrade_version: 19 };
    expect(upgradeCategories({ extraction_metadata: meta }, 20, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 20, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} } }, 20, 'cyberpunk-red')).toEqual([]);
  });
});

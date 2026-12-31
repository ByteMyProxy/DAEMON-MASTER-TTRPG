// #495: Item Repair read from the converted book (invented numbers in the printed shape), and the category around it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { GameDataExtractor, ITEM_REPAIR_GUARD_ERROR, UPGRADE_VERSION } from './GameDataExtractor.js';
import { chunkHasEvidence } from './extractorRules.js';
import { parseItemRepair } from './repairTable.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { getDataDir } from '../utils/dataDir.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { SYN_ITEM_REPAIR } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { PRICE_CATEGORIES } from '../../shared/types/gamedata.js';

const CAT = 'item-repair';
const CLAUSES = [
  'Cheap/Everyday: DV2, 3 Hours', 'Costly: DV3, 5 Hours', 'Premium: DV4, 2 Days', 'Expensive: DV5, 3 Weeks', 'Very Expensive: DV6, 4 Weeks',
  'Luxury: DV7, 2 Months', 'Super Luxury: DV8, 2 Months per 3,000eb of Item Price',
];
const line = (clauses = CLAUSES) => `[EXAMPLE] The DV and time go by Price Category of the item: ${clauses.join('. ')}.`;
const values = (md: string) => parseItemRepair(md).map((r) => [r.category, r.dv, r.hours, r.per_eb]);

describe('parseItemRepair', () => {
  it('reads all eight categories in catalog order, in hours', () => {
    const rows = parseItemRepair(`# [EXAMPLE]\n\n${line()}\n`);
    expect(rows.every(CATALOG_VALIDATORS[CAT])).toBe(true);
    expect(values(line())).toEqual([
      ['cheap', 2, 3, undefined], ['everyday', 2, 3, undefined], ['costly', 3, 5, undefined], ['premium', 4, 48, undefined],
      ['expensive', 5, 504, undefined], ['very_expensive', 6, 672, undefined], ['luxury', 7, 1440, undefined], ['super_luxury', 8, 1440, 3000],
    ]);
  });

  it('spacing and case do not matter', () => {
    expect(values(line().replace(/: DV/g, ' :  DV ').replace(/, /g, ' ,  ').toUpperCase())).toEqual(values(line()));
  });

  it.each<[string, string]>([
    ['a missing category', line(CLAUSES.filter((c) => !c.startsWith('Costly')))],
    ['a category twice', line([...CLAUSES, 'Costly: DV9, 1 Hour'])],
    ['an unknown category', line([...CLAUSES, 'Priceless: DV9, 1 Hour'])],
    ['a DV out of range', line(CLAUSES.map((c) => c.replace('DV5', 'DV99')))],
    ['a time that is no number', line(CLAUSES.map((c) => c.replace('3 Weeks', 'some Weeks')))],
    ['the sentence over two lines', line().replace('. Premium', '.\nPremium')],
    ['nothing', ''],
  ])('%s: nothing is read', (_what, md) => { expect(parseItemRepair(md)).toEqual([]); });

  it('goes past another sentence about price categories', () => {
    expect(parseItemRepair(`[EXAMPLE] Upgrades go by Price Category too: Cheap: DV2, 3 Hours.\n${line()}`)).toHaveLength(8);
  });

  it('stays fast on long hostile text', () => {
    const start = Date.now();
    for (const s of [`price category ${'a '.repeat(980)}`, `price category ${'Cheap: DV'.repeat(200)}`]) parseItemRepair(`${s}\n`.repeat(2000));
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe('item-repair guard', () => {
  const ok = { name: '[EXAMPLE]', category: 'cheap', dv: 9, hours: 1 };
  it('takes the synthetic rows and refuses anything else', () => {
    expect(SYN_ITEM_REPAIR.every(CATALOG_VALIDATORS[CAT])).toBe(true);
    for (const bad of [null, { ...ok, dv: 0 }, { ...ok, dv: 41 }, { ...ok, hours: 1.5 }, { ...ok, hours: 0 }, { ...ok, category: 'free' }, { ...ok, per_eb: 0 }, { ...ok, extra: 1 }, { ...ok, name: '' }]) {
      expect(CATALOG_VALIDATORS[CAT](bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('item-repair extraction', () => {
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

  it('no LLM call; the Core without a readable table is suspicious with fixed public texts, another book is not', async () => {
    expect(chunkHasEvidence(CAT, line())).toBe(true);
    const out = await extract('cyberpunk-red', line());
    expect(out[CAT]).toHaveLength(PRICE_CATEGORIES.length);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 8 });
    const none = await extract('cyberpunk-red', line(CLAUSES.slice(1)));
    const shown = (projectStatusMetadata(none.extraction_metadata) as Record<string, any>)[CAT];
    expect(shown).toMatchObject({ status: 'suspicious', count: 0 });
    expect([shown.suspicious_reason, shown.incomplete_reason]).toEqual([none.extraction_metadata[CAT].suspicious_reason, none.extraction_metadata[CAT].incomplete_reason]);
    expect((await extract('example-supplement', '# Empty')).extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    expect(complete).not.toHaveBeenCalled();
  });

  it('an admin row the guard refuses gets a fixed text', () => {
    const v = extractor();
    expect(v.validateItem(CAT, SYN_ITEM_REPAIR[0]).valid).toBe(true);
    expect(v.validateItem(CAT, { name: '__proto__', category: 'cheap', dv: 9, hours: 1 }).errors).toEqual([ITEM_REPAIR_GUARD_ERROR]);
  });

  it('UPGRADE_VERSION 15 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBeGreaterThanOrEqual(15);
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'net-architecture': {}, 'medical-services': {}, 'range-table': {}, 'special-moves': {}, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, upgrade_version: 14 };
    expect(upgradeCategories({ extraction_metadata: meta }, 15, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 15, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} } }, 15, 'cyberpunk-red')).toEqual([]);
  });
});

// #495: Item Repair read from the converted book (invented numbers in the printed shape), and the category around it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { GameDataExtractor, ITEM_REPAIR_GUARD_ERROR, UPGRADE_VERSION } from './GameDataExtractor.js';
import { chunkHasEvidence } from './extractorRules.js';
import { parseItemRepair, parseVehicleRepair } from './repairTable.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { getDataDir } from '../utils/dataDir.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { SYN_ITEM_REPAIR, SYN_VEHICLE_REPAIR } from '../../shared/data/__fixtures__/syntheticCatalog.js';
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

const RIDE = ['Minor Damage: DV2, 4 Hours', 'Major Damage: DV3, 2 Days', 'Destroyed: DV4, 3 Weeks'];
const ride = (clauses = RIDE) => `[EXAMPLE] A damaged/destroyed vehicle goes by what it lost: ${clauses.join('. ')}.`;

describe('parseVehicleRepair (#588)', () => {
  const read = (md: string) => parseVehicleRepair(md).map((r) => [r.name, r.damage, r.dv, r.hours]);
  it('reads the three levels, whatever the spacing and case', () => {
    expect(read(`# x\n${ride()}`)).toEqual([['Vehicle Repair (Minor Damage)', 'minor', 2, 4], ['Vehicle Repair (Major Damage)', 'major', 3, 48], ['Vehicle Repair (Destroyed)', 'destroyed', 4, 504]]);
    expect(read(ride().replace(/: DV/g, '  :  DV ').replace(/, /g, ' ,  ').toUpperCase())).toEqual(read(ride()));
  });
  it.each<[string, string]>([
    ['a level missing', ride(RIDE.slice(0, 2))], ['a level twice', ride([...RIDE, 'Destroyed: DV9, 1 Day'])], ['a DV out of range', ride(RIDE.map((c) => c.replace('DV3', 'DV99')))],
    ['a time that is no number', ride(RIDE.map((c) => c.replace('2 Days', 'some Days')))], ['over two lines', ride().replace('. Major', '.\nMajor')], ['too long a line', ride() + ' x'.repeat(1000)],
  ])('%s: nothing is read', (_what, md) => { expect(read(md)).toEqual([]); });
  it('stays fast on long hostile text', () => {
    const start = Date.now();
    for (const s of [`minor damage ${'a '.repeat(980)}`, `minor damage ${'Destroyed: DV'.repeat(150)}`, `minor${' '.repeat(1900)}`, `minor damage${'\t'.repeat(400000)}`]) parseVehicleRepair(`${s}\n`.repeat(s.length > 2000 ? 5 : 2000));
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe('item-repair guard', () => {
  const ok = { name: '[EXAMPLE]', category: 'cheap', dv: 9, hours: 1 };
  it('takes the synthetic rows and refuses anything else', () => {
    expect([...SYN_ITEM_REPAIR, ...SYN_VEHICLE_REPAIR].every(CATALOG_VALIDATORS[CAT])).toBe(true);
    const v = { name: '[EXAMPLE]', damage: 'minor', dv: 9, hours: 1 };
    for (const bad of [{ ...v, damage: 'huge' }, { ...v, category: 'cheap' }, { ...v, per_eb: 5 }, { ...v, damage: undefined }, { ...v, dv: 41 }]) expect(CATALOG_VALIDATORS[CAT](bad), JSON.stringify(bad)).toBe(false);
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
    expect(chunkHasEvidence(CAT, ride())).toBe(true);
    const out = await extract('cyberpunk-red', `${ride()}\n\n${line()}`);
    expect(out[CAT]).toHaveLength(PRICE_CATEGORIES.length + 3);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 11 });
    // #588: one sentence does not cost the other its rows
    for (const [md, count] of [[line(), 8], [ride(), 3]] as const) expect((await extract('cyberpunk-red', md)).extraction_metadata[CAT]).toMatchObject({ status: 'suspicious', count });
    const none = await extract('cyberpunk-red', line(CLAUSES.slice(1)));
    const shown = (projectStatusMetadata(none.extraction_metadata) as Record<string, any>)[CAT];
    expect(shown).toMatchObject({ status: 'suspicious', count: 0 });
    expect([shown.suspicious_reason, shown.incomplete_reason]).toEqual([none.extraction_metadata[CAT].suspicious_reason, none.extraction_metadata[CAT].incomplete_reason]);
    expect((await extract('example-supplement', '# Empty')).extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    expect(complete).not.toHaveBeenCalled();
  });

  it('an admin row the guard refuses gets a fixed text', () => {
    const v = extractor();
    for (const good of [SYN_ITEM_REPAIR[0], SYN_VEHICLE_REPAIR[0]]) expect(v.validateItem(CAT, good).valid).toBe(true);
    expect(v.validateItem(CAT, { ...SYN_ITEM_REPAIR[0], damage: 'minor' }).valid).toBe(false);
    expect(v.validateItem(CAT, { name: '__proto__', category: 'cheap', dv: 9, hours: 1 }).errors).toEqual([ITEM_REPAIR_GUARD_ERROR]);
  });

  it('UPGRADE_VERSION 15 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBeGreaterThanOrEqual(15);
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'net-architecture': {}, 'medical-services': {}, 'range-table': {}, 'special-moves': {}, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, upgrade_version: 14 };
    expect(upgradeCategories({ extraction_metadata: meta }, 15, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 15, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} } }, 15, 'cyberpunk-red')).toEqual([]);
  });

  it('#588: rows without one of a vehicle are read again, once', () => {
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'net-architecture': {}, [CAT]: {}, 'medical-services': {}, 'range-table': {}, 'special-moves': {}, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, upgrade_version: 38 };
    const file = (rows: object[], more = {}) => ({ extraction_metadata: { ...meta, ...more }, [CAT]: rows });
    expect(upgradeCategories(file([...SYN_ITEM_REPAIR]), 39, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories(file([...SYN_ITEM_REPAIR], { upgrade_version: 39 }), 39, 'cyberpunk-red')).toEqual([]);
    expect(upgradeCategories(file([...SYN_ITEM_REPAIR, ...SYN_VEHICLE_REPAIR]), 39, 'cyberpunk-red')).toEqual([]);
    expect(upgradeCategories(file([...SYN_ITEM_REPAIR]), 39, 'example-supplement')).toEqual([]);
  });
});

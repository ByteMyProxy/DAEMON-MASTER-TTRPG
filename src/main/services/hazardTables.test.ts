// #537: the hazards with a number: reading them, the guard and the extraction. Every sentence and number here is invented.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { CORE_HAZARD_ROW_COUNT, parseHazards } from './hazardTables.js';
import { chunkHasEvidence } from './extractorRules.js';
import { GameDataExtractor, HAZARD_GUARD_ERROR, UPGRADE_VERSION } from './GameDataExtractor.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { getDataDir } from '../utils/dataDir.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { precedenceKey } from '../../shared/types/gamedata.js';
import { SYN_HAZARDS } from '../../shared/data/__fixtures__/syntheticCatalog.js';

const CAT = 'hazards';
const three = (cells: (i: number) => string) => ['Mild', 'Strong', 'Deadly'].map((n, i) => `| ${n} | [EXAMPLE] | ${cells(i)} |`).join('\n');
const FIRE = `## BEINg on FiRE\n\n| Intensity | Examples | Effect |\n|---|---|---|\n${three((i) => `${3 + 2 * i} damage direct to HP`)}`;
const POISON = `## PoiSONs\n\n## Page 8\n\n| Intensity | Examples | Resist Torture/Drugs DV | Effect |\n|---|---|---|---|\n${three((i) => `DV${[9, 12, 14][i]} | ${i + 1}d4 damage direct to HP`)}`;
const DRUG = `## DRUGS\n\n| Intensity | Examples | Resist Torture/Drugs DV | Effect |\n|---|---|---|---|\n${three((i) => `DV${[9, 12, 14][i]} | ${['[EXAMPLE] Giggles', '[EXAMPLE] Tells secrets', '[EXAMPLE] Sees colors'][i]}`)}`;
const VACUUM = '[EXAMPLE] Asphyxiating in space takes 1d4 in damage each Turn from INT, REF, and DEX.';
const SHOCK = '[EXAMPLE] While electrocuted, you immediately take 4d4 damage.';
const ZONES = '[EXAMPLE] In a hot zone, you are treated as being mildly On Fire. In an extremely hot zone you are treated as being deadly On Fire.';
const COLD = '[EXAMPLE] The extreme elements will deal 1d4 damage directly to your HP at the end of each day.';
const FALLS = `[EXAMPLE] If an edge or ledge is nearby try a DV11 Athletics Check.

[EXAMPLE] Those who fall 8m/yds or more take 1d4 damage for every 8m/yds and may try a DV12 Athletics Check.

[EXAMPLE] Two Cyberlegs do nothing for falls greater than 24m/yds.`;
const CRASH = '[EXAMPLE] Bump: both your vehicle and the pedestrian take 5d4 damage, and everyone involved in the crash suffers the Neck Strain Critical Injury.';
const JUMP = '[EXAMPLE] Against a ramming vehicle on foot: DV11 Check to dodge with DEX + Evasion.';
const BOOK = ['## Other WAyS to GEt HuRt', FIRE, VACUUM, SHOCK, ZONES, COLD, FALLS, POISON, DRUG, CRASH, JUMP].join('\n\n');
const kinds = (md: string) => parseHazards(md).map((r) => r.kind);

describe('parseHazards', () => {
  it('reads every row, whatever case the headings came out in', () => {
    expect(parseHazards(BOOK)).toEqual(SYN_HAZARDS);
    expect(CORE_HAZARD_ROW_COUNT).toBe(SYN_HAZARDS.length);
  });
  it.each([
    ['fire', BOOK.replace('5 damage direct to HP', 'some damage')], ['fire', BOOK.replace('BEINg on FiRE', 'Something')], ['fire', BOOK.replace('| Strong | [EXAMPLE] | 5', '| Mild | [EXAMPLE] | 5')],
    ['poison', BOOK.replace('DV9 | 1d4', 'DV9 | lots of')], ['drug', BOOK.replace('DV9 | [EXAMPLE] Giggles', 'low | [EXAMPLE] Giggles')], ['vacuum', BOOK.replace('takes 1d4 in', 'takes much in')], ['electrocution', BOOK.replace('take 4d4', 'take real')],
    ['ram', BOOK.replace('take 5d4', 'take much')], ['ram', BOOK.replace('foot: DV11', 'foot: a')], ['ram', BOOK.replace('the Neck Strain Critical', 'a Critical')], ['ram', BOOK.replace('the Neck Strain', 'the 9 Neck')],
    ['radiation', BOOK.replace('being deadly', 'being badly')], ['exposure', BOOK.replace('deal 1d4 damage directly', 'deal damage')], ['fall', BOOK.replace('a DV12 Athletics', 'an Athletics')], ['fall', BOOK.replace('greater than 24m/yds', 'of any height')],
  ])('leaves out %s when one part of it is unclear, and nothing else', (kind, md) => {
    expect(kinds(md)).toEqual(SYN_HAZARDS.map((r) => r.kind).filter((k) => k !== kind));
  });
  it('gives nothing for other books', () => { expect(parseHazards('# Empty\n\n[EXAMPLE] A ledge 5m/yds up.')).toEqual([]); });
  it('stays linear on hostile text (CWE-1333)', () => {
    const start = Date.now();
    parseHazards(`${'hot zone treated as being '.repeat(70)}\n`.repeat(3000) + `${'edge or ledge is nearby DV'.repeat(70)}\n`.repeat(3000) + `## DRUGS\n${'| a '.repeat(500)}\n`.repeat(2000)
      + `${'both your vehicle and the pedestrian take 9d9 damage, and everyone involved in the crash '.repeat(20)}\n`.repeat(3000) + `everyone involved in the crash suffers the ${'a '.repeat(900)}\nramming vehicle on foot${' DV1'.repeat(480)}\n`.repeat(3000));
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe('hazards guard', () => {
  const by = (kind: string) => SYN_HAZARDS.find((r) => r.kind === kind)!;
  it('takes the synthetic rows, each with a key of its own', () => {
    expect(SYN_HAZARDS.every((r) => CATALOG_VALIDATORS[CAT](r))).toBe(true);
    expect(new Set(SYN_HAZARDS.map((r) => precedenceKey(CAT, r))).size).toBe(SYN_HAZARDS.length);
  });
  it.each([
    [{ ...by('fire'), damage: 0 }], [{ ...by('fire'), damage: 2.5 }], [{ ...by('fire'), intensity: 'huge' }], [{ ...by('fire'), dice: '1d4' }], [{ ...by('vacuum'), dice: 'x' }], [{ ...by('radiation'), as: 'hot' }], [{ ...by('radiation'), zone: 'mild' }],
    [{ ...by('fall'), per: 0 }], [{ ...by('poison'), dv: 99 }], [{ ...by('drug'), effect: '__proto__' }], [{ ...by('drug'), name: 'constructor' }], [{ ...by('ram'), injury: '' }], [{ ...by('ram'), injury: '__proto__' }], [{ ...by('ram'), dodge_dv: 0 }], [{ ...by('ram'), dv: 9 }], [{ ...by('exposure'), kind: 'flood' }],
  ])('refuses %j', (bad) => { expect(CATALOG_VALIDATORS[CAT](bad)).toBe(false); });
});

describe('hazards extraction', () => {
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

  it('no LLM call; the Core without all rows is suspicious with fixed public texts, another book is not', async () => {
    expect(chunkHasEvidence(CAT, '## BEINg on FiRE')).toBe(true);
    const out = await extract('cyberpunk-red', BOOK);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: CORE_HAZARD_ROW_COUNT });
    const part = await extract('cyberpunk-red', BOOK.replace(VACUUM, ''));
    const shown = (projectStatusMetadata(part.extraction_metadata) as Record<string, any>)[CAT];
    expect(shown).toMatchObject({ status: 'suspicious', count: CORE_HAZARD_ROW_COUNT - 1 });
    expect([shown.suspicious_reason, shown.incomplete_reason]).toEqual([part.extraction_metadata[CAT].suspicious_reason, part.extraction_metadata[CAT].incomplete_reason]);
    expect((await extract('example-supplement', '# Empty')).extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    expect(complete).not.toHaveBeenCalled();
  });

  it('an admin row the guard refuses gets a fixed text', () => {
    const v = extractor();
    for (const row of SYN_HAZARDS) expect(v.validateItem(CAT, row)).toEqual({ valid: true, errors: [] });
    expect(v.validateItem(CAT, { ...SYN_HAZARDS[0], dice: '1d4' }).errors).toEqual([HAZARD_GUARD_ERROR]);
  });

  it('UPGRADE_VERSION 29 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBeGreaterThanOrEqual(29);
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'net-architecture': {}, 'item-repair': {}, 'medical-services': {}, 'range-table': {}, 'special-moves': {}, economy: {}, 'npc-stat-blocks': {}, encounters: {}, upgrade_version: 28 };
    expect(upgradeCategories({ extraction_metadata: meta }, 29, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 29, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} } }, 29, 'cyberpunk-red')).toEqual([]);
  });

  it('and 40 for one with rows but none for ramming (#591)', () => {
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'net-architecture': {}, 'item-repair': {}, 'medical-services': {}, 'range-table': {}, 'special-moves': {}, economy: {}, 'npc-stat-blocks': {}, encounters: {}, [CAT]: {}, upgrade_version: 39 };
    const file = (hazards: unknown) => ({ [CAT]: hazards, extraction_metadata: meta });
    expect(upgradeCategories(file(SYN_HAZARDS.filter((r) => r.kind !== 'ram')), 40, 'cyberpunk-red')).toEqual([CAT]);
    for (const [hazards, slug] of [[SYN_HAZARDS, 'cyberpunk-red'], [[], 'cyberpunk-red'], [SYN_HAZARDS.slice(0, 3), 'example-supplement']] as const) expect(upgradeCategories(file(hazards), 40, slug)).toEqual([]);
  });
});

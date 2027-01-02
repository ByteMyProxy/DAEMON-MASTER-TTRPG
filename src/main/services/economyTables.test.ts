// #616: Lifestyle and housing tables and the starting situation (Core PDF p.106, p.378-379). Invented names and prices only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { ECONOMY_GUARD_ERROR, GameDataExtractor, UPGRADE_VERSION } from './GameDataExtractor.js';
import { CORE_ECONOMY_ROW_COUNT, parseEconomyTables } from './economyTables.js';
import { NOMAD } from './__fixtures__/nomadTables.js';
import { applyFieldPatch } from './GameDataService.js';
import { chunkHasEvidence } from './extractorRules.js';
import { getDataDir } from '../utils/dataDir.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { SYN_ECONOMY, SYN_HUSTLE_SOLO } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { precedenceKey } from '../../shared/types/gamedata.js';
import { CYBERPUNK_ROLES } from '../../shared/types/character.js';

const sep = (n: number) => `|${'---|'.repeat(n)}`;
const LIFE = [
  '| Lifestyle | What it Entails | Monthly Cost |', sep(3),
  '| Rations | [EXAMPLE] One film. | 70eb |', '| Plain Canteen | [EXAMPLE] A bar. | 210eb |',
  '| Fine Canteen | [EXAMPLE] A show. | 440eb |', '| Bistro | [EXAMPLE] Hotels. | 1,310eb |',
];
const HOMES = [
  '| Real Estate | Cost to Rent (per month) | Cost to Buy |', sep(3),
  '| Doorway | N/A | N/A |', '| Doorway in a Van | N/A | N/A |', '| Bunk | 330eb | N/A |', '| Shed | 1,060eb | 9,100eb |',
  '| Loft | 1,400eb | 21,000eb |', '| Big Loft | 2,300eb | 33,000eb |', '| Firm Flat | [EXAMPLE] from a Corp | N/A |',
  '| Tower Flat | 7,100eb | 81,000eb |', '| Roof Suite | 14,000eb | 140,0000eb |',
  '| Firm House | [EXAMPLE] from a Corp | 190,000eb |', '| Firm Villa | [EXAMPLE] from a Corp | 480,000eb |',
];
const START = [
  "[EXAMPLE] Unless, if you aren't an Exec, you live in a rented Shed on a Rations Lifestyle. Pay 1,130eb next month.",
  '[EXAMPLE] But if you are an Exec, you have a Firm Flat and a Fine Canteen Lifestyle.',
];
const TEAM = [
  "[EXAMPLE] At Teamwork Rank 4, the Exec is given a suit.", "At Teamwork Rank 3, [EXAMPLE] one of the Firm Flats.",
  'At Teamwork Rank 6, [EXAMPLE] a Firm House.', 'At Teamwork Rank 7, [EXAMPLE] some insurance.', 'At Teamwork Rank 9, [EXAMPLE] a Firm Villa or a Roof Suite.',
];
const OPERATOR = [
  '## ▶ Operator RAnk 1', '',
  'Contacts : a baker. Reach : [EXAMPLE] Finds Cheap and Costly things on a piece-bypiece basis.', '', 'Haggle : If won, [EXAMPLE] 7% more or less than market price.', '', 'Grease : [EXAMPLE] 3% more or less than market price.',
  '## Operator RAnks 2 AnD 3', 'Reach : [EXAMPLE] Now and then you set up a Night Market. That Night Market has up to Luxury things. Haggle: 13% more thanks.',
  '## Operator RAnks 4 AnD 6', 'Reach : [EXAMPLE] Finds up to Premium things piece by piece. Haggle : [EXAMPLE] A free hat.',
  '## Operator Ranks', '## Page 9',
  '## Operator RAnk 7', 'Reach : [EXAMPLE] Finds up to Very Expensive things piece by piece. When you set up a Night Market, more.', '', '## Page 10', '', 'Haggle : [EXAMPLE] 31% more or less than market price.',
  '## Operator RAnks 8 AnD 9', 'Reach : [EXAMPLE] Finds up to Very Expensive things piece by piece.',
  '## Operator RAnk 10', 'Reach : [EXAMPLE] Finds up to Super Luxury things piece by piece.', '## Moto',
];
const GOODS = ['Lamps', 'Soups', 'Blades', 'Chrome', 'Hats', 'Tents'];
const TYPES = ['| Roll | Type of Goods Sold | Description |', sep(3), ...GOODS.map((g, i) => `| ${i + 1} | ${g} | [EXAMPLE] About ${g}. |`)];
/** 25 lines of four; the first is printed from 0 and its cells came out shifted. */
const SHELF = Array.from({ length: 25 }, (_, i) => `| ${4 * i + 1}-${4 * i + 4} | ${GOODS.map((g, k) => (k === 4 ? `${g} ${i}` : k === 5 ? `${g} of ${7 * i + 3}eb or less` : `${g} ${i} 35eb (Costly)`)).join(' | ')} |`);
SHELF[0] = '| 0-4 Tin 35eb | Lamp (Costly) Pea Soup 1,060eb (Very Expensive) | 75eb | Long Blade (Premium) | Chrome 35eb (Costly) | Hats 0 | Tents of exactly 90eb |';
const SHELVES = [`| Roll d100 | ${GOODS.join(' | ')} |`, sep(7), ...SHELF.slice(0, 5)];
const SHELVES2 = [`| Roll% | ${GOODS.join(' | ')} |`, sep(7), ...SHELF.slice(5)];
const NIGHT = [TYPES, SHELVES, SHELVES2];
/** #622: jobs, and a hustle table per Role under its heading, as oddly capitalised as the book's. */
const JOBS = ['| Job Type | Explanation &Example | Pay for Job (Per Person) |', sep(3), '| Easy Errand | [EXAMPLE] A dog. | 310eb |', '| Typical Errand | [EXAMPLE] Two dogs. | 620eb |', '| Dangerous Errand | [EXAMPLE] Ten dogs. | 1,430eb |'];
const HUSTLE_HEAD = '| Roll | What you did to make bank that week | Role Ability Rank 1 to 3 | Role Ability Rank 4 to 8 | Role Ability Rank 9 to 10 |';
const hustle = (role: string, line = (i: number) => `| ${i} | [EXAMPLE] ${role} ${i}. | ${i === 2 ? 0 : 10 * i}eb | ${10 * i + 5}eb | 1,0${i}0eb |`) => [`## ▶ ${role[0].toLowerCase()}${role.slice(1, -1)}${role.at(-1)!.toUpperCase()} hustle`, '', HUSTLE_HEAD, sep(5), ...[1, 2, 3, 4, 5, 6].map(line)];
const HUSTLES = CYBERPUNK_ROLES.map((r) => hustle(r));
const md = (...parts: string[][]) => parts.map((t) => t.join('\n')).join('\n\n');
const swap = (t: string[], i: number, line: string) => t.map((l, k) => (k === i ? line : l));
/** #623: the services list, and the sentence that prices a hospital bed. */
const SERVICES = [
  '| Service / Entertainment | Cost |', sep(2), '| Rickshaw | 25eb (Costly) |', '| Guide, Per Hour | 1,130eb (Very Expensive) |',
  '| Hospital Treatment (DV12) | 60eb (Costly) |', '| Hospital Treatment (DV16+) | 240eb (Premium) |',
  ...Array.from({ length: 29 }, (_, i) => `| Show ${'ab'.repeat(i + 1)} | ${i + 1}eb (Cheap) |`),
];
const BED = '[EXAMPLE] Stay if you like, beds are 95eb (Premium) a night. Bring a book.';
const QUALITY = ['| Standard Quality Weapon Cost | Poor Quality Weapon Cost | Excellent Quality Weapon Cost |', '|---|---|---|',
  '| 35eb (Costly) | 15eb (Everyday) | 95eb (Premium) |', '| 95eb (Premium) | 35eb (Costly) | 1,060eb (Very Expensive) |', '| 1,060eb (Very Expensive) | 95eb (Premium) | 7,000eb (Luxury) |'];
const kinds = (text: string) => parseEconomyTables(text).map((r) => r.kind);

describe('parseEconomyTables', () => {
  it('reads what the Operator ranks give, all ten or none (#619)', () => {
    const at = (lines: string[]) => parseEconomyTables(lines.join('\n')).map((r) => r.kind === 'operator' && [r.from, r.to, r.reach, r.night_market, r.haggle_percent]);
    expect(at(OPERATOR)).toEqual([
      [1, 1, 'costly', undefined, 7], [2, 3, undefined, true, undefined], [4, 6, 'premium', undefined, undefined],
      [7, 7, 'very_expensive', true, 31], [8, 9, 'very_expensive', undefined, undefined], [10, 10, 'super_luxury', undefined, undefined],
    ]);
    const without = (from: string, to: string) => at(OPERATOR.map((l) => l.replace(from, to)));
    expect(at(OPERATOR.filter((l) => !l.includes('RAnk 7')))).toEqual([]);
    expect(without('up to Premium things', 'nice things')).toEqual([]);
    expect(without('Reach :', 'Range :')).toEqual([]);
    expect(without('Very Expensive things piece by piece. When', 'Very Expensive things piece. When')).toEqual([]);
  });

  it('reads both tables and both starts, which stand before them', () => {
    const rows = parseEconomyTables(md([START.join('\n\n')], TEAM, OPERATOR, HOMES, LIFE, ...NIGHT, JOBS, ...HUSTLES, [BED], SERVICES, QUALITY, NOMAD));
    expect(rows).toHaveLength(CORE_ECONOMY_ROW_COUNT);
    expect(rows.every(CATALOG_VALIDATORS.economy)).toBe(true);
    expect(rows[3]).toEqual({ name: 'Bistro', kind: 'lifestyle', description: '[EXAMPLE] Hotels.', cost: 1310 });
    expect(rows.slice(4, 15).map((r) => r.kind === 'housing' && [r.name, r.rent, r.price, r.corporate])).toEqual([
      ['Doorway', null, null, undefined], ['Doorway in a Van', null, null, undefined], ['Bunk', 330, null, undefined], ['Shed', 1060, 9100, undefined],
      ['Loft', 1400, 21_000, undefined], ['Big Loft', 2300, 33_000, undefined], ['Firm Flat', null, null, true], ['Tower Flat', 7100, 81_000, undefined],
      ['Roof Suite', 14_000, undefined, undefined], ['Firm House', null, 190_000, true], ['Firm Villa', null, 480_000, true],
    ]);
    expect(rows.slice(17, 20).map((r) => r.kind === 'corporate-home' && [r.rank, r.homes])).toEqual([[3, ['Firm Flat']], [6, ['Firm House']], [9, ['Firm Villa', 'Roof Suite']]]);
    expect(rows.slice(15, 17).map((r) => r.kind === 'start' && [r.who, r.housing, r.lifestyle])).toEqual([['everyone', 'Shed', 'Rations'], ['exec', 'Firm Flat', 'Fine Canteen']]);
  });

  it('reads the Night Market tables and puts a shifted line together again (#620)', () => {
    const rows = parseEconomyTables(md(...NIGHT));
    expect(rows.map((r) => r.kind)).toEqual([...Array(6).fill('market-type'), ...Array(6).fill('market-stock')]);
    expect(rows[1]).toEqual({ name: 'Soups', kind: 'market-type', roll: 2, description: '[EXAMPLE] About Soups.' });
    const stock = rows.flatMap((r) => (r.kind === 'market-stock' ? [r] : []));
    expect(stock.map((r) => [r.goods, r.entries.length, r.entries[0]])).toEqual([
      ['Lamps', 25, { from: 1, to: 4, text: 'Tin Lamp 35eb (Costly)' }], ['Soups', 25, { from: 1, to: 4, text: 'Pea Soup 1,060eb (Very Expensive)' }],
      ['Blades', 25, { from: 1, to: 4, text: 'Long Blade 75eb (Premium)' }], ['Chrome', 25, { from: 1, to: 4, text: 'Chrome 35eb (Costly)' }],
      ['Hats', 25, { from: 1, to: 4, text: 'Hats 0' }], ['Tents', 25, { from: 1, to: 4, text: 'Tents of exactly 90eb' }],
    ]);
    expect(stock[5].entries[24]).toEqual({ from: 97, to: 100, text: 'Tents of 171eb or less' });
  });

  it('reads what jobs pay and the hustle table of every Role (#622)', () => {
    const rows = parseEconomyTables(md(JOBS, ...HUSTLES));
    expect(rows.slice(0, 3).map((r) => r.kind === 'job-pay' && [r.name, r.danger, r.pay])).toEqual([['Easy Errand', 'easy', 310], ['Typical Errand', 'typical', 620], ['Dangerous Errand', 'dangerous', 1430]]);
    expect(rows.slice(3).map((r) => r.kind === 'hustle' && r.role)).toEqual([...CYBERPUNK_ROLES]);
    expect(rows[3]).toMatchObject({ name: 'Hustle (Solo)', bands: [{ from: 1, to: 3 }, { from: 4, to: 8 }, { from: 9, to: 10 }] });
    expect(rows[3].kind === 'hustle' && rows[3].results[1]).toEqual({ text: '[EXAMPLE] Solo 2.', pay: [0, 25, 1020] });
  });

  it.each([
    ['two jobs', swap(JOBS, 4, '')], ['a danger nobody knows', swap(JOBS, 4, '| Odd Errand | [EXAMPLE] | 9eb |')], ['a danger twice', swap(JOBS, 4, JOBS[3])],
    ['a job without a pay', swap(JOBS, 4, '| Dangerous Errand | [EXAMPLE] | lots |')],
  ])('%s: no job pay (#622)', (_what, table) => {
    expect(kinds(md(table, HUSTLES[0]))).toEqual(['hustle']);
  });

  it('reads the services list and the price of a bed (#623)', () => {
    const rows = [
      { name: 'Rickshaw', kind: 'service', cost: 25 }, { name: 'Guide, Per Hour', kind: 'service', cost: 1130, per: 'hour' },
      { name: 'Hospital Treatment (DV12)', kind: 'service', cost: 60, treatment_dv: 12 }, { name: 'Hospital Treatment (DV16+)', kind: 'service', cost: 240, treatment_dv: 16 },
    ];
    const table = SERVICES.slice(0, 6);
    expect(parseEconomyTables(md([BED], table))).toEqual([...rows, { name: 'Hospital Bed, Per Night', kind: 'service', cost: 95, per: 'night', bed: true }]);
    expect(parseEconomyTables(md(table))).toEqual(rows);
  });

  it.each([
    ['a price without a category', '| Rickshaw | 25eb |'], ['a category nobody knows', '| Rickshaw | 25eb (Steep) |'], ['no price', '| Rickshaw | (Costly) |'], ['a service twice', SERVICES[3]], ['a free one', '| Rickshaw | 0eb (Cheap) |'],
  ])('%s: no services list (#623)', (_what, line) => { expect(kinds(md([BED], swap(SERVICES, 2, line)))).toEqual([]); });

  it('reads what weapons cost in another quality, the first whole copy (#607)', () => {
    expect(parseEconomyTables(md(QUALITY.slice(0, 4), QUALITY, QUALITY))).toEqual([
      { name: 'Weapon quality at 35eb', kind: 'weapon-quality', cost: 35, poor: 15, excellent: 95 },
      { name: 'Weapon quality at 95eb', kind: 'weapon-quality', cost: 95, poor: 35, excellent: 1060 },
      { name: 'Weapon quality at 1060eb', kind: 'weapon-quality', cost: 1060, poor: 95, excellent: 7000 },
    ]);
  });

  it.each([
    ['a price without a category', '| 35eb | 15eb (Everyday) | 95eb (Premium) |'], ['a category nobody knows', '| 35eb (Steep) | 15eb (Everyday) | 95eb (Premium) |'],
    ['a Poor one that costs more', '| 35eb (Costly) | 45eb (Costly) | 95eb (Premium) |'], ['a cheaper Excellent one', '| 35eb (Costly) | 15eb (Everyday) | 35eb (Costly) |'],
    ['a standard price twice', QUALITY[3]], ['a cell too few', '| 35eb (Costly) | 15eb (Everyday) |'], ['a cell too many', `${QUALITY[2]} 9eb (Cheap) |`],
  ])('%s: no prices of weapon quality (#607)', (_what, line) => { expect(kinds(md(swap(QUALITY, 2, line)))).toEqual([]); });
  it('a table with more rows is another table (#607)', () => { expect(kinds(md([...QUALITY, '| 7,000eb (Luxury) | 1,060eb (Very Expensive) | 20,000eb (Super Luxury) |']))).toEqual([]); });

  it("takes a service's price only (#623)", () => {
    const ride = SYN_ECONOMY.find((r) => r.kind === 'service')!;
    expect(CATALOG_VALIDATORS.economy(ride)).toBe(true);
    for (const bad of [{ cost: 0 }, { per: 'year' }, { treatment_dv: 31 }, { bed: false }, { bed: true, treatment_dv: 10 }, { pay: 5 }]) expect(CATALOG_VALIDATORS.economy({ ...ride, ...bad })).toBe(false);
  });

  it('a hustle table with an unclear cell, a gap or without its heading is left out, the others stay (#622)', () => {
    const at = (table: string[]) => parseEconomyTables(md(table, hustle('Media'))).map((r) => r.kind === 'hustle' && r.role);
    const solo = hustle('Solo');
    for (const bad of [
      swap(solo, 6, '| 3 | [EXAMPLE] | some | 5eb | 6eb |'), swap(solo, 6, solo[5]), swap(solo, 6, '| 3 | [EXAMPLE] | 5eb | 6eb |'), solo.slice(0, 9),
      swap(solo, 2, HUSTLE_HEAD.replace('4 to 8', '5 to 8')), swap(solo, 2, HUSTLE_HEAD.replace('9 to 10', '9 to 9')), swap(solo, 0, '## The Hustle'), swap(solo, 0, 'Solo hustle'),
    ]) expect(at(bad)).toEqual(['Media']);
    expect(at([solo[0], '', '## Page 7', ...solo.slice(1)])).toEqual(['Solo', 'Media']);
  });

  it('reads the first whole copy of the Night Market tables, and no book can make it collect without end (#620)', () => {
    expect(parseEconomyTables(md(...NIGHT, SHELVES, SHELVES2))).toEqual(parseEconomyTables(md(...NIGHT)));
    const endless = [SHELVES[0], SHELVES[1], ...Array(20).fill(SHELVES[2])];
    const started = performance.now();
    expect(kinds(md(TYPES, ...Array(4000).fill(endless)))).toEqual(Array(6).fill('market-type'));
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it.each([
    ['a gap', [TYPES, SHELVES, SHELVES2.toSpliced(4, 1)]], ['a missing half', [TYPES, SHELVES]], ['other goods', [TYPES, SHELVES, SHELVES2.with(0, SHELVES2[0].replace('Hats', 'Caps'))]],
    ['a line nobody can put together', [TYPES, SHELVES.with(2, SHELVES[2].replace('(Premium)', '')), SHELVES2]],
  ])('Night Market with %s: the goods stay, the shelves are left out', (_what, tables) => {
    expect(kinds(md(...tables))).toEqual(Array(6).fill('market-type'));
  });

  it('Night Market goods that are not the six of the d6 give nothing', () => {
    expect(kinds(md(TYPES.slice(0, 7), SHELVES, SHELVES2))).toEqual([]);
    expect(kinds(md(TYPES.with(3, '| 5 | Soups | [EXAMPLE] |'), SHELVES, SHELVES2))).toEqual([]);
  });

  it.each([
    ['a missing tier', LIFE.slice(0, 5)],
    ['a tier without a price', swap(LIFE, 3, '| Plain Canteen | [EXAMPLE] A bar. | cheap |')],
    ['a tier twice', swap(LIFE, 3, LIFE[2])],
    ['another header', swap(LIFE, 0, '| Lifestyle | What it is | Monthly Cost |')],
    ['a cell too many', swap(LIFE, 3, '| a | b | 1eb | c |')],
  ])('%s: the Lifestyle table gives nothing, the housing stays', (_what, table) => {
    expect(kinds(md(table, HOMES))).toEqual(Array(11).fill('housing'));
  });

  it.each([['an unclear rent', '| Bunk | some | N/A |'], ['an unclear price', '| Bunk | 330eb | ask |']])('%s: no housing', (_what, line) => {
    expect(kinds(md(swap(HOMES, 4, line), LIFE))).toEqual(Array(4).fill('lifestyle'));
  });

  it('a start that names two homes, none, or a home without its table is left out', () => {
    const at = (line: string) => parseEconomyTables(md([line], HOMES, LIFE)).filter((r) => r.kind === 'start');
    expect(at("if you aren't an Exec: a Shed or a Bunk, Rations")).toEqual([]);
    expect(at("if you aren't an Exec: Rations")).toEqual([]);
    expect(at("if you aren't an Exec: a Big Loft, Rations")).toMatchObject([{ housing: 'Big Loft' }]);
    expect(kinds(md(START, LIFE))).toEqual(Array(4).fill('lifestyle'));
  });

  it('a corporate home may be named without "Corporate" and in the plural; one the table does not know gives no row', () => {
    const homes = HOMES.map((l) => l.replace('Firm House', 'Corporate Hill House').replace('Firm Flat', 'Corporate Den').replace('Big Loft', 'Upper Den'));
    const at = (line: string) => parseEconomyTables(md([line], homes)).flatMap((r) => (r.kind === 'corporate-home' ? [r.homes] : []));
    expect(at('At Teamwork Rank 6, a Hill House.')).toEqual([['Corporate Hill House']]);
    expect(at("At Teamwork Rank 2, one of the Corporate Dens.")).toEqual([['Corporate Den']]);
    expect(at('At Teamwork Rank 2, an Upper Den.')).toEqual([['Upper Den']]);
    expect(at('At Teamwork Rank 6, a palace.')).toEqual([]);
    expect(at('At Teamwork Rank 11, a Hill House.')).toEqual([]);
    expect(at('Later, At Teamwork Rank 6, a Hill House.')).toEqual([]);
  });

  it('hostile text stays fast', () => {
    const start = Date.now();
    parseEconomyTables(`${md(LIFE, HOMES)}\n${`if you aren't an Exec ${'Shed Bunk '.repeat(180)}\n`.repeat(2000)}${`${LIFE[0]}\n${sep(3)}\n${`| a | b | ${'1,'.repeat(500)} |\n`.repeat(4)}\n`.repeat(300)}`);
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe('economy guard', () => {
  it("takes one kind's fields only, within bounds", () => {
    const ok = CATALOG_VALIDATORS.economy;
    expect(SYN_ECONOMY.every(ok)).toBe(true);
    const life = SYN_ECONOMY[0]; const home = SYN_ECONOMY[5]; const start = SYN_ECONOMY[9];
    for (const bad of [
      { ...life, cost: 0 }, { ...life, cost: 1.5 }, { ...life, description: '' }, { ...life, rent: 5 }, { ...life, kind: 'constructor' },
      { ...home, rent: undefined }, { ...home, rent: -1 }, { ...home, price: '5' }, { ...home, corporate: true }, { ...home, corporate: false },
      { ...start, who: 'nobody' }, { ...start, housing: '' }, { ...start, name: '__proto__' }, { ...SYN_ECONOMY[11], rank: 0 }, { ...SYN_ECONOMY[11], homes: [] }, { ...SYN_ECONOMY[11], homes: ['a', 'b', 'c', 'd'] }, { ...SYN_ECONOMY[11], homes: 'a' },
      null, [],
    ]) expect(ok(bad)).toBe(false);
    const type = SYN_ECONOMY.find((r) => r.kind === 'market-type')!; const stock = SYN_ECONOMY.find((r) => r.kind === 'market-stock')!;
    const all = { from: 1, to: 100, text: 'x' };
    expect(ok({ ...stock, entries: [all] })).toBe(true);
    for (const bad of [{ ...type, roll: 7 }, { ...type, description: undefined }, { ...stock, goods: '' }, ...[[], [{ ...all, from: 2 }], [{ ...all, to: 99 }], [{ ...all, x: 1 }], [{ ...all, text: '' }], [all, all], 'x'].map((entries) => ({ ...stock, entries }))]) expect(ok(bad)).toBe(false);
  });

  it("takes a job's pay and a whole hustle table only (#622)", () => {
    const ok = CATALOG_VALIDATORS.economy;
    const job = SYN_ECONOMY.find((r) => r.kind === 'job-pay')!;
    for (const bad of [{ ...job, pay: 0 }, { ...job, danger: 'lethal' }, { ...job, cost: 5 }]) expect(ok(bad)).toBe(false);
    const h = SYN_HUSTLE_SOLO;
    expect(ok(h)).toBe(true);
    for (const bad of [
      { ...h, role: 'Baker' }, { ...h, bands: h.bands.slice(1) }, { ...h, bands: h.bands.slice(0, 2) }, { ...h, bands: 'x' }, { ...h, results: h.results.slice(1) },
      { ...h, results: h.results.map((r) => ({ ...r, pay: r.pay.slice(1) })) }, { ...h, results: h.results.map((r) => ({ ...r, pay: r.pay.map(() => -1) })) }, { ...h, results: h.results.map((r) => ({ ...r, text: '' })) },
    ]) expect(ok(bad)).toBe(false);
  });

  it('a correction can add a price that is not there, as a number', () => {
    const loft = SYN_ECONOMY[6] as unknown as Record<string, unknown>;
    const fixed = applyFieldPatch(loft, 'price', '61000');
    expect([fixed.price, CATALOG_VALIDATORS.economy(fixed)]).toEqual([61_000, true]);
    expect(CATALOG_VALIDATORS.economy(applyFieldPatch(loft, 'price', 'a lot'))).toBe(false);
  });

  it('the first source of a row wins', () => {
    expect(precedenceKey('economy', SYN_ECONOMY[0])).toBe(precedenceKey('economy', { ...SYN_ECONOMY[0], cost: 1 }));
    expect(precedenceKey('economy', SYN_ECONOMY[9])).toBe(precedenceKey('economy', { ...SYN_ECONOMY[9], name: 'other' }));
    expect(new Set(SYN_ECONOMY.map((r) => precedenceKey('economy', r))).size).toBe(SYN_ECONOMY.length);
  });
});

describe('economy extraction', () => {
  const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
  const complete = vi.fn(async () => ({ text: '[]', provider: 'cli' }));
  const extractor = () => {
    const stmt = { run: vi.fn(() => ({ changes: 1 })), get: vi.fn(() => undefined), all: vi.fn(() => []) };
    return new GameDataExtractor({ getDatabase: () => ({ prepare: () => stmt }) } as never, { complete, parseJSON: (t: string) => JSON.parse(t) } as never);
  };
  async function extract(slug: string, text: string): Promise<Record<string, any>> {
    const staging = `${EXPANSIONS}/staging/${slug}.md`;
    const output = `${EXPANSIONS}/${slug}.json`;
    await fs.mkdir(path.dirname(staging), { recursive: true });
    await fs.writeFile(staging, text, 'utf-8');
    await extractor().extract('12345678-1234-4234-8234-123456789012', staging, ['economy']);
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

  it('no LLM call; the Core without a whole set is suspicious with fixed public texts, another book is not', async () => {
    for (const table of [LIFE, HOMES]) expect(chunkHasEvidence('economy', table[0])).toBe(true);
    expect(chunkHasEvidence('economy', '| Lifestyle | Notes |')).toBe(false);
    const out = await extract('cyberpunk-red', md(START, TEAM, OPERATOR, LIFE, HOMES, ...NIGHT, JOBS, ...HUSTLES, [BED], SERVICES, QUALITY, NOMAD));
    expect(out.economy).toHaveLength(CORE_ECONOMY_ROW_COUNT);
    expect(out.extraction_metadata.economy).toMatchObject({ status: 'success', count: CORE_ECONOMY_ROW_COUNT });
    const part = await extract('cyberpunk-red', md(LIFE));
    const shown = (projectStatusMetadata(part.extraction_metadata) as Record<string, any>).economy;
    expect(shown).toMatchObject({ status: 'suspicious', count: 4 });
    expect([shown.suspicious_reason, shown.incomplete_reason]).toEqual([part.extraction_metadata.economy.suspicious_reason, part.extraction_metadata.economy.incomplete_reason]);
    expect((await extract('example-supplement', '# Empty')).extraction_metadata.economy).toMatchObject({ status: 'success', count: 0 });
    expect(complete).not.toHaveBeenCalled();
  });

  it('an admin row the guard refuses gets a fixed text', () => {
    const v = extractor();
    for (const row of SYN_ECONOMY) expect(v.validateItem('economy', row)).toEqual({ valid: true, errors: [] });
    expect(v.validateItem('economy', { ...SYN_ECONOMY[0], rent: 5 }).errors).toEqual([ECONOMY_GUARD_ERROR]);
  });

  it('UPGRADE_VERSION 23 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBeGreaterThanOrEqual(23);
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'net-architecture': {}, 'item-repair': {}, 'medical-services': {}, 'range-table': {}, 'special-moves': {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, 'role-abilities': {}, upgrade_version: 22 };
    expect(upgradeCategories({ extraction_metadata: meta }, 23, 'cyberpunk-red')).toEqual(['economy']);
    expect(upgradeCategories({ extraction_metadata: meta }, 23, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, economy: {} } }, 23, 'cyberpunk-red')).toEqual([]);
    const entry = { ...meta, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, 'role-abilities': {}, upgrade_version: 23 };
    expect(upgradeCategories({ economy: SYN_ECONOMY.slice(0, 11), extraction_metadata: entry }, 24, 'cyberpunk-red')).toEqual(['economy']); // #617
    expect(upgradeCategories({ economy: SYN_ECONOMY, extraction_metadata: entry }, 24, 'cyberpunk-red')).toEqual([]);
    for (const kind of ['operator', 'market-stock', 'job-pay', 'hustle', 'service', 'weapon-quality']) { // #619, #620, #622, #623, #607
      expect(upgradeCategories({ economy: SYN_ECONOMY.filter((r) => r.kind !== kind), extraction_metadata: { ...entry, upgrade_version: 24 } }, 36, 'cyberpunk-red')).toEqual(['economy']);
    }
  });
});

// #573: the NET Architecture tables (Core PDF p.211-212), #582: the Defense tables (p.214-217, p.374-376), #585: the price tables (p.218-219, p.373-374). Invented numbers and texts only, never the book's.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { GameDataExtractor, NET_ARCHITECTURE_GUARD_ERROR, UPGRADE_VERSION } from './GameDataExtractor.js';
import { parseNetArchitectureTables } from './netTables.js';
import { chunkHasEvidence } from './extractorRules.js';
import { getDataDir } from '../utils/dataDir.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { SYN_DEFENSES, SYN_NET_ARCHITECTURE } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { catalogItemKey, precedenceKey } from '../../shared/types/gamedata.js';

const CAT = 'net-architecture';
const DIFF = [
  '|   | Basic Difficulty | Standard Difficulty | Uncommon Difficulty | Advanced Difficulty |',
  '|---|---|---|---|---|',
  '| [EXAMPLE] Control Node DV | DV5 | DV9 | DV13 | DV17 |',
  '| [EXAMPLE] fighting chance | 1 | 3 | 5 | 7 |',
  '| [EXAMPLE] die before | N/A | 1 or less | 2 or less | 3 or less |',
];
const LOBBY = ['|   Roll | Lobby Floor |', '|---|---|', ...[1, 2, 3, 4, 5, 6].map((n) => `| ${n} | [EXAMPLE] Lobby ${n} |`)];
const BODY = [
  '| Roll (3d6) | Basic Floor | Standard Floor | Uncommon Floor | Advanced Floor |', '|---|---|---|---|---|',
  ...Array.from({ length: 16 }, (_, i) => `| ${i + 3} | b${i + 3} | s${i + 3} | u${i + 3} | a${i + 3} |`),
];
const HEAD = ['| Type | Description | Default Trigger | Data |', '|---|---|---|---|'];
const row = (name: string, description = 'An invented thing.', trigger = 'Somebody comes in', data = '9HP') => `| ${name} | ${description} | ${trigger} | ${data} |`;
const list = (kind: string, n: number) => Array.from({ length: n }, (_, i) => row(`[EXAMPLE] ${kind} ${i + 1}`));
/** As many invented Defenses as the Core Rulebook has. */
const DEFENSES = (['Active', 'Emplaced', 'Environmental'] as const)
  .map((kind, i) => `## ${kind} Defenses\n\n${[...HEAD, ...list(kind, [5, 3, 10][i])].join('\n')}`).join('\n\n');
const md = (...tables: string[][]) => tables.map((t) => `## [EXAMPLE] heading\n\n${t.join('\n')}`).join('\n\n');
const BANDS = [
  '| Number of Floors | Maximum Control Nodes | Portable? | Cost per Floor |', '|---|---|---|---|',
  '| 2 to 4 | 1 | Yes | 70eb (Cheap) |', '| 5 to 9 | 2 | No | 1,250eb (V. Expensive) |', '| 10 to 12 | N/A | No | 30,000eb (Luxury) |',
];
const FEATURES = ['| Netrunner DV to Beat Feature | Cost |', '|---|---|', '| DV5 | 20eb (Cheap) |', '| DV9 | 40eb |', '| DV13 | 1,060eb (Costly) |', '| DV17 | 2,000eb |'];
const COUNTERS = ['| DV to Counter with Electronics/Security Tech | Price |', '|---|---|', '| DV7 | 110eb (Cheap) |', '| DV11 | 220eb |', '| DV15 | 330eb |', '| DV19 | 440eb |'];
const kinds = (text: string) => [...new Set(parseNetArchitectureTables(text).map((r) => r.kind))];
const swap = (t: string[], i: number, line: string) => t.map((l, n) => (n === i ? line : l));

describe('parseNetArchitectureTables', () => {
  it('reads the difficulty, Lobby and Body tables', () => {
    const rows = parseNetArchitectureTables(md(LOBBY, BODY, DIFF));
    expect(rows).toHaveLength(74);
    expect(rows.slice(0, 2)).toEqual([
      { name: 'Basic NET Architecture', kind: 'difficulty', rating: 'basic', dv: 5, rank: 1 },
      { name: 'Standard NET Architecture', kind: 'difficulty', rating: 'standard', dv: 9, rank: 3, risky_rank: 1 },
    ]);
    expect(rows[4]).toEqual({ name: 'Lobby floor, roll 1', kind: 'lobby', roll: 1, text: '[EXAMPLE] Lobby 1' });
    expect(rows.at(-1)).toEqual({ name: 'Advanced floor, roll 18', kind: 'body', rating: 'advanced', roll: 18, text: 'a18' });
    expect(new Set(rows.map((r) => catalogItemKey(CAT, r))).size).toBe(74);
    expect(new Set(rows.map((r) => precedenceKey(CAT, r))).size).toBe(74);
    expect(rows.every(CATALOG_VALIDATORS[CAT])).toBe(true);
  });

  it('takes the ratings by their column header, and the first complete table of a kind', () => {
    const swapped = DIFF.map((l, i) => (i === 0 ? l.replace('Basic', 'x').replace('Advanced', 'Basic').replace('x', 'Advanced') : l));
    expect(parseNetArchitectureTables(md(swapped))[0]).toMatchObject({ rating: 'advanced', dv: 5 });
    expect(parseNetArchitectureTables(md(LOBBY.slice(0, 7), LOBBY, swap(LOBBY, 2, '| 1 | other |')))[0]).toMatchObject({ text: '[EXAMPLE] Lobby 1' });
  });

  it.each<[string, string[]]>([
    ['no DV row', DIFF.filter((_, i) => i !== 2)],
    ['a DV without its letters', swap(DIFF, 2, DIFF[2].replace('DV9', '9'))],
    ['an empty DV cell', swap(DIFF, 2, DIFF[2].replace('DV9', ''))],
    ['a DV out of range', swap(DIFF, 2, DIFF[2].replace('DV9', 'DV99'))],
    ['a rank that is no number', swap(DIFF, 3, DIFF[3].replace('| 3 |', '| some |'))],
    ['a risk cell of another form', swap(DIFF, 4, DIFF[4].replace('1 or less', 'at most 1'))],
    ['a rating twice', swap(DIFF, 0, DIFF[0].replace('Basic', 'Standard'))],
    ['a missing column', DIFF.map((l) => l.split('|').filter((_, i) => i !== 3).join('|'))],
    ['a Lobby roll missing', LOBBY.slice(0, 7)],
    ['Lobby rolls out of order', swap(LOBBY, 3, '| 3 | x |')],
    ['an empty Lobby cell', swap(LOBBY, 3, '| 2 |  |')],
    ['another two-column roll table', swap(LOBBY, 0, '| Roll | Result |')],
    ['a Body roll missing', BODY.filter((_, i) => i !== 9)],
    ['a short Body row', swap(BODY, 9, '| 10 | b | s | u |')],
    ['an over-long Body cell', swap(BODY, 9, `| 10 | ${'b'.repeat(101)} | s | u | a |`)],
    ['no separator row', BODY.filter((_, i) => i !== 1)],
    ['an over-long line', swap(BODY, 9, `${BODY[9]}${' '.repeat(3000)}|`)],
  ])('leaves out a table with %s', (_label, table) => {
    expect(kinds(md(table))).toEqual([]);
  });

  it('stays fast on hostile input', () => {
    const t0 = Date.now();
    parseNetArchitectureTables(`## Active Defenses\n${`${HEAD[0]}\n|---|---|---|---|\n${`|${' '.repeat(16_000)}|\n`.repeat(20)}\n`.repeat(40)}`);
    parseNetArchitectureTables(`${`# ${' '.repeat(190)}active defenses x\n`.repeat(20_000)}`);
    parseNetArchitectureTables('| '.repeat(200_000) + '\n' + '|---|\n'.repeat(100_000) + `|${' '.repeat(1900)}x\n`.repeat(2000));
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('Defense tables (#582)', () => {
  const names = (text: string) => parseNetArchitectureTables(text).map((r) => `${r.kind}: ${r.name}`);

  it('takes the kind from the heading, over a page break too, and the first copy of a row', () => {
    const text = [
      '## Emplaced Defenses', '', ...HEAD, row('[EXAMPLE] Gun', 'First • text', 'Steps in', '9HP • Combat Number 3'), '',
      '## Page 7', '', ...HEAD, row('[EXAMPLE] Saw'), row('[EXAMPLE] gun', 'Second text'), '',
      '## Environmental Defenses', '', ...HEAD, row('[EXAMPLE] Floor', 'x', ''),
    ].join('\n');
    expect(parseNetArchitectureTables(text)).toEqual([
      { name: '[EXAMPLE] Gun', kind: 'emplaced', description: 'First • text', trigger: 'Steps in', data: '9HP • Combat Number 3' },
      { name: '[EXAMPLE] Saw', kind: 'emplaced', description: 'An invented thing.', trigger: 'Somebody comes in', data: '9HP' },
      { name: '[EXAMPLE] Floor', kind: 'environmental', description: 'x', data: '9HP' },
    ]);
  });

  it('reads cells the converter padded', () => {
    const wide = (l: string) => l.split('|').map((c) => c.padEnd(1500)).join('|').trim();
    expect(names(['## Active Defenses', wide(HEAD[0]), HEAD[1], wide(row('[EXAMPLE] Bot'))].join('\n'))).toEqual(['active: [EXAMPLE] Bot']);
  });

  it.each<[string, string[]]>([
    ['no heading that names a kind', ['## Defenses', ...HEAD, row('[EXAMPLE] Bot')]],
    ['another header', ['## Active Defenses', HEAD[0].replace('Data', 'Cost'), HEAD[1], row('[EXAMPLE] Bot')]],
    ['a short row', ['## Active Defenses', ...HEAD, '| [EXAMPLE] Bot | x | y |']],
    ['no data', ['## Active Defenses', ...HEAD, row('[EXAMPLE] Bot', 'x', 'y', '')]],
    ['an over-long description', ['## Active Defenses', ...HEAD, row('[EXAMPLE] Bot', 'x'.repeat(2001))]],
    ['too many rows', ['## Active Defenses', ...HEAD, ...list('Bot', 50)]],
  ])('leaves out %s', (_label, lines) => expect(names(lines.join('\n'))).toEqual([]));

  it('one name is one row, whatever its kind', () => {
    const [a, b] = ['active', 'emplaced'].map((kind) => precedenceKey(CAT, { name: '[EXAMPLE] Bot', kind }));
    expect(a).toBe(b);
    expect(a).not.toBe(precedenceKey(CAT, { name: '[EXAMPLE] Saw', kind: 'active' }));
  });
});

describe('price tables (#585)', () => {
  const FLOORS = [
    { name: 'NET Architecture of 2 to 4 floors, price per floor', kind: 'price-floors', min_floors: 2, max_floors: 4, portable: true, cost: 70, max_control_nodes: 1 },
    { name: 'NET Architecture of 5 to 9 floors, price per floor', kind: 'price-floors', min_floors: 5, max_floors: 9, portable: false, cost: 1250, max_control_nodes: 2 },
    { name: 'NET Architecture of 10 to 12 floors, price per floor', kind: 'price-floors', min_floors: 10, max_floors: 12, portable: false, cost: 30000 },
  ];
  const costs = (text: string) => parseNetArchitectureTables(text).map((r) => ('cost' in r ? [r.kind, 'dv' in r ? r.dv : r.min_floors, r.cost] : []));

  it('reads all three, each row unique', () => {
    const rows = parseNetArchitectureTables(md(COUNTERS, FEATURES, BANDS));
    expect(rows.slice(0, 3)).toEqual(FLOORS);
    expect(costs(md(COUNTERS, FEATURES))).toEqual([
      ['price-feature', 5, 20], ['price-feature', 9, 40], ['price-feature', 13, 1060], ['price-feature', 17, 2000],
      ['price-defense', 7, 110], ['price-defense', 11, 220], ['price-defense', 15, 330], ['price-defense', 19, 440],
    ]);
    expect(rows.every(CATALOG_VALIDATORS[CAT])).toBe(true);
    expect(new Set(rows.map((r) => catalogItemKey(CAT, r))).size).toBe(11);
    expect(new Set(rows.map((r) => precedenceKey(CAT, r))).size).toBe(11);
    expect(kinds(md(swap(COUNTERS, 0, COUNTERS[0].replace('Price', 'Cost'))))).toEqual(['price-defense']);
  });

  it('cells the converter shifted or merged are read by what they say', () => {
    const shifted = [...BANDS.slice(0, 2), '| 1 | Yes | | 2 to 4 70eb (Cheap) |', '| 2 | | No | 5 to 9 1,250eb (V. Expensive) |', '| N/A | | No | 10 to 12 30,000eb |'];
    expect(parseNetArchitectureTables(md(shifted))).toEqual(FLOORS);
    expect(costs(md(swap(FEATURES, 4, '| 1,060eb (Costly) | DV13 |')))).toEqual(costs(md(FEATURES)));
  });

  it('a table with a row that is not clear is left out and its other copy is read', () => {
    const split = swap(BANDS, 3, '| to 9 | 2 | No | 5 1,250eb |');
    expect(parseNetArchitectureTables(md(split))).toEqual([]);
    expect(parseNetArchitectureTables(md(split, BANDS))).toEqual(FLOORS);
  });

  it.each<[string, string[]]>([
    ['a gap between bands', BANDS.filter((_, i) => i !== 3)], ['a band the wrong way round', swap(BANDS, 2, '| 4 to 2 | 1 | Yes | 70eb |')],
    ['no maximum', swap(BANDS, 2, '| 2 to 4 | | Yes | 70eb |')], ['two maximums', swap(BANDS, 2, '| 2 to 4 | 1 2 | Yes | 70eb |')],
    ['nothing about carrying it', swap(BANDS, 2, '| 2 to 4 | 1 | maybe | 70eb |')], ['no price', swap(BANDS, 2, '| 2 to 4 | 1 | Yes | 70 |')],
    ['a stray cell', swap(BANDS, 2, '| 2 to 4 | 1 | Yes | sale | 70eb |')],
    ['two prices', swap(BANDS, 2, '| 2 to 4 | 1 | Yes | 70eb 80eb |')], ['a price of nothing', swap(BANDS, 2, '| 2 to 4 | 1 | Yes | 0eb |')],
    ['a price over the cap', swap(FEATURES, 5, '| DV17 | 1,000,001eb |')], ['a misprinted price', swap(FEATURES, 5, '| DV17 | 1,00eb |')],
    ['a DV twice', swap(FEATURES, 3, '| DV5 | 40eb |')], ['a DV without its letters', swap(FEATURES, 3, '| 9 | 40eb |')], ['more text in a row', swap(COUNTERS, 3, '| DV11 or so | 220eb |')],
    ['another table of prices', swap(COUNTERS, 0, '| DV | Price |')],
  ])('left out: %s', (_name, table) => { expect(parseNetArchitectureTables(md(table))).toEqual([]); });

  it('stays linear on hostile cells', () => {
    const start = performance.now();
    parseNetArchitectureTables(md(...Array.from({ length: 200 }, () => [...FEATURES.slice(0, 2), ...['1'.repeat(1900), '('.repeat(1900), '1,'.repeat(950), ' '.repeat(1900)].map((c) => `| ${c} | x |`)])));
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('net-architecture guard', () => {
  const [diff, , , , lobby] = parseNetArchitectureTables(md(DIFF, LOBBY));
  const [band, , , price] = parseNetArchitectureTables(md(BANDS, FEATURES));
  it('accepts the synthetic rows and refuses fields of another kind or out of bounds', () => {
    expect(SYN_NET_ARCHITECTURE.every(CATALOG_VALIDATORS[CAT])).toBe(true);
    for (const bad of [
      { ...diff, dv: 0 }, { ...diff, dv: 8.5 }, { ...diff, rating: 'deadly' }, { ...diff, rank: 11 }, { ...diff, text: 'x' }, { ...diff, risky_rank: 0 },
      { ...SYN_DEFENSES[0], data: '' }, { ...SYN_DEFENSES[0], trigger: 5 }, { ...SYN_DEFENSES[0], dv: 5 }, { ...SYN_DEFENSES[0], description: 'x'.repeat(2001) },
      { ...lobby, roll: 7 }, { ...lobby, rating: 'basic' }, { ...lobby, text: '' }, { ...lobby, kind: 'constructor' }, { ...lobby, name: '__proto__' }, null,
      { ...band, min_floors: 5 }, { ...band, portable: 'yes' }, { ...band, cost: 0 }, { ...band, max_floors: 31 }, { ...band, max_control_nodes: -1 }, { ...band, dv: 5 },
      { ...price, cost: 1.5 }, { ...price, dv: undefined }, { ...price, rating: 'basic' }, { ...price, kind: 'price-other' },
    ]) expect(CATALOG_VALIDATORS[CAT](bad), JSON.stringify(bad)).toBe(false);
  });
});

describe('net-architecture extraction', () => {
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

  it('the Core tables: success, no LLM call; a missing one is suspicious with fixed public texts', async () => {
    const out = await extract('cyberpunk-red', `${md(DIFF, LOBBY, BODY, BANDS, FEATURES, COUNTERS)}\n\n${DEFENSES}`);
    expect(out[CAT]).toHaveLength(103);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 103 });
    const part = await extract('cyberpunk-red', md(DIFF, LOBBY));
    expect((projectStatusMetadata(part.extraction_metadata) as Record<string, any>)[CAT]).toMatchObject({
      status: 'suspicious', count: 10,
      suspicious_reason: 'Core Rulebook NET Architecture tables missing or incomplete',
      incomplete_reason: '10 of 103 Core Rulebook NET Architecture rows extracted',
    });
    expect((await extract('cyberpunk-red', '# Empty')).extraction_metadata[CAT].status).toBe('suspicious');
    expect(complete).not.toHaveBeenCalled();
  });

  it('another book without the tables is a plain success', async () => {
    const out = await extract('example-supplement', LOBBY.slice(0, 7).join('\n'));
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    for (const t of [DIFF, LOBBY, BODY, HEAD, BANDS, FEATURES, COUNTERS]) expect(chunkHasEvidence(CAT, t.join('\n'))).toBe(true);
    expect(chunkHasEvidence(CAT, '| Roll | Result |')).toBe(false);
  });

  it('an admin row that fails the guard gets its own fixed text', () => {
    expect(extractor().validateItem(CAT, { name: 'x', kind: 'lobby', roll: 9, text: 'x' }).errors).toEqual([NET_ARCHITECTURE_GUARD_ERROR]);
  });

  it('UPGRADE_VERSION 12 to 14 re-extract only this category, for a Core file without its entry, without Defenses or without prices', () => {
    expect(UPGRADE_VERSION).toBeGreaterThanOrEqual(14);
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'item-repair': {}, 'medical-services': {}, 'range-table': {}, 'special-moves': {}, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, upgrade_version: 11 };
    expect(upgradeCategories({ extraction_metadata: meta }, 12, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 12, 'example-supplement')).toEqual([]);
    const having = (rows: unknown[], slug = 'cyberpunk-red') => upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} }, [CAT]: rows }, 14, slug);
    expect(having([])).toEqual([]);
    expect(having(SYN_NET_ARCHITECTURE)).toEqual([]);
    expect(having(SYN_NET_ARCHITECTURE.filter((r) => r.kind !== 'active'))).toEqual([CAT]);
    expect(having(SYN_NET_ARCHITECTURE.filter((r) => r.kind !== 'price-floors'))).toEqual([CAT]);
    expect(having(SYN_NET_ARCHITECTURE.slice(0, 4), 'example-supplement')).toEqual([]);
  });
});

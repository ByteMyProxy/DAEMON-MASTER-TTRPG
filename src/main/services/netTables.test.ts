// #573: the NET Architecture tables (Core PDF p.211-212). Invented numbers and texts only, never the book's.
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
import { SYN_NET_ARCHITECTURE } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { catalogItemKey, precedenceKey } from '../../shared/types/gamedata.js';

const CAT = 'net-architecture';
const DIFF = [
  '|   | Basic Difficulty | Standard Difficulty | Uncommon Difficulty | Advanced Difficulty |',
  '|---|---|---|---|---|',
  '| Password/File/Control Node DV | DV5 | DV9 | DV13 | DV17 |',
  '| Interface of a Netrunner with a fighting chance | 1 | 3 | 5 | 7 |',
  '| Interface of a Netrunner whomight die before the end | N/A | 1 or less | 2 or less | 3 or less |',
];
const LOBBY = ['|   Roll | Lobby Floor |', '|---|---|', ...[1, 2, 3, 4, 5, 6].map((n) => `| ${n} | [EXAMPLE] Lobby ${n} |`)];
const BODY = [
  '| Roll (3d6) | Basic Floor | Standard Floor | Uncommon Floor | Advanced Floor |', '|---|---|---|---|---|',
  ...Array.from({ length: 16 }, (_, i) => `| ${i + 3} | b${i + 3} | s${i + 3} | u${i + 3} | a${i + 3} |`),
];
const md = (...tables: string[][]) => tables.map((t) => `## [EXAMPLE] heading\n\n${t.join('\n')}`).join('\n\n');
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
    parseNetArchitectureTables('| '.repeat(200_000) + '\n' + '|---|\n'.repeat(100_000) + `|${' '.repeat(1900)}x\n`.repeat(2000));
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('net-architecture guard', () => {
  const [diff, , , , lobby] = parseNetArchitectureTables(md(DIFF, LOBBY));
  it('accepts the synthetic rows and refuses fields of another kind or out of bounds', () => {
    expect(SYN_NET_ARCHITECTURE.every(CATALOG_VALIDATORS[CAT])).toBe(true);
    for (const bad of [
      { ...diff, dv: 0 }, { ...diff, dv: 8.5 }, { ...diff, rating: 'deadly' }, { ...diff, rank: 11 }, { ...diff, text: 'x' }, { ...diff, risky_rank: 0 },
      { ...lobby, roll: 7 }, { ...lobby, rating: 'basic' }, { ...lobby, text: '' }, { ...lobby, kind: 'constructor' }, { ...lobby, name: '__proto__' }, null,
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
    const out = await extract('cyberpunk-red', md(DIFF, LOBBY, BODY));
    expect(out[CAT]).toHaveLength(74);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 74 });
    const part = await extract('cyberpunk-red', md(DIFF, LOBBY));
    expect((projectStatusMetadata(part.extraction_metadata) as Record<string, any>)[CAT]).toMatchObject({
      status: 'suspicious', count: 10,
      suspicious_reason: 'Core Rulebook NET Architecture tables missing or incomplete',
      incomplete_reason: '10 of 74 Core Rulebook NET Architecture rows extracted',
    });
    expect((await extract('cyberpunk-red', '# Empty')).extraction_metadata[CAT].status).toBe('suspicious');
    expect(complete).not.toHaveBeenCalled();
  });

  it('another book without the tables is a plain success', async () => {
    const out = await extract('example-supplement', LOBBY.slice(0, 7).join('\n'));
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    for (const t of [DIFF, LOBBY, BODY]) expect(chunkHasEvidence(CAT, t.join('\n'))).toBe(true);
    expect(chunkHasEvidence(CAT, '| Roll | Result |')).toBe(false);
  });

  it('an admin row that fails the guard gets its own fixed text', () => {
    expect(extractor().validateItem(CAT, { name: 'x', kind: 'lobby', roll: 9, text: 'x' }).errors).toEqual([NET_ARCHITECTURE_GUARD_ERROR]);
  });

  it('UPGRADE_VERSION 12 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBe(12);
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, upgrade_version: 11 };
    expect(upgradeCategories({ extraction_metadata: meta }, 12, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 12, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} } }, 12, 'cyberpunk-red')).toEqual([]);
  });
});

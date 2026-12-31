// #634: the stock opponents of the Core Rulebook, read from the page text of the PDF. Every name and number here is invented.
import fs from 'fs/promises';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_STAT_BLOCK_COUNT, STAT_BLOCK_PAGE_LIMITS, parseStatBlocks } from './statBlocks.js';
import { chunkHasEvidence } from './extractorRules.js';
import { GameDataExtractor, NPC_BLOCK_GUARD_ERROR, UPGRADE_VERSION } from './GameDataExtractor.js';
import { SUSPICIOUS_REASON_STAT_BLOCKS, SUSPICIOUS_REASON_STAT_BLOCKS_UNREAD, projectStatusMetadata } from '../utils/expansionMetadata.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { getDataDir } from '../utils/dataDir.js';
import { CATALOG_VALIDATORS, NPC_BLOCK_LIMITS } from '../../shared/data/catalogGuards.js';
import { SYN_STAT_BLOCKS } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { precedenceKey, type NpcStatBlockRow } from '../../shared/types/gamedata.js';

const CAT = 'npc-stat-blocks';
const [ROWDY, CAPTAIN, GHOST, TWIN, BOSS] = SYN_STAT_BLOCKS;
const SHY = '\u00ad';
const ARROW = ' \n▶';
/** The layer behind every printed block; its values must never be taken. */
const TEMPLATE = ['6', 'Armor: Hidden Plate', '', 'Head', '3 SP', '', 'Body', '3 SP', '', 'Weapons', '', 'Hidden Club', '5d6', ''];

interface Print { values?: string[]; hp?: string[]; armor?: string[]; skills?: string; after?: string }

/** A block as the page text gives it. `after` is all that follows the Skill Bases. */
function print(row: NpcStatBlockRow, p: Print = {}): string {
  const s = row.stats;
  const values = p.values ?? [s.INT, s.REF, s.DEX, s.TECH, s.COOL, s.WILL, '—', s.MOVE, s.BODY, s.EMP].map(String);
  const labels = ['LUCK', 'WILL', 'MOVE', 'BODY', 'EMP', 'COOL', 'TECH', 'DEX', 'REF', 'INT'];
  const armor = p.armor ?? ['Head', `${row.armor.head} SP`, '', 'Body', `${row.armor.body} SP`, '', 'Weapons', '', ...row.weapons.flatMap((w) => [w.name, w.damage, ''])];
  const skills = p.skills ?? row.skill_bases.map((b) => `${b.name} ${b.base}`).join(', ');
  return [
    ...labels.map((l) => `${ARROW}${l}`), ...values, `${ARROW}Death Save`, `${ARROW}Serously Wounded`, `${ARROW}Hit Points`,
    ...(p.hp ?? [row.hp, Math.ceil(row.hp / 2), s.BODY].map(String)), `${ARROW}Armor`, ...TEMPLATE, `Armor: ${row.armor.name}`, '', ...armor,
    `${ARROW}Skill Bases`, `${skills} `, p.after ?? `${ARROW}Cyberware & Special Equipment ${row.gear}\n\n${row.name.toLowerCase()}`, '',
  ].join('\n');
}

const HEAD = '412\n\nRUNNING THE EXAMPLE\n\n';
/** Two pages: a mook and the boss; the Netrunner, the lowered block, then the programs, and the mini boss. */
const PAGES = [
  `${HEAD}${print(ROWDY, { skills: 'Zero-G Grappling9, Signal \nReading 6, \n\nSmall Talk 2, Crate Hauling 11', armor: ['Head', '0 SP', '', 'Body', '7 SP', '', 'Weapons', '', 'Poor Quality Training  ', ' Sidearm', '2d6', '', 'Practice Baton', '1d6', ''] })}
Dock Rowdys as presented here 

are considered Mooks (somebody small). Take as many as you like.
${print(BOSS, { armor: ['Head', '1 3 SP', '', 'Body', '13 SP', '', 'Weapons', '', 'Claw Arm', '4d6', ' Practice Cleaver', '2d6', ''] })}
The Tall Order is made as a full on boss fight.

Info on 
Weapon 
Quality is

on page 1`,
  `${HEAD}${print(GHOST, { skills: 'Interface 5, Signal Reading 13, Tide Tables 9' })}${print(CAPTAIN, {
    values: ['4', '8 (6)', '7 (5)', '3', '', '6', '5', '—', '6', '4'], skills: 'Zero-G Grappling 12 (10), Tide Tables \n(Your Home) 9',
    after: `${ARROW}Cyberware & Special Equipment Practice Rounds x30, Riot Shield (12 HP) Fold \n\n\nLadder, Pocket Lamp\n\nrust captain\n\n5 (3)`,
  })}
${ARROW}Cyberdeck Programs
Spikefork, Lattice Wall

The Wire Ghost and Rust Captain  as presented here are considered 

Lieutenants (somebody in between).
${print(TWIN, {
    skills: 'Moto Crew 3, Zero-G Grappling 14, Signal Reading 11\n\nglass twin',
    after: `${ARROW}Cyberware & Special Equipment Practice Rounds x40, Incen${SHY}\n\ndiary Lamp x2, \nFold Ladder`,
  })}
The Glass Twin as presented here are considered Mini Bosses (some${SHY}

body tall).`,
];
const byName = (rows: readonly NpcStatBlockRow[]) => [...rows].sort((a, b) => a.name.localeCompare(b.name));
const names = (pages: string[]) => parseStatBlocks(pages).map((r) => r.name).sort();
/** One page with one block printed another way. */
const one = (row: NpcStatBlockRow, p: Print) => parseStatBlocks([HEAD + print(row, p)]);

describe('parseStatBlocks', () => {
  it('reads every block with its tier, the Netrunner its programs, and nothing of the hidden layer', () => {
    expect(byName(parseStatBlocks(PAGES))).toEqual(byName(SYN_STAT_BLOCKS));
  });

  const values = ['3', '5', '4', '2', '5', '3', '—', '6', '7', '2'];
  it.each<[string, Print]>([
    ['a value short and none after the name', { values: values.slice(0, 9) }],
    ['a value too many', { values: [...values, '3'] }],
    ['a word among the values', { values: ['3', 'x', ...values.slice(2)] }],
    ['no dash for LUCK', { values: values.map((v) => (v === '—' ? '4' : v)) }],
    ['a Death Save that is not BODY', { hp: ['26', '13', '6'] }],
    ['a Seriously Wounded that is not half the HP', { hp: ['26', '14', '7'] }],
    ['a lowered STAT that armor does not lower', { values: ['3 (1)', ...values.slice(1)] }],
    ['no body SP', { armor: ['Head', '0 SP', '', 'Weapons', '', 'Practice Baton', '1d6'] }],
    ['no weapon', { armor: ['Head', '0 SP', 'Body', '7 SP', 'Weapons', ''] }],
    ['a weapon without dice', { armor: ['Head', '0 SP', 'Body', '7 SP', 'Weapons', 'Practice Baton', '1d6', 'Practice Cleaver'] }],
    ['a Skill without a number', { skills: 'Signal Reading 6, Small Talk, Crate Hauling 11' }],
    ['a value over the limit', { skills: 'Signal Reading 99' }],
    ['two Role Abilities', { skills: 'Interface 5, Moto 3, Signal Reading 6' }],
    ['no name', { after: `${ARROW}Cyberware & Special Equipment Practice Rounds x20, Pocket Lamp` }],
    ['no equipment', { after: '' }],
  ])('leaves a block out: %s', (_, p) => {
    expect(one(ROWDY, {})).toHaveLength(1);
    expect(one(ROWDY, p)).toEqual([]);
  });

  it('puts a stray value only where exactly one place fits', () => {
    // BODY 7 and a stray 7: before or after it, the cross-check holds twice
    const nine = ['3', '5', '4', '2', '5', '3', '—', '7', '2'];
    const after = (v: string) => `${ARROW}Cyberware & Special Equipment Pocket Lamp, Fold Ladder\n\ndock rowdy\n\n${v}`;
    expect(one(ROWDY, { values: nine, after: after('6') })[0].stats).toMatchObject({ MOVE: 6, BODY: 7, EMP: 2 });
    expect(one(ROWDY, { values: nine, after: after('7') })).toEqual([]);
  });

  it('two blocks of one name are both left out; a block that shows only the hidden layer too', () => {
    expect(names([PAGES[0], PAGES[0]])).toEqual([]);
    const bare = print(ROWDY).replace(/Armor: Padded Vest[\s\S]*?(?= \n▶Skill Bases)/, '');
    expect(names([PAGES[1], bare])).not.toContain('Dock Rowdy');
  });

  it.each(['▶Death Save', '▶Hit Points', '▶Armor', '▶Skill Bases'])('a block without its line %s costs only itself', (label) => {
    const broken = print({ ...ROWDY, name: 'Broken One' }).split('\n').filter((l) => !l.trim().startsWith(label)).join('\n');
    expect(broken).not.toBe(print({ ...ROWDY, name: 'Broken One' }));
    expect(names([HEAD + print(ROWDY), HEAD + broken])).toEqual(['Dock Rowdy']);
  });

  it('gives nothing for other text, and stays fast on hostile text at the caps', () => {
    expect(parseStatBlocks([])).toEqual([]);
    expect(parseStatBlocks(['Skill Bases, but no block'])).toEqual([]);
    const time = (page: string): number => { const t = performance.now(); parseStatBlocks([page]); return performance.now() - t; };
    const fill = [' ', 'a', 'a ', '(', `${SHY} `, 'and ', '\n', ' \n▶LUCK\n', 'here are considered mooks ', 'full on boss ', 'Armor:\n'];
    for (const f of fill) expect(time(f.repeat(Math.floor(STAT_BLOCK_PAGE_LIMITS.bytes / Buffer.byteLength(f))))).toBeLessThan(1500);
    for (const f of fill.slice(0, 6)) expect(time(HEAD + print(ROWDY, { skills: f.repeat(30_000) }))).toBeLessThan(1500);
  });
});

describe('npc-stat-blocks guard', () => {
  const ok = CATALOG_VALIDATORS[CAT];
  it('takes every synthetic row, one key each', () => {
    expect(SYN_STAT_BLOCKS.every((r) => ok(r))).toBe(true);
    expect(new Set(SYN_STAT_BLOCKS.map((r) => precedenceKey(CAT, r))).size).toBe(SYN_STAT_BLOCKS.length);
  });
  const L = NPC_BLOCK_LIMITS;
  const BAD: Record<string, unknown>[] = [
    { name: '__proto__' }, { name: 'x'.repeat(L.name + 1) }, { tier: 'king' }, { stats: { ...ROWDY.stats, LUCK: 4 } }, { stats: { ...ROWDY.stats, REF: 21 } },
    { stats: { INT: 3 } }, { armor_penalty: 0 }, { armor_penalty: -11 }, { skill_bases: [] }, { skill_bases: [{ name: 'Small Talk', base: 41 }] },
    { skill_bases: Array.from({ length: L.skillBases + 1 }, (_, i) => ({ name: `Skill ${i}`, base: 1 })) }, { skill_bases: [{ name: 'constructor', base: 4 }] },
    { hp: 0 }, { hp: 201 }, { hp: 20.5 }, { armor: { name: 'Vest', head: 51, body: 0 } }, { armor: { head: 1, body: 0 } }, { weapons: [] },
    { weapons: [{ name: 'Bat', damage: 'lots' }] }, { weapons: Array.from({ length: L.weapons + 1 }, () => ROWDY.weapons[0]) }, { weapons: [{ name: 'Bat', damage: '1d6', rof: 2 }] },
    { shield_hp: 0 }, { shield_hp: 101 }, { gear: '' }, { gear: 'x'.repeat(L.gear + 1) }, { programs: [] }, { programs: [7] }, { role: 'Wizard' },
    { role_ability_rank: 4 }, { role: 'Solo', role_ability_rank: 11 }, { cost: 5 },
  ];
  it.each(BAD)('guard and schema refuse %j', (patch) => {
    const row = { ...ROWDY, ...patch };
    expect(ok(row)).toBe(false);
    expect(extractor().validateItem(CAT, row).valid).toBe(false);
  });
  it('an admin row only the guard refuses gets the fixed text', () => {
    for (const row of SYN_STAT_BLOCKS) expect(extractor().validateItem(CAT, row)).toEqual({ valid: true, errors: [] });
    expect(extractor().validateItem(CAT, { ...ROWDY, role_ability_rank: 4 }).errors).toEqual([NPC_BLOCK_GUARD_ERROR]);
  });
});

const complete = vi.fn(async () => ({ text: '[]', provider: 'cli' }));
type Reader = (docId: string) => Promise<(string | null)[] | null>;
function extractor(statBlockPages?: Reader): GameDataExtractor {
  const stmt = { run: vi.fn(() => ({ changes: 1 })), get: vi.fn(() => undefined), all: vi.fn(() => []) };
  return new GameDataExtractor({ getDatabase: () => ({ prepare: () => stmt }) } as never, { complete, parseJSON: (t: string) => JSON.parse(t) } as never, undefined, undefined, { statBlockPages });
}

describe('npc-stat-blocks extraction', () => {
  const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
  const MD = '# Example\n\n## M ooks and grunts\n\nPictures only.\n';
  const DOC = '12345678-1234-4234-8234-123456789012';
  const CORE = 'cyberpunk-red';
  const output = (slug: string) => path.join(EXPANSIONS, `${slug}.json`);
  const TEN = [...Array.from({ length: 10 }, (_, i) => print({ ...ROWDY, name: `Rowdy ${String.fromCharCode(65 + i)}lpha` }))].map((b) => HEAD + b);
  async function extract(o: { slug?: string; md?: string; read?: Reader; cats?: 'all' | string[]; previous?: unknown; keep?: boolean } = {}): Promise<Record<string, any>> {
    const slug = o.slug ?? CORE;
    const staging = path.join(EXPANSIONS, 'staging', `${slug}.md`);
    await fs.mkdir(path.dirname(staging), { recursive: true });
    await fs.writeFile(staging, o.md ?? MD, 'utf-8');
    if (o.previous) await fs.writeFile(output(slug), JSON.stringify(o.previous), 'utf-8');
    const cats = o.cats === 'all' ? undefined : ((o.cats ?? [CAT]) as never);
    await extractor(o.read).extract(DOC, staging, cats, undefined, o.keep ? { keepSnapshotOnFailure: true } as never : undefined);
    return JSON.parse(await fs.readFile(output(slug), 'utf-8'));
  }
  beforeEach(() => {
    complete.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(async () => { vi.restoreAllMocks(); await fs.rm(output(CORE), { force: true }); await fs.rm(output('example-supplement'), { force: true }); });

  it('reads the pages once, without the LLM; fewer than ten blocks are suspicious with fixed public texts', async () => {
    expect(chunkHasEvidence(CAT, '## M ooks and Grunts')).toBe(true);
    const read = vi.fn(async () => TEN);
    const whole = await extract({ read });
    expect(whole.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: CORE_STAT_BLOCK_COUNT });
    const part = await extract({ read: async () => PAGES });
    expect(part[CAT]).toHaveLength(5);
    const shown = (projectStatusMetadata(part.extraction_metadata) as Record<string, any>)[CAT];
    expect(shown).toMatchObject({ status: 'suspicious', count: 5, suspicious_reason: SUSPICIOUS_REASON_STAT_BLOCKS });
    expect(shown.incomplete_reason).toBe(part.extraction_metadata[CAT].incomplete_reason);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(DOC);
    expect(complete).not.toHaveBeenCalled();
  });

  it('never reads the pages of another book, of a run without the category, or without the heading', async () => {
    const read = vi.fn(async () => TEN);
    expect((await extract({ slug: 'example-supplement', read })).extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    await extract({ read, cats: ['hazards'] });
    expect((await extract({ read, md: '# Empty' }))[CAT]).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it('a book without a kept PDF has no blocks, and says so', async () => {
    const out = await extract({ read: async () => null });
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'suspicious', count: 0, suspicious_reason: SUSPICIOUS_REASON_STAT_BLOCKS });
    expect(out.extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);
  });

  const failing: Reader = async () => { throw new Error('/secret/path.pdf timed out'); };
  const entries = Object.fromEntries(['lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'encounters', 'skills', 'weapons'].map((c) => [c, { status: 'success', count: 0 }]));
  const book = (meta: Record<string, unknown>, rows: unknown[] = []) => ({ sourcebook: CORE, [CAT]: rows, extraction_metadata: { ...entries, extracted_at: '2026-01-01T00:00:00.000Z', normalization_version: 4, ...meta } });

  it.each([true, false])('a failed read keeps the rows the file had (upgrade run: %s)', async (keep) => {
    const out = await extract({ read: failing, keep, previous: book({ [CAT]: { status: 'success', count: 1 }, upgrade_version: UPGRADE_VERSION }, [ROWDY]) });
    expect(out[CAT]).toEqual([ROWDY]);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 1 });
    expect(out.extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);
    expect(out.extraction_metadata.upgrade_attempts).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('secret');
  });

  it('a failed read with nothing to keep is tried again at the next starts, three times at most', async () => {
    let file: Record<string, any> = book({ upgrade_version: 30 });
    expect(upgradeCategories(file, UPGRADE_VERSION, CORE)).toEqual([CAT]);
    for (const count of [1, 2, 3]) {
      file = await extract({ read: failing, keep: true, previous: file });
      expect(file.extraction_metadata[CAT]).toMatchObject({ status: 'suspicious', count: 0, suspicious_reason: SUSPICIOUS_REASON_STAT_BLOCKS_UNREAD });
      expect(file.extraction_metadata.upgrade_attempts).toEqual({ version: UPGRADE_VERSION, count });
      expect(file.extraction_metadata.upgrade_version ?? 0).toBeLessThan(UPGRADE_VERSION);
      expect(upgradeCategories(file, UPGRADE_VERSION, CORE)).toEqual(count < 3 ? [CAT] : []);
    }
    expect((projectStatusMetadata(file.extraction_metadata) as Record<string, any>)[CAT].suspicious_reason).toBe(SUSPICIOUS_REASON_STAT_BLOCKS_UNREAD);
    const good = await extract({ read: async () => TEN, previous: file });
    expect(good.extraction_metadata).toMatchObject({ upgrade_version: UPGRADE_VERSION });
    expect(good.extraction_metadata.upgrade_attempts).toBeUndefined();
  });

  it('an unread page counts only while blocks are missing: more rows of before stay, else what was read stays and is tried again', async () => {
    const gap: Reader = async () => [null, ...PAGES];
    expect((await extract({ read: async () => [null, ...TEN] })).extraction_metadata).toMatchObject({ [CAT]: { status: 'success' }, upgrade_version: UPGRADE_VERSION });
    const full = await extract({ read: async () => TEN });
    const kept = await extract({ read: gap, previous: full });
    expect(kept[CAT]).toHaveLength(10);
    const first = await extract({ read: gap, previous: book({ upgrade_version: 30 }), keep: true });
    expect(first[CAT]).toHaveLength(5);
    expect(first.extraction_metadata[CAT]).toMatchObject({ status: 'suspicious', suspicious_reason: SUSPICIOUS_REASON_STAT_BLOCKS_UNREAD });
    expect(upgradeCategories(first, UPGRADE_VERSION, CORE)).toEqual([CAT]);
    expect((await extract({ read: async () => TEN, previous: first, keep: true }))[CAT]).toHaveLength(10);
  });

  it('a stamped file loses its stamp when a re-extract finds nothing and has nothing to keep', async () => {
    const out = await extract({ read: failing, previous: book({ [CAT]: { status: 'suspicious', count: 0 }, upgrade_version: UPGRADE_VERSION }) });
    expect(out.extraction_metadata.upgrade_version).toBeUndefined();
    expect(upgradeCategories(out, UPGRADE_VERSION, CORE)).toEqual([CAT]);
  });

  it('a full import with a failed read is not stamped either, and keeps nothing of an older edition', async () => {
    const out = await extract({ read: failing, cats: 'all', previous: book({ [CAT]: { status: 'success', count: 1 }, upgrade_version: UPGRADE_VERSION }, [ROWDY]) });
    expect(out[CAT]).toEqual([]);
    expect(out.extraction_metadata.upgrade_version).toBeUndefined();
    expect(out.extraction_metadata.upgrade_attempts).toEqual({ version: UPGRADE_VERSION, count: 1 });
  });

  it('UPGRADE_VERSION 31 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBeGreaterThanOrEqual(31);
    expect(upgradeCategories(book({ upgrade_version: 30 }), 31, CORE)).toEqual([CAT]);
    expect(upgradeCategories(book({ upgrade_version: 30 }), 31, 'example-supplement')).toEqual([]);
    expect(upgradeCategories(book({ upgrade_version: 30, [CAT]: { status: 'suspicious', suspicious_reason: SUSPICIOUS_REASON_STAT_BLOCKS } }), 31, CORE)).toEqual([]);
  });
});

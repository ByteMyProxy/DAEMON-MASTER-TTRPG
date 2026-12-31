// #634: from a stat block to an NPC and a row of the tracker. Every name and number here is invented.
import { describe, expect, it } from 'vitest';
import { freeName, fromRecord, npcTemplates, readBlockRequest, readNpcBlock, statBlocksForGM, templateNamed, type BlockCatalog } from './statBlocks.js';
import { enemyOptions, enemyWeapons } from './enemyTurn.js';
import { SYN_MEDICAL, SYN_RANGE_TABLE, SYN_STAT_BLOCKS, SYNTHETIC_CORE } from '../data/__fixtures__/syntheticCatalog.js';
import { validateNewCombatant } from '../schemas/encounter.js';
import type { NpcStatBlockRow } from '../types/gamedata.js';
import type { CombatantView } from '../types/combat.js';

const CATALOG = {
  blocks: SYN_STAT_BLOCKS, medical: SYN_MEDICAL, weapons: SYNTHETIC_CORE.weapons, armor: SYNTHETIC_CORE.armor, cyberware: SYNTHETIC_CORE.cyberware, skills: SYNTHETIC_CORE.skills,
} as unknown as BlockCatalog;
const named = (name: string, more: Partial<Record<keyof BlockCatalog, unknown>> = {}) => templateNamed(npcTemplates({ ...CATALOG, ...more } as BlockCatalog), name)!;
const sp = (n: number) => ({ current: n, max: n });
const ROWDY = SYN_STAT_BLOCKS[0];

describe('npcTemplates', () => {
  it('works out levels from Skill Bases and arms the row with name and quality', () => {
    const t = named('Dock Rowdy');
    expect(t.row).toEqual({
      name: 'Dock Rowdy', stats: { INT: 3, REF: 5, DEX: 4, TECH: 2, COOL: 5, WILL: 3, MOVE: 6, BODY: 7, EMP: 2 },
      skills: { 'Zero-G Grappling': 5, 'Signal Reading': 3, 'Crate Hauling': 4 }, hp_max: 26, armor: { head: sp(0), body: sp(7) },
    });
    expect(t.weapons).toEqual({ ranged: { quality: 'poor', jammed: false, name: 'Training Sidearm' }, melee: { quality: 'standard', jammed: false, name: 'Practice Baton' } });
    expect([t.tier, t.unread, t.role]).toEqual(['mook', [], undefined]);
    expect(t.keep).toMatchObject({ block: 'Dock Rowdy', hp: 26, armor: { name: 'Padded Vest', head: 0, body: 7 }, weapons: ROWDY.weapons, gear: ROWDY.gear });
  });

  it('keeps the STATs before the armor penalty, the penalty, the shield and what a Skill is about', () => {
    const t = named('Rust Captain');
    expect(t.row).toMatchObject({ stats: { REF: 8, DEX: 7, MOVE: 5 }, armor_penalty: -2, shield: sp(12), skills: { 'Zero-G Grappling': 5, 'Tide Tables (Your Home)': 5 } });
    expect(t.row).not.toHaveProperty('weapon_quality');
  });

  it('gives a Role only where the block prints one, and says that somebody has no melee weapon', () => {
    const t = named('wire ghosts');
    expect([t.role, t.role_ability_rank, t.keep.programs]).toEqual(['Netrunner', 5, ['Spikefork', 'Lattice Wall']]);
    expect(t.weapons.melee).toEqual({ quality: 'standard', jammed: false, none: true });
    expect(named('Dock Rowdy')).not.toHaveProperty('role_ability_rank');
  });

  it('names what it cannot use: a STAT of 0, a base below its STAT, an unknown weapon', () => {
    const t = named('Tall Order');
    expect(t.unread).toEqual(['EMP 0', 'Tide Tables 3', 'Claw Arm']);
    expect(t.row.stats).not.toHaveProperty('EMP');
    expect(t.row.skills).toEqual({ 'Zero-G Grappling': 9, 'Small Talk': 1 });
    // the unknown weapon could be a gun, so nobody says there is none
    expect(t.weapons).toEqual({ ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false, name: 'Practice Cleaver' } });
    expect(named('Dock Rowdy', { skills: [] })).toMatchObject({ row: { skills: {} }, unread: ['Zero-G Grappling 9', 'Signal Reading 6', 'Small Talk 2', 'Crate Hauling 11'] });
  });

  const gun = (name: string, more: object = {}) => ({ name, type: 'ranged', damage: '4d6', skill: 'Handgun', rof: 1, cost: 1, availability: 'cheap', ...more });
  const blade = (name: string, melee_class: string) => ({ name, type: 'melee', damage: '3d6', melee_class, rof: 1, cost: 1, availability: 'cheap' });
  const ARSENAL = [gun('Very Heavy Pistol'), gun('Heavy Bang', { skill: 'Heavy Weapons' }), gun('Pop Grenade Launcher', { skill: 'Heavy Weapons' }), gun('Glow Ray', { type: 'exotic' }), blade('Light Melee Weapon', 'light'), blade('Heavy Melee Weapon', 'heavy')];
  const CHROME = [{ name: 'Claw Arm', description: 'Cyberarm Option. A Heavy Melee Weapon (3d6 damage, 2 ROF) that folds away.' }, { name: 'Bang Arm', description: 'Cyberarm Option. A One-Handed Heavy Bang with only a single round in its magazine.' }];
  const arms = (...names: string[]) => named('X', { blocks: [{ ...ROWDY, name: 'X', weapons: names.map((name) => ({ name, damage: '4d6' })) }] as NpcStatBlockRow[], weapons: ARSENAL, cyberware: CHROME });
  it.each<[string[], string | undefined, string | undefined, string[]]>([
    [['Poor Quality VH Pistol', 'L Melee Weapon'], 'Very Heavy Pistol', 'Light Melee Weapon', []],
    [['Pop Grenade Launcher', 'Glow Ray', 'Very Heavy Pistol'], 'Very Heavy Pistol', undefined, ['Pop Grenade Launcher', 'Glow Ray']],
    [['Pop Grenade Launcher'], 'Pop Grenade Launcher', undefined, ['Pop Grenade Launcher']],
    [['Claw Arm', 'Popup Heavy Bang'], 'Heavy Bang', 'Heavy Melee Weapon', []],
    [['Bang Arm'], 'Heavy Bang', undefined, []],
  ])('%j', (printed, ranged, melee, unread) => {
    const t = arms(...printed);
    expect([t.weapons.ranged.name, t.weapons.melee.name, t.unread]).toEqual([ranged, melee, unread]);
  });

  it('has one of each kind of Trauma Team, who carry what their row says', () => {
    const rows = npcTemplates(CATALOG).slice(SYN_STAT_BLOCKS.length);
    expect(rows.length).toBe(SYN_MEDICAL.filter((r) => r.kind === 'team').length);
    for (const t of rows) { expect(t.keep).toMatchObject({ block: t.name, hp: t.row.hp_max }); expect(t.name).not.toMatch(/ \d$/); }
    expect(npcTemplates({ ...CATALOG, medical: [] })).toHaveLength(SYN_STAT_BLOCKS.length);
  });

  it('every row is one the tracker takes', () => {
    for (const t of npcTemplates(CATALOG)) expect(validateNewCombatant(t.row), t.name).toBe(true);
  });
});

describe('fromRecord', () => {
  const keep = named('Dock Rowdy').keep;
  it('takes the numbers of the record, and names those the tracker cannot hold', () => {
    const made = fromRecord({ name: 'Old Bo', stats: { REF: 9, EMP: 0, WEIRD: 3 }, skills: { Handgun: 6, 'Signal Reading': 14 }, stat_block: keep }, CATALOG)!;
    expect(made.row).toMatchObject({ name: 'Old Bo', stats: { REF: 9 }, skills: { Handgun: 6 }, hp_max: 26 });
    expect(made.unread).toEqual(['EMP 0', 'WEIRD 3', 'Signal Reading 14']);
    expect(made.weapons.ranged).toMatchObject({ quality: 'poor', name: 'Training Sidearm' });
  });
  it('is nothing without a whole block', () => {
    for (const stat_block of [null, '{', {}, { ...keep, hp: 9999 }, { ...keep, armor: null }, { ...keep, block: '' }]) expect(fromRecord({ name: 'B', stats: {}, skills: {}, stat_block }, CATALOG)).toBeNull();
  });
  it('readNpcBlock gives back what was kept, and drops what does not belong', () => {
    const full = named('Rust Captain').keep;
    expect(readNpcBlock(JSON.stringify(full))).toEqual(full);
    expect(readNpcBlock({ ...full, extra: 1, tier: 'king', gear: 'x'.repeat(5000), weapons: [{ name: 'Bat', damage: 'much' }, ...full.weapons] })).toEqual({ ...full, tier: undefined, gear: undefined });
  });
});

it('an enemy without a melee weapon is offered none, and one nobody knows about is offered all', () => {
  const list = enemyWeapons(CATALOG.weapons, SYN_RANGE_TABLE);
  const me = (weapons: unknown) => ({ id: 'a', kind: 'npc', name: 'A', stats: { REF: 5, DEX: 5 }, skills: {}, hp: sp(10), critical_injuries: [], weapons, grapple: null, defense_spot: null, burning: null, hot_zone: null, shield: null }) as unknown as CombatantView;
  const target = { ...me(null), id: 'b', name: 'B' } as CombatantView;
  const kinds = (weapons: unknown) => enemyOptions(me(weapons), [target], list, { handFree: true, arms: 2, taken: () => false }).kinds;
  const standard = { quality: 'standard', jammed: false };
  expect(kinds({ ranged: standard, melee: standard }).melee).not.toHaveLength(0);
  expect(kinds({ ranged: standard, melee: { ...standard, none: true } })).not.toHaveProperty('melee');
});

it('names and requests', () => {
  expect(freeName('Dock Rowdy', [])).toBe('Dock Rowdy');
  expect(freeName('Dock Rowdy', ['dock rowdy', 'Dock Rowdy 3'])).toBe('Dock Rowdy 2');
  expect([...freeName('x'.repeat(100), ['x'.repeat(100)])]).toHaveLength(100);
  expect(readBlockRequest({ block: 'A' })).toEqual({ block: 'A' });
  expect(readBlockRequest({ block: 'A', name: 'B' })).toEqual({ block: 'A', name: 'B' });
  expect(readBlockRequest({ npc_id: 'n' })).toEqual({ npc_id: 'n' });
  for (const bad of [null, [], {}, { block: 'A', npc_id: 'n' }, { npc_id: 'n', name: 'B' }, { block: '' }, { block: 'A', name: ' ' }, { block: 'A', hp_max: 900 }, { block: 7 }]) expect(readBlockRequest(bad)).toBeNull();
});

describe('what the GM reads', () => {
  const all = npcTemplates(CATALOG);
  const names = (message: string) => statBlocksForGM(message, all)?.blocks?.map((b) => b.name);
  it('has the named blocks in full, at most three', () => {
    expect(statBlocksForGM('A Dock Rowdy blocks the door!', all)!.blocks).toEqual([expect.objectContaining({
      name: 'Dock Rowdy', tier: 'mook', hp: 26, sp: { head: 0, body: 7 }, skills: { 'Zero-G Grappling': 5, 'Signal Reading': 3, 'Crate Hauling': 4 }, weapons: ['Poor Quality Training Sidearm 2d6', 'Practice Baton 1d6'],
    })]);
    expect(names('two Wire Ghosts')).toEqual(['Wire Ghost']);
    expect(names('Tall Order, Glass Twin, Wire Ghost, Rust Captain')).toHaveLength(3);
  });
  it('has only the names when nobody is named, and nothing when nobody asks', () => {
    for (const ask of ['Which stat blocks are there?', 'Send some mooks', 'I want to meet the BOSS']) {
      const made = statBlocksForGM(ask, all)!;
      expect(made.blocks).toBeUndefined();
      expect(made.names!.mook).toContain('Dock Rowdy');
    }
    for (const quiet of ['', 'I open the door', 'The dockrowdyish man', 'an embossed card']) expect(statBlocksForGM(quiet, all)).toBeNull();
  });
  it('stays small', () => {
    const huge = Array.from({ length: 200 }, (_, i) => ({ ...all[0], name: `Dock ${i} ${'ä'.repeat(80)}`, keep: { ...all[0].keep, gear: '<'.repeat(600) } }));
    const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v).replace(/[<>]/g, '\\u003c')); // as in the prompt
    expect(size(statBlocksForGM('mooks', huge))).toBeLessThanOrEqual(6144);
    expect(statBlocksForGM('mooks', huge)!.names!.mook!.length).toBeLessThanOrEqual(40);
    expect(size(statBlocksForGM(huge.slice(0, 3).map((h) => h.name).join(', '), huge))).toBeLessThanOrEqual(6144);
  });
});

it('looks names up in time that grows with the catalog plus the blocks, not with their product, and once per catalog', () => {
  const many = <T>(n: number, of: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => of(i));
  let read = 0;
  const counted = (name: string) => ({ get name() { read++; return name; }, type: 'melee', description: '' });
  const big = {
    ...CATALOG, weapons: many(500, (i) => counted(`Blade ${i} x`)), cyberware: many(500, (i) => counted(`Chrome ${i} x`)), medical: [],
    blocks: many(40, (i) => ({ ...ROWDY, name: `Rowdy ${i} x`, weapons: many(8, (n) => ({ name: `Unknown ${i} ${n} x`, damage: '1d6' })) })),
  } as unknown as BlockCatalog;
  expect(npcTemplates(big)).toHaveLength(40);
  expect(read).toBeLessThan(5000);
  const first = read;
  npcTemplates({ ...big });
  expect(read).toBe(first);
});

it('a record with countless odd entries names only some of them', () => {
  const skills = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`Odd ${i}`, 99]));
  expect(fromRecord({ name: 'B', stats: {}, skills, stat_block: named('Dock Rowdy').keep }, CATALOG)!.unread.length).toBeLessThanOrEqual(50);
});

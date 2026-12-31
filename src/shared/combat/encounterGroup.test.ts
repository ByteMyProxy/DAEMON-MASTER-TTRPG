// #635: what an encounter entry makes of a stat block, and how many of them come for one player. Every name and number here is invented.
import { describe, expect, it } from 'vitest';
import { GROUP_LIMITS, buildGroup, groupSize, groupsForGM, readGroups, storedGroups, type BlockChange, type GroupSize, type StoredGroup } from './encounterGroup.js';
import type { BlockCatalog } from './statBlocks.js';
import { SYN_MEDICAL, SYN_STAT_BLOCKS, SYNTHETIC_CORE } from '../data/__fixtures__/syntheticCatalog.js';

const deepFreeze = <T>(v: T): T => { if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); Object.values(v).forEach(deepFreeze); } return v; };
const gun = (name: string, more: object = {}) => ({ name, type: 'ranged', damage: '4d6', skill: 'Handgun', rof: 1, cost: 1, availability: 'cheap', ...more });
const CATALOG = deepFreeze(structuredClone({
  blocks: [...SYN_STAT_BLOCKS, { ...SYN_STAT_BLOCKS[0], name: 'Two Guns', weapons: [{ name: 'Training Sidearm', damage: '2d6' }, { name: 'H Thumper', damage: '4d6' }] }],
  medical: SYN_MEDICAL, skills: SYNTHETIC_CORE.skills,
  weapons: [...SYNTHETIC_CORE.weapons, gun('Heavy Thumper'), gun('Dock Rifle', { skill: 'Shoulder Arms', damage: '5d6' }), gun('Glow Ray', { type: 'exotic' }), gun('Quay Grenade Launcher', { skill: 'Heavy Weapons' }), gun('No Dice', { damage: undefined }),
    gun('Quay Blade', { type: 'melee', skill: 'Melee Weapon', damage: '3d6', melee_class: 'medium' })],
  armor: [...SYNTHETIC_CORE.armor, { name: 'Dock Plate', sp: 12, penalty: -2, covers: ['head', 'body'], cost: 1 }, { name: 'Light Dock Shell', sp: 9, penalty: 0, covers: ['head', 'body'], cost: 1 }],
  cyberware: [...SYNTHETIC_CORE.cyberware, { name: 'Claw Arm', description: 'Cyberarm Option. A Medium Melee Weapon (4d6 damage, 2 ROF) that folds away.' }],
})) as unknown as BlockCatalog;
const before = JSON.stringify(CATALOG);
const build = (changes: BlockChange[], block = 'Dock Rowdy') => buildGroup({ block, changes, size: { count: 1 } }, CATALOG)!;
const plain = build([]);
const arms = (g: typeof plain) => [g.template.weapons.ranged, g.template.weapons.melee].map((w) => (w.none ? 'none' : `${w.quality} ${w.name}`));
const sp = (n: number) => ({ current: n, max: n });

describe('groupSize', () => {
  it.each<[GroupSize, number]>([
    [{ per_player: 1 }, 1], [{ per_player: 0.5 }, 1], [{ per_player: 1, plus: -2 }, 1], [{ per_player: 0.5, plus: -1 }, 1], [{ per_player: 1, plus: 2 }, 3],
    [{ per_player: 1, at_least: 4 }, 4], [{ per_player: 0.5, at_least: 2 }, 2], [{ per_player: 1, plus: -3, at_least: 2 }, 2], [{ count: 6 }, 6], [{ count: 1 }, 1],
  ])('%j for one player: %i', (size, n) => { expect(groupSize(size)).toBe(n); });
});

describe('a changed block', () => {
  it('without changes is the block', () => {
    expect(plain).toMatchObject({ block: 'Dock Rowdy', name: 'Dock Rowdy', size: 1, changes: [], left_to_gm: [], template: { row: { hp_max: 26, armor: { head: sp(0), body: sp(7) } } } });
    expect(arms(plain)).toEqual(['poor Training Sidearm', 'standard Practice Baton']);
    expect(buildGroup({ block: 'Nobody', size: { count: 1 } }, CATALOG)).toBeNull();
    expect(buildGroup({ block: 'dock rowdies', name: 'Piers Gang', size: { per_player: 1, plus: 2 } }, CATALOG)).toBeNull(); // another word, no guess
    expect(buildGroup({ block: 'Dock Rowdys', name: 'Piers Gang', size: { per_player: 1, plus: 2 } }, CATALOG)).toMatchObject({ name: 'Piers Gang', block: 'Dock Rowdy', size: 3 });
  });

  it.each<[string, BlockChange, string[], string]>([
    ['a gun, named without its quality', { kind: 'replace', item: 'Training Sidearms', with: 'Heavy Thumpers' }, ['standard Heavy Thumper', 'standard Practice Baton'], 'Replace Training Sidearms with Heavy Thumpers'],
    ['a gun, named with it', { kind: 'replace', item: 'Poor Quality Training Sidearm', with: 'Poor Quality H Thumper' }, ['poor Heavy Thumper', 'standard Practice Baton'], 'Replace Poor Quality Training Sidearm with Poor Quality H Thumper'],
    ['a blade', { kind: 'replace', item: 'Practice Baton', with: 'Practice Cleaver' }, ['poor Training Sidearm', 'standard Practice Cleaver'], 'Replace Practice Baton with Practice Cleaver'],
    ['a blade by a gun, which is the one they use', { kind: 'replace', item: 'Practice Baton', with: 'Dock Rifle' }, ['standard Dock Rifle', 'none'], 'Replace Practice Baton with Dock Rifle'],
    ['a blade by a cyberweapon', { kind: 'replace', item: 'Practice Baton', with: 'Claw Arm' }, ['poor Training Sidearm', 'standard Quay Blade'], 'Replace Practice Baton with Claw Arm'],
    ['one more gun, which is the one they use', { kind: 'add', item: 'Dock Rifle' }, ['standard Dock Rifle', 'standard Practice Baton'], 'Add Dock Rifle'],
    ['one gun less', { kind: 'remove', item: 'Training Sidearm' }, ['none', 'standard Practice Baton'], 'Remove Training Sidearm'],
  ])('%s', (_what, change, weapons, text) => {
    const g = build([change]);
    expect(arms(g)).toEqual(weapons);
    expect([g.changes, g.left_to_gm.filter((t) => !t.startsWith('Claw Arm:'))]).toEqual([[text], []]);
    expect(g.template.row).toEqual(plain.template.row);
  });

  it('tells the GM the dice a cyberweapon prints itself, since the fight rolls those of its class', () => {
    const g = build([{ kind: 'add', item: 'Claw Arm' }]);
    expect([g.template.keep.weapons[0], g.changes, g.left_to_gm]).toEqual([{ name: 'Claw Arm', damage: '4d6' }, ['Add Claw Arm'], ['Claw Arm: 4d6 damage']]);
  });

  it('without any weapon says so for both kinds', () => {
    expect(arms(build([{ kind: 'remove', item: 'Training Sidearm' }, { kind: 'remove', item: 'Practice Baton' }]))).toEqual(['none', 'none']);
  });

  it('gets the weapon while its link and its ammunition stay with the GM', () => {
    const linked = build([{ kind: 'replace', item: 'Training Sidearm', with: 'Smartgun Linked Dock Rifles' }]);
    expect([arms(linked)[0], linked.changes, linked.left_to_gm]).toEqual(['standard Dock Rifle', ['Replace Training Sidearm with Smartgun Linked Dock Rifles'], ['Dock Rifles: Smartgun Linked']]);
    const loaded = build([{ kind: 'add', item: 'Dock Rifle with 20 Glow Rounds' }]);
    expect([arms(loaded)[0], loaded.changes, loaded.left_to_gm]).toEqual(['standard Dock Rifle', ['Add Dock Rifle with 20 Glow Rounds'], ['Dock Rifle: with 20 Glow Rounds']]);
  });

  it('counts a weapon as changed only when it is the one they use', () => {
    const second = build([{ kind: 'replace', item: 'Heavy Thumper', with: 'Dock Rifle' }], 'Two Guns');
    expect([arms(second)[0], second.changes, second.left_to_gm]).toEqual(['standard Training Sidearm', [], ['Replace Heavy Thumper with Dock Rifle']]);
    const two = build([{ kind: 'add', item: 'Heavy Thumper' }, { kind: 'add', item: 'Dock Rifle' }]);
    expect([arms(two)[0], two.changes, two.left_to_gm]).toEqual(['standard Dock Rifle', ['Add Dock Rifle'], ['Add Heavy Thumper']]);
  });

  it.each<[string, BlockChange, string, object]>([
    ['heavier armor', { kind: 'replace', item: 'Padded Vest', with: 'Dock Plate' }, 'Dock Rowdy', { armor: { head: sp(12), body: sp(12) }, armor_penalty: -2 }],
    ['armor for part of the body', { kind: 'replace', item: 'Padded Vest', with: 'Padded Cap' }, 'Rust Captain', { armor: { head: sp(7), body: sp(11) }, armor_penalty: -2 }],
  ])('%s', (_what, change, block, row) => {
    const g = build([change], block);
    expect(g.template.row).toEqual({ ...build([], block).template.row, ...row }); // the levels do not move with the penalty
    expect(g.left_to_gm).toEqual([]);
  });

  it('lighter armor takes the penalty along, no armor all of it, no shield the shield', () => {
    const light = build([{ kind: 'replace', item: 'Padded Vest', with: 'L Dock Shell' }], 'Rust Captain').template.row;
    expect(light.armor).toEqual({ head: sp(9), body: sp(9) });
    expect(light).not.toHaveProperty('armor_penalty');
    const bare = build([{ kind: 'remove', item: 'Padded Vest Armor' }, { kind: 'remove', item: 'Riot Board' }], 'Rust Captain');
    expect(bare.template.row.armor).toEqual({ head: sp(0), body: sp(0) });
    expect(bare.template.row).not.toHaveProperty('shield');
    expect(bare.changes).toEqual(['Remove Padded Vest Armor', 'Remove Riot Board']);
  });

  it('sets, adds and swaps a Skill Base', () => {
    // REF 5, DEX 4 of Dock Rowdy; the bases of the block are 9, 6, 2 and 11
    const level = (c: BlockChange) => { const g = build([c]); return [g.template.row.skills, g.changes.length, g.left_to_gm]; };
    const own = plain.template.row.skills!;
    expect(level({ kind: 'skill', skill: 'Crate Hauling', base: 13 })).toEqual([{ ...own, 'Crate Hauling': own['Crate Hauling'] + 2 }, 1, []]);
    expect(level({ kind: 'skill', skill: 'Tide Tables (Old Docks)', base: 8 })).toEqual([{ ...own, 'Tide Tables (Old Docks)': 8 - 3 }, 1, []]); // INT 3
    const { 'Signal Reading': gone, ...rest } = own;
    expect(gone).toBe(3);
    expect(level({ kind: 'swap_skill', skill: 'Signal Reading', with: 'Tide Tables' })).toEqual([{ ...rest, 'Tide Tables': 6 - 3 }, 1, []]);
    // both on the block already: one is left, with the higher base (6 against 13)
    expect(build([{ kind: 'swap_skill', skill: 'Signal Reading', with: 'Tide Tables' }], 'Wire Ghost').template.row.skills).toEqual({ 'Tide Tables': 13 - 7 });
  });

  it('a base equal to the STAT is level 0, which counts', () => {
    const g = build([{ kind: 'skill', skill: 'Signal Reading', base: 3 }]);
    expect([g.template.row.skills, g.changes, g.left_to_gm]).toEqual([{ 'Zero-G Grappling': 5, 'Crate Hauling': 4 }, ['Skill Base of Signal Reading is 3'], []]);
  });

  it('another block takes its place, and the changes go to that one', () => {
    const g = build([{ kind: 'add', item: 'Dock Rifle' }, { kind: 'block', block: 'Glass Twin' }]);
    expect(g).toMatchObject({ block: 'Glass Twin', name: 'Glass Twin', template: { row: { hp_max: 38 } }, changes: ['Use Glass Twin', 'Add Dock Rifle'] });
    expect(buildGroup({ block: 'Dock Rowdy', changes: [{ kind: 'block', block: 'Nobody' }], size: { count: 1 } }, CATALOG)).toBeNull();
  });

  it.each<[BlockChange, string]>([
    [{ kind: 'add', item: 'a cyberweapon of your choice' }, 'Add a cyberweapon of your choice'],
    [{ kind: 'add', item: 'Reflex Tap' }, 'Add Reflex Tap'],
    [{ kind: 'add', item: 'Dock Plate' }, 'Add Dock Plate'],
    [{ kind: 'add', item: 'Glow Ray' }, 'Add Glow Ray'],
    [{ kind: 'add', item: 'Quay Grenade Launcher' }, 'Add Quay Grenade Launcher'],
    [{ kind: 'add', item: 'No Dice' }, 'Add No Dice'],
    [{ kind: 'remove', item: 'Pocket Lamp' }, 'Remove Pocket Lamp'],
    [{ kind: 'remove', item: 'Excellent Quality Training Sidearm' }, 'Remove Excellent Quality Training Sidearm'],
    [{ kind: 'replace', item: 'Dock Rifle', with: 'Heavy Thumper' }, 'Replace Dock Rifle with Heavy Thumper'],
    [{ kind: 'replace', item: 'Practice Baton', with: 'teeth as desired' }, 'Replace Practice Baton with teeth as desired'],
    [{ kind: 'replace', item: 'Padded Vest', with: 'Riot Board' }, 'Replace Padded Vest with Riot Board'],
    [{ kind: 'replace', item: 'Padded Vest', with: 'Dock Rifle' }, 'Replace Padded Vest with Dock Rifle'],
    [{ kind: 'skill', skill: 'Knitting', base: 12 }, 'Skill Base of Knitting is 12'],
    [{ kind: 'skill', skill: 'Signal Reading', base: 2 }, 'Skill Base of Signal Reading is 2'],
    [{ kind: 'swap_skill', skill: 'Tide Tables', with: 'Signal Reading' }, 'Swap Tide Tables for Signal Reading'],
    // names and numbers the row could not hold: the Skill they have stays
    [{ kind: 'swap_skill', skill: 'Signal Reading', with: 'Tide Tables (São Quay)' }, 'Swap Signal Reading for Tide Tables (São Quay)'],
    [{ kind: 'skill', skill: 'Crate Hauling', base: NaN }, 'Skill Base of Crate Hauling is NaN'],
    [{ kind: 'skill', skill: 'Crate Hauling', base: 10.5 }, 'Skill Base of Crate Hauling is 10.5'],
    [{ kind: 'note', text: '  feel   no\u200b pain ' }, 'feel no pain'],
    [{ kind: 'remove', item: '__proto__' }, 'Remove __proto__'],
  ])('%j is the GM’s and changes nothing', (change, text) => {
    const g = build([change]);
    expect([g.changes, g.left_to_gm]).toEqual([[], [text]]);
    expect(g.template).toEqual(plain.template);
  });

  it('says what of the block itself the app cannot use', () => {
    expect(build([], 'Tall Order').left_to_gm).toEqual(['EMP 0', 'Tide Tables 3']);
  });

  it('a member of Trauma Team comes as they are', () => {
    const name = SYN_MEDICAL.find((r) => r.kind === 'team')!.name;
    const g = build([{ kind: 'add', item: 'Dock Rifle' }], name);
    expect([g.block, g.changes, g.left_to_gm]).toEqual([name, [], ['Add Dock Rifle']]);
    expect(g.template).toEqual(build([], name).template);
  });

  it('armor that is gone again is not reported, and its name may say that it is armor', () => {
    const g = build([{ kind: 'replace', item: 'Padded Vest', with: 'Dock Plate Armor' }]);
    expect([g.template.row.armor!.head, g.changes]).toEqual([sp(12), ['Replace Padded Vest with Dock Plate Armor']]);
    const bare = build([{ kind: 'replace', item: 'Padded Vest', with: 'Dock Plate' }, { kind: 'remove', item: 'Dock Plate' }]);
    expect([bare.template.row.armor!.body, bare.changes, bare.left_to_gm]).toEqual([sp(0), ['Remove Dock Plate'], ['Replace Padded Vest with Dock Plate']]);
  });

  it('a full block takes no 41st Skill', () => {
    const full = { ...CATALOG, blocks: [{ ...SYN_STAT_BLOCKS[0], skill_bases: Array.from({ length: 40 }, (_, i) => ({ name: `Tide Tables (Pier ${i})`, base: 6 })) }] } as BlockCatalog;
    const g = buildGroup({ block: 'Dock Rowdy', changes: [{ kind: 'skill', skill: 'Signal Reading', base: 9 }, { kind: 'skill', skill: 'Tide Tables (Pier 3)', base: 9 }], size: { count: 1 } }, full)!;
    expect([g.changes, g.left_to_gm, g.template.row.skills!['Tide Tables (Pier 3)']]).toEqual([['Skill Base of Tide Tables (Pier 3) is 9'], ['Skill Base of Signal Reading is 9'], 6]);
  });

  it('a full block takes no ninth weapon', () => {
    const full = { ...CATALOG, blocks: [{ ...SYN_STAT_BLOCKS[0], weapons: Array.from({ length: 8 }, () => ({ name: 'Practice Baton', damage: '1d6' })) }] } as BlockCatalog;
    const g = buildGroup({ block: 'Dock Rowdy', changes: [{ kind: 'add', item: 'Dock Rifle' }], size: { count: 1 } }, full)!;
    expect([g.changes, g.left_to_gm, g.template.keep.weapons.length]).toEqual([[], ['Add Dock Rifle'], 8]);
  });

  it('never touches the catalog', () => { expect(JSON.stringify(CATALOG)).toBe(before); });
});

describe('what a fight keeps, and what the GM reads', () => {
  const group = (more: Partial<StoredGroup> = {}): StoredGroup => ({ name: 'Piers', block: 'Dock Rowdy', changes: ['Add Dock Rifle'], left_to_gm: [], members: ['a', 'b'], ...more });
  const names: Record<string, string> = { a: 'Piers', b: 'Piers 2' };
  const nameOf = (id: string) => (Object.hasOwn(names, id) ? names[id] : undefined);
  const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v).replace(/[<>]/g, '\\u003c')).length;

  it('reads back what was written, and nothing else', () => {
    expect(readGroups(storedGroups([group()]))).toEqual([group()]);
    for (const bad of [null, undefined, 7, '', '{', '[]', '{"groups":7}', '{"groups":[7,null,{"name":"x"}]}', '{"__proto__":{"groups":[]}}']) expect(readGroups(bad)).toEqual([]);
    const odd = readGroups(JSON.stringify({ groups: [{ ...group(), changes: 'all', left_to_gm: [1, 'kept'], members: [{}, 'a'], extra: 1 }] }));
    expect(odd).toEqual([group({ changes: [], left_to_gm: ['kept'], members: ['a'] })]);
  });

  it('keeps no more than its limits, on writing too', () => {
    const long = 'x'.repeat(5000);
    const many = Array.from({ length: 60 }, () => group({ name: long, block: long, changes: Array(90).fill(long), left_to_gm: Array(90).fill(long), members: Array(90).fill('a') }));
    const kept = readGroups(storedGroups(many));
    expect(kept).toHaveLength(GROUP_LIMITS.groups);
    expect(JSON.parse(storedGroups(many))).toEqual({ groups: kept });
    expect([kept[0].name.length, kept[0].changes.length, kept[0].changes[0].length, kept[0].left_to_gm.length, kept[0].members.length]).toEqual([100, 20, 240, 40, 30]);
  });

  it('tells names, count and changes of those who are still there, the newest first', () => {
    expect(groupsForGM([group(), group({ name: 'Gone', members: ['z'] }), group({ name: 'Late', changes: [], left_to_gm: ['feel no pain'], members: ['b', 'z'] })], nameOf)).toEqual([
      { name: 'Late', stat_block: 'Dock Rowdy', count: 1, members: ['Piers 2'], left_to_gm: ['feel no pain'] },
      { name: 'Piers', stat_block: 'Dock Rowdy', count: 2, members: ['Piers', 'Piers 2'], changes: ['Add Dock Rifle'] },
    ]);
    expect(groupsForGM([], nameOf)).toEqual([]);
  });

  it.each(['𠀀', '<', 'x'])('stays within its bytes with 30 full groups of %s', (c) => {
    const text = c.repeat(240);
    const full = Array.from({ length: 30 }, (_, i) => group({ name: c.repeat(90) + i, block: c.repeat(100), changes: Array(20).fill(text), left_to_gm: Array(40).fill(text), members: ['a'] }));
    const told = groupsForGM(readGroups(storedGroups(full)), () => c.repeat(100));
    expect(size(told)).toBeLessThanOrEqual(GROUP_LIMITS.bytes);
    expect(told[0].name).toBe(c.repeat(90) + 29);
    expect(told.every((g) => g.more)).toBe(true); // each of them lost something
  });

  it('tells as much of a long list as there is room for, and that there is more', () => {
    const [told] = groupsForGM([group({ left_to_gm: Array.from({ length: 40 }, (_, i) => `${i} `.padEnd(240, 'x')) })], nameOf);
    expect([told.more, told.left_to_gm!.length > 20, told.left_to_gm!.length < 40, told.left_to_gm![0].slice(0, 2)]).toEqual([true, true, true, '0 ']);
    expect(size([told])).toBeLessThanOrEqual(GROUP_LIMITS.bytes);
  });
});

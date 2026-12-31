// #637: the rows of the encounter tables: their guard, whether a table is whole, and whom a printed name means. Every name and number here is invented.
import { describe, expect, it } from 'vitest';
import { completeTables, encounterTarget, readyGroups, type EncounterCatalog } from './encounters.js';
import { buildGroup, groupSize } from './encounterGroup.js';
import { CATALOG_VALIDATORS } from '../data/catalogGuards.js';
import { SYN_ENCOUNTERS, SYN_MEDICAL, SYN_NET_ARCHITECTURE, SYN_STAT_BLOCKS, SYNTHETIC_CORE } from '../data/__fixtures__/syntheticCatalog.js';
import { catalogItemKey, precedenceKey, type EncounterRow } from '../types/gamedata.js';

const CATALOG = {
  blocks: [...SYN_STAT_BLOCKS, { ...SYN_STAT_BLOCKS[0], name: 'Pierwalker' }, { ...SYN_STAT_BLOCKS[0], name: 'Glass Cutter' }],
  medical: SYN_MEDICAL, defenses: SYN_NET_ARCHITECTURE,
  weapons: SYNTHETIC_CORE.weapons, armor: SYNTHETIC_CORE.armor, cyberware: SYNTHETIC_CORE.cyberware, skills: SYNTHETIC_CORE.skills,
} as unknown as EncounterCatalog;
const DEFENSE = SYN_NET_ARCHITECTURE.find((r) => r.kind === 'emplaced')!.name;
const row = (table: EncounterRow['table'], from: number, to: number, more: Partial<EncounterRow> = {}): EncounterRow => ({ name: `[EXAMPLE] ${table} ${from}`, table, from, to, title: '[EXAMPLE] Pier', text: '[EXAMPLE] Somebody is here.', ...more });
const ok = CATALOG_VALIDATORS.encounters;

describe('encounters guard', () => {
  const outcomes = [{ from: 1, to: 4, text: '[EXAMPLE] They wave.' }, { from: 5, to: 10, text: '[EXAMPLE] They run.' }];
  const base = row('daytime', 1, 10, { groups: [{ block: 'Dock Rowdies', size: { per_player: 1 } }], follow_up: { outcomes } });
  const group = (g: object) => ({ ...base, groups: [g] });
  it('takes the synthetic rows, each with a name and a key of its own', () => {
    expect(SYN_ENCOUNTERS.filter((r) => !ok(r))).toEqual([]);
    for (const key of [precedenceKey, catalogItemKey]) expect(new Set(SYN_ENCOUNTERS.map((r) => key('encounters', r))).size).toBe(SYN_ENCOUNTERS.length);
  });
  it.each<[string, unknown]>([
    ['no group and no roll', row('evening', 100, 100)], ['a whole row', base], ['two sides', { ...base, sides: 2 }], ['a roll for each side', { ...base, follow_up: { each_side: true, outcomes } }],
    ['a reroll', group({ reroll: true, on: 5 })], ['a fixed number', group({ block: 'X', size: { count: 6 } })], ['a share with everything', group({ block: 'X', size: { per_player: 0.5, plus: -1, at_least: 2 } })], ['no size', group({ block: 'X' })],
    ['every kind of change', group({ block: 'X', name: 'Y', changes: [{ kind: 'replace', item: 'a', with: 'b' }, { kind: 'remove', item: 'a' }, { kind: 'add', item: 'a' }, { kind: 'skill', skill: 'a', base: 10 }, { kind: 'swap_skill', skill: 'a', with: 'b' }, { kind: 'note', text: 'a' }] })],
    ['a die that says nothing about the upper half', { ...base, follow_up: { outcomes: [outcomes[0]] } }],
  ])('takes %s', (_what, r) => { expect(ok(r)).toBe(true); });
  it.each<[string, unknown]>([
    ['another table', { ...base, table: 'noon' }], ['0', { ...base, from: 0 }], ['101', { ...base, to: 101 }], ['a range backwards', { ...base, from: 11 }], ['half a number', { ...base, to: 10.5 }],
    ['a foreign field', { ...base, dv: 3 }], ['a title that is a prototype name', { ...base, title: 'constructor' }], ['no text', { ...base, text: '' }], ['a text over the cap', { ...base, text: 'x'.repeat(4001) }],
    ['three sides', { ...base, sides: 3 }], ['both kinds of sides', { ...base, sides: 2, follow_up: { each_side: true, outcomes } }],
    ['outcomes that overlap', { ...base, follow_up: { outcomes: [outcomes[0], { ...outcomes[1], from: 4 }] } }], ['outcomes in the wrong order', { ...base, follow_up: { outcomes: [...outcomes].reverse() } }], ['no outcome', { ...base, follow_up: { outcomes: [] } }],
    ['an outcome above the die', { ...base, follow_up: { outcomes: [outcomes[0], { ...outcomes[1], to: 11 }] } }], ['an empty list of groups', { ...base, groups: [] }],
    ['neither block nor reroll', group({ size: { count: 1 } })], ['both', group({ block: 'X', reroll: true })], ['a group for an outcome that is not there', group({ block: 'X', on: 2 })], ['a reroll with changes', group({ reroll: true, changes: [{ kind: 'add', item: 'a' }] })],
    ['a size of nobody', group({ block: 'X', size: { count: 0 } })], ['too many', group({ block: 'X', size: { count: 31 } })], ['a third of the players', group({ block: 'X', size: { per_player: 0.3 } })], ['two sizes', group({ block: 'X', size: { count: 1, per_player: 1 } })], ['more by nothing', group({ block: 'X', size: { per_player: 1, plus: 0 } })],
    ['an unknown change', group({ block: 'X', changes: [{ kind: 'explode', item: 'a' }] })], ['a change that names another block', group({ block: 'X', changes: [{ kind: 'block', block: 'Y' }] })], ['a change without its item', group({ block: 'X', changes: [{ kind: 'replace', item: 'a' }] })], ['a change with a foreign field', group({ block: 'X', changes: [{ kind: 'add', item: 'a', count: 2 }] })],
    ['21 changes', group({ block: 'X', changes: Array.from({ length: 21 }, () => ({ kind: 'add', item: 'a' })) })], ['a list', []], ['nothing', null],
  ])('refuses %s', (_what, r) => { expect(ok(r)).toBe(false); });
});

describe('completeTables', () => {
  const whole = [row('evening', 1, 40), row('evening', 41, 41), row('evening', 42, 100)];
  it('knows a whole table, in any order', () => {
    expect(completeTables(whole)).toEqual(['evening']);
    expect(completeTables([...whole].reverse())).toEqual(['evening']);
    expect(completeTables(SYN_ENCOUNTERS)).toEqual(['daytime', 'evening', 'midnight']);
  });
  it.each<[string, EncounterRow[]]>([
    ['a gap', [whole[0], whole[2]]], ['an overlap', [...whole, row('evening', 41, 43)]], ['a start at 2', [row('evening', 2, 40), whole[1], whole[2]]], ['an end at 99', [whole[0], whole[1], row('evening', 42, 99)]], ['nothing', []],
  ])('does not take %s', (_what, rows) => { expect(completeTables(rows)).toEqual([]); });
});

describe('encounterTarget', () => {
  it.each<[string, unknown]>([
    ['Dock Rowdy', { kind: 'block', name: 'Dock Rowdy' }], ['wire ghosts', { kind: 'block', name: 'Wire Ghost' }], ['Pierwalks', { kind: 'block', name: 'Pierwalker' }], ['Rust', { kind: 'block', name: 'Rust Captain' }],
    ['Glass', null], ['Pie', null], ['Pier Walkers', null], ['Trauma Team', { kind: 'team', name: 'Trauma Team' }], [DEFENSE, { kind: 'defense', name: DEFENSE }], ['Moon Folk', null],
  ])('%s', (printed, target) => { expect(encounterTarget(printed, CATALOG)).toEqual(target); });
  it('knows no team and no Defense without their rows', () => {
    const bare = { ...CATALOG, medical: SYN_MEDICAL.filter((r) => r.kind !== 'team'), defenses: SYN_NET_ARCHITECTURE.filter((r) => r.kind !== 'emplaced') };
    expect(['Trauma Team', DEFENSE].map((n) => encounterTarget(n, bare))).toEqual([null, null]);
  });
});

describe('readyGroups', () => {
  const r = row('midnight', 1, 100, {
    follow_up: { outcomes: [{ from: 1, to: 5, text: '[EXAMPLE] A' }, { from: 6, to: 10, text: '[EXAMPLE] B' }] },
    groups: [
      { block: 'Pierwalks', name: 'Watch', size: { per_player: 1, plus: 2 }, changes: [{ kind: 'remove', item: 'Practice Baton' }] },
      { block: 'Rust Captain' }, { block: 'Trauma Team', size: { count: 1 }, on: 1 }, { block: DEFENSE, size: { count: 2 }, on: 6 }, { block: 'Moon Folk', size: { count: 1 } }, { reroll: true, on: 6 },
    ],
  });
  it('gives a spec only for a known block with a size, by the name of its row, and for each member of a team (#639)', () => {
    const [first, ...rest] = readyGroups(r, 1, CATALOG);
    expect(first.spec).toEqual({ block: 'Pierwalker', name: 'Watch', size: { per_player: 1, plus: 2 }, changes: r.groups![0].changes });
    const built = buildGroup(first.spec!, CATALOG)!;
    expect([built.name, built.size, built.changes]).toEqual(['Watch', groupSize({ count: 3 }), ['Remove Practice Baton']]);
    expect(rest.map((g) => [g.group.block, g.target?.kind ?? null, g.spec])).toEqual([['Rust Captain', 'block', undefined], ['Trauma Team', 'team', { block: '[EXAMPLE] Team Doctor', size: { count: 1 } }], ['Trauma Team', 'team', { block: '[EXAMPLE] Team Guard', size: { count: 2 } }], ['Moon Folk', null, undefined]]);
  });
  it('leaves out who belongs to another outcome', () => {
    expect(readyGroups(r, 6, CATALOG).map((g) => g.group.block ?? 'again')).toEqual(['Pierwalks', 'Rust Captain', DEFENSE, 'Moon Folk', 'again']);
    expect(readyGroups(r, null, CATALOG)).toHaveLength(3);
    expect(readyGroups(row('evening', 1, 2), null, CATALOG)).toEqual([]);
  });
});

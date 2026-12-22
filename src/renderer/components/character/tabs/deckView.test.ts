// Issue #252 Phase 2.
import { describe, it, expect } from 'vitest';
import { classifyDeckRow, deckSlots, effectiveDeckLoadout, ownedDecks, programView, showCyberdeckTab, unknownProgramGearCount } from './deckView';
import type { NetrunnerProgram } from '@shared/types/gamedata';
import type { CyberpunkCharacter } from '@shared/types/character';

const ZETATECH: NetrunnerProgram = { name: 'Zetatech Deck', type: 'cyberdeck', cost: 500, slots: 9 };
const deckCatalog = (n: string) => (n === 'Zetatech Deck' ? ZETATECH : undefined);
const empty = () => undefined;
const row = (item_name: string, item_category: string, item_data = '{}') => ({ item_name, item_category, item_data });
const char = (role: string, gear: CyberpunkCharacter['gear']) => ({ name: 'V', role, gear }) as unknown as CyberpunkCharacter;

describe('classifyDeckRow', () => {
  it('cyberware row named like a deck', () => {
    expect(classifyDeckRow(row('Zetatech Deck', 'cyberware'), deckCatalog)).toBeNull();
  });
  it("catalog {name:'Zetatech Deck', type:'cyberdeck'}", () => {
    expect(classifyDeckRow(row('Zetatech Deck', 'programs'), deckCatalog)).toBe('cyberdeck');
  });
  it("empty catalog, {item_category:'programs', item_data:'{\"type\":\"cyberdeck\",\"slots\":7}'}", () => {
    expect(classifyDeckRow(row('D', 'programs', '{"type":"cyberdeck","slots":7}'), empty)).toBe('cyberdeck');
  });
  it("empty catalog, programs row item_data '{\"type\":\"attacker\"}'", () => {
    expect(classifyDeckRow(row('P', 'programs', '{"type":"attacker"}'), empty)).toBe('program');
  });
  it("empty catalog, programs row item_data 'not json'", () => {
    expect(classifyDeckRow(row('P', 'programs', 'not json'), empty)).toBe('program');
  });
  it("empty catalog, programs row item_data '{\"type\":\"__proto__\"}'", () => {
    expect(classifyDeckRow(row('P', 'programs', '{"type":"__proto__"}'), empty)).toBe('program');
  });
  it("empty catalog, item_category 'gear'", () => {
    expect(classifyDeckRow(row('P', 'gear', '{"type":"cyberdeck"}'), empty)).toBeNull();
  });
});

describe('deckSlots / programView', () => {
  it('entry slots 9; no entry, parsed slots 5; neither', () => {
    expect(deckSlots(ZETATECH, {})).toBe(9);
    expect(deckSlots(undefined, { slots: 5 })).toBe(5);
    expect(deckSlots(undefined, {})).toBe(7);
  });
  it("parsed slots 25 or 'x'", () => {
    expect(deckSlots(undefined, { slots: 25 })).toBe(7);
    expect(deckSlots(undefined, { slots: 'x' })).toBe(7);
  });
  it("no entry, parsed {type:'defender', slot_cost:1}; nothing", () => {
    expect(programView(undefined, { type: 'defender', slot_cost: 1 })).toEqual({ type: 'defender', slotCost: 1 });
    expect(programView(undefined, {})).toEqual({ type: null, slotCost: 1 });
  });
  it("no entry, parsed {type:'__proto__'}, {type:'constructor'}, {type:'toString'}, {type:'virus'}", () => {
    for (const type of ['__proto__', 'constructor', 'toString', 'virus']) {
      expect(programView(undefined, { type })).toEqual({ type: null, slotCost: 1 });
    }
  });
});

describe('showCyberdeckTab / unknownProgramGearCount', () => {
  it('role Netrunner', () => {
    expect(showCyberdeckTab(char('Netrunner', []), empty)).toBe(true);
  });
  it("Solo, gear [{name:'X',cost:500,category:'Program'}], empty catalog", () => {
    const c = char('Solo', [{ name: 'X', cost: 500, category: 'Program' }]);
    expect(showCyberdeckTab(c, empty)).toBe(true);
    expect(unknownProgramGearCount(c.gear, empty)).toBe(1);
  });
  it("Solo, gear [{name:'Medkit',cost:50,category:'Gear'}]", () => {
    const c = char('Solo', [{ name: 'Medkit', cost: 50, category: 'Gear' }]);
    expect(showCyberdeckTab(c, empty)).toBe(false);
    expect(unknownProgramGearCount(c.gear, empty)).toBe(0);
  });
  it('Solo, catalog {X: attacker}, gear X category Program', () => {
    const x: NetrunnerProgram = { name: 'X', type: 'attacker', cost: 100, slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 } };
    const lookup = (n: string) => (n === 'X' ? x : undefined);
    const c = char('Solo', [{ name: 'X', cost: 500, category: 'Program' }]);
    expect(showCyberdeckTab(c, lookup)).toBe(false);
    expect(unknownProgramGearCount(c.gear, lookup)).toBe(0);
  });
  it("Solo, string gear 'X', empty catalog", () => {
    const c = char('Solo', ['X']);
    expect(showCyberdeckTab(c, empty)).toBe(false);
    expect(unknownProgramGearCount(c.gear, empty)).toBe(0);
  });
});

// #473 Phase 4: inventory rows count only in the programs category; the tab loadout mirrors jack-in.
describe('classifyDeckRow inventory vs gear-built rows (#473)', () => {
  const X: NetrunnerProgram = { name: 'X', type: 'attacker', cost: 100, slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 } };
  const lookup = (n: string) => (n === 'X' ? X : n === 'Zetatech Deck' ? ZETATECH : undefined);
  it('an inventory gear row named after a catalog program is not a program', () => {
    expect(classifyDeckRow(row('X', 'gear'), lookup)).toBeNull();
    expect(classifyDeckRow(row('X', 'weapon'), lookup)).toBeNull();
  });
  it("a gear-built row (item_category '') named after a catalog deck is still a cyberdeck", () => {
    expect(classifyDeckRow(row('Zetatech Deck', ''), lookup)).toBe('cyberdeck');
    expect(classifyDeckRow(row('X', ''), lookup)).toBe('program');
    expect(classifyDeckRow(row('Unknown', ''), lookup)).toBeNull();
  });
  it('an unpriced programs row is classified from its item_data, never the catalog', () => {
    const r = { ...row('Zetatech Deck', 'programs', '{"type":"attacker"}'), item_key: 'unpriced:programs:Zetatech Deck' };
    expect(classifyDeckRow(r, lookup)).toBe('program');
  });
});

describe('effectiveDeckLoadout (#473)', () => {
  const A: NetrunnerProgram = { name: 'A', type: 'booster', cost: 100, slot_cost: 1 };
  const B: NetrunnerProgram = { name: 'B', type: 'defender', cost: 100, slot_cost: 1 };
  const T: NetrunnerProgram = { name: 'T', type: 'booster', cost: 100, slot_cost: 1, source: 'template' };
  const catalog = new Map<string, NetrunnerProgram>([['A', A], ['B', B], ['T', T], ['Zetatech Deck', ZETATECH]]);
  const lookup = (n: string) => catalog.get(n);
  const prog = (name: string, equipped: number, item_key = `programs:${name}`) =>
    ({ item_name: name, item_category: 'programs', item_data: '{}', item_key, equipped });
  const rows = [prog('B', 1), prog('A', 1), prog('Gone', 1, 'unpriced:programs:Gone'), prog('A', 0), prog('T', 1)];

  it('the loadout entry for the deck wins', () => {
    expect(effectiveDeckLoadout([{ deck: 'Zetatech Deck', programs: ['A'] }], 'Zetatech Deck', false, 2, rows, lookup)).toEqual(['A']);
  });
  it('an entry names only owned copies: a sold program, or a second copy of one owned row, is left out', () => {
    const entry = (programs: string[]) => [{ deck: 'Zetatech Deck', programs }];
    const owned = [prog('A', 0), prog('B', 0)];
    expect(effectiveDeckLoadout(entry(['Sold', 'B', 'A', 'A']), 'Zetatech Deck', true, 1, owned, lookup)).toEqual(['B', 'A']);
    expect(effectiveDeckLoadout(entry(['A', 'A']), 'Zetatech Deck', true, 1, [prog('A', 0), prog('A', 0)], lookup)).toEqual(['A', 'A']);
  });
  it('a single unequipped deck with no entry: the equipped resolving programs, in row order, unpriced skipped', () => {
    expect(effectiveDeckLoadout([], 'Zetatech Deck', false, 1, rows, lookup)).toEqual(['B', 'A']);
  });
  it('an equipped deck with no entry among two: the equipped rows', () => {
    expect(effectiveDeckLoadout([{ deck: 'Other', programs: ['B'] }], 'Zetatech Deck', true, 2, rows, lookup)).toEqual(['B', 'A']);
  });
  it('an unequipped deck among two: nothing, even when the other deck has an entry', () => {
    expect(effectiveDeckLoadout([{ deck: 'Other', programs: ['B'] }], 'Zetatech Deck', false, 2, rows, lookup)).toEqual([]);
  });
});

describe('decks owned now (#658)', () => {
  const NEW: NetrunnerProgram = { name: 'New Deck', type: 'cyberdeck', cost: 100, slots: 7 };
  const lookup = (n: string) => (n === 'Zetatech Deck' ? ZETATECH : n === 'New Deck' ? NEW : undefined);
  const deckRow = (name: string, equipped = 0) => ({ ...row(name, 'programs'), item_key: `programs:${name}`, equipped });
  const created = char('Solo', [{ name: 'Zetatech Deck', cost: 0, category: 'Tools' }]);

  it('the tab follows the inventory rows when there are any to read', () => {
    expect(showCyberdeckTab(char('Solo', []), lookup, [deckRow('New Deck')])).toBe(true);
    expect(showCyberdeckTab(created, lookup, [])).toBe(false);
    expect(showCyberdeckTab(created, lookup, [row('Zetatech Deck', 'gear')])).toBe(false);
    expect(showCyberdeckTab(char('Netrunner', []), lookup, [])).toBe(true);
  });
  it('without rows the creation gear decides', () => {
    expect(showCyberdeckTab(created, lookup)).toBe(true);
  });
  it('ownedDecks: the bought deck, not the sold one', () => {
    expect(ownedDecks([deckRow('New Deck')], created.gear, lookup)).toEqual(['New Deck']);
  });
  it('ownedDecks: equipped first, a repeated name once', () => {
    expect(ownedDecks([deckRow('New Deck'), deckRow('Zetatech Deck', 1), deckRow('New Deck')], [], lookup)).toEqual(['Zetatech Deck', 'New Deck']);
  });
  it('ownedDecks: a deck the catalog lacks is not offered (jack-in would load nothing), even when equipped', () => {
    const lost = { ...deckRow('Lost Deck', 1), item_data: '{"type":"cyberdeck"}' };
    expect(ownedDecks([lost, deckRow('New Deck')], [], lookup)).toEqual(['New Deck']);
  });
  it('ownedDecks: [] while the rows are not there; the gear without a character id', () => {
    expect(ownedDecks([], created.gear, lookup)).toEqual([]);
    expect(ownedDecks(undefined, ['Zetatech Deck', ...(created.gear ?? []), 'Rope'], lookup)).toEqual(['Zetatech Deck']);
    expect(ownedDecks(undefined, undefined, lookup)).toEqual([]);
  });
});

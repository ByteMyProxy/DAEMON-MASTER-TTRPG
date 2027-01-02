// Issue #252 Phase 2.
import { describe, it, expect } from 'vitest';
import { classifyDeckRow, deckLabels, jackInDecks, programView, showCyberdeckTab, unknownProgramGearCount } from './deckView';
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

describe('programView', () => {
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
    expect(showCyberdeckTab({ ...char('Solo', []), role: 'Solo', role_ability_rank: 4, role_ranks: [{ role: 'Netrunner', gains: Array.from({ length: 4 }, () => ({})) }, { role: 'Solo', gains: Array.from({ length: 4 }, () => ({})) }] }, empty)).toBe(true); // #503
    expect(showCyberdeckTab(char('Solo', []), empty)).toBe(false);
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

// #473 Phase 4: inventory rows count only in the programs category.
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
  const decks = (rows: Parameters<typeof jackInDecks>[0], gear: CyberpunkCharacter['gear'] = []) => jackInDecks(rows, gear, lookup, () => undefined);
  const inv = (id: string, name: string, equipped = 0, item_data = '{}') =>
    ({ ...deckRow(name, equipped), id, item_data, quantity: 1, slot: null, acquired_at: id });

  it('jackInDecks: the bought deck by its row, not the sold one', () => {
    expect(decks([inv('n', 'New Deck')], created.gear)).toEqual([{ id: 'n', label: 'New Deck' }]);
  });
  it('jackInDecks: equipped first, two of one name numbered', () => {
    expect(decks([inv('a', 'New Deck'), inv('b', 'Zetatech Deck', 1), inv('c', 'New Deck')])).toEqual([
      { id: 'b', label: 'Zetatech Deck' }, { id: 'a', label: 'New Deck #1' }, { id: 'c', label: 'New Deck #2' },
    ]);
  });
  it('jackInDecks: not a deck the catalog lacks, nor one in an arm without a working option', () => {
    expect(decks([inv('x', 'Lost Deck', 1, '{"type":"cyberdeck"}'), inv('y', 'New Deck', 0, '{"in_cyberarm":"left"}'), inv('z', 'New Deck')]))
      .toEqual([{ id: 'z', label: 'New Deck' }]);
  });
  it('jackInDecks: [] without rows to show; the gear by name without a character id', () => {
    expect(decks([], created.gear)).toEqual([]);
    expect(decks(undefined, ['Zetatech Deck', ...(created.gear ?? []), 'Rope'])).toEqual([{ id: 'Zetatech Deck', label: 'Zetatech Deck' }]);
    expect(decks(undefined, undefined)).toEqual([]);
  });
  it('deckLabels names the arm', () => {
    const row = { ...inv('a', 'New Deck'), slot: null };
    expect(deckLabels([{ row, side: 'left' }, { row, side: null }])).toEqual(['New Deck (left Cyberarm)', 'New Deck']);
  });
});

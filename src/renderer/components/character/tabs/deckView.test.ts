// Issue #252 Phase 2.
import { describe, it, expect } from 'vitest';
import { classifyDeckRow, deckSlots, programView, showCyberdeckTab, unknownProgramGearCount } from './deckView';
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

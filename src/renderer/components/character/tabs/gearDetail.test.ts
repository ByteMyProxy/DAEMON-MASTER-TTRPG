// Issue #252 Phase 2. Category literal is the normalised 'weapon' (A8).
import { describe, it, expect } from 'vitest';
import { detailStatRows, safeParseItemData, detailDescription, armorSlotChoice, detailRules } from './gearDetail';

const pairs = (rows: { label: string; value: string }[]) => rows.map(r => [r.label, r.value]);

describe('detailStatRows', () => {
  it("weapon, no entry, parsed {damage:'2d6',rof:2,magazine:12,skill:'Handgun',concealable:true}", () => {
    expect(pairs(detailStatRows('weapon', undefined, { damage: '2d6', rof: 2, magazine: 12, skill: 'Handgun', concealable: true })))
      .toEqual([['Damage', '2d6'], ['ROF', '2'], ['Magazine', '12'], ['Skill', 'Handgun'], ['Conceal', 'Yes']]);
  });
  it("weapon, no entry, wizard-seeded parsed {name:'X',type:'ranged',damage:'3d6',equipped:true}", () => {
    expect(pairs(detailStatRows('weapon', undefined, { name: 'X', type: 'ranged', damage: '3d6', equipped: true })))
      .toEqual([['Damage', '3d6']]);
  });
  it("weapon entry {damage:'2d6',rof:2,skill:'Handgun',concealable:true}, parsed {damage:'9d9'}", () => {
    expect(pairs(detailStatRows('weapon', { damage: '2d6', rof: 2, skill: 'Handgun', concealable: true }, { damage: '9d9' })))
      .toEqual([['Damage', '2d6'], ['ROF', '2'], ['Skill', 'Handgun'], ['Conceal', 'Yes']]);
  });
  it("weapon entry without skill/concealable {damage:'2d6',rof:1}", () => {
    expect(pairs(detailStatRows('weapon', { damage: '2d6', rof: 1 }, {}))).toEqual([['Damage', '2d6'], ['ROF', '1']]);
  });
  it("weapon entry {damage:'2d6',rof:1,concealable:false}", () => {
    expect(pairs(detailStatRows('weapon', { damage: '2d6', rof: 1, concealable: false }, {})))
      .toEqual([['Damage', '2d6'], ['ROF', '1'], ['Conceal', 'No']]);
  });
  // #359 Phase 3: catalog armor penalty is stored as -10..0 (ARMOR_SCHEMA); a legacy positive value prints the same
  it('armor penalty -2 prints -2 REF/DEX/MOVE', () => {
    expect(pairs(detailStatRows('armor', { sp: 11, penalty: -2 }, {}))).toEqual([['SP', '11'], ['Penalty', '-2 REF/DEX/MOVE']]);
  });
  it('armor penalty 2 (legacy positive) prints -2 REF/DEX/MOVE', () => {
    expect(pairs(detailStatRows('armor', { sp: 11, penalty: 2 }, {}))).toEqual([['SP', '11'], ['Penalty', '-2 REF/DEX/MOVE']]);
  });
  it('armor penalty 0 adds no penalty row', () => {
    expect(pairs(detailStatRows('armor', { sp: 11, penalty: 0 }, {}))).toEqual([['SP', '11']]);
  });
  it("armor, no entry, parsed {sp:11,covers:['head','body'],penalty:0}", () => {
    expect(pairs(detailStatRows('armor', undefined, { sp: 11, covers: ['head', 'body'], penalty: 0 })))
      .toEqual([['SP', '11'], ['Covers', 'head / body']]);
  });
  it("armor, no entry, parsed {sp:'11',covers:'head'}", () => {
    expect(detailStatRows('armor', undefined, { sp: '11', covers: 'head' })).toEqual([]);
  });
  it("cyberware, no entry, parsed {humanity_loss:'0',install:'mall',type:'neuralware'}", () => {
    expect(pairs(detailStatRows('cyberware', undefined, { humanity_loss: '0', install: 'mall', type: 'neuralware' })))
      .toEqual([['Hum. Loss', 'None'], ['Install', 'mall'], ['Type', 'neuralware']]);
  });
  it('programs, no entry, parsed {slot_cost:1,stats:{atk:2,def:0,rez:0}}', () => {
    expect(pairs(detailStatRows('programs', undefined, { slot_cost: 1, stats: { atk: 2, def: 0, rez: 0 } })))
      .toEqual([['Slots', '1'], ['ATK', '2']]);
  });
  it('other category', () => {
    expect(detailStatRows('gear', undefined, { damage: '2d6', sp: 11 })).toEqual([]);
  });
});

describe('safeParseItemData / detailDescription', () => {
  it("'not json'; '[1]'; '{\"__proto__\":{\"x\":1}}'", () => {
    expect(safeParseItemData('not json')).toEqual({});
    const arr = safeParseItemData('[1]');
    expect(typeof arr).toBe('object');
    expect(Object.prototype.hasOwnProperty.call(arr, '__proto__')).toBe(false);
    const proto = safeParseItemData('{"__proto__":{"x":1}}');
    expect(Object.prototype.hasOwnProperty.call(proto, '__proto__')).toBe(false);
    expect((proto as { x?: unknown }).x).toBeUndefined();
  });
  it("programs entry {description:'D'}; no entry, parsed {description:'P'}", () => {
    expect(detailDescription({ description: 'D' }, {})).toBe('D');
    expect(detailDescription(undefined, { description: 'P' })).toBe('P');
  });
});

it('detailRules (#598): only of the live exotic row', () => {
  expect(detailRules({ type: 'exotic', exotic_rules: { no_aimed: true } })).toEqual(['No Aimed Shots']);
  for (const entry of [undefined, { type: 'ranged', exotic_rules: { no_aimed: true } }, { type: 'exotic' }]) expect(detailRules(entry)).toEqual([]);
});

describe('armorSlotChoice (#270)', () => {
  it('catalog is_set wins over stored covers-both without is_set -> fixed', () => {
    expect(armorSlotChoice({ covers: ['head', 'body'] }, { is_set: true, covers: ['head', 'body'] })).toBe('fixed');
  });
  it('no catalog entry: stored covers head and body -> either', () => {
    expect(armorSlotChoice({ covers: ['head', 'body'] }, undefined)).toBe('either');
  });
  it('catalog covers head and body wins over stored body-only -> either', () => {
    expect(armorSlotChoice({ covers: ['body'] }, { covers: ['head', 'body'] })).toBe('either');
  });
  it('catalog covers head only wins over stored covers-both -> fixed', () => {
    expect(armorSlotChoice({ covers: ['head', 'body'] }, { covers: ['head'] })).toBe('fixed');
  });
  it('no catalog entry: stored is_set -> fixed', () => {
    expect(armorSlotChoice({ is_set: true }, undefined)).toBe('fixed');
  });
  it('catalog entry with neither valid covers nor is_set -> fixed, stored covers ignored', () => {
    expect(armorSlotChoice({ covers: ['head', 'body'] }, { name: '[EXAMPLE] Plate', covers: ['arms'] })).toBe('fixed');
    expect(armorSlotChoice({ covers: ['head', 'body'] }, { name: '[EXAMPLE] Plate' })).toBe('fixed');
  });
});

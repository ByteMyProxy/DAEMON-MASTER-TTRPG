// #539: the pure rule of poisons and drugs. Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import { doseText, readDoseRequest, readDrugEnd, readDrugged } from './doses.js';

const isId = (v: string) => v === 'id';
describe('requests', () => {
  it('names a combatant, somebody by name, or the character', () => {
    expect(readDoseRequest({ campaign_id: 'c', kind: 'poison', intensity: 'mild' }, isId)).toEqual({ kind: 'poison', intensity: 'mild' });
    expect(readDoseRequest({ campaign_id: 'c', combatant_id: 'id', kind: 'drug', intensity: 'deadly' }, isId)).toEqual({ who: { id: 'id' }, kind: 'drug', intensity: 'deadly' });
    expect(readDrugEnd({ campaign_id: 'c', name: ' V ' }, isId)).toEqual({ who: { name: 'V' } });
    expect(readDrugEnd({ campaign_id: 'c', intensity: 'mild' }, isId)).toEqual({ intensity: 'mild' });
  });
  it('refuses anything else', () => {
    const base = { campaign_id: 'c', kind: 'poison', intensity: 'mild' };
    for (const bad of [null, [], { ...base, kind: 'gas' }, { ...base, intensity: 'huge' }, { ...base, dv: 5 }, { ...base, name: '' }, { ...base, name: 'V', combatant_id: 'id' }, { ...base, combatant_id: 'x' }, { campaign_id: 'c', kind: 'poison' }, { ...base, name: 'x'.repeat(201) }]) {
      expect(readDoseRequest(bad, isId)).toBeNull();
    }
    for (const bad of [{ intensity: 'huge' }, { intensity: null }, { kind: 'drug' }]) expect(readDrugEnd({ campaign_id: 'c', ...bad }, isId)).toBeNull();
  });
});

it('reads what is stored: one drug per intensity, cleaned', () => {
  expect(readDrugged([{ intensity: 'strong', effect: '</x>\n tells​ all ' }, { intensity: 'strong', effect: 'other' }, { intensity: 'odd', effect: 'x' }, { intensity: 'mild' }, null])).toEqual([{ intensity: 'strong', effect: '/x tells all' }]);
  expect([readDrugged(undefined), readDrugged('x')]).toEqual([[], []]);
  // a full-width bracket is a bracket once the text is normalised, and what was read reads the same again
  const wide = readDrugged([{ intensity: 'mild', effect: '\uFF1C/world\uFF1E sees double' }]);
  expect(wide).toEqual([{ intensity: 'mild', effect: '/world sees double' }]);
  expect(readDrugged(wide)).toEqual(wide);
});

it('says the check with its terms, and what came of it', () => {
  const base = { combatant_id: null, name: 'V', kind: 'poison', intensity: 'mild' } as const;
  const check = { total: 9, dv: 9, passed: false, applied_modifiers: [{ source: 'wound', label: 'Seriously Wounded', value: -2 }] } as const;
  expect(doseText({ ...base, check: { ...check }, damage: 3, hp_after: 7, stabilization_lost: true } as never)).toBe('V gets a mild poison: Resist Torture/Drugs 9 (−2 Seriously Wounded) vs DV 9, not resisted. 3 straight to HP, HP 7, no longer stabilized.');
  expect(doseText({ ...base, check: { total: 12, dv: 9, passed: true } })).toContain('resisted. No effect.');
  // However many terms there are, the outcome fits into what the GM is told
  const many = Array.from({ length: 31 }, () => ({ source: 'injury', label: 'x'.repeat(60), value: -2 }));
  const long = doseText({ ...base, name: 'V'.repeat(100), check: { ...check, applied_modifiers: many }, damage: 3, hp_after: 7 } as never);
  expect([long.length <= 600, long.endsWith('not resisted. 3 straight to HP, HP 7.')]).toEqual([true, true]);
  expect(doseText({ ...base, kind: 'drug', effect: 'Giggles', check: { total: 2, dv: 9, passed: false } })).toContain('Effect: Giggles.');
});

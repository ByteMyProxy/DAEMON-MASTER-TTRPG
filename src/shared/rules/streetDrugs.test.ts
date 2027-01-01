// #611: street drugs (Core Rulebook PDF p.228, p.353, p.358). Invented [EXAMPLE] drugs; the wording is the one the app reads.
import { EVENT_NAME_MAX } from './livingEvents.js';
import { describe, expect, it } from 'vitest';
import { DRUG_ERRORS, DRUG_LIMITS, afterHours, dosedText, drugOverText, isAirhypo, readActiveDrugs, readDrugOver, readDrugRequest, readStreetDrug, withDose } from './streetDrugs.js';

const text = (hours: string, dv: string) => `Primary Effect: Lasts ${hours}. [EXAMPLE] The user hums. For the duration of the Primary Effect, they hum. Secondary Effect (${dv}): [EXAMPLE] They hum on, unlike in the Primary Effect.`;
const ID = '11111111-1111-4111-8111-111111111111';
const isId = (v: string) => v === ID;

describe('readStreetDrug', () => {
  it('reads how long it lasts and the DV of the Secondary Effect', () => {
    expect(readStreetDrug(text('3 Hours', 'DV13'))).toEqual({ hours: 3, dv: 13 });
    expect(readStreetDrug(text('1 Hour', 'DV 9'))).toEqual({ hours: 1, dv: 9 });
  });
  it.each([
    ['no duration', text('a while', 'DV13')], ['no DV', text('3 Hours', 'hard')], ['two durations', `${text('3 Hours', 'DV13')} Primary Effect: Lasts 5 Hours.`],
    ['two DVs', `${text('3 Hours', 'DV13')} Secondary Effect (DV15)`], ['0 hours', text('0 Hours', 'DV13')], ['a month', text('700 Hours', 'DV13')], ['DV 0', text('3 Hours', 'DV0')],
    ['no text', undefined], ['other gear', '[EXAMPLE] A lamp. Lasts 3 Hours.'],
  ])('%s: nothing is guessed (#252)', (_name, description) => { expect(readStreetDrug(description)).toBeNull(); });
  it('takes no long over a hostile text', () => {
    const start = performance.now();
    for (const t of ['Primary Effect: '.repeat(1e5), 'Secondary Effect (DV'.repeat(1e5), ' '.repeat(1e6)]) { readStreetDrug(t); isAirhypo(t); }
    expect(performance.now() - start).toBeLessThan(200);
  });
});

it('isAirhypo: by what its text says, not by its name', () => {
  const says = '[EXAMPLE] Gives a single dose of a desired drug to a willing target, or as a Melee Weapon Attack to an unwilling target.';
  expect(isAirhypo(says)).toBe(true);
  for (const other of [undefined, 'An Airhypo.', says.replace('unwilling', 'willing')]) expect(isAirhypo(other)).toBe(false);
});

describe('the list of a character', () => {
  it('another dose adds its whole duration; another drug is counted apart', () => {
    const one = withDose([], 'Hum', 4) as { name: string; hours_left: number }[];
    const two = withDose([{ ...one[0], hours_left: 1 }], 'HUM', 4);
    expect(two).toEqual([{ name: 'Hum', hours_left: 5 }]);
    expect(withDose(two as never, 'Zing', 24)).toEqual([{ name: 'Hum', hours_left: 5 }, { name: 'Zing', hours_left: 24 }]);
  });
  it('refuses what it could not store', () => {
    const full = Array.from({ length: DRUG_LIMITS.active }, (_, i) => ({ name: `D${i}`, hours_left: 1 }));
    expect(withDose(full, 'Hum', 4)).toBe(DRUG_ERRORS.FULL);
    expect(withDose(full, 'd3', 4)).toHaveLength(DRUG_LIMITS.active);
    expect(withDose([{ name: 'Hum', hours_left: DRUG_LIMITS.hours - 3 }], 'Hum', 4)).toBe(DRUG_ERRORS.TOO_LONG);
  });
  it('reads anything stored', () => {
    expect(readActiveDrugs([{ name: ' <b>Hum</b>\n', hours_left: 2 }, { name: 'b hum /b', hours_left: 0 }, { name: '', hours_left: 2 }, { name: 'X', hours_left: 1.5 }, { name: 'Y', hours_left: 9999 }, null, 'Z', { name: 'Zing', hours_left: 1 }, { name: 'ZING', hours_left: 7 }]))
      .toEqual([{ name: 'b Hum /b', hours_left: 2 }, { name: 'Zing', hours_left: 1 }]);
    for (const junk of [undefined, null, {}, 'x', 7]) expect(readActiveDrugs(junk)).toEqual([]);
  });
  it('#614: Humanity above what the app counts is capped, never forgotten', () => {
    const held = (humanity: unknown) => readActiveDrugs([{ name: 'Hum', hours_left: 2, humanity }])[0].humanity;
    expect([held(3), held(1000), held(1001), held(0), held(-1), held(1.5), held('3')]).toEqual([3, 1000, 1000, undefined, undefined, undefined, undefined]);
  });
  it('ends them in the order in which they end', () => {
    const list = [{ name: 'A', hours_left: 24 }, { name: 'B', hours_left: 4 }, { name: 'C', hours_left: 30 }];
    expect(afterHours(list, 24)).toEqual({ over: [list[1], list[0]], left: [{ name: 'C', hours_left: 6 }] });
    expect(afterHours(list, 3).over).toEqual([]);
  });
});

it('requests: strict', () => {
  const read = (body: unknown) => readDrugRequest(body, isId);
  expect(read({ campaign_id: 'c', item_id: ID })).toEqual({ item: ID });
  expect(read({ item_id: ID, patient_id: ID })).toEqual({ item: ID, patient: ID });
  expect(read({ name: ' Hum ' })).toEqual({ name: 'Hum' });
  for (const bad of [null, [], {}, { item_id: 'x' }, { item_id: ID, patient_id: 'x' }, { item_id: ID, name: 'Hum' }, { name: '' }, { name: 'x'.repeat(201) }, { name: 7 }, { item_id: ID, hours: 3 }]) expect(read(bad), JSON.stringify(bad)).toBeNull();
  expect([readDrugOver({ campaign_id: 'c', name: 'Hum' }, isId), readDrugOver({ name: 'Hum', combatant_id: ID }, isId), readDrugOver({ name: 'Hum', combatant_id: 1 }, isId), readDrugOver({ name: 'Hum', x: 1 }, isId), readDrugOver({}, isId)]).toEqual([{ name: 'Hum' }, { name: 'Hum', combatant: ID }, null, null, null]);
});

it('texts', () => {
  expect(dosedText({ name: 'V', drug: 'Hum', hours_left: 1 })).toBe('V is on Hum now: the Primary Effect lasts 1 hour.');
  expect(dosedText({ name: 'Ganger', drug: 'Hum' })).toBe('Ganger is on Hum now.');
  expect(drugOverText({ drug: 'Hum', dv: 13, check: { total: 14, passed: true } })).toBe('Hum wears off. Secondary Effect: WILL + Resist Torture/Drugs 14 vs DV 13, resisted.');
  expect(drugOverText({ drug: 'Hum', dv: 13, check: { total: 13, passed: false }, addicted: 'new' })).toContain('failed. Addicted to Hum until therapy.');
  expect(drugOverText({ drug: 'Hum', check: null, clean: true, addicted: 'already' })).toContain('less than a year after therapy. Still addicted to Hum.');
  expect(drugOverText({ drug: 'Hum', check: null })).toContain('Settle it at the table');
  expect(drugOverText({ drug: 'Hum', dv: 1, check: { total: 1, passed: false }, addicted: 'full' })).toContain('note it yourself');
});

it('the longest name still leaves room for the addiction', () => {
  const text = drugOverText({ drug: 'x'.repeat(100), dv: 40, check: { total: -20, passed: false }, addicted: 'full' });
  expect([text.length <= EVENT_NAME_MAX, text.endsWith('note it yourself.')]).toEqual([true, true]);
});

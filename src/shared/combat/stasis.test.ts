// #540: the pure rule of stasis gear (Core Rulebook PDF p.353-354). Invented [EXAMPLE] texts.
import { SYN_PUMP, SYN_TANK } from '../data/__fixtures__/syntheticCatalog.js';
import { chargesLeft, deviceText, isDeviceBroken, readStasis, readStasisGear, readStasisRequest, stasisIn, stasisLevel, stasisLine, stasisText } from './stasis.js';

const PUMP = { kind: 'pump', hp: 9, charges: 2, hours: 24, refuel_eb: 40 } as const;
const TANK = { kind: 'tank', hp: 20, dv: 12, healing: 2 } as const;
const ID = '11111111-1111-4111-8111-111111111111';

it('reads a device from its text, and nothing from one that leaves something out', () => {
  expect(readStasisGear(SYN_PUMP.description)).toEqual(PUMP);
  expect(readStasisGear(SYN_TANK.description)).toEqual(TANK);
  expect(readStasisGear(SYN_PUMP.description.replace('up to a day', 'up to a week'))).toMatchObject({ hours: 168 });
  expect(readStasisGear(SYN_PUMP.description.replace('40eb', '1,040eb'))).toMatchObject({ refuel_eb: 1040 });
  for (const [from, to] of [['up to a day', 'for a while'], ['9 HP', 'many HP'], ['9 HP', '0 HP'], ['2 charges', 'charges'], ['40eb', 'little'], ['cannot operate', 'can operate']]) {
    expect([from, readStasisGear(SYN_PUMP.description.replace(from, to))]).toEqual([from, null]);
  }
  for (const [from, to] of [['DV12', 'DV99'], ['double', 'triple'], ['Medical Tech Check', 'Check']]) expect([from, readStasisGear(SYN_TANK.description.replace(from, to))]).toEqual([from, null]);
  for (const raw of [undefined, null, 5, {}, '', 'x'.repeat(100_000)]) expect(readStasisGear(raw)).toBeNull();
});

it('charges: full without a mark, never more than the device takes', () => {
  expect([chargesLeft('{}', PUMP), chargesLeft('{"stasis_charges":0}', PUMP), chargesLeft('{"stasis_charges":7}', PUMP), chargesLeft('nonsense', PUMP), chargesLeft('{}', TANK)]).toEqual([2, 0, 2, 2, 0]);
  expect([isDeviceBroken('{"stasis_broken":true}'), isDeviceBroken('{"stasis_broken":1}'), isDeviceBroken(null)]).toEqual([true, false, false]);
});

it('a stay: written and read back; whatever does not fit is none', () => {
  const stay = stasisIn(PUMP, '<Chill\u200b Case>', ID);
  expect(stay).toEqual({ kind: 'pump', name: 'Chill Case', hp: 9, max: 9, item: ID, hours: 24 });
  expect(readStasis(JSON.parse(JSON.stringify(stay)))).toEqual(stay);
  expect(readStasis(stasisIn(TANK, 'Chill Vat'))).toEqual({ kind: 'tank', name: 'Chill Vat', hp: 20, max: 20, healing: 2 });
  for (const wrong of [{ hp: 0 }, { hp: 10 }, { max: 1000 }, { hours: undefined }, { kind: 'fridge' }, { name: ' ' }]) expect(readStasis({ ...stay, ...wrong })).toBeNull();
  expect(readStasis({ ...stay, item: 'x' })).not.toHaveProperty('item');
  expect([stasisLine(stay), stasisLine({ ...stay, hours: 5 }), stasisLine({ ...stay, hours: 1 }), stasisLine({ ...stay, hours: 60 })].map((t) => t.split(', ').at(-1))).toEqual(['1 day left', '5 hours left', '1 hour left', '2 days left']);
});

it('the level: what is stored wins, a typed one goes up to the Rank', () => {
  expect([stasisLevel(3, 9, 4), stasisLevel(0, 2, 4), stasisLevel(undefined, 4, 4), stasisLevel(undefined, 5, 4), stasisLevel(undefined, 0, 4), stasisLevel(undefined, undefined, 4), stasisLevel(undefined, 10, undefined)]).toEqual([3, 2, 4, null, null, null, 10]);
});

it('the request: one device, one operator, known fields only', () => {
  expect(readStasisRequest({ campaign_id: ID, item_id: ID.toUpperCase() })).toEqual({ item: ID });
  expect(readStasisRequest({ gear: 'tank', treater_id: ID, actor_tech: 6, skill_level: 3, patient_id: ID, willing: true })).toEqual({ gear: 'tank', treater: ID, tech: 6, level: 3, patient: ID, willing: true });
  for (const wrong of [{}, { gear: 'pump', item_id: ID }, { gear: 'box' }, { item_id: 'x' }, { gear: 'pump', treater_id: ID, combatant_id: ID }, { gear: 'pump', actor_tech: 0 }, { gear: 'pump', skill_level: 11 }, { gear: 'pump', willing: false }, { gear: 'pump', dv: 1 }, null, []]) expect(readStasisRequest(wrong)).toBeNull();
});

it('texts', () => {
  expect(stasisText({ patient: 'V', by: 'Doc', device: 'Chill Case', success: true })).toBe('Doc puts V into a Chill Case: in stasis.');
  expect(stasisText({ patient: 'V', by: 'Doc', device: 'Chill Vat', success: false, roll: 9, dv: 12, applied_modifiers: [{ source: 'wound', label: 'Seriously Wounded', value: -2 }] })).toBe('Doc puts V into a Chill Vat: Medical Tech 9 (Seriously Wounded -2) vs DV 12: it does not work.');
  expect(deviceText({ name: 'Chill Case', hp_before: 9, hp_after: 0, destroyed: true })).toBe('Chill Case takes it: HP 9 → 0, destroyed: they are out of stasis.');
});

// #537: the pure part of the hazards. Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import { breathLeft, breathUntil, fireDamage, hazardDice, isVacuumLoss, readDice, readHazardRequest, vacuumKills, withoutVacuum, withVacuum } from './hazards.js';
import { readConditions } from './grapple.js';
import { SYN_HAZARDS } from '../data/__fixtures__/syntheticCatalog.js';

const read = (body: object, end = false) => readHazardRequest({ campaign_id: 'x', ...body }, (v) => v === 'id', end);

describe('readHazardRequest', () => {
  it('takes one combatant, by id or by name, with the level its hazard needs', () => {
    expect(read({ combatant_id: 'id', hazard: 'fire', level: 'mild' })).toEqual({ who: { id: 'id' }, hazard: 'fire', level: 'mild' });
    expect(read({ name: ' Guard ', hazard: 'radiation', level: 'extreme' })).toEqual({ who: { name: 'Guard' }, hazard: 'radiation', level: 'extreme' });
    expect(read({ name: 'Guard', hazard: 'vacuum', out_of_breath: true })).toEqual({ who: { name: 'Guard' }, hazard: 'vacuum', now: true });
    expect(read({ name: 'Guard', hazard: 'drowning', out_of_breath: false })).toEqual({ who: { name: 'Guard' }, hazard: 'drowning' });
    expect(read({ name: 'Guard', hazard: 'fire' }, true)).toEqual({ who: { name: 'Guard' }, hazard: 'fire' });
  });
  it.each([
    [{ hazard: 'fire', level: 'mild' }], [{ combatant_id: 'id', name: 'Guard', hazard: 'electrocution' }], [{ combatant_id: 'other', hazard: 'electrocution' }], [{ name: ' ', hazard: 'electrocution' }],
    [{ name: 'x'.repeat(201), hazard: 'electrocution' }], [{ name: 3, hazard: 'electrocution' }], [{ name: 'Guard', hazard: 'fire' }], [{ name: 'Guard', hazard: 'fire', level: 'hot' }], [{ name: 'Guard', hazard: 'radiation', level: 'mild' }],
    [{ name: 'Guard', hazard: 'electrocution', level: 'mild' }], [{ name: 'Guard', hazard: 'electrocution', out_of_breath: true }], [{ name: 'Guard', hazard: 'drowning', out_of_breath: 1 }],
    [{ name: 'Guard', hazard: 'constructor' }], [{ name: 'Guard', hazard: 'drowning', amount: 9 }],
  ])('refuses %j', (body) => { expect(read(body)).toBeNull(); });
  it('takes no level at the end of one, and no body that is no object', () => {
    expect(read({ name: 'Guard', hazard: 'fire', level: 'mild' }, true)).toBeNull();
    for (const body of [null, [], 'x']) expect(readHazardRequest(body, () => true)).toBeNull();
  });
});

describe('what the catalog says', () => {
  it('a zone is one of the fires; nothing is made up without a row', () => {
    expect(['mild', 'strong', 'deadly'].map((l) => fireDamage(SYN_HAZARDS, 'fire', l))).toEqual([3, 5, 7]);
    expect(['hot', 'extreme'].map((l) => fireDamage(SYN_HAZARDS, 'radiation', l))).toEqual([3, 7]);
    expect([fireDamage([], 'fire', 'mild'), fireDamage(SYN_HAZARDS.filter((r) => r.kind !== 'fire'), 'radiation', 'hot')]).toEqual([null, null]);
    expect([hazardDice(SYN_HAZARDS, 'vacuum'), hazardDice([], 'electrocution')]).toEqual([{ count: 1, sides: 4 }, null]);
  });
  it('dice stay within bounds', () => {
    expect(['2d6', '0d6', '2d1', '21d6', '2d13', 'x', 7].map(readDice)).toEqual([{ count: 2, sides: 6 }, null, null, null, null, null, null]);
  });
});

describe('breath', () => {
  it('lasts BODY minutes from this Round on', () => {
    expect([breathUntil(null, 1), breathUntil(3, 2), breathUntil(3, 2, true)]).toEqual([20, 42, 2]);
    expect([breathLeft(20, null), breathLeft(20, 20), breathLeft(20, 21), breathLeft(2, 3)]).toEqual([20, 1, 0, 0]);
  });
});

describe('what the vacuum takes', () => {
  const liche = { stat: 'INT', value: 2, source: 'lab/ice-1', label: '[EXAMPLE] Wither' } as const;
  it('adds up on all three STATs next to other losses, and only that comes back', () => {
    const once = withVacuum([liche], 4);
    expect(once.filter(isVacuumLoss)).toEqual(['INT', 'REF', 'DEX'].map((stat) => ({ stat, value: 4, source: 'vacuum/0', label: 'Vacuum' })));
    const twice = withVacuum(once, 5);
    expect(twice.filter((p) => isVacuumLoss(p) && p.stat === 'DEX').map((p) => p.value)).toEqual([6, 3]);
    expect(withoutVacuum(twice)).toEqual([liche]);
    expect([vacuumKills(6, once), vacuumKills(7, once)]).toEqual([true, false]);
    expect(isVacuumLoss({ source: 'vacuum/ice-1' })).toBe(false); // the ICE of an Architecture of that name
  });
});

describe('what is stored', () => {
  it('reads back, and anything else counts as nothing', () => {
    const good = { hot_zone: 3, breath: { until: 0, vacuum: { count: 1, sides: 4 } }, electric: { count: 4, sides: 4, skip: true } };
    expect(readConditions(JSON.stringify(good))).toEqual(good);
    expect(readConditions(JSON.stringify({ hot_zone: 999, breath: { until: -1 }, electric: { count: 99, sides: 4 } }))).toEqual({});
    expect(readConditions(JSON.stringify({ breath: { until: 4, vacuum: 'x' } }))).toEqual({ breath: { until: 4 } });
  });
});

// #592: what fits on which vehicle and what the Family lends (Core PDF p.162-166). Invented rows only.
import { describe, it, expect } from 'vitest';
import type { EconomyRow, VehicleUpgradeRow } from '../types/gamedata.js';
import {
  MAX_PER_VEHICLE, UPGRADE_ERRORS, classText, countedNames, familyPicks, familyProblem, motoRank, motorpool, needsText, onVehicle, oneNomadBook, soldUpgrades, upgradeOf, upgradeProblem, upgradeRuleText,
  upgradesByVehicle, upgradesOn, vehicleClass, withVehicleUpgrades,
} from './vehicleUpgrades.js';

const up = (name: string, more: Partial<VehicleUpgradeRow> = {}): VehicleUpgradeRow => ({ name, kind: 'vehicle-upgrade', rank: 1, fits: ['all'], cost: 1000, availability: 'very_expensive', description: '[EXAMPLE]', ...more });
const of = (name: string, category?: string) => ({ name, kind: vehicleClass(name, null, category ? { category } : null) });

describe('the class of a vehicle', () => {
  it.each([
    ['Roadbike', 'Motorcycle', 'land', 'bike'], ['Rusty Groundcar', 'Ground Vehicle', 'land', 'groundcar'], ['Jetski', 'Boat', 'sea', 'jetski'], ['Cabin Cruiser', 'Boat', 'sea', 'cabin_cruiser'],
    ['AV-4 Something', 'AV', 'air', 'av4'], ['AV-9 Something', 'AV', 'air', null], ['Gyrocopter', 'AV', 'air', 'gyrocopter'], ['Aerozep', 'AV', 'air', 'aerozep'], ['Moon Yacht', 'Boat', 'sea', 'yacht'],
    ['Mule', 'Motorcycle', 'land', 'bike'], ['Mystery', undefined, null, null],
  ])('%s (%s)', (name, category, medium, craft) => { expect(of(name, category).kind).toEqual({ medium, craft }); });
  it('in words', () => {
    expect([of('Jetski', 'Boat'), of('AV-9', 'AV'), of('Mystery')].map((v) => classText(v.kind))).toEqual(['jetski', 'air vehicle', 'kind unknown']);
  });
});

describe('upgradeProblem', () => {
  const car = of('Tin Groundcar', 'Ground Vehicle'); const bike = of('Tin Bike', 'Motorcycle'); const what = of('Mystery');
  it('goes by the classes it is for and the ones it is not for', () => {
    expect(upgradeProblem(up('A', { fits: ['land'] }), car, [])).toBeNull();
    expect(upgradeProblem(up('A', { fits: ['sea'] }), car, [])).toBe(UPGRADE_ERRORS.WRONG_CLASS);
    expect(upgradeProblem(up('A', { except: ['bike'] }), bike, [])).toBe(UPGRADE_ERRORS.WRONG_CLASS);
    expect(upgradeProblem(up('A', { fits: ['groundcar', 'yacht'] }), car, [])).toBeNull();
  });
  it('a vehicle nobody knows takes only what fits every vehicle', () => {
    expect(upgradeProblem(up('A'), what, [])).toBeNull();
    for (const more of [{ fits: ['land'] }, { except: ['bike'] }, { fits: ['groundcar'] }] as Partial<VehicleUpgradeRow>[]) expect(upgradeProblem(up('A', more), what, [])).toBe(UPGRADE_ERRORS.CLASS_UNKNOWN);
    for (const repeat of [{ except: ['bike'] }, { only: [{ class: 'yacht' }] }] as VehicleUpgradeRow['repeat'][]) expect([upgradeProblem(up('A', { repeat }), what, []), upgradeProblem(up('A', { repeat }), what, ['A'])]).toEqual([null, UPGRADE_ERRORS.CLASS_UNKNOWN]);
  });
  it('asks for what it needs, on the named vehicles only when the text names some', () => {
    const needs = up('A', { requires: { upgrade: 'Beam' } });
    expect([upgradeProblem(needs, car, []), upgradeProblem(needs, car, ['beam'])]).toEqual([needsText('Beam'), null]);
    const some = up('A', { requires: { upgrade: 'Beam', on: ['Tin Bike'] } });
    expect([upgradeProblem(some, car, []), upgradeProblem(some, bike, [])]).toEqual([null, needsText('Beam')]);
  });
  it('once, twice, always, or several on some', () => {
    const again = (repeat: VehicleUpgradeRow['repeat'], v: typeof car, on: string[]) => upgradeProblem(up('A', repeat ? { repeat } : {}), v, on);
    expect(again(undefined, car, ['A'])).toBe(UPGRADE_ERRORS.REPEAT);
    expect([again({ max: 2 }, car, ['A']), again({ max: 2 }, car, ['A', 'A'])]).toEqual([null, UPGRADE_ERRORS.REPEAT]);
    expect([again({}, car, ['A', 'A', 'A']), again({}, car, Array(MAX_PER_VEHICLE).fill('A'))]).toEqual([null, UPGRADE_ERRORS.FULL]);
    expect([again({ except: ['bike'] }, car, ['A']), again({ except: ['bike'] }, bike, []), again({ except: ['bike'] }, bike, ['A'])]).toEqual([null, null, UPGRADE_ERRORS.REPEAT]);
    const only = { only: [{ class: 'yacht' as const }, { class: 'groundcar' as const, with: 'Beds' }] };
    expect([again(only, car, []), again(only, car, ['A']), again(only, car, ['A', 'Beds']), again(only, bike, ['A'])]).toEqual([null, UPGRADE_ERRORS.REPEAT, null, UPGRADE_ERRORS.REPEAT]);
  });
  it('says the rule in words', () => {
    expect(upgradeRuleText(up('A', { fits: ['land', 'sea'], except: ['bike'], requires: { upgrade: 'Beam' }, repeat: {} }))).toBe('land vehicles, sea vehicles except bikes; needs Beam; several times');
    expect(upgradeRuleText(up('A'))).toBe('all vehicles; once per vehicle');
  });
});

describe('links', () => {
  const row = (id: string, item_category: string, data: object, item_key = 'gear:bell') => ({ id, item_category, item_key, item_data: JSON.stringify(data) });
  const rows = [row('v', 'vehicles', {}), row('a', 'gear', { on_vehicle: 'v' }), row('b', 'gear', { on_vehicle: 'gone' }), row('c', 'weapons', { on_vehicle: 'v' }), row('d', 'gear', { on_vehicle: 7 }), row('e', 'gear', { on_vehicle: 'a' })];
  it('counts gear on a vehicle that is there', () => {
    expect(rows.map((r) => onVehicle(r, rows)?.id ?? null)).toEqual([null, 'v', null, null, null, null]);
    expect([upgradesOn('v', rows).map((r) => r.id), upgradesByVehicle(rows).get('v')!.map((r) => r.id)]).toEqual([['a'], ['a']]);
  });
  it('knows an upgrade by its key, never by a name somebody gave it', () => {
    const economy = [up('Bell')];
    expect([upgradeOf(rows[1], economy)?.name, upgradeOf({ item_category: 'gear', item_key: 'unpriced:gear:bell' }, economy), upgradeOf(rows[2 + 1], economy)]).toEqual(['Bell', undefined, undefined]);
  });
  it('counts names', () => { expect(countedNames(['Bell', 'Beam', 'Bell'])).toEqual(['Bell (2)', 'Beam']); });
});

describe('the Family', () => {
  const nomad = (rank: unknown) => ({ role: 'Nomad', role_ability_rank: rank });
  const pool = (from: number, to: number, vehicles: string[], source?: string): EconomyRow => ({ name: `${from}`, kind: 'motorpool', from, to, vehicles, ...(source ? { source } : {}) });
  it('goes by Role, rank and the picks that are left', () => {
    expect([nomad(4), nomad(4.5), nomad(0), nomad(11), { role: 'Solo', role_ability_rank: 4 }, null].map(motoRank)).toEqual([4, null, null, null, null, null]);
    const taken = [{ item_data: '{"family":true}' }, { item_data: '{"family":"yes"}' }, { item_data: '{}' }];
    expect([familyPicks(4, taken), familyPicks(1, [...taken, ...taken])]).toEqual([{ used: 1, left: 3 }, { used: 2, left: 0 }]);
    expect([familyProblem({}, 1, []), familyProblem(nomad(3), 4, []), familyProblem(nomad(1), 1, taken), familyProblem(nomad(4), 4, taken)]).toEqual([UPGRADE_ERRORS.NOT_A_NOMAD, UPGRADE_ERRORS.RANK, UPGRADE_ERRORS.NO_PICKS, null]);
  });
  it('finds the vehicle a printed name means, in the book of the table first', () => {
    const vehicles = [{ name: 'AV-4 Flying Box', source: 'a' }, { name: 'AV-4 Copy', source: 'b' }, { name: 'AV-40', source: 'a' }, { name: 'Raft', source: 'b' }];
    expect(motorpool([pool(5, 10, ['Raft', 'Ghost'], 'a'), pool(1, 4, ['AV-4'], 'a')], vehicles)).toEqual([
      { printed: 'AV-4', from: 1, vehicle: vehicles[0] }, { printed: 'Raft', from: 5, vehicle: vehicles[3] }, { printed: 'Ghost', from: 5, vehicle: null },
    ]);
    expect(motorpool([pool(1, 10, ['AV-4'])], vehicles)[0].vehicle).toBeNull(); // two it could be
    for (const bands of [[pool(1, 4, ['Raft'])], [pool(2, 10, ['Raft'])], [pool(1, 4, ['Raft']), pool(4, 10, ['Raft'])]]) expect(motorpool(bands, vehicles)).toEqual([]);
  });
  it('takes both tables from one book, the Core Rulebook before another', () => {
    const rows = [pool(1, 10, ['x'], 'extra'), up('E', { source: 'extra' }), up('C', { source: 'cyberpunk-red' }), up('T', { source: 'template' }), { kind: 'service', name: 's', cost: 1 }];
    expect(oneNomadBook(rows).map((r) => (r as { name: string }).name)).toEqual(['C', 's']);
    expect(oneNomadBook(rows.filter((r) => r.name !== 'C')).map((r) => (r as { name: string }).name)).toEqual(['1', 'E', 's']);
  });
  it('sells upgrades as gear; only the Core Rulebook or the same book replaces a gear row', () => {
    const gear = (source: string) => [{ name: 'bell', category: 'x', cost: 7, source }, { name: 'Rope', category: 'x', cost: 1, source }];
    const names = (g: object[], u: VehicleUpgradeRow) => withVehicleUpgrades(g, [u]).map((r) => [(r as { name: string }).name, (r as { cost: number }).cost]);
    expect(names(gear('extra'), up('Bell', { source: 'cyberpunk-red' }))).toEqual([['Rope', 1], ['Bell', 1000]]);
    expect(names(gear('cyberpunk-red'), up('Bell', { source: 'extra' }))).toEqual([['bell', 7], ['Rope', 1]]);
    const [core, extra] = [gear('cyberpunk-red'), [up('Bell', { source: 'extra' }), up('Oar', { source: 'extra' }), { kind: 'service', name: 'Bell' }]];
    expect(soldUpgrades(extra, withVehicleUpgrades(core, extra))).toEqual(extra.slice(1)); // the Core's bell is no upgrade
    expect(names(gear('extra'), up('Bell', { source: 'extra' }))).toEqual([['Rope', 1], ['Bell', 1000]]);
    expect(withVehicleUpgrades([], [up('Bell', { fits: ['land'] })])[0]).toEqual({ name: 'Bell', category: 'Vehicle Upgrade', cost: 1000, availability: 'very_expensive', description: 'For land vehicles; once per vehicle. [EXAMPLE]' });
  });
});

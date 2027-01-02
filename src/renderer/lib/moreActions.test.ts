// #786: which cards stand under "More actions", and why one is dimmed. Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import type { CombatStatus, CombatantView, EncounterView, InventoryWeaponStatus } from '@shared/types/combat';
import { DRIVING_ERRORS } from '@shared/combat/driving';
import { fallenItems, moreCards, type MoreFacts } from './moreActions';

const row = (id: string, extra: object = {}) => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, defense_spot: null, shield: null, grapple: null, prone: false, unconscious: false, defeated: false, burning: null, hot_zone: null, breath: null, electric: null, turn_action: null, can_move: true,
  weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } }, ...extra,
}) as unknown as CombatantView;
const YOU = row('you', { kind: 'player', weapons: null });
const CAR = { inventory_id: 'car', name: 'Cart', destroyed: false, move: 20 };
const facts = (more: Partial<MoreFacts> = {}, status: object = {}, fight: object = {}): MoreFacts => ({
  encounter: { round: null, ambush: null, combatants: [YOU, row('npc')], ...fight } as unknown as EncounterView,
  status: { inventory_character_id: 'c', hp: { current: 40, max: 40 }, shields: [], weapons: [], on_fire: false, speedware: null, ...status } as unknown as CombatStatus,
  weapons: [], moves: 0, fire: {}, defenses: { count: 0, due: false }, ...more,
});
const problems = (actor: CombatantView, f: MoreFacts) => Object.fromEntries(moreCards(actor, f).map((c) => [c.key, c.problem]));

describe('moreCards', () => {
  it('reloads nothing that lies on the ground (#606)', () => {
    const gun = { inventory_id: 'g', name: 'Gun', rounds: { count: 2, size: 8 }, loads: [{ item_id: 'a', name: 'A', rounds: 10 }] } as unknown as InventoryWeaponStatus;
    expect(problems(YOU, facts({ weapons: [gun] }))).toHaveProperty('reload');
    expect(problems(YOU, facts({ weapons: [{ ...gun, dropped: true }] }))).not.toHaveProperty('reload');
  });

  it('leaves out what never matters, and says why the rest is not possible', () => {
    expect(problems(YOU, facts())).toEqual({
      first_aid: 'You are not wounded', grapple: 'Nobody grabbed', get_up: 'Standing', run: undefined, pick_up: 'Nothing on the ground', jam: 'Nothing jammed', fire: 'Not on fire', ambush: undefined,
    });
    expect(problems(row('npc'), facts()).first_aid).toBe('The player is not wounded');
  });

  it('has every card, in one order, when all of it can be done', () => {
    const gun = { inventory_id: 'g', name: 'Gun', jammed: true, rounds: { count: 2, size: 8 }, loads: [{ item_id: 'a', name: 'A', rounds: 10 }] } as unknown as InventoryWeaponStatus;
    const actor = { ...YOU, prone: true, burning: 2, grapple: { role: 'attacker', other: 'npc', chokes: 0, human_shield: false } } as CombatantView;
    const all = problems(actor, facts(
      { weapons: [gun], moves: 2, fire: { suppressive: { name: 'Gun' }, shell: { name: 'Gun' } }, defenses: { count: 1, due: true } },
      { vehicles: [CAR], hp: { current: 9, max: 40 }, shields: [{ equipped: true, current: 3, max: 10 }], weapons: [{ ...gun, inventory_id: 'x', dropped: true }], speedware: { name: 'S', kind: 'activated', bonus: 3, active: false, cooldown_hours: 0 } },
    ));
    expect(Object.keys(all)).toEqual(['shield', 'reload', 'suppressive', 'shell', 'first_aid', 'grapple', 'moves', 'get_up', 'vehicle', 'run', 'pick_up', 'jam', 'fire', 'speedware', 'ambush', 'facedown', 'defense']);
    expect(Object.values(all).every((p) => p === undefined)).toBe(true);
    expect(moreCards(actor, facts({ defenses: { count: 2, due: true } })).at(-1)!.info).toBe('2 in play: see to them');
  });

  it('Combat Awareness of a Solo only, and with a rank (#505)', () => {
    const view = { rank: 5, split: {}, spent: 2 };
    expect(problems(YOU, facts())).not.toHaveProperty('awareness');
    expect(problems(row('npc'), facts({ awareness: view }))).not.toHaveProperty('awareness');
    expect(moreCards(YOU, facts({ awareness: view })).find((c) => c.key === 'awareness')).toMatchObject({ info: '2 of 5 points used', problem: undefined });
    expect(problems(YOU, facts({ awareness: { rank: 0, split: {}, spent: 0 } })).awareness).toBe('No rank set');
  });

  it.each([
    ['held by somebody', { ...YOU, grapple: { role: 'defender', other: 'npc' } }, facts(), 'grapple', 'Held: Grab to break free'],
    ['Initiative is rolled', YOU, facts({}, {}, { round: 1 }), 'ambush', 'Before Initiative only'],
    ['a battery pack without a spare one', YOU, facts({ weapons: [{ inventory_id: 'g', battery: true, rounds: { count: 2, size: 8 }, loads: [] }] as never }), 'reload', 'No fuller spare pack'],
    ['a full magazine', YOU, facts({ weapons: [{ inventory_id: 'g', rounds: { count: 8, size: 8 }, loads: [{}] }] as never }), 'reload', 'Fully loaded'],
    ['no ammunition', YOU, facts({ weapons: [{ inventory_id: 'g', empty: true, loads: [] }] as never }), 'reload', 'No ammunition for it'],
    ['Speedware that cools down', YOU, facts({}, { speedware: { kind: 'activated', active: false, cooldown_hours: 2 } }), 'speedware', 'Cooling down: 2 h'],
    ['taken by somebody', row('npc', { weapons: { ranged: { dropped: true, taken_by: 'you' }, melee: {} } }), facts(), 'pick_up', 'Taken: Grab it back'],
  ] as [string, CombatantView, MoreFacts, string, string][])('%s', (_what, actor, f, key, problem) => expect(problems(actor, f)[key]).toBe(problem));

  it('starting, stopping and Run (#589)', () => {
    const cards = (actor: CombatantView, vehicles: object[], fight: object = {}) => moreCards(actor, facts({}, { vehicles }, fight)).filter((c) => ['vehicle', 'run'].includes(c.key)).map((c) => [c.name, c.info, c.problem]);
    const run = (problem?: string) => ['Run', 'One more Move Action', problem];
    expect(cards(YOU, [])).toEqual([run()]);
    expect(cards(YOU, [CAR, { ...CAR, inventory_id: 'b', destroyed: true }])).toEqual([['Start vehicle', '2 vehicles', undefined], run()]);
    expect(cards(YOU, [{ ...CAR, destroyed: true }])[0][2]).toBe('Destroyed');
    expect(cards(YOU, [{ ...CAR, move: null }])[0][2]).toBe('MOVE unknown');
    const driving = { driving: { item: 'car', name: 'Cart', move: 20 } };
    expect(cards(YOU, [CAR], { combatants: [YOU, row('npc', driving)] })[0][2]).toBe('[EXAMPLE] npc drives it');
    expect(cards({ ...YOU, ...driving }, [CAR])).toEqual([['Stop vehicle', 'Drives Cart, MOVE 20', undefined], run(DRIVING_ERRORS.RUN_DRIVER)]);
    expect(cards({ ...YOU, can_move: false }, [])).toEqual([run('Cannot move')]);
  });

  it('getting in and out, and the vehicles of others (#590)', () => {
    const cards = (actor: CombatantView, others: CombatantView[], vehicles: object[] = [], round: number | null = 2) =>
      Object.fromEntries(moreCards(actor, facts({}, { vehicles }, { round, combatants: [actor, ...others] })).filter((c) => ['vehicle', 'board'].includes(c.key)).map((c) => [c.name, [c.info, c.problem]]));
    const van = (more: object = {}) => row('van', { defense_spot: '', vehicle: { move: 20 }, hp: { current: 9, max: 9 }, ...more });
    expect(cards(YOU, [van()])).toEqual({ 'Get in': ['1 vehicle', undefined], 'Start vehicle': ['1 vehicle', 'Get in first'] });
    expect(cards(YOU, [van()], [], null)['Start vehicle']).toEqual(['1 vehicle', undefined]); // before Initiative nobody counts Actions
    expect(cards({ ...YOU, aboard: 'van' }, [van()])).toEqual({ 'Get out': ['In [EXAMPLE] van', undefined], 'Start vehicle': ['1 vehicle', undefined] });
    expect(cards({ ...YOU, aboard: 'van', driving: { item: 'van', name: 'Van', move: 20 } }, [van()])).toMatchObject({ 'Get out': [expect.any(String), 'Stop driving first'] });
    expect(cards(YOU, [van({ hp: { current: 0, max: 9 } })])).toEqual({ 'Get in': ['1 vehicle', 'Destroyed'], 'Start vehicle': ['1 vehicle', 'Destroyed'] });
    expect(cards(YOU, [van({ vehicle: { item: 'car' } })], [CAR])).toMatchObject({ 'Start vehicle': ['1 vehicle', 'Get in first'] }); // the own one is listed once
  });

  it('ramming, and somebody on top of a vehicle (#591)', () => {
    const cards = (actor: CombatantView, others: CombatantView[], more: object = {}) =>
      Object.fromEntries(moreCards(actor, facts({}, { vehicles: [] }, { round: 2, active_combatant_id: 'you', combatants: [actor, ...others], ...more })).map((c) => [c.name, c.problem]));
    const van = (mark: object = { moving: true }) => row('van', { defense_spot: '', vehicle: { move: 20, ...mark }, hp: { current: 9, max: 9 } });
    const driver = { ...YOU, aboard: 'van', driving: { item: 'van', name: 'Van', move: 20 } } as CombatantView;
    expect(cards(driver, [van()])).toMatchObject({ Ram: undefined, 'Stop vehicle': undefined });
    expect(cards(driver, [van()], { active_combatant_id: 'x' }).Ram).toBe('Not their Turn');
    expect([cards(driver, [van({})]).Ram, cards(driver, []).Ram]).toEqual(['It stands still', 'Not on the board']);
    expect(cards(YOU, [van()])).not.toHaveProperty('Ram');
    // #595: what the vehicle has of its own
    const kit = { nos: { left: 1, total: 1 }, strips: { left: 1, total: 2, dv: 15 } };
    const mine = (mark: object = {}) => van({ moving: true, kit, ...mark });
    expect(cards(driver, [mine()])).toMatchObject({ NOS: undefined, 'Spike strip': 'Nobody follows' });
    const chaser = [row('b', { driving: { item: 'car', name: 'Car', move: 9 } }), row('car', { defense_spot: '', vehicle: { moving: true }, hp: { current: 9, max: 9 } })];
    expect(cards(driver, [mine(), ...chaser])['Spike strip']).toBeUndefined();
    expect(cards(driver, [mine({ kit: { strips: { left: 0, total: 1, dv: 15 } } }), ...chaser])).toMatchObject({ 'Spike strip': 'Reload it first' });
    expect([mine({ boosted: { round: 2, by: 'you' } }), mine({ kit: { nos: { left: 0, total: 1 } } }), mine({ moving: undefined })].map((v) => cards(driver, [v]).NOS)).toEqual(['Boosted already', 'Used today', 'It stands still']);
    expect(cards(driver, [mine()], { active_combatant_id: 'x' }).NOS).toBe('Not their Turn');
    expect(cards(driver, [van()])).not.toHaveProperty('NOS');
    const top = cards({ ...YOU, aboard: 'van', outside: true } as CombatantView, [van()]);
    expect(top).toMatchObject({ 'Get in or off': undefined, 'Start vehicle': 'Get in first' });
    expect(top).not.toHaveProperty('Get out');
  });

  it('an NPC never reloads or has Speedware; a person held in front is no shield to drop', () => {
    const npc = row('npc', { shield: { kind: 'human', in_hand: true, current: 0, max: 0 } });
    expect(Object.keys(problems(npc, facts({}, { speedware: { kind: 'activated' }, shields: [{ equipped: true }] })))).not.toEqual(expect.arrayContaining(['shield']));
    expect(problems(npc, facts({}, { speedware: { kind: 'activated' } }))).not.toHaveProperty('speedware');
  });
});

it('what a thief who is down took lies on the ground again', () => {
  const actor = row('a', { weapons: { ranged: { dropped: true, taken_by: 'b' }, melee: {} } });
  const at = (thief: object) => fallenItems(actor, facts({}, {}, { combatants: [actor, row('b', thief)] }))[0].takenBy;
  expect([at({}), at({ defeated: true }), at({ unconscious: true })]).toEqual(['[EXAMPLE] b', undefined, undefined]);
});

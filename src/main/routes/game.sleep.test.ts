// #600: sleep, poison and biotoxin ammunition, and a vial on a Light Melee Weapon, through the real app and SQLite (Core Rulebook PDF p.345-347, p.356, FAQ p.10).
// Invented [EXAMPLE] data; real names only where a rule keys on them (a vial and the ammunition of the same poison).
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, combatService, db, encounterService, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import { SYNTHETIC_CORE, SYN_HAZARDS, SYN_RANGE_TABLE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { CLOSE_ERRORS } from '../../shared/combat/closeCombat.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { STASIS_ERRORS } from '../../shared/combat/stasis.js';
import { COAT_ERRORS, CYBERWEAPON_ERRORS } from '../../shared/data/cyberweapon.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import type { CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const weapon = (name: string, more: object) => ({ name, type: 'melee', damage: '1d6', rof: 2, cost: 20, skill: 'Melee Weapon', availability: 'cheap', description: '[EXAMPLE]', ...more });
const ammo = (name: string, effect: string) => ({ name: `${name} Ammunition`, cost: 20, availability: 'premium', compatible_ammo_types: ['arrow', 'grenade'], cost_unit: 'per_10_units', effect });
const vial = (name: string, more: object = {}) => ({ name: `Vial of ${name}`, category: 'Medical', cost: 30, availability: 'premium', description: '[EXAMPLE]', ...more });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [
      ...SYNTHETIC_CORE.weapons, weapon('Tin Knife', { melee_class: 'light', quality: 'poor' }), weapon('Tin Sword', { melee_class: 'medium' }),
      weapon('Tin Bow', { type: 'ranged', skill: 'Archery', hands: 2, rof: 1, damage: '4d6', ammo_type: 'arrow' }),
      weapon('Tin Gun', { type: 'ranged', skill: 'Handgun', hands: 1, damage: '2d6', ammo_type: 'medium_pistol', magazine: 6 }),
      weapon('Grenade Launcher', { type: 'ranged', skill: 'Heavy Weapons', hands: 2, rof: 1, damage: '6d6', ammo_type: 'grenade', magazine: 2 }),
      { ...vial('Biotoxin'), type: 'exotic', damage: undefined, category: undefined, skill: 'Melee Weapon', melee_class: 'light' }, // the book lists its vials twice
    ],
    gear: [...SYNTHETIC_CORE.gear, vial('Poison'), vial('Mystery')],
    ammunition: [
      ...SYNTHETIC_CORE.ammunition, ammo('Basic', 'It has no special features.'),
      ammo('Poison', '[EXAMPLE] They deal no damage; anyone meat hit must beat a DV12 Grit Check. Whoever fails is dealt 2d6 damage directly to their HP.'),
      ammo('Biotoxin', '[EXAMPLE] They deal no damage; anyone meat hit must beat a DV14 Grit Check. Whoever fails is dealt 3d6 damage directly to their HP.'),
      ammo('Sleep', '[EXAMPLE] They deal no damage. Anyone meat hit must beat a DV12 Grit Check. Anyone who fails is now Prone and Unconscious for 2 minutes or until they are woken by taking damage, or by someone else using an Action that touches them.'),
    ],
    'range-table': [...SYN_RANGE_TABLE, ...['Bow', 'Grenade Launcher'].map((name) => ({ name: `[EXAMPLE] ${name} range`, mode: 'single', weapon: name, bands: [{ from: 0, to: 60, dv: 11 }] }))],
    hazards: SYN_HAZARDS,
    skills: [
      ...SYNTHETIC_CORE.skills.filter((s: { name: string }) => !/^(Grit|Melee Weapon|Evasion|Archery|Brawling)$/.test(s.name)),
      ...[['Grit', 'WILL'], ['Melee Weapon', 'DEX'], ['Evasion', 'DEX'], ['Archery', 'REF'], ['Brawling', 'DEX']].map(([name, stat]) => ({ name, stat, category: 'body', description: '[EXAMPLE]' })),
    ],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
/** Exactly these dice, and every one of them. */
async function dice<T>(run: (rng: () => number) => Promise<T>, ...values: number[]): Promise<T> {
  const r = await run(() => { const d = values.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; });
  expect(values).toEqual([]);
  return r;
}

/** V: REF 6, DEX 6, WILL 5, BODY 6, 40 HP. The guard and the thug: DEX 6, WILL 4, BODY 5, 30 HP, body SP 11. */
async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Sleep', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 6, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: ['Melee Weapon', 'Archery', 'Heavy Weapons', 'Brawling'].map((name) => ({ name, level: 6 })), death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity: 1, ...more }] as never, 'street').items[0].id;
  const armed = (name: string) => { const item = buy(`weapons:${name}`); inventoryService.setEquipped(c, item, true); return item; };
  const e = ok(await post('/api/game/encounter', { campaign_id: id }), 201).body.encounter as EncounterView;
  const at = `/api/game/encounter/${id}`;
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const add = async (name: string, more: object = {}) => ok(await post(`${at}/combatants`, {
    name: `[EXAMPLE] ${name}`, stats: { REF: 6, DEX: 6, TECH: 5, WILL: 4, BODY: 5 }, skills: { Brawling: 4, 'Melee Weapon': 4 }, hp_max: 30, armor: { body: { current: 11, max: 11 } }, ...more,
  }), 201).body.combatant.id as string;
  const [guard, thug] = [await add('Guard'), await add('Thug')];
  const player = (await view()).combatants.find((x) => x.kind === 'player')!.id;
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const on = (which: string, what: string, body: object = {}) => post(`${at}/combatants/${which}/${what}`, body);
  const sleeps = async (which: string) => { const r = await row(which); return [r.asleep === true, r.unconscious, r.prone]; };
  const bed = async (which: string) => { ok(await on(which, 'condition', { asleep: true })); expect(await sleeps(which)).toEqual(ASLEEP); };
  const attack = (attackerId: string, targetId: string, values: number[], more: object): Promise<CombatResult> => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId, targetId, location: 'body', dodge: false, modifiers: [], ...more,
  } as never, rng), ...values);
  const bow = (item: string, arrow: string, targetId: string, values: number[]) => attack(player, targetId, values, { attackKind: 'ranged', distance: 5, weaponInventoryId: item, ammoInventoryId: arrow });
  const stab = (item: string, targetId: string, values: number[]) => attack(player, targetId, values, { attackKind: 'melee', inReach: true, weaponInventoryId: item });
  /** An NPC's 1d6 weapon against V, whose SP is 0. */
  const club = (attackerId: string, targetId: string, values: number[], more: object = {}) => attack(attackerId, targetId, values, { attackKind: 'melee', inReach: true, weaponDamage: '1d6', ...more });
  /** V first, then the guard, then the thug. */
  const roll = async () => { const d = [9, 6, 3]; encounterService.rollInitiative(id, { playerRef: 6, playerTerms: [] }, () => d.shift() ?? 2); expect((await view()).order.slice(0, 3)).toEqual([player, guard, thug]); };
  const next = async () => { const v = await view(); ok(await post(`${at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
  const wake = (who: string, target_id: string, more: object = {}) => on(who, 'wake', { target_id, in_reach: true, ...more });
  const coat = (item: string, item_id: string | null) => post(`/api/inventory/${c}/weapons/${item}/coat`, { item_id });
  const data = (item: string) => JSON.parse(inventoryService.getInventory(c).find((r) => r.id === item)!.item_data) as Record<string, unknown>;
  const owned = (name: string) => inventoryService.getInventory(c).filter((r) => r.item_name === name).reduce((n, r) => n + r.quantity, 0);
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  return { id, c, e, at, guard, thug, player, buy, armed, view, add, row, on, sleeps, bed, attack, bow, stab, club, roll, next, wake, coat, data, owned, status };
}
const ASLEEP = [true, true, true];
const AWAKE = [false, false, true]; // still on the ground

describe('sleep ammunition', () => {
  const archer = async () => {
    const s = await scene();
    const item = s.armed('tin bow');
    const arrow = s.buy('ammunition:sleep ammunition', { ammoType: 'arrow' });
    return { ...s, item, shoot: (target: string, values: number[]) => s.bow(item, arrow, target, values) };
  };

  it('a failed check is sleep, a passed one nothing; no damage, no ablation', async () => {
    const s = await archer();
    const held = await s.shoot(s.guard, [9, 9]);
    expect(held).toMatchObject({ resist: { dv: 12, skill: 'Grit', total: 13, passed: true }, hp_after: 30 });
    expect(await s.sleeps(s.guard)).toEqual([false, false, false]);
    const failed = await s.shoot(s.guard, [9, 8]); // 12 does not beat it
    expect(failed).toMatchObject({ resist: { total: 12, passed: false, sleep: { minutes: 2 } }, hp_after: 30 });
    expect(failed).not.toHaveProperty('damage');
    expect(failed.resist).not.toHaveProperty('out_already');
    expect(await s.sleeps(s.guard)).toEqual(ASLEEP);
    expect((await s.row(s.guard)).armor.body.current).toBe(11);
  });

  it('does nothing to a machine, and rolls no die for it; only an NPC is one, on the table\'s word', async () => {
    const s = await archer();
    ok(await s.on(s.guard, 'condition', { machine: true }));
    expect((await s.row(s.guard)).machine).toBe(true);
    expect(await s.shoot(s.guard, [9])).toMatchObject({ resist: { immune: true, machine: true } });
    expect(await s.sleeps(s.guard)).toEqual([false, false, false]);
    ok(await s.on(s.guard, 'condition', { machine: false }));
    expect(await s.row(s.guard)).not.toHaveProperty('machine');
    expect(await said(s.on(s.player, 'condition', { machine: true }))).toEqual([409, GRAPPLE_ERRORS.MACHINE]);
    for (const body of [{ asleep: 1 }, { machine: 'yes' }, {}, { asleep: true, unconscious: false }, { asleep: false, unconscious: true }]) expect((await s.on(s.guard, 'condition', body)).status).toBe(400);
  });

  it('whoever is out for another reason only falls, and nothing wakes them early', async () => {
    const s = await archer();
    ok(await s.on(s.guard, 'condition', { unconscious: true }));
    expect(await s.shoot(s.guard, [9, 2])).toMatchObject({ resist: { passed: false, out_already: true } });
    expect(await s.sleeps(s.guard)).toEqual([false, true, true]);
    expect(await said(s.wake(s.player, s.guard))).toEqual([409, GRAPPLE_ERRORS.NOT_ASLEEP]);
    expect(await said(s.on(s.guard, 'condition', { asleep: true }))).toEqual([409, GRAPPLE_ERRORS.UNCONSCIOUS]);
    ok(await s.on(s.guard, 'condition', { asleep: false })); // wakes who sleeps, nobody else
    ok(await s.on(s.guard, 'damage', { amount: 3 }));
    expect(await s.sleeps(s.guard)).toEqual([false, true, true]);
  });

  it('a grenade puts everybody to sleep who fails, one that missed when it is placed', async () => {
    const s = await scene();
    const item = s.armed('grenade launcher');
    inventoryService.reloadWeapon(s.c, item, s.buy('ammunition:sleep ammunition', { ammoType: 'grenade', quantity: 2 }));
    const fire = (values: number[]) => dice((rng) => combatService.areaAttack(s.id, {
      encounterId: s.e.id, attackerId: s.player, weaponInventoryId: item, mode: 'blast', attackKind: 'ranged', distance: 5, targets: [{ id: s.guard, dodge: false }, { id: s.thug, dodge: false }], modifiers: [],
    } as never, rng), ...values);
    await fire([9, 9, 2]);
    expect([await s.sleeps(s.guard), await s.sleeps(s.thug)]).toEqual([[false, false, false], ASLEEP]);
    await fire([1, 9]);
    const blast = (await s.view()).blast!;
    await dice((rng) => combatService.placeBlast(s.id, blast.id, [{ id: s.guard, dodge: false }] as never, rng), 2);
    expect(await s.sleeps(s.guard)).toEqual(ASLEEP);
  });

  it('the character falls asleep in a blast of their own too', async () => {
    const s = await scene();
    const item = s.armed('grenade launcher');
    inventoryService.reloadWeapon(s.c, item, s.buy('ammunition:sleep ammunition', { ammoType: 'grenade' }));
    await dice((rng) => combatService.areaAttack(s.id, {
      encounterId: s.e.id, attackerId: s.player, weaponInventoryId: item, mode: 'blast', attackKind: 'ranged', distance: 5, targets: [{ id: s.player, dodge: false }], modifiers: [],
    } as never, rng), 9, 2);
    expect(await s.sleeps(s.player)).toEqual(ASLEEP);
  });

  it('a gun takes none of these rounds', async () => {
    const s = await scene();
    for (const kind of ['sleep', 'poison', 'biotoxin']) {
      const lot = s.buy(`ammunition:${kind} ammunition`, { ammoType: 'arrow' });
      expect(await said(post(`/api/inventory/${s.c}/weapons/${s.buy('weapons:tin gun')}/reload`, { item_id: lot }))).toEqual([400, MAGAZINE_ERRORS.WRONG_ITEM]);
    }
  });

  it('counts its own minutes, from Round 1 when it began before Initiative', async () => {
    const s = await archer();
    await s.shoot(s.thug, [9, 2]);
    await s.bed(s.guard);
    await s.roll();
    const until = (which: string) => encounterService.isOutForAMinute(s.id, which);
    expect([until(s.guard), until(s.thug)]).toEqual([true, true]);
    for (let i = 0; i < 21; i++) await s.next(); // V alone is awake: every Turn is a Round
    expect((await s.view()).round).toBe(22);
    expect([(await s.row(s.guard)).unconscious, (await s.row(s.thug)).asleep]).toEqual([false, true]);
  });
});

describe('waking', () => {
  it('damage wakes, nothing taken does not', async () => {
    const s = await scene();
    await s.bed(s.guard);
    ok(await s.on(s.guard, 'damage', { amount: 11, location: 'body' })); // the armor holds
    expect(await s.sleeps(s.guard)).toEqual(ASLEEP);
    ok(await s.on(s.guard, 'damage', { amount: 12, location: 'body' }));
    expect(await s.sleeps(s.guard)).toEqual(AWAKE);
    await s.bed(s.player);
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 1 }));
    expect(await s.sleeps(s.player)).toEqual(AWAKE);
  });

  it('a Melee Attack that hits touches, also when armor stops it', async () => {
    const s = await scene();
    const knife = s.armed('tin knife');
    await s.bed(s.guard);
    expect(await s.stab(knife, s.guard, [9, 3])).toMatchObject({ hp_after: 30 });
    expect(await s.sleeps(s.guard)).toEqual(AWAKE);
    await s.bed(s.player);
    await s.club(s.thug, s.player, [9, 2]);
    expect(await s.sleeps(s.player)).toEqual(AWAKE);
  });

  it('a Grab, a Human Shield and first aid touch', async () => {
    const s = await scene();
    await s.bed(s.guard);
    await dice((rng) => combatService.grab(s.id, { attackerId: s.player, targetId: s.guard, goal: 'hold', modifiers: [] }, rng), 9);
    expect(await s.sleeps(s.guard)).toEqual(AWAKE);
    await s.bed(s.guard);
    await combatService.grappleAct(s.id, s.player, 'human_shield');
    expect(await s.sleeps(s.guard)).toEqual(AWAKE);
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 5 }));
    await s.bed(s.player);
    ok(await post('/api/game/stabilize', { campaign_id: s.id, combatant_id: s.thug, skill: 'First Aid', skill_level: 0 }));
    expect((await s.row(s.player)).asleep).toBeUndefined();
  });

  it('a choke or a stabilization is a full minute out: no touch ends it', async () => {
    const s = await scene();
    await s.bed(s.player);
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 40 }));
    await s.bed(s.player);
    for (let i = 0; i < 40 && (await s.row(s.player)).hp!.current === 0; i++) ok(await post('/api/game/stabilize', { campaign_id: s.id, combatant_id: s.thug, skill: 'Paramedic', skill_level: 10 }));
    expect((await s.row(s.player)).hp!.current).toBe(1);
    expect(await s.sleeps(s.player)).toEqual([false, true, true]);
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 0 }));
    expect(await said(s.wake(s.thug, s.player))).toEqual([409, GRAPPLE_ERRORS.NOT_ASLEEP]);
  });

  it('the Wake Action takes an Action and no roll; a refusal takes none', async () => {
    const s = await scene();
    await s.roll();
    await s.bed(s.guard);
    const free = async () => expect((await s.row(s.player)).turn_action).toBeNull();
    expect(await said(s.wake(s.player, s.guard, { in_reach: false }))).toEqual([409, CLOSE_ERRORS.OUT_OF_REACH]);
    expect(await said(s.wake(s.player, s.guard, { in_reach: undefined }))).toEqual([400, CLOSE_ERRORS.REACH_REQUIRED]);
    expect(await said(s.wake(s.player, 'x'))).toEqual([400, GRAPPLE_ERRORS.WAKE]);
    expect((await s.wake(s.player, '99999999-9999-4999-8999-999999999999')).status).toBe(404);
    expect(await said(s.wake(s.player, s.thug))).toEqual([409, GRAPPLE_ERRORS.NOT_ASLEEP]);
    expect(await said(s.wake(s.player, s.player))).toEqual([409, GRAPPLE_ERRORS.WAKE_SELF]);
    await free();
    ok(await s.wake(s.player, s.guard));
    expect(await s.sleeps(s.guard)).toEqual(AWAKE);
    await s.bed(s.thug);
    expect(await said(s.wake(s.player, s.thug))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    expect(await s.sleeps(s.thug)).toEqual(ASLEEP);
    expect(await said(s.wake(s.thug, s.guard))).toEqual([409, GRAPPLE_ERRORS.NOT_ASLEEP]);
    await s.bed(s.guard);
    expect((await s.wake(s.thug, s.guard)).status).toBe(409); // asleep themselves
    ok(await request(app).patch(`${s.at}/combatants/${s.guard}`).send({ defeated: true }));
    await s.next();
    expect(await said(s.wake(s.player, s.guard))).toEqual([409, GRAPPLE_ERRORS.NO_WAKE]);
    db.getDatabase().prepare("UPDATE encounter_combatants SET defense_spot = '' WHERE id = ?").run(s.thug);
    expect(await said(s.wake(s.player, s.thug))).toEqual([409, GRAPPLE_ERRORS.NO_WAKE]);
    expect((await s.wake(s.thug, s.player)).status).toBe(409);
    expect(await said(s.on(s.thug, 'condition', { machine: true }))).toEqual([409, GRAPPLE_ERRORS.MACHINE]);
  });

  it('in stasis nobody is asleep', async () => {
    const s = await scene();
    await s.bed(s.guard);
    encounterService.setStasis(s.id, s.guard, { kind: 'pump', name: '[EXAMPLE] Pump', hp: 5, max: 5, hours: 24 });
    expect((await s.row(s.guard)).asleep).toBeUndefined();
    expect(await said(s.wake(s.player, s.guard))).toEqual([409, STASIS_ERRORS.INSIDE]);
    expect(await said(s.on(s.guard, 'condition', { asleep: true }))).toEqual([409, STASIS_ERRORS.INSIDE]);
  });

  it('fire wakes at the end of their Turn; an undone Turn is slept again', async () => {
    const s = await scene();
    await s.roll();
    await s.bed(s.thug);
    await s.next();
    ok(await s.on(s.thug, 'damage', { amount: 2 }));
    expect(await s.sleeps(s.thug)).toEqual(AWAKE);
    const v = await s.view();
    ok(await post(`${s.at}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect([(await s.row(s.thug)).hp!.current, ...await s.sleeps(s.thug)]).toEqual([30, ...ASLEEP]);
    ok(await post('/api/game/hazard', { campaign_id: s.id, combatant_id: s.thug, hazard: 'fire', level: 'mild' }));
    expect(await s.sleeps(s.thug)).toEqual(ASLEEP);
    await s.next();
    expect(await s.sleeps(s.thug)).toEqual(AWAKE);
  });
});

describe('a vial on a Light Melee Weapon', () => {
  it('uses up the vial and the Action; a hit is the check in place of the damage', async () => {
    const s = await scene();
    const knife = s.armed('tin knife');
    const v = s.buy('gear:vial of poison', { quantity: 2 });
    expect((await s.status()).vials).toEqual([{ item_id: v, name: 'Vial of Poison', quantity: 2 }]);
    expect((await s.status()).weapons[0]).toMatchObject({ coatable: true });
    await s.roll();
    ok(await s.coat(knife, v));
    expect([s.owned('Vial of Poison'), s.data(knife).coated_with]).toEqual([1, 'Vial of Poison']);
    expect((await s.status()).weapons[0]).toMatchObject({ coated_with: 'Vial of Poison' });
    expect((await s.status()).weapons[0]).not.toHaveProperty('coatable');
    expect((await s.row(s.player)).turn_action).not.toBeNull();
    await s.next(); await s.next(); await s.next();
    await s.bed(s.guard);
    const failed = await s.stab(knife, s.guard, [9, 2, 6, 6]);
    expect(failed).toMatchObject({ coated_with: 'Vial of Poison', resist: { dv: 12, total: 6, passed: false, damage: 12 }, hp_after: 18 });
    expect(failed.damage).toMatchObject({ kind: 'direct', ablated: [] });
    await s.bed(s.guard);
    expect(await s.stab(knife, s.guard, [9, 9])).toMatchObject({ resist: { passed: true }, hp_after: 18 });
    expect(await s.sleeps(s.guard)).toEqual(AWAKE); // the touch alone
    const gm = projectInventoryForGM(inventoryService.getInventory(s.c), cachedCyberwareLookup(gameDataService.getCyberware()));
    expect(gm.find((i) => i.item_name === 'Tin Knife')).toMatchObject({ coated_with: 'Vial of Poison' });
  });

  it('every refusal keeps the Action and the vial', async () => {
    const s = await scene();
    const [knife, sword] = [s.armed('tin knife'), s.buy('weapons:tin sword')];
    const [poison, mystery] = [s.buy('gear:vial of poison'), s.buy('gear:vial of mystery')];
    await s.roll();
    const refused = async (item: string, v: string, answer: unknown[]) => {
      expect(await said(s.coat(item, v))).toEqual(answer);
      expect([(await s.row(s.player)).turn_action, s.owned('Vial of Poison'), s.owned('Vial of Mystery')]).toEqual([null, 1, 1]);
    };
    await refused(sword, poison, [400, COAT_ERRORS.NOT_LIGHT]);
    await refused(poison, mystery, [400, COAT_ERRORS.NOT_LIGHT]);
    await refused(knife, sword, [400, COAT_ERRORS.NO_VIAL]);
    await refused(knife, mystery, [409, COAT_ERRORS.UNREADABLE]);
    const other = await scene();
    expect((await s.coat(knife, other.buy('gear:vial of poison'))).status).toBe(404);
    expect((await s.coat(other.armed('tin knife'), poison)).status).toBe(404);
    for (const body of [{}, { item_id: 5 }, { item_id: 'x' }, { item_id: poison, on: true }]) {
      expect(await said(post(`/api/inventory/${s.c}/weapons/${knife}/coat`, body))).toEqual([400, CYBERWEAPON_ERRORS.INVALID]);
    }
    db.getDatabase().prepare("UPDATE character_inventory SET equipped = 0, item_data = json_set(item_data, '$.dropped', json('true')) WHERE id = ?").run(knife);
    await refused(knife, poison, [409, MAGAZINE_ERRORS.ON_THE_GROUND]);
    const mark = (item: string, data: object) => db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify(data), item);
    mark(knife, { dropped: true, taken_by: s.guard });
    await refused(knife, poison, [409, GRAPPLE_ERRORS.HELD]);
    mark(knife, {});
    mark(poison, { dropped: true });
    await refused(knife, poison, [409, MAGAZINE_ERRORS.ON_THE_GROUND]);
    expect((await s.status()).vials).toEqual([]);
    mark(poison, { dropped: true, taken_by: s.guard });
    await refused(knife, poison, [409, GRAPPLE_ERRORS.HELD]);
  });

  it('takes a vial the book lists as a weapon, never as the weapon; one of a stack; nothing twice; ends by hand and by the hour', async () => {
    const s = await scene();
    const knives = s.buy('weapons:tin knife', { quantity: 3 });
    const toxin = s.buy('weapons:vial of biotoxin', { quantity: 2 });
    const poison = s.buy('gear:vial of poison');
    expect((await s.status()).vials.map((v) => v.name).sort()).toEqual(['Vial of Biotoxin', 'Vial of Poison']);
    db.getDatabase().prepare("UPDATE character_inventory SET item_category = 'weapon' WHERE item_category = 'weapons'").run(); // as bought at creation
    expect((await s.status()).vials.map((v) => v.name).sort()).toEqual(['Vial of Biotoxin', 'Vial of Poison']);
    expect(await said(s.coat(toxin, poison))).toEqual([400, COAT_ERRORS.NOT_LIGHT]);
    ok(await s.coat(knives, toxin));
    const rows = inventoryService.getInventory(s.c).filter((r) => r.item_name === 'Tin Knife');
    expect(rows.reduce((n, r) => n + r.quantity, 0)).toBe(3);
    expect(rows.filter((r) => JSON.parse(r.item_data).coated_with).map((r) => [r.id, r.quantity])).toEqual([[knives, 1]]);
    expect(s.owned('Vial of Biotoxin')).toBe(1);
    expect(await said(s.coat(knives, poison))).toEqual([409, COAT_ERRORS.COATED]);
    ok(await s.coat(knives, null));
    expect(s.data(knives)).not.toHaveProperty('coated_with');
    ok(await s.coat(knives, null)); // nothing to end
    ok(await s.coat(knives, poison));
    ok(await post(`${s.at}/end`));
    ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 1 }));
    expect(s.data(knives)).not.toHaveProperty('coated_with');
  });
});

it('the coat route is on the write limiter', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/main/server.ts'), 'utf8');
  const at = src.indexOf("app.post('/api/inventory/:characterId/weapons/:inventoryId/coat', writeRateLimit);");
  expect(at).toBeGreaterThan(0);
  expect(at).toBeLessThan(src.indexOf("app.use('/api/inventory'"));
});

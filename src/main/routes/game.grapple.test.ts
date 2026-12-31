// #526: Grab, Grapple, Choke, Throw and Human Shield through the real app and SQLite (Core Rulebook PDF p.128-129, p.177-178, p.184-185, FAQ p.4).
// Invented [EXAMPLE] data.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { confinedPath } from '../services/sourcebooks/dirs.js';
import { app, campaignManager, combatService, db, encounterService, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { updateJson } from '../utils/json.js';
import { SYNTHETIC_CORE, SYN_RANGE_TABLE, SYN_SKILL_BODY, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { AIM_ERRORS } from '../../shared/combat/aimedShot.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { CLOSE_ERRORS } from '../../shared/combat/closeCombat.js';
import { ENCOUNTER_ERRORS } from '../../shared/combat/combatants.js';
import { DAMAGE_ROUTE_ERRORS } from '../../shared/combat/damageErrors.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { OPPOSED_ERRORS } from '../../shared/dice/opposed.js';
import { SHIELD_ERRORS } from '../../shared/combat/shield.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { LUCK_ERRORS } from '../../shared/rules/luck.js';
import type { AreaAttackRequest, AreaTarget, AttackRequest, GrabRequest } from '../services/combat/CombatService.js';
import type { AreaAttackResult, CombatResult, CombatStatus, EncounterView, GrabResult } from '../../shared/types/combat.js';
import type { GrappleAct } from '../../shared/combat/grapple.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';

const gun = (name: string, more: object = {}) => ({
  name, type: 'ranged', damage: '2d6', rof: 2, magazine: 25, cost: 50, skill: 'Shoulder Arms', hands: 1, ammo_type: 'rifle', availability: 'costly', description: '[EXAMPLE] invented.', ...more,
});
const ammo = (name: string, effect: string, kinds: string[]) => ({ name: `${name} Ammunition`, cost: 20, availability: 'premium', compatible_ammo_types: kinds, cost_unit: kinds[0] === 'grenade' ? 'per_unit' : 'per_10_units', effect });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [
      gun('Plain Rifle', { alt_fire: { autofire: 4, suppressive_fire: true } }), gun('Long Rifle', { hands: 2 }), gun('Boomstick', { damage: '4d6', ammo_type: 'slug', alt_fire: { shotgun_shell: true } }),
      gun('Grenade Launcher', { damage: '3d6', skill: 'Heavy Weapons', ammo_type: 'grenade', rof: 1 }),
      { ...gun('Tin Knife'), type: 'melee', skill: 'Melee Weapon', melee_class: 'light', damage: '1d6', ammo_type: undefined, magazine: undefined },
    ],
    armor: [...SYNTHETIC_CORE.armor, { name: 'Tin Shield', hp: 12, penalty: 0, covers: ['body'], cost: 80, availability: 'premium', description: '[EXAMPLE]' }],
    ammunition: [...SYNTHETIC_CORE.ammunition, ammo('Basic', 'It has no special features.', ['bullet', 'slug', 'shell']), ammo('Plain', 'It has no special features.', ['grenade'])],
    'range-table': [...SYN_RANGE_TABLE, { name: '[EXAMPLE] launcher range', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 60, dv: 11 }] }],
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

/** V: DEX 6, Brawling 6, BODY 6, 40 HP. The guard and the thug: DEX 6, Brawling 4, BODY 5, 20 HP, body SP 4. */
async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Grapple', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: ['Shoulder Arms', 'Heavy Weapons', 'Brawling', 'Melee Weapon'].map((name) => ({ name, level: 6 })), death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity: 1, ...more }] as never, 'street').items[0].id;
  const equip = (item: string, equipped = true) => request(app).patch(`/api/inventory/${c}/items/${item}`).send({ equipped });
  const armed = (name: string, kind = 'Basic', ammoType = 'rifle') => {
    const row = buy(`weapons:${name.toLowerCase()}`);
    inventoryService.setEquipped(c, row, true);
    if (kind) inventoryService.reloadWeapon(c, row, buy(`ammunition:${kind.toLowerCase()} ammunition`, { ammoType, quantity: ammoType === 'grenade' ? 3 : 2 }));
    return row;
  };
  const e = ok(await post('/api/game/encounter', { campaign_id: id }), 201).body.encounter as EncounterView;
  const at = `/api/game/encounter/${id}`;
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const add = async (name: string, more: object = {}) => ok(await post(`${at}/combatants`, {
    name: `[EXAMPLE] ${name}`, stats: { REF: 8, DEX: 6, WILL: 4, BODY: 5 }, skills: { Handgun: 6, Brawling: 4 }, hp_max: 20, armor: { head: { current: 0, max: 0 }, body: { current: 4, max: 4 } }, ...more,
  }), 201).body.combatant.id as string;
  const [guard, thug] = [await add('Guard', { shield: { current: 10, max: 10 } }), await add('Thug')];
  const player = (await view()).combatants.find((x) => x.kind === 'player')!.id;
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const patch = (which: string, body: object) => request(app).patch(`${at}/combatants/${which}`).send(body);
  const on = (which: string, what: string, body: object = {}) => post(`${at}/combatants/${which}/${what}`, body);
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const grab = (attackerId: string, targetId: string, values: number[], more: Partial<GrabRequest> = {}): Promise<GrabResult> =>
    dice((rng) => combatService.grab(id, { attackerId, targetId, goal: 'hold', modifiers: [], ...more }, rng), ...values);
  /** Won outright: 9 against 2. */
  const hold = async (attackerId: string, targetId: string) => expect((await grab(attackerId, targetId, [9, 2])).won).toBe(true);
  const act = (which: string, what: GrappleAct) => combatService.grappleAct(id, which, what);
  const front = async (attackerId: string, targetId: string) => { await hold(attackerId, targetId); await act(attackerId, 'human_shield'); };
  /** An NPC's shot: 8 + 6 + d10 against the DV 13 of a pistol. */
  const shot = (attackerId: string, targetId: string, values: number[], more: Partial<AttackRequest> = {}) => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId, targetId, attackKind: 'ranged', weaponSkill: 'Handgun', weaponType: 'Pistol', weaponDamage: '3d6', location: 'body', distance: 5, dodge: false, modifiers: [], ...more,
  } as AttackRequest, rng), ...values);
  const own = (weapon: string | undefined, targetId: string, values: number[], more: Partial<AttackRequest> = {}): Promise<CombatResult> => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId: player, targetId, weaponInventoryId: weapon, attackKind: 'ranged', location: 'body', distance: 35, dodge: false, modifiers: [], ...more,
  } as AttackRequest, rng), ...values);
  const area = (mode: 'shell' | 'blast' | 'suppressive', weapon: string, targets: AreaTarget[], values: number[]) => dice((rng) => combatService.areaAttack(id, {
    encounterId: e.id, attackerId: player, weaponInventoryId: weapon, mode, targets, modifiers: [], ...(mode === 'blast' ? { attackKind: 'ranged', distance: 5 } : {}),
  } as AreaAttackRequest, rng) as Promise<AreaAttackResult>, ...values);
  /** V first, then the guard, then the thug. */
  const roll = async () => { const d = [9, 6, 3]; encounterService.rollInitiative(id, { playerRef: 8, playerTerms: [] }, () => d.shift() ?? 2); expect((await view()).order.slice(0, 3)).toEqual([player, guard, thug]); };
  const next = async () => { const v = await view(); ok(await post(`${at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
  const http = (attacker_id: string, target_id: string, more: object = {}) => post('/api/game/grab', { campaign_id: id, attacker_id, target_id, goal: 'hold', in_reach: true, ...more });
  const httpAct = (combatant_id: string, what: string, more: object = {}) => post('/api/game/grapple', { campaign_id: id, combatant_id, act: what, ...more });
  return { id, c, e, at, guard, thug, player, buy, equip, armed, view, add, row, patch, on, status, grab, hold, act, front, shot, own, area, roll, next, http, httpAct };
}
type Scene = Awaited<ReturnType<typeof scene>>;
const grapple = async (s: Scene, id: string) => (await s.row(id)).grapple;

describe('a Grab', () => {
  it('is DEX + Brawling against DEX + Brawling; the one who is grabbed wins a tie', async () => {
    const s = await scene();
    const tie = await s.grab(s.player, s.guard, [3, 5]); // 6 + 6 + 3 against 6 + 4 + 5
    expect(tie).toMatchObject({ won: false, roll: { total: 15 }, opponent: { total: 15 } });
    expect(await grapple(s, s.guard)).toBeNull();
    expect(await s.grab(s.player, s.guard, [4, 5])).toMatchObject({ won: true, goal: 'hold', roll: { stat: 6, skill: 6, total: 16 } });
    expect([await grapple(s, s.player), await grapple(s, s.guard)]).toEqual([
      { role: 'attacker', other: s.guard, chokes: 0, human_shield: false }, { role: 'defender', other: s.player, chokes: 0, human_shield: false },
    ]);
    expect([(await s.row(s.player)).can_move, (await s.row(s.guard)).can_move]).toEqual([true, false]);
  });

  it('is broken by a Grab of the one held or of anybody else, and by nothing less', async () => {
    const s = await scene();
    await s.hold(s.player, s.guard);
    expect((await s.grab(s.guard, s.player, [2, 9], { goal: 'break' })).won).toBe(false);
    expect(await grapple(s, s.guard)).not.toBeNull();
    expect((await s.grab(s.guard, s.player, [9, 2], { goal: 'break' })).won).toBe(true);
    expect(await grapple(s, s.guard)).toBeNull();
    await s.hold(s.player, s.guard);
    expect((await s.grab(s.thug, s.player, [9, 2], { goal: 'break' })).won).toBe(true);
    expect([await grapple(s, s.guard), await grapple(s, s.player), await grapple(s, s.thug)]).toEqual([null, null, null]);
  });

  it('takes an item out of the hand: it is gone until it is won back, or the taker is down', async () => {
    const s = await scene();
    const rifle = s.armed('Plain Rifle');
    expect(await s.grab(s.thug, s.player, [9, 2], { goal: 'take', item: rifle })).toMatchObject({ won: true, item: 'Plain Rifle' });
    expect((await s.status()).weapons?.find((w) => w.inventory_id === rifle)).toMatchObject({ equipped: false, dropped: true, taken_by: s.thug });
    expect(await said(s.equip(rifle))).toEqual([409, GRAPPLE_ERRORS.HELD]);
    await expect(s.grab(s.player, s.guard, [], { goal: 'take', item: rifle })).rejects.toThrow(GRAPPLE_ERRORS.NOT_IN_HAND); // the guard does not have it
    await s.grab(s.player, s.thug, [9, 2], { goal: 'take', item: rifle });
    const back = (await s.status()).weapons?.find((w) => w.inventory_id === rifle);
    expect(back).toMatchObject({ equipped: true });
    expect(back).not.toHaveProperty('taken_by');
    await s.grab(s.thug, s.player, [9, 2], { goal: 'take', item: rifle });
    expect(await said(post(`/api/inventory/${s.c}/sell`, { route: 'discard', inventoryId: rifle }))).toEqual([409, GRAPPLE_ERRORS.HELD]);
    ok(await s.patch(s.thug, { defeated: true }));
    ok(await s.equip(rifle));
  });

  it("takes an NPC's weapon and shield too", async () => {
    const s = await scene();
    await s.grab(s.player, s.guard, [9, 2], { goal: 'take', item: 'shield' });
    expect((await s.row(s.guard)).shield).toMatchObject({ in_hand: false, taken_by: s.player });
    expect(await said(s.on(s.guard, 'shield', { in_hand: true }))).toEqual([409, GRAPPLE_ERRORS.HELD]);
    await s.grab(s.player, s.guard, [9, 2], { goal: 'take', item: 'ranged' });
    await expect(s.shot(s.guard, s.player, [])).rejects.toThrow();
    expect(await said(s.on(s.guard, 'pick-up', { attack_kind: 'ranged' }))).toEqual([409, GRAPPLE_ERRORS.HELD]);
    await expect(s.grab(s.guard, s.thug, [], { goal: 'take', item: 'own:ranged' })).rejects.toThrow(GRAPPLE_ERRORS.NOT_IN_HAND);
    await s.grab(s.guard, s.player, [9, 2], { goal: 'take', item: 'own:ranged' });
    expect((await s.row(s.guard)).weapons?.ranged).toEqual({ quality: 'standard', jammed: false });
  });

  it('is an Action with a free hand, in reach; a refusal costs neither the Action nor Luck', async () => {
    const s = await scene();
    await s.roll();
    expect(await said(s.http(s.player, s.guard, { in_reach: false }))).toEqual([409, CLOSE_ERRORS.OUT_OF_REACH]);
    expect(await said(s.http(s.player, s.guard, { in_reach: undefined }))).toEqual([400, CLOSE_ERRORS.REACH_REQUIRED]);
    expect(await said(s.http(s.player, s.guard, { goal: 'hug' }))).toEqual([400, GRAPPLE_ERRORS.GOAL]);
    expect(await said(s.http(s.player, s.guard, { goal: 'take', item: '__proto__' }))).toEqual([400, GRAPPLE_ERRORS.ITEM]);
    expect(await said(s.http(s.player, s.guard, { goal: 'take' }))).toEqual([400, GRAPPLE_ERRORS.ITEM]);
    expect(await said(s.http(s.player, s.player, { luck_spent: 2 }))).toEqual([409, GRAPPLE_ERRORS.SELF]);
    expect(await said(s.http(s.player, s.guard, { goal: 'break', luck_spent: 2 }))).toEqual([409, GRAPPLE_ERRORS.NOTHING_TO_BREAK]);
    expect(await said(s.http(s.guard, s.player, { luck_spent: 2 }))).toEqual([400, LUCK_ERRORS.ROLL_TYPE]);
    expect((await s.row(s.player)).turn_action).toBeNull();
    const r = ok(await s.http(s.player, s.guard, { luck_spent: 2 })).body as GrabResult;
    expect(r.roll.applied_modifiers).toContainEqual(expect.objectContaining({ source: 'luck', value: 2 }));
    expect((await request(app).get(`/api/game/character/${s.id}`)).body.character.current_luck).toBe(3);
    expect(await said(s.http(s.player, s.guard))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    await expect(s.own(undefined, s.guard, [], { attackKind: 'brawling', distance: undefined, inReach: true })).rejects.toThrow(ATTACK_ERRORS.USED);
  });

  it('needs a hand that no shield, person or body takes', async () => {
    const s = await scene();
    const lame = await s.add('Lame', { shield: { current: 5, max: 5 }, skills: { Brawling: 4 } });
    await s.hold(lame, s.thug); // shield in one hand, the thug in the other
    await expect(s.grab(lame, s.guard, [], { goal: 'take', item: 'melee' })).rejects.toThrow(GRAPPLE_ERRORS.NO_HAND);
  });

  it('is refused while one of them is in a Grapple, and for a combatant without DEX (#252)', async () => {
    const s = await scene();
    await s.hold(s.player, s.guard);
    for (const [a, t] of [[s.thug, s.guard], [s.thug, s.player], [s.guard, s.thug]]) await expect(s.grab(a, t, [])).rejects.toThrow(GRAPPLE_ERRORS.BUSY);
    const blank = await s.add('Blank', { stats: { REF: 5 } });
    await expect(s.grab(s.thug, blank, [])).rejects.toThrow(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
    ok(await s.patch(s.thug, { defeated: true }));
    await expect(s.grab(s.guard, s.thug, [])).rejects.toThrow(ENCOUNTER_ERRORS.COMBATANT_DEFEATED);
    expect(await said(s.http(s.guard, '99999999-9999-4999-8999-999999999999'))).toEqual([404, 'Combatant not found']);
  });
});

describe('in a Grapple', () => {
  const term = { source: 'grapple', value: -2 };

  it('both have -2 on attacks, defenses and checks', async () => {
    const s = await scene();
    const rifle = s.armed('Plain Rifle');
    await s.hold(s.player, s.guard);
    const mine = await s.own(rifle, s.guard, [5, 1, 1]); // 8 + 6 - 2 + 5
    expect(mine.attack).toMatchObject({ rollResult: 17, applied_modifiers: [expect.objectContaining(term)] });
    expect((await s.shot(s.guard, s.thug, [5, 1, 1, 1])).attack).toMatchObject({ rollResult: 17, applied_modifiers: [expect.objectContaining(term)] });
    const punch = await s.own(undefined, s.guard, [5, 5, 1, 1], { attackKind: 'brawling', distance: undefined, inReach: true });
    expect(punch.defense?.applied_modifiers).toEqual([expect.objectContaining(term)]);
    const check = async () => (ok(await post('/api/game/roll', { campaign_id: s.id, stat_name: 'DEX', skill_name: 'Brawling', skill: 6 })).body.applied_modifiers as { source: string }[]).filter((t) => t.source === 'grapple');
    expect(await check()).toHaveLength(1);
    expect((await s.grab(s.guard, s.player, [2, 9], { goal: 'break' }))).toMatchObject({ roll: { applied_modifiers: [expect.objectContaining(term)] }, opponent: { applied_modifiers: [expect.objectContaining(term)] } });
    await s.act(s.player, 'release');
    expect(await check()).toHaveLength(0);
  });

  it('nobody uses a weapon that needs two hands', async () => {
    const s = await scene();
    const long = s.armed('Long Rifle');
    await s.hold(s.thug, s.player);
    expect((await s.status()).weapons?.find((w) => w.inventory_id === long)?.hands_problem).toBe(GRAPPLE_ERRORS.TWO_HANDED);
    await expect(s.own(long, s.thug, [])).rejects.toThrow(GRAPPLE_ERRORS.TWO_HANDED);
    await expect(s.shot(s.thug, s.guard, [], { weaponName: 'Long Rifle', weaponSkill: undefined, weaponType: undefined, weaponDamage: undefined })).rejects.toThrow(GRAPPLE_ERRORS.TWO_HANDED);
    await s.act(s.thug, 'release');
    expect((await s.own(long, s.thug, [5, 1, 1])).attack.rollResult).toBe(19);
  });

  it('letting go is free, also after the Action is used; the rest is not', async () => {
    const s = await scene();
    await s.roll();
    await s.hold(s.player, s.guard);
    expect(await said(s.httpAct(s.player, 'choke'))).toEqual([409, ATTACK_ERRORS.USED]);
    expect(await said(s.httpAct(s.guard, 'release'))).toEqual([409, GRAPPLE_ERRORS.NOT_ATTACKER]);
    ok(await s.httpAct(s.player, 'release'));
    expect(await grapple(s, s.guard)).toBeNull();
    expect(await said(s.httpAct(s.player, 'hug'))).toEqual([400, GRAPPLE_ERRORS.ACT]);
    expect(await said(s.httpAct(s.player, 'release', { modifiers: [] }))).toEqual([400, GRAPPLE_ERRORS.NO_ROLL]);
    expect(await said(s.httpAct(s.player, 'release', { luck_spent: 1 }))).toEqual([400, LUCK_ERRORS.ROLL_TYPE]);
  });

  it('ends when the attacker goes down or out, and when either of them leaves', async () => {
    const s = await scene();
    await s.hold(s.thug, s.guard);
    ok(await s.patch(s.thug, { defeated: true }));
    expect(await grapple(s, s.guard)).toBeNull();
    ok(await s.patch(s.thug, { defeated: false }));
    await s.hold(s.thug, s.guard);
    ok(await s.on(s.thug, 'condition', { unconscious: true }));
    expect(await grapple(s, s.guard)).toBeNull();
    await s.hold(s.guard, s.player);
    ok(await request(app).delete(`${s.at}/combatants/${s.guard}`), 204);
    expect(await grapple(s, s.player)).toBeNull();
  });
});

describe('Choke and Throw', () => {
  it('a Choke deals BODY straight to HP, and leaves whoever would go below 0 at 1 HP and Unconscious', async () => {
    const s = await scene();
    await s.hold(s.player, s.guard);
    expect(await s.act(s.player, 'choke')).toMatchObject({ target: { damage: 6, hp_before: 20, hp_after: 14, death_save_required: false }, chokes: 0 });
    await s.act(s.player, 'choke');
    await s.act(s.player, 'choke');
    const last = await s.act(s.player, 'choke'); // 2 HP left
    expect(last).toMatchObject({ target: { hp_before: 2, hp_after: 1 }, unconscious: true });
    expect(await s.row(s.guard)).toMatchObject({ hp: { current: 1 }, unconscious: true, can_dodge: false, can_move: false, armor: { body: { current: 4 } }, critical_injuries: [] });
    expect(await grapple(s, s.guard)).not.toBeNull(); // held all the same
    expect(await s.act(s.player, 'choke')).toMatchObject({ target: { hp_before: 1, hp_after: 0 } }); // it had no more than 1
  });

  it('exactly 0 is 0', async () => {
    const s = await scene();
    const frail = await s.add('Frail', { hp_max: 6 });
    await s.hold(s.player, frail);
    const r = await s.act(s.player, 'choke');
    expect(r).toMatchObject({ target: { hp_before: 6, hp_after: 0, death_save_required: true } });
    expect(r).not.toHaveProperty('unconscious');
  });

  it('three Rounds in a row knock out; a Round without starts over', async () => {
    const s = await scene();
    const ox = await s.add('Ox', { hp_max: 90 });
    await s.hold(s.guard, ox);
    await s.roll();
    const round = async (choke = true) => {
      const r = choke ? await s.act(s.guard, 'choke') : null;
      const now = (await s.view()).round;
      while ((await s.view()).round === now) await s.next();
      return r;
    };
    expect([(await round())?.chokes, (await round())?.chokes]).toEqual([1, 2]);
    await round(false);
    expect([(await round())?.chokes, (await round())?.chokes]).toEqual([1, 2]);
    const third = await round();
    expect(third).toMatchObject({ chokes: 3, unconscious: true });
    expect((await s.row(ox)).unconscious).toBe(true);
  }, 20000);

  it('a Throw ends the Grapple and leaves them Prone until they Get Up, an Action', async () => {
    const s = await scene();
    await s.hold(s.guard, s.player);
    expect(await s.act(s.guard, 'throw')).toMatchObject({ target: { id: s.player, damage: 5, hp_before: 40, hp_after: 35 } });
    expect(await s.row(s.player)).toMatchObject({ grapple: null, prone: true, can_move: false });
    await s.roll();
    ok(await s.on(s.player, 'get-up'));
    expect(await s.row(s.player)).toMatchObject({ prone: false, can_move: true, turn_action: { attacks: 0 } });
    expect(await said(s.on(s.player, 'get-up'))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    expect(await said(s.http(s.player, s.guard))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    expect(await said(s.on(s.thug, 'get-up'))).toEqual([409, GRAPPLE_ERRORS.NOT_PRONE]);
  });

  it('need a known BODY (#252)', async () => {
    const s = await scene();
    const blank = await s.add('Blank', { stats: { DEX: 6 } });
    await s.hold(blank, s.guard);
    await expect(s.act(blank, 'choke')).rejects.toThrow(GRAPPLE_ERRORS.NO_BODY);
    await s.act(blank, 'release');
    await s.hold(s.thug, blank);
    await expect(s.act(s.thug, 'human_shield')).rejects.toThrow(GRAPPLE_ERRORS.NO_BODY); // the HP of the body they would leave
  });
});

describe('Unconscious', () => {
  it('takes no Action, does not dodge, and a Melee Attack or a Grab lands', async () => {
    const s = await scene();
    ok(await s.on(s.thug, 'condition', { unconscious: true }));
    await expect(s.shot(s.thug, s.player, [])).rejects.toThrow(GRAPPLE_ERRORS.UNCONSCIOUS);
    await expect(s.grab(s.thug, s.player, [])).rejects.toThrow(GRAPPLE_ERRORS.UNCONSCIOUS);
    expect(await s.own(undefined, s.thug, [2, 1, 1], { attackKind: 'brawling', distance: undefined, inReach: true })).toMatchObject({ attack: { hit: true }, defense: { mode: 'none' } });
    const r = await s.grab(s.player, s.thug, [2]);
    expect(r).toMatchObject({ won: true });
    expect(r).not.toHaveProperty('opponent');
    ok(await s.on(s.thug, 'condition', { unconscious: false }));
    expect((await s.row(s.thug)).unconscious).toBe(false);
    expect(await said(s.on(s.thug, 'condition', {}))).toEqual([400, GRAPPLE_ERRORS.CONDITION]);
    expect((await s.on(s.thug, 'condition', { prone: 'yes' })).status).toBe(400);
  });

  it('holds for the player too: no attack, no jack-in Action, no shield in the way', async () => {
    const s = await scene();
    const rifle = s.armed('Plain Rifle');
    ok(await s.on(s.player, 'condition', { unconscious: true }));
    expect(await said(s.http(s.player, s.guard))).toEqual([409, GRAPPLE_ERRORS.UNCONSCIOUS]);
    await expect(s.own(rifle, s.guard, [])).rejects.toThrow(GRAPPLE_ERRORS.UNCONSCIOUS);
    expect(await said(s.httpAct(s.player, 'release'))).toEqual([409, GRAPPLE_ERRORS.UNCONSCIOUS]);
    const aid = { campaign_id: s.id, skill: 'First Aid', skill_level: 5 };
    expect(await said(post('/api/game/stabilize', aid))).toEqual([409, GRAPPLE_ERRORS.UNCONSCIOUS]);
    expect(await said(post('/api/game/treat-injury', { ...aid, injury_name: '[EXAMPLE]', body_part: 'body', kind: 'quick_fix' }))).toEqual([409, GRAPPLE_ERRORS.UNCONSCIOUS]);
    expect((await said(post('/api/game/stabilize', { ...aid, actor_tech: 5, treater_id: helperNpc(db, s.id) })))[1]).not.toBe(GRAPPLE_ERRORS.UNCONSCIOUS); // somebody else can
    ok(await post(`${s.at}/end`));
    ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
    expect((await s.view()).combatants[0].unconscious).toBe(false); // it ends with the fight
  });

  it('goes with the character, like a Grapple', async () => {
    const s = await scene();
    await s.front(s.thug, s.player);
    ok(await s.on(s.player, 'condition', { prone: true, unconscious: true }));
    await campaignManager.assignCharacter(s.id, { name: '[EXAMPLE] W', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 }, hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills: [], death_save: 6, critical_injuries: [] } as never);
    expect(await s.row(s.player)).toMatchObject({ grapple: null, prone: false, unconscious: false });
    expect(await s.row(s.thug)).toMatchObject({ grapple: null, shield: null });
  });

  it('what the old character took is on the ground for its owner', async () => {
    const s = await scene();
    for (const item of ['ranged', 'shield'] as const) expect((await s.grab(s.player, s.guard, [9, 2], { goal: 'take', item })).won).toBe(true);
    const pick = () => said(s.on(s.guard, 'pick-up', { attack_kind: 'ranged' }));
    expect(await pick()).toEqual([409, GRAPPLE_ERRORS.HELD]);
    await campaignManager.unassignCharacter(s.id);
    ok(await s.on(s.guard, 'pick-up', { attack_kind: 'ranged' }));
    ok(await s.on(s.guard, 'shield', { in_hand: true }));
  });

  it('holds without a character row too', async () => {
    const s = await scene();
    await campaignManager.unassignCharacter(s.id);
    ok(await s.on(s.player, 'condition', { unconscious: true }));
    expect(await said(s.http(s.player, s.guard))).toEqual([409, GRAPPLE_ERRORS.UNCONSCIOUS]);
    expect(await said(post(`/api/netrunning/meat-action/${s.id}`))).toEqual([409, GRAPPLE_ERRORS.UNCONSCIOUS]);
    expect(await said(post(`/api/netrunning/jack-in/${s.id}`, { architectureId: s.id }))).toEqual([409, GRAPPLE_ERRORS.UNCONSCIOUS]);
  });

  it('avoids no trap', async () => {
    const s = await scene();
    const trap = (...values: number[]) => dice(async (rng) =>
      combatService.trapStrike(s.id, {} as never, [s.thug], { dice: { count: 2, sides: 6 }, check: { dv: 5, skill: SYN_SKILL_BODY.name } }, { rng }), ...values);
    expect(await trap(5)).toMatchObject([{ check: { total: 10, passed: true } }]);
    ok(await s.on(s.thug, 'condition', { unconscious: true }));
    const [caught] = await trap(5, 5); // the dice of the trap, no check
    expect(caught).toMatchObject({ hp_after: 14 });
    expect(caught).not.toHaveProperty('check');
  });

  it('nobody acts as a character the GM plays', async () => {
    const s = await scene();
    const gm = vi.spyOn(inventoryService, 'isGmControlled').mockReturnValue(true);
    try {
      expect(await said(s.http(s.player, s.guard))).toEqual([409, CONTROL_ERRORS.GM]);
      expect(await said(s.httpAct(s.player, 'choke'))).toEqual([409, CONTROL_ERRORS.GM]);
    } finally { gm.mockRestore(); }
  });

  it('is over after a minute of Rounds', async () => {
    const s = await scene();
    ok(await s.on(s.thug, 'condition', { unconscious: true })); // before anybody counts Rounds
    await s.roll();
    for (let i = 0; i < 20; i += 1) for (let t = 0; t < 2; t += 1) await s.next(); // #531: their Turns pass over them
    expect([(await s.view()).round, (await s.row(s.thug)).unconscious]).toEqual([21, true]);
    for (let t = 0; t < 2; t += 1) await s.next();
    expect((await s.row(s.thug)).unconscious).toBe(false);
  }, 30000);
});

describe('a Human Shield', () => {
  it('takes a shot in the body as itself: armor, ablation, injuries, HP', async () => {
    const s = await scene();
    await s.front(s.player, s.thug);
    expect((await s.row(s.player)).shield).toMatchObject({ kind: 'human', of: s.thug, in_hand: true });
    expect((await s.status()).in_cover).toBe(true);
    const r = await s.shot(s.guard, s.player, [5, 5, 4, 4], { interpose: true });
    expect(r).toMatchObject({ attack: { hit: true }, hp_after: 40, human_shield: { id: s.thug, hp_before: 20, hp_after: 11, damage: { raw_damage: 13 } } });
    expect(r).not.toHaveProperty('damage');
    expect(await s.row(s.thug)).toMatchObject({ hp: { current: 11 }, armor: { body: { current: 3 } } });
    const crit = await s.shot(s.guard, s.player, [5, 6, 6, 1, 3, 4], { interpose: true });
    expect(crit.human_shield?.critical_injuries).toBeDefined();
    expect((await s.status()).critical_injuries).toEqual([]);
    expect((await s.row(s.thug)).critical_injuries).toHaveLength(1);
  });

  it('a miss reaches nobody', async () => {
    const s = await scene();
    await s.front(s.player, s.thug);
    expect(await s.shot(s.guard, s.player, [1, 9], { interpose: true, distance: 35 })).not.toHaveProperty('human_shield');
    expect((await s.row(s.thug)).hp?.current).toBe(20);
  });

  it('stops no Melee Attack, no Aimed Shot at the head, not its own shots, and does not dodge', async () => {
    const s = await scene();
    await s.front(s.player, s.thug);
    await expect(s.shot(s.guard, s.player, [], { attackKind: 'melee', weaponSkill: undefined, weaponType: undefined, distance: undefined, inReach: true, interpose: true })).rejects.toThrow(GRAPPLE_ERRORS.MELEE);
    await expect(s.shot(s.guard, s.player, [], { location: 'head', interpose: true })).rejects.toThrow(GRAPPLE_ERRORS.HEAD);
    await expect(s.shot(s.thug, s.player, [], { interpose: true })).rejects.toThrow(GRAPPLE_ERRORS.OWN_SHOT);
    expect((await s.row(s.thug)).can_dodge).toBe(false);
    await expect(s.shot(s.guard, s.thug, [], { dodge: true })).rejects.toThrow(GRAPPLE_ERRORS.NO_DODGE);
    expect((await s.shot(s.guard, s.player, [5, 1, 1, 1])).hp_after).toBe(37); // nobody has to
  });

  it("can be the player, in front of an NPC another NPC shoots at", async () => {
    const s = await scene();
    await s.front(s.thug, s.player);
    const r = await s.shot(s.guard, s.thug, [5, 4, 4, 4], { interpose: true });
    expect(r).toMatchObject({ target_kind: 'npc', hp_after: 20, human_shield: { id: s.player, hp_before: 40, hp_after: 28 } });
    expect((await s.status()).hp.current).toBe(28);
    // at 0 HP they can still be hit
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 28 }));
    expect(await s.shot(s.guard, s.thug, [5, 1, 1, 1, 3, 4], { interpose: true })).toMatchObject({ human_shield: { hp_after: 0, death_save_required: true } });
  });

  it('is hurt once by a shell, and a blast is the GM\'s to settle', async () => {
    const s = await scene();
    const wide = s.armed('Boomstick', 'Basic', 'shell');
    await s.front(s.guard, s.thug).catch(() => undefined); // the guard has a shield in hand
    ok(await s.on(s.guard, 'shield', { in_hand: false }));
    await s.act(s.guard, 'human_shield');
    const r = await s.area('shell', wide, [{ id: s.guard, dodge: false, interpose: true }, { id: s.thug, dodge: false }], [8, 3, 3, 2]);
    expect(r.targets).toEqual([expect.objectContaining({ target_id: s.guard, human_shield: expect.objectContaining({ id: s.thug }) })]);
    expect((await s.row(s.guard)).hp?.current).toBe(20);
    expect((await s.row(s.thug)).hp?.current).toBe(16); // 8 - 4, once
    const launcher = s.armed('Grenade Launcher', 'Plain', 'grenade');
    const boom = await s.area('blast', launcher, [{ id: s.guard, dodge: false, interpose: true }], [8, 3, 3, 3]);
    expect(boom.targets[0]).toMatchObject({ open: true, hp_after: 20 });
  });

  it('is cover against Suppressive Fire', async () => {
    const s = await scene();
    const rifle = s.armed('Plain Rifle');
    ok(await s.on(s.guard, 'shield', { in_hand: false }));
    await s.front(s.guard, s.thug);
    await expect(s.area('suppressive', rifle, [{ id: s.guard, dodge: false }], [])).rejects.toThrow(SHIELD_ERRORS.BEHIND);
  });

  it('leaves no hand for another shield', async () => {
    const s = await scene();
    const tin = s.buy('armor:tin shield');
    ok(await s.equip(tin));
    await s.hold(s.player, s.thug);
    await expect(s.act(s.player, 'human_shield')).rejects.toThrow(GRAPPLE_ERRORS.SHIELD);
    ok(await s.equip(tin, false));
    await s.act(s.player, 'human_shield');
    expect(await said(s.equip(tin))).toEqual([409, GRAPPLE_ERRORS.SHIELD]);
  });

  it('a shield the GM gives somebody who holds a body lies next to them', async () => {
    const s = await scene();
    await s.front(s.thug, s.player);
    ok(await s.patch(s.thug, { shield: { current: 10, max: 10 } }));
    await s.act(s.thug, 'release');
    expect((await s.row(s.thug)).shield).toMatchObject({ current: 10, in_hand: false });
  });

  it('who is dead is a body: an ordinary shield with HP, dropped with an Action', async () => {
    const s = await scene();
    await s.front(s.player, s.thug);
    ok(await s.patch(s.thug, { defeated: true }));
    expect(await s.row(s.player)).toMatchObject({ grapple: null, shield: { kind: 'corpse', of: s.thug, current: 5, max: 5 } });
    expect(await said(post('/api/game/damage', { campaign_id: s.id, amount: 2, interpose_shield: true }))).toEqual([200, undefined]);
    const r = await s.shot(s.guard, s.player, [5, 5, 4, 4], { interpose: true });
    expect(r).toMatchObject({ hp_after: 40, shield: { absorbed: 3, destroyed: true, excess_lost: 10 } });
    expect((await s.row(s.player)).shield).toBeNull();
    ok(await s.patch(s.thug, { defeated: false }));
    await s.front(s.player, s.thug);
    ok(await s.patch(s.thug, { defeated: true }));
    await s.roll();
    ok(await s.httpAct(s.player, 'drop_body'));
    expect(await s.row(s.player)).toMatchObject({ shield: null, turn_action: { attacks: 0 } });
    expect(await said(s.httpAct(s.player, 'drop_body'))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
  });

  it('a hit the GM types in is entered on the row of the person', async () => {
    const s = await scene();
    await s.front(s.player, s.thug);
    expect(await said(post('/api/game/damage', { campaign_id: s.id, amount: 5, interpose_shield: true }))).toEqual([400, DAMAGE_ROUTE_ERRORS.HUMAN_SHIELD]);
  });
});

describe('around it', () => {
  it('a stabilized character is Unconscious in a fight', async () => {
    const s = await scene();
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 40 }));
    // The server's dice come from crypto; a 4 is a 5 on a d10
    const random = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((buf) => { (buf as Uint8Array).fill(4); return buf; });
    try { expect(ok(await post('/api/game/stabilize', { campaign_id: s.id, skill: 'First Aid', skill_level: 10, actor_tech: 10, treater_id: helperNpc(db, s.id) })).body.success).toBe(true); } finally { random.mockRestore(); }
    expect((await s.row(s.player)).unconscious).toBe(true);
  });

  it('what a NET check of the runner takes from the body has the -2 too', async () => {
    const s = await scene();
    const terms = () => combatService.woundTerms(s.id, { character: { hp: { current: 40, max: 40 } } } as never);
    expect(terms()).toEqual([]);
    await s.hold(s.thug, s.player);
    expect(terms()).toEqual([expect.objectContaining({ source: 'grapple', value: -2 })]);
  });
});

describe('a jam on a weapon that is not in the hand', () => {
  it("is not cleared while somebody else holds the character's weapon, nor on the ground", async () => {
    const s = await scene();
    const rifle = s.armed('Plain Rifle');
    const row = db.getDatabase().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(rifle) as { item_data: string };
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row.item_data), jammed: true }), rifle);
    await s.grab(s.guard, s.player, [9, 2], { goal: 'take', item: rifle });
    const clear = () => said(post('/api/game/clear-jam', { campaign_id: s.id, inventory_id: rifle }));
    expect((await clear())[0]).toBe(409);
    ok(await s.patch(s.guard, { defeated: true }));
    expect(await clear()).toEqual([409, MAGAZINE_ERRORS.ON_THE_GROUND]);
    ok(await s.equip(rifle));
    expect((await clear())[0]).toBe(200);
  });

  it("nor on an NPC's weapon that somebody took", async () => {
    const s = await scene();
    ok(await s.patch(s.guard, { weapon_quality: { ranged: 'poor' } }));
    db.getDatabase().prepare('UPDATE encounter_combatants SET weapons = ? WHERE id = ?')
      .run(JSON.stringify({ ranged: { quality: 'poor', jammed: true, dropped: true, taken_by: s.player }, melee: { quality: 'standard', jammed: false } }), s.guard);
    expect(await said(s.on(s.guard, 'clear-jam', { attack_kind: 'ranged' }))).toEqual([409, MAGAZINE_ERRORS.ON_THE_GROUND]);
  });
});

describe('Unconscious', () => {
  /** A drone the character runs as an Agent. */
  const drone = async (s: Scene) => {
    const id = await s.add('Drone', { stats: {}, skills: {}, hp_max: 20 });
    encounterService.setDefenseSpot(s.id, id, '');
    await updateJson(confinedPath(getDataDir(), `campaigns/${s.id}/world-state.json`), (w: object) => ({
      ...w, defenses: [{ id: 'def-0-1', name: '[EXAMPLE] Drone', kind: 'active', architecture: 'lab', level: '1', countered: true, combatant: { encounter: s.e.id, id } }],
    }), {} as object, getDataDir());
    return id;
  };
  it('whoever runs a drone does not defend for it: a Melee Attack lands and nothing is dodged', async () => {
    const s = await scene();
    const target = await drone(s);
    expect((await s.shot(s.thug, target, [5, 5, 1, 1, 1], { dodge: true })).defense).toMatchObject({ mode: 'dodge' });
    encounterService.setUnconscious(s.id, s.player, true);
    await expect(s.shot(s.thug, target, [], { dodge: true })).rejects.toMatchObject({ statusCode: 409 });
    const blow = await dice((rng) => combatService.resolveAttack(s.id, {
      encounterId: s.e.id, attackerId: s.thug, targetId: target, attackKind: 'brawling', location: 'body', dodge: false, modifiers: [],
    } as AttackRequest, rng), 2, 3, 1);
    expect(blow).toMatchObject({ attack: { hit: true }, defense: { mode: 'none' } });
  });

  it('nobody Unconscious opposes a check', async () => {
    const s = await scene();
    encounterService.setUnconscious(s.id, s.guard, true);
    expect(await said(post('/api/game/roll', { campaign_id: s.id, stat_name: 'DEX', skill: 4, opposed: { player_skill: 'Stealth', opponent_id: s.guard, skill: 'Perception' } })))
      .toEqual([409, OPPOSED_ERRORS.UNCONSCIOUS]);
    const name = (await s.row(s.guard)).name;
    encounterService.addNpc(s.id, { name, stats: { INT: 3 }, hp_max: 10 }); // another one of that name is awake
    const r = ok(await post('/api/game/roll', { campaign_id: s.id, stat_name: 'DEX', skill: 2, opposed: { player_skill: 'Stealth', opponent: name, skill: 'Perception', stat: 'INT' } }));
    expect(r.body.opposed.opponent).toMatchObject({ name, stat: 3 });
  });

  it('a row that becomes a Defense keeps no condition of a person', async () => {
    const s = await scene();
    encounterService.setUnconscious(s.id, s.guard, true);
    encounterService.setDefenseSpot(s.id, s.guard, '');
    expect((await s.row(s.guard)).unconscious).toBe(false);
  });
});

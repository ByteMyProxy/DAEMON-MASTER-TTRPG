// #521: Aimed Shots at a leg and a held item through the real app and SQLite (Core Rulebook PDF p.171, p.127, p.187-188, FAQ).
// Invented [EXAMPLE] data; 'Broken Leg' is real because the rule names it.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYNTHETIC_CORE, SYN_INJURIES_BODY, SYN_INJURIES_HEAD, SYN_RANGE_TABLE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { AIM_ERRORS } from '../../shared/combat/aimedShot.js';
import { FIRE_ERRORS } from '../../shared/combat/fireModes.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { ENCOUNTER_ERRORS, WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import type { ActiveCriticalInjury } from '../../shared/types/character.js';
import type { CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { HitInput, HitTarget } from '../services/combat/CombatService.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';

const weapon = (name: string, more: object = {}) => ({ name, type: 'melee', damage: '2d6', rof: 2, cost: 20, skill: 'Melee Weapon', concealable: true, availability: 'cheap', melee_class: 'light', description: '[EXAMPLE]', ...more });
const seed = (over: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [...SYNTHETIC_CORE.weapons, weapon('Tin Knife'), weapon('Big Tube', { type: 'ranged', skill: 'Heavy Weapons', melee_class: undefined, magazine: 1, rof: 1 })],
    armor: [...SYNTHETIC_CORE.armor, { name: 'Tin Shield', hp: 6, penalty: 0, covers: ['body'], cost: 80, availability: 'premium', description: '[EXAMPLE]' }],
    'range-table': [...SYN_RANGE_TABLE, { name: '[EXAMPLE] rocket range', mode: 'single', weapon: 'Rocket Launcher', bands: [{ from: 0, to: 99, dv: 10 }] }],
    ...over,
  } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { seed(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const seq = (...dice: number[]) => () => { const d = dice.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; };

async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Aim', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 6, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Melee Weapon', level: 10 }, { name: 'Athletics', level: 10 }], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, quantity = 1, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity, ...more }] as never, 'street').items[0].id;
  const equip = (row: string, equipped = true) => request(app).patch(`/api/inventory/${c}/items/${row}`).send({ equipped });
  const own = async (key: string, quantity = 1) => { const row = buy(key, quantity); ok(await equip(row)); return row; };
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  ok(await post(`/api/game/encounter/${id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 8, BODY: 5 }, hp_max: 60, armor: { body: { current: 7, max: 7 } }, skills: { 'Melee Weapon': 10 } }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const e = await view();
  const [player, npc] = ['player', 'npc'].map((k) => e.combatants.find((x) => x.kind === k)!.id);
  const base = { encounterId: e.id, attackKind: 'melee' as const, dodge: false, modifiers: [] };
  /** Defender d10, attacker d10, damage dice. */
  const mine = (row: string, dice: number[], more: object = {}): Promise<CombatResult> =>
    combatService.resolveAttack(id, { ...base, attackerId: player, targetId: npc, weaponInventoryId: row, location: 'body', ...more }, seq(...dice));
  const theirs = (dice: number[], more: object = {}): Promise<CombatResult> =>
    combatService.resolveAttack(id, { ...base, attackerId: npc, targetId: player, weaponDamage: '2d6', location: 'body', ...more }, seq(...dice));
  const http = (more: object) => post('/api/game/attack', { campaign_id: id, encounter_id: e.id, attacker_id: npc, target_id: player, attack_kind: 'melee', weapon_damage: '2d6', in_reach: true, ...more });
  const strike = (weapon: string) => http({ attacker_id: player, target_id: npc, weapon_damage: undefined, weapon_inventory_id: weapon });
  /** Rolls Initiative and goes on until it is the player's Turn. */
  const myTurn = async () => {
    ok(await post(`/api/game/encounter/${id}/initiative`));
    for (let now = await view(); now.active_combatant_id !== player; now = await view()) {
      ok(await post(`/api/game/encounter/${id}/next-turn`, { expected_active_id: now.active_combatant_id, expected_version: now.turn_version }));
    }
  };
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const ganger = async () => (await view()).combatants.find((x) => x.id === npc)!;
  const items = () => inventoryService.getInventory(c);
  const pickUp = (body: object = { attack_kind: 'melee' }, who = npc) => post(`/api/game/encounter/${id}/combatants/${who}/pick-up`, body);
  return { id, c, e, player, npc, buy, equip, own, mine, theirs, http, strike, myTurn, status, ganger, items, pickUp };
}
const names = (list: readonly ActiveCriticalInjury[]) => list.map((i) => i.name);
const row = async (s: Awaited<ReturnType<typeof scene>>, name: string) => (await s.status()).weapons.find((w) => w.name === name);

describe('a leg, one hit', () => {
  const target = (more: Partial<HitTarget> = {}): HitTarget => ({
    hp: { current: 40, max: 40 }, sources: [{ kind: 'legacy', inventoryId: null, name: 'Armor', covers: ['body'], current: 7, max: 7 }], injuries: [], deathSavePenalty: 0, ...more,
  });
  const shot = (rolls: number[], more: object = {}): HitInput => ({ kind: 'attack', damage: { rolls, sides: 6 }, location: 'body', attackKind: 'ranged', aim: 'leg', ...more }) as HitInput;
  const broken = (more: object = {}): ActiveCriticalInjury => ({ name: 'Broken Leg', effect: '', body_part: 'body', treated: false, ...more });

  it('breaks with any damage through SP, for 5 Bonus Damage and no roll on the table', () => {
    const out = combatService.applyHit(target(), shot([4, 4]), seq());
    expect(out).toMatchObject({ aimedInjury: { name: 'Broken Leg', body_part: 'body', treated: false }, hpAfter: 34, damage: { penetrating_damage: 1, bonus_damage: 5, multiplier: 1 } });
    expect(out.injury).toBeUndefined();
    expect(combatService.applyHit(target(), shot([3, 4]), seq())).toMatchObject({ hpAfter: 40, damage: { bonus_damage: 0 } });
    expect(combatService.applyHit(target(), shot([3, 4]), seq()).aimedInjury).toBeUndefined();
  });

  it('comes on top of a rolled Critical Injury, each with its Bonus Damage (FAQ)', () => {
    const out = combatService.applyHit(target(), shot([6, 6]), seq(2, 2)); // 2d6 = 4
    expect([out.injuries[0]?.name, out.aimedInjury?.name, out.damage.bonus_damage, out.hpAfter]).toEqual(['Punctured Lung', 'Broken Leg', 10, 25]);
    // the table gave one leg, the aim breaks the other
    const both = combatService.applyHit(target(), shot([6, 6]), seq(4, 4));
    expect([both.injuries[0]?.name, both.aimedInjury?.name]).toEqual(['Broken Leg', 'Broken Leg']);
    // two sixes that do not get through SP are a Critical Injury, but no damage through SP
    const stopped = combatService.applyHit(target({ sources: [{ kind: 'legacy', inventoryId: null, name: 'Armor', covers: ['body'], current: 18, max: 18 }] }), shot([6, 6]), seq(2, 2));
    expect([stopped.injuries[0]?.name, stopped.aimedInjury, stopped.damage.bonus_damage]).toEqual(['Punctured Lung', undefined, 5]);
  });

  it('needs a leg that is whole; Rubber and a body that is full of injuries break none', () => {
    expect(combatService.applyHit(target({ injuries: [broken({ quick_fixed: true })] }), shot([4, 4]), seq()).aimedInjury?.name).toBe('Broken Leg');
    for (const [t, more] of [
      [target({ injuries: [broken(), broken({ quick_fixed: true })] }), {}],
      [target(), { spares: true }],
      [target({ injuries: Array.from({ length: 22 }, (_, i) => ({ ...broken(), name: `[EXAMPLE] ${i}` })) }), {}],
    ] as const) {
      const out = combatService.applyHit(t, shot([4, 4], more), seq());
      expect([out.aimedInjury, out.damage.bonus_damage, out.hpAfter]).toEqual([undefined, 0, 39]);
    }
  });
});

describe('a leg in a fight', () => {
  it('breaks on the NPC and on the player, at -8', async () => {
    const s = await scene();
    const knife = await s.own('weapons:tin knife');
    // 8 + 10 - 8 + 9 = 19 against 8 + 5; 4 + 4 through half of SP 7
    const r = await s.mine(knife, [5, 9, 4, 4], { location: 'leg' });
    expect(r).toMatchObject({ attack: { rollResult: 19, applied_modifiers: [{ label: 'Aimed Shot', value: -8 }] }, aimed_injury: { name: 'Broken Leg' }, damage: { location: 'body', bonus_damage: 5 } });
    expect(names((await s.ganger()).critical_injuries)).toEqual(['Broken Leg']);
    for (const legs of [1, 2]) {
      expect((await s.theirs([5, 9, 1, 2], { location: 'leg' })).aimed_injury?.name).toBe('Broken Leg');
      expect(names((await s.status()).critical_injuries)).toHaveLength(legs);
    }
    expect((await s.theirs([5, 9, 1, 2], { location: 'leg' })).aimed_injury).toBeUndefined(); // both are broken
  });

  it('two broken legs are two injuries: two Quick Fixes and two Treatments', async () => {
    const s = await scene();
    for (const _ of [1, 2]) await s.theirs([5, 9, 1, 2], { location: 'leg' });
    ok(await post(`/api/game/encounter/${s.id}/end`));
    const treaterId = helperNpc(db, s.id);
    const treat = (kind: 'quick_fix' | 'treatment') => combatService.treatInjury(s.id, { injuryName: 'Broken Leg', bodyPart: 'body', kind, skill: 'Paramedic', treaterId, skillLevel: 10, actorTech: 10 }, seq(9));
    const state = async () => (await s.status()).critical_injuries.map((i) => (i.treated ? 'treated' : i.quick_fixed ? 'fixed' : 'open'));
    expect((await treat('quick_fix')).success).toBe(true);
    expect((await state()).sort()).toEqual(['fixed', 'open']);
    await treat('quick_fix');
    expect(await state()).toEqual(['fixed', 'fixed']);
    await expect(treat('quick_fix')).rejects.toThrow('already has a Quick Fix');
    await treat('treatment');
    await treat('treatment');
    expect(await state()).toEqual(['treated', 'treated']);
  });

  it('is refused without the row of the catalog (#252), and nothing is used up', async () => {
    const s = await scene();
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    seed({ 'critical-injuries': [...SYN_INJURIES_BODY.filter((i) => i.name !== 'Broken Leg'), ...SYN_INJURIES_HEAD] });
    try { expect(await said(s.http({ location: 'leg' }))).toEqual([409, AIM_ERRORS.NO_INJURY]); } finally { seed(); }
    ok(await s.http({ location: 'leg' }));
    expect(await said(s.http({ location: 'leg' }))).toEqual([409, ATTACK_ERRORS.USED]); // an Aimed Shot is the whole Action
  });
});

describe('a held item', () => {
  it('the player drops it when damage gets through; picking it up is their Action', async () => {
    const s = await scene();
    const knife = await s.own('weapons:tin knife');
    expect((await s.theirs([5, 9, 1, 2], { location: 'held_item', heldItem: knife })).dropped).toEqual({ name: 'Tin Knife' });
    expect(await row(s, 'Tin Knife')).toMatchObject({ equipped: false, dropped: true });
    await expect(s.mine(knife, [])).rejects.toThrow(WEAPON_ERRORS.NOT_EQUIPPED);
    expect(await said(s.http({ location: 'held_item', held_item: knife }))).toEqual([409, AIM_ERRORS.NOT_HELD]); // not in hand any more
    expect(() => inventoryService.sellItem(s.c, knife)).toThrow(AIM_ERRORS.SALE);
    await s.myTurn();
    ok(await s.equip(knife));
    expect(await row(s, 'Tin Knife')).toMatchObject({ equipped: true });
    expect((await row(s, 'Tin Knife'))!.dropped).toBeUndefined();
    expect(await said(s.strike(knife))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
  });

  it('without an Action left it stays on the ground; taking another weapon in hand costs none', async () => {
    const s = await scene();
    const [knife, baton] = [await s.own('weapons:tin knife'), s.buy('weapons:practice baton')];
    await s.theirs([5, 9, 1, 2], { location: 'held_item', heldItem: knife });
    await s.myTurn();
    ok(await s.equip(baton));
    ok(await s.strike(baton));
    expect(await said(s.equip(knife))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    expect(await row(s, 'Tin Knife')).toMatchObject({ equipped: false, dropped: true });
    ok(await post(`/api/game/encounter/${s.id}/end`));
    ok(await s.equip(knife)); // no fight, no Action
  });

  it('armor that stops the damage keeps it in hand; a miss too', async () => {
    const s = await scene();
    const knife = await s.own('weapons:tin knife');
    await s.own('armor:padded vest'); // SP 7, half against a blade: 4
    expect((await s.theirs([5, 9, 1, 2], { location: 'held_item', heldItem: knife })).dropped).toBeUndefined();
    expect((await s.theirs([9, 2], { location: 'held_item', heldItem: knife })).attack.hit).toBe(false);
    expect(await row(s, 'Tin Knife')).toMatchObject({ equipped: true });
  });

  it('a shield falls and protects nobody; of a stack only one weapon falls', async () => {
    const s = await scene();
    const [shield, knives] = [await s.own('armor:tin shield'), await s.own('weapons:tin knife', 3)];
    expect((await s.theirs([5, 9, 1, 2], { location: 'held_item', heldItem: shield })).dropped).toEqual({ name: 'Tin Shield' });
    expect((await s.status()).shields).toMatchObject([{ equipped: false, dropped: true }]);
    await s.theirs([5, 9, 1, 2], { location: 'held_item', heldItem: knives });
    expect(s.items().filter((i) => i.item_name === 'Tin Knife').map((i) => [i.quantity, i.equipped]).sort()).toEqual([[1, 0], [2, 1]]);
  });

  it("only what is in the player's own hand: no armor, bag, foreign or unknown row", async () => {
    const [s, other] = [await scene(), await scene()];
    for (const id of [await s.own('armor:padded vest'), s.buy('weapons:tin knife'), await other.own('weapons:tin knife'), '11111111-1111-4111-8111-111111111111']) {
      expect(await said(s.http({ location: 'held_item', held_item: id }))).toEqual([409, AIM_ERRORS.NOT_HELD]);
    }
    expect(await said(s.http({ location: 'held_item', held_item: 'melee' }))).toEqual([409, AIM_ERRORS.NOT_HELD]);
  });

  it('an NPC loses the weapon of that kind until it picks it up, its Action, or draws another', async () => {
    const s = await scene();
    const knife = await s.own('weapons:tin knife');
    const disarm = (heldItem = 'melee') => s.mine(knife, [5, 9, 4, 4], { location: 'held_item', heldItem });
    expect((await disarm()).dropped).toEqual({ name: 'Melee weapon' });
    expect((await s.ganger()).weapons).toEqual({ ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false, dropped: true } });
    await expect(disarm()).rejects.toThrow(AIM_ERRORS.NOT_HELD);
    expect(await said(s.http({}))).toEqual([409, AIM_ERRORS.DROPPED]);
    ok(await s.http({ attack_kind: 'brawling', weapon_damage: undefined })); // bare hands
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    expect(ok(await s.pickUp()).body).toMatchObject({ was_dropped: true, combatant: { weapons: { melee: { jammed: false } } } });
    expect(ok(await s.pickUp()).body.was_dropped).toBe(false); // nothing there, nothing spent
    expect(await said(s.http({}))).toEqual([409, ATTACK_ERRORS.USED]);
    expect((await s.pickUp({ attack_kind: 'thrown' })).status).toBe(400);
    expect(await said(s.pickUp(undefined, s.player))).toEqual([409, ENCOUNTER_ERRORS.PLAYER_LOCKED]);
  });

  it('another weapon in an NPC\'s hand is said with its quality, the same one too', async () => {
    const s = await scene();
    await s.mine(await s.own('weapons:tin knife'), [5, 9, 4, 4], { location: 'held_item', heldItem: 'melee' });
    const patch = (weapon_quality: object) => request(app).patch(`/api/game/encounter/${s.id}/combatants/${s.npc}`).send({ weapon_quality });
    expect(ok(await patch({ ranged: 'poor' })).body.combatant.weapons.melee.dropped).toBe(true);
    expect(ok(await patch({ melee: 'standard' })).body.combatant.weapons.melee).toEqual({ quality: 'standard', jammed: false });
    expect((await patch({ melee: { dropped: true } })).status).toBe(400);
  });

  it('a thrown weapon lies on the ground as well', async () => {
    const s = await scene();
    const knife = await s.own('weapons:tin knife');
    const thrown = combatService.resolveAttack.bind(combatService);
    seed({ 'range-table': [...SYN_RANGE_TABLE, { name: '[EXAMPLE] launcher', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 60, dv: 8 }] }] });
    try {
      // a thrown knife can be aimed; the leg behind SP 7 whole
      const r = await thrown(s.id, { encounterId: s.e.id, attackerId: s.player, targetId: s.npc, attackKind: 'thrown', weaponInventoryId: knife, distance: 5, location: 'leg', dodge: false, modifiers: [] }, seq(5, 4, 4));
      expect(r).toMatchObject({ thrown: true, aimed_injury: { name: 'Broken Leg' } });
    } finally { seed(); }
    expect(await row(s, 'Tin Knife')).toMatchObject({ equipped: false, dropped: true });
  });

  it('the mark is the server\'s: not taken from the catalog, gone from a copy', async () => {
    const s = await scene();
    const knife = await s.own('weapons:tin knife');
    await s.theirs([5, 9, 1, 2], { location: 'held_item', heldItem: knife });
    expect(JSON.parse(s.items().find((i) => i.id === knife)!.item_data).dropped).toBe(true);
    const copy = campaignManager.getCampaignCharacterId((await scene()).id)!;
    db.getDatabase().prepare('DELETE FROM character_inventory WHERE character_id = ?').run(copy);
    db.getDatabase().prepare('DELETE FROM character_money WHERE character_id = ?').run(copy);
    inventoryService.cloneInventory(s.c, copy);
    expect(inventoryService.getInventory(copy).filter((i) => i.item_name === 'Tin Knife').map((i) => JSON.parse(i.item_data).dropped)).toEqual([undefined]);
  });
});

describe('what is refused', () => {
  it('an unknown area, an item that is missing, misplaced or misshapen', async () => {
    const s = await scene();
    expect(await said(s.http({ location: 'arm' }))).toEqual([400, AIM_ERRORS.AREA]);
    for (const held_item of [undefined, null, 7, ['melee'], 'lamp', {}]) expect(await said(s.http({ location: 'held_item', held_item }))).toEqual([400, AIM_ERRORS.ITEM_REQUIRED]);
    expect(await said(s.http({ location: 'leg', held_item: 'melee' }))).toEqual([400, AIM_ERRORS.ITEM_ONLY]);
    expect(await said(s.http({ held_item: 'melee' }))).toEqual([400, AIM_ERRORS.ITEM_ONLY]);
    const knife = await s.own('weapons:tin knife');
    await expect(s.mine(knife, [], { location: 'held_item', heldItem: knife })).rejects.toThrow(AIM_ERRORS.ITEM_REQUIRED); // an NPC's go by kind
  });

  it('a rocket and the like is no attack on one person, aimed or not (FAQ, #524)', async () => {
    const s = await scene();
    for (const area of [{ location: 'head' }, { location: 'leg' }, {}]) {
      expect(await said(s.http({ attack_kind: 'ranged', in_reach: undefined, weapon_skill: 'Heavy Weapons', distance: 5, weapon_type: 'Rocket Launcher', ...area }))).toEqual([400, FIRE_ERRORS.BLAST_ONLY]);
    }
  });

  it('nor can a turret that carries one: that is an area attack of its own (#773)', () => {
    const arm = { name: '[EXAMPLE] Rocket Tube with 2 Rockets', kind: 'ranged', damage: '6d6', area: 'blast', effect: {} } as const;
    const strike = { combatantId: 'a', targetId: 'b', arm, location: 'head', dodge: false, dv: 13, modifiers: [] } as never;
    expect(() => combatService.defenseStrike('none', {} as never, strike, seq())).toThrow(ENCOUNTER_ERRORS.DEFENSE_WEAPON);
  });

  it('a Defense has neither legs nor hands', async () => {
    const s = await scene();
    db.getDatabase().prepare("UPDATE encounter_combatants SET defense_spot = '' WHERE id = ?").run(s.npc);
    const knife = await s.own('weapons:tin knife');
    await expect(s.mine(knife, [], { location: 'leg' })).rejects.toThrow(AIM_ERRORS.NO_LIMBS);
    await expect(s.mine(knife, [], { location: 'held_item', heldItem: 'melee' })).rejects.toThrow(AIM_ERRORS.NO_LIMBS);
  });
});

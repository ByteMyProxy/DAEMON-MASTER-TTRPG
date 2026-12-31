// #525: a shield put in the way of an attack, who holds one, and the Actions it takes, through the real app and SQLite
// (Core Rulebook PDF p.127, p.175, p.183, p.366). Invented [EXAMPLE] data.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, encounterService, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { postInstall } from '../services/inventory/__fixtures__/installAverage.js';
import { SYNTHETIC_CORE, SYN_RANGE_TABLE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { AIM_ERRORS } from '../../shared/combat/aimedShot.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { ENCOUNTER_ERRORS } from '../../shared/combat/combatants.js';
import { DAMAGE_ROUTE_ERRORS } from '../../shared/combat/damageErrors.js';
import { FIRE_ERRORS } from '../../shared/combat/fireModes.js';
import { SHIELD_ERRORS } from '../../shared/combat/shield.js';
import type { AreaAttackRequest, AreaTarget, AttackRequest } from '../services/combat/CombatService.js';
import type { AreaAttackResult, CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const gun = (name: string, more: object = {}) => ({
  name, type: 'ranged', damage: '2d6', rof: 2, magazine: 25, cost: 50, skill: 'Shoulder Arms', hands: 1, ammo_type: 'rifle', availability: 'costly', description: '[EXAMPLE] invented.', ...more,
});
const ammo = (name: string, effect: string, kinds: string[]) => ({ name: `${name} Ammunition`, cost: 20, availability: 'premium', compatible_ammo_types: kinds, cost_unit: kinds[0] === 'grenade' ? 'per_unit' : 'per_10_units', effect });
const cyber = (name: string, more: object) => ({ name, type: 'cyberlimbs', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const shield = (name: string, hp: number) => ({ name, hp, penalty: 0, covers: ['body'], cost: 80, availability: 'premium', description: '[EXAMPLE]' });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [
      gun('Plain Rifle', { alt_fire: { autofire: 4, suppressive_fire: true } }), gun('Long Rifle', { hands: 2 }), gun('Boomstick', { damage: '4d6', ammo_type: 'slug', alt_fire: { shotgun_shell: true } }),
      gun('Grenade Launcher', { damage: '3d6', skill: 'Heavy Weapons', ammo_type: 'grenade', rof: 1 }),
      { ...gun('Tin Knife'), type: 'melee', skill: 'Melee Weapon', melee_class: 'light', damage: '1d6', ammo_type: undefined, magazine: undefined },
    ],
    armor: [...SYNTHETIC_CORE.armor, shield('Tin Shield', 12), shield('Lid Shield', 6)],
    ammunition: [...SYNTHETIC_CORE.ammunition, ammo('Basic', 'It has no special features.', ['bullet', 'slug', 'shell']), ammo('Plain', 'It has no special features.', ['grenade']),
      ammo('Fog', 'Shots deal no damage. [EXAMPLE] It is hard to see.', ['grenade']), ammo('Sleep', 'Shots deal no damage. [EXAMPLE] They make drowsy.', ['bullet'])],
    cyberware: [...SYNTHETIC_CORE.cyberware.filter((c) => (c as { name: string }).name !== 'Cyberarm'), cyber('Cyberarm', { foundational: true, slots_provided: 9, limb_type: 'arm' }),
      cyber('Lid Arm', { requires: 'Cyberarm', slot_cost: 1, description: 'Cyberarm Option. A Lid Shield which is concealed while it is folded in the arm.' })],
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

async function scene({ arm = false } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Shields', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: ['Shoulder Arms', 'Heavy Weapons', 'Autofire', 'Melee Weapon'].map((name) => ({ name, level: 6 })), death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity: 1, ...more }] as never, 'street').items[0].id;
  const equip = (item: string, equipped = true) => request(app).patch(`/api/inventory/${c}/items/${item}`).send({ equipped });
  const armed = (name: string, kind = 'Basic', ammoType = 'rifle') => {
    const row = buy(`weapons:${name.toLowerCase()}`);
    inventoryService.setEquipped(c, row, true);
    if (kind) { const lot = buy(`ammunition:${kind.toLowerCase()} ammunition`, { ammoType, quantity: ammoType === 'grenade' ? 3 : 2 }); inventoryService.reloadWeapon(c, row, lot); }
    return row;
  };
  if (arm) {
    ok(await postInstall(app, `/api/inventory/${c}/cyberware/${buy('cyberware:Cyberarm')}/install`, { side: 'left' }));
    ok(await postInstall(app, `/api/inventory/${c}/cyberware/${buy('cyberware:Lid Arm')}/install`, { side: 'left' }));
  }
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const add = async (name: string, more: object = {}) => {
    ok(await post(`/api/game/encounter/${id}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { REF: 8, DEX: 6, WILL: 4 }, skills: { Handgun: 6 }, hp_max: 50, armor: { head: { current: 0, max: 0 }, body: { current: 4, max: 4 } }, ...more }), 201);
    return (await view()).combatants.find((x) => x.name === `[EXAMPLE] ${name}`)!.id;
  };
  const guard = await add('Guard', { shield: { current: 10, max: 10 } });
  const e = await view();
  const player = e.combatants.find((x) => x.kind === 'player')!.id;
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const patch = (which: string, body: object) => request(app).patch(`/api/game/encounter/${id}/combatants/${which}`).send(body);
  const hold = (which: string, in_hand: unknown) => post(`/api/game/encounter/${id}/combatants/${which}/shield`, { in_hand });
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  /** 8 + 6 + 5 = 19 against the DV of 35 m/yds. */
  const hit = (weapon: string, values: number[], more: Partial<AttackRequest> = {}): Promise<CombatResult> => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId: player, targetId: guard, weaponInventoryId: weapon, attackKind: 'ranged', location: 'body', distance: 35, dodge: false, interpose: true, modifiers: [], ...more,
  } as AttackRequest, rng), ...values);
  /** The guard's shot at the player. */
  const shot = (values: number[], more: Partial<AttackRequest> = {}) => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId: guard, targetId: player, attackKind: 'ranged', weaponSkill: 'Handgun', weaponType: 'Pistol', weaponDamage: '3d6', location: 'body', distance: 5, dodge: false, interpose: true, modifiers: [], ...more,
  } as AttackRequest, rng), ...values);
  const area = (mode: 'shell' | 'blast' | 'suppressive', weapon: string, targets: AreaTarget[], values: number[]) => dice((rng) => combatService.areaAttack(id, {
    encounterId: e.id, attackerId: player, weaponInventoryId: weapon, mode, targets, modifiers: [], ...(mode === 'blast' ? { attackKind: 'ranged', distance: 5 } : {}),
  } as AreaAttackRequest, rng) as Promise<AreaAttackResult>, ...values);
  const http = (weapon: string, more: object = {}) => post('/api/game/attack', { campaign_id: id, encounter_id: e.id, attacker_id: player, target_id: guard, attack_kind: 'ranged', weapon_inventory_id: weapon, distance: 5, interpose: true, ...more });
  /** The player has the first Turn. */
  const roll = async () => { const d = [8, 3]; encounterService.rollInitiative(id, { playerRef: 8, playerTerms: [] }, () => d.shift()!); expect((await view()).active_combatant_id).toBe(player); };
  return { id, c, e, guard, player, buy, equip, armed, view, add, row, patch, hold, status, hit, shot, area, http, roll };
}
const behind = (id: string): AreaTarget => ({ id, dodge: false, interpose: true });

describe('in the way of one attack', () => {
  it("takes all of it, and what it cannot take is lost: neither armor, HP nor injuries", async () => {
    const s = await scene();
    const rifle = s.armed('Plain Rifle');
    const first = await s.hit(rifle, [5, 6, 2]);
    expect(first).toMatchObject({ attack: { hit: true }, defense: { mode: 'dv' }, shield: { name: 'Shield', hp_before: 10, hp_after: 2, absorbed: 8, destroyed: false }, hp_after: 50, ammo: { name: 'Basic Ammunition (rifle)' } });
    expect(first).not.toHaveProperty('damage');
    expect(first).not.toHaveProperty('critical_injuries');
    expect(await s.hit(rifle, [5, 6, 6])).toMatchObject({ shield: { hp_after: 0, absorbed: 2, excess_lost: 10, destroyed: true }, hp_after: 50 });
    expect(await s.row(s.guard)).toMatchObject({ hp: { current: 50 }, armor: { body: { current: 4 } }, critical_injuries: [], shield: { current: 0, max: 10, in_hand: true } });
    await expect(s.hit(rifle, [])).rejects.toThrow(SHIELD_ERRORS.NONE); // broken
  });

  it('a miss leaves it alone, and the round is spent', async () => {
    const s = await scene();
    const r = await s.hit(s.armed('Plain Rifle'), [1, 9]);
    expect(r).toMatchObject({ attack: { hit: false }, ammo: { left: 19 } });
    expect(r).not.toHaveProperty('shield');
    expect((await s.row(s.guard)).shield?.current).toBe(10);
  });

  it("the player's own is the equipped one of the inventory", async () => {
    const s = await scene();
    const tin = s.buy('armor:tin shield');
    await expect(s.shot([])).rejects.toThrow(SHIELD_ERRORS.NONE);
    ok(await s.equip(tin));
    expect([await s.row(s.player), await s.status()]).toMatchObject([{ shield: { name: 'Tin Shield', current: 12, max: 12, in_hand: true } }, { in_cover: true }]);
    expect(await s.shot([5, 3, 3, 3])).toMatchObject({ target_kind: 'player', shield: { inventory_id: tin, hp_after: 3 }, hp_after: 40 });
    expect(await s.shot([5, 3, 3, 3])).toMatchObject({ shield: { hp_after: 0, destroyed: true, excess_lost: 6 }, hp_after: 40 });
    expect(await s.status()).toMatchObject({ in_cover: false, hp: { current: 40 }, shields: [{ current: 0, equipped: true }] });
  });

  it('a Melee Attack lands, since nothing else is done against it', async () => {
    const s = await scene();
    const r = await s.hit(s.armed('Tin Knife', ''), [2, 4], { attackKind: 'melee', distance: undefined, inReach: true });
    expect(r).toMatchObject({ attack: { hit: true }, defense: { mode: 'none' }, shield: { absorbed: 4 }, hp_after: 50 });
  });

  it('takes the multiplied dice of a burst, and stops ammunition without damage whole', async () => {
    const s = await scene();
    expect(await s.hit(s.armed('Plain Rifle'), [5, 2, 1], { fireMode: 'autofire' })).toMatchObject({ autofire: { times: 3 }, shield: { absorbed: 9 } }); // 19 against DV 16
    const quiet = await s.hit(s.armed('Long Rifle', 'Sleep'), [5]);
    expect(quiet).toMatchObject({ attack: { hit: true }, shield: { absorbed: 0, hp_after: 1 }, hp_after: 50 });
    expect(quiet).not.toHaveProperty('resist');
  });

  it('is refused next to a dodge and without one in hand, before anything is spent', async () => {
    const s = await scene();
    const rifle = s.armed('Plain Rifle');
    expect(await said(s.http(rifle, { dodge: true }))).toEqual([400, SHIELD_ERRORS.NOT_BOTH]);
    expect(await said(s.http(rifle, { interpose: 'yes' }))).toEqual([400, 'interpose must be a boolean']);
    ok(await s.hold(s.guard, false));
    expect(await said(s.http(rifle))).toEqual([409, SHIELD_ERRORS.NONE]);
    expect((await s.status()).weapons.find((w) => w.inventory_id === rifle)?.rounds?.count).toBe(20);
    ok(await s.http(rifle, { interpose: false }));
  });

  it('can be shot out of the hand of an NPC, who then has none in the way (#521)', async () => {
    const s = await scene();
    const rifle = s.armed('Plain Rifle');
    const r = await s.hit(rifle, [10, 9, 6, 5], { location: 'held_item', heldItem: 'shield', interpose: false });
    expect(r).toMatchObject({ dropped: { name: 'Shield' }, damage: { penetrating_damage: 7 } });
    expect((await s.row(s.guard)).shield).toMatchObject({ in_hand: false, current: 10 });
    expect(await said(s.http(rifle, { location: 'held_item', held_item: 'shield', interpose: false }))).toEqual([409, AIM_ERRORS.NOT_HELD]);
  });
});

describe('an attack on an area', () => {
  it('a shell is stopped whole, also by the shield it destroys', async () => {
    const s = await scene();
    const bare = await s.add('Bare');
    const r = await s.area('shell', s.armed('Boomstick', 'Basic', 'shell'), [behind(s.guard), { id: bare, dodge: false }], [5, 4, 5, 5]);
    expect(r.targets).toMatchObject([{ shield: { destroyed: true, excess_lost: 4 }, hp_after: 50 }, { hp_after: 40 }]);
    expect(r.targets[0]).not.toHaveProperty('damage');
  });

  it('against a blast it is cover: it holds, or the whole blast goes through', async () => {
    const s = await scene();
    const thick = await s.add('Thick', { shield: { current: 15, max: 20 } });
    const r = await s.area('blast', s.armed('Grenade Launcher', 'Plain', 'grenade'), [behind(s.guard), behind(thick)], [5, 4, 5, 5]);
    expect(r.targets).toMatchObject([
      { shield: { hp_after: 0, destroyed: true }, damage: { raw_damage: 14, penetrating_damage: 10 }, hp_after: 40 }, { shield: { hp_after: 1, destroyed: false }, hp_after: 50 },
    ]);
    expect(r.targets[1]).not.toHaveProperty('damage');
  });

  it('one without damage is the GM\'s to settle, and the shield keeps its HP; one that missed asks when it lands', async () => {
    const s = await scene();
    const r = await s.area('blast', s.armed('Grenade Launcher', 'Fog', 'grenade'), [behind(s.guard)], [5]);
    expect(r.targets).toEqual([expect.objectContaining({ open: true, hp_after: 50 })]);
    expect((await s.row(s.guard)).shield?.current).toBe(10);
    ok(await s.patch(s.guard, { shield: { current: 30, max: 30 } }));
    const missed = await s.area('blast', s.armed('Grenade Launcher', 'Plain', 'grenade'), [], [1, 9]);
    const placed = ok(await post(`/api/game/encounter/${s.id}/blast`, { blast_id: missed.waiting!.id, targets: [{ id: s.guard, interpose: true }] })).body as AreaAttackResult;
    expect(placed.targets).toMatchObject([{ hp_after: 50, shield: { destroyed: false } }]);
  });

  it('has no second cover and no dodge next to it', async () => {
    const s = await scene();
    const launcher = s.armed('Grenade Launcher', 'Plain', 'grenade');
    for (const more of [{ cover_hp: 5 }, { dodge: true }]) await expect(s.area('blast', launcher, [{ ...behind(s.guard), ...more }], [])).rejects.toThrow(SHIELD_ERRORS.NOT_BOTH);
  });

  it('Suppressive Fire does nothing to somebody behind one, so it cannot name them', async () => {
    const s = await scene();
    const rifle = s.armed('Plain Rifle');
    await expect(s.area('suppressive', rifle, [{ id: s.guard, dodge: false }], [])).rejects.toThrow(SHIELD_ERRORS.BEHIND);
    await expect(s.area('suppressive', rifle, [behind(s.guard)], [])).rejects.toThrow(FIRE_ERRORS.NO_DODGE);
    ok(await s.patch(s.guard, { shield: { current: 0, max: 10 } })); // broken, it covers nobody
    await s.area('suppressive', rifle, [{ id: s.guard, dodge: false }], [5, 5]);
  });
});

describe('in hand and out of it', () => {
  it('an NPC takes theirs or drops it with their Action', async () => {
    const s = await scene();
    ok(await s.hold(s.guard, false)); // nobody counts yet
    await s.roll();
    expect(ok(await s.hold(s.guard, true)).body.combatant.shield).toEqual({ name: 'Shield', current: 10, max: 10, in_hand: true });
    ok(await s.hold(s.guard, true)); // already
    expect(await said(s.hold(s.guard, false))).toEqual([409, ATTACK_ERRORS.USED]);
    expect(await said(s.hold(s.player, true))).toEqual([409, ENCOUNTER_ERRORS.PLAYER_LOCKED]);
    expect(await said(s.hold(await s.add('Bare'), true))).toEqual([409, SHIELD_ERRORS.NOT_CARRIED]);
    expect((await s.hold(s.guard, 'yes')).status).toBe(400);
  });

  it('the GM gives one, repairs it and takes it away; one with more HP than it can have is refused', async () => {
    const s = await scene();
    const bare = await s.add('Bare');
    expect((await s.row(bare)).shield).toBeNull();
    ok(await s.patch(bare, { shield: { current: 3, max: 8 } }));
    ok(await s.hold(bare, false));
    ok(await s.patch(bare, { shield: { current: 8, max: 8 } }));
    expect((await s.row(bare)).shield).toEqual({ name: 'Shield', current: 8, max: 8, in_hand: false });
    for (const shield of [{ current: 9, max: 8 }, { current: 1, max: 101 }, { current: 0, max: 0 }, { current: 1 }, { current: 1, max: 2, in_hand: true }, 5]) expect((await s.patch(bare, { shield })).status, JSON.stringify(shield)).toBe(400);
    ok(await s.patch(bare, { shield: null }));
    expect((await s.row(bare)).shield).toBeNull();
    expect((await s.patch(s.player, { shield: { current: 3, max: 8 } })).status).toBe(409);
  });

  it("the player's costs the Action in a fight, and there is no swap", async () => {
    const s = await scene();
    const [tin, lid] = [s.buy('armor:tin shield'), s.buy('armor:lid shield')];
    ok(await s.equip(tin)); ok(await s.equip(lid)); // before Initiative one takes the place of the other
    expect((await s.status()).shields.filter((x) => x.equipped).map((x) => x.name)).toEqual(['Lid Shield']);
    await s.roll();
    expect(await said(s.equip(tin))).toEqual([409, SHIELD_ERRORS.ONE]); // and it cost nothing
    ok(await s.equip(lid, false));
    expect((await s.equip(tin)).status).toBe(409); // the Action is gone
    expect((await s.status()).shields.some((x) => x.equipped)).toBe(false);
  });

  it('a sale is no way past the Action, and an injured arm holds none against a hit the GM enters', async () => {
    const s = await scene();
    const tin = s.buy('armor:tin shield');
    ok(await s.equip(tin));
    const sale = () => post(`/api/inventory/${s.c}/sell`, { route: 'discard', inventoryId: tin });
    await s.roll();
    expect(await said(sale())).toEqual([409, SHIELD_ERRORS.ONE]);
    expect((await s.row(s.player)).turn_action).toBeNull();
    const blow = () => post('/api/game/damage', { campaign_id: s.id, amount: 2, interpose_shield: true });
    expect(ok(await blow()).body.shield).toMatchObject({ hp_after: 10 });
    vi.spyOn(inventoryService, 'shieldInHand').mockReturnValueOnce({ name: 'Tin Shield', current: 10, max: 12, in_hand: false });
    expect(await said(blow())).toEqual([400, DAMAGE_ROUTE_ERRORS.NO_SHIELD]);
    ok(await s.equip(tin, false));
    ok(await sale());
  });

  it('a Popup Shield comes out and folds away without an Action while it has HP', async () => {
    const s = await scene({ arm: true });
    const lid = (await s.status()).shields[0].inventory_id;
    await s.roll();
    for (const out of [true, false, true]) ok(await s.equip(lid, out));
    expect((await s.row(s.player)).turn_action).toBeNull();
    inventoryService.damageEquippedShield(s.c, 50);
    ok(await s.equip(lid, false)); // broken, it is in the way like any other
    expect((await s.row(s.player)).turn_action).not.toBeNull();
  });

  it('leaves no hand for a two-handed gun', async () => {
    const s = await scene();
    const long = s.buy('weapons:long rifle');
    const tin = s.buy('armor:tin shield');
    ok(await s.equip(tin));
    expect(await said(s.equip(long))).toEqual([409, SHIELD_ERRORS.NO_HAND]);
    ok(await s.equip(tin, false));
    ok(await s.equip(long));
  });
});

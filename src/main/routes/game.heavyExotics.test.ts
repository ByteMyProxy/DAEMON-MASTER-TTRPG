// #602: heavy exotic weapons through the real app and SQLite: the BODY they take, how they may be fired, armor they ignore, a biometric
// key, a reload of several Actions (Core Rulebook PDF p.348-350). Invented [EXAMPLE] data; 'Basic' ammunition is named as the rule names it.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { installKit } from '../services/netrunning/__fixtures__/dive.js';
import { postInstall } from '../services/inventory/__fixtures__/installAverage.js';
import { SYNTHETIC_CORE, SYN_PROGRAM_CYBERDECK, SYN_RANGE_TABLE, atDv, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { EXOTIC_ERRORS, tooWeakText } from '../../shared/combat/exoticRules.js';
import { FIRE_ERRORS, tooFewText } from '../../shared/combat/fireModes.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { CLOSE_ERRORS } from '../../shared/combat/closeCombat.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import type { AreaAttackResult, CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const exotic = (name: string, exotic_rules: object, more: object = {}) => ({
  name, type: 'exotic', damage: '3d6', rof: 1, magazine: 6, cost: 90, skill: 'Shoulder Arms', hands: 1, ammo_type: 'rifle', counterpart: 'Rifle', availability: 'premium', description: '[EXAMPLE]', exotic_rules, ...more,
});
const BLADE = { skill: 'Melee Weapon', melee_class: 'heavy', magazine: undefined, ammo_type: undefined, counterpart: undefined };
const TUBE = { skill: 'Heavy Weapons', ammo_type: 'grenade', counterpart: 'Grenade Launcher', magazine: 4 };
const WEAPONS = [
  exotic('Big Gun', { min_body: 8, mountable: true, no_aimed: true, no_autofire: true }, { alt_fire: { autofire: 4, suppressive_fire: true } }),
  exotic('Fixed Gun', { min_body: 8 }),
  exotic('Spitter', { autofire_only: true, autofire_rounds: 20, autofire_max: 5 }, { magazine: 40 }),
  exotic('Rail', { ignores_sp_below: 11, reload_actions: 2 }, { magazine: 1 }),
  exotic('Junk Rail', { ignores_sp_below: 11, reload_actions: 2, needs_key: true, loads: { type: 'slug', only: 'any' } }, { magazine: 6, quality: 'poor', ammo_type: 'slug' }),
  exotic('Key Blade', { ignores_sp_below: 7, needs_key: true }, BLADE),
  exotic('Great Key Blade', { ignores_sp_below: 7, needs_key: true }, { ...BLADE, melee_class: 'very_heavy', hands: 2 }),
  exotic('Quick Tube', { loads: { type: 'grenade', only: 'any' } }, { ...TUBE, rof: 2 }),
  exotic('Rail Tube', { ignores_sp_below: 11, loads: { type: 'grenade', only: 'any' } }, TUBE),
];
const ammo = (name: string, effect: string, more: object = {}) => ({ name: `${name} Ammunition`, cost: 20, availability: 'premium', compatible_ammo_types: ['bullet', 'arrow', 'slug', 'shell'], cost_unit: 'per_10_units', effect, ...more });
const grenade = (name: string, effect: string) => ammo(name, effect, { compatible_ammo_types: ['grenade'], cost_unit: 'per_unit' });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: WEAPONS,
    ammunition: [ammo('Basic', 'It has no special features.'), ammo('Glowing', 'It has no special features.'), grenade('Plain', 'It has no special features.'), grenade('Biting', 'With it you ablate armor by 3 instead of 1.'), grenade('Fog', 'Shots deal no damage. [EXAMPLE] It is hard to see.')],
    programs: [...SYNTHETIC_CORE.programs, SYN_PROGRAM_CYBERDECK],
    cyberware: [...SYNTHETIC_CORE.cyberware, { name: 'Marrow Mesh', type: 'borgware', cost: 10, install: 'clinic', humanity_loss: '0', availability: 'premium', description: 'Increases BODY by 2. This changes the HP and Death Save of the wearer. Cannot raise BODY above 10.' }],
    'range-table': [...SYN_RANGE_TABLE, { name: '[EXAMPLE] launcher range', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 9, dv: 8 }, { from: 10, to: 60, dv: 14 }] }],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const BIG = tooWeakText({ min_body: 8, mountable: true });
const FIXED = tooWeakText({ min_body: 8 });
/** Distances of the invented Autofire entry for a Rifle. */
const [DV13, DV16] = [5, 35];

async function scene({ body = 6, mesh = false, role = 'Solo' } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Heavy', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role, role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: body, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: ['Shoulder Arms', 'Heavy Weapons', 'Melee Weapon', 'Athletics', 'Autofire'].map((name) => ({ name, level: 4 })), death_save: body, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, quantity = 1, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity, ...more }] as never, 'street').items[0].id;
  if (mesh) ok(await postInstall(app, `/api/inventory/${c}/cyberware/${buy('cyberware:marrow mesh')}/install`, {}));
  const own = (name: string, quantity = 1) => { const row = buy(`weapons:${name.toLowerCase()}`, quantity); inventoryService.setEquipped(c, row, true); return row; };
  const lot = (name = 'Basic', lots = 1, ammoType = 'rifle') => buy(`ammunition:${name.toLowerCase()} ammunition`, lots, { ammoType });
  const armed = (name: string, lots = 1) => { const row = own(name); inventoryService.reloadWeapon(c, row, lot('Basic', lots)); return row; };
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const seen = async (row: string) => (await status()).weapons.find((w) => w.inventory_id === row)!;
  const data = (row: string) => JSON.parse(inventoryService.getInventory(c).find((r) => r.id === row)?.item_data ?? '{}') as Record<string, unknown>;
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const add = async (name: string, more: object = {}) => {
    ok(await post(`/api/game/encounter/${id}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { REF: 8, DEX: 3, BODY: 6 }, skills: { 'Shoulder Arms': 4, 'Melee Weapon': 4 }, hp_max: 200, armor: { head: { current: 9, max: 9 }, body: { current: 10, max: 10 } }, ...more }), 201);
    return (await view()).combatants.find((x) => x.name === `[EXAMPLE] ${name}`)!.id;
  };
  const npc = await add('Ganger');
  const e = await view();
  const player = e.combatants.find((x) => x.kind === 'player')!.id;
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const dice = async <T>(run: (rng: () => number) => Promise<T>, values: number[]): Promise<T> => {
    const left = [...values];
    const r = await run(() => { const d = left.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; });
    expect(left).toEqual([]);
    return r;
  };
  const attack = (more: object, ...values: number[]): Promise<CombatResult> => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId: player, targetId: npc, attackKind: 'ranged', location: 'body', distance: atDv(13), dodge: false, modifiers: [], ...more,
  } as never, rng), values);
  const melee = (more: object, ...values: number[]) => attack({ attackKind: 'melee', distance: undefined, inReach: true, ...more }, ...values);
  const area = (more: object, ...values: number[]): Promise<AreaAttackResult> => dice((rng) => combatService.areaAttack(id, {
    encounterId: e.id, attackerId: player, mode: 'blast', attackKind: 'ranged', distance: 5, targets: [{ id: npc, dodge: false }], modifiers: [], ...more,
  } as never, rng) as Promise<AreaAttackResult>, values);
  const http = (item: string, more: object = {}) => post('/api/game/attack', { campaign_id: id, encounter_id: e.id, attacker_id: player, target_id: npc, attack_kind: 'ranged', weapon_inventory_id: item, distance: atDv(13), ...more });
  const mount = (which: string, mounted: unknown = true) => post(`/api/game/encounter/${id}/combatants/${which}/condition`, { mounted });
  const reload = (item: string, item_id: string | null) => post(`/api/inventory/${c}/weapons/${item}/reload`, { item_id });
  const key = (item: string, on: unknown = true, who = c) => post(`/api/inventory/${who}/weapons/${item}/key`, { on });
  const next = async () => { const v = await view(); ok(await post(`/api/game/encounter/${id}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
  const count = async () => { ok(await post(`/api/game/encounter/${id}/initiative`)); await myTurn(); };
  const myTurn = async () => { do await next(); while ((await view()).active_combatant_id !== player); };
  return { id, c, e, npc, player, buy, own, lot, armed, status, seen, data, add, view, row, attack, melee, area, http, mount, reload, key, next, count, myTurn };
}

describe('the BODY it takes to fire (Core PDF p.349-350)', () => {
  it('refuses somebody too weak before Action, Luck, rounds and dice; a mount helps where the text says so', async () => {
    const s = await scene();
    const [big, fixed] = [s.armed('Big Gun'), s.armed('Fixed Gun')];
    await s.count();
    expect(await said(s.http(big, { luck_spent: 2 }))).toEqual([409, BIG]);
    expect(await said(s.http(fixed))).toEqual([409, FIXED]);
    expect((await s.row(s.player)).turn_action).toBeNull();
    expect((await s.seen(big)).rounds?.count).toBe(6);
    expect(JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(s.c) as { data: string }).data).current_luck ?? 5).toBe(5); // absent: full
    expect(ok(await s.mount(s.player)).body).toMatchObject({ mounted: true, prone: false });
    expect(await s.row(s.player)).toMatchObject({ mounted: true, turn_action: null });
    expect(await said(s.http(fixed))).toEqual([409, FIXED]);
    ok(await s.http(big));
    expect((await s.seen(big)).rounds?.count).toBe(5);
    ok(await s.mount(s.player, false));
    expect(await s.row(s.player)).not.toHaveProperty('mounted');
    expect((await s.mount(s.player, 'yes')).status).toBe(400);
  });

  it('counts what implants add', async () => {
    const s = await scene({ mesh: true });
    expect((await s.status()).effective_stats?.BODY).toBe(8);
    expect(await s.attack({ weaponInventoryId: s.armed('Fixed Gun') }, 5, 3, 4, 5)).toMatchObject({ attack: { hit: true } });
  });

  it('goes for an NPC with the weapon too, and nobody guesses a BODY', async () => {
    const s = await scene();
    const [strong, odd] = [await s.add('Strong', { stats: { REF: 8, BODY: 8 } }), await s.add('Odd', { stats: { REF: 8 } })];
    const by = (attackerId: string, ...values: number[]) => s.attack({ attackerId, targetId: s.player, weaponName: 'Big Gun' }, ...values);
    await expect(by(s.npc)).rejects.toThrow(BIG);
    await expect(by(odd)).rejects.toThrow(EXOTIC_ERRORS.BODY_UNKNOWN);
    expect(await by(strong, 5, 3, 4, 5)).toMatchObject({ attack: { hit: true } });
    ok(await s.mount(odd));
    expect(await by(odd, 5, 3, 4, 5)).toMatchObject({ attack: { hit: true } });
  });
});

describe('how it may be fired', () => {
  it('no Aimed Shot and no Autofire where the text forbids them', async () => {
    const s = await scene({ body: 8 });
    const big = s.armed('Big Gun', 2);
    for (const location of ['head', 'leg']) await expect(s.attack({ weaponInventoryId: big, location })).rejects.toThrow(EXOTIC_ERRORS.AIMED);
    await expect(s.attack({ weaponInventoryId: big, fireMode: 'autofire', distance: DV13 })).rejects.toThrow(FIRE_ERRORS.NO_AUTOFIRE);
    await expect(s.area({ weaponInventoryId: big, mode: 'suppressive', attackKind: undefined, distance: undefined })).rejects.toThrow(FIRE_ERRORS.NO_SUPPRESSIVE);
    expect(await s.seen(big)).toMatchObject({ limits: { min_body: 8, mountable: true, no_aimed: true } });
    expect(await s.seen(big)).not.toHaveProperty('autofire');
    const strong = await s.add('Strong', { stats: { REF: 8, BODY: 8 } });
    await expect(s.attack({ attackerId: strong, targetId: s.player, weaponName: 'Big Gun', location: 'head' })).rejects.toThrow(EXOTIC_ERRORS.AIMED);
  });

  it('only with Autofire: its own number of rounds and its own highest multiplier', async () => {
    const s = await scene();
    const item = s.armed('Spitter', 4);
    await expect(s.attack({ weaponInventoryId: item })).rejects.toThrow(EXOTIC_ERRORS.AUTOFIRE_ONLY);
    await expect(s.attack({ attackerId: s.npc, targetId: s.player, weaponName: 'Spitter' })).rejects.toThrow(EXOTIC_ERRORS.AUTOFIRE_ONLY);
    expect(await s.seen(item)).toMatchObject({ autofire: 5, burst: 20, rounds: { count: 40, size: 40 } });
    // 8 + 4 + 9 = 21 against DV 13: eight more, at most five times
    expect(await s.attack({ weaponInventoryId: item, fireMode: 'autofire', distance: DV13 }, 9, 3, 4)).toMatchObject({ autofire: { rounds: 20, max: 5, times: 5 }, ammo: { left: 20 }, damage: { raw_damage: 35 } });
    db.getDatabase().prepare("UPDATE character_inventory SET quantity = 19 WHERE character_id = ? AND json_extract(item_data, '$.in_weapon') = ?").run(s.c, item);
    expect((await s.seen(item)).rounds?.count).toBe(19);
    expect(await said(s.http(item, { fire_mode: 'autofire', distance: DV16, luck_spent: 1 }))).toEqual([409, tooFewText(20)]);
  });
});

describe('armor it ignores (Core PDF p.349-350)', () => {
  const dressed = (sp: number, head = 9) => ({ armor: { head: { current: head, max: 20 }, body: { current: sp, max: 20 } } });

  it('counts for nothing below the number and is not worn down; from the number on it is armor', async () => {
    const s = await scene();
    const item = s.armed('Rail', 2);
    const [below, at] = [await s.add('Below', dressed(10)), await s.add('At', dressed(11))];
    const shot = async (targetId: string, location: string, ...values: number[]) => {
      const r = await s.attack({ weaponInventoryId: item, targetId, location }, ...values);
      inventoryService.reloadWeapon(s.c, item, inventoryService.getInventory(s.c).find((x) => x.item_category === 'ammunition' && x.quantity > 0)!.id);
      return r;
    };
    expect(await shot(below, 'body', 5, 3, 4, 5)).toMatchObject({ hp_after: 188, damage: { armor_sp: 10, effective_sp: 0, penetrating_damage: 12, sp_after_ablation: 10, armor_ignored: true } });
    expect((await s.row(below)).armor.body.current).toBe(10);
    const stopped = await shot(at, 'body', 5, 3, 4, 5);
    expect(stopped).toMatchObject({ hp_after: 199, damage: { effective_sp: 11, penetrating_damage: 1, sp_after_ablation: 10 } });
    expect(stopped.damage).not.toHaveProperty('armor_ignored');
    // worn down to 10 by that shot: now it counts for nothing.
    expect(await shot(at, 'body', 5, 3, 4, 5)).toMatchObject({ hp_after: 187, damage: { armor_ignored: true } });
  });

  it('at the head as well, with the head\'s own damage; no armor is no armor ignored', async () => {
    const s = await scene();
    const item = s.armed('Rail');
    const bare = await s.add('Bare', dressed(20, 9));
    expect(await s.attack({ weaponInventoryId: item, targetId: bare, location: 'head', distance: atDv(13) }, 10, 5, 3, 4, 5)).toMatchObject({ damage: { armor_sp: 9, effective_sp: 0, penetrating_damage: 24, armor_ignored: true } });
    inventoryService.reloadWeapon(s.c, item, s.lot());
    const naked = await s.add('Naked', dressed(0));
    expect((await s.attack({ weaponInventoryId: item, targetId: naked }, 5, 3, 4, 5)).damage).not.toHaveProperty('armor_ignored');
  });

  it('a shield in the way takes the hit as always', async () => {
    const s = await scene();
    const item = s.armed('Rail');
    const guard = await s.add('Guard', { shield: { current: 10, max: 10 } });
    const r = await s.attack({ weaponInventoryId: item, targetId: guard, interpose: true }, 5, 3, 4, 5);
    expect(r).toMatchObject({ hp_after: 200, shield: { absorbed: 10 } });
  });

  it('a blast keeps it until the GM has placed it', async () => {
    const s = await scene();
    const item = s.own('Rail Tube');
    inventoryService.reloadWeapon(s.c, item, s.lot('Plain', 2, 'grenade'));
    expect(await s.area({ weaponInventoryId: item }, 5, 3, 4, 5)).toMatchObject({ attack: { hit: true }, targets: [{ hp_after: 188, damage: { armor_ignored: true } }] });
    const waiting = (await s.area({ weaponInventoryId: item, distance: 25, targets: [] }, 1, 1)).waiting!.id; // DV 14: a fumble misses
    const placed = await combatService.placeBlast(s.id, waiting, [{ id: s.npc, dodge: false }], (() => { const d = [3, 4, 5]; return () => d.shift()!; })());
    expect(placed.targets).toMatchObject([{ hp_after: 176, damage: { armor_ignored: true } }]);
    expect((await s.row(s.npc)).armor.body.current).toBe(10);
  });
});

describe('the biometric key (Core PDF p.349)', () => {
  const SIX = { armor: { head: { current: 0, max: 0 }, body: { current: 6, max: 9 } } };
  const SEVEN = { armor: { head: { current: 0, max: 0 }, body: { current: 7, max: 9 } } };

  it('ignores armor only in the hand it is set to; compared with the SP before a Melee Attack halves it', async () => {
    const s = await scene();
    const [item, six, seven] = [s.own('Key Blade'), await s.add('Six', SIX), await s.add('Seven', SEVEN)];
    // DEX 3 + d10 against 8 + 4 + d10
    const cut = (targetId: string) => s.melee({ weaponInventoryId: item, targetId }, 5, 5, 3, 4, 5);
    expect((await s.seen(item)).key).toBe('unset');
    expect((await cut(six)).damage).toMatchObject({ effective_sp: 3, penetrating_damage: 9, sp_after_ablation: 5 });
    await s.count();
    ok(await s.key(item)); // no Action
    expect((await s.row(s.player)).turn_action).toBeNull();
    expect((await s.seen(item)).key).toBe('set');
    expect((await cut(six)).damage).toMatchObject({ armor_sp: 5, effective_sp: 0, penetrating_damage: 12, armor_ignored: true });
    await s.myTurn();
    expect((await cut(seven)).damage).toMatchObject({ armor_sp: 7, effective_sp: 4, penetrating_damage: 8 });
    ok(await s.key(item, false));
    expect((await s.seen(item)).key).toBe('unset');
    expect(s.data(item)).not.toHaveProperty('biometric_key');
  });

  it('is refused for another weapon, a stranger\'s row, one on the ground and a wrong body', async () => {
    const [s, other] = [await scene(), await scene()];
    const [item, rail] = [s.own('Key Blade'), s.own('Rail')];
    expect(await said(s.key(rail))).toEqual([400, EXOTIC_ERRORS.NO_KEY]);
    expect((await s.key(item, true, other.c)).status).toBe(404);
    expect((await s.key(item, 'yes')).status).toBe(400);
    expect((await post(`/api/inventory/${s.c}/weapons/${item}/key`, { on: true, more: 1 })).status).toBe(400);
    db.getDatabase().prepare("UPDATE character_inventory SET equipped = 0, item_data = json_set(item_data, '$.dropped', json('true')) WHERE id = ?").run(item);
    expect(await said(s.key(item))).toEqual([409, MAGAZINE_ERRORS.ON_THE_GROUND]);
  });

  it('nobody gets it by buying or creating: the server alone writes it', async () => {
    const s = await scene();
    const forged = inventoryService.checkout(s.c, [{ itemKey: 'weapons:key blade', quantity: 1, itemData: { biometric_key: true }, biometric_key: true }] as never, 'street').items[0].id;
    expect(s.data(forged)).not.toHaveProperty('biometric_key');
    const other = await scene();
    inventoryService.seedFromCreation(other.c, { weapons: [{
      name: 'Key Blade', damage: '3d6', rof: 2, type: 'melee', biometric_key: true, reload_started: { with: 'x', done: 1, at: 'run' }, item_data: { biometric_key: true },
    }] } as never);
    const row = inventoryService.getInventory(other.c).find((r) => r.item_name === 'Key Blade')!;
    expect(row.item_data).not.toMatch(/biometric_key|reload_started/);
  });

  it('a stack is split, a thrown blade is a plain one', async () => {
    const s = await scene();
    const six = await s.add('Six', SIX);
    const item = s.own('Key Blade');
    db.getDatabase().prepare('UPDATE character_inventory SET quantity = 2 WHERE id = ?').run(item);
    ok(await s.key(item));
    const blades = inventoryService.getInventory(s.c).filter((r) => r.item_name === 'Key Blade');
    expect(blades.map((r) => [r.quantity, s.data(r.id).biometric_key === true]).sort()).toEqual([[1, false], [1, true]]);
    const r = await s.attack({ weaponInventoryId: item, targetId: six, attackKind: 'thrown', distance: 5 }, 5, 3, 4, 5);
    expect(r).toMatchObject({ attack: { hit: true }, damage: { effective_sp: 6 } });
    expect(r.damage).not.toHaveProperty('armor_ignored');
  });

  it('an NPC holds one of their own, against the character and against another NPC', async () => {
    const s = await scene();
    const six = await s.add('Six', SIX);
    const r = await s.melee({ attackerId: s.npc, targetId: six, weaponName: 'Key Blade' }, 1, 1, 9, 3, 4, 5);
    expect(r).toMatchObject({ attack: { hit: true }, damage: { effective_sp: 0, armor_ignored: true } });
  });

  it('a large one takes two hands, or BODY 8', async () => {
    for (const body of [7, 8]) {
      const s = await scene({ body });
      const item = s.own('Great Key Blade');
      const shield = inventoryService.checkout(s.c, [{ itemKey: 'armor:riot board', quantity: 1 }] as never, 'street').items[0].id;
      inventoryService.setEquipped(s.c, shield, true);
      ok(await s.key(item));
      if (body < 8) await expect(s.melee({ weaponInventoryId: item })).rejects.toThrow(CLOSE_ERRORS.HANDS);
      else expect(await s.melee({ weaponInventoryId: item }, 5, 5, 3, 4, 5)).toMatchObject({ attack: { hit: true } });
    }
  });
});

describe('a reload of two Actions (Core PDF p.349-350)', () => {
  it('is done in the second Turn; nothing moves before, and one Turn has one Action', async () => {
    const s = await scene();
    const [item, lot] = [s.own('Rail'), s.lot()];
    await s.count();
    expect((await s.seen(item)).reload).toEqual({ done: 0, of: 2 });
    expect(ok(await s.reload(item, lot)).body).toMatchObject({ loaded: false, reload: { done: 1, of: 2 } });
    expect(await s.seen(item)).toMatchObject({ empty: true, reload: { done: 1, of: 2, with: 'Basic Ammunition (rifle)' }, loads: [{ rounds: 10 }] });
    expect((await s.reload(item, lot)).status).toBe(409);
    await expect(combatService.resolveAttack(s.id, { encounterId: s.e.id, attackerId: s.player, targetId: s.npc, attackKind: 'ranged', location: 'body', distance: atDv(13), weaponInventoryId: item } as never)).rejects.toThrow(MAGAZINE_ERRORS.EMPTY);
    await s.myTurn();
    expect(ok(await s.reload(item, lot)).body).toMatchObject({ loaded: true });
    expect(await s.seen(item)).toMatchObject({ rounds: { count: 1, size: 1 }, reload: { done: 0, of: 2 } });
    expect(s.data(item)).not.toHaveProperty('reload_started');
    await s.myTurn();
    expect(await said(s.reload(item, lot))).toEqual([409, MAGAZINE_ERRORS.FULL]);
  });

  it('begins again with other ammunition, and is lost by a shot or by taking the rounds out', async () => {
    const s = await scene();
    const item = s.own('Junk Rail');
    const basicFirst = s.lot('Basic', 1, 'slug');
    const [basic, glowing] = [s.lot('Basic', 1, 'slug'), s.lot('Glowing', 1, 'slug')];
    inventoryService.reloadWeapon(s.c, item, basicFirst); // before anybody counts: at once
    expect((await s.seen(item)).rounds?.count).toBe(6);
    await s.count();
    ok(await s.reload(item, glowing));
    expect((await s.seen(item)).reload).toMatchObject({ done: 1, with: 'Glowing Ammunition (slug)' });
    await s.myTurn();
    ok(await s.key(item)); // both marks on one row
    await s.attack({ weaponInventoryId: item }, 1, 1); // a Poor weapon jams on a natural 1
    expect(s.data(item)).toMatchObject({ jammed: true, biometric_key: true });
    expect(s.data(item)).not.toHaveProperty('reload_started');
    await s.myTurn();
    ok(await s.reload(item, glowing));
    await s.myTurn();
    ok(await s.reload(item, basic)); // other ammunition
    expect((await s.seen(item)).reload).toMatchObject({ done: 1, with: 'Basic Ammunition (slug)' });
    await s.myTurn();
    ok(await s.reload(item, null));
    expect((await s.seen(item)).reload).toEqual({ done: 0, of: 2 });
  });

  it('is not carried into another fight, and outside one it is done at once', async () => {
    const s = await scene();
    const [item, lot] = [s.own('Rail'), s.lot()];
    await s.count();
    ok(await s.reload(item, lot));
    ok(await post(`/api/game/encounter/${s.id}/end`));
    expect(await s.seen(item)).not.toHaveProperty('reload');
    ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
    ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Other', stats: { REF: 6 }, hp_max: 20 }), 201);
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    expect((await s.seen(item)).reload).toEqual({ done: 0, of: 2 });
    ok(await post(`/api/game/encounter/${s.id}/end`));
    expect(ok(await s.reload(item, lot)).body).toMatchObject({ loaded: true });
    expect(s.data(item)).not.toHaveProperty('reload_started');
  });

  it('goes back with the Turn that is undone', async () => {
    const s = await scene();
    const [item, lot] = [s.own('Rail'), s.lot()];
    await s.count();
    ok(await s.reload(item, lot));
    const v = await s.view();
    ok(await post(`/api/game/encounter/${s.id}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect((await s.seen(item)).reload).toEqual({ done: 0, of: 2 });
    expect(ok(await s.reload(item, lot)).body).toMatchObject({ reload: { done: 1 } });
  });

  it('counts in a run, and a new run begins without it', async () => {
    const s = await scene({ role: 'Netrunner' });
    ok(await post(`/api/game/encounter/${s.id}/end`));
    installKit(db, s.c);
    const [item, lot] = [s.own('Rail'), s.lot()];
    s.buy(`programs:${SYN_PROGRAM_CYBERDECK.name.toLowerCase()}`);
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    const jackIn = () => post(`/api/netrunning/jack-in/${s.id}`, { architectureId: 'net' });
    ok(await jackIn());
    expect(await said(s.reload(item, lot))).toEqual([409, NETRUN_ERRORS.NET_TAKEN]);
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    expect(ok(await s.reload(item, lot)).body).toMatchObject({ reload: { done: 1, of: 2 } });
    expect((await jackIn()).status).toBe(409); // refused: nothing is lost
    expect((await s.seen(item)).reload).toMatchObject({ done: 1 });
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    await netrunningService.jackOutUnsafe(s.id);
    ok(await jackIn());
    expect((await s.seen(item)).reload).toEqual({ done: 0, of: 2 });
    expect(s.data(item)).not.toHaveProperty('reload_started');
  });

  it('one begun in a run is not finished in another, also when that one began during a fight', async () => {
    const s = await scene({ role: 'Netrunner' });
    installKit(db, s.c);
    const [item, lot] = [s.own('Rail'), s.lot()];
    s.buy(`programs:${SYN_PROGRAM_CYBERDECK.name.toLowerCase()}`);
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    const jackIn = async () => ok(await post(`/api/netrunning/jack-in/${s.id}`, { architectureId: 'net' }));
    ok(await post(`/api/game/encounter/${s.id}/end`));
    await jackIn();
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    ok(await s.reload(item, lot));
    await netrunningService.jackOutUnsafe(s.id);
    ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
    ok(await post(`/api/game/encounter/${s.id}/initiative`)); // alone: the character's Turn
    await jackIn();
    ok(await post(`/api/game/encounter/${s.id}/end`));
    expect((await s.seen(item)).reload).toEqual({ done: 0, of: 2 });
  });

  it('a copy of the inventory has none of it, but keeps the key', async () => {
    const s = await scene();
    const [item, lot] = [s.own('Junk Rail'), s.lot('Basic', 1, 'slug')];
    ok(await s.key(item));
    await s.count();
    ok(await s.reload(item, lot));
    const copy = await scene();
    inventoryService.cloneInventory(s.c, copy.c);
    const theirs = JSON.parse(inventoryService.getInventory(copy.c).find((r) => r.item_name === 'Junk Rail')!.item_data!);
    expect(theirs).toMatchObject({ biometric_key: true });
    expect(theirs).not.toHaveProperty('reload_started');
  });
});

describe('a grenade launcher with ROF 2 (Core PDF p.349)', () => {
  it('fires every kind of grenade, twice in one Action; a blast that waits is placed first', async () => {
    const s = await scene();
    const item = s.own('Quick Tube');
    await s.count();
    const fire = async (kind: string, more: object, ...values: number[]) => {
      inventoryService.reloadWeapon(s.c, item, null as never);
      inventoryService.reloadWeapon(s.c, item, s.lot(kind, 4, 'grenade'));
      return s.area({ weaponInventoryId: item, ...more }, ...values);
    };
    inventoryService.reloadWeapon(s.c, item, s.lot('Plain', 4, 'grenade'));
    expect(await s.area({ weaponInventoryId: item }, 5, 3, 4, 5)).toMatchObject({ targets: [{ hp_after: 198 }], ammo: { left: 3 } });
    expect(await fire('Biting', {}, 5, 3, 4, 5)).toMatchObject({ targets: [{ hp_after: 195 }], ammo: { left: 3 } });
    await expect(s.area({ weaponInventoryId: item })).rejects.toThrow(ATTACK_ERRORS.USED);
    await s.myTurn();
    const fog = await fire('Fog', {}, 5);
    expect(fog.attack.hit).toBe(true);
    expect((await s.row(s.npc)).hp.current).toBe(195);
    await s.myTurn();
    const waiting = (await s.area({ weaponInventoryId: item, distance: 25, targets: [] }, 1, 1)).waiting!.id;
    await expect(s.area({ weaponInventoryId: item })).rejects.toThrow('blast');
    await combatService.placeBlast(s.id, waiting, []);
    expect((await s.area({ weaponInventoryId: item }, 5)).attack.hit).toBe(true);
  });
});

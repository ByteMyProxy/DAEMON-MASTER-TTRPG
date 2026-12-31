// #552: cyberweapons, popup weapons and poisoned fangs through the real app and SQLite (Core PDF p.116, p.355, p.364-368, FAQ).
// Invented [EXAMPLE] data; real names only where a rule keys on them (the vial and the ammunition of the same poison).
import { SURGEON } from '../services/inventory/__fixtures__/installAverage.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import { COAT_ERRORS, CYBERWEAPON_ERRORS } from '../../shared/data/cyberweapon.js';
import { WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { SYNTHETIC_CORE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import type { CombatResult, InventoryWeaponStatus } from '../../shared/types/combat.js';

const cw = (name: string, more: object = {}) => ({ name, type: 'fashionware', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const limb = (name: string, description: string) => cw(name, { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1, description });
const blade = (name: string, more: object) => ({ name, type: 'melee', damage: '1d4', rof: 2, cost: 20, skill: 'Melee Weapon', concealable: true, availability: 'cheap', description: '[EXAMPLE]', ...more });

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    cyberware: [
      ...SYNTHETIC_CORE.cyberware.filter((c: { name: string }) => c.name !== 'Cyberarm'),
      cw('Cyberarm', { type: 'cyberlimbs', foundational: true, slots_provided: 6, limb_type: 'arm' }), limb('Quick Change Mount', '[EXAMPLE] Invented.'),
      limb('Spoons', 'Cyberarm Option. A Medium Melee Weapon (3d4 damage, 2 ROF) that hides.'),
      cw('Hook', { description: 'Hook in the heel. Heavy Melee Weapon. Hides well.' }),
      cw('Pins', { description: 'Pins. A Light Melee Weapon (1d6 damage, 2 ROF) under the nails.' }),
      cw('Tail', { description: 'A tail. A Very Heavy Melee Weapon that hides.' }),
      limb('Popup', 'Cyberarm Option A One-Handed Light, Medium, or Heavy Melee Weapon (any at all) is installed in the arm and folds away.'),
      cw('Teeth', { description: 'Teeth. An Excellent Quality Light Melee Weapon (2d4 damage, 2 ROF) nobody sees. A Vial of Poison or Biotoxin (sold apart) can be kept and stored behind them.' }),
      limb('Sting', 'Cyberarm Option. A Light Melee Weapon (2d4 damage, 2 ROF) that hides. A Vial of Poison or Biotoxin (sold apart) can be kept and stored in it.'),
    ],
    weapons: [
      ...SYNTHETIC_CORE.weapons, blade('Plain Heavy', { melee_class: 'heavy', damage: '3d6' }), blade('Poor Knife', { melee_class: 'light', quality: 'poor' }),
      blade('Long Pole', { melee_class: 'heavy', hands: 2 }), blade('Huge Thing', { melee_class: 'very_heavy', type: 'exotic', damage: '4d6' }),
    ],
    gear: [...SYNTHETIC_CORE.gear, ...['Vial of Poison', 'Vial of Biotoxin'].map((name) => ({ name, category: 'Medical', cost: 30, availability: 'premium', description: '[EXAMPLE]' }))],
    ammunition: [...SYNTHETIC_CORE.ammunition, {
      name: 'Poison Ammunition', cost: 30, availability: 'premium', compatible_ammo_types: ['arrow'], cost_unit: 'per_10_units',
      effect: '[EXAMPLE] Shots deal no damage; beat a DV12 Grit Check. Whoever fails is dealt 2d6 damage directly to their HP.',
    }],
    skills: [
      ...SYNTHETIC_CORE.skills.filter((s: { name: string }) => !/^(Grit|Melee Weapon|Evasion)$/.test(s.name)),
      ...[['Grit', 'WILL'], ['Melee Weapon', 'DEX'], ['Evasion', 'DEX']].map(([name, stat]) => ({ name, stat, category: 'body', description: '[EXAMPLE]' })),
    ],
  } as never);
  gameDataService.reloadGameData();
});
afterEach(() => { (combatService as unknown as { beforeUnit?: unknown }).beforeUnit = undefined; });

const post = (url: string, body: object) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
/** Dice in order, each `[value, sides]`; one die more than listed fails the test. */
const dice = (...list: [number, number][]) => (_min: number, sides: number) => { const d = list.shift(); if (d?.[1] !== sides) throw new Error(`unexpected d${sides}`); return d[0]; };

async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Blades', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 6, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Melee Weapon', level: 4 }], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (name: string, category = 'cyberware', quantity = 1) => inventoryService.checkout(c, [{ itemKey: `${category}:${name.toLowerCase()}`, quantity }], 'street').items[0].id;
  const of = (item: string, action: string, body: object = {}) => post(`/api/inventory/${c}/cyberware/${item}/${action}`, body);
  const put = async (name: string, side?: string) => { const item = buy(name); ok(await of(item, 'install', side ? { side } : {})); return item; };
  const row = (item: string) => inventoryService.getInventory(c).find((r) => r.id === item);
  const data = (item: string) => JSON.parse(row(item)!.item_data) as Record<string, unknown>;
  const weapons = async () => (ok(await request(app).get(`/api/game/combat-status/${id}`)).body as { weapons: InventoryWeaponStatus[] }).weapons;
  return { id, c, buy, of, put, row, data, weapons };
}
type Scene = Awaited<ReturnType<typeof scene>>;

async function fight(s: Scene, stats: object = { REF: 6, DEX: 6, BODY: 6, WILL: 4 }) {
  ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
  ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Ganger', stats, hp_max: 30, armor: { body: { current: 11, max: 11 } } }), 201);
  const view = async () => (await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as { id: string; combatants: { id: string; kind: string; hp: { current: number }; armor: { body: { current: number } } }[] };
  const e = await view();
  const npc = e.combatants.find((x) => x.kind === 'npc')!.id;
  const strike = (item: string, rng?: (min: number, max: number) => number, more: object = {}): Promise<CombatResult> => combatService.resolveAttack(s.id, {
    encounterId: e.id, attackerId: e.combatants.find((x) => x.kind === 'player')!.id, targetId: npc, attackKind: 'melee', location: 'body', weaponInventoryId: item, ...more,
  } as never, rng);
  return { npc, strike, target: async () => (await view()).combatants.find((x) => x.id === npc)! };
}

const HIT: [number, number][] = [[2, 10], [9, 10]]; // the defender rolls first (#519)

describe('a cyberweapon of its own', () => {
  it('is listed and attacks with what its text prints', async () => {
    const s = await scene();
    await s.put('Cyberarm', 'left');
    const spoons = await s.put('Spoons', 'left');
    const hook = await s.put('Hook');
    const tail = await s.put('Tail');
    const loose = s.buy('Spoons');
    expect(await s.weapons()).toMatchObject([
      { inventory_id: spoons, name: 'Spoons (left)', damage: '3d4', quality: 'standard', kind: 'melee', skill: 'Melee Weapon', equipped: true, cyberweapon: true, jammed: false },
      { inventory_id: hook, name: 'Hook', damage: '3d6' },
      { inventory_id: tail, damage_missing: true },
    ]);
    const f = await fight(s);
    const r = await f.strike(spoons, dice(...HIT, [4, 4], [4, 4], [4, 4]));
    expect(r.attack).toMatchObject({ hit: true, rollResult: 19 });
    expect(r.damage).toMatchObject({ raw_damage: 12, effective_sp: 6 });
    await expect(f.strike(tail, dice())).rejects.toThrow(WEAPON_ERRORS.NO_DAMAGE);
    await expect(f.strike(loose, dice())).rejects.toThrow(WEAPON_ERRORS.NOT_WORKING);
    await expect(f.strike(s.buy('Cyberarm'), dice())).rejects.toThrow('Inventory item');
    ok(await s.of(hook, 'destroy'));
    await expect(f.strike(hook, dice())).rejects.toThrow(WEAPON_ERRORS.NOT_WORKING);
    expect((await s.weapons()).map((w) => w.inventory_id)).not.toContain(hook);
  });

  it('nothing in item_data makes it better or jams it', async () => {
    const s = await scene();
    const hook = await s.put('Hook');
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ ...s.data(hook), quality: 'excellent', damage: '9d6', jammed: true }), hook);
    expect(await s.weapons()).toMatchObject([{ damage: '3d6', quality: 'standard', jammed: false }]);
  });

  it('taken out while the attack is on its way: refused before any dice', async () => {
    const s = await scene();
    const hook = await s.put('Hook');
    const f = await fight(s);
    (combatService as unknown as { beforeUnit?: () => void }).beforeUnit = () => { inventoryService.uninstallCyberware(s.c, hook); };
    await expect(f.strike(hook, dice())).rejects.toThrow(WEAPON_ERRORS.NOT_WORKING);
  });
});

describe('a weapon in a popup option', () => {
  const armed = async (weapon: string, quantity = 1) => {
    const s = await scene();
    await s.put('Cyberarm', 'right');
    const popup = await s.put('Popup', 'right');
    const item = s.buy(weapon, 'weapons', quantity);
    return { ...s, popup, item };
  };

  it('attacks with its own dice, quality and jam', async () => {
    const s = await armed('Poor Knife');
    ok(await s.of(s.popup, 'hold', { item_id: s.item }));
    expect(await s.weapons()).toMatchObject([{ inventory_id: s.item, name: 'Poor Knife (Popup, right)', damage: '1d4', quality: 'poor', equipped: true, cyberweapon: true }]);
    const hook = await s.put('Hook');
    const f = await fight(s);
    const r = await f.strike(s.item, dice([5, 10], [1, 10], [9, 10]));
    expect([r.weapon_jammed, r.jammed_inventory_id]).toEqual([true, s.item]);
    await expect(f.strike(s.item, dice())).rejects.toThrow(WEAPON_ERRORS.JAMMED);
    ok(await post('/api/game/clear-jam', { campaign_id: s.id, inventory_id: s.item }));
    expect((await f.strike(s.item, dice(...HIT, [3, 4]))).damage).toMatchObject({ raw_damage: 3 });
    const thrown = { attackKind: 'thrown', distance: 5 }; // #497: it is part of the arm
    await expect(f.strike(s.item, dice(), thrown)).rejects.toThrow(WEAPON_ERRORS.NOT_THROWN);
    await expect(f.strike(hook, dice(), thrown)).rejects.toThrow(WEAPON_ERRORS.NOT_THROWN);
  });

  it('takes one out of a stack, unequipped; is neither equipped nor sold in there, nor the popup with it', async () => {
    const s = await armed('Plain Heavy', 2);
    inventoryService.setEquipped(s.c, s.item, true);
    ok(await s.of(s.popup, 'hold', { item_id: s.item }));
    const rows = inventoryService.getInventory(s.c).filter((r) => r.item_category === 'weapons');
    expect(rows.map((r) => [r.quantity, r.equipped, r.id === s.item]).sort()).toEqual([[1, 0, true], [1, 1, false]]); // the spare stays in hand
    const spare = rows.find((r) => r.id !== s.item)!.id;
    expect(s.data(spare)).not.toHaveProperty('in_cyberware');
    expect(await said(s.of(s.popup, 'hold', { item_id: spare }))).toEqual([409, CYBERWEAPON_ERRORS.FULL]);
    const second = s.buy('Popup');
    expect(await said(s.of(second, 'hold', { item_id: s.item }))).toEqual([409, CYBERWEAPON_ERRORS.HELD]);
    expect(await said(request(app).patch(`/api/inventory/${s.c}/items/${s.item}`).send({ equipped: true }))).toEqual([400, CYBERWEAPON_ERRORS.HELD]);
    expect(await said(post(`/api/inventory/${s.c}/sell`, { route: 'discard', inventoryId: s.item }))).toEqual([400, CYBERWEAPON_ERRORS.HELD]);
    ok(await s.of(s.popup, 'uninstall'));
    expect((await s.weapons()).find((w) => w.inventory_id === s.item)).toMatchObject({ equipped: false });
    expect(await said(post(`/api/inventory/${s.c}/sell`, { route: 'discard', inventoryId: s.popup }))).toEqual([400, CYBERWEAPON_ERRORS.HOLDS]);
    ok(await s.of(s.popup, 'release', { item_id: s.item }));
    ok(await post(`/api/inventory/${s.c}/sell`, { route: 'discard', inventoryId: s.item }));
    ok(await post(`/api/inventory/${s.c}/sell`, { route: 'discard', inventoryId: s.popup }));
  });

  it('refuses what does not fit, what is not there, and everything in a fight', async () => {
    const [s, other] = [await armed('Plain Heavy'), await armed('Plain Heavy')];
    for (const [name, category] of [['Long Pole', 'weapons'], ['Huge Thing', 'weapons'], ['Vial of Poison', 'gear'], ['Practice Baton', 'weapons']]) {
      expect(await said(s.of(s.popup, 'hold', { item_id: s.buy(name, category) })), name).toEqual([400, CYBERWEAPON_ERRORS.WRONG_ITEM]);
    }
    expect(await said(s.of(s.buy('Cyberarm'), 'hold', { item_id: s.item }))).toEqual([400, CYBERWEAPON_ERRORS.NOT_A_HOLDER]);
    expect((await s.of(s.popup, 'hold', { item_id: other.item })).status).toBe(404);
    expect((await s.of(other.popup, 'hold', { item_id: s.item })).status).toBe(404);
    expect((await s.of(s.popup, 'release', { item_id: s.item })).status).toBe(404);
    for (const body of [{}, { item_id: 'x' }, { item_id: 5 }, { item_id: s.item, side: 'left' }]) expect((await s.of(s.popup, 'hold', body)).status).toBe(400);
    ok(await s.of(s.popup, 'destroy'));
    expect(await said(s.of(s.popup, 'hold', { item_id: s.item }))).toEqual([400, CYBERWEAPON_ERRORS.BROKEN]);
    ok(await other.of(other.popup, 'hold', { item_id: other.item }));
    await fight(other);
    expect(await said(other.of(other.popup, 'release', { item_id: other.item }))).toEqual([409, CYBERWEAPON_ERRORS.IN_COMBAT]);
    const file = `${getDataDir()}/campaigns/${s.id}/world-state.json`;
    const calm = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(calm), netrun_state: { active: true, runner_id: s.c } }));
    expect(await said(s.of(s.popup, 'hold', { item_id: s.item }))).toEqual([409, CYBERWEAPON_ERRORS.IN_COMBAT]);
    fs.writeFileSync(file, calm);
    await fight(s);
    expect(await said(s.of(s.popup, 'hold', { item_id: s.item }))).toEqual([409, CYBERWEAPON_ERRORS.IN_COMBAT]);
  });

  it('goes with an arm on a Quick Change Mount, off and on again', async () => {
    const s = await scene();
    const arm = await s.put('Cyberarm', 'left');
    await s.put('Quick Change Mount', 'left');
    const popup = await s.put('Popup', 'left');
    const item = s.buy('Plain Heavy', 'weapons');
    ok(await s.of(popup, 'hold', { item_id: item }));
    ok(await s.of(arm, 'uninstall'));
    expect(await s.weapons()).toMatchObject([{ inventory_id: item, equipped: false }]);
    ok(await s.of(arm, 'install', { side: 'left' }));
    expect(await s.weapons()).toMatchObject([{ inventory_id: item, equipped: true }]);
  });

  it('does not work in a medical-grade arm', async () => {
    const s = await scene();
    const arm = await s.put('Cyberarm', 'left');
    const popup = await s.put('Popup', 'left');
    const item = s.buy('Plain Heavy', 'weapons');
    ok(await s.of(popup, 'hold', { item_id: item }));
    ok(await s.of(arm, 'destroy'));
    expect(await s.weapons()).toMatchObject([{ inventory_id: item, equipped: false }]);
    ok(await s.of(arm, 'medical-grade'));
    expect(await s.weapons()).toMatchObject([{ inventory_id: item, equipped: false }]);
  });

  it('a copy of the inventory has its own link; the GM reads where it is', async () => {
    const [s, copy] = [await armed('Plain Heavy'), await scene()];
    ok(await s.of(s.popup, 'hold', { item_id: s.item }));
    inventoryService.cloneInventory(s.c, copy.c);
    const rows = inventoryService.getInventory(copy.c);
    const popup = rows.find((r) => r.item_name === 'Popup')!;
    expect(JSON.parse(rows.find((r) => r.item_name === 'Plain Heavy')!.item_data).in_cyberware).toBe(popup.id);
    const gm = projectInventoryForGM(inventoryService.getInventory(s.c), cachedCyberwareLookup(gameDataService.getCyberware()));
    expect(gm.find((i) => i.item_name === 'Plain Heavy')).toMatchObject({ held_in: 'Popup', equipped: false });
  });
});

describe('poison on the teeth', () => {
  const poisoned = async (vial = 'Vial of Poison') => {
    const s = await scene();
    const teeth = await s.put('Teeth');
    const item = s.buy(vial, 'gear', 2);
    ok(await s.of(teeth, 'hold', { item_id: item }));
    return { ...s, teeth, item };
  };
  const coat = (s: { of: Scene['of']; teeth: string }, on: unknown = true) => s.of(s.teeth, 'coat', { on });

  it('uses the vial up, also in a fight, and a hit is a check instead of damage', async () => {
    const s = await poisoned();
    const f = await fight(s);
    ok(await coat(s));
    expect(s.row(s.item)).toBeUndefined();
    expect(inventoryService.getInventory(s.c).filter((r) => r.item_name === 'Vial of Poison').map((r) => r.quantity)).toEqual([1]);
    expect(await s.weapons()).toMatchObject([{ inventory_id: s.teeth, quality: 'excellent', coated_with: 'Vial of Poison' }]);
    expect(await said(coat(s))).toEqual([409, CYBERWEAPON_ERRORS.NO_VIAL]);
    const failed = await f.strike(s.teeth, dice(...HIT, [2, 10], [6, 6], [6, 6]));
    expect(failed).toMatchObject({ coated_with: 'Vial of Poison', resist: { dv: 12, skill: 'Grit', total: 6, passed: false, damage: 12 }, hp_after: 18 });
    expect(failed.critical_injuries).toBeUndefined();
    const passed = await f.strike(s.teeth, dice(...HIT, [9, 10]));
    expect(passed).toMatchObject({ resist: { total: 13, passed: true }, hp_after: 18 });
    expect(passed.damage).toBeUndefined();
    expect((await f.strike(s.teeth, dice([9, 10], [2, 10]))).coated_with).toBeUndefined();
    expect(await f.target()).toMatchObject({ hp: { current: 18 }, armor: { body: { current: 11 } } });
    ok(await coat(s, false));
    expect((await f.strike(s.teeth, dice(...HIT, [2, 4], [2, 4]))).damage).toMatchObject({ kind: 'attack', raw_damage: 4 });
  });

  it('does nothing to a machine and leaves what nobody can say to the GM', async () => {
    const s = await poisoned();
    ok(await coat(s));
    const f = await fight(s, { REF: 6, DEX: 6, BODY: 6 });
    const open = await f.strike(s.teeth, dice(...HIT));
    expect(open).toMatchObject({ resist: { dv: 12, skill: 'Grit' }, hp_after: 30 });
    expect(open.resist).not.toHaveProperty('total');
    db.getDatabase().prepare("UPDATE encounter_combatants SET defense_spot = '' WHERE id = ?").run(f.npc);
    const drone = await f.strike(s.teeth, dice(...HIT)).catch((e: Error) => e);
    expect(drone).toMatchObject({ coated_with: 'Vial of Poison', hp_after: 30 });
    expect(drone).not.toHaveProperty('resist');
    const b = await poisoned('Vial of Biotoxin'); // no ammunition of it in this catalog
    ok(await coat(b));
    const unread = await (await fight(b)).strike(b.teeth, dice(...HIT));
    expect(unread).toMatchObject({ coated_with: 'Vial of Biotoxin', hp_after: 30 });
    expect(unread).not.toHaveProperty('resist');
  });

  it('a refused coat keeps the vial; hours, a copy and a snapshot', async () => {
    const s = await poisoned();
    ok(await s.of(s.teeth, 'uninstall'));
    expect(await said(coat(s))).toEqual([409, CYBERWEAPON_ERRORS.NOT_WORKING]);
    expect(s.data(s.item).in_cyberware).toBe(s.teeth);
    ok(await s.of(s.teeth, 'install', SURGEON));
    expect(await said(s.of(await s.put('Hook'), 'coat', { on: true }))).toEqual([400, CYBERWEAPON_ERRORS.NOT_A_HOLDER]);
    for (const body of [{}, { on: 1 }, { on: true, name: 'x' }]) expect((await s.of(s.teeth, 'coat', body)).status).toBe(400);
    ok(await coat(s));
    expect(projectInventoryForGM(inventoryService.getInventory(s.c), cachedCyberwareLookup(gameDataService.getCyberware())).find((i) => i.item_name === 'Teeth')).toMatchObject({ coated_with: 'Vial of Poison' });
    const copy = await scene();
    inventoryService.cloneInventory(s.c, copy.c);
    expect(await copy.weapons()).toMatchObject([{}, {}]);
    expect(JSON.stringify(inventoryService.getInventory(copy.c))).not.toContain('coated_with');
    expect((await post('/api/sessions/snapshots', { campaign_id: s.id, name: 'now' })).status).toBeLessThan(300);
    ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 1 }));
    expect(s.data(s.teeth)).not.toHaveProperty('coated_with');
    const snap = db.getDatabase().prepare('SELECT id FROM snapshots WHERE campaign_id = ?').get(s.id) as { id: string };
    ok(await post(`/api/sessions/snapshots/${s.id}/${snap.id}/restore`, {}));
    expect(s.data(s.teeth).coated_with).toBe('Vial of Poison');
    ok(await post('/api/game/rest', { campaign_id: s.id }));
    expect(s.data(s.teeth)).not.toHaveProperty('coated_with');
    ok(await s.of(s.teeth, 'hold', { item_id: s.buy('Vial of Poison', 'gear') }));
    ok(await coat(s));
    ok(await s.of(s.teeth, 'uninstall'));
    expect(s.data(s.teeth)).not.toHaveProperty('coated_with');
  });

  it('ends when the arm it sits in is replaced', async () => {
    const s = await scene();
    const arm = await s.put('Cyberarm', 'left');
    const sting = await s.put('Sting', 'left');
    ok(await s.of(sting, 'hold', { item_id: s.buy('Vial of Poison', 'gear') }));
    ok(await s.of(sting, 'coat', { on: true }));
    expect(s.data(sting).coated_with).toBe('Vial of Poison');
    ok(await s.of(arm, 'destroy'));
    ok(await s.of(arm, 'medical-grade'));
    expect(s.data(sting)).not.toHaveProperty('coated_with');
  });

  it('fangs that hold vials take one from their own place only; any other light blade takes one like a knife (#600)', async () => {
    const s = await scene();
    const vial = s.buy('Vial of Poison', 'gear');
    const on = (item: string, item_id: string | null) => post(`/api/inventory/${s.c}/weapons/${item}/coat`, { item_id });
    expect(await said(on(await s.put('Teeth'), vial))).toEqual([400, COAT_ERRORS.NOT_LIGHT]);
    const pins = await s.put('Pins');
    ok(await on(pins, vial));
    expect((await s.weapons()).find((w) => w.inventory_id === pins)).toMatchObject({ coated_with: 'Vial of Poison' });
    ok(await on(pins, null));
    expect((await s.weapons()).find((w) => w.inventory_id === pins)).toMatchObject({ coatable: true });
  });

  it('is never taken from a catalog row', async () => {
    const { catalogItemJson } = await import('../../shared/data/catalogItemJson.js');
    expect(catalogItemJson({ name: 'x', in_cyberware: 'a', coated_with: 'b' })).toBe('{"name":"x"}');
  });
});

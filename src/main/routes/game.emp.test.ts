// #601: what an EMP puts out of order, and a weapon that hurts ears, through the real app and SQLite (Core Rulebook PDF p.346, p.349-350, FAQ p.4-6).
// Invented [EXAMPLE] data; real names only where a rule keys on them (cyberlimbs, the injury a dead leg stands for, an ear on each side).
import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { app, campaignManager, combatService, db, encounterService, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { atDv, SYNTHETIC_CORE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { ENCOUNTER_ERRORS, WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { ROUNDS_PER_MINUTE } from '../../shared/combat/rules.js';
import { netrunningKit } from '../../shared/netrunning/rules.js';
import { SHORTED_ERRORS } from '../../shared/data/cyberwareCondition.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import type { AreaAttackResult, CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const exotic = (name: string, exotic_rules: object) => ({
  name, type: 'exotic', rof: 1, magazine: 6, cost: 90, skill: 'Handgun', hands: 1, ammo_type: 'rifle', availability: 'premium', description: '[EXAMPLE]', exotic_rules: { no_damage: true, ...exotic_rules },
});
const cyber = (name: string, more: object = {}) => ({ name, type: 'internal', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const limb = (name: string, limb_type: string) => cyber(name, { type: 'cyberlimbs', foundational: true, slots_provided: 4, limb_type });
const EAR = 'Damaged Ear';
const LEG_GONE = '-6 to MOVE (minimum 1). You cannot dodge attacks.';
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [
      ...SYNTHETIC_CORE.weapons, exotic('Fry Box', { check: { dv: 12, skill: 'Grit', disables: 3 } }), exotic('Loud Horn', { check: { dv: 12, skill: 'Grit', injury: EAR }, shooter: { without: 'ear', injury: EAR } }),
      { ...exotic('Loud Tube', { loads: { type: 'grenade', only: 'non_basic' }, shooter: { without: 'ear', injury: EAR } }), name: '[EXAMPLE] Loud Grenade Launcher', damage: '6d6', skill: 'Heavy Weapons', ammo_type: 'grenade', magazine: 2 },
      { name: 'Tin Gun', type: 'ranged', damage: '2d6', rof: 2, cost: 20, skill: 'Handgun', hands: 1, ammo_type: 'rifle', magazine: 6, availability: 'cheap', description: '[EXAMPLE]' },
      { name: 'Grenade Launcher', type: 'ranged', damage: '6d6', rof: 1, cost: 50, skill: 'Heavy Weapons', hands: 2, ammo_type: 'grenade', magazine: 2, availability: 'cheap', description: '[EXAMPLE]' },
    ],
    gear: [...SYNTHETIC_CORE.gear, { name: 'Pocket Radio', category: 'Electronics', cost: 20, availability: 'cheap', description: '[EXAMPLE]' },
      ...['Grapple Gun', 'Virtuality Goggles'].map((name) => ({ name, category: 'Electronics', cost: 20, availability: 'cheap', description: '[EXAMPLE]' })),
      { name: 'Ear Muffs', category: 'Electronics', cost: 20, availability: 'cheap', description: '[EXAMPLE] User immune to effects caused by loud noises.' }],
    ammunition: [...SYNTHETIC_CORE.ammunition, { name: 'Basic Ammunition', cost: 20, availability: 'premium', compatible_ammo_types: ['bullet'], cost_unit: 'per_10_units', effect: 'It has no special features.' },
      { name: 'Pulse Ammunition', cost: 20, availability: 'premium', compatible_ammo_types: ['grenade'], cost_unit: 'per_unit', effect: '[EXAMPLE] They deal no damage. Anyone hit must beat a DV12 Grit Check. If they fail, the GM chooses 3 pieces of their cyberware or carried electronics to become inoperable for 1 minute.' }],
    'range-table': [...SYNTHETIC_CORE['range-table'], { name: '[EXAMPLE] tube', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 60, dv: 11 }] }],
    programs: [...SYNTHETIC_CORE.programs, { name: 'Hard Box', type: 'hardware', class: 'Hardware', cost: 20, availability: 'cheap', slot_cost: 1, effect: '[EXAMPLE] The deck cannot be disabled by EMP effects.' }],
    cyberware: [...SYNTHETIC_CORE.cyberware.filter((c) => !/^(Cyberarm|Cyberleg)$/.test((c as { name: string }).name)), limb('Cyberarm', 'arm'), limb('Cyberleg', 'leg'), cyber('Odd Pump'), cyber('Odd Lamp'),
      cyber('Arm Shell', { type: 'cyberlimbs', requires: 'Cyberarm', limb_type: 'both', description: 'Cyberlimb and installed options cannot be made inoperable by EMP bursts.' }),
      cyber('Leg Shell', { type: 'cyberlimbs', requires: 'Cyberleg', limb_type: 'both', description: 'Cyberlimb and installed options cannot be made inoperable by EMP bursts.' })],
    skills: [...SYNTHETIC_CORE.skills, { ...SYNTHETIC_CORE.skills[0] as object, name: 'Grit', stat: 'TECH' }],
    'critical-injuries': SYNTHETIC_CORE['critical-injuries'].map((r) => {
      const i = r as { location: string; roll: number };
      return i.location === 'head' && i.roll === 12 ? { ...i, name: EAR } : i.location === 'body' && i.roll === 12 ? { ...i, name: 'Dismembered Leg', effect: LEG_GONE } : i.location === 'body' && i.roll === 8 ? { ...i, effect: '-4 to MOVE (minimum 1).' } : i;
    }),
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

/** Changes the character in the world-state file. */
function setCharacter(id: string, over: object): void {
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  const file = path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
  const world = JSON.parse(fs.readFileSync(file, 'utf8')) as { character: object };
  fs.writeFileSync(file, JSON.stringify({ ...world, character: { ...world.character, ...over } }));
}

/** V: REF 8, TECH 5, MOVE 5, 40 HP. The ganger: TECH 4, 60 HP. A check needs more than DV 12: V a 8, the ganger a 9. */
type Part = readonly [name: string, body?: { side: 'left' | 'right' }];
async function scene({ npc = {}, parts = [] }: { npc?: object; parts?: readonly Part[] } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Pulse', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 7, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Handgun', level: 4 }, { name: 'Heavy Weapons', level: 4 }], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity: 1, ...more }] as never, 'street').items[0].id;
  const install = async (name: string, body: object = {}) => {
    const item = buy(`cyberware:${name.toLowerCase()}`);
    ok(await post(`/api/inventory/${c}/cyberware/${item}/install`, body));
    return item;
  };
  const worn: string[] = [];
  for (const part of parts) worn.push(await install(...part));
  /** Equipped and loaded with Basic Ammunition. */
  const gun = (name: string) => {
    const item = buy(`weapons:${name.toLowerCase()}`);
    inventoryService.setEquipped(c, item, true);
    inventoryService.reloadWeapon(c, item, buy('ammunition:basic ammunition', { ammoType: 'rifle' }));
    return item;
  };
  const fight = `/api/game/encounter/${id}`;
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  const view = async () => ok(await request(app).get(fight)).body.encounter as EncounterView;
  const ganger = ok(await post(`${fight}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 3, BODY: 6, TECH: 4 }, skills: { Handgun: 4 }, hp_max: 60, ...npc }), 201).body.combatant.id as string;
  const e = await view();
  const player = e.combatants.find((x) => x.kind === 'player')!.id;
  const row = async (who: string) => (await view()).combatants.find((x) => x.id === who)!;
  const attack = (more: object, ...values: number[]): Promise<CombatResult> => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId: player, targetId: ganger, attackKind: 'ranged', location: 'body', distance: atDv(13), weaponType: 'Pistol', modifiers: [], ...more,
  } as never, rng), ...values);
  /** One pulse grenade at everybody named; the first die is the attack's. */
  let tube: string | undefined;
  const pulse = async (who: string[], ...values: number[]): Promise<AreaAttackResult> => {
    if (!tube) { tube = buy('weapons:grenade launcher'); inventoryService.setEquipped(c, tube, true); }
    inventoryService.reloadWeapon(c, tube, buy('ammunition:pulse ammunition', { ammoType: 'grenade' }));
    return dice((rng) => combatService.areaAttack(id, {
      encounterId: e.id, attackerId: player, weaponInventoryId: tube, mode: 'blast', attackKind: 'ranged', distance: 5, targets: who.map((t) => ({ id: t, dodge: false })), modifiers: [],
    } as never, rng), ...values) as Promise<AreaAttackResult>;
  };
  const roll = async () => { const d = [9, 3]; encounterService.rollInitiative(id, { playerRef: 8, playerTerms: [] }, () => d.shift() ?? 2); expect((await view()).active_combatant_id).toBe(player); };
  const next = async () => { const v = await view(); ok(await post(`${fight}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
  const short = (item: string, on = true) => post(`/api/inventory/${c}/cyberware/${item}/shorted`, { on });
  const pick = (name: string, more: object = {}) => post('/api/game/emp', { campaign_id: id, name, ...more });
  const condition = (who: string, body: object) => post(`${fight}/combatants/${who}/condition`, body);
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const due = async () => (await row(player)).outage?.map((o) => o.pieces);
  const flag = (item: string) => (JSON.parse(inventoryService.getInventory(c).find((r) => r.id === item)!.item_data) as { shorted?: object }).shorted;
  return { id, c, e, fight, player, ganger, worn, buy, gun, view, row, attack, pulse, roll, next, short, pick, condition, status, due, flag };
}

describe('an EMP grenade (Core PDF p.346)', () => {
  it('a passed check keeps everything working, a failed one waits for the pick; an NPC only has the note', async () => {
    const s = await scene();
    const r = await s.pulse([s.player, s.ganger], 9, 8, 2);
    expect(r.targets.map((t) => t.resist)).toMatchObject([{ passed: true, disables: 3 }, { passed: false, disables: 3 }]);
    expect(r.targets.map((t) => [t.hp_before, t.hp_after])).toEqual([[40, 40], [60, 60]]);
    expect(r).not.toHaveProperty('gm_effect');
    expect(await s.due()).toBeUndefined();
    expect((await s.row(s.ganger)).outage).toEqual([{ pieces: 3 }]);
  });

  it('two failures add up; each pick takes one off, by click or by name', async () => {
    const s = await scene({ parts: [['Odd Pump'], ['Odd Lamp']] });
    const [pump, lamp, radio] = [...s.worn, s.buy('gear:pocket radio')];
    await s.pulse([s.player], 9, 2);
    await s.pulse([s.player], 9, 2);
    expect(await s.due()).toEqual([3, 3]);
    ok(await s.short(pump));
    expect(await s.due()).toEqual([2, 3]);
    expect(ok(await s.pick('odd LAMP')).body).toMatchObject({ name: 'Odd Lamp', left: 4 });
    expect(ok(await s.pick('Pocket Radio')).body).toMatchObject({ left: 3 });
    expect([s.flag(pump), s.flag(lamp), s.flag(radio)]).toEqual(Array(3).fill({ until: { encounter: s.e.id } }));
    expect((await s.status()).shorted.map((x) => x.name).sort()).toEqual(['Odd Lamp', 'Odd Pump', 'Pocket Radio']);
    // refused without costing a piece: out already, unknown, nonsense
    expect(await said(s.short(pump))).toEqual([409, SHORTED_ERRORS.ALREADY]);
    expect(await said(s.pick('Odd Pump'))).toEqual([409, SHORTED_ERRORS.UNKNOWN]);
    for (const body of [{ name: '' }, { name: 7 }, { name: 'x'.repeat(201) }, { name: 'Odd Pump', side: 'up' }]) expect(await said(post('/api/game/emp', { campaign_id: s.id, ...body }))).toEqual([400, SHORTED_ERRORS.INVALID]);
    expect(await s.due()).toEqual([3]);
    // works again: no piece comes back to pick
    ok(await s.short(pump, false));
    expect([s.flag(pump), await s.due()]).toEqual([undefined, [3]]);
    // also when a corrected catalog no longer calls the row electronic
    db.getDatabase().prepare("UPDATE character_inventory SET item_category = 'armor' WHERE id = ?").run(radio);
    ok(await s.short(radio, false));
    expect([s.flag(radio), await said(s.short(radio))]).toEqual([undefined, [400, SHORTED_ERRORS.NOT_ELECTRONIC]]);
  });

  it('a piece that is picked works again with one that was put out in the same Round', async () => {
    const s = await scene({ parts: [['Odd Pump'], ['Odd Lamp']] });
    const [pump, lamp] = s.worn;
    await s.roll();
    ok(await s.short(lamp)); // on the table's word
    await s.pulse([s.player], 9, 2);
    expect((await s.row(s.player)).outage).toEqual([{ pieces: 3, last_round: ROUNDS_PER_MINUTE }]);
    for (let i = 0; i < 4; i++) await s.next(); // Round 3: the minute is that of the check
    ok(await s.short(pump));
    expect(s.flag(pump)).toEqual(s.flag(lamp));
    db.getDatabase().prepare('UPDATE encounters SET round = ? WHERE id = ?').run(ROUNDS_PER_MINUTE, s.e.id);
    expect(await s.due()).toEqual([2]);
    await s.next(); await s.next();
    expect([await s.due(), s.flag(pump), s.flag(lamp)]).toEqual([undefined, undefined, undefined]);
    expect(await said(s.pick('Odd Pump'))).toEqual([409, SHORTED_ERRORS.NONE_DUE]);
  });

  it('one from before Initiative counts from Round 1', async () => {
    const s = await scene();
    await s.pulse([s.player, s.ganger], 9, 2, 2);
    await s.roll();
    for (const who of [s.player, s.ganger]) expect((await s.row(who)).outage).toEqual([{ pieces: 3, last_round: ROUNDS_PER_MINUTE }]);
  });

  it('the table ends it, and never begins it', async () => {
    const s = await scene();
    await s.pulse([s.player, s.ganger], 9, 2, 2);
    for (const who of [s.player, s.ganger]) {
      expect(await said(s.condition(who, { outage: true }))).toEqual([400, GRAPPLE_ERRORS.CONDITION]);
      ok(await s.condition(who, { outage: false }));
      expect(await s.row(who)).not.toHaveProperty('outage');
    }
  });

  it('nobody rolls for whoever has no known STAT, nor for a Defense', async () => {
    const s = await scene({ npc: { stats: { REF: 6 } } });
    const open = (await s.pulse([s.ganger], 9)).targets[0];
    expect(open.resist).toMatchObject({ dv: 12, disables: 3 });
    expect(open.resist).not.toHaveProperty('passed');
    db.getDatabase().prepare("UPDATE encounter_combatants SET defense_spot = '' WHERE id = ?").run(s.ganger);
    const none = (await s.pulse([s.ganger], 9)).targets[0];
    expect(none).toMatchObject({ no_effect: true });
    expect(none).not.toHaveProperty('resist');
    expect(await s.row(s.ganger)).not.toHaveProperty('outage');
  });

  it('a name on both sides needs its side; a shielded limb and a hardened deck are refused at no cost', async () => {
    const s = await scene({ parts: [['Cyberleg', { side: 'left' }], ['Cyberleg', { side: 'right' }], ['Leg Shell', { side: 'left' }]] });
    const [left, right] = s.worn;
    const deck = s.buy('programs:practice deck');
    const box = s.buy('programs:hard box');
    db.getDatabase().prepare("UPDATE character_inventory SET equipped = 1, item_data = json_set(item_data, '$.installed_on', ?) WHERE id = ?").run(deck, box);
    await s.pulse([s.player], 9, 2);
    expect(await said(s.short(left))).toEqual([400, SHORTED_ERRORS.SHIELDED]);
    ok(await s.pick('Cyberleg')); // the only one an EMP can reach
    expect([s.flag(left), s.flag(right)]).toEqual([undefined, expect.any(Object)]);
    expect(await said(s.short(deck))).toEqual([400, SHORTED_ERRORS.HARDENED]);
    expect(await said(s.pick('Practice Deck'))).toEqual([409, SHORTED_ERRORS.UNKNOWN]);
    expect(await s.due()).toEqual([2]);
    db.getDatabase().prepare("UPDATE character_inventory SET equipped = 0, item_data = json_remove(item_data, '$.installed_on') WHERE id = ?").run(box);
    ok(await s.pick('Practice Deck'));
    expect(s.flag(deck)).toEqual({ until: { encounter: s.e.id } });
    expect(await s.due()).toEqual([1]);
  });

  it('both arms: which one has to be said', async () => {
    const s = await scene({ parts: [['Cyberarm', { side: 'left' }], ['Cyberarm', { side: 'right' }]] });
    const right = s.worn[1];
    await s.pulse([s.player], 9, 2);
    expect(await said(s.pick('Cyberarm'))).toEqual([409, SHORTED_ERRORS.WHICH]);
    ok(await s.pick('Cyberarm', { side: 'right' }));
    expect([s.flag(right) !== undefined, await s.due()]).toEqual([true, [2]]);
  });

  it('one unit of a stack; a weapon that is out does not shoot and says so to the player and the GM', async () => {
    const s = await scene();
    const item = s.gun('Tin Gun');
    const radio = s.buy('gear:pocket radio', { quantity: 3 });
    ok(await s.short(radio));
    const radios = inventoryService.getInventory(s.c).filter((r) => r.item_name === 'Pocket Radio');
    expect(radios.map((r) => [r.quantity, r.item_data.includes('shorted')]).sort()).toEqual([[1, true], [2, false]]);
    ok(await s.short(item));
    expect((await s.status()).weapons.find((w) => w.inventory_id === item)).toMatchObject({ shorted: true });
    await expect(s.attack({ weaponInventoryId: item })).rejects.toThrow(WEAPON_ERRORS.SHORTED);
    const told = projectInventoryForGM(inventoryService.getInventory(s.c), cachedCyberwareLookup(gameDataService.getCyberware()));
    expect(JSON.stringify(told)).toContain('shorted out');
    ok(await s.short(item, false));
    expect(await s.attack({ weaponInventoryId: item }, 9, 3, 3)).toMatchObject({ attack: { hit: true } });
    // ammunition is no electronics
    expect(await said(s.short(s.buy('ammunition:basic ammunition', { ammoType: 'rifle' })))).toEqual([400, SHORTED_ERRORS.NOT_ELECTRONIC]);
  });

  it('a deck in a shielded arm is out of its reach', async () => {
    const s = await scene({ parts: [['Cyberarm', { side: 'left' }], ['Arm Shell', { side: 'left' }]] });
    const deck = s.buy('programs:practice deck');
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.in_cyberarm', 'left') WHERE id = ?").run(deck);
    await s.pulse([s.player], 9, 2);
    expect(await said(s.short(deck))).toEqual([400, SHORTED_ERRORS.SHIELDED]);
    expect(await said(s.pick('Practice Deck'))).toEqual([409, SHORTED_ERRORS.UNKNOWN]);
    expect(await s.due()).toEqual([3]);
  });

  it('carried gear that is out does nothing, and works again after the fight or an hour; a copy never is', async () => {
    const s = await scene();
    const [hook, goggles] = [s.buy('gear:grapple gun'), s.buy('gear:virtuality goggles')];
    const works = () => [inventoryService.fallGear(s.c).grapple, netrunningKit(inventoryService.getInventory(s.c), cachedCyberwareLookup(gameDataService.getCyberware())).seesMeatspace];
    expect(works()).toEqual([true, true]);
    for (const item of [hook, goggles]) ok(await s.short(item));
    expect(works()).toEqual([false, false]);
    ok(await post(`${s.fight}/end`));
    expect(works()).toEqual([true, true]);
    ok(await s.short(hook));
    const other = await scene();
    inventoryService.cloneInventory(s.c, other.c);
    expect(inventoryService.fallGear(other.c).grapple).toBe(true);
    expect(works()[0]).toBe(false);
    ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 1 }));
    expect(works()[0]).toBe(true);
  });

  it('an undone Turn gives it all back', async () => {
    const s = await scene({ parts: [['Odd Pump']] });
    const [pump] = s.worn;
    await s.roll();
    await s.next(); await s.next();
    await s.pulse([s.player], 9, 2);
    ok(await s.short(pump));
    const v = await s.view();
    ok(await post(`${s.fight}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect([await s.due(), s.flag(pump)]).toEqual([undefined, undefined]);
  });
});

describe('a weapon with a check of its own (Core PDF p.349)', () => {
  it('puts pieces out both ways', async () => {
    const s = await scene();
    const item = s.gun('Fry Box');
    const r = await s.attack({ weaponInventoryId: item }, 9, 2);
    expect(r).toMatchObject({ attack: { hit: true }, resist: { passed: false, disables: 3 }, hp_after: 60 });
    for (const key of ['gm_effect', 'damage', 'shooter']) expect(r).not.toHaveProperty(key);
    expect((await s.row(s.ganger)).outage).toEqual([{ pieces: 3 }]);
    expect(await s.attack({ weaponInventoryId: item }, 9, 9)).toMatchObject({ resist: { passed: true } });
    expect(await s.attack({ attackerId: s.ganger, targetId: s.player, weaponName: 'Fry Box' }, 9, 2)).toMatchObject({ resist: { passed: false }, hp_after: 40 });
    expect(await s.due()).toEqual([3]);
  });

  it('nothing happens to a Defense, before any die', async () => {
    const s = await scene();
    db.getDatabase().prepare("UPDATE encounter_combatants SET defense_spot = '' WHERE id = ?").run(s.ganger);
    for (const name of ['Fry Box', 'Loud Horn']) {
      const item = s.gun(name);
      expect(await s.attack({ weaponInventoryId: item }, 9)).toMatchObject({ no_effect: true, hp_after: 60 });
      inventoryService.setEquipped(s.c, item, false);
    }
  });
});

describe('a weapon that hurts ears (Core PDF p.350, FAQ p.5)', () => {
  const ears = (list: readonly { name: string; until?: unknown }[]) => list.filter((i) => i.name === EAR);

  it('a failed check is an injury that lasts, with its Bonus Damage; the shooter suffers with every shot', async () => {
    const s = await scene();
    const item = s.gun('Loud Horn');
    const hit = await s.attack({ weaponInventoryId: item }, 9, 2);
    expect(hit).toMatchObject({ resist: { passed: false, injury: EAR }, hp_after: 55, aimed_injury: { name: EAR }, shooter: { injury: EAR, hp_after: 35, suffered: expect.stringContaining(EAR) } });
    expect(hit).not.toHaveProperty('gm_effect');
    expect(ears((await s.row(s.ganger)).critical_injuries)[0]).not.toHaveProperty('until');
    // a miss too: the other ear
    const miss = await s.attack({ weaponInventoryId: item, modifiers: [{ source: 'manual', label: 'x', value: -9 }] }, 2);
    expect(miss).toMatchObject({ attack: { hit: false }, shooter: { hp_after: 30 } });
    const mine = ears((await s.status()).critical_injuries) as unknown as { side: string }[];
    expect(mine.map((i) => i.side).sort()).toEqual(['left', 'right']);
    // and then nothing is left to hurt
    const third = await s.attack({ weaponInventoryId: item }, 9, 9);
    expect(third.shooter).toEqual({ injury: EAR, hp_after: 30 });
    expect((await s.status()).hp).toMatchObject({ current: 30 });
  });

  it('#614: a blast hurts whoever stands in it first, and the shooter\'s ears after that', async () => {
    const s = await scene();
    const tube = s.buy('weapons:[example] loud grenade launcher');
    inventoryService.setEquipped(s.c, tube, true);
    inventoryService.reloadWeapon(s.c, tube, s.buy('ammunition:pulse ammunition', { ammoType: 'grenade' }));
    const r = await dice((rng) => combatService.areaAttack(s.id, {
      encounterId: s.e.id, attackerId: s.player, weaponInventoryId: tube, mode: 'blast', attackKind: 'ranged', distance: 5, targets: [{ id: s.player, dodge: false }], modifiers: [],
    } as never, rng), 9, 8) as AreaAttackResult;
    expect(r.targets).toMatchObject([{ hp_before: 40, hp_after: 40 }]);
    expect(r.shooter).toMatchObject({ injury: EAR, hp_after: 35 });
  });

  it('protected ears keep both from harm, until an EMP takes the protection out', async () => {
    const s = await scene();
    const muffs = s.buy('gear:ear muffs');
    inventoryService.setEquipped(s.c, muffs, true);
    const item = s.gun('Loud Horn');
    expect((await s.attack({ weaponInventoryId: item }, 9, 9)).shooter).toEqual({ injury: EAR, protected: true });
    const back = await s.attack({ attackerId: s.ganger, targetId: s.player, weaponName: 'Loud Horn' }, 9);
    expect(back).toMatchObject({ resist: { immune: true }, hp_after: 40, shooter: { injury: EAR, open: true } });
    ok(await s.short(muffs));
    expect(await s.attack({ attackerId: s.ganger, targetId: s.player, weaponName: 'Loud Horn' }, 9, 2)).toMatchObject({ resist: { passed: false }, hp_after: 35 });
    expect(ears((await s.status()).critical_injuries)).toHaveLength(1);
  });

  it('a shield in the way saves the target, not the shooter, whose stabilization is over', async () => {
    const s = await scene({ npc: { shield: { current: 10, max: 10 } } });
    ok(await post(`${s.fight}/combatants/${s.ganger}/shield`, { in_hand: true }));
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 25 }));
    setCharacter(s.id, { stabilized: true });
    const r = await s.attack({ weaponInventoryId: s.gun('Loud Horn'), interpose: true }, 9);
    expect(r).toMatchObject({ shield: { absorbed: 0 }, hp_after: 60, shooter: { hp_after: 10, stabilization_lost: true } });
    expect(r).not.toHaveProperty('resist');
  });

  it('without an inventory nobody knows what the shooter wears', async () => {
    const s = await scene();
    const spy = vi.spyOn(campaignManager, 'getCampaignCharacterId').mockReturnValue(null);
    try {
      expect(await s.attack({ weaponName: 'Loud Horn', weaponSkill: 'Handgun' }, 9, 9)).toMatchObject({ shooter: { injury: EAR, open: true } });
    } finally { spy.mockRestore(); }
  });

  it('an NPC who shoots and misses: the GM settles the shooter', async () => {
    const s = await scene();
    const r = await s.attack({ attackerId: s.ganger, targetId: s.player, weaponName: 'Loud Horn', modifiers: [] }, 2);
    expect(r).toMatchObject({ attack: { hit: false }, shooter: { injury: EAR, open: true } });
  });
});

describe('a Cyberleg that is out of order (Core PDF p.346)', () => {
  it('no dodge and MOVE as with a dismembered leg, never as an injury, and back afterwards', async () => {
    const s = await scene({ parts: [['Cyberleg', { side: 'left' }]] });
    const [leg] = s.worn;
    expect([(await s.row(s.player)).can_dodge, (await s.status()).effective_stats.MOVE]).toEqual([true, 7]);
    ok(await s.short(leg));
    const out = await s.status();
    expect(out).toMatchObject({ effective_stats: { MOVE: 1 }, critical_injuries: [], legs_out: [{ name: 'Dismembered Leg', side: 'left' }] });
    expect((await s.row(s.player)).can_dodge).toBe(false);
    await expect(s.attack({ attackerId: s.ganger, targetId: s.player, weaponType: 'Pistol', weaponDamage: '2d6', weaponSkill: 'Handgun', dodge: true })).rejects.toThrow(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
    ok(await s.short(leg, false));
    expect([(await s.row(s.player)).can_dodge, (await s.status()).effective_stats.MOVE, (await s.status()).legs_out]).toEqual([true, 7, []]);
    ok(await post(`/api/inventory/${s.c}/cyberware/${leg}/destroy`));
    expect((await s.status()).legs_out).toHaveLength(1);
  });

  it('it stands in for a break in the same leg', async () => {
    const s = await scene({ parts: [['Cyberleg', { side: 'left' }]] });
    const [leg] = s.worn;
    await s.attack({ attackerId: s.ganger, targetId: s.player, weaponType: 'Pistol', weaponDamage: '1d6', weaponSkill: 'Handgun', location: 'leg', modifiers: [] }, 10, 9, 2);
    const broken = await s.status();
    expect([broken.critical_injuries.map((i) => i.name), broken.effective_stats.MOVE]).toEqual([['Broken Leg'], 3]);
    ok(await s.short(leg));
    // the break in the other leg would count next to it, one in this leg does not
    expect((await s.status()).effective_stats.MOVE).toBe(1);
  });
});

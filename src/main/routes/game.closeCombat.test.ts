// #520: reach, unarmed dice from BODY, and hands, through the real app and SQLite (Core PDF p.176-179, p.183, p.187, p.366).
// Invented [EXAMPLE] data; real names only where a rule keys on them.
import { postInstall } from '../services/inventory/__fixtures__/installAverage.js';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { readFileSync } from 'fs';
import { writeJsonAtomic } from '../utils/json.js';
import { SHIELD_ERRORS } from '../../shared/combat/shield.js';
import { CLOSE_ERRORS } from '../../shared/combat/closeCombat.js';
import { ENCOUNTER_ERRORS } from '../../shared/combat/combatants.js';
import { atDv, SYNTHETIC_CORE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import type { CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

const cw = (name: string, more: object = {}) => ({ name, type: 'fashionware', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const arm = (name: string, description: string) => cw(name, { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1, description });
const weapon = (name: string, more: object) => ({ name, type: 'melee', damage: '1d6', rof: 2, cost: 20, skill: 'Melee Weapon', concealable: true, availability: 'cheap', description: '[EXAMPLE]', ...more });

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    cyberware: [
      ...SYNTHETIC_CORE.cyberware.filter((c: { name: string }) => c.name !== 'Cyberarm'),
      cw('Cyberarm', { type: 'cyberlimbs', foundational: true, slots_provided: 9, limb_type: 'arm' }),
      arm('Lid Arm', 'Cyberarm Option. A Tin Shield which is concealed while it is folded in the arm.'),
      arm('Quick Change Mount', 'Cyberarm Option. [EXAMPLE] The arm comes off.'),
      arm('Spoons', 'Cyberarm Option. A Medium Melee Weapon (3d4 damage, 2 ROF) that hides.'),
    ],
    weapons: [
      ...SYNTHETIC_CORE.weapons, weapon('Long Pole', { melee_class: 'very_heavy', type: 'exotic', hands: 2, rof: 1 }), weapon('Any Stick', { melee_class: 'medium' }),
      weapon('Long Gun', { type: 'ranged', skill: 'Shoulder Arms', hands: 2, magazine: 4 }),
    ],
    armor: [...SYNTHETIC_CORE.armor, { name: 'Tin Shield', hp: 6, penalty: 0, covers: ['body'], cost: 80, availability: 'premium', description: '[EXAMPLE]' }],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };

async function scene({ body = 6, skills = [] as { name: string; level: number }[], npc = { DEX: 1, BODY: 5 } as object, parts = [] as [name: string, side: string][] } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Blows', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 6, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: body, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills, death_save: body, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string) => inventoryService.checkout(c, [{ itemKey, quantity: 1 }] as never, 'street').items[0].id;
  const equip = (row: string, equipped = true) => request(app).patch(`/api/inventory/${c}/items/${row}`).send({ equipped });
  const own = async (key: string) => { const row = buy(key); ok(await equip(row)); return row; };
  const installed: string[] = []; // before the fight: surgery takes hours
  for (const [name, side] of parts) {
    const item = buy(`cyberware:${name.toLowerCase()}`);
    ok(await postInstall(app, `/api/inventory/${c}/cyberware/${item}/install`, { side }));
    installed.push(item);
  }
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  ok(await post(`/api/game/encounter/${id}/combatants`, { name: '[EXAMPLE] Ganger', stats: npc, hp_max: 200, skills: { Brawling: 2 } }), 201);
  const e = ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const [player, ganger] = ['player', 'npc'].map((k) => e.combatants.find((x) => x.kind === k)!.id);
  const base = { campaign_id: id, encounter_id: e.id, attacker_id: player, target_id: ganger, in_reach: true };
  const hit = (attack_kind: string, more: object = {}) => post('/api/game/attack', { ...base, attack_kind, ...more });
  const theirs = (attack_kind: string, more: object = {}) => hit(attack_kind, { attacker_id: ganger, target_id: player, ...more });
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const world = async (change: (ws: WorldState) => void) => {
    const file = path.join(getDataDir(), 'campaigns', id, 'world-state.json');
    const ws = JSON.parse(readFileSync(file, 'utf8')) as WorldState; change(ws); await writeJsonAtomic(file, ws, getDataDir());
  };
  return { id, c, e, player, ganger, own, equip, buy, installed, hit, theirs, status, world };
}

describe('reach', () => {
  it('a Melee Attack says whether the target is within reach; out of it nothing is spent', async () => {
    const s = await scene();
    for (const kind of ['melee', 'brawling', 'martial_arts']) {
      expect(await said(s.hit(kind, { in_reach: undefined }))).toEqual([400, CLOSE_ERRORS.REACH_REQUIRED]);
      expect(await said(s.hit(kind, { in_reach: 'yes' }))).toEqual([400, CLOSE_ERRORS.REACH_REQUIRED]);
      expect(await said(s.hit(kind, { in_reach: false }))).toEqual([409, CLOSE_ERRORS.OUT_OF_REACH]);
    }
  });

  it('a refused blow leaves the Action and Luck whole', async () => {
    const s = await scene({ npc: { REF: 6, DEX: 1, BODY: 5 } });
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    expect((await s.hit('brawling', { in_reach: false, luck_spent: 2 })).status).toBe(409);
    expect(await said(s.hit('martial_arts', { luck_spent: 2 }))).toEqual([409, CLOSE_ERRORS.NO_FORM]);
    expect([200, 200, 409]).toEqual([(await s.hit('brawling', { luck_spent: 5 })).status, (await s.hit('brawling')).status, (await s.hit('brawling')).status]); // all 5 were still there
  });
});

describe('unarmed damage', () => {
  it.each([[4, '1d6'], [6, '2d6'], [8, '3d6'], [12, '4d6']])("the player's BODY %i rolls %s; client dice are refused", async (body, dice) => {
    const s = await scene({ body, skills: [{ name: 'Martial Arts (Karate)', level: 1 }] });
    expect(ok(await s.hit('brawling')).body.damage_dice).toBe(dice);
    expect(ok(await s.hit('martial_arts')).body.damage_dice).toBe(dice);
    expect(await said(s.hit('brawling', { weapon_damage: '9d6' }))).toEqual([400, CLOSE_ERRORS.DICE]);
  });

  it("a Cyberarm makes a weak Brawling 2d6: the player's own while it works, an NPC's as the GM says", async () => {
    const s = await scene({ body: 3, skills: [{ name: 'Martial Arts (Karate)', level: 1 }], npc: { DEX: 6, BODY: 3 }, parts: [['Cyberarm', 'left']] });
    const [mine] = s.installed;
    expect(ok(await s.hit('brawling')).body.damage_dice).toBe('2d6');
    expect(ok(await s.hit('martial_arts')).body.damage_dice).toBe('1d6');
    ok(await post(`/api/inventory/${s.c}/cyberware/${mine}/shorted`, { on: true }));
    expect(ok(await s.hit('brawling')).body.damage_dice).toBe('1d6');
    expect(ok(await s.theirs('brawling')).body.damage_dice).toBe('1d6');
    expect(ok(await s.theirs('brawling', { cyberarm: true })).body.damage_dice).toBe('2d6');
    expect(await said(s.hit('brawling', { cyberarm: true }))).toEqual([400, CLOSE_ERRORS.CYBERARM]);
    expect(await said(s.theirs('melee', { cyberarm: true, weapon_damage: '1d6' }))).toEqual([400, CLOSE_ERRORS.CYBERARM]);
    expect((await s.theirs('brawling', { cyberarm: 'yes' })).status).toBe(400);
  });

  it('no BODY, no dice (#252); Martial Arts needs a point in a form; neither uses up the attack', async () => {
    const s = await scene({ npc: { REF: 6, DEX: 6 } });
    expect(await said(s.theirs('brawling'))).toEqual([409, ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING]);
    ok(await request(app).patch(`/api/game/encounter/${s.id}/combatants/${s.ganger}`).send({ stats: { REF: 6, DEX: 6, BODY: 6 } }));
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    expect(await said(s.hit('martial_arts'))).toEqual([409, CLOSE_ERRORS.NO_FORM]);
    expect(await said(s.theirs('martial_arts'))).toEqual([409, CLOSE_ERRORS.NO_FORM]);
    // both still have the two strikes of their Action
    for (const strike of [s.hit, s.theirs]) { ok(await strike('brawling')); ok(await strike('brawling')); expect((await strike('brawling')).status).toBe(409); }
  });
});

describe('hands', () => {
  const problems = async (s: Awaited<ReturnType<typeof scene>>) => Object.fromEntries((await s.status()).weapons.map((w) => [w.name, w.hands_problem]));

  it('a shield leaves one hand: too few for a two-handed weapon, a Melee Weapon from BODY 8 on excepted', async () => {
    const weak = await scene({ body: 7 });
    const [pole, gun, stick, shield] = [await weak.own('weapons:long pole'), await weak.own('weapons:long gun'), await weak.own('weapons:any stick'), weak.buy('armor:tin shield')];
    ok(await weak.hit('melee', { weapon_inventory_id: pole }));
    const out = ok(await weak.equip(shield)).body as { warnings?: string[] };
    expect(out.warnings).toEqual(['two_handed_weapon']);
    expect(await said(weak.hit('melee', { weapon_inventory_id: pole }))).toEqual([409, CLOSE_ERRORS.HANDS]);
    expect(await said(weak.hit('ranged', { weapon_inventory_id: gun, distance: atDv(13), weapon_type: 'Pistol' }))).toEqual([409, CLOSE_ERRORS.HANDS]);
    ok(await weak.hit('melee', { weapon_inventory_id: stick }));
    expect(await problems(weak)).toEqual({ 'Long Pole': CLOSE_ERRORS.HANDS, 'Long Gun': CLOSE_ERRORS.HANDS, 'Any Stick': undefined });
    // the shield takes the arm also at 0 HP, until it is dropped (p.183)
    inventoryService.damageEquippedShield(weak.c, 50);
    expect(await said(weak.hit('melee', { weapon_inventory_id: pole }))).toEqual([409, CLOSE_ERRORS.HANDS]);
    ok(await weak.equip(shield, false));
    ok(await weak.hit('melee', { weapon_inventory_id: pole }));

    const strong = await scene({ body: 8 });
    const [pole8, gun8] = [await strong.own('weapons:long pole'), strong.buy('weapons:long gun')];
    expect(ok(await strong.equip(strong.buy('armor:tin shield'))).body.warnings).toBeUndefined();
    ok(await strong.hit('melee', { weapon_inventory_id: pole8 }));
    expect(await said(strong.equip(gun8))).toEqual([409, SHIELD_ERRORS.NO_HAND]); // the other way round (#525)
    expect(ok(await strong.equip(strong.buy('weapons:any stick'))).body.warnings).toBeUndefined(); // about the weapon taken up, not the gun
    // thrown, the weapon is still a melee one
    expect((await strong.hit('thrown', { weapon_inventory_id: pole8, distance: atDv(13) })).body.error).not.toBe(CLOSE_ERRORS.HANDS);
  });

  it('a broken arm and a shorted Cyberarm hold nothing', async () => {
    const s = await scene({ parts: [['Cyberarm', 'left']] });
    const [pole, stick] = [await s.own('weapons:long pole'), await s.own('weapons:any stick')];
    const [mine] = s.installed;
    ok(await s.hit('melee', { weapon_inventory_id: pole }));
    ok(await post(`/api/inventory/${s.c}/cyberware/${mine}/shorted`, { on: true }));
    expect(await said(s.hit('melee', { weapon_inventory_id: pole }))).toEqual([409, CLOSE_ERRORS.HANDS]);
    ok(await s.hit('melee', { weapon_inventory_id: stick }));
    await s.world((ws) => { ws.character!.critical_injuries = [{ name: 'Broken Arm', body_part: 'body', effect: '[EXAMPLE]', quick_fix: 'N/A', treatment: 'N/A', death_save_penalty: 0, treated: false }] as never; });
    expect(await said(s.hit('melee', { weapon_inventory_id: stick }))).toEqual([409, CLOSE_ERRORS.HANDS]);
  });

  it('a popup shield that is out takes up its Cyberarm, also for a blade in that arm (p.366)', async () => {
    const s = await scene({ parts: [['Cyberarm', 'left'], ['Cyberarm', 'right'], ['Lid Arm', 'left'], ['Spoons', 'left'], ['Spoons', 'right']] });
    const [same, other] = s.installed.slice(3);
    const shield = (await s.status()).shields.find((x) => x.held_in)!.inventory_id;
    ok(await s.hit('melee', { weapon_inventory_id: same }));
    ok(await s.equip(shield));
    expect(await said(s.hit('melee', { weapon_inventory_id: same }))).toEqual([409, CLOSE_ERRORS.SHIELD_ARM]);
    ok(await s.hit('melee', { weapon_inventory_id: other }));
    expect((await s.status()).weapons.map((w) => w.hands_problem).filter(Boolean)).toEqual([CLOSE_ERRORS.SHIELD_ARM]);
    ok(await s.equip(shield, false));
    ok(await s.hit('melee', { weapon_inventory_id: same }));
  });

  it('a popup shield in an arm that an injury put out of use takes no second hand (#533)', async () => {
    const s = await scene({ parts: [['Cyberarm', 'left'], ['Lid Arm', 'left']] });
    const [stick, pole] = [await s.own('weapons:any stick'), await s.own('weapons:long pole')];
    ok(await s.equip((await s.status()).shields.find((x) => x.held_in)!.inventory_id));
    const broken = (side: string) => s.world((ws) => { ws.character!.critical_injuries = [{ name: 'Broken Arm', side, body_part: 'body', effect: '[EXAMPLE]', quick_fix: 'N/A', treatment: 'N/A', death_save_penalty: 0, treated: false }] as never; });
    await broken('left');
    ok(await s.hit('melee', { weapon_inventory_id: stick }));
    expect(await said(s.hit('melee', { weapon_inventory_id: pole }))).toEqual([409, CLOSE_ERRORS.HANDS]);
    await broken('right');
    expect(await said(s.hit('melee', { weapon_inventory_id: stick }))).toEqual([409, CLOSE_ERRORS.HANDS]);
  });

  it('without an arm there is no blade in it either; an arm taken off is no hand (p.366)', async () => {
    const s = await scene({ parts: [['Cyberarm', 'left'], ['Quick Change Mount', 'left'], ['Cyberarm', 'right'], ['Spoons', 'right']] });
    const pole = await s.own('weapons:long pole');
    ok(await s.hit('melee', { weapon_inventory_id: pole }));
    ok(await post(`/api/inventory/${s.c}/cyberware/${s.installed[0]}/uninstall`));
    expect(await said(s.hit('melee', { weapon_inventory_id: pole }))).toEqual([409, CLOSE_ERRORS.HANDS]);
    ok(await s.hit('melee', { weapon_inventory_id: s.installed[3] }));
    await s.world((ws) => { ws.character!.critical_injuries = [{ name: 'Broken Arm', body_part: 'body', effect: '[EXAMPLE]', quick_fix: 'N/A', treatment: 'N/A', death_save_penalty: 0, treated: false }] as never; });
    expect(await said(s.hit('melee', { weapon_inventory_id: s.installed[3] }))).toEqual([409, CLOSE_ERRORS.HANDS]);
  });

  it('a player without a known BODY has no unarmed dice (#252)', async () => {
    const s = await scene();
    await s.world((ws) => { delete (ws.character!.stats as Partial<typeof ws.character.stats>).BODY; });
    expect(await said(s.hit('brawling'))).toEqual([409, ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING]);
  });
});

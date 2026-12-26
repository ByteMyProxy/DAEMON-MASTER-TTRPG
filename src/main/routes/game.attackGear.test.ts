// #551: cyberoptics on the player's attack through the real app and SQLite (Core PDF p.362). Invented [EXAMPLE] data.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { loadGun } from '../services/inventory/__fixtures__/loadGun.js';
import path from 'path';
import { app, campaignManager, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { DISTANCE_ERROR } from '../../shared/data/attackBonus.js';
import { atDv, SYNTHETIC_CORE, SYN_WEAPON_PISTOL, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';

const cw = (name: string, more: object = {}) => ({ name, type: 'cyberoptics', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [...SYNTHETIC_CORE.weapons, { ...SYN_WEAPON_PISTOL, name: 'Burst Rifle', magazine: undefined, alt_fire: { autofire: 3 } }],
    cyberware: [
      ...SYNTHETIC_CORE.cyberware.filter((c: { name: string }) => !['Cybereye', 'Targeting Scope', 'TeleOptics', 'Neural Link', 'Interface Plugs'].includes(c.name)),
      cw('Cybereye', { foundational: true, slots_provided: 3 }),
      cw('Targeting Scope', { requires: 'Cybereye', description: '[EXAMPLE] Reticle. +2 to the Check when making an Aimed Shot.' }),
      cw('TeleOptics', { requires: 'Cybereye', description: '[EXAMPLE] Zoom. When attacking a target 30m/yds or farther: single shot and Aimed Shot, +3 to your Check.' }),
      cw('Neural Link', { type: 'neuralware', foundational: true, slots_provided: 5 }),
      cw('Interface Plugs', { type: 'neuralware', requires: 'Neural Link', description: '[EXAMPLE] Plugs to make use of Smartguns.' }),
    ],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const buy = (c: string, name: string) => inventoryService.checkout(c, [{ itemKey: name, quantity: 1 }], 'street').items[0].id;
const SCOPE = { source: 'cyberware', label: 'Targeting Scope', value: 2 };
const TELE = { source: 'cyberware', label: 'TeleOptics', value: 3 };
const AIMED = { source: 'aimed', label: 'Aimed Shot', value: -8 };

async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Optics', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] Shooter', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [], death_save: 6, critical_injuries: [],
  } as never);
  const character = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(character, 5000, 'test funds');
  const items: Record<string, string> = {};
  for (const name of ['cybereye', 'targeting scope', 'teleoptics']) {
    items[name] = buy(character, `cyberware:${name}`);
    ok(await post(`/api/inventory/${character}/cyberware/${items[name]}/install`, { side: 'left' }));
  }
  const pistol = buy(character, `weapons:${SYN_WEAPON_PISTOL.name.toLowerCase()}`);
  inventoryService.setEquipped(character, pistol, true);
  loadGun(inventoryService, character, pistol);
  await post('/api/game/encounter', { campaign_id: id });
  ok(await post(`/api/game/encounter/${id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6, BODY: 6 }, hp_max: 200 }), 201);
  const e = (await request(app).get(`/api/game/encounter/${id}`)).body.encounter as { id: string; combatants: { id: string; kind: string }[] };
  const [player, npc] = ['player', 'npc'].map((k) => e.combatants.find((c) => c.kind === k)!.id);
  const attack = (body: object) => post('/api/game/attack', {
    campaign_id: id, encounter_id: e.id, attacker_id: player, target_id: npc, attack_kind: 'ranged', weapon_inventory_id: pistol, distance: atDv(5), ...body,
  });
  const terms = async (body: object) => ok(await attack(body)).body.attack.applied_modifiers;
  return { id, character, items, player, npc, attack, terms };
}

describe('POST /api/game/attack with cyberoptics', () => {
  it('a Targeting Scope on Aimed Shots, TeleOptics from the printed distance on', async () => {
    const s = await scene();
    expect(await s.terms({})).toEqual([]);
    expect(await s.terms({ location: 'head' })).toEqual([AIMED, SCOPE]);
    expect(await s.terms({ distance: 29 })).toEqual([]);
    expect(await s.terms({ distance: 30 })).toEqual([TELE]);
    expect(await s.terms({ distance: 30, location: 'head' })).toEqual([AIMED, TELE, SCOPE]);
    const brawl = { attack_kind: 'brawling', weapon_inventory_id: undefined, in_reach: true, distance: 100 };
    expect(await s.terms(brawl)).toEqual([]);
    expect(await s.terms({ ...brawl, location: 'head' })).toEqual([AIMED, SCOPE]);
  });

  it('nothing on a burst (#271): it is neither a single shot nor aimed', async () => {
    const s = await scene();
    const rifle = buy(s.character, 'weapons:burst rifle');
    inventoryService.setEquipped(s.character, rifle, true);
    expect(await s.terms({ weapon_inventory_id: rifle, distance: 35 })).toEqual([TELE]);
    expect(await s.terms({ weapon_inventory_id: rifle, distance: 35, fire_mode: 'autofire' })).toEqual([]);
  });

  it('nothing from a piece that is out or destroyed, and nothing for an NPC', async () => {
    const s = await scene();
    const body = { distance: 100, location: 'head' };
    ok(await post(`/api/inventory/${s.character}/cyberware/${s.items.teleoptics}/uninstall`, {}));
    expect(await s.terms(body)).toEqual([AIMED, SCOPE]);
    ok(await post(`/api/inventory/${s.character}/cyberware/${s.items['targeting scope']}/destroy`, {}));
    expect(await s.terms(body)).toEqual([AIMED]);
    const other = await scene();
    expect(await other.terms({ ...body, attacker_id: other.npc, target_id: other.player, weapon_inventory_id: undefined, weapon_skill: 'Handgun', weapon_type: 'Pistol', weapon_damage: '1d6' })).toEqual([AIMED]);
  });

  it('refuses a bad distance before anything is rolled, and a client that sends the bonus itself', async () => {
    const s = await scene();
    for (const distance of [-1, 1.5, '60', null, 10_001]) {
      const res = await s.attack({ distance });
      expect([res.status, res.body.error], String(distance)).toEqual([400, DISTANCE_ERROR]);
    }
    expect((await s.attack({ modifiers: [TELE] })).status).toBe(400);
  });

  it('the campaign\'s character says what its cyberoptics add; a Smartgun needs its connection', async () => {
    const s = await scene();
    expect(ok(await request(app).get(`/api/game/character/${s.id}`)).body.attack_bonuses).toEqual(expect.arrayContaining([
      { name: 'Targeting Scope', kind: 'aimed', value: 2 }, { name: 'TeleOptics', kind: 'range', min_range: 30, value: 3 },
    ]));
    expect(inventoryService.hasSmartgunConnection(s.character)).toBe(false);
    ok(await post(`/api/game/encounter/${s.id}/end`, {})); // surgery takes hours (#558)
    for (const name of ['neural link', 'interface plugs']) ok(await post(`/api/inventory/${s.character}/cyberware/${buy(s.character, `cyberware:${name}`)}/install`, {}));
    expect(inventoryService.hasSmartgunConnection(s.character)).toBe(true);
  });
});

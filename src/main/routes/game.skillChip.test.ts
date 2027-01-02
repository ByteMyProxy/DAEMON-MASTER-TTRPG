// #550: Skill Chips and the Pain Editor through the real app and SQLite (Core PDF p.113, p.361). Invented [EXAMPLE] data;
// real names only where a rule keys on them.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import { loadGun } from '../services/inventory/__fixtures__/loadGun.js';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, chatService, combatService, db, gameDataService, inventoryService, llmClient } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { CHIP_ERRORS } from '../../shared/data/skillChip.js';
import { atDv, SYNTHETIC_CORE, SYN_BODY_ARMOR, SYN_WEAPON_PISTOL, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import type { WorldState } from '../../shared/types/session.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';

const cw = (name: string, more: object = {}) => ({ name, type: 'neuralware', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const chip = { requires: 'Chipware Socket', chipware: true };
const LEVEL = 4;
beforeAll(() => {
  const skill = (name: string, stat: string, more: object = {}) => ({ name, stat, category: 'technique', description: 'A synthetic skill.', ...more });
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [...SYNTHETIC_CORE.weapons, { ...SYN_WEAPON_PISTOL, name: 'Burst Rifle', magazine: undefined, alt_fire: { autofire: 3 } }],
    cyberware: [
      ...SYNTHETIC_CORE.cyberware, cw('Neural Link', { foundational: true, slots_provided: 5 }),
      cw('Chipware Socket', { requires: 'Neural Link', slot_cost: 1, chipware_socket: true }),
      cw('Skill Chip', { ...chip, description: `Chipware. User has one Skill at Level ${LEVEL}.` }),
      cw('Skill Chip (x2)', { ...chip, description: `Chipware. User has one Skill at Level ${LEVEL}.` }),
      cw('Pain Editor', { ...chip, description: 'Chipware. User ignores the Seriously Wounded state.' }),
    ],
    skills: [...SYNTHETIC_CORE.skills.filter((s: { name: string }) => !/^(Handgun|Autofire|Evasion|First Aid|Basic Tech|Science|Brawling)$/.test(s.name)),
      skill('First Aid', 'TECH'), skill('Paramedic', 'TECH', { cost_multiplier: 2 }), skill('Basic Tech', 'TECH'), skill('Martial Arts', 'DEX', { cost_multiplier: 2 }), skill('Science', 'INT'),
      skill('Evasion', 'DEX'), skill('Handgun', 'REF'), skill('Autofire', 'REF', { cost_multiplier: 2 }), skill('Brawling', 'DEX')],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object) => request(app).post(url).send(body);
const term = (value: number) => ({ source: 'cyberware', label: 'Skill Chip', value });
const SERIOUS = { source: 'wound', label: 'Seriously Wounded', value: -2 };
const IGNORED = { source: 'wound', label: 'Seriously Wounded (ignored)', value: 0 };
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const buy = (c: string, name: string) => inventoryService.checkout(c, [{ itemKey: `cyberware:${name}`, quantity: 1 }], 'street').items[0].id;
const install = (c: string, id: string) => post(`/api/inventory/${c}/cyberware/${id}/install`, {});
const name = (c: string, id: string, skill: unknown) => post(`/api/inventory/${c}/cyberware/${id}/chip-skill`, { skill });

/** A character with a Neural Link and, for every entry, a socket with that chip in it (a Skill, or the Pain Editor). */
async function scene(chips: string[], more: object = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Chips', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [], death_save: 6, critical_injuries: [], ...more,
  } as never);
  const character = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(character, 5000, 'test funds');
  ok(await install(character, buy(character, 'neural link')));
  const items: string[] = [];
  for (const c of chips) {
    ok(await install(character, buy(character, 'chipware socket')));
    const item = buy(character, c === 'Pain Editor' ? 'pain editor' : /^(Martial|Paramedic|Autofire)/.test(c) ? 'skill chip (x2)' : 'skill chip');
    if (c !== 'Pain Editor') ok(await name(character, item, c));
    ok(await install(character, item));
    items.push(item);
  }
  const state = () => JSON.parse(fs.readFileSync(`${getDataDir()}/campaigns/${id}/world-state.json`, 'utf8')) as WorldState;
  const roll = async (body: object) => ok(await post('/api/game/roll', { campaign_id: id, stat_name: 'INT', skill: 0, ...body })).body.applied_modifiers;
  return { id, character, items, state, roll };
}
async function fight(id: string) {
  await post('/api/game/encounter', { campaign_id: id });
  ok(await post(`/api/game/encounter/${id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6, BODY: 6 }, hp_max: 30 }), 201);
  const e = (await request(app).get(`/api/game/encounter/${id}`)).body.encounter as { id: string; combatants: { id: string; kind: string }[] };
  return { encounter_id: e.id, player: e.combatants.find((c) => c.kind === 'player')!.id, npc: e.combatants.find((c) => c.kind === 'npc')!.id };
}

describe('naming a chip', () => {
  it('once, for a Skill its price fits; an unnamed one does not go in', async () => {
    const s = await scene([]);
    ok(await install(s.character, buy(s.character, 'chipware socket')));
    const item = buy(s.character, 'skill chip');
    const refused = await install(s.character, item);
    expect([refused.status, refused.body.error]).toEqual([400, CHIP_ERRORS.CHOOSE]);
    for (const [skill, error] of [
      ['Paramedic', CHIP_ERRORS.NEEDS_X2], ['Science', CHIP_ERRORS.SPECIALTY], ['Kazoo', CHIP_ERRORS.UNKNOWN], [7, CHIP_ERRORS.INVALID], ['', CHIP_ERRORS.INVALID],
    ] as const) {
      const res = await name(s.character, item, skill);
      expect([res.status, res.body.error], String(skill)).toEqual([400, error]);
    }
    expect(JSON.parse(ok(await name(s.character, item, 'handgun')).body.item.item_data).chip_skill).toBe('Handgun');
    const again = await name(s.character, item, 'Evasion');
    expect([again.status, again.body.error]).toEqual([409, CHIP_ERRORS.NAMED]);
    ok(await install(s.character, item));
    expect((await name(s.character, buy(s.character, 'skill chip (x2)'), 'Handgun')).body.error).toBe(CHIP_ERRORS.ONLY_X2);
  });

  it('refuses what is no Skill Chip, another character\'s chip and a bad id', async () => {
    const [s, other] = [await scene(['Pain Editor']), await scene([])];
    expect((await name(s.character, s.items[0], 'Handgun')).body.error).toBe(CHIP_ERRORS.NOT_A_CHIP);
    expect((await name(other.character, buy(s.character, 'skill chip'), 'Handgun')).status).toBe(404);
    expect((await name(s.character, 'x', 'Handgun')).status).toBe(400);
    expect((await post(`/api/inventory/${s.character}/cyberware/${s.items[0]}/chip-skill`, { skill: 'Handgun', level: 9 })).status).toBe(400);
  });
});

describe('Skill Checks', () => {
  it('up to the level of the chip, for its Skill only', async () => {
    const s = await scene(['Science (Tides)'], { role: 'Media' });
    expect(await s.roll({ skill_name: 'Science (Tides)' })).toEqual([term(LEVEL)]);
    expect(await s.roll({ skill_name: 'Science (Tides)', skill: 1 })).toEqual([term(LEVEL - 1)]);
    for (const body of [{ skill_name: 'Science (Tides)', skill: LEVEL }, { skill_name: 'Science (Tides)', skill: 7 }, { skill_name: 'Science (Stars)' }, {}]) {
      expect(await s.roll(body), JSON.stringify(body)).toEqual([]);
    }
    expect(await s.roll({ stat_name: undefined, role_ability: true, skill: 4 })).toEqual([]);
  });

  it('nothing from a chip that is out or destroyed; back in it still knows its Skill', async () => {
    const s = await scene(['Science (Tides)']);
    const check = () => s.roll({ skill_name: 'Science (Tides)' });
    ok(await post(`/api/inventory/${s.character}/cyberware/${s.items[0]}/uninstall`, {}));
    expect(await check()).toEqual([]);
    ok(await install(s.character, s.items[0]));
    expect(await check()).toEqual([term(LEVEL)]);
    ok(await post(`/api/inventory/${s.character}/cyberware/${s.items[0]}/destroy`, {}));
    expect(await check()).toEqual([]);
  });

  it('a copy of the inventory keeps the Skill of its chips', async () => {
    const [s, copy] = [await scene(['Handgun']), await scene([])];
    inventoryService.cloneInventory(s.character, copy.character);
    expect(inventoryService.chipGear(copy.character).chips).toEqual([{ skill: 'Handgun', level: LEVEL }]);
  });

  it('first aid, Quick Fix, repair and a saving check of the character; not those of a helper', async () => {
    const injury = (n: number) => ({ name: `[EXAMPLE] Cut ${n}`, effect: 'x', body_part: 'body', treated: false, quick_fix: 'Paramedic DV13' });
    const s = await scene(['First Aid', 'Paramedic', 'Basic Tech', 'Evasion'], { hp: { current: 5, max: 40 }, critical_injuries: [injury(1), injury(2)] });
    const fix = async (n: number, more: object) => ok(await post('/api/game/treat-injury', {
      campaign_id: s.id, injury_name: `[EXAMPLE] Cut ${n}`, body_part: 'body', kind: 'quick_fix', skill: 'Paramedic', skill_level: 0, ...more,
    })).body.applied_modifiers;
    expect(await fix(1, {})).toEqual([SERIOUS, term(LEVEL)]);
    expect(await fix(2, { actor_tech: 5, treater_id: helperNpc(db, s.id) })).toEqual([]);
    const aid = (more: object = {}) => post('/api/game/stabilize', { campaign_id: s.id, skill: 'First Aid', skill_level: 0, ...more });
    expect(ok(await aid({ actor_tech: 5, treater_id: helperNpc(db, s.id) })).body.applied_modifiers).toEqual([]);
    expect(ok(await aid()).body.applied_modifiers).toEqual([SERIOUS, term(LEVEL)]);
    const vest = inventoryService.checkout(s.character, [{ itemKey: `armor:${SYN_BODY_ARMOR.name.toLowerCase()}`, quantity: 1 }], 'street').items[0].id;
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.current_sp', 1), equipped = 1, slot = 'body' WHERE id = ?").run(vest);
    expect(ok(await post('/api/game/repair', { campaign_id: s.id, inventory_id: vest })).body.check.applied_modifiers).toContainEqual(term(LEVEL));
    const f = await fight(s.id);
    const hits = db.getDatabase().transaction(() => combatService.areaStrike(s.id, s.state(), [f.player], { dv: 13, skill: 'Evasion', dice: { count: 1, sides: 6 } }))();
    expect(hits[0].resist.applied_modifiers).toContainEqual(term(LEVEL));
  });
});

describe('in a fight', () => {
  it('a burst takes the chip for Autofire, not the one for the weapon (#271)', async () => {
    const s = await scene(['Handgun', 'Autofire'], { skills: [{ name: 'Autofire', level: 1 }] });
    const f = await fight(s.id);
    const rifle = inventoryService.checkout(s.character, [{ itemKey: 'weapons:burst rifle', quantity: 1 }], 'street').items[0].id;
    inventoryService.setEquipped(s.character, rifle, true);
    const res = ok(await post('/api/game/attack', { campaign_id: s.id, encounter_id: f.encounter_id, attacker_id: f.player, target_id: f.npc, attack_kind: 'ranged', weapon_inventory_id: rifle, fire_mode: 'autofire', distance: 5 }));
    expect(res.body.attack).toMatchObject({ skill: 1, applied_modifiers: [term(LEVEL - 1)] });
  });

  it('attacks, also with a form known only from the chip, and Evasion', async () => {
    const s = await scene(['Handgun', 'Martial Arts (Drift)', 'Evasion']);
    const f = await fight(s.id);
    const pistol = inventoryService.checkout(s.character, [{ itemKey: `weapons:${SYN_WEAPON_PISTOL.name.toLowerCase()}`, quantity: 1 }], 'street').items[0].id;
    inventoryService.setEquipped(s.character, pistol, true);
    loadGun(inventoryService, s.character, pistol);
    const attack = async (body: object) => ok(await post('/api/game/attack', { campaign_id: s.id, encounter_id: f.encounter_id, attacker_id: f.player, target_id: f.npc, ...body })).body;
    expect((await attack({ attack_kind: 'ranged', weapon_inventory_id: pistol, weapon_skill: 'Handgun', distance: atDv(13) })).attack.applied_modifiers).toEqual([term(LEVEL)]);
    expect((await attack({ attack_kind: 'martial_arts', in_reach: true })).attack.applied_modifiers).toEqual([term(LEVEL)]);
    expect((await attack({ attack_kind: 'brawling', in_reach: true })).attack.applied_modifiers).toEqual([]);
    const theirs = await attack({ attacker_id: f.npc, target_id: f.player, attack_kind: 'melee', in_reach: true, weapon_damage: '1d6' });
    expect(theirs.attack.applied_modifiers).not.toContainEqual(expect.objectContaining({ source: 'cyberware' })); // never the NPC's
    expect(theirs.defense.applied_modifiers).toEqual([term(LEVEL)]);
  });

  it('a Pain Editor: no penalty while Seriously Wounded, the full one when Mortally Wounded, none of it for others', async () => {
    const s = await scene(['Pain Editor'], { hp: { current: 12, max: 40 }, role: 'Netrunner' });
    const status = async () => ok(await request(app).get(`/api/game/combat-status/${s.id}`)).body;
    expect(await status()).toMatchObject({ wound_state: 'serious', wound_penalty: 0, wound_ignored: true });
    expect(await s.roll({})).toEqual([IGNORED]);
    expect(combatService.woundTermsFor({ current: 5, max: 40 })).toEqual([SERIOUS]); // an enemy Netrunner's
    expect(await s.roll({ stat_name: undefined, role_ability: true, skill: 4 })).toEqual([IGNORED]);
    expect(ok(await post(`/api/netrunning/abilities/scanner/${s.id}`, {})).body.roll).toMatchObject({ modifier: 0, applied_modifiers: [IGNORED] });
    const f = await fight(s.id);
    ok(await request(app).patch(`/api/game/encounter/${s.id}/combatants/${f.npc}`).send({ hp_current: 3 }));
    const brawl = (a: string, t: string) => post('/api/game/attack', { campaign_id: s.id, encounter_id: f.encounter_id, attacker_id: a, target_id: t, attack_kind: 'brawling', in_reach: true });
    const hit = ok(await brawl(f.player, f.npc)).body;
    expect([hit.attack.applied_modifiers, hit.defense.applied_modifiers]).toEqual([[IGNORED], [SERIOUS]]);
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 50 }));
    expect(await status()).toMatchObject({ wound_state: 'mortal', wound_penalty: -4, wound_ignored: false });
    expect(await s.roll({})).toEqual([{ source: 'wound', label: 'Mortally Wounded', value: -4 }]);
  });
});

describe('who is told', () => {
  it('the character read of the campaign, and the GM', async () => {
    const s = await scene(['Handgun']);
    const view = [{ skill: 'Handgun', level: LEVEL }];
    expect((await request(app).get(`/api/game/character/${s.id}`)).body.skill_chips).toEqual(view);
    const session = (await post('/api/sessions/start', { campaign_id: s.id })).body.id as string;
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_s, _u, onChunk) => ({
      promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
    }));
    const prompt = vi.spyOn(chatService, 'buildSystemPrompt');
    await post(`/api/chat/${s.id}/message`, { session_id: session, content: 'I look around.' });
    expect(JSON.parse(prompt.mock.calls[0][3] as string).character.skill_chips).toEqual(view);
  });
});

describe('creation', () => {
  const piece = (n: string, installed_in: string, more: object = {}) => ({ name: n, type: 'neuralware', humanity_cost: 0, active: true, installed_in, ...more });
  const create = (cyberware: object[]) => post('/api/characters', { data: { name: '[EXAMPLE] New', role: 'Solo', ...legalBuild({ EMP: 8 }), cyberware, gear: [], weapons: [] } });
  const stored = (c: string) => (db.getDatabase().prepare("SELECT equipped, json_extract(item_data, '$.chip_skill') AS skill FROM character_inventory WHERE character_id = ? AND item_name LIKE 'Skill Chip%' ORDER BY id").all(c));

  it('keeps the Skill chosen in the wizard; one that does not fit is dropped and stays open', async () => {
    const res = ok(await create([
      piece('Neural Link', ''), piece('Chipware Socket', 'Neural Link'), piece('Chipware Socket', 'Neural Link'),
      piece('Skill Chip', 'Chipware Socket', { chip_skill: 'Handgun' }), piece('Skill Chip', 'Chipware Socket', { chip_skill: 'Paramedic' }),
    ]), 201);
    expect(stored(res.body.id)).toEqual([{ equipped: 1, skill: 'Handgun' }, { equipped: 1, skill: null }]);
  });

  it('a chip without a place keeps its Skill too; a value that is no text is refused', async () => {
    const res = ok(await create([
      piece('Neural Link', ''), piece('Chipware Socket', 'Neural Link'),
      piece('Skill Chip', 'Chipware Socket', { chip_skill: 'Handgun' }), piece('Skill Chip', 'Chipware Socket', { chip_skill: 'Evasion' }),
    ]), 201);
    expect(stored(res.body.id)).toEqual([{ equipped: 1, skill: 'Handgun' }, { equipped: 0, skill: 'Evasion' }]);
    expect((await create([piece('Skill Chip', '', { chip_skill: 7 })])).status).toBe(400);
  });
});

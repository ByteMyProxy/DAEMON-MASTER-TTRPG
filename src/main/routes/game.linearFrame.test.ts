// #610: an external Linear Frame through the real app and SQLite (Core Rulebook PDF p.355, p.360). Invented [EXAMPLE] numbers; the wording is the one the app reads.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, characterManager, combatService, db, encounterService, gameDataService, inventoryService, netrunningService } from '../server.js';
import { updateJson } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { atDv, SYN_PROGRAM_CYBERDECK, SYNTHETIC_CORE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import { RESIST_SKILL } from '../../shared/combat/doses.js';
import { CLOSE_ERRORS } from '../../shared/combat/closeCombat.js';
import { DRIVING_ERRORS } from '../../shared/combat/driving.js';
import { FRAME_ERRORS } from '../../shared/data/linearFrame.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import type { CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/world.js';

const cw = (name: string, more: object = {}) => ({ name, type: 'neuralware', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const gun = (name: string, more: object = {}) => ({ name, type: 'ranged', damage: '3d6', rof: 1, cost: 90, skill: 'Handgun', hands: 1, concealable: true, availability: 'premium', description: '[EXAMPLE]', ...more });
const frame = (name: string, body: number, plugs: number) => ({
  name, category: 'Tools', cost: 50, availability: 'premium',
  description: `[EXAMPLE] A tin suit.\n\n-  User increases their BODY to ${body} while plugged into the frame. This cannot increase the user's BODY to ${body + 1} or higher. This increase in BODY does not increase the user's HP or change their Death Save.\n-  Requires ${plugs} installation of Interface Plugs to operate.`,
});
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    gear: [...SYNTHETIC_CORE.gear, frame('Tin Suit', 11, 1), frame('Iron Suit', 13, 2)],
    weapons: [...SYNTHETIC_CORE.weapons, gun('Pistol'), gun('Big Gun', { type: 'exotic', skill: 'Shoulder Arms', counterpart: 'Rifle', exotic_rules: { min_body: 10 } }), { name: 'Maul', type: 'melee', damage: '4d6', rof: 1, cost: 90, hands: 2, melee_class: 'very_heavy', skill: 'Melee Weapon', concealable: false, availability: 'premium', description: '[EXAMPLE]' }],
    cyberware: [
      ...SYNTHETIC_CORE.cyberware.filter((c: { name: string }) => !/^(Neural Link|Interface Plugs)$/.test(c.name)),
      cw('Neural Link', { foundational: true, slots_provided: 5 }), cw('Interface Plugs', { requires: 'Neural Link', description: '[EXAMPLE] Plugs to jack into and make use of Smartguns. Multiple installations allow several things.' }),
      cw('Bone Lace', { type: 'internal', description: "User increases their BODY by 2. This increase in BODY changes a Character's HP and Death Save." }),
      cw('Strong Heart', { type: 'internal', requires: 'BODY 10' }),
    ],
    skills: [...SYNTHETIC_CORE.skills.filter((k: { name: string }) => k.name !== RESIST_SKILL), { name: RESIST_SKILL, stat: 'BODY', category: 'control', description: '[EXAMPLE] Another book could say BODY.' }],
    'weapon-attachments': [{ name: 'Smartgun Link', cost: 50, availability: 'premium', slot_cost: 2, eligible_weapons: ['All Non-Exotic Ranged Weapons'], prevents_concealment: false, effect: '[EXAMPLE]. Installing or uninstalling a Smartgun Link takes an hour. It must be connected to you with Interface Plugs or a Subdermal Grip in order to operate. Because when making Ranged Attacks with one, you add a +2 to your Check.' }],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };

async function scene(plugs: number) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Frames', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 },
    hp: { current: 35, max: 35 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [['Handgun', 'REF'], ['Brawling', 'DEX'], ['Melee Weapon', 'DEX']].map(([name, stat]) => ({ name, level: 4, stat })), death_save: 5, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 9000, 'test funds');
  const buy = (key: string, quantity = 1) => inventoryService.checkout(c, [{ itemKey: key, quantity }], 'street').items[0].id;
  const install = (name: string) => { const row = buy(`cyberware:${name.toLowerCase()}`); return post(`/api/inventory/${c}/cyberware/${row}/install`); };
  for (const name of ['Neural Link', ...Array<string>(plugs).fill('Interface Plugs')]) ok(await install(name));
  const wear = (item: string, equipped = true) => request(app).patch(`/api/inventory/${c}/items/${item}`).send({ equipped });
  const suit = async (name = 'Tin Suit', quantity = 1) => { const row = buy(`gear:${name.toLowerCase()}`, quantity); ok(await wear(row)); return row; };
  const held = (name: string) => { const row = buy(`weapons:${name.toLowerCase()}`); inventoryService.setEquipped(c, row, true); return row; };
  const world = (change: (s: WorldState) => void) => updateJson<WorldState>(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), (s) => { change(s); return s; }, {} as WorldState);
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const body = async () => (await status()).effective_stats.BODY;
  const short = (item: string, on = true) => post(`/api/inventory/${c}/cyberware/${item}/shorted`, { on });
  const sheet = async () => { const d = (await characterManager.get(c))!.data; return [d.hp.max, d.death_save]; };
  return { id, c, buy, install, wear, suit, held, world, status, body, short, sheet };
}
type Scene = Awaited<ReturnType<typeof scene>>;
const run = (s: Scene, active: boolean) => s.world((w) => { if (active) w.netrun_state = { active, runner_id: s.c, programs: [] } as never; else delete w.netrun_state; });
async function fight(s: Scene) {
  ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
  ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 3, BODY: 6, WILL: 5 }, hp_max: 200 }), 201);
  const e = ok(await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as EncounterView;
  const [player, npc] = (['player', 'npc'] as const).map((k) => e.combatants.find((x) => x.kind === k)!.id);
  return (more: object) => post('/api/game/attack', { campaign_id: s.id, encounter_id: e.id, attacker_id: player, target_id: npc, ...more });
}

describe('BODY while plugged in', () => {
  it('needs its sets of plugs, and counts for checks, Brawling, two hands and the BODY a weapon asks for', async () => {
    const s = await scene(1);
    const [big, maul] = [s.held('Big Gun'), s.held('Maul')];
    const roll = async () => ok(await post('/api/game/roll', { campaign_id: s.id, stat_name: 'BODY', skill: 0 })).body;
    expect([await s.body(), (await roll()).stat]).toEqual([5, 5]);
    const item = await s.suit();
    expect((await s.status()).frame).toEqual({ id: item, name: 'Tin Suit', body: 11, plugs: 1, working: true });
    expect([await s.body(), (await roll()).stat, (await roll()).base_stat]).toEqual([11, 11, 5]);
    const attack = await fight(s);
    expect(ok(await attack({ attack_kind: 'brawling', in_reach: true })).body.damage_dice).toBe('4d6');
    ok(await attack({ attack_kind: 'ranged', weapon_inventory_id: big, distance: atDv(13) }));
    await s.world((w) => { w.character!.critical_injuries = [{ name: 'Dismembered Arm', side: 'left', body_part: 'body', effect: '[EXAMPLE]', death_save_penalty: 0, treated: false } as never]; });
    expect((await s.status()).weapons.find((w) => w.inventory_id === maul)).not.toHaveProperty('hands_problem');
    ok(await s.wear(item, false));
    expect([(await s.status()).frame, await s.body()]).toEqual([null, 5]);
    expect((await s.status()).weapons.find((w) => w.inventory_id === maul)).toHaveProperty('hands_problem');
    expect((await attack({ attack_kind: 'ranged', weapon_inventory_id: big, distance: atDv(13) })).status).toBe(409);
  });

  it('breath lasts as long as the BODY with it', async () => {
    const s = await scene(1);
    await s.suit();
    await fight(s);
    const row = async () => (ok(await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as EncounterView).combatants.find((c) => c.kind === 'player')!;
    ok(await post('/api/game/hazard', { campaign_id: s.id, combatant_id: (await row()).id, hazard: 'drowning' }));
    expect((await row()).breath).toEqual({ rounds_left: 220, vacuum: null });
  });

  it('a check the app makes itself on BODY', async () => {
    const s = await scene(1);
    const total = async () => {
      let out = 0;
      await updateJson<WorldState>(path.join(getDataDir(), 'campaigns', s.id, 'world-state.json'), (w) => { out = combatService.dose(s.id, w, { kind: 'poison', intensity: 'mild' }, () => 5).check.total; return w; }, {} as WorldState);
      return out;
    };
    expect(await total()).toBe(10);
    await s.suit();
    expect(await total()).toBe(16);
  });

  it('does nothing with too few plugs', async () => {
    const s = await scene(1);
    await s.suit('Iron Suit');
    expect((await s.status()).frame).toMatchObject({ working: false, problem: FRAME_ERRORS.NO_PLUGS });
    expect(await s.body()).toBe(5);
    ok(await s.install('Interface Plugs'));
    expect(await s.body()).toBe(13);
  });

  it('maximum HP, Death Save, healing and what an installation asks for stay as without it', async () => {
    const s = await scene(1);
    const before = await s.sheet();
    const item = await s.suit();
    expect(await s.sheet()).toEqual(before);
    expect((await s.install('Strong Heart')).status).toBe(400);
    ok(await s.install('Bone Lace'));
    const other = await scene(1);
    ok(await other.install('Bone Lace'));
    expect(await s.sheet()).toEqual(await other.sheet());
    expect(await s.body()).toBe(11);
    await s.world((w) => { w.character!.hp!.current = 10; w.character!.stabilized = true; });
    ok(await post('/api/game/rest', { campaign_id: s.id }));
    expect((await s.status()).hp.current).toBe(17); // BODY 5 and the lace
    await s.world((w) => { w.character!.hp!.current = 0; });
    expect(ok(await post('/api/game/death-save', { campaign_id: s.id })).body).toMatchObject({ target: 7 });
    expect(inventoryService.getInventory(s.c).find((r) => r.id === item)!.equipped).toBe(1);
  });
});

describe('the plugs are in one thing at a time', () => {
  it('a runner needs another set', async () => {
    const s = await scene(1);
    const deck = s.buy(`programs:${SYN_PROGRAM_CYBERDECK.name.toLowerCase()}`);
    await netrunningService.saveArchitecture(s.id, 'forty', [{ level: '1', floor_type: 'empty', description: '[EXAMPLE]', ice: [] }] as never);
    const jackIn = () => post(`/api/netrunning/jack-in/${s.id}`, { architectureId: 'forty', deck });
    const item = await s.suit();
    expect(await said(jackIn())).toEqual([409, NETRUN_ERRORS.PLUGS_IN_USE]);
    ok(await s.wear(item, false));
    ok(await jackIn());
    ok(await s.wear(item)); // the run has the plugs
    expect((await s.status()).frame).toMatchObject({ working: false, problem: FRAME_ERRORS.PLUGS_IN_USE });
    expect(await s.body()).toBe(5);
  });
  it('a vehicle that is driven with plugs has them: no frame, no NET, no second driver; without them it takes a hand (#589)', async () => {
    const s = await scene(1);
    const deck = s.buy(`programs:${SYN_PROGRAM_CYBERDECK.name.toLowerCase()}`);
    const maul = s.held('Maul');
    await netrunningService.saveArchitecture(s.id, 'forty', [{ level: '1', floor_type: 'empty', description: '[EXAMPLE]', ice: [] }] as never);
    const car = '11111111-1111-4111-8111-1111111111aa';
    db.getDatabase().prepare("INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, 'vehicles:cart', 'Cart', 'vehicles', '{\"sdp\":9,\"combat_move\":20}', 1, 90, 'now', 0, NULL)").run(car, s.c);
    await fight(s);
    const you = async () => (ok(await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as EncounterView).combatants.find((c) => c.kind === 'player')!;
    const at = `/api/game/encounter/${s.id}/combatants/${(await you()).id}`;
    const hands = async () => (await s.status()).weapons.find((w) => w.inventory_id === maul)!.hands_problem;
    expect(await hands()).toBeUndefined();
    ok(await post(`${at}/start-vehicle`, { inventory_id: car, plugs: true }));
    expect(await hands()).toBeUndefined();
    expect(await said(post(`/api/netrunning/jack-in/${s.id}`, { architectureId: 'forty', deck }))).toEqual([409, NETRUN_ERRORS.PLUGS_IN_USE]);
    const suit = await s.suit();
    expect((await s.status()).frame).toMatchObject({ working: false, problem: FRAME_ERRORS.PLUGS_IN_USE });
    const plugs = inventoryService.getInventory(s.c).find((r) => r.item_name === 'Interface Plugs')!.id;
    ok(await s.short(plugs));
    expect(await hands()).toBeDefined(); // now a hand drives
    ok(await s.short(plugs, false));
    ok(await post(`${at}/stop-vehicle`));
    expect((await s.status()).frame).toMatchObject({ working: true });
    expect(await said(post(`${at}/start-vehicle`, { inventory_id: car, plugs: true }))).toEqual([409, DRIVING_ERRORS.NO_PLUGS]);
    ok(await s.wear(suit, false)); // with its BODY one hand would do
    ok(await post(`${at}/start-vehicle`, { inventory_id: car }));
    expect(await hands()).toBeDefined();
  });
  it('an NPC who drives has one hand for a weapon (#589)', async () => {
    const s = await scene(0);
    await fight(s);
    const e = ok(await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as EncounterView;
    const [you, npc] = (['player', 'npc'] as const).map((k) => e.combatants.find((x) => x.kind === k)!.id);
    const hit = (weapon_name: string) => post('/api/game/attack', { campaign_id: s.id, encounter_id: e.id, attacker_id: npc, target_id: you, attack_kind: 'melee', in_reach: true, weapon_name });
    ok(await hit('Maul'));
    encounterService.startVehicle(s.id, npc, { item: 'i', name: 'Cart', move: 9 });
    expect(await said(hit('Maul'))).toEqual([409, CLOSE_ERRORS.HANDS]);
    encounterService.setInjuries(s.id, npc, [{ name: 'Broken Arm', side: 'left', body_part: 'body', effect: '[EXAMPLE]', death_save_penalty: 0, treated: false } as never]);
    expect(await said(post('/api/game/attack', { campaign_id: s.id, encounter_id: e.id, attacker_id: npc, target_id: you, attack_kind: 'ranged', weapon_name: 'Pistol', distance: atDv(13) }))).toEqual([409, CLOSE_ERRORS.HANDS]);
  });
  it('a frame without enough plugs of its own keeps nobody out of the NET', async () => {
    const s = await scene(1);
    const deck = s.buy(`programs:${SYN_PROGRAM_CYBERDECK.name.toLowerCase()}`);
    await netrunningService.saveArchitecture(s.id, 'forty', [{ level: '1', floor_type: 'empty', description: '[EXAMPLE]', ice: [] }] as never);
    await s.suit('Iron Suit');
    ok(await post(`/api/netrunning/jack-in/${s.id}`, { architectureId: 'forty', deck }));
  });
  it('and so does a Smartgun', async () => {
    const s = await scene(1);
    const pistol = s.held('Pistol');
    ok(await post(`/api/inventory/${s.c}/weapons/${pistol}/attach`, { item_id: s.buy('weapon-attachments:smartgun link') }));
    const smart = async () => (await s.status()).weapons.find((w) => w.inventory_id === pistol)!.smartgun;
    expect(await smart()).toBe('connected');
    await s.suit();
    expect(await smart()).toBe('unconnected');
    ok(await s.install('Interface Plugs'));
    expect(await smart()).toBe('connected');
    await run(s, true);
    expect([await smart(), await s.body()]).toEqual(['unconnected', 11]);
  });
});

describe('putting it on', () => {
  it('only one; a stack is split; an EMP ends it, also in an older stack', async () => {
    const s = await scene(2);
    const item = await s.suit('Tin Suit', 2);
    const mine = () => inventoryService.getInventory(s.c).filter((r) => r.item_name === 'Tin Suit').map((r) => [r.quantity, r.equipped]).sort();
    expect(mine()).toEqual([[1, 0], [1, 1]]);
    const spare = inventoryService.getInventory(s.c).find((r) => r.item_name === 'Tin Suit' && r.equipped === 0)!.id;
    expect(await said(s.wear(spare))).toEqual([409, FRAME_ERRORS.ONE]);
    ok(await s.wear(item)); // again: nothing changes
    db.getDatabase().prepare('DELETE FROM character_inventory WHERE id = ?').run(spare);
    db.getDatabase().prepare('UPDATE character_inventory SET quantity = 3 WHERE id = ?').run(item);
    ok(await s.short(item));
    expect(mine()).toEqual([[1, 1], [2, 0]]);
    expect((await s.status()).frame).toMatchObject({ id: item, problem: FRAME_ERRORS.SHORTED });
    expect(await s.body()).toBe(5);
    ok(await s.short(item, false));
    expect(await s.body()).toBe(11);
  });
  it('the GM reads whether it works, for two of old data too; an export keeps the own Death Save', async () => {
    const s = await scene(2);
    const tin = await s.suit();
    const iron = s.buy('gear:iron suit');
    db.getDatabase().prepare("UPDATE character_inventory SET equipped = 1, acquired_at = '2999-01-01T00:00:00.000Z' WHERE id = ?").run(iron);
    const gm = (name: string) => projectInventoryForGM(inventoryService.getInventory(s.c), cachedCyberwareLookup(gameDataService.getCyberware()), undefined, undefined, undefined, undefined, inventoryService.frames(s.c)).find((i) => i.item_name === name)!.linear_frame;
    expect([gm('Tin Suit'), gm('Iron Suit')]).toEqual([{ body: 11, plugged_in: true }, { body: 13, plugged_in: false, problem: FRAME_ERRORS.ONE }]);
    expect((await s.status()).frame!.id).toBe(tin);
    ok(await s.wear(tin, false));
    expect((await s.status()).frame).toMatchObject({ id: iron, working: true });
    ok(await s.wear(iron, false));
    ok(await s.wear(tin));
    const out = ok(await post(`/api/campaigns/${s.id}/export-character`), 201).body as { id: string };
    expect((await characterManager.get(out.id))!.data).toMatchObject({ death_save: 5, hp: { max: 35 } });
    expect(inventoryService.frames(out.id)[0]).toMatchObject({ name: 'Tin Suit', working: true });
  });
});

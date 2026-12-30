// #495: repairing armor, shields and cyberware through the routes (supertest, per-file DATA_DIR). Synthetic table: the 90eb
// vest is costly (DV10, 6 hours), a premium item DV11, 8 hours. +20 from modifiers always succeeds and -20 always fails, whatever the dice.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { app, db, campaignManager, combatService, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYNTHETIC_CORE, SYN_BODY_ARMOR, SYN_SHIELD, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { AID_ERRORS } from '../../shared/combat/rules.js';
import { REPAIR_ERRORS } from '../../shared/data/itemRepair.js';
import type { RepairView } from '../../shared/data/itemRepair.js';
import { DECK_ERRORS } from '../../shared/netrunning/deck.js';
import { LUCK_ERRORS } from '../../shared/rules/luck.js';

const SKIN = { name: '[EXAMPLE] Under Weave', type: 'borgware', humanity_loss: '7', cost: 100, install: 'hospital', description: 'Subdermal armor with SP7.' };
const MESH = { name: '[EXAMPLE] Marrow Mesh', type: 'borgware', humanity_loss: '7', cost: 100, install: 'clinic', description: 'Increases BODY by 2. This changes the HP and Death Save of the wearer.' };
const EYE = { name: 'Cybereye', type: 'cyberoptics', humanity_loss: '7', cost: 100, install: 'clinic', foundational: true, slots_provided: 3, max_per_character: 2 };
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { cyberware: [...SYNTHETIC_CORE.cyberware, SKIN, MESH, EYE] } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object) => request(app).post(url).send(body);
const plus = (n: number) => ({ modifiers: [1, 2].map((i) => ({ source: 'manual', label: `[EXAMPLE] ${i}`, value: n / 2 })) });
const SURE = plus(20);
const NEVER = plus(-20);

async function played() {
  const lib = await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [] } });
  expect(lib.status, JSON.stringify(lib.body)).toBe(201);
  const id = (await campaignManager.create({ name: '[EXAMPLE] Repair', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, lib.body.data, lib.body.id);
  const character = campaignManager.getCampaignCharacterId(id)!;
  const file = `${getDataDir()}/campaigns/${id}/world-state.json`;
  const own = (category: string, row: { name: string }, data: object = {}, equipped = 1, slot: string | null = null, price: number | null = 100) => {
    const item = randomUUID();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'now', ?, ?)`).run(item, character, `${category}:${row.name.toLowerCase()}`, row.name, category, JSON.stringify({ ...row, ...data }), price, equipped, slot);
    return item;
  };
  return {
    id, character, own,
    world: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    edit: (change: (w: any) => void) => { const w = JSON.parse(fs.readFileSync(file, 'utf8')); change(w); fs.writeFileSync(file, JSON.stringify(w)); },
    stored: () => JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(character) as { data: string }).data),
    vest: (sp = 3) => own('armor', SYN_BODY_ARMOR, { current_sp: sp }, 1, 'body'),
    data: (item: string) => JSON.parse(inventoryService.getInventory(character).find((r) => r.id === item)!.item_data),
    repair: (item: string, body: object = SURE) => post('/api/game/repair', { campaign_id: id, inventory_id: item, ...body }),
    cancel: (item: string) => post('/api/game/repair/cancel', { campaign_id: id, inventory_id: item }),
    pass: (hours: number) => post('/api/game/pass-time', { campaign_id: id, hours }),
    status: async () => (await request(app).get(`/api/game/combat-status/${id}`)).body,
    list: async () => (await request(app).get(`/api/game/combat-status/${id}`)).body.repairs as RepairView[],
  };
}
const failed = (res: { status: number; body: { error?: string } }) => [res.status, res.body.error];

describe('POST /repair', () => {
  it('armor: the check, where its DV comes from, and the item whole again only after the hours', async () => {
    const c = await played();
    const vest = c.vest();
    const rule = { category: 'costly', dv: 10, hours: 6, source: 'cyberpunk-red' };
    expect(await c.list()).toEqual([{ inventory_id: vest, name: SYN_BODY_ARMOR.name, kind: 'armor', skill: 'Basic Tech', state: 'SP 3/7', rule, job: null }]);
    const res = await c.repair(vest);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ inventory_id: vest, skill: 'Basic Tech', rule, success: true, job: { hours: 6, by: 'self' }, check: { stat_name: 'TECH', stat: c.stored().stats.TECH, modifier: 20 } });
    expect(res.body.check.total).toBeGreaterThan(10);
    expect((await c.pass(5)).body.repairs).toEqual([]);
    expect((await c.list())[0].job).toEqual({ hours: 1, by: 'self' });
    expect((await c.status()).armor.body_sp).toEqual({ current: 3, max: 7 });
    expect((await c.pass(1)).body.repairs).toEqual([{ name: SYN_BODY_ARMOR.name, success: true }]);
    expect((await c.status()).armor.body_sp).toEqual({ current: 7, max: 7 });
    expect(await c.list()).toEqual([]);
    expect(c.data(vest)).not.toHaveProperty('repair_job');
  });

  it('a shield (Basic Tech) and destroyed cyberware, cyberware armor too (Cybertech)', async () => {
    const c = await played();
    const rows: [string, string, string][] = [
      [c.own('armor', SYN_SHIELD, { current_hp: 0 }, 1, 'shield', 110), 'Basic Tech', 'HP 0/10'],
      [c.own('cyberware', EYE, { destroyed: true }, 1, 'left'), 'Cybertech', 'destroyed'],
      [c.own('cyberware', SKIN, { current_sp: 2, destroyed: true }), 'Cybertech', 'destroyed'],
    ];
    for (const [item, skill, state] of rows) {
      expect((await c.list()).find((r) => r.inventory_id === item)).toMatchObject({ skill, state });
      expect((await c.repair(item, { ...SURE, skill })).body.success).toBe(true);
      await c.pass(8);
      expect((await c.list()).some((r) => r.inventory_id === item)).toBe(false);
    }
    expect((await c.status()).shields[0]).toMatchObject({ current: 10, max: 10 });
  });

  it('a failure costs half the time and leaves the damage', async () => {
    const c = await played();
    const vest = c.vest();
    expect((await c.repair(vest, NEVER)).body).toMatchObject({ success: false, job: { hours: 3, by: 'self', failed: true } });
    expect((await c.pass(3)).body.repairs).toEqual([{ name: SYN_BODY_ARMOR.name, success: false }]);
    expect(c.data(vest)).toMatchObject({ current_sp: 3 });
    expect((await c.repair(vest)).status).toBe(200); // starts over
  });

  it('a medical-grade part is repaired at its own price, not the catalog one', async () => {
    const c = await played();
    c.own('cyberware', EYE, { destroyed: true, medical_grade: true }, 1, 'left', 50);
    expect((await c.list())[0].rule).toMatchObject({ category: 'costly', dv: 10 });
  });

  it('refusals: other skill, not damaged, unknown item, no price, under way, busy; none of them leaves a trace', async () => {
    const c = await played();
    const vest = c.vest();
    const whole = c.own('armor', SYN_BODY_ARMOR, {}, 0);
    const odd = c.own('armor', { name: '[EXAMPLE] Nameless' }, { sp: 5, current_sp: 1, covers: ['body'] }, 0, null, null);
    expect(failed(await c.repair(vest, { ...SURE, skill: 'Cybertech' }))).toEqual([400, REPAIR_ERRORS.WRONG_SKILL]);
    expect(failed(await c.repair(vest, { ...SURE, skill: 'Handgun' }))).toEqual([400, REPAIR_ERRORS.WRONG_SKILL]);
    expect(failed(await c.repair(whole))).toEqual([409, REPAIR_ERRORS.NOT_DAMAGED]);
    expect(failed(await c.repair(odd))).toEqual([409, REPAIR_ERRORS.NO_PRICE]);
    expect((await c.repair(randomUUID())).status).toBe(404);
    expect((await (await played()).repair(vest)).status).toBe(404); // somebody else's
    expect(c.data(vest)).not.toHaveProperty('repair_job');
    expect((await c.repair(vest)).status).toBe(200);
    expect(failed(await c.repair(vest))).toEqual([409, REPAIR_ERRORS.UNDER_WAY]);
    const eye = c.own('cyberware', EYE, { destroyed: true }, 1, 'left');
    expect(failed(await c.repair(eye))).toEqual([409, REPAIR_ERRORS.BUSY]);
    expect((await c.repair(eye, { ...SURE, treater_id: helperNpc(db, c.id), actor_tech: 6, skill_level: 4 })).status).toBe(200); // somebody else can work meanwhile
    expect((await c.pass(8)).body.repairs).toHaveLength(2);
  });

  it('no table in the catalog is a fixed 409, and the list says so', async () => {
    const c = await played();
    const vest = c.vest();
    const table = vi.spyOn(gameDataService, 'getItemRepair').mockReturnValue([]);
    try {
      expect(failed(await c.repair(vest))).toEqual([409, REPAIR_ERRORS.NO_TABLE]);
      expect((await c.list())[0]).toMatchObject({ rule: null, problem: REPAIR_ERRORS.NO_TABLE });
    } finally { table.mockRestore(); }
  });

  it('two starts at the same time: one repair', async () => {
    const c = await played();
    const vest = c.vest();
    expect((await Promise.all([c.repair(vest), c.repair(vest)])).map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('the old free repairs and the amount are gone', async () => {
    const c = await played();
    const vest = c.vest();
    for (const url of ['repair-armor', 'repair-shield']) expect((await post(`/api/game/${url}`, { campaign_id: c.id, inventory_id: vest, location: 'body', amount: 2 })).status).toBe(404);
    expect((await c.repair(vest, { ...NEVER, amount: 50, dv: 1, hours: 1, success: true })).body).toMatchObject({ success: false, rule: { dv: 10, hours: 6 } });
    expect(c.data(vest).current_sp).toBe(3);
  });
});

describe('who repairs', () => {
  it("the character's own wounds and Luck count; a helper brings their own numbers", async () => {
    const c = await played();
    const vest = c.vest();
    c.edit((w) => { w.character.hp.current = 1; });
    const mine = await c.repair(vest, { luck_spent: 3 });
    expect(mine.body.check.applied_modifiers.map((t: { source: string; value: number }) => [t.source, t.value])).toEqual([['wound', -2], ['luck', 3]]);
    expect(c.stored().current_luck).toBe(3);
    expect(c.world().character.current_luck).toBe(3);
    expect(failed(await c.repair(vest, { luck_spent: 1 }))).toEqual([409, REPAIR_ERRORS.UNDER_WAY]);
    expect(c.stored().current_luck).toBe(3); // a refused one costs nothing
    const id = helperNpc(db, c.id, { name: '[EXAMPLE] Fix', role: 'Tech', stats: { TECH: 7 }, skills: { 'Basic Tech': 5 } });
    const theirs = await c.repair(c.vest(), { treater_id: id, actor_tech: 20, skill_level: 10 }); // what is stored wins
    expect(theirs.body).toMatchObject({ job: { by: 'other', helper: { id, name: '[EXAMPLE] Fix' } }, check: { stat: 7, skill: 5, modifier: 0 } });
    expect(combatService.repairsForGM(c.id).map((r) => r.by).sort()).toEqual(['[EXAMPLE] Fix', 'the character']);
  });

  it('a helper is an NPC of this campaign, works on one thing at a time, and is asked only for what nobody entered', async () => {
    const [c, other] = [await played(), await played()];
    const vest = c.vest();
    const bare = helperNpc(db, c.id, { stats: { TECH: 5 } });
    expect((await c.repair(vest, { treater_id: helperNpc(db, other.id), actor_tech: 5 })).status).toBe(404);
    expect((await c.repair(vest, { treater_id: 'x' })).status).toBe(400);
    expect(failed(await c.repair(vest, { treater_id: helperNpc(db, c.id) }))).toEqual([400, AID_ERRORS.THEIR_TECH]);
    expect(c.data(vest)).not.toHaveProperty('repair_job');
    expect((await c.repair(vest, { ...SURE, treater_id: bare })).body.check).toMatchObject({ stat: 5, skill: 0, modifier: 20 });
    const second = c.vest();
    expect(failed(await c.repair(second, { treater_id: bare }))).toEqual([409, REPAIR_ERRORS.HELPER_BUSY]);
    expect((await c.repair(second, { ...SURE, treater_id: helperNpc(db, c.id), actor_tech: 5 })).status).toBe(200);
    db.getDatabase().prepare('DELETE FROM npcs WHERE id = ?').run(bare); // the work goes on
    expect((await c.pass(8)).body.repairs).toHaveLength(2);
  });

  it('cyberware armor is never repaired by a check: a day of rest brings it back; work from before goes on', async () => {
    const c = await played();
    const skin = c.own('cyberware', SKIN, { current_sp: 5 });
    const loose = c.own('cyberware', SKIN, { current_sp: 2 }, 0);
    for (const item of [skin, loose]) for (const who of [{}, { treater_id: helperNpc(db, c.id), actor_tech: 8 }]) expect(failed(await c.repair(item, { ...SURE, ...who }))).toEqual([409, REPAIR_ERRORS.REPAIRS_ITSELF]);
    expect((await c.list())[0]).toMatchObject({ rule: null, problem: REPAIR_ERRORS.REPAIRS_ITSELF });
    expect((await post('/api/game/rest', { campaign_id: c.id, pushed: false })).status).toBe(200);
    expect([c.data(skin).current_sp, c.data(loose).current_sp]).toEqual([6, 2]);
    const begun = c.own('cyberware', SKIN, { current_sp: 0, repair_job: { hours: 5, by: 'other' } }, 0);
    expect((await c.pass(5)).body.repairs).toEqual([{ name: SKIN.name, success: true }]);
    expect(c.data(begun)).not.toHaveProperty('current_sp');
  });

  it.each([[{ actor_tech: 5 }], [{ skill_level: 5 }], [{ actor_tech: 5, skill_level: 5 }], [{ who: true, actor_tech: 0 }], [{ who: true, actor_tech: 5, skill_level: 11 }], [{ who: true, actor_tech: '5' }]])('helper numbers %j are refused', async ({ who, ...body }: { who?: boolean; actor_tech?: unknown; skill_level?: unknown }) => {
    const c = await played();
    expect(failed(await c.repair(c.vest(), { ...body, ...(who ? { treater_id: helperNpc(db, c.id) } : {}) }))).toEqual([400, REPAIR_ERRORS.HELPER]);
  });

  it('no Luck on a helper, and no more than is left', async () => {
    const c = await played();
    const vest = c.vest();
    expect(failed(await c.repair(vest, { treater_id: helperNpc(db, c.id), actor_tech: 5, luck_spent: 1 }))).toEqual([400, REPAIR_ERRORS.HELPER_LUCK]);
    expect(failed(await c.repair(vest, { luck_spent: 7 }))).toEqual([400, LUCK_ERRORS.TOO_MUCH]);
    expect(c.data(vest)).not.toHaveProperty('repair_job');
  });
});

describe('time', () => {
  it('stopping loses the hours', async () => {
    const c = await played();
    const vest = c.vest();
    expect(failed(await c.cancel(vest))).toEqual([409, REPAIR_ERRORS.NO_JOB]);
    await c.repair(vest);
    await c.pass(4);
    expect((await c.cancel(vest)).body.job).toBeNull();
    expect((await c.pass(24)).body.repairs).toEqual([]);
    expect((await c.repair(vest)).body.job.hours).toBe(6);
  });

  it('a failed repair cannot be stopped: its hours have to pass', async () => {
    const c = await played();
    const vest = c.vest();
    await c.repair(vest, NEVER);
    expect(failed(await c.cancel(vest))).toEqual([409, REPAIR_ERRORS.FAILED]);
    expect(failed(await c.repair(vest))).toEqual([409, REPAIR_ERRORS.UNDER_WAY]);
    await c.pass(3);
    expect((await c.repair(vest)).status).toBe(200);
  });

  it('cyberware destroyed during its repair needs a new check; a failed one still owes its hours', async () => {
    const c = await played();
    const destroy = (item: string) => post(`/api/inventory/${c.character}/cyberware/${item}/destroy`, {});
    const skin = c.own('cyberware', SKIN, { current_sp: 2, repair_job: { hours: 6, by: 'self' } }); // begun before #536
    expect((await destroy(skin)).status).toBe(200);
    expect(c.data(skin)).not.toHaveProperty('repair_job');
    expect((await c.pass(24)).body.repairs).toEqual([]);
    expect(c.data(skin).destroyed).toBe(true);
    const mesh = c.own('cyberware', SKIN, { current_sp: 0, repair_job: { hours: 3, by: 'self', failed: true } });
    await destroy(mesh);
    expect(c.data(mesh).repair_job.failed).toBe(true);
  });

  it('cyberware armor that a rest makes whole keeps no repair open', async () => {
    const c = await played();
    const skin = c.own('cyberware', SKIN, { current_sp: 6, repair_job: { hours: 100, by: 'self' } });
    expect((await post('/api/game/rest', { campaign_id: c.id, pushed: false })).status).toBe(200);
    expect(c.data(skin).current_sp).toBe(7);
    expect(c.data(skin)).not.toHaveProperty('repair_job');
  });

  it('selling the item ends its repair', async () => {
    const c = await played();
    const vest = c.vest();
    await c.repair(vest);
    expect((await post(`/api/inventory/${c.character}/sell`, { route: 'discard', inventoryId: vest })).status).toBeLessThan(300);
    expect((await c.pass(24)).body.repairs).toEqual([]);
    const eye = c.own('cyberware', EYE, { destroyed: true }, 1, 'left');
    expect((await c.repair(eye)).status).toBe(200); // free for the next one
  });

  it('a rest is a day of work; it heals nothing on its own item before', async () => {
    const c = await played();
    const vest = c.vest();
    await c.repair(vest);
    const rest = await post('/api/game/rest', { campaign_id: c.id, pushed: true });
    expect(rest.body.repairs).toEqual([{ name: SYN_BODY_ARMOR.name, success: true }]);
    expect(c.data(vest)).not.toHaveProperty('current_sp');
  });

  it('a Quick Fix ends with the day, whichever way it passes', async () => {
    const c = await played();
    const fixed = () => c.world().character.critical_injuries[0].quick_fixed === true;
    c.edit((w) => { w.character.critical_injuries = [{ name: '[EXAMPLE] Sprain', body_part: 'body', effect: 'x', treated: false, quick_fixed: true }]; });
    expect((await c.pass(23)).body.reverted).toEqual([]);
    expect(fixed()).toBe(true);
    expect((await c.pass(24)).body.reverted).toEqual([{ name: '[EXAMPLE] Sprain', body_part: 'body' }]);
    expect(fixed()).toBe(false);
  });

  it('no repair starts and no hour passes in a fight or a run', async () => {
    const c = await played();
    const vest = c.vest();
    await post('/api/game/encounter', { campaign_id: c.id });
    expect(failed(await c.repair(vest))).toEqual([409, DECK_ERRORS.TIME_IN_COMBAT]);
    await post(`/api/game/encounter/${c.id}/end`, {});
    c.edit((w) => { w.netrun_state = { active: true, architecture_id: 'x', floors: [], programs: [], current_floor: 0 }; });
    expect(failed(await c.repair(vest))).toEqual([409, DECK_ERRORS.TIME_IN_RUN]);
    expect(c.data(vest)).not.toHaveProperty('repair_job');
  });

  it('a repaired BODY implant moves the Death Save on the row and in the world state', async () => {
    const c = await played();
    const mesh = c.own('cyberware', MESH);
    expect((await post(`/api/inventory/${c.character}/cyberware/${mesh}/destroy`, {})).status).toBe(200);
    const before = c.stored().death_save;
    await c.repair(mesh);
    await c.pass(8);
    expect(c.stored().death_save).toBe(before + 2);
    expect(c.world().character.death_save).toBe(before + 2);
  });
});

describe('the work on the item', () => {
  it('goes when the part is replaced with medical-grade, or the character is copied', async () => {
    const c = await played();
    const eye = c.own('cyberware', EYE, { destroyed: true }, 1, 'left');
    inventoryService.adjustBalance(c.character, 100, 'test funds');
    await c.repair(eye);
    const copy = (await post('/api/characters', { data: { name: '[EXAMPLE] Copy', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] } })).body.id;
    db.getDatabase().transaction(() => inventoryService.cloneInventory(c.character, copy))();
    const copied = inventoryService.getInventory(copy).find((r) => r.item_name === EYE.name)!;
    expect(JSON.parse(copied.item_data)).toMatchObject({ destroyed: true });
    expect(JSON.parse(copied.item_data)).not.toHaveProperty('repair_job');
    expect((await post(`/api/inventory/${c.character}/cyberware/${eye}/medical-grade`, {})).status).toBe(200);
    expect(c.data(eye)).not.toHaveProperty('repair_job');
  });

  it('the GM sees the open work, without ids', async () => {
    const c = await played();
    c.own('armor', SYN_SHIELD, { current_hp: 1 }, 0, null, 110);
    expect(combatService.repairsForGM(c.id)).toEqual([]);
    await c.repair(c.vest(), NEVER);
    expect(combatService.repairsForGM(c.id)).toEqual([{ item: SYN_BODY_ARMOR.name, skill: 'Basic Tech', hours_left: 3, by: 'the character', failed: true }]);
  });

  it('malformed ids are refused', async () => {
    const c = await played();
    for (const bad of [undefined, 'x', 5]) for (const url of ['repair', 'repair/cancel']) expect((await post(`/api/game/${url}`, { campaign_id: c.id, inventory_id: bad })).status).toBe(400);
  });
});

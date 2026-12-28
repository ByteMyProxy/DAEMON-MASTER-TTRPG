// #555: cyberware an EMP shorted out, through the real app and SQLite (Core PDF p.345, p.348, FAQ p.6). Invented [EXAMPLE]
// rows and numbers.
import { describe, it, expect, beforeAll } from 'vitest';
import { makeOlder } from '../services/campaign/__fixtures__/olderSnapshot.js';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, db, gameDataService, inventoryService, sessionManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { SHORTED_ERRORS } from '../../shared/data/cyberwareCondition.js';
import { ROUNDS_PER_MINUTE } from '../../shared/combat/rules.js';
import type { WorldState } from '../../shared/types/session.js';

const FRAME = '[EXAMPLE] Frame Nine';
const MESH = '[EXAMPLE] Marrow Mesh';
const PLATE = '[EXAMPLE] Skin Plate';
const EYE = 'Cybereye';
const LAMP = '[EXAMPLE] Lamp';
const ARM = 'Cyberarm';
const WEAVE = '[EXAMPLE] Hardened Weave';
const REACHES = 'This changes the HP and Death Save of the wearer.';
const cw = (name: string, description: string, more: object = {}) =>
  ({ name, type: 'borgware', humanity_loss: '0', cost: 100, install: 'clinic', description: `[EXAMPLE] ${description}`, ...more });

beforeAll(() => {
  const dir = path.join(getDataDir(), 'expansions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cyberpunk-red.json'), JSON.stringify({ cyberware: [
    cw(FRAME, `Increases BODY to 12. ${REACHES}`),
    cw(MESH, `Increases BODY by 2. ${REACHES} Multiple installations stack. Cannot raise BODY above 10.`, { type: 'internal' }),
    cw(PLATE, 'Armor plates under the skin, SP9 in the body and head.', { type: 'external', sp: 9 }),
    cw(EYE, 'An eye.', { type: 'cyberoptics', foundational: true, slots_provided: 3 }),
    cw(LAMP, 'Glows.', { type: 'cyberoptics', requires: EYE, slot_cost: 1 }),
    cw(ARM, 'An arm.', { type: 'cyberlimbs', foundational: true, slots_provided: 4, limb_type: 'arm' }),
    cw(WEAVE, 'Cyberlimb and installed options cannot be made inoperable by EMP bursts.', { type: 'cyberlimbs', requires: ARM, limb_type: 'both' }),
  ] }));
  gameDataService.reloadGameData();
});

const raw = () => db.getDatabase();
const file = (id: string) => {
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  return path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
};
const world = (id: string) => JSON.parse(fs.readFileSync(file(id), 'utf8')) as WorldState;

/** A campaign whose character (BODY 6, WILL 5: 40 HP, Death Save 6) has these pieces installed. */
async function scene(...names: string[]) {
  const id = (await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Pulse', tone: 'gritty' })).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [], death_save: 6, critical_injuries: [],
  } as never);
  const c = (raw().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(id) as { id: string }).id;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const post = (item: string, what: string, body: object = {}, who = c) => request(app).post(`/api/inventory/${who}/cyberware/${item}/${what}`).send(body);
  const buy = (name: string) => inventoryService.checkout(c, [{ itemKey: `cyberware:${name.toLowerCase()}`, quantity: 1 }], 'street').items[0].id;
  const items: string[] = [];
  for (const name of names) {
    const item = buy(name);
    const res = await post(item, 'install', [EYE, LAMP, ARM, WEAVE].includes(name) ? { side: 'left' } : {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    items.push(item);
  }
  const emp = async (item: string, on = true) => {
    const res = await post(item, 'shorted', { on });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  return { id, c, items, post, buy, emp };
}
const status = async (id: string) => (await request(app).get(`/api/game/combat-status/${id}`)).body;
/** What BODY does now: on the rows' side (`characters.data`), in the world-state, and as shown. */
const vitals = async (s: { id: string; c: string }) => {
  const row = JSON.parse((raw().prepare('SELECT data FROM characters WHERE id = ?').get(s.c) as { data: string }).data) as { hp: { max: number }; death_save: number };
  const w = world(s.id).character!;
  expect([w.hp!.max, w.death_save]).toEqual([row.hp.max, row.death_save]); // the two never disagree
  return { max: row.hp.max, save: row.death_save, body: (await status(s.id)).effective_stats.BODY };
};
const flag = (item: string) => (JSON.parse((raw().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(item) as { item_data: string }).item_data) as { shorted?: object }).shorted;

const startFight = async (id: string) => {
  await request(app).post('/api/game/encounter').send({ campaign_id: id });
  await request(app).post(`/api/game/encounter/${id}/combatants`).send({ name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6 }, hp_max: 30 });
};
const rollInitiative = (id: string) => request(app).post(`/api/game/encounter/${id}/initiative`).send({});
const nextTurn = async (id: string) => {
  const { encounter } = (await request(app).get(`/api/game/encounter/${id}`)).body;
  const res = await request(app).post(`/api/game/encounter/${id}/next-turn`).send({ expected_active_id: encounter.active_combatant_id, expected_version: encounter.turn_version });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
/** Both act once, so the next Round begins; `round` first moves the fight to that Round. */
const nextRound = async (id: string, round?: number) => {
  if (round !== undefined) raw().prepare("UPDATE encounters SET round = ? WHERE campaign_id = ? AND status = 'active'").run(round, id);
  await nextTurn(id);
  await nextTurn(id);
};
const pass = (id: string, hours = 1) => request(app).post('/api/game/pass-time').send({ campaign_id: id, hours });
const rest = (id: string) => request(app).post('/api/game/rest').send({ campaign_id: id });

const WHOLE = { max: 55, save: 12, body: 12 };
const WITHOUT = { max: 55, save: 6, body: 6 };

describe('a frame that is shorted out (FAQ p.6)', () => {
  it('BODY and the Death Save drop, the HP stay; it comes back when the GM says so', async () => {
    const s = await scene(FRAME);
    expect(await vitals(s)).toEqual(WHOLE);
    await s.emp(s.items[0]);
    expect(await vitals(s)).toEqual(WITHOUT);
    expect((await status(s.id)).shorted).toEqual([{ id: s.items[0], name: FRAME }]);
    await s.emp(s.items[0], false);
    expect(await vitals(s)).toEqual(WHOLE);
    expect((await status(s.id)).shorted).toEqual([]);
    expect(flag(s.items[0])).toBeUndefined();
  });

  it('two grafts each count by themselves', async () => {
    const s = await scene(MESH, MESH);
    expect(await vitals(s)).toMatchObject({ save: 10, body: 10 });
    await s.emp(s.items[0]);
    expect(await vitals(s)).toMatchObject({ save: 8, body: 8 });
  });

  it('in a fight it is out for 20 Rounds, counted from this one', async () => {
    const s = await scene(FRAME);
    await startFight(s.id);
    await rollInitiative(s.id);
    await nextRound(s.id, 3);
    await s.emp(s.items[0]);
    expect((await status(s.id)).shorted).toEqual([{ id: s.items[0], name: FRAME, last_round: 3 + ROUNDS_PER_MINUTE }]);
    await nextRound(s.id, 3 + ROUNDS_PER_MINUTE - 1);
    expect(await vitals(s)).toEqual(WITHOUT); // its last Round
    await nextRound(s.id);
    expect(await vitals(s)).toEqual(WHOLE);
    expect(flag(s.items[0])).toBeUndefined();
  });

  it('shorted out before Initiative: its Rounds count from Round 1', async () => {
    const s = await scene(FRAME);
    await s.emp(s.items[0]);
    await startFight(s.id);
    expect(flag(s.items[0])).toEqual({ until: { encounter: expect.any(String) } });
    await rollInitiative(s.id);
    expect((await status(s.id)).shorted).toEqual([{ id: s.items[0], name: FRAME, last_round: ROUNDS_PER_MINUTE }]);
  });

  it.each([true, false])('the end of the fight ends it (Initiative rolled: %s)', async (rolled) => {
    const s = await scene(FRAME);
    await startFight(s.id);
    if (rolled) await rollInitiative(s.id);
    await s.emp(s.items[0]);
    expect((await request(app).post(`/api/game/encounter/${s.id}/end`).send({})).status).toBe(200);
    expect(await vitals(s)).toEqual(WHOLE);
  });

  it('one from before the fight ends with it too, Initiative or not', async () => {
    const s = await scene(FRAME);
    await s.emp(s.items[0]);
    await startFight(s.id);
    expect((await request(app).post(`/api/game/encounter/${s.id}/end`).send({})).status).toBe(200);
    expect(await vitals(s)).toEqual(WHOLE);
  });

  it('an hour ends it, also for a piece that was taken out', async () => {
    const s = await scene(FRAME, PLATE);
    await s.emp(s.items[0]);
    await s.emp(s.items[1]);
    expect((await s.post(s.items[1], 'uninstall')).status).toBe(200);
    expect(flag(s.items[1])).toEqual({});
    expect((await pass(s.id)).status).toBe(200);
    expect(await vitals(s)).toEqual(WHOLE);
    expect(flag(s.items[1])).toBeUndefined();
  });

  it('a rest heals at the BODY without the outage; a refused rest changes nothing', async () => {
    const s = await scene(FRAME);
    const w = world(s.id);
    w.character!.hp = { ...w.character!.hp!, current: 20 };
    w.character!.stabilized = true;
    fs.writeFileSync(file(s.id), JSON.stringify(w));
    await s.emp(s.items[0]);
    await startFight(s.id);
    expect((await rest(s.id)).status).toBe(409);
    expect(flag(s.items[0])).toEqual({ until: { encounter: expect.any(String) } });
    expect((await request(app).post(`/api/game/encounter/${s.id}/end`).send({})).status).toBe(200);
    expect((await rest(s.id)).body).toMatchObject({ healed: 12, hp_after: 32 });
    expect(await vitals(s)).toEqual(WHOLE);
  });

  it('a rest refused after it was settled leaves the outage (one transaction)', async () => {
    const s = await scene(PLATE);
    const w = world(s.id);
    w.character!.hp = { ...w.character!.hp!, current: 20 };
    w.character!.stabilized = true;
    delete (w.character!.stats as Partial<Record<string, number>>).BODY;
    fs.writeFileSync(file(s.id), JSON.stringify(w));
    await s.emp(s.items[0]);
    expect((await rest(s.id)).status).toBe(409);
    expect(flag(s.items[0])).toEqual({});
  });
});


describe('what else stops', () => {
  it('cyberware armor gives no SP and is not worn down, and has its SP again after', async () => {
    const s = await scene(PLATE);
    expect((await status(s.id)).armor.body_sp).toMatchObject({ current: 9 });
    await s.emp(s.items[0]);
    expect((await status(s.id)).armor.body_sp).toMatchObject({ current: 0 });
    const hit = await request(app).post('/api/game/damage').send({ campaign_id: s.id, amount: 5, location: 'body' });
    expect(hit.status, JSON.stringify(hit.body)).toBe(200);
    await s.emp(s.items[0], false);
    expect((await status(s.id)).armor.body_sp).toMatchObject({ current: 9 });
  });

  it('damaged armor stays in the repair list while it is out', async () => {
    const s = await scene(PLATE);
    await request(app).post('/api/game/damage').send({ campaign_id: s.id, amount: 12, location: 'body' });
    await s.emp(s.items[0]);
    expect((await status(s.id)).repairs).toHaveLength(1);
  });

  it('destroying a piece ends its outage: only a repair brings it back', async () => {
    const s = await scene(FRAME);
    await s.emp(s.items[0]);
    expect((await s.post(s.items[0], 'destroy')).status).toBe(200);
    expect(flag(s.items[0])).toBeUndefined();
    expect(await vitals(s)).toEqual(WITHOUT);
  });
});

describe('copies and snapshots', () => {
  it('the copy in the Library has its full Death Save and nothing out', async () => {
    const s = await scene(FRAME);
    await s.emp(s.items[0]);
    const res = await request(app).post(`/api/campaigns/${s.id}/export-character`).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const copy = res.body.id as string;
    const row = raw().prepare('SELECT data FROM characters WHERE id = ?').get(copy) as { data: string };
    expect((JSON.parse(row.data) as { death_save: number }).death_save).toBe(12);
    expect(raw().prepare("SELECT COUNT(*) AS n FROM character_inventory WHERE character_id = ? AND item_data LIKE '%shorted%'").get(copy)).toEqual({ n: 0 });
    expect(flag(s.items[0])).toEqual({}); // the character in play is unchanged
  });

  it('a snapshot taken in a fight brings back the outage with the fight; an older one a working piece once it has ended', async () => {
    const s = await scene(FRAME);
    await startFight(s.id);
    await rollInitiative(s.id);
    await s.emp(s.items[0]);
    const snap = await sessionManager.saveSnapshot(s.id, '[EXAMPLE] pulse');
    const restore = async () => expect((await request(app).post(`/api/sessions/snapshots/${s.id}/${snap.id}/restore`).send({})).status).toBe(200);
    await s.emp(s.items[0], false);
    await restore();
    expect(await vitals(s)).toEqual(WITHOUT);
    const end = () => request(app).post(`/api/game/encounter/${s.id}/end`).send({});
    await end();
    expect(await vitals(s)).toEqual(WHOLE);
    await restore();
    expect(await vitals(s)).toEqual(WITHOUT);
    await end();
    makeOlder(getDataDir(), snap.data_path);
    await restore();
    expect(await vitals(s)).toEqual(WHOLE);
  });
});

describe('refusals', () => {
  const refused = async (res: request.Test, text: string) => { const r = await res; expect([r.status, r.body.error]).toEqual([400, text]); };
  it('only a working part of the body in a campaign; ending it is never refused', async () => {
    const s = await scene(EYE);
    const loose = s.buy(FRAME);
    await refused(s.post(loose, 'shorted', { on: true }), SHORTED_ERRORS.NOT_INSTALLED);
    expect((await s.post(loose, 'shorted', { on: false })).status).toBe(200);
    await s.post(s.items[0], 'destroy');
    await refused(s.post(s.items[0], 'shorted', { on: true }), SHORTED_ERRORS.DESTROYED);
    await s.post(s.items[0], 'medical-grade');
    await refused(s.post(s.items[0], 'shorted', { on: true }), SHORTED_ERRORS.MEDICAL_GRADE);
    const library = '11111111-1111-4111-8111-111111111111';
    await refused(s.post(s.items[0], 'shorted', { on: true }, library), SHORTED_ERRORS.NEEDS_CAMPAIGN);
  });
  it.each([{}, { on: 1 }, { on: true, until: { encounter: 'x', round: 9 } }])('body %j', async (body) => {
    const s = await scene(FRAME);
    expect((await s.post(s.items[0], 'shorted', body)).status).toBe(400);
    expect(flag(s.items[0])).toBeUndefined();
  });
  it('another character\'s piece is not found', async () => {
    const [a, b] = [await scene(FRAME), await scene(FRAME)];
    expect((await a.post(b.items[0], 'shorted', { on: true })).status).toBe(404);
    expect(flag(b.items[0])).toBeUndefined();
  });
});

it('a shielded limb cannot be shorted out, and an outage it had is ignored but still ends (#559)', async () => {
  const s = await scene(ARM, WEAVE, EYE);
  const [arm, weave, eye] = s.items;
  for (const item of [arm, weave]) {
    const res = await s.post(item, 'shorted', { on: true });
    expect([res.status, res.body]).toEqual([400, { error: SHORTED_ERRORS.SHIELDED }]);
    expect(flag(item)).toBeUndefined();
  }
  await s.emp(eye);
  raw().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.shorted', json('{}')) WHERE id = ?").run(arm);
  expect((await status(s.id)).shorted.map((x: { name: string }) => x.name)).toEqual([EYE]);
  await s.emp(weave, false); // ending is never refused
  expect((await pass(s.id)).status).toBe(200);
  expect([flag(arm), flag(eye)]).toEqual([undefined, undefined]);
});

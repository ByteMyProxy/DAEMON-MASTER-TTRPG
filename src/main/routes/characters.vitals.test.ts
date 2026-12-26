// #487: maximum HP, Death Save and the sheet areas through the routes (supertest, per-file DATA_DIR). Invented rows.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, combatService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ITEM_REPAIR, SYN_MEDICAL } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { SHEET_ERRORS } from '../../shared/data/sheetNotes.js';
import { postInstallAverage } from '../services/inventory/__fixtures__/installAverage.js';

const REACHES = 'This changes the HP and Death Save of the wearer.';
const MESH = '[EXAMPLE] Marrow Mesh';
const CW = { type: 'borgware', cost: 100, install: 'clinic', humanity_loss: '7 (2d6)', availability: 'premium' };
const CYBERWARE = [
  { ...CW, name: MESH, description: `Increases BODY by 2. ${REACHES} Cannot raise BODY above 10.` },
  { ...CW, name: '[EXAMPLE] Frame Nine', description: `Increases BODY to 12. ${REACHES}`, requires: 'BODY 8' },
];
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
// BODY 6 and WILL 6 -> 40 HP; BODY 8 -> 45; BODY 12 -> 55.
const base = { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ BODY: 6, WILL: 6, EMP: 6 }), cyberware: [], gear: [], weapons: [] };

beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ cyberware: CYBERWARE, 'item-repair': SYN_ITEM_REPAIR, 'medical-services': SYN_MEDICAL }));
  gameDataService.reloadGameData();
});
afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
});

const create = (over: object = {}) => request(app).post('/api/characters').send({ data: { ...base, ...over } });
const put = (id: string, data: object) => request(app).put(`/api/characters/${id}`).send({ data });
const patch = (id: string, body: unknown) => request(app).patch(`/api/characters/${id}/sheet`).send(body as object);
const made = async (over: object = {}) => {
  const res = await create(over);
  expect(res.status).toBe(201);
  return res.body as { id: string; data: Record<string, never> & { hp: unknown } };
};
const stored = (id: string) => JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data);
const world = (campaignId: string) =>
  JSON.parse(fs.readFileSync(`${getDataDir()}/campaigns/${campaignId}/world-state.json`, 'utf8')).character;
const buy = async (id: string, name: string): Promise<string> => {
  const res = await request(app).post(`/api/inventory/${id}/checkout`)
    .send({ items: [{ itemKey: `cyberware:${name.toLowerCase()}`, quantity: 1 }], source: 'street' });
  expect(res.status).toBe(201);
  return res.body.items[0].id as string;
};
const act = async (id: string, item: string, what: string, body: object = {}) => {
  const url = `/api/inventory/${id}/cyberware/${item}/${what}`;
  const res = what === 'install' ? await postInstallAverage(app, db.getDatabase(), url, body) : await request(app).post(url).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const inCampaign = async (over: object = {}) => {
  const lib = await made(over);
  const campaign = await campaignManager.create({ name: 'Vitals', tone: 'gritty' });
  await campaignManager.assignCharacter(campaign.id, lib.data as never, lib.id);
  const row = db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaign.id) as { id: string };
  return { campaignId: campaign.id, id: row.id };
};

describe('create', () => {
  it('derives maximum HP and Death Save', async () => {
    const c = await made();
    expect(c.data.hp).toEqual({ current: 40, max: 40 });
    expect(stored(c.id)).toMatchObject({ hp: { current: 40, max: 40 }, death_save: 6 });
  });
  it('accepts the right maximum, refuses another and writes nothing', async () => {
    expect((await create({ hp: { current: 1, max: 40 } })).body.data.hp).toEqual({ current: 40, max: 40 });
    const count = () => (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM characters').get() as { n: number }).n;
    const before = count();
    const res = await create({ hp: { current: 60, max: 60 } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(SHEET_ERRORS.HP_MAX);
    expect(count()).toBe(before);
  });
  it('stores the sheet areas cleaned', async () => {
    const c = await made({ housing: ' [EXAMPLE]\u202e Cube ', addictions: ['\u202e', '[EXAMPLE] Smoke'] });
    expect(stored(c.id)).toMatchObject({ housing: '[EXAMPLE] Cube', addictions: ['[EXAMPLE] Smoke'] });
  });
  it('ignores a client override', async () => {
    const c = await made({ hp_max_override: 90 });
    expect(stored(c.id).hp.max).toBe(40);
    expect(stored(c.id)).not.toHaveProperty('hp_max_override');
  });
  it('counts a BODY implant bought at creation', async () => {
    const c = await made({ cyberware: [{ name: MESH, type: 'borgware', humanity_cost: 7, active: true }] });
    expect(stored(c.id)).toMatchObject({ hp: { current: 45, max: 45 }, death_save: 8, stats: { BODY: 6 } });
  });
});

describe('PUT', () => {
  it('re-derives when BODY changes and keeps the damage taken', async () => {
    const c = await made();
    const hurt = await put(c.id, { ...c.data, hp: { current: 30, max: 40 } });
    expect(hurt.body.data.hp).toEqual({ current: 30, max: 40 });
    const { hp: _hp, death_save: _ds, ...rest } = stored(c.id);
    const res = await put(c.id, { ...rest, stats: { ...rest.stats, BODY: 8 } });
    expect(res.body.data).toMatchObject({ hp: { current: 35, max: 45 }, death_save: 8 });
  });
  it('refuses a tampered maximum', async () => {
    const c = await made();
    const res = await put(c.id, { ...c.data, hp: { current: 99, max: 99 } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(SHEET_ERRORS.HP_MAX);
    expect(stored(c.id).hp).toEqual({ current: 40, max: 40 });
  });
  it.each([
    ['no STATs', undefined], ['BODY 0', { ...base.stats, BODY: 0 }], ['a broken WILL', { ...base.stats, WILL: 6.5 }],
  ])('keeps the stored values when none can be derived: %s', async (_label, stats) => {
    const c = await made();
    const bad = await put(c.id, { ...base, stats, hp: { current: 110, max: 110 }, death_save: 20 });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe(SHEET_ERRORS.HP_MAX);
    expect((await put(c.id, { ...base, stats, death_save: 20 })).status).toBe(200);
    expect(stored(c.id)).toMatchObject({ hp: { current: 40, max: 40 }, death_save: 6 });
  });
  it('current HP never ends above a kept maximum', async () => {
    const c = await made();
    expect((await put(c.id, { ...base, stats: undefined, hp: { current: 110, max: 40 } })).status).toBe(200);
    expect(stored(c.id).hp).toEqual({ current: 40, max: 40 });
  });
  it('a maximum sent alone keeps the damage taken', async () => {
    const c = await made();
    await put(c.id, { ...base, hp: { current: 25 } });
    expect((await put(c.id, { ...base, stats: { ...base.stats, BODY: 8 }, hp: { max: 45 } })).status).toBe(200);
    expect(stored(c.id).hp).toEqual({ current: 30, max: 45 });
  });
  it('carried damage is the stored one', async () => {
    const c = await made();
    await put(c.id, { ...base, hp: { current: 5 } });
    await patch(c.id, { hp_max_override: 1 });
    expect(stored(c.id).hp).toEqual({ current: 1, max: 1, carried_damage: 35 });
    expect((await put(c.id, { ...base, hp: { current: 1, max: 1, carried_damage: 1 } })).status).toBe(200);
    await patch(c.id, { hp_max_override: null });
    expect(stored(c.id).hp).toEqual({ current: 5, max: 40 });
  });
  it('cannot write the sheet areas or the override', async () => {
    const c = await made();
    await patch(c.id, { housing: '[EXAMPLE] Cube', hp_max_override: 50 });
    const res = await put(c.id, { ...c.data, hp: undefined, housing: 'Other', hp_max_override: 90, lifestyle: 'Other' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ housing: '[EXAMPLE] Cube', hp_max_override: 50, hp: { max: 50 } });
    expect(res.body.data).not.toHaveProperty('lifestyle');
  });
});

describe('PATCH /:id/sheet', () => {
  it('writes, keeps and clears areas', async () => {
    const c = await made();
    const res = await patch(c.id, { addictions: ['  [EXAMPLE] Smoke\u202e '], housing: 'Cube', lifestyle: 'Kibble', rent_due_eb: 500 });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ addictions: ['[EXAMPLE] Smoke'], housing: 'Cube', lifestyle: 'Kibble', rent_due_eb: 500 });
    await patch(c.id, { housing: null, addictions: null });
    expect(stored(c.id)).toMatchObject({ lifestyle: 'Kibble', rent_due_eb: 500 });
    expect(stored(c.id)).not.toHaveProperty('housing');
    expect(stored(c.id)).not.toHaveProperty('addictions');
  });
  it('an override moves the maximum; clearing it brings the derived one back', async () => {
    const c = await made();
    expect((await patch(c.id, { hp_max_override: 60 })).body.data).toMatchObject({ hp: { current: 60, max: 60 }, death_save: 6 });
    expect((await patch(c.id, { hp_max_override: null })).body.data.hp).toEqual({ current: 40, max: 40 });
  });
  it.each([
    [{}], [[]], [{ hp: { max: 90 } }], [{ stats: { BODY: 20 } }], [{ housing: 5 }], [{ housing: 'x'.repeat(5000) }],
    [{ addictions: Array(21).fill('a') }], [{ addictions: [1] }], [{ rent_due_eb: -1 }], [{ rent_due_eb: 1.5 }],
    [{ hp_max_override: 0 }], [{ hp_max_override: 111 }], [{ housing: 'a', extra: 1 }],
  ])('refuses %j with a fixed text', async (body) => {
    const c = await made();
    const res = await patch(c.id, body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(SHEET_ERRORS.INVALID);
  });
  it('the structured lifepath: stored cleaned, kept by a PUT, cleared by null (#490)', async () => {
    const entry = { table: 'personality', label: '[EXAMPLE] Like', result: '[EXAMPLE] Shy', how: 'rolled', roll: 3 };
    const c = await made({ lifepath: '[EXAMPLE] notes', lifepath_record: { entries: [{ ...entry, result: ' [EXAMPLE]\u202e Shy ' }] } });
    expect(stored(c.id)).toMatchObject({ lifepath: '[EXAMPLE] notes', lifepath_record: { entries: [entry] } });
    const next = { counts: { enemies: { count: 1, roll: 8 } }, branches: { pack: 'air' }, entries: [{ table: 'enemies_cause', label: 'Cause', n: 1, result: '[EXAMPLE] Lied', how: 'chosen', wronged: 'them' }] };
    expect((await patch(c.id, { lifepath_record: next })).body.data.lifepath_record).toEqual(next);
    expect((await put(c.id, { ...c.data, hp: undefined, lifepath_record: { entries: [entry] } })).body.data.lifepath_record).toEqual(next);
    await patch(c.id, { lifepath_record: null });
    expect(stored(c.id)).not.toHaveProperty('lifepath_record');
    expect(stored(c.id).lifepath).toBe('[EXAMPLE] notes');
  });
  it("another role drops the old role's lifepath results; entries that all fail never clear the record (#490)", async () => {
    const shy = { table: 'personality', label: '[EXAMPLE] Like', result: '[EXAMPLE] Shy', how: 'chosen' };
    const c = await made();
    const own = { table: 'own_type', label: '[EXAMPLE] Type', role: c.data.role, result: '[EXAMPLE] One', how: 'chosen' };
    await patch(c.id, { lifepath_record: { entries: [shy, own] } });
    for (const more of [{}, { counts: { friends: { count: 1 } } }, { branches: { partner: 'alone' } }]) {
      const bad = await patch(c.id, { lifepath_record: { ...more, entries: [{ ...own, role: undefined }] } });
      expect([bad.status, bad.body.error]).toEqual([400, SHEET_ERRORS.INVALID]);
    }
    expect((stored(c.id).lifepath_record as { entries: unknown[] }).entries).toHaveLength(2);
    expect((await put(c.id, { ...c.data, hp: undefined })).body.data.lifepath_record.entries).toEqual([shy, own]);
    const other = c.data.role === 'Tech' ? 'Solo' : 'Tech';
    expect((await put(c.id, { ...c.data, hp: undefined, role: other })).body.data.lifepath_record).toEqual({ entries: [shy] });
    await patch(c.id, { lifepath_record: { entries: [{ ...own, role: other }] } });
    expect((await put(c.id, { ...c.data, hp: undefined })).body.data).not.toHaveProperty('lifepath_record');
  });
  it.each([
    [{}], [{ entries: [{ table: 'personality' }] }], [{ entries: [], extra: 1 }], [{ entries: [{ table: 'A b', label: '', result: 'x', how: 'chosen' }] }],
    [{ entries: [{ table: 'personality', label: '', result: 'x'.repeat(501), how: 'chosen' }] }], [{ counts: { friends: { count: 4 } }, entries: [] }], [{ branches: { pack: 'space' }, entries: [] }], [{ branches: { other: 'x' }, entries: [] }],
    [{ entries: Array(81).fill({ table: 'personality', label: '', result: 'x', how: 'chosen' }) }],
  ])('refuses the lifepath %#', async (lifepath_record) => {
    const c = await made();
    const res = await patch(c.id, { lifepath_record });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(SHEET_ERRORS.INVALID);
  });
  it('unknown and malformed ids', async () => {
    expect((await patch('3f2b6c1e-0000-4000-8000-000000000000', { housing: 'a' })).status).toBe(404);
    expect([400, 404]).toContain((await patch('not-an-id', { housing: 'a' })).status);
  });
  it('a campaign character: row, world state and campaign view agree', async () => {
    const { campaignId, id } = await inCampaign();
    await patch(id, { addictions: ['[EXAMPLE] Smoke'], hp_max_override: 50 });
    expect(world(campaignId)).toMatchObject({ addictions: ['[EXAMPLE] Smoke'], hp: { current: 50, max: 50 } });
    const view = await request(app).get(`/api/game/character/${campaignId}`);
    expect(view.body.character).toMatchObject({ addictions: ['[EXAMPLE] Smoke'], hp: { max: 50 } });
  });
});

describe('BODY implants after creation', () => {
  it('install, destroy, repair and uninstall move the values (library)', async () => {
    const { id } = await made();
    const mesh = await buy(id, MESH);
    await act(id, mesh, 'install');
    expect(stored(id)).toMatchObject({ hp: { current: 45, max: 45 }, death_save: 8, stats: { BODY: 6 } });
    await act(id, mesh, 'destroy');
    expect(stored(id)).toMatchObject({ hp: { current: 45, max: 45 }, death_save: 6 });
    inventoryService.startRepair(id, mesh, 'self', () => ({ success: true }));
    inventoryService.passRepairHours(id, 10_000, 10_000);
    expect(stored(id)).toMatchObject({ hp: { max: 45 }, death_save: 8 });
    await act(id, mesh, 'uninstall');
    expect(stored(id)).toMatchObject({ hp: { current: 40, max: 40 }, death_save: 6 });
  });
  it('a frame that needs BODY 8 installs once the mesh is in', async () => {
    const { id } = await made();
    const frame = await buy(id, '[EXAMPLE] Frame Nine');
    expect((await request(app).post(`/api/inventory/${id}/cyberware/${frame}/install`).send({})).status).toBe(400);
    await act(id, await buy(id, MESH), 'install');
    await act(id, frame, 'install');
    expect(stored(id)).toMatchObject({ hp: { max: 55 }, death_save: 12 });
  });
  it('a hurt campaign character keeps the damage; Death Save and combat status use the raised BODY', async () => {
    const { campaignId, id } = await inCampaign();
    expect((await request(app).post('/api/game/damage').send({ campaign_id: campaignId, amount: 40 })).status).toBe(200);
    await act(id, await buy(id, MESH), 'install');
    expect(world(campaignId)).toMatchObject({ hp: { current: 0, max: 45 }, death_save: 8 });
    const status = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(status.body.effective_stats.BODY).toBe(8);
    const save = await combatService.deathSave(campaignId, () => 7);
    expect(save).toMatchObject({ target: 8, survived: true });
  });
  it('a rest heals the raised BODY', async () => {
    const c = await inCampaign();
    await act(c.id, await buy(c.id, MESH), 'install');
    await request(app).post('/api/game/damage').send({ campaign_id: c.campaignId, amount: 20 });
    // Stabilized is what natural healing needs (Core PDF p.221).
    const file = `${getDataDir()}/campaigns/${c.campaignId}/world-state.json`;
    const ws = JSON.parse(fs.readFileSync(file, 'utf8'));
    ws.character.stabilized = true;
    fs.writeFileSync(file, JSON.stringify(ws));
    const rest = await request(app).post('/api/game/rest').send({ campaign_id: c.campaignId });
    expect(rest.body).toMatchObject({ healed: 8, hp_before: 25, hp_after: 33 });
  });
  it('uninstalling and reinstalling never heals, in the row or the world state', async () => {
    const c = await inCampaign();
    const mesh = await buy(c.id, MESH);
    await act(c.id, mesh, 'install');
    expect((await request(app).post('/api/game/damage').send({ campaign_id: c.campaignId, amount: 43 })).status).toBe(200);
    expect(world(c.campaignId).hp).toEqual({ current: 2, max: 45 });
    await act(c.id, mesh, 'uninstall');
    expect(world(c.campaignId).hp).toEqual({ current: 1, max: 40, carried_damage: 4 });
    await act(c.id, mesh, 'install');
    expect(world(c.campaignId).hp).toEqual({ current: 2, max: 45 });
  });
  it('healing past a lowered maximum closes the hidden damage', async () => {
    const c = await inCampaign();
    const mesh = await buy(c.id, MESH);
    await act(c.id, mesh, 'install');
    await request(app).post('/api/game/damage').send({ campaign_id: c.campaignId, amount: 43 });
    await act(c.id, mesh, 'uninstall');
    const heal = (amount: number) => request(app).post('/api/game/heal').send({ campaign_id: c.campaignId, amount });
    await heal(40);
    expect(world(c.campaignId).hp).toEqual({ current: 40, max: 40, carried_damage: 3 });
    await heal(10);
    expect(world(c.campaignId).hp).toEqual({ current: 40, max: 40 });
    await act(c.id, mesh, 'install');
    expect(world(c.campaignId).hp).toEqual({ current: 45, max: 45 });
  });
  it('saving an exported character keeps the HP healed under a lowered maximum', async () => {
    const c = await inCampaign();
    await request(app).post('/api/game/damage').send({ campaign_id: c.campaignId, amount: 35 });
    await patch(c.id, { hp_max_override: 20 });
    await request(app).post('/api/game/heal').send({ campaign_id: c.campaignId, amount: 10 });
    const healed = { current: 11, max: 20, carried_damage: 16 };
    expect(world(c.campaignId).hp).toEqual(healed);
    const out = await request(app).post(`/api/campaigns/${c.campaignId}/export-character`).send({});
    expect(out.status).toBe(201);
    expect(stored(out.body.id).hp).toEqual(healed);
    expect((await put(out.body.id, { ...out.body.data, hp: undefined })).status).toBe(200);
    expect(stored(out.body.id).hp).toEqual(healed);
  });
  it('an override at 0 HP and back does not heal', async () => {
    const c = await inCampaign();
    await request(app).post('/api/game/damage').send({ campaign_id: c.campaignId, amount: 40 });
    await patch(c.id, { hp_max_override: 1 });
    expect((await request(app).post('/api/game/heal').send({ campaign_id: c.campaignId, amount: 1 })).status).toBe(200);
    await patch(c.id, { hp_max_override: null });
    expect(world(c.campaignId).hp).toEqual({ current: 1, max: 40 });
  });
  it('a stored maximum that already differs is left alone by an unrelated change', async () => {
    const { id } = await made();
    const data = stored(id);
    data.hp = { current: 33, max: 33 };
    db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify(data), id);
    await patch(id, { housing: 'Cube' });
    expect(stored(id).hp).toEqual({ current: 33, max: 33 });
  });
});

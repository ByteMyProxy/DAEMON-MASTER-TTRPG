// #501: the starting rank, the record of rank gains and a rank that is missing (supertest, per-file DATA_DIR). Invented rows.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, db, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { CREATION_ERRORS } from '../../shared/schemas/moneyLimits.js';
import { ROLE_RANK_ERRORS } from '../../shared/rules/roleRanks.js';
import { roleIpCost } from '../../shared/rules/improvement.js';
import { makeOlder } from '../services/campaign/__fixtures__/olderSnapshot.js';

/** SYN_ECONOMY: an Exec lives in the Company Flat from rank 3 on, in the Company House from rank 6 on. */
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const base = { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] };
const blank = (n: number) => Array.from({ length: n }, () => ({}));

beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ economy: SYN_ECONOMY }));
  gameDataService.reloadGameData();
});
afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
});

const create = (over: object = {}) => request(app).post('/api/characters').send({ data: { ...base, ...over } });
const made = async (over: object = {}) => {
  const res = await create(over);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; data: Record<string, unknown> };
};
const stored = (id: string) => JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data);
const edit = (id: string, change: (data: Record<string, unknown>) => void) => {
  const data = stored(id);
  change(data);
  db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify(data), id);
};
const put = (id: string, over: object) => request(app).put(`/api/characters/${id}`).send({ data: { ...stored(id), ...over } });
const setRank = (id: string, body: unknown) => request(app).post(`/api/characters/${id}/role-rank`).send(body as object);
const world = (id: string) => JSON.parse(fs.readFileSync(`${getDataDir()}/campaigns/${id}/world-state.json`, 'utf8')).character;
const inCampaign = async (over: object = {}) => {
  const lib = await made(over);
  const campaign = await campaignManager.create({ name: 'Ranks', tone: 'gritty' });
  await campaignManager.assignCharacter(campaign.id, lib.data as never, lib.id);
  const row = db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaign.id) as { id: string };
  return { campaignId: campaign.id, id: row.id };
};

describe('create', () => {
  it.each([undefined, 1, 3, 11, 4.5])('refuses a rank of %s and writes nothing', async (rank) => {
    const count = () => db.getDatabase().prepare('SELECT COUNT(*) FROM characters').pluck().get();
    const before = count();
    const res = await create({ role_ability_rank: rank });
    expect(res.status).toBe(400);
    if (rank === undefined || rank === 1 || rank === 3) expect(res.body.error).toBe(CREATION_ERRORS.RULES);
    expect(count()).toBe(before);
  });
  it('records the starting gains, as many as the GM allowed, and never takes them from the client', async () => {
    const c = await made();
    expect(stored(c.id)).toMatchObject({ role_ability_rank: 4, role_ranks: [{ role: 'Solo', gains: blank(4) }] });
    const high = await made({ role_ability_rank: 6, role_ranks: [{ role: 'Solo', gains: [{ picks: ['sent'] }] }] });
    expect(stored(high.id)).toMatchObject({ role_ability_rank: 6, role_ranks: [{ role: 'Solo', gains: blank(6) }] });
  });
  it('an Exec with a higher start has the home of that rank', async () => {
    expect(stored((await made({ role: 'Exec' })).id).living.home.name).toBe('[EXAMPLE] Company Flat');
    expect(stored((await made({ role: 'Exec', role_ability_rank: 7 })).id).living.home.name).toBe('[EXAMPLE] Company House');
  });
});

describe('PUT', () => {
  it('keeps the record, refuses a rank below the start and follows a higher one', async () => {
    const { id } = await made();
    edit(id, (d) => { d.role_ranks = [{ role: 'Solo', gains: [{ picks: ['own'] }, {}, {}, {}] }]; });
    expect((await put(id, { role_ranks: [{ role: 'Solo', gains: [{ picks: ['sent'] }] }], role_ability_rank: undefined })).status).toBe(200);
    expect(stored(id)).toMatchObject({ role_ability_rank: 4, role_ranks: [{ role: 'Solo', gains: [{ picks: ['own'] }, {}, {}, {}] }] });
    const low = await put(id, { role_ability_rank: 3 });
    expect([low.status, low.body.error]).toEqual([400, ROLE_RANK_ERRORS.LOW]);
    await put(id, { role_ability_rank: 5 });
    expect(stored(id).role_ranks[0].gains).toEqual([{ picks: ['own'] }, {}, {}, {}, {}]);
  });
  it('another Role starts its own gains', async () => {
    const { id } = await made();
    await put(id, { role: 'Tech' });
    expect(stored(id)).toMatchObject({ role: 'Tech', role_ability_rank: 4, role_ranks: [{ role: 'Tech', gains: blank(4) }] });
  });
});

describe('a rank that is missing or too low', () => {
  const lose = (id: string) => edit(id, (d) => { delete d.role_ability_rank; delete d.role_ranks; });

  it('the next rank is not for sale until the rank is set; then it is, and one gain is added', async () => {
    const { campaignId, id } = await inCampaign({ role: 'Exec' });
    lose(id);
    edit(id, (d) => { d.ip = 1000; });
    const buy = (to: number) => request(app).post(`/api/campaigns/${campaignId}/ip/spend`).send({ role_ability_rank_to: to, cost: roleIpCost(to) });
    const refused = await buy(1);
    expect([refused.status, refused.body.error, stored(id).ip]).toEqual([409, ROLE_RANK_ERRORS.NOT_SET, 1000]);

    const res = await setRank(id, { rank: 5 });
    expect(res.status).toBe(200);
    expect(res.body.data.role_ability_rank).toBe(5);
    expect(stored(id)).toMatchObject({ role_ranks: [{ role: 'Exec', gains: blank(5) }], living: { home: { name: '[EXAMPLE] Company Flat' } } });
    expect(world(campaignId)).toMatchObject({ role_ability_rank: 5, role_ranks: [{ role: 'Exec', gains: blank(5) }] });
    expect((await setRank(id, { rank: 9 })).body.error).toBe(ROLE_RANK_ERRORS.ALREADY_SET);

    expect((await buy(6)).status).toBe(204);
    expect(stored(id)).toMatchObject({ ip: 1000 - roleIpCost(6), role_ability_rank: 6, role_ranks: [{ gains: blank(6) }] });
    expect(world(campaignId)).toMatchObject({ role_ability_rank: 6, role_ranks: [{ gains: blank(6) }], living: { home: { name: '[EXAMPLE] Company House' } } });
  });
  it('raises a rank below the start, with the home that goes with it, and keeps its gains', async () => {
    const { id } = await inCampaign({ role: 'Exec' });
    edit(id, (d) => { d.role_ability_rank = 2; d.role_ranks = [{ role: 'Exec', gains: [{ picks: ['own'] }, {}] }]; });
    expect((await setRank(id, { rank: 7 })).status).toBe(200);
    expect(stored(id)).toMatchObject({ role_ranks: [{ gains: [{ picks: ['own'] }, ...blank(6)] }], living: { home: { name: '[EXAMPLE] Company House' } } });
  });
  it.each([{}, { rank: 3 }, { rank: 11 }, { rank: '5' }, { rank: 5.5 }, { rank: 5, more: 1 }, []])('refuses %j', async (body) => {
    const { id } = await made();
    lose(id);
    const res = await setRank(id, body);
    expect([res.status, res.body.error]).toEqual([400, ROLE_RANK_ERRORS.INVALID]);
    expect(stored(id)).not.toHaveProperty('role_ability_rank');
  });
  it('a damaged row without a Role gets no rank, and nothing is written', async () => {
    const { id } = await made();
    lose(id);
    edit(id, (d) => { delete d.role; });
    const before = stored(id);
    const res = await setRank(id, { rank: 5 });
    expect([res.status, res.body.error]).toEqual([400, ROLE_RANK_ERRORS.INVALID]);
    expect(stored(id)).toEqual(before);
  });
  it('an unknown character, or an id that is none, is refused', async () => {
    expect((await setRank('11111111-1111-4111-8111-111111111111', { rank: 4 })).status).toBe(404);
    expect((await setRank('nobody', { rank: 4 })).status).toBe(404);
  });
});

it('an exported copy keeps its gains', async () => {
  const { campaignId, id } = await inCampaign();
  edit(id, (d) => { d.role_ranks = [{ role: 'Solo', gains: [{ picks: ['own'] }, {}, {}, {}, {}] }]; d.role_ability_rank = 5; });
  const res = await request(app).post(`/api/campaigns/${campaignId}/export-character`).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(stored(res.body.id)).toMatchObject({ role_ability_rank: 5, role_ranks: [{ gains: [{ picks: ['own'] }, {}, {}, {}, {}] }] });
});

describe('snapshots', () => {
  const save = async (campaignId: string) => {
    expect((await request(app).post('/api/sessions/snapshots').send({ campaign_id: campaignId, name: 'then' })).status).toBeLessThan(300);
    return db.getDatabase().prepare('SELECT id, data_path FROM snapshots WHERE campaign_id = ?').get(campaignId) as { id: string; data_path: string };
  };
  const restore = async (campaignId: string, snap: { id: string }) => {
    const res = await request(app).post(`/api/sessions/snapshots/${campaignId}/${snap.id}/restore`).send({});
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  };
  it('a whole one puts the record through the reader: a list that contradicts the rank wins, junk goes', async () => {
    const { campaignId, id } = await inCampaign();
    const snap = await save(campaignId);
    const at = path.join(getDataDir(), snap.data_path);
    const envelope = JSON.parse(fs.readFileSync(at, 'utf8'));
    const data = JSON.parse(envelope.whole.character.data);
    data.role_ability_rank = 10;
    data.role_ranks = [{ role: '__proto__', gains: [{}] }, { role: 'Solo', gains: [{ picks: [7, 'own'] }, {}, {}, {}, {}] }];
    envelope.whole.character.data = JSON.stringify(data);
    delete envelope.inventory;
    fs.writeFileSync(at, JSON.stringify(envelope));
    await restore(campaignId, snap);
    expect(stored(id)).toMatchObject({ role_ability_rank: 5, role_ranks: [{ role: 'Solo', gains: [{ picks: ['own'] }, {}, {}, {}, {}] }] });
  });
  it('an older one only knows the rank: the first gains keep their choices', async () => {
    const { campaignId, id } = await inCampaign();
    const snap = await save(campaignId);
    makeOlder(getDataDir(), snap.data_path, (e) => { delete (e.world_state.character as { role_ranks?: unknown }).role_ranks; });
    edit(id, (d) => { d.role_ability_rank = 6; d.role_ranks = [{ role: 'Solo', gains: [{ picks: ['own'] }, {}, {}, {}, { picks: ['later'] }, {}] }]; });
    await restore(campaignId, snap);
    expect(stored(id)).toMatchObject({ role_ability_rank: 4, role_ranks: [{ role: 'Solo', gains: [{ picks: ['own'] }, {}, {}, {}] }] });
  });
});

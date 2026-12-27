// #616: the starting home and Lifestyle and changing the tier, through the routes. Invented rows.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, sessionManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { LIVING_ERRORS, livingForGM } from '../../shared/rules/living.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';

const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const catalog = (rows: readonly unknown[]) => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ economy: rows }));
  gameDataService.reloadGameData();
};
beforeAll(() => { catalog(SYN_ECONOMY); });
beforeEach(() => { catalog(SYN_ECONOMY); });
afterAll(() => { fs.rmSync(coreFile, { force: true }); gameDataService.reloadGameData(); });

const base = { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ BODY: 6, WILL: 6, EMP: 6 }), cyberware: [], gear: [], weapons: [] };
const made = async (over: object = {}) => {
  const res = await request(app).post('/api/characters').send({ data: { ...base, ...over } });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; data: Record<string, unknown> };
};
const choose = (id: string, name: unknown) => request(app).put(`/api/inventory/${id}/lifestyle`).send({ name } as object);
const stored = (id: string) => JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data);
const edit = (id: string, over: object) => db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify({ ...stored(id), ...over }), id);
const world = (campaignId: string) => JSON.parse(fs.readFileSync(`${getDataDir()}/campaigns/${campaignId}/world-state.json`, 'utf8')).character;
const inCampaign = async () => {
  const lib = await made();
  const campaign = await campaignManager.create({ name: 'Living', tone: 'gritty' });
  await campaignManager.assignCharacter(campaign.id, lib.data as never, lib.id);
  return { campaignId: campaign.id, id: (db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaign.id) as { id: string }).id };
};
const SHED = { name: '[EXAMPLE] Shed', tenure: 'rented' };
const RATIONS = '[EXAMPLE] Dry Rations';
const BISTRO = '[EXAMPLE] Bistro';

describe('starting home and Lifestyle (Core PDF p.106)', () => {
  it('everybody but an Exec rents, an Exec has a corporate home; what the client sends is ignored', async () => {
    const solo = await made({ living: { home: { name: 'Palace', tenure: 'owned' } } });
    expect(stored(solo.id).living).toEqual({ lifestyle: { name: RATIONS }, home: SHED });
    const exec = await made({ role: 'Exec' });
    expect(stored(exec.id).living).toEqual({ lifestyle: { name: BISTRO }, home: { name: '[EXAMPLE] Company Flat', tenure: 'corporate' } });
  });

  it('without the rows nothing is invented, also when only one it needs is missing', async () => {
    for (const rows of [[], SYN_ECONOMY.filter((r) => r.name !== '[EXAMPLE] Shed')]) {
      catalog(rows);
      expect(stored((await made()).id)).not.toHaveProperty('living');
    }
  });

  it('a sheet save never changes it', async () => {
    const c = await made();
    const res = await request(app).put(`/api/characters/${c.id}`).send({ data: { ...c.data, living: { home: { name: 'Palace', tenure: 'owned' } } } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(stored(c.id).living.home).toEqual(SHED);
  });
});

describe('PUT /api/inventory/:characterId/lifestyle', () => {
  it('the new tier is noted for the next month, choosing the paid one again takes it back, and no money moves', async () => {
    const { id } = await made();
    const money = () => (db.getDatabase().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(id) as { balance: number }).balance;
    const before = money();
    const res = await choose(id, BISTRO.toLowerCase());
    expect([res.status, res.body.living.lifestyle]).toEqual([200, { name: RATIONS, next: BISTRO }]);
    expect(stored(id).living).toEqual({ lifestyle: { name: RATIONS, next: BISTRO }, home: SHED });
    expect((await choose(id, RATIONS)).body.living.lifestyle).toEqual({ name: RATIONS });
    expect(money()).toBe(before);
  });

  it('an older character without one picks the first', async () => {
    const { id } = await made();
    edit(id, { living: undefined });
    expect((await choose(id, BISTRO)).body.living).toEqual({ lifestyle: { name: BISTRO } });
  });

  it('refusals are fixed texts and change nothing', async () => {
    const { id } = await made();
    const refused = async (name: unknown) => { const r = await choose(id, name); return [r.status, r.body.error]; };
    expect(await refused('[EXAMPLE] Shed')).toEqual([400, LIVING_ERRORS.UNKNOWN]);
    expect(await refused(7)).toEqual([400, LIVING_ERRORS.INVALID]);
    expect((await request(app).put(`/api/inventory/${id}/lifestyle`).send({ name: BISTRO, cost: 0 })).status).toBe(400);
    expect((await choose('11111111-1111-4111-8111-111111111111', BISTRO)).status).toBe(404);
    catalog([]);
    expect(await refused(BISTRO)).toEqual([409, LIVING_ERRORS.NO_TABLE]);
    catalog(SYN_ECONOMY);
    const { id: own } = await inCampaign();
    edit(own, { humanity: -1, gm_controlled: true });
    expect([(await choose(own, BISTRO)).body.error, stored(own).living.lifestyle]).toEqual([CONTROL_ERRORS.GM, { name: RATIONS }]);
  });

  it('in a campaign it reaches the world state, a snapshot and the exported copy; an older snapshot leaves it alone', async () => {
    const { campaignId, id } = await inCampaign();
    expect(world(campaignId).living.home).toEqual(SHED);
    const snap = await sessionManager.saveSnapshot(campaignId, 'before');
    await choose(id, BISTRO);
    expect(world(campaignId).living.lifestyle.next).toBe(BISTRO);
    const exported = await request(app).post(`/api/campaigns/${campaignId}/export-character`).send({});
    expect([exported.status, exported.body.data?.living?.lifestyle]).toEqual([201, { name: RATIONS, next: BISTRO }]);
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect(stored(id).living.lifestyle).toEqual({ name: RATIONS });

    const at = path.join(getDataDir(), snap.data_path);
    const file = JSON.parse(fs.readFileSync(at, 'utf8'));
    delete file.world_state.character.living;
    for (const [version, kept] of [[5, true], [6, false]] as const) {
      fs.writeFileSync(at, JSON.stringify({ ...file, snapshot_version: version }));
      await sessionManager.restoreSnapshot(snap.id, campaignId);
      expect(Object.hasOwn(stored(id), 'living')).toBe(kept);
    }
  });
});

describe('livingForGM', () => {
  it('says the paid tier with what it covers, the next one and the rent; nothing it cannot know', () => {
    const living = { lifestyle: { name: RATIONS, next: BISTRO, paid_through: '2045-13' }, home: { ...SHED, paid_through: '2045-02', secret: 1 } };
    expect(livingForGM(living, SYN_ECONOMY)).toEqual({
      lifestyle: { name: RATIONS, covers: '[EXAMPLE] One film a month.', monthly_cost: 70, from_next_month: BISTRO },
      home: { ...SHED, monthly_rent: 660 },
    });
    expect(livingForGM(living, [])).toEqual({ lifestyle: { name: RATIONS, from_next_month: BISTRO }, home: SHED });
    expect(livingForGM({ home: { name: 'x', tenure: 'corporate' } }, [])).toEqual({ home: { name: 'x', tenure: 'corporate', monthly_rent: 0 } });
    for (const bad of [undefined, null, [], 'x', {}, { lifestyle: { name: 5 }, home: { name: 'x', tenure: 'stolen' } }]) expect(livingForGM(bad, SYN_ECONOMY)).toBeUndefined();
  });
});

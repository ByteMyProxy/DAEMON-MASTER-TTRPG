// #619: the availability limit of the street market, through the checkout route. Invented rows.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { MARKET_ERRORS } from '../../shared/rules/market.js';

const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const item = (name: string, cost: number) => ({ name, category: 'Tools', cost, availability: cost > 1000 ? 'luxury' : cost > 100 ? 'expensive' : 'premium', description: '[EXAMPLE] A thing.' });
beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ economy: SYN_ECONOMY, gear: [item('Lamp', 100), item('Drone Kit', 500), item('Star Map', 5000)] }));
  gameDataService.reloadGameData();
});
afterAll(() => { fs.rmSync(coreFile, { force: true }); gameDataService.reloadGameData(); });

const rich = (id: string) => db.getDatabase().prepare('INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, 20000, ?)').run(id, 'now');
const library = async (over: object = {}) => {
  const res = await request(app).post('/api/characters').send({ data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({}), cyberware: [], gear: [], weapons: [], ...over } });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  rich(res.body.id);
  return res.body as { id: string; data: Record<string, unknown> };
};
const inCampaign = async (over: object = {}) => {
  const lib = await library(over);
  const campaign = await campaignManager.create({ name: 'Market', tone: 'gritty' });
  await campaignManager.assignCharacter(campaign.id, lib.data as never, lib.id);
  const id = (db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaign.id) as { id: string }).id;
  rich(id);
  return { campaignId: campaign.id, id };
};
const contact = async (campaignId: string, over: object = {}) => {
  const res = await request(app).post(`/api/campaigns/${campaignId}/npcs`).send({ name: '[EXAMPLE] Rook', relationship: 'neutral', first_met: '2045-01-01', role: 'Fixer', role_ability_rank: 4, ...over });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const buy = (id: string, names: string[], extra: object = {}) => request(app).post(`/api/inventory/${id}/checkout`)
  .send({ items: names.map((n) => ({ itemKey: `gear:${n}`, quantity: 1 })), source: 'street', ...extra });
const balance = async (id: string) => (await request(app).get(`/api/inventory/${id}/balance`)).body.balance;

describe('street market', () => {
  it('sells up to Premium; one line above it refuses the whole purchase and costs nothing', async () => {
    const { id } = await library();
    expect((await buy(id, ['lamp'])).status).toBe(201);
    const res = await buy(id, ['lamp', 'drone kit']);
    expect([res.status, res.body.error]).toEqual([400, MARKET_ERRORS.STREET]);
    expect(await balance(id)).toBe(19_900);
  });

  it('a Fixer contact sources what their rank reaches', async () => {
    const { campaignId, id } = await inCampaign();
    const low = await contact(campaignId, { role_ability_rank: 2 });
    const mid = await contact(campaignId);
    const top = await contact(campaignId, { role_ability_rank: 9 });
    const answers = async (npc_id: string) => [(await buy(id, ['lamp'], { npc_id })).status, (await buy(id, ['drone kit'], { npc_id })).status, (await buy(id, ['star map'], { npc_id })).status];
    expect(await answers(low)).toEqual([201, 400, 400]);
    expect(await answers(mid)).toEqual([201, 201, 400]);
    expect(await answers(top)).toEqual([201, 201, 201]);
    expect((await buy(id, ['star map'], { npc_id: mid })).body.error).toBe(MARKET_ERRORS.FIXER);
  });

  it('refuses a contact who is no Fixer, has no rank or belongs to another campaign', async () => {
    const { campaignId, id } = await inCampaign();
    const solo = await contact(campaignId, { role: 'Solo', role_ability_rank: 9 });
    expect((await buy(id, ['lamp'], { npc_id: solo })).body.error).toBe(MARKET_ERRORS.NOT_A_FIXER);
    const unknown = await contact(campaignId, { role_ability_rank: null });
    expect((await buy(id, ['drone kit'], { npc_id: unknown })).body.error).toBe(MARKET_ERRORS.NO_RANK);
    const other = await contact((await inCampaign()).campaignId, { role_ability_rank: 9 });
    expect((await buy(id, ['lamp'], { npc_id: other })).status).toBe(404);
    expect((await buy((await library()).id, ['lamp'], { npc_id: other })).status).toBe(404);
    expect((await buy(id, ['lamp'], { npc_id: 'x' })).status).toBe(400);
  });

  it('a Fixer buys by their own rank', async () => {
    const { id } = await library({ role: 'Fixer', role_ability_rank: 4 });
    expect((await buy(id, ['drone kit'])).status).toBe(201);
    expect((await buy(id, ['star map'])).body.error).toBe(MARKET_ERRORS.FIXER);
  });

  it('no Night Market is open', async () => {
    const res = await buy((await library()).id, ['lamp'], { source: 'night_market' });
    expect([res.status, res.body.error]).toEqual([409, MARKET_ERRORS.NO_MARKET]);
  });
});

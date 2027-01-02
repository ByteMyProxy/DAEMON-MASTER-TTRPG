// #619: the availability limit of the street market, through the checkout route. Invented rows.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, nightMarketService, llmClient, chatService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { MARKET_ERRORS } from '../../shared/rules/market.js';
import { NIGHT_MARKET_ERRORS, nightMarketForGM, type NightMarket } from '../../shared/rules/nightMarket.js';

const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const item = (name: string, cost: number) => ({ name, category: 'Tools', cost, availability: cost > 1000 ? 'luxury' : cost > 100 ? 'expensive' : 'premium', description: '[EXAMPLE] A thing.' });
/** The first entry of the first shelf is the Star Map. */
const MARKET_ECONOMY = SYN_ECONOMY.map((r) => (r.kind === 'market-stock' && r.goods === '[EXAMPLE] Lamps' ? { ...r, entries: r.entries.map((e, i) => (i === 0 ? { ...e, text: 'Star Map 35eb (Costly)' } : e)) } : r));
beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ economy: MARKET_ECONOMY, gear: [item('Lamp', 100), item('Drone Kit', 500), item('Star Map', 5000)] }));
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

});

describe('Night Market (#620, #121)', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const at = '/api/game/night-market';
  const night = { source: 'night_market' };
  const sql = () => db.getDatabase();
  const FENCE = (more = '') => `[EXAMPLE] The gate. <!--NIGHT_MARKET {"host":"[EXAMPLE] Rook","place":"[EXAMPLE] Old pier","hours":30${more}} NIGHT_MARKET-->`;
  let clock = 0;
  const says = async (campaignId: string, content: string) => {
    const session = await request(app).post('/api/sessions/start').send({ campaign_id: campaignId });
    const id = uuidv4();
    sql().prepare("INSERT INTO messages (id, campaign_id, session_id, role, content, created_at) VALUES (?, ?, ?, 'assistant', ?, ?)")
      .run(id, campaignId, session.body.id, content, new Date(clock = Math.max(clock, Date.now()) + 1).toISOString());
    return { id, session: session.body.id as string };
  };
  const enter = (campaign_id: string, message_id: string, way: object) => request(app).post(at).send({ campaign_id, message_id, ...way });
  /** Lamps and Books, one entry each: d100 1 and 6; the first is the Star Map. */
  const opened = async (campaignId: string) => {
    const dice = [1, 2, 1, 1, 1, 6];
    return nightMarketService.enter(campaignId, (await says(campaignId, FENCE(',"password":true'))).id, { by: 'password' }, () => dice.shift()!);
  };

  it('a password, a friendly Fixer or an invitation gets the character in; one message opens one market', async () => {
    const { campaignId, id } = await inCampaign();
    expect((await request(app).get(`${at}/${campaignId}`)).body).toEqual({ market: null, ways: [], been: null });
    const secret = await says(campaignId, FENCE(',"password":true'));
    const res = await enter(campaignId, secret.id, { by: 'password' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const market = res.body.market as NightMarket;
    expect([market.host, market.place, market.hours_left]).toEqual(['[EXAMPLE] Rook', '[EXAMPLE] Old pier', 30]);
    expect(new Set(market.shelves.map((s) => s.goods)).size).toBe(2);
    expect(market.shelves.every((s) => s.entries.length === s.count && s.note.startsWith('[EXAMPLE]'))).toBe(true);
    expect((await request(app).get(`${at}/${campaignId}`)).body).toEqual({ market, ways: [], been: secret.id });
    const again = await enter(campaignId, secret.id, { by: 'password' });
    expect([again.status, again.body.error]).toEqual([409, NIGHT_MARKET_ERRORS.BEEN]);

    const guarded = await says(campaignId, FENCE());
    const refused = async (way: object, error: string) => { const r = await enter(campaignId, guarded.id, way); expect([r.status, r.body.error]).toEqual([409, error]); };
    await refused({ by: 'password' }, NIGHT_MARKET_ERRORS.NO_WAY_IN);
    for (const over of [{}, { relationship: 'hostile' }, { relationship: 'allied', role: 'Solo' }]) await refused({ by: 'contact', id: await contact(campaignId, over) }, NIGHT_MARKET_ERRORS.NO_WAY_IN);
    await refused({ by: 'contact', id: await contact((await inCampaign()).campaignId, { relationship: 'allied' }) }, NIGHT_MARKET_ERRORS.NO_WAY_IN);
    const friend = await contact(campaignId, { relationship: 'friendly' });
    await refused({ by: 'invitation', id: friend }, NIGHT_MARKET_ERRORS.NO_WAY_IN);
    expect((await request(app).get(`${at}/${campaignId}`)).body.ways).toEqual([{ by: 'contact', id: friend, name: '[EXAMPLE] Rook' }]);
    expect((await enter(campaignId, guarded.id, { by: 'contact', id: friend })).status).toBe(201);

    const third = await says(campaignId, FENCE());
    const old = await enter(campaignId, guarded.id, { by: 'contact', id: friend });
    expect([old.status, old.body.error]).toEqual([409, NIGHT_MARKET_ERRORS.NOT_NEWEST]);
    const granted = await request(app).post('/api/game/grant-items').send({ campaign_id: campaignId, items: [{ field: 'inventory.add', value: 'Night Market invitation', category: 'gear', delta: 1 }, { field: 'inventory.add', value: 'Gala invitation', category: 'gear', delta: 1 }] });
    expect(granted.status, JSON.stringify(granted.body)).toBe(201);
    const invitation = ((await request(app).get(`${at}/${campaignId}`)).body.ways as { by: string; id: string }[]).find((w) => w.by === 'invitation')!;
    expect((await enter(campaignId, third.id, { by: 'invitation', id: invitation.id })).status).toBe(201);
    expect(sql().prepare('SELECT COUNT(*) AS n FROM character_inventory WHERE character_id = ? AND item_name LIKE ?').get(id, '%invitation%')).toEqual({ n: 1 }); // the other party's

    const plain = await says(campaignId, '[EXAMPLE] Nothing here.');
    const none = await enter(campaignId, plain.id, { by: 'password' });
    expect([none.status, none.body.error]).toEqual([409, NIGHT_MARKET_ERRORS.NO_OFFER]);
    expect((await enter(campaignId, plain.id, { by: 'charm' })).status).toBe(400);
    expect((await enter('x', plain.id, { by: 'password' })).status).toBe(400);
  });

  it('packs up after its hours, with the game session, or by hand; a new chat leaves it open', async () => {
    const { campaignId } = await inCampaign();
    await opened(campaignId);
    const pass = async (hours: number) => { const r = await request(app).post('/api/game/pass-time').send({ campaign_id: campaignId, hours }); expect(r.status, JSON.stringify(r.body)).toBe(200); };
    await pass(29);
    expect((await nightMarketService.get(campaignId))?.hours_left).toBe(1);
    await pass(1);
    expect(await nightMarketService.get(campaignId)).toBeNull();

    await opened(campaignId);
    const { session } = await says(campaignId, '[EXAMPLE] On we go.');
    await request(app).post(`/api/sessions/${session}/end`).send({ end_reason: 'new_chat' });
    expect(await nightMarketService.get(campaignId)).not.toBeNull();
    expect((await request(app).post(`/api/sessions/${session}/end`).send({ end_reason: 'manual' })).status).toBe(200);
    expect(await nightMarketService.get(campaignId)).toBeNull();

    await opened(campaignId);
    expect((await request(app).post(`${at}/${campaignId}/close`).send({})).body).toEqual({ market: null });
    const closed = await request(app).post(`${at}/${campaignId}/close`).send({});
    expect([closed.status, closed.body.error]).toEqual([409, NIGHT_MARKET_ERRORS.NONE]);
  });

  it('is over when another game session begins, not while the same game goes on (#121)', async () => {
    const { campaignId } = await inCampaign();
    await opened(campaignId);
    await says(campaignId, '[EXAMPLE] On we go.');
    expect(await nightMarketService.get(campaignId)).not.toBeNull();
    const long = new Date(Date.now() - 7 * 3_600_000).toISOString();
    sql().prepare('UPDATE sessions SET started_at = ? WHERE campaign_id = ?').run(long, campaignId);
    sql().prepare('UPDATE messages SET created_at = ? WHERE campaign_id = ?').run(long, campaignId);
    expect((await request(app).post('/api/sessions/start').send({ campaign_id: campaignId })).status).toBeLessThan(300);
    expect(await nightMarketService.get(campaignId)).toBeNull();
  });

  it('another character of the campaign has to find a way in again (#121)', async () => {
    const { campaignId } = await inCampaign();
    await opened(campaignId);
    const lib = await library();
    await campaignManager.assignCharacter(campaignId, lib.data as never, lib.id);
    expect(await nightMarketService.get(campaignId)).toBeNull();
  });

  it('uses up one of several invitations, and only one the GM handed out (#121)', async () => {
    const { campaignId, id } = await inCampaign();
    await request(app).post('/api/game/grant-items').send({ campaign_id: campaignId, items: [{ field: 'inventory.add', value: 'Night Market invitations', category: 'gear', delta: 2 }] });
    const row = () => sql().prepare("SELECT id, quantity FROM character_inventory WHERE character_id = ? AND item_name LIKE '%invitations'").get(id) as { id: string; quantity: number };
    const { id: item, quantity } = row();
    expect(quantity).toBe(2);
    expect((await enter(campaignId, (await says(campaignId, FENCE())).id, { by: 'invitation', id: item })).status).toBe(201);
    expect(row().quantity).toBe(1);
    sql().prepare("UPDATE character_inventory SET item_data = '{}' WHERE id = ?").run(item);
    const res = await enter(campaignId, (await says(campaignId, FENCE())).id, { by: 'invitation', id: item });
    expect([res.status, res.body.error]).toEqual([409, NIGHT_MARKET_ERRORS.NO_WAY_IN]);
  });

  it('sells what is on its shelves, whatever it costs, and nothing else', async () => {
    const { campaignId, id } = await inCampaign();
    const none = await buy(id, ['lamp'], night);
    expect([none.status, none.body.error]).toEqual([409, NIGHT_MARKET_ERRORS.NONE]);
    expect((await buy((await library()).id, ['lamp'], night)).status).toBe(409);
    await opened(campaignId);
    const got = await buy(id, ['star map'], night);
    expect(got.status, JSON.stringify(got.body)).toBe(201);
    const res = await buy(id, ['star map', 'lamp'], night);
    expect([res.status, res.body.error]).toEqual([400, NIGHT_MARKET_ERRORS.NOT_ON_SHELVES]);
    expect(await balance(id)).toBe(15_000);
    expect((await buy(id, ['star map'])).status).toBe(400);
    const elsewhere = await buy((await inCampaign()).id, ['star map'], night);
    expect([elsewhere.status, elsewhere.body.error]).toEqual([409, NIGHT_MARKET_ERRORS.NONE]);
  });

  it('comes back with a snapshot, and the GM reads what it has', async () => {
    const { campaignId } = await inCampaign();
    const market = await opened(campaignId);
    expect((await request(app).post('/api/sessions/snapshots').send({ campaign_id: campaignId, name: 'open' })).status).toBeLessThan(300);
    const snap = db.getDatabase().prepare('SELECT id FROM snapshots WHERE campaign_id = ?').get(campaignId) as { id: string };
    await nightMarketService.close(campaignId);
    expect((await request(app).post(`/api/sessions/snapshots/${campaignId}/${snap.id}/restore`).send({})).status).toBe(200);
    expect(await nightMarketService.get(campaignId)).toEqual(market);

    const session = await request(app).post('/api/sessions/start').send({ campaign_id: campaignId });
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_s, _u, onChunk) => ({
      promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
    }));
    const prompt = vi.spyOn(chatService, 'buildSystemPrompt');
    await request(app).post(`/api/chat/${campaignId}/message`).send({ session_id: session.body.id, content: 'I look around.' });
    expect((JSON.parse(prompt.mock.calls[0][3] as string) as { night_market: unknown }).night_market).toEqual(nightMarketForGM(market));
  });

  it('is refused without the tables, and nothing is stored', async () => {
    const { campaignId } = await inCampaign();
    const stored = fs.readFileSync(coreFile, 'utf8');
    fs.writeFileSync(coreFile, JSON.stringify({ gear: [item('Lamp', 100)] }));
    gameDataService.reloadGameData();
    try {
      const res = await enter(campaignId, (await says(campaignId, FENCE(',"password":true'))).id, { by: 'password' });
      expect([res.status, res.body.error]).toEqual([409, NIGHT_MARKET_ERRORS.NO_TABLES]);
      expect(await nightMarketService.get(campaignId)).toBeNull();
    } finally { fs.writeFileSync(coreFile, stored); gameDataService.reloadGameData(); }
  });
});

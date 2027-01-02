// #122: gear for gear at the Night Market, through the routes. Invented [EXAMPLE] rows; the host is a stub.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, nightMarketService, barterService, encounterService, chatService, llmClient, inventoryService } from '../server.js';
import { tableRules } from '../services/campaign/tableRules.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { DECK_ERRORS } from '../../shared/netrunning/deck.js';
import { BARTER_ERRORS, BARTER_LIMITS } from '../../shared/rules/barter.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { NIGHT_MARKET_ERRORS } from '../../shared/rules/nightMarket.js';
import { SALE_ERRORS } from '../../shared/rules/selling.js';

const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const item = (name: string, cost: number) => ({ name, category: 'Tools', cost, availability: 'expensive', description: '[EXAMPLE] A thing.' });
beforeAll(() => {
  const texts = ['Star Map 9eb', 'Rope 9eb'];
  const economy = SYN_ECONOMY.map((r) => (r.kind === 'market-stock' && r.goods === '[EXAMPLE] Lamps' ? { ...r, entries: r.entries.map((e, i) => (i < 2 ? { ...e, text: texts[i] } : e)) } : r));
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ economy, gear: [item('Lamp', 200), item('Rope', 40), item('Star Map', 300)] }));
  gameDataService.reloadGameData();
});
afterAll(() => { fs.rmSync(coreFile, { force: true }); gameDataService.reloadGameData(); });
afterEach(() => { vi.restoreAllMocks(); });

const sql = () => db.getDatabase();
const host = (answer: unknown) => vi.spyOn(barterService['llm'], 'complete').mockImplementation(async () => {
  if (answer instanceof Error) throw answer;
  return { text: typeof answer === 'string' ? answer : JSON.stringify(answer) } as never;
});
let clock = 0;
async function scene({ market = true } = {}) {
  const lib = (await request(app).post('/api/characters').send({ data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({}), cyberware: [], gear: [], weapons: [] } })).body as { id: string; data: never };
  const { id: campaignId } = await campaignManager.create({ name: 'Barter', tone: 'gritty' });
  await campaignManager.assignCharacter(campaignId, lib.data, lib.id);
  const { id } = sql().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string };
  if (market) {
    const session = await request(app).post('/api/sessions/start').send({ campaign_id: campaignId });
    const message = uuidv4();
    sql().prepare("INSERT INTO messages (id, campaign_id, session_id, role, content, created_at) VALUES (?, ?, ?, 'assistant', ?, ?)")
      .run(message, campaignId, session.body.id, '<!--NIGHT_MARKET {"host":"[EXAMPLE] Rook","place":"[EXAMPLE] Pier","hours":9,"password":true} NIGHT_MARKET-->', new Date(clock = Math.max(clock, Date.now()) + 1).toISOString());
    // Lamps with two entries, Books with one
    const dice = [1, 2, 2, 1, 2, 1, 6];
    await nightMarketService.enter(campaignId, message, { by: 'password' }, (min) => dice.shift() ?? min);
  }
  const own = (o: object = {}) => {
    const r = { id: uuidv4(), key: 'gear:lamp', name: 'Lamp', category: 'gear', data: {}, quantity: 1, ...o };
    sql().prepare("INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, equipped, purchase_price, acquired_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, '2026-01-01')")
      .run(r.id, id, r.key, r.name, r.category, JSON.stringify(r.data), r.quantity);
    return r.id;
  };
  const at = `/api/game/night-market/${campaignId}/trade`;
  return {
    campaignId, id, own,
    offer: (inventoryId: string, quantity = 1, key = 'gear:star map') => request(app).post(at).send({ give: [{ inventoryId, quantity }], want: { key } }),
    send: (body: object) => request(app).post(at).send(body),
    take: (tradeId: string) => request(app).post(`${at}/${tradeId}/take`).send({}),
    items: () => (sql().prepare('SELECT item_name AS name, quantity FROM character_inventory WHERE character_id = ? ORDER BY item_name').all(id) as { name: string; quantity: number }[]).map((r) => `${r.quantity} ${r.name}`),
    ledger: () => sql().prepare("SELECT type, amount, description FROM character_transactions WHERE character_id = ? AND type = 'barter'").all(id),
    trades: async () => (await nightMarketService.get(campaignId))?.trades ?? [],
    sheet: () => JSON.parse((sql().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data),
  };
}

describe('a trade the host accepts', () => {
  it('moves everything at once, for no money, and is written down once', async () => {
    const s = await scene();
    const before = inventoryService.getBalance(s.id);
    const lamps = s.own({ quantity: 3 });
    const ask = host({ decision: 'accept', line: '[EXAMPLE] Deal.' });
    const res = await s.offer(lamps, 2);
    expect([res.status, res.body]).toEqual([200, { trade: expect.objectContaining({ decision: 'accept', line: '[EXAMPLE] Deal.', done: true }), text: '2× Lamp for Star Map' }]);
    expect(s.items()).toEqual(['1 Lamp', '1 Star Map']);
    expect([inventoryService.getBalance(s.id), s.ledger()]).toEqual([before, [{ type: 'barter', amount: 0, description: 'Traded 2× Lamp for Star Map' }]]);
    expect(s.sheet().living.events.at(-1)).toMatchObject({ kind: 'barter', name: '2× Lamp for Star Map' });
    const question = ask.mock.calls[0][1] as string;
    for (const part of ['Host: [EXAMPLE] Rook', '1. Star Map, 300 eb', '2. Rope, 40 eb', '- 2× Lamp, 400 eb', 'Listed value of the offer: 400 eb, against 300 eb.']) expect(question).toContain(part);
    expect(s.items()).toHaveLength(2);
  });

  it('the host keeps to the limits of the table (#643)', async () => {
    const s = await scene();
    await campaignManager.update(s.campaignId, { veils: ['[EXAMPLE] surgery'] });
    const ask = host({ decision: 'decline', line: '[EXAMPLE] No.' });
    await s.offer(s.own());
    expect(ask.mock.calls[0][0]).toContain(tableRules(db, s.campaignId));
    expect(ask.mock.calls[0][0]).toContain('[EXAMPLE] surgery');
  });

  it('the GM hears of it, and never of the ids', async () => {
    const s = await scene();
    host({ decision: 'accept', line: '[EXAMPLE] Deal.' });
    const lamp = s.own();
    await s.offer(lamp);
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation(() => ({ promise: Promise.resolve({ text: 'ok' }), abort: () => undefined }) as never);
    const prompt = vi.spyOn(chatService, 'buildSystemPrompt');
    const { body: session } = await request(app).post('/api/sessions/start').send({ campaign_id: s.campaignId });
    await request(app).post(`/api/chat/${s.campaignId}/message`).send({ session_id: session.id, content: 'Hello' });
    const state = String(prompt.mock.calls[0][3]);
    expect(state).toContain('Traded Lamp for Star Map.');
    expect(state).not.toContain(lamp);
  });
});

describe('a counter-offer', () => {
  it('changes nothing until the player takes it, and is taken once', async () => {
    const s = await scene();
    const lamp = s.own();
    const ask = host({ decision: 'counter', line: '[EXAMPLE] Rope.', goods: [2] });
    const res = await s.offer(lamp);
    expect(res.body.trade).toMatchObject({ decision: 'counter', goods: [{ key: 'gear:rope', name: 'Rope' }] });
    expect([res.body.text, s.items(), s.ledger()]).toEqual([undefined, ['1 Lamp'], []]);
    // The same offer has its answer already
    expect((await s.offer(lamp)).body.trade.id).toBe(res.body.trade.id);
    expect([ask.mock.calls.length, (await s.trades()).length]).toEqual([1, 1]);
    const taken = await s.take(res.body.trade.id);
    expect([taken.status, taken.body.text, s.items()]).toEqual([200, 'Lamp for Rope', ['1 Rope']]);
    const again = await s.take(res.body.trade.id);
    expect([again.status, again.body.error, s.items()]).toEqual([409, BARTER_ERRORS.GONE, ['1 Rope']]);
  });

  it('is refused whole when an item is gone since, or it is no counter-offer of this market', async () => {
    const s = await scene();
    const [lamp, other] = [s.own(), s.own()];
    host({ decision: 'counter', line: '[EXAMPLE] Rope.', goods: [2] });
    const { trade } = (await s.send({ give: [{ inventoryId: other, quantity: 1 }, { inventoryId: lamp, quantity: 1 }], want: { key: 'gear:star map' } })).body;
    sql().prepare('DELETE FROM character_inventory WHERE id = ?').run(lamp);
    const res = await s.take(trade.id);
    expect([res.status, res.body.error, s.items(), s.ledger()]).toEqual([409, BARTER_ERRORS.CHANGED, ['1 Lamp'], []]);
    expect((await s.take(uuidv4())).body.error).toBe(BARTER_ERRORS.GONE);
    expect((await s.take('x')).status).toBe(400);
    const stranger = await scene();
    expect((await stranger.take(trade.id)).body.error).toBe(BARTER_ERRORS.GONE);
    await nightMarketService.close(s.campaignId);
    expect((await s.take(trade.id)).body.error).toBe(BARTER_ERRORS.NO_MARKET);
  });
});

describe('what was offered stays what was offered', () => {
  const lot = { key: 'unpriced:ammunition:boom', name: 'Boom', category: 'ammunition' };
  const shoot = (id: string, rounds: number) => sql().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ ammo_type: 'rifle', rounds_per_unit: rounds }), id);

  it('a lot that lost rounds since is another offer, for a counter-offer and for a yes', async () => {
    const s = await scene();
    const boom = s.own({ ...lot, data: { ammo_type: 'rifle', rounds_per_unit: 10 } });
    const ask = host({ decision: 'counter', line: '[EXAMPLE] Rope.', goods: [2] });
    const first = (await s.offer(boom)).body.trade;
    expect(first.offered).toEqual(['Boom (10 rounds, rifle)']);
    shoot(boom, 2);
    const res = await s.take(first.id);
    expect([res.status, res.body.error, s.items(), s.ledger()]).toEqual([409, BARTER_ERRORS.CHANGED, ['1 Boom'], []]);
    expect(s.sheet().living?.events ?? []).toEqual([]);
    // Nor is the old answer one to the new offer
    expect((await s.offer(boom)).body.trade.id).not.toBe(first.id);
    expect(ask).toHaveBeenCalledTimes(2);
    vi.spyOn(barterService['llm'], 'complete').mockImplementation(async () => { shoot(boom, 1); return { text: '{"decision":"accept","line":"Deal."}' } as never; });
    const yes = await s.send({ give: [{ inventoryId: boom, quantity: 1 }], want: { key: 'gear:rope' } });
    expect([yes.status, yes.body.error, s.items()]).toEqual([409, BARTER_ERRORS.CHANGED, ['1 Boom']]);
  });

  it('a counter-offer of plain bullets from before calibres can still be taken (#597)', async () => {
    const s = await scene();
    vi.spyOn(gameDataService, 'getItemByKey').mockReturnValue({ item: { name: 'A', cost: 10, cost_unit: 'per_10_units', compatible_ammo_types: ['bullet'] }, catalogCategory: 'ammunition' } as never);
    const { text } = inventoryService.barter(s.id, [{ inventoryId: s.own(), quantity: 1 }], [{ key: 'ammunition:a', name: 'A', ammo_type: 'bullet' }]);
    expect(text).toBe('Lamp for A (bullet)');
  });

  it('nothing is traded when the GM took over while the host was thinking', async () => {
    const s = await scene();
    const lamp = s.own();
    vi.spyOn(barterService['llm'], 'complete').mockImplementation(async () => { vi.spyOn(inventoryService, 'isGmControlled').mockReturnValue(true); return { text: '{"decision":"accept","line":"Deal."}' } as never; });
    const res = await s.offer(lamp);
    expect([res.status, res.body.error, s.items()]).toEqual([409, CONTROL_ERRORS.GM, ['1 Lamp']]);
  });

  it('an implant with a shield and a loose shield can be offered in either order', async () => {
    const s = await scene();
    const shield = { key: 'armor:pop', name: 'Pop', category: 'armor' };
    const option = s.own({ key: 'cyberware:popup', name: 'Popup', category: 'cyberware', data: { came_with: true } });
    const loose = s.own({ ...shield, data: { hp: 10 } });
    const bought = s.own({ ...shield, data: { hp: 10, in_cyberware: option } });
    sql().prepare('UPDATE character_inventory SET purchase_price = 100 WHERE id = ?').run(bought);
    host({ decision: 'decline', line: '[EXAMPLE] No.' });
    for (const ids of [[option, loose], [loose, option]]) {
      const res = await s.send({ give: ids.map((inventoryId) => ({ inventoryId, quantity: 1 })), want: { key: 'gear:rope' } });
      expect([res.status, res.body.trade?.offered]).toEqual([200, ['Pop', 'Popup']]);
    }
  });
});

describe('no trade', () => {
  it('a refusal, an unclear answer and no answer change nothing; only the first is kept', async () => {
    const s = await scene();
    const lamp = s.own();
    host(new Error('[EXAMPLE] down'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failed = await s.offer(lamp);
    expect([failed.status, failed.body.error]).toEqual([503, BARTER_ERRORS.NO_ANSWER]);
    for (const answer of ['no json', { decision: 'counter', line: 'x', goods: [99] }]) {
      vi.restoreAllMocks(); host(answer);
      const res = await s.offer(lamp);
      expect([res.status, res.body.error]).toEqual([409, BARTER_ERRORS.UNCLEAR]);
    }
    expect(await s.trades()).toEqual([]);
    vi.restoreAllMocks(); host({ decision: 'decline', line: '[EXAMPLE] No.' });
    expect((await s.offer(lamp)).body.trade.decision).toBe('decline');
    expect([s.items(), (await s.trades()).length, s.ledger()]).toEqual([['1 Lamp'], 1, []]);
    expect((await s.take((await s.trades())[0].id)).body.error).toBe(BARTER_ERRORS.GONE);
  });

  it('is refused before anybody asks the host', async () => {
    const s = await scene();
    const lamp = s.own();
    const ask = host({ decision: 'accept', line: '[EXAMPLE] Deal.' });
    const refused = async (res: { status: number; body: { error: string } }, status: number, error?: string) => { expect([res.status, error ?? res.body.error]).toEqual([status, res.body.error]); };
    await refused(await s.offer(lamp, 2), 400, SALE_ERRORS.QUANTITY);
    await refused(await s.offer(lamp, 1, 'gear:lamp'), 400, NIGHT_MARKET_ERRORS.NOT_ON_SHELVES);
    await refused(await s.offer(uuidv4()), 404);
    await refused(await s.offer((await scene()).own()), 404);
    await refused(await s.send({ give: [{ inventoryId: lamp, quantity: 1 }], want: { key: 'gear:star map' }, accept: true }), 400, BARTER_ERRORS.INVALID);
    await refused(await s.offer(s.own({ key: 'armor:x', name: 'Shield', category: 'armor', data: { hp: 10, current_hp: 0 } })), 409, BARTER_ERRORS.BROKEN);
    const chrome = s.own({ key: 'cyberware:x', name: 'Chrome', category: 'cyberware' });
    sql().prepare('UPDATE character_inventory SET equipped = 1 WHERE id = ?').run(chrome);
    await refused(await s.offer(chrome), 400);
    const street = await scene({ market: false });
    await refused(await street.offer(street.own()), 409, BARTER_ERRORS.NO_MARKET);
    expect(ask).not.toHaveBeenCalled();
    encounterService.start(s.campaignId);
    await refused(await s.offer(lamp), 409, DECK_ERRORS.TIME_IN_COMBAT);
    vi.spyOn(inventoryService, 'isGmControlled').mockReturnValue(true);
    await refused(await s.offer(lamp), 409, CONTROL_ERRORS.GM);
    await refused(await s.take(uuidv4()), 409, CONTROL_ERRORS.GM);
    expect(ask).not.toHaveBeenCalled();
  });

  it('a host hears one offer at a time and only so many; a market that closed meanwhile trades nothing', async () => {
    const s = await scene();
    const lamp = s.own({ quantity: 50 });
    let answer: (v: unknown) => void = () => undefined;
    const ask = vi.spyOn(barterService['llm'], 'complete').mockImplementation(() => new Promise((r) => { answer = r as never; }));
    const first = s.offer(lamp).then((r) => r);
    await vi.waitFor(() => expect(ask).toHaveBeenCalled());
    expect((await s.offer(lamp, 2)).body.error).toBe(BARTER_ERRORS.BUSY);
    await nightMarketService.close(s.campaignId);
    answer({ text: '{"decision":"accept","line":"Deal."}' });
    expect([(await first).body.error, s.items()]).toEqual([BARTER_ERRORS.NO_MARKET, ['50 Lamp']]);

    const t = await scene();
    const many = t.own({ quantity: 50 });
    vi.restoreAllMocks(); host({ decision: 'decline', line: '[EXAMPLE] No.' });
    for (let n = 1; n <= BARTER_LIMITS.offers; n++) expect((await t.offer(many, n)).status).toBe(200);
    expect((await t.offer(many, 40)).body.error).toBe(BARTER_ERRORS.ENOUGH);
    expect((await t.offer(many, 1)).body.trade.decision).toBe('decline');
  });
});

it('ammunition is offered per type, and what has no price or is a per-room vehicle not at all', () => {
  vi.spyOn(gameDataService, 'getItemByKey').mockImplementation(((key: string) => ({
    'ammunition:a': { item: { name: 'A', cost: 10, cost_unit: 'per_10_units', compatible_ammo_types: ['bullet', 'arrow'] }, catalogCategory: 'ammunition' },
    'gear:free': { item: { name: 'F' }, catalogCategory: 'gear' },
    'vehicles:room': { item: { name: 'R', cost: 5, per_room: true }, catalogCategory: 'vehicles' },
  } as Record<string, unknown>)[key]) as never);
  expect(inventoryService.goodsOf('ammunition:a').map((g) => [g.ammo_type, g.price]).sort()).toEqual(['arrow', 'heavy_pistol', 'medium_pistol', 'rifle', 'very_heavy_pistol'].map((t) => [t, 10]));
  expect(['gear:free', 'vehicles:room', 'gear:none'].map((k) => inventoryService.goodsOf(k))).toEqual([[], [], []]);
});

it('#614: loaded rounds are no part of a trade, whatever stands first in it', async () => {
  const s = await scene();
  const gun = s.own({ key: 'weapons:pipe gun', name: 'Pipe Gun', category: 'weapons' });
  const rounds = s.own({ key: 'ammunition:basic', name: 'Basic', category: 'ammunition', quantity: 4, data: { ammo_type: 'rifle', rounds_per_unit: 1, in_weapon: gun } });
  const lamp = { key: 'gear:lamp', name: 'Lamp' };
  for (const ids of [[rounds, gun], [gun, rounds]]) {
    expect(() => inventoryService.barter(s.id, ids.map((inventoryId) => ({ inventoryId, quantity: inventoryId === rounds ? 4 : 1 })), [lamp])).toThrow(MAGAZINE_ERRORS.LOADED);
  }
  expect(s.items()).toEqual(['4 Basic', '1 Pipe Gun']);
});

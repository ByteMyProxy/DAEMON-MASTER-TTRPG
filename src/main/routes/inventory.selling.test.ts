// #621: selling gear through the route. Invented [EXAMPLE] rows.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, llmClient, chatService, encounterService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { updateJson } from '../utils/json.js';
import { SYN_ECONOMY } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { setDiceSource } from '../../shared/dice/index.js';
import { LUCK_ERRORS } from '../../shared/rules/luck.js';
import { MARKET_ERRORS } from '../../shared/rules/market.js';
import { OPPOSED_ERRORS } from '../../shared/dice/opposed.js';
import { DECK_ERRORS } from '../../shared/netrunning/deck.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { SALE_ERRORS } from '../../shared/rules/selling.js';

const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const HOUR = { name: 'Professional Services, [EXAMPLE] Fair', kind: 'service', cost: 60, per: 'hour' };
const LAMP = { name: '[EXAMPLE] Lamp', category: 'Tools', cost: 200, availability: 'expensive', description: '[EXAMPLE]' };
const load = (economy: readonly object[]) => { fs.writeFileSync(coreFile, JSON.stringify({ economy, gear: [LAMP], skills: [{ name: 'Trading', stat: 'COOL', category: 'Social', description: '[EXAMPLE]' }] })); gameDataService.reloadGameData(); };
beforeAll(() => { fs.mkdirSync(path.dirname(coreFile), { recursive: true }); load([...SYN_ECONOMY, HOUR]); });
afterAll(() => { fs.rmSync(coreFile, { force: true }); gameDataService.reloadGameData(); });
afterEach(() => { setDiceSource(null); vi.restoreAllMocks(); });

const sql = () => db.getDatabase();
async function scene(over: object = {}, npc: object = {}) {
  const base = { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ COOL: 6, LUCK: 6 }), cyberware: [], gear: [], weapons: [], ...over };
  const lib = (await request(app).post('/api/characters').send({ data: base })).body as { id: string; data: never };
  const { id: campaignId } = await campaignManager.create({ name: 'Selling', tone: 'gritty' });
  await campaignManager.assignCharacter(campaignId, lib.data, lib.id);
  const { id } = sql().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string };
  sql().prepare('UPDATE character_money SET balance = 100 WHERE character_id = ?').run(id);
  const addNpc = (o: object) => {
    const n = { id: uuidv4(), role: 'Fixer', rank: 4, stats: { COOL: 6 }, skills: { Trading: 2 }, ...o };
    sql().prepare("INSERT INTO npcs (id, campaign_id, name, role, role_ability_rank, stats, skills, relationship, first_met, created_at, updated_at) VALUES (?, ?, '[EXAMPLE] Marlo', ?, ?, ?, ?, 'neutral', 'here', 'now', 'now')")
      .run(n.id, campaignId, n.role, n.rank, JSON.stringify(n.stats), JSON.stringify(n.skills));
    return n.id;
  };
  const own = (o: object = {}) => {
    const r = { id: uuidv4(), key: `gear:${LAMP.name}`, name: LAMP.name, category: 'gear', data: {}, price: null as number | null, quantity: 1, ...o };
    sql().prepare("INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, equipped, purchase_price, acquired_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, '2026-01-01')")
      .run(r.id, id, r.key, r.name, r.category, JSON.stringify(r.data), r.quantity, r.price);
    return r.id;
  };
  const fixer = addNpc(npc);
  return {
    campaignId, id, fixer, addNpc, own,
    sell: (body: object) => request(app).post(`/api/inventory/${id}/sell`).send(body),
    direct: (item: string, body: object = {}) => request(app).post(`/api/inventory/${id}/sell`).send({ inventoryId: item, route: 'direct', npc_id: fixer, cut: 7, ...body }),
    has: (item: string) => sql().prepare('SELECT 1 FROM character_inventory WHERE id = ?').get(item) !== undefined,
    money: () => (sql().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(id) as { balance: number }).balance,
    ledger: () => sql().prepare("SELECT type, amount, balance_after FROM character_transactions WHERE character_id = ? AND type IN ('sell', 'purchase') AND description NOT LIKE '%reation%' ORDER BY rowid").all(id),
    sheet: () => JSON.parse((sql().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data),
  };
}
/** The next d10s in order: the character's, then the Fixer's. */
const dice = (...rolls: number[]) => { const q = [...rolls]; setDiceSource(() => q.shift() ?? 5); };

describe('a direct sale', () => {
  it('a win pays the listed cost, although nothing was recorded for the row', async () => {
    const s = await scene();
    const lamp = s.own();
    dice(9, 2); // 6 + 0 + 9 against 6 + 2 + 4 + 2
    const res = await s.direct(lamp);
    expect([res.status, res.body]).toEqual([200, expect.objectContaining({ route: 'direct', base: 200, eb: 200, newBalance: 300, haggle: expect.objectContaining({ won: true, player: expect.objectContaining({ total: 15 }), fixer: expect.objectContaining({ total: 14, operator: 4 }) }) })]);
    expect([s.has(lamp), s.money(), s.ledger()]).toEqual([false, 300, [{ type: 'sell', amount: 200, balance_after: 300 }]]);
    expect(s.sheet().living.events.at(-1)).toMatchObject({ kind: 'sale', eb: 200, name: res.body.text });
  });

  it('a tie is the Fixer\'s, who pays the cut less', async () => {
    const s = await scene();
    dice(8, 2);
    expect((await s.direct(s.own({ quantity: 2, price: 1 }))).body).toMatchObject({ base: 400, eb: 372, cut: 7, newBalance: 472, haggle: { won: false } });
  });

  it('a Facedown the character lost to that Fixer costs 2 on the haggle (#626)', async () => {
    const s = await scene();
    const fear = (npc_id: string) => encounterService.facedowns.write(s.campaignId, { fears: [{ id: 'f', by: 'player', name: '[EXAMPLE] Marlo', npc_id, at: '2026-01-01' }] });
    fear(s.fixer);
    dice(9, 5);
    expect((await s.direct(s.own())).body.haggle).toMatchObject({ player: { total: 13 } });
    fear(uuidv4()); // somebody else of that name
    dice(9, 5);
    expect((await s.direct(s.own())).body.haggle).toMatchObject({ player: { total: 15 } });
  });

  it('a haggle is talking: an injury of the character that makes speech hard counts (#532)', async () => {
    const s = await scene();
    await updateJson<{ character?: object }>(path.join(getDataDir(), 'campaigns', s.campaignId, 'world-state.json'), (w) => ({ ...w, character: { ...w.character!, critical_injuries: [
      { name: '[EXAMPLE] Jaw', effect: '-3 to all Actions involving speech.', treated: false, body_part: 'head', roll: 4, quick_fix: 'N/A', treatment: 'N/A', death_save_penalty: 0 },
    ] } }), {}, getDataDir());
    dice(9, 5);
    expect((await s.direct(s.own())).body.haggle).toMatchObject({ player: { total: 12 } });
  });

  it('both Operator ranks count when a Fixer sells to a Fixer', async () => {
    const s = await scene({ role: 'Fixer' });
    dice(8, 2);
    expect((await s.direct(s.own())).body.haggle).toMatchObject({ won: true, player: { total: 18, operator: 4 }, fixer: { total: 14, operator: 4 } });
  });

  it('an older Role as a Fixer counts with its own rank (#503)', async () => {
    const s = await scene();
    const gains = (n: number) => Array.from({ length: n }, () => ({}));
    sql().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify({ ...s.sheet(), role_ranks: [{ role: 'Fixer', gains: gains(6) }, { role: 'Solo', gains: gains(4) }] }), s.id);
    dice(8, 2);
    expect((await s.direct(s.own())).body.haggle).toMatchObject({ player: { operator: 6 }, fixer: { operator: 4 } });
  });

  it('the cut has to be one a Fixer of that rank takes', async () => {
    const s = await scene();
    const lamp = s.own();
    for (const cut of [6, 8, 23]) expect((await s.direct(lamp, { cut })).body.error).toBe(SALE_ERRORS.CUT);
    const boss = s.addNpc({ rank: 9 });
    dice(2, 9);
    expect((await s.direct(lamp, { npc_id: boss, cut: 20 })).body).toMatchObject({ eb: 160 });
  });

  it('Luck counts, and a refused sale costs none', async () => {
    const s = await scene();
    const [lamp, odd] = [s.own(), s.own({ key: 'unpriced:gear:[EXAMPLE] Odd', name: '[EXAMPLE] Odd' })];
    const left = s.sheet().current_luck;
    expect((await s.direct(odd, { luck_spent: 2 })).body.error).toBe(SALE_ERRORS.NO_PRICE);
    expect((await s.direct(lamp, { luck_spent: 9 })).body.error).toBe(LUCK_ERRORS.TOO_MUCH);
    expect((await s.direct(lamp, { luck_spent: -1 })).body.error).toBe(LUCK_ERRORS.INVALID);
    expect([s.sheet().current_luck, s.has(lamp), s.money()]).toEqual([left, true, 100]);
    dice(6, 2);
    expect((await s.direct(lamp, { luck_spent: 3 })).body.haggle).toMatchObject({ won: true, player: { total: 15, modifier: 3 } });
    expect(s.sheet().current_luck).toBe(left - 3);
  });

  it('the GM\'s numbers stand in for what the Fixer has not, never for what they have', async () => {
    const s = await scene({}, { stats: {}, skills: {} });
    const lamp = s.own();
    expect((await s.direct(lamp)).body.error).toBe(OPPOSED_ERRORS.NO_STAT);
    dice(9, 2);
    expect((await s.direct(lamp, { cool: 5, trading: 3 })).body.haggle.fixer).toMatchObject({ stat: 5, skill: 3, total: 14 });
    const known = s.addNpc({});
    expect((await s.direct(s.own(), { npc_id: known, cool: 1, trading: 0 })).body.haggle.fixer).toMatchObject({ stat: 6, skill: 2 });
  });

  it('refuses a contact who is no Fixer, one without a rank and one of another campaign', async () => {
    const s = await scene();
    const other = await scene();
    const lamp = s.own();
    expect((await s.direct(lamp, { npc_id: s.addNpc({ role: 'Tech' }) })).body.error).toBe(MARKET_ERRORS.NOT_A_FIXER);
    expect((await s.direct(lamp, { npc_id: s.addNpc({ rank: null }) })).body.error).toBe(SALE_ERRORS.NO_RANK);
    expect((await s.direct(lamp, { npc_id: other.fixer })).status).toBe(404);
    expect((await s.direct(other.own())).status).toBe(404);
    expect([s.has(lamp), s.money()]).toEqual([true, 100]);
  });
});

describe('consignment', () => {
  it('pays the listed cost and charges the fee, as two ledger lines, without a roll', async () => {
    const s = await scene();
    const lamp = s.own();
    const res = await s.sell({ inventoryId: lamp, route: 'consignment', npc_id: s.fixer, hours: 1.5 });
    expect([res.status, res.body]).toEqual([200, expect.objectContaining({ base: 200, fee: 90, eb: 110, newBalance: 210 })]);
    expect(res.body.haggle).toBeUndefined();
    expect(s.ledger()).toEqual([{ type: 'sell', amount: 200, balance_after: 300 }, { type: 'purchase', amount: -90, balance_after: 210 }]);
  });
  it('refuses an unknown rate and a fee above the price', async () => {
    const s = await scene();
    const lamp = s.own();
    const by = (body: object) => s.sell({ inventoryId: lamp, route: 'consignment', npc_id: s.fixer, ...body });
    expect((await by({ hours: 1, rate: '[EXAMPLE] Guide, Per Hour' })).body.error).toBe(SALE_ERRORS.RATE);
    expect((await by({ hours: 4 })).body.error).toBe(SALE_ERRORS.FEE);
    expect([s.has(lamp), s.money()]).toEqual([true, 100]);
  });
});

describe('what is sold', () => {
  it('nobody pays for a broken item; it can be thrown away', async () => {
    const s = await scene();
    const shield = s.own({ key: 'armor:[EXAMPLE] Lid', name: '[EXAMPLE] Lid', category: 'armor', data: { hp: 10, current_hp: 0 }, price: 100 });
    const eye = s.own({ key: 'cyberware:[EXAMPLE] Eye', name: '[EXAMPLE] Eye', category: 'cyberware', data: { destroyed: true }, price: 100 });
    for (const item of [shield, eye]) {
      expect((await s.direct(item)).body.error).toBe(SALE_ERRORS.BROKEN);
      expect((await s.sell({ inventoryId: item, route: 'consignment', npc_id: s.fixer, hours: 1 })).body.error).toBe(SALE_ERRORS.BROKEN);
      expect((await request(app).get(`/api/inventory/${s.id}/items/${item}/price`)).body).toEqual({ name: item === shield ? '[EXAMPLE] Lid' : '[EXAMPLE] Eye', quantity: 1, lot: null, price: 100, broken: true });
      expect((await s.sell({ inventoryId: item, route: 'discard' })).body).toMatchObject({ eb: 0, newBalance: 100 });
    }
  });
  it('some of a stack: the rest stays, and the GM\'s value is for one', async () => {
    const s = await scene();
    const [lamps, odd] = [s.own({ quantity: 3 }), s.own({ key: 'unpriced:gear:[EXAMPLE] Odd', name: '[EXAMPLE] Odd', quantity: 3 })];
    const left = (id: string) => (sql().prepare('SELECT quantity FROM character_inventory WHERE id = ?').get(id) as { quantity: number } | undefined)?.quantity;
    expect((await request(app).get(`/api/inventory/${s.id}/items/${lamps}/price`)).body).toEqual({ name: '[EXAMPLE] Lamp', quantity: 3, lot: null, price: 200, broken: false });
    dice(9, 1);
    expect((await s.direct(lamps, { quantity: 1 })).body).toMatchObject({ base: 200, eb: 200 });
    expect((await s.direct(lamps, { quantity: 3, luck_spent: 1 })).body.error).toBe(SALE_ERRORS.QUANTITY);
    for (const quantity of [0, -1, 1.5, '1', null]) expect((await s.direct(lamps, { quantity })).body.error).toBe(SALE_ERRORS.INVALID);
    expect([left(lamps), s.money()]).toEqual([2, 300]);
    expect((await s.sell({ inventoryId: lamps, route: 'discard', quantity: 1 })).body.text).toBe('[EXAMPLE] Lamp is gone');
    expect(left(lamps)).toBe(1);
    dice(9, 1);
    expect((await s.direct(odd, { quantity: 2, value: 50 })).body).toMatchObject({ base: 100, text: expect.stringContaining('2× [EXAMPLE] Odd') });
    dice(9, 1);
    expect((await s.direct(odd, { value: 50 })).body).toMatchObject({ base: 50 });
    expect(left(odd)).toBeUndefined();
  });
  it('a loaded round is refused before any Luck is spent, and a loaded weapon of a stack keeps its rounds', async () => {
    const s = await scene();
    const gun = s.own({ quantity: 2 });
    const round = s.own({ key: 'ammunition:[EXAMPLE] Shot', name: '[EXAMPLE] Shot', category: 'ammunition', data: { ammo_type: 'bullet', rounds_per_unit: 1, in_weapon: gun }, price: 1 });
    const luck = s.sheet().current_luck;
    expect((await s.direct(round, { luck_spent: 2 })).body.error).toBe(MAGAZINE_ERRORS.LOADED);
    expect(s.sheet().current_luck).toBe(luck);
    await s.sell({ inventoryId: gun, route: 'discard', quantity: 1 });
    expect(sql().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(round)).toMatchObject({ item_data: expect.stringContaining(gun) });
  });
  it('says how many rounds a lot has, and sells nothing for nothing', async () => {
    const s = await scene();
    const shots = s.own({ key: 'ammunition:[EXAMPLE] Shot', name: '[EXAMPLE] Shot', category: 'ammunition', data: { ammo_type: 'bullet', rounds_per_unit: 10 }, price: 0, quantity: 3 });
    expect((await request(app).get(`/api/inventory/${s.id}/items/${shots}/price`)).body).toEqual({ name: '[EXAMPLE] Shot (10 rounds, bullet)', quantity: 3, lot: 10, price: 0, broken: false });
    expect((await s.direct(shots)).body.error).toBe(SALE_ERRORS.WORTHLESS);
  });
  it('an option goes with its shield, so a destroyed one breaks the sale', async () => {
    const s = await scene();
    const arm = s.own({ key: 'cyberware:[EXAMPLE] Popup', name: '[EXAMPLE] Popup', category: 'cyberware', data: { came_with: true }, price: 500 });
    s.own({ key: 'armor:[EXAMPLE] Lid', name: '[EXAMPLE] Lid', category: 'armor', data: { hp: 10, current_hp: 0, in_cyberware: arm }, price: 100 });
    expect((await s.direct(arm)).body.error).toBe(SALE_ERRORS.BROKEN);
    // A good one the player paid for does not cover for it: the option's own leaves, wherever it is
    sql().prepare("UPDATE character_inventory SET item_data = '{\"hp\":10,\"current_hp\":0}', purchase_price = NULL WHERE character_id = ? AND item_category = 'armor'").run(s.id);
    s.own({ key: 'armor:[EXAMPLE] Lid', name: '[EXAMPLE] Lid', category: 'armor', data: { hp: 10, in_cyberware: arm }, price: 100 });
    expect((await s.direct(arm)).body.error).toBe(SALE_ERRORS.BROKEN);
  });
  it('the GM says the value only where the catalog has none', async () => {
    const s = await scene();
    const [lamp, odd] = [s.own(), s.own({ key: 'unpriced:gear:[EXAMPLE] Odd', name: '[EXAMPLE] Odd' })];
    expect((await s.direct(lamp, { value: 9000 })).body.error).toBe(SALE_ERRORS.PRICED);
    dice(9, 1);
    expect((await s.direct(odd, { value: 1000 })).body).toMatchObject({ base: 1000 });
  });
  it('not in a fight; nothing without the rows', async () => {
    const s = await scene();
    const lamp = s.own();
    encounterService.start(s.campaignId);
    expect((await s.direct(lamp)).body.error).toBe(DECK_ERRORS.TIME_IN_COMBAT);
    encounterService.end(s.campaignId);
    load([]);
    try {
      expect((await s.direct(lamp)).body.error).toBe(SALE_ERRORS.NO_TABLE);
      expect((await s.sell({ inventoryId: lamp, route: 'consignment', npc_id: s.fixer, hours: 1 })).body.error).toBe(SALE_ERRORS.NO_TABLE);
    } finally { load([...SYN_ECONOMY, HOUR]); }
  });
});

it('the GM knows what a Fixer takes and hears of a sale', async () => {
  const s = await scene();
  await s.direct(s.own());
  const session = (await request(app).post('/api/sessions/start').send({ campaign_id: s.campaignId })).body.id;
  vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
  vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => ({
    promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
  }));
  const prompt = vi.spyOn(chatService, 'buildSystemPrompt');
  await request(app).post(`/api/chat/${s.campaignId}/message`).send({ session_id: session, content: 'I look around.' });
  const world = JSON.parse(prompt.mock.calls[0][3] as string);
  expect(world.selling).toEqual({ fixer_cut_percent: { 'rank 1-8': '7%', 'rank 9-10': '7% to 23%' }, fixer_hour: { [HOUR.name]: 60 } });
  expect(JSON.stringify(world.just_happened ?? world.character)).toContain('Sold');
});

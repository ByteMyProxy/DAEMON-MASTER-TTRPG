// #607: melee and ranged weapons in Poor and Excellent quality, through the real app and SQLite (Core Rulebook PDF p.343). Invented
// [EXAMPLE] prices: 40eb -> 15eb / 90eb, 80eb -> 25eb / 620eb.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { app, barterService, campaignManager, combatService, db, gameDataService, inventoryService, nightMarketService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY, SYN_WEAPON_EXOTIC, SYN_WEAPON_MELEE_MEDIUM, SYNTHETIC_CORE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { WEAPON_QUALITY_ERRORS } from '../../shared/data/weaponQuality.js';
import { MARKET_ERRORS } from '../../shared/rules/market.js';
import { BARTER_ERRORS } from '../../shared/rules/barter.js';
import { SALE_ERRORS } from '../../shared/rules/selling.js';
import { CREATION_ERRORS } from '../../shared/schemas/moneyLimits.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import type { CombatResult } from '../../shared/types/combat.js';

const BATON = 'weapons:practice baton';
const SIDEARM = 'weapons:training sidearm';
const SHELF = SYN_ECONOMY.map((r) => (r.kind === 'market-stock' && r.goods === '[EXAMPLE] Lamps' ? { ...r, entries: r.entries.map((e, i) => (i < 2 ? { ...e, text: ['Practice Baton 9eb', 'Pocket Lamp 9eb'][i] } : e)) } : r));
function load({ table = true } = {}) {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { skills: [...SYNTHETIC_CORE.skills, { name: 'Trading', stat: 'COOL', category: 'Social', description: '[EXAMPLE]' }], weapons: [...SYNTHETIC_CORE.weapons, SYN_WEAPON_EXOTIC], economy: table ? SHELF : SHELF.filter((r) => r.kind !== 'weapon-quality') } as never);
  gameDataService.reloadGameData();
}
beforeAll(() => load());
beforeEach(() => load());
afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const base = (over: object = {}) => ({ name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ DEX: 8, REF: 8 }), cyberware: [], gear: [], weapons: [], ...over });

async function scene(money = 5000) {
  const lib = ok(await post('/api/characters', { data: base() }), 201).body as { id: string; data: never };
  const { id: campaign } = await campaignManager.create({ name: 'Quality', tone: 'gritty' });
  await campaignManager.assignCharacter(campaign, lib.data, lib.id);
  const c = campaignManager.getCampaignCharacterId(campaign)!;
  db.getDatabase().prepare('INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)').run(c, money, 'now');
  const fixer = async (rank: number) => ok(await post(`/api/campaigns/${campaign}/npcs`, { name: '[EXAMPLE] Rook', relationship: 'neutral', first_met: '2045-01-01', role: 'Fixer', role_ability_rank: rank, stats: { COOL: 5 } }), 201).body.id as string;
  const buy = (line: object, more: object = {}) => post(`/api/inventory/${c}/checkout`, { items: [{ itemKey: BATON, quantity: 1, ...line }], source: 'street', ...more });
  const rows = () => inventoryService.getInventory(c);
  const own = async (quality?: string, key = BATON) => ok(await buy({ itemKey: key, ...(quality ? { quality } : {}) }), 201).body.items[0].id as string;
  return { campaign, c, fixer, buy, rows, own, money: () => inventoryService.getBalance(c), data: (id: string) => JSON.parse(rows().find((r) => r.id === id)!.item_data!) };
}

describe('at the checkout', () => {
  it('a Poor and an Excellent weapon cost what the table says, and keep their quality', async () => {
    const s = await scene();
    for (const [quality, cost] of [[undefined, 40], ['poor', 15], ['excellent', 90]] as const) {
      const before = s.money();
      const id = await s.own(quality);
      expect([before - s.money(), s.rows().find((r) => r.id === id)!.purchase_price]).toEqual([cost, cost]);
      expect(s.data(id)).toMatchObject({ quality: quality ?? 'average', cost });
      expect(s.rows().find((r) => r.id === id)!.item_key).toBe(BATON);
    }
  });

  it.each([
    ['an exotic', { itemKey: 'weapons:[example] glow repeater' }, WEAPON_QUALITY_ERRORS.NOT_OFFERED],
    ['something else', { itemKey: 'gear:pocket lamp' }, WEAPON_QUALITY_ERRORS.NOT_OFFERED],
    ['a price the table does not have', { itemKey: `weapons:${SYN_WEAPON_MELEE_MEDIUM.name.toLowerCase()}` }, WEAPON_QUALITY_ERRORS.NOT_OFFERED],
  ])('%s has no other quality', async (_what, line, text) => {
    const s = await scene();
    const res = await s.buy({ ...line, quality: 'excellent' });
    expect([res.status, res.body.error, s.money(), s.rows().length]).toEqual([400, text, 5000, 0]);
  });

  it('without the table there is only the standard one', async () => {
    const s = await scene();
    load({ table: false });
    expect((await s.buy({ quality: 'poor' })).body.error).toBe(WEAPON_QUALITY_ERRORS.NO_TABLE);
    ok(await s.buy({}), 201);
  });

  it.each([{ quality: 'average' }, { quality: 'legendary' }, { quality: null }, { quality: 'poor', cost: 1 }])('refuses %j', async (line) => {
    const s = await scene();
    expect([(await s.buy(line)).status, s.money()]).toEqual([400, 5000]);
  });

  it('the limit goes by the price of the quality: Excellent needs a Fixer (#619)', async () => {
    const s = await scene();
    ok(await s.buy({ itemKey: SIDEARM }), 201);
    expect((await s.buy({ itemKey: SIDEARM, quality: 'excellent' })).body.error).toBe(MARKET_ERRORS.STREET);
    ok(await s.buy({ itemKey: SIDEARM, quality: 'excellent' }, { npc_id: await s.fixer(6) }), 201);
  });
});

describe('in a fight', () => {
  async function fight(quality?: string) {
    const s = await scene();
    const weapon = await s.own(quality);
    inventoryService.setEquipped(s.c, weapon, true);
    ok(await post('/api/game/encounter', { campaign_id: s.campaign }), 201);
    ok(await post(`/api/game/encounter/${s.campaign}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 3, BODY: 6 }, hp_max: 50, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } } }), 201);
    const e = ok(await request(app).get(`/api/game/encounter/${s.campaign}`)).body.encounter;
    const [player, npc] = ['player', 'npc'].map((k) => e.combatants.find((x: { kind: string }) => x.kind === k).id);
    const hit = (...values: number[]): Promise<CombatResult> => combatService.resolveAttack(s.campaign, { encounterId: e.id, attackerId: player, targetId: npc, attackKind: 'melee', inReach: true, modifiers: [], location: 'body', dodge: false, weaponInventoryId: weapon } as never, () => values.shift() ?? 2);
    return { s, weapon, hit };
  }

  it('Excellent adds 1, though the catalog row says average', async () => {
    const [plain, fine] = [await fight(), await fight('excellent')];
    const quality = (r: CombatResult) => r.attack.applied_modifiers?.filter((m) => m.source === 'quality').map((m) => m.value);
    expect(quality(await plain.hit(5, 5))).toEqual([]);
    expect(quality(await fine.hit(5, 5))).toEqual([1]);
  });

  it('Poor jams on a natural 1, a standard one does not', async () => {
    const [plain, junk] = [await fight(), await fight('poor')];
    await plain.hit(5, 1);
    expect((await junk.hit(5, 1)).weapon_jammed).toBe(true);
    expect([plain.s.data(plain.weapon).jammed, junk.s.data(junk.weapon).jammed]).toEqual([undefined, true]);
  });
});

describe('sold and traded', () => {
  it('is worth the price of its quality, and the GM and the sale name it', async () => {
    const s = await scene();
    const npc_id = await s.fixer(4);
    const [fine, junk] = [await s.own('excellent'), await s.own('poor')];
    const sell = (inventoryId: string) => post(`/api/inventory/${s.c}/sell`, { inventoryId, route: 'direct', npc_id, cut: 7 });
    const res = ok(await sell(fine));
    expect([res.body.base, res.body.text]).toEqual([90, expect.stringContaining('Practice Baton (Excellent Quality)')]);
    const gm = projectInventoryForGM(s.rows(), cachedCyberwareLookup(gameDataService.getCyberware()), undefined, undefined, undefined, undefined);
    expect(gm.find((i) => i.item_name.startsWith('Practice Baton'))).toMatchObject({ quality: 'poor' });
    // The price it was bought for counts when the catalog has none for it today
    load({ table: false });
    expect(ok(await sell(junk)).body.base).toBe(15);
  });

  async function atMarket() {
    const s = await scene();
    const session = await post('/api/sessions/start', { campaign_id: s.campaign });
    const message = uuidv4();
    db.getDatabase().prepare("INSERT INTO messages (id, campaign_id, session_id, role, content, created_at) VALUES (?, ?, ?, 'assistant', ?, ?)")
      .run(message, s.campaign, session.body.id, '<!--NIGHT_MARKET {"host":"[EXAMPLE] Rook","place":"[EXAMPLE] Pier","hours":9,"password":true} NIGHT_MARKET-->', new Date(Date.now() + 1000).toISOString());
    const rolls = [1, 2, 2, 1, 2, 1, 6];
    await nightMarketService.enter(s.campaign, message, { by: 'password' }, (min) => rolls.shift() ?? min);
    const at = `/api/game/night-market/${s.campaign}/trade`;
    const host = (answer: object) => vi.spyOn(barterService['llm'], 'complete').mockResolvedValue({ text: JSON.stringify(answer) } as never);
    return { ...s, at, host, trade: (give: string, want: object) => post(at, { give: [{ inventoryId: give, quantity: 1 }], want: { key: BATON, ...want } }) };
  }

  it('a Night Market sells every quality of what is on its shelves', async () => {
    const s = await atMarket();
    const before = s.money();
    for (const quality of ['poor', 'excellent']) ok(await s.buy({ quality }, { source: 'night_market' }), 201);
    expect(before - s.money()).toBe(15 + 90);
  });

  it('a trade gives the quality that was asked for, priced as such on both sides', async () => {
    const s = await atMarket();
    const junk = await s.own('poor');
    const ask = s.host({ decision: 'accept', line: '[EXAMPLE] Deal.' });
    expect(ok(await s.trade(junk, { quality: 'excellent' })).body.text).toBe('Practice Baton (Poor Quality) for Practice Baton (Excellent Quality)');
    expect(s.rows().map((r) => JSON.parse(r.item_data!).quality)).toEqual(['excellent']);
    const question = ask.mock.calls[0][1] as string;
    for (const part of ['Practice Baton (Poor Quality), 15 eb', 'Practice Baton (Excellent Quality), 90 eb', 'Practice Baton, 40 eb', 'Listed value of the offer: 15 eb, against 90 eb.']) expect(question).toContain(part);
  });

  it('a counter-offer keeps its quality; one that has no price any more is refused, never the standard weapon', async () => {
    const s = await atMarket();
    const plain = await s.own();
    s.host({ decision: 'counter', line: '[EXAMPLE] This one.', goods: [3] });
    const { trade } = ok(await s.trade(plain, { quality: 'excellent' })).body;
    expect(trade.goods).toEqual([{ key: BATON, name: 'Practice Baton', quality: 'poor' }]);
    load({ table: false });
    const res = await post(`${s.at}/${trade.id}/take`);
    expect([res.status, res.body.error, s.rows().map((r) => r.id)]).toEqual([409, BARTER_ERRORS.CHANGED, [plain]]);
    load();
    ok(await post(`${s.at}/${trade.id}/take`));
    expect(s.rows().map((r) => JSON.parse(r.item_data!).quality)).toEqual(['poor']);
  });

  it('refuses a quality nobody knows', async () => {
    const s = await atMarket();
    expect((await s.trade(await s.own(), { quality: 'average' })).status).toBe(400);
  });
});

describe('at creation', () => {
  const weapon = (name: string, quality?: string) => ({ name, type: 'ranged', damage: '1d6', equipped: true, ...(quality ? { quality } : {}) });
  const create = (over: object) => post('/api/characters', { data: base(over) });

  it('is charged and stored in its quality; a later save keeps it', async () => {
    const { id, data } = ok(await create({ weapons: [weapon('Training Sidearm', 'excellent'), weapon('Practice Baton', 'poor'), weapon('Practice Baton')] }), 201).body;
    expect(inventoryService.getBalance(id)).toBe(2550 - 620 - 15 - 40);
    expect(inventoryService.getInventory(id).map((r) => [r.purchase_price, JSON.parse(r.item_data!).quality]).sort()).toEqual([[15, 'poor'], [40, 'average'], [620, 'excellent']]);
    const put = ok(await request(app).put(`/api/characters/${id}`).send({ data: { ...data, weapons: [weapon('Training Sidearm', 'poor')] } }));
    expect(put.body.data.weapons.map((w: { quality?: string }) => w.quality)).toEqual(['excellent', 'poor', undefined]);
  });

  it('counts in the budget', async () => {
    const res = await create({ weapons: Array.from({ length: 5 }, () => weapon('Training Sidearm', 'excellent')) });
    expect([res.status, res.body.error]).toEqual([400, CREATION_ERRORS.BUDGET]);
  });

  it('is refused for an exotic, without the table, and as a word nobody knows', async () => {
    const said = async (w: object) => { const r = await create({ weapons: [w] }); return [r.status, r.body.error]; };
    expect(await said(weapon(SYN_WEAPON_EXOTIC.name, 'poor'))).toEqual([400, CREATION_ERRORS.QUALITY]);
    expect((await said(weapon('Practice Baton', 'average')))[0]).toBe(400);
    load({ table: false });
    expect(await said(weapon('Practice Baton', 'poor'))).toEqual([400, CREATION_ERRORS.QUALITY]);
  });
});

it('without a price at all a sale asks what it is worth', async () => {
  const s = await scene();
  const id = await s.own('excellent');
  const { cost: _cost, availability: _availability, ...rest } = s.data(id);
  db.getDatabase().prepare('UPDATE character_inventory SET item_data = ?, purchase_price = NULL WHERE id = ?').run(JSON.stringify(rest), id);
  load({ table: false });
  const res = await post(`/api/inventory/${s.c}/sell`, { inventoryId: id, route: 'direct', npc_id: await s.fixer(4), cut: 7 });
  expect([res.status, res.body.error]).toEqual([409, SALE_ERRORS.NO_PRICE]);
});

// #617: rent, buy and move, and an Exec's corporate home, through the routes. Invented rows.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, ipService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { roleIpCost } from '../../shared/rules/improvement.js';
import { LIVING_ERRORS, livingForGM, moveHome, readLiving } from '../../shared/rules/living.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';

const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const catalog = (rows: readonly unknown[]) => { fs.mkdirSync(path.dirname(coreFile), { recursive: true }); fs.writeFileSync(coreFile, JSON.stringify({ economy: rows })); gameDataService.reloadGameData(); };
beforeAll(() => { catalog(SYN_ECONOMY); });
afterAll(() => { fs.rmSync(coreFile, { force: true }); gameDataService.reloadGameData(); });

const conn = () => db.getDatabase();
const made = async (role = 'Solo') => {
  const res = await request(app).post('/api/characters').send({ data: { name: '[EXAMPLE] Vex', role, ...legalBuild({ BODY: 6, WILL: 6, EMP: 6 }), cyberware: [], gear: [], weapons: [] } });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; data: Record<string, unknown> };
};
const inCampaign = async (role: string) => {
  const lib = await made(role);
  const { id } = await campaignManager.create({ name: 'Home', tone: 'gritty' });
  await campaignManager.assignCharacter(id, lib.data as never, lib.id);
  return { campaignId: id, id: (conn().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(id) as { id: string }).id };
};
const stored = (id: string) => JSON.parse((conn().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data);
const edit = (id: string, over: object) => conn().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify({ ...stored(id), ...over }), id);
const money = (id: string) => (conn().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(id) as { balance: number }).balance;
const setMoney = (id: string, eb: number) => conn().prepare('UPDATE character_money SET balance = ? WHERE character_id = ?').run(eb, id);
const ledger = (id: string) => conn().prepare("SELECT type, amount, description FROM character_transactions WHERE character_id = ? AND type != 'seed' ORDER BY rowid").all(id);
const go = async (id: string, act: unknown, name: string) => { const r = await request(app).post(`/api/inventory/${id}/home`).send({ act, name } as object); return r.status === 200 ? r.body.living : [r.status, r.body.error]; };
const member = (id: string, is: unknown) => request(app).put(`/api/inventory/${id}/corporation`).send({ member: is } as object);
const world = (campaignId: string) => JSON.parse(fs.readFileSync(`${getDataDir()}/campaigns/${campaignId}/world-state.json`, 'utf8')).character;
const [DOORWAY, BUNK, SHED, LOFT, FLAT, HOUSE] = ['Doorway', 'Bunk', 'Shed', 'Loft', 'Company Flat', 'Company House'].map((n) => `[EXAMPLE] ${n}`);

describe('POST /api/inventory/:characterId/home', () => {
  it('renting charges one month, buying the price with no rent afterwards; an owned home is kept and free to move back into', async () => {
    const { id } = await made();
    setMoney(id, 20_000);
    expect((await go(id, 'rent', BUNK.toLowerCase())).home).toEqual({ name: BUNK, tenure: 'rented' });
    expect(money(id)).toBe(19_670);
    expect((await go(id, 'buy', SHED)).home).toEqual({ name: SHED, tenure: 'owned' });
    expect(money(id)).toBe(10_570);
    expect(ledger(id)).toEqual([
      { type: 'purchase', amount: -330, description: `Rent, first month: ${BUNK}` }, { type: 'purchase', amount: -9100, description: `Home bought: ${SHED}` },
    ]);
    expect(livingForGM(stored(id).living, SYN_ECONOMY)).toMatchObject({ home: { name: SHED, tenure: 'owned', monthly_rent: 0 } });
    expect(await go(id, 'move', DOORWAY)).toMatchObject({ home: { name: DOORWAY, tenure: 'none' }, owned: [SHED] });
    expect(await go(id, 'buy', SHED)).toEqual([409, LIVING_ERRORS.OWNS_IT]);
    const back = await go(id, 'move', SHED);
    expect([back.home, back.owned]).toEqual([{ name: SHED, tenure: 'owned' }, undefined]);
    expect(money(id)).toBe(10_570);
  });

  it('a rented home can be bought while living there', async () => {
    const { id } = await made();
    setMoney(id, 9100);
    expect((await go(id, 'buy', SHED)).home.tenure).toBe('owned');
    expect(money(id)).toBe(0);
  });

  it('every refusal is a fixed text, and neither money nor home changes', async () => {
    const { id } = await made();
    setMoney(id, 300);
    const before = stored(id).living;
    for (const [act, name, want] of [
      ['rent', BUNK, [400, 'Insufficient funds']], ['buy', SHED, [400, 'Insufficient funds']],
      ['rent', DOORWAY, [409, LIVING_ERRORS.NO_RENT]], ['rent', FLAT, [409, LIVING_ERRORS.NO_RENT]],
      ['buy', BUNK, [409, LIVING_ERRORS.NOT_FOR_SALE]], ['buy', LOFT, [409, LIVING_ERRORS.NO_PRICE]],
      ['rent', SHED, [409, LIVING_ERRORS.LIVES_THERE]], ['move', SHED, [409, LIVING_ERRORS.LIVES_THERE]],
      ['move', BUNK, [409, LIVING_ERRORS.NOT_FREE]], ['move', FLAT, [409, LIVING_ERRORS.NOT_FREE]],
      ['rent', '[EXAMPLE] Palace', [400, LIVING_ERRORS.HOME_UNKNOWN]], ['steal', SHED, [400, LIVING_ERRORS.HOME_INVALID]],
    ] as const) expect(await go(id, act, name), `${act} ${name}`).toEqual(want);
    expect([stored(id).living, money(id), ledger(id)]).toEqual([before, 300, []]);
    catalog([]);
    expect(await go(id, 'rent', BUNK)).toEqual([409, LIVING_ERRORS.NO_HOMES]);
    catalog(SYN_ECONOMY);
    const { id: own } = await inCampaign('Solo');
    edit(own, { humanity: -1, gm_controlled: true });
    expect(await go(own, 'move', DOORWAY)).toEqual([409, CONTROL_ERRORS.GM]);
  });
});

describe("an Exec's corporate home (Core PDF p.154)", () => {
  it('follows the Teamwork rank, by IP and by a sheet save, also in the world state', async () => {
    const { campaignId, id } = await inCampaign('Exec');
    expect(stored(id).living.home).toEqual({ name: FLAT, tenure: 'corporate' });
    const rise = async (to: number) => {
      edit(id, { ip: roleIpCost(to) });
      await ipService.recordSpend(campaignId, { role_ability_rank_to: to, cost: roleIpCost(to) });
      return stored(id).living.home;
    };
    expect(await rise(5)).toEqual({ name: FLAT, tenure: 'corporate' });
    expect(await rise(6)).toEqual({ name: HOUSE, tenure: 'corporate' });
    expect(world(campaignId).living.home.name).toBe(HOUSE);
    expect((await go(id, 'move', LOFT)).home).toEqual({ name: LOFT, tenure: 'corporate' }); // the other one of this rank
    expect((await rise(7))?.name).toBe(LOFT);
    expect(money(id)).toBe(2550);

    const lib = await made('Exec');
    const saved = await request(app).put(`/api/characters/${lib.id}`).send({ data: { ...lib.data, role_ability_rank: 6 } });
    expect([saved.status, stored(lib.id).living.home.name]).toEqual([200, HOUSE]);
  });

  it('ends when the Exec leaves the Corporation, and another one offers it again', async () => {
    const { campaignId, id } = await inCampaign('Exec');
    const left = await member(id, false);
    expect([left.status, left.body.living]).toEqual([200, { lifestyle: { name: '[EXAMPLE] Bistro' }, left_corporation: true }]);
    expect(world(campaignId).living).toEqual(left.body.living);
    expect(livingForGM(left.body.living, SYN_ECONOMY)).toMatchObject({ without_corporation: true });
    expect(await go(id, 'move', FLAT)).toEqual([409, LIVING_ERRORS.NOT_FREE]);
    expect((await member(id, true)).body.living).not.toHaveProperty('left_corporation');
    expect((await go(id, 'move', FLAT)).home).toEqual({ name: FLAT, tenure: 'corporate' });
    const solo = await made();
    expect((await member(solo.id, false)).body.error).toBe(LIVING_ERRORS.NOT_EXEC);
    expect((await member(id, 'no')).status).toBe(400);
  });

  it('takes over the rent of a home the Exec rented before it was offered; who is no Exec any more loses the corporate home', async () => {
    const { id } = await inCampaign('Exec');
    edit(id, { role_ability_rank: 6, role_ranks: undefined, living: { home: { name: LOFT, tenure: 'rented' } } });
    expect((await go(id, 'move', LOFT)).home).toEqual({ name: LOFT, tenure: 'corporate' });
    const lib = await made('Exec');
    expect(stored(lib.id).living.home.tenure).toBe('corporate');
    expect((await request(app).put(`/api/characters/${lib.id}`).send({ data: { ...lib.data, role: 'Solo' } })).status).toBe(200);
    expect(stored(lib.id).living).toEqual({ lifestyle: { name: '[EXAMPLE] Bistro' } });
  });

  it('knows a bought home again when the catalog writes its name with other spaces or invisible characters', () => {
    const row = { ...SYN_ECONOMY.find((r) => r.kind === 'housing' && r.name === SHED)!, name: '[EXAMPLE]  Sh\u00aded' } as never;
    const bought = moveHome(undefined, 'buy', row, {}, [row]);
    if (typeof bought === 'string') throw new Error(bought);
    expect(moveHome(readLiving(bought.living), 'buy', row, {}, [row])).toBe(LIVING_ERRORS.LIVES_THERE);
  });

  it('leaving keeps a home of their own; the record is read back within its bounds', async () => {
    const { id } = await inCampaign('Exec');
    setMoney(id, 9100);
    await go(id, 'buy', SHED);
    expect((await member(id, false)).body.living.home).toEqual({ name: SHED, tenure: 'owned' });
    expect(readLiving({ owned: [...Array(30).fill('x'), 5], left_corporation: 'yes', extra: 1 })).toEqual({ owned: Array(20).fill('x') });
  });
});

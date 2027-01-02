// #623: services and the hospital, through the routes. Invented [EXAMPLE] rows.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, llmClient, chatService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { DYING_ERRORS } from '../../shared/combat/dying.js';
import { HOSPITAL_ERRORS, SERVICE_ERRORS } from '../../shared/rules/services.js';
import type { EconomyRow } from '../../shared/types/gamedata.js';

const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const EYE = { name: 'Cybereye', type: 'cyberoptics', foundational: true, slots_provided: 3, cost: 90, humanity_loss: '2d6', install: 'clinic', description: '[EXAMPLE] An eye.' };
const load = (economy: readonly EconomyRow[]) => { fs.writeFileSync(coreFile, JSON.stringify({ economy, cyberware: [EYE] })); gameDataService.reloadGameData(); };
beforeAll(() => { fs.mkdirSync(path.dirname(coreFile), { recursive: true }); load(SYN_ECONOMY); });
afterAll(() => { fs.rmSync(coreFile, { force: true }); gameDataService.reloadGameData(); });
afterEach(() => { vi.restoreAllMocks(); });

const sql = () => db.getDatabase();
const base = { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ BODY: 6, WILL: 6, EMP: 6 }), cyberware: [], gear: [], weapons: [] };
const [GUIDE, RIDE] = ['[EXAMPLE] Guide, Per Hour', '[EXAMPLE] Rickshaw'];
const CUT = { name: '[EXAMPLE] Cut', body_part: 'body', effect: '[EXAMPLE]', quick_fix: 'N/A', treatment: 'Paramedic DV16 or Surgery DV13' };
const BRUISE = { name: '[EXAMPLE] Bruise', body_part: 'head', effect: '[EXAMPLE]', quick_fix: 'First Aid DV12', treatment: 'Quick Fix removes Injury Effect permanently' };
const treat = (i: { name: string; body_part: string }) => ({ care: 'treat', injury_name: i.name, body_part: i.body_part });

async function scene(eb: number) {
  const lib = (await request(app).post('/api/characters').send({ data: base })).body as { id: string; data: never };
  const { id: campaignId } = await campaignManager.create({ name: 'Services', tone: 'gritty' });
  await campaignManager.assignCharacter(campaignId, lib.data, lib.id);
  const { id } = sql().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string };
  const setMoney = (n: number) => { sql().prepare('UPDATE character_money SET balance = ? WHERE character_id = ?').run(n, id); };
  setMoney(eb);
  const file = `${getDataDir()}/campaigns/${campaignId}/world-state.json`;
  const world = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const post = (url: string, body: object) => request(app).post(`/api/game/${url}`).send({ campaign_id: campaignId, ...body });
  const row = () => JSON.parse((sql().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data);
  return {
    campaignId, id, world, post, setMoney, row,
    hurt: (patch: object) => { const w = world(); fs.writeFileSync(file, JSON.stringify({ ...w, character: { ...w.character, ...patch } })); },
    data: (patch: object) => { sql().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify({ ...row(), ...patch }), id); },
    status: async () => (await request(app).get(`/api/game/combat-status/${campaignId}`)).body,
    date: async () => (await request(app).get(`/api/game/character/${campaignId}`)).body.game_date as string,
    money: () => (sql().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(id) as { balance: number }).balance,
    ledger: () => sql().prepare("SELECT amount, description FROM character_transactions WHERE character_id = ? AND type = 'purchase' ORDER BY rowid DESC LIMIT 1").get(id),
  };
}

it('the hospital sends no bill to the dead', async () => {
  const s = await scene(5000);
  s.hurt({ critical_injuries: [CUT] });
  expect((await s.post('hospital', treat(CUT))).status).toBe(200);
  s.hurt({ dead: { at: 'x', cause: 'death_save' } });
  const out = await s.post('hospital/checkout', {});
  expect([out.status, out.body.error, s.money()]).toEqual([409, DYING_ERRORS.DEAD, 5000]);
  expect((await s.status()).hospital).toBeNull(); // so no button that can only fail
});

describe('POST /api/game/service', () => {
  it('charges the price of the row, times the hours, as one ledger entry', async () => {
    const s = await scene(500);
    const res = await s.post('service', { name: GUIDE, quantity: 3 });
    expect([res.status, res.body.balance, res.body.event]).toEqual([200, 110, expect.objectContaining({ kind: 'service', name: `3 x ${GUIDE}`, eb: 390 })]);
    expect([s.money(), s.ledger()]).toEqual([110, { amount: -390, description: `Service: 3 x ${GUIDE}` }]);
    expect((await s.post('service', { name: RIDE })).body.balance).toBe(85);
    expect(s.world().character.living.events.map((e: { name: string }) => e.name)).toEqual([`3 x ${GUIDE}`, RIDE]);
  });

  it('refuses what costs too much, is not listed or is done elsewhere, and charges nothing', async () => {
    const s = await scene(100);
    for (const [body, status, text] of [
      [{ name: GUIDE }, 400, 'Insufficient'], [{ name: 'Yacht' }, 409, SERVICE_ERRORS.UNKNOWN], [{ name: '[EXAMPLE] Ward DV12' }, 409, SERVICE_ERRORS.ELSEWHERE],
      [{ name: RIDE, quantity: 0 }, 400, SERVICE_ERRORS.QUANTITY], [{ name: RIDE, quantity: 1.5 }, 400, SERVICE_ERRORS.QUANTITY], [{}, 400, 'name'],
      [{ name: RIDE, message_id: uuidv4() }, 400, SERVICE_ERRORS.INVALID],
    ] as const) {
      const res = await s.post('service', body);
      expect(res.status, JSON.stringify([body, res.body])).toBe(status);
      expect(res.body.error).toContain(text);
    }
    expect([s.money(), s.world().character.living?.events]).toEqual([100, undefined]);
    s.data({ humanity: -3 });
    expect((await s.post('service', { name: RIDE })).body.error).toBe(CONTROL_ERRORS.GM);
    load(SYN_ECONOMY.filter((r) => r.kind !== 'service'));
    s.data({ humanity: 40 });
    try { expect((await s.post('service', { name: RIDE })).body.error).toBe(SERVICE_ERRORS.NO_TABLE); } finally { load(SYN_ECONOMY); }
  });

  it("takes the offer of the GM's newest message once, whatever the client says it costs", async () => {
    const s = await scene(500);
    const session = (await request(app).post('/api/sessions/start').send({ campaign_id: s.campaignId })).body.id as string;
    const says = (content: string, at: string) => {
      const id = uuidv4();
      sql().prepare("INSERT INTO messages (id, campaign_id, session_id, role, content, created_at) VALUES (?, ?, ?, 'assistant', ?, ?)").run(id, s.campaignId, session, content, at);
      return id;
    };
    const offer = `[EXAMPLE] He waves.\n<!--SERVICE\n{"name":"${GUIDE}","quantity":2,"price":1}\nSERVICE-->`;
    const old = says(offer, '2026-01-01T00:00:00.000Z');
    const id = says(offer, '2026-01-02T00:00:00.000Z');
    expect((await s.post('service', { message_id: old })).body.error).toBe(SERVICE_ERRORS.NOT_NEWEST);
    expect((await s.post('service', { message_id: id })).body.balance).toBe(240);
    expect((await s.status()).service_done).toBe(id);
    expect((await s.post('service', { message_id: id })).body.error).toBe(SERVICE_ERRORS.DONE);
    const plain = says('[EXAMPLE] Nothing.', '2126-01-03T00:00:00.000Z');
    expect((await s.post('service', { message_id: plain })).body.error).toBe(SERVICE_ERRORS.NO_OFFER);
    expect(s.money()).toBe(240);
  });
});

describe('the hospital', () => {
  it('treats without a roll, 4 hours each, and charges only the hardest treatment and the nights', async () => {
    const s = await scene(1000);
    s.hurt({ hp: { current: 5, max: 40 }, critical_injuries: [CUT, BRUISE] });
    const cut = await s.post('hospital', treat(CUT));
    expect([cut.status, cut.body]).toEqual([200, expect.objectContaining({ care: CUT.name, dv: 13, injury: expect.objectContaining({ treated: true }) })]); // the easier of the two ways
    expect((await s.post('hospital', treat(BRUISE))).body).toMatchObject({ dv: 12, injury: { treated: true } });
    expect((await s.post('hospital', treat(CUT))).status).toBe(404);
    expect((await s.post('hospital', { care: 'stabilize' })).body).toEqual({ care: 'Stabilization', dv: 13 });
    expect((await s.post('hospital', { care: 'stabilize' })).body.error).toBe(HOSPITAL_ERRORS.STABLE);
    expect(s.world().hospital).toEqual({ dv: 13, treated: [CUT.name, BRUISE.name, 'Stabilization'], nights: 0 });
    expect(s.money()).toBe(1000); // nothing before the checkout
    await s.post('rest', {}); // at home
    await s.post('rest', { in_hospital: true });
    await s.post('rest', { in_hospital: true });
    expect((await s.status()).hospital).toMatchObject({ nights: 2, bill: { eb: 240 + 180, treatment: 240, bed: 180 } });
    expect(await s.date()).toBe('2045-01-04');
    const out = await s.post('hospital/checkout', {});
    expect([out.status, out.body.balance, out.body.bill.eb]).toEqual([200, 580, 420]);
    expect(s.ledger()).toEqual({ amount: -420, description: 'Hospital: DV13 treatment, 2 nights in bed' });
    expect([s.world().hospital, (await s.post('hospital/checkout', {})).body.error]).toEqual([undefined, HOSPITAL_ERRORS.NOT_THERE]);
    expect((await s.post('rest', { in_hospital: true })).body.error).toBe(HOSPITAL_ERRORS.NOT_THERE);
    expect(s.row().living.hospital_debts).toBeUndefined();
  });

  it('what the money does not cover is due on the 1st, and stays due until it is paid', async () => {
    const s = await scene(100);
    s.data({ living: {} });
    s.hurt({ living: undefined, critical_injuries: [CUT] });
    await s.post('hospital', treat(CUT));
    const out = await s.post('hospital/checkout', {});
    expect([out.body.balance, out.body.event]).toEqual([0, expect.objectContaining({ kind: 'hospital', eb: 100, owed: 140 })]);
    expect(s.world().character.living.hospital_debts).toEqual([{ eb: 140, due: '2045-02' }]);
    const late = (n = 0) => { s.setMoney(n); return request(app).post(`/api/inventory/${s.id}/pay-bill`).send({ what: 'hospital' }); };
    s.setMoney(20);
    const month = await s.post('pass-time', { hours: 31 * 24 });
    expect([month.body.date, month.body.living]).toEqual(['2045-02-01', [expect.objectContaining({ kind: 'unpaid', what: 'hospital', eb: 140 })]]);
    expect(s.money()).toBe(20);
    const paid = await late(200);
    expect([paid.status, paid.body.balance]).toEqual([200, 60]);
    expect(s.row().living.hospital_debts).toBeUndefined();
  });

  it('can be paid before it is due, and another date moves it along', async () => {
    const s = await scene(100);
    s.data({ living: {} });
    s.hurt({ living: undefined, critical_injuries: [CUT] });
    await s.post('hospital', treat(CUT));
    await s.post('hospital/checkout', {});
    expect((await request(app).put('/api/game/date').send({ campaign_id: s.campaignId, date: '2046-06-15' })).status).toBe(200);
    expect(s.row().living.hospital_debts).toEqual([{ eb: 140, due: '2046-07' }]);
    s.setMoney(500);
    const paid = await request(app).post(`/api/inventory/${s.id}/pay-bill`).send({ what: 'hospital' });
    expect([paid.status, paid.body.balance, s.row().living.hospital_debts]).toEqual([200, 360, undefined]);
  });

  it('a debt is settled by itself when the month begins with the money there', async () => {
    const s = await scene(0);
    s.data({ living: {} });
    s.hurt({ living: undefined, critical_injuries: [CUT] });
    await s.post('hospital', treat(CUT));
    await s.post('hospital/checkout', {});
    s.setMoney(300);
    await s.post('pass-time', { hours: 31 * 24 });
    expect([s.money(), s.row().living.hospital_debts]).toEqual([60, undefined]);
  });

  it('mortally wounded: back at 1 HP, by the DV of the wound', async () => {
    const s = await scene(0);
    s.hurt({ hp: { current: 0, max: 40 } });
    expect((await s.post('hospital', { care: 'stabilize' })).body.dv).toBe(15);
    expect(s.world().character).toMatchObject({ stabilized: true, hp: { current: 1 } });
  });

  it('a lost part is replaced as part of the bill', async () => {
    const s = await scene(500);
    const lost = { ...CUT, name: 'Lost Eye', body_part: 'head' };
    s.hurt({ critical_injuries: [lost] });
    expect((await s.post('hospital', { ...treat(lost), replacement: { part: 'medical_grade' } })).status).toBe(400); // which side?
    expect(s.world().hospital).toBeUndefined();
    expect((await s.post('hospital', { ...treat(lost), replacement: { part: 'cloned', bought: true } })).body.error).toBe(HOSPITAL_ERRORS.INCLUDED);
    const done = await s.post('hospital', { ...treat(lost), replacement: { part: 'medical_grade', side: 'left' } });
    expect([done.status, done.body.injury]).toEqual([200, expect.objectContaining({ replaced_by: 'medical_grade', side: 'left' })]);
    expect(s.money()).toBe(500);
  });

  it('is refused without a wound, in a fight and without the prices, and leaves everything alone', async () => {
    const s = await scene(500);
    s.hurt({ critical_injuries: [CUT] });
    expect((await s.post('hospital', { care: 'stabilize' })).status).toBe(400);
    expect((await s.post('hospital', { care: 'pray' })).body.error).toBe(HOSPITAL_ERRORS.CARE);
    load(SYN_ECONOMY.filter((r) => r.kind !== 'service'));
    try { expect((await s.post('hospital', treat(CUT))).body.error).toBe(HOSPITAL_ERRORS.NO_TABLE); } finally { load(SYN_ECONOMY); }
    await s.post('encounter', {});
    expect((await s.post('hospital', treat(CUT))).status).toBe(409);
    expect([s.world().hospital, s.world().character.critical_injuries[0].treated, await s.date()]).toEqual([undefined, undefined, '2045-01-01']);
  });

  it('the GM reads the visit and what is owed; another character starts without the visit', async () => {
    const s = await scene(0);
    s.hurt({ critical_injuries: [CUT] });
    await s.post('hospital', treat(CUT));
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => ({
      promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
    }));
    const built = vi.spyOn(chatService, 'buildSystemPrompt');
    const session = (await request(app).post('/api/sessions/start').send({ campaign_id: s.campaignId })).body.id as string;
    const seen = async () => {
      built.mockClear();
      await request(app).post(`/api/chat/${s.campaignId}/message`).send({ session_id: session, content: 'I look around.' });
      return JSON.parse(built.mock.calls[0][3] as string);
    };
    const first = await seen();
    expect(first.hospital).toMatchObject({ dv: 13, treated: [CUT.name], bill: { eb: 240 } });
    expect(first.services).toMatchObject({ [GUIDE]: 130, [RIDE]: 25 });
    await s.post('hospital/checkout', {});
    const after = await seen();
    expect([after.hospital, after.character.living.owes_the_hospital]).toEqual([undefined, [{ eb: 240, due_month: '2045-02' }]]);
    expect(JSON.stringify(after.character.living.just_happened)).toContain('Still owed: 240 eb');
    s.hurt({ dead: { at: 'x', cause: 'death_save' } });
    expect((await seen()).character.living.owes_the_hospital).toBeUndefined();
    s.hurt({ dead: undefined });
    s.hurt({ critical_injuries: [CUT] });
    await s.post('hospital', treat(CUT));
    await campaignManager.unassignCharacter(s.campaignId);
    expect(s.world().hospital).toBeUndefined();
  });
});

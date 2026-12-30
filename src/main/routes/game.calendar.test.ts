// #618: the in-game date and the monthly costs through the routes. Invented [EXAMPLE] rows.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { makeOlder } from '../services/campaign/__fixtures__/olderSnapshot.js';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, sessionManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY, SYN_MEDICAL } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { DYING_ERRORS } from '../../shared/combat/dying.js';
import { CLOCK_ERRORS } from '../../shared/rules/calendar.js';
import { BILL_ERRORS } from '../../shared/rules/settlement.js';
import { SERVICE_ERRORS } from '../../shared/rules/services.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { TRAUMA_TEAM_ERRORS } from '../../shared/rules/traumaTeam.js';
import { ConsequenceService } from '../services/consequences/ConsequenceService.js';

const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ economy: SYN_ECONOMY, 'medical-services': SYN_MEDICAL }));
  gameDataService.reloadGameData();
});
afterAll(() => { fs.rmSync(coreFile, { force: true }); gameDataService.reloadGameData(); });

const sql = () => db.getDatabase();
const RATIONS = '[EXAMPLE] Dry Rations';
const SHED = '[EXAMPLE] Shed';
const base = { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ BODY: 6, WILL: 6, EMP: 6 }), cyberware: [], gear: [], weapons: [] };

async function scene(eb: number, name = base.name) {
  const lib = (await request(app).post('/api/characters').send({ data: { ...base, name } })).body as { id: string; data: never };
  const { id: campaignId } = await campaignManager.create({ name: 'Calendar', tone: 'gritty' });
  await campaignManager.assignCharacter(campaignId, lib.data, lib.id);
  const { id } = sql().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string };
  sql().prepare('UPDATE character_money SET balance = ? WHERE character_id = ?').run(eb, id);
  return {
    campaignId, id,
    pass: (hours: number, from?: unknown) => request(app).post('/api/game/pass-time').send({ campaign_id: campaignId, hours, ...(from !== undefined ? { from } : {}) }),
    setDate: (date: unknown) => request(app).put('/api/game/date').send({ campaign_id: campaignId, date }),
    pay: (what: unknown) => request(app).post(`/api/inventory/${id}/pay-bill`).send({ what }),
    date: async () => (await request(app).get(`/api/game/character/${campaignId}`)).body.game_date as string,
    living: () => JSON.parse((sql().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data).living,
    world: () => JSON.parse(fs.readFileSync(`${getDataDir()}/campaigns/${campaignId}/world-state.json`, 'utf8')),
    money: () => (sql().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(id) as { balance: number }).balance,
    ledger: () => sql().prepare("SELECT amount, description FROM character_transactions WHERE character_id = ? AND description LIKE '% for 20%' ORDER BY rowid").all(id),
  };
}

describe('the in-game date', () => {
  it('moves with hours, rests and whole days; the same day never passes twice', async () => {
    const s = await scene(5000);
    expect(await s.date()).toBe('2045-01-01');
    expect((await s.pass(16)).body.date).toBe('2045-01-02');
    expect((await request(app).post('/api/game/rest').send({ campaign_id: s.campaignId })).status).toBe(200);
    expect(await s.date()).toBe('2045-01-03');
    expect((await s.pass(24, '2045-01-03')).status).toBe(200);
    const again = await s.pass(24, '2045-01-03');
    expect([again.status, again.body.error, await s.date()]).toEqual([409, CLOCK_ERRORS.MOVED, '2045-01-04']);
    expect((await s.pass(24, 'today')).status).toBe(400);
  });

  it('can be set: no money moves, and what is paid stays paid; refused while something is due', async () => {
    const s = await scene(5000);
    expect([(await s.setDate('2045-02-30')).status, (await s.setDate(5)).status]).toEqual([400, 400]);
    expect((await s.setDate('2051-07-31')).body).toEqual({ date: '2051-07-31' });
    expect([await s.date(), s.money()]).toEqual(['2051-07-31', 5000]);
    expect((await s.pass(24)).body.date).toBe('2051-08-01');
    expect(s.ledger()).toEqual([{ amount: -70, description: `Lifestyle for 2051-08: ${RATIONS}` }, { amount: -660, description: `Rent for 2051-08: ${SHED}` }]);
    sql().prepare('UPDATE character_money SET balance = 0 WHERE character_id = ?').run(s.id);
    await s.pass(24 * 40);
    const res = await s.setDate('2045-01-01');
    expect([res.status, res.body.error, await s.date()]).toEqual([409, CLOCK_ERRORS.UNPAID, '2051-09-01']);
  });
});

describe('monthly costs', () => {
  it('end with the character, whatever they died of: no bill, no eviction, no hunger, and the date can be corrected', async () => {
    const s = await scene(100);
    await s.setDate('2045-01-31');
    expect((await s.pass(24)).body.stopped).toBe(true);
    const file = `${getDataDir()}/campaigns/${s.campaignId}/world-state.json`;
    const w = s.world();
    fs.writeFileSync(file, JSON.stringify({ ...w, netrun_state: { active: false, runner_id: s.id, current_floor: 0, floor_count: 1, floors: [], programs: [], interface_skill: 4, net_actions_remaining: 0, encounter_log: [], status_effects: [{ type: 'cyberdeck_fire', value: 2, source: 'p1' }] }, character: { ...w.character, dead: { at: 'x', cause: 'death_save' } } })); // nobody can put out their cyberdeck any more
    expect((await request(app).get(`/api/game/combat-status/${s.campaignId}`)).body.on_fire).toBe(false); // so nobody is offered to
    const before = s.living();
    const gone = await s.pass(24 * 20);
    expect([gone.status, gone.body.date, gone.body.stopped ?? false, gone.body.living ?? []]).toEqual([200, '2045-02-21', false, []]);
    expect([s.living(), s.money()]).toEqual([before, 30]); // the Lifestyle of February was paid while they lived
    sql().prepare('UPDATE character_money SET balance = 5000 WHERE character_id = ?').run(s.id);
    const pay = await s.pay('rent');
    expect([pay.status, pay.body.error, s.money()]).toEqual([409, DYING_ERRORS.DEAD, 5000]);
    expect((await s.setDate('2045-03-10')).status).toBe(200);
  });

  it('are charged once, reach the world state, and stop time on the first day they cannot be paid', async () => {
    const s = await scene(800);
    const first = await s.pass(24 * 90);
    expect([first.body.stopped, first.body.date, s.money()]).toEqual([true, '2045-03-01', 0]); // 730 in February, 70 of March
    expect(first.body.living.map((e: { kind: string }) => e.kind)).toEqual(['paid', 'paid', 'paid', 'unpaid']);
    expect(s.world().character.living).toEqual(s.living());
    expect((await s.pay('lifestyle')).body.error).toBe(BILL_ERRORS.NOTHING_DUE);
    expect([(await s.pay('rent')).status, s.living().home.paid_through]).toEqual([400, '2045-02']); // not enough money
    expect([(await s.pay('food')).status, (await request(app).post(`/api/inventory/${s.id}/pay-bill`).send({ what: 'rent', eb: 0 })).status]).toEqual([400, 400]);
    sql().prepare('UPDATE character_money SET balance = 1000 WHERE character_id = ?').run(s.id);
    const paid = await s.pay('rent');
    expect([paid.status, paid.body.balance, (await s.pay('rent')).status]).toEqual([200, 340, 409]);
    expect(s.world().character.living.home.paid_through).toBe('2045-03');
  });

  it('the rent is paid first when the player says so; then hunger: Death Saves from the 8th until it is paid', async () => {
    const s = await scene(660);
    expect((await request(app).put(`/api/inventory/${s.id}/pay-first`).send({ what: 'rent' })).body.living.pay_first).toBe('rent');
    expect((await request(app).put(`/api/inventory/${s.id}/pay-first`).send({ what: 'x' })).status).toBe(400);
    await s.setDate('2045-01-31');
    expect((await s.pass(48)).body).toMatchObject({ stopped: true, date: '2045-02-01', hours: 16 });
    expect(s.living().home.paid_through).toBe('2045-02');
    const week = await s.pass(24 * 6);
    expect([week.body.date, week.body.living]).toEqual(['2045-02-07', []]);
    const save = (await s.pass(24)).body.living[0];
    expect(save).toMatchObject({ date: '2045-02-08', kind: 'death_save', target: 6 });
    expect(save.survived).toBe(save.roll < 6);
    expect(s.living().hunger).toEqual({ saves: 1, ...(save.survived ? {} : { failed: true }) });
    sql().prepare('UPDATE character_money SET balance = 70 WHERE character_id = ?').run(s.id);
    if (save.survived) {
      expect((await s.pay('lifestyle')).status).toBe(200);
      expect([s.living().hunger, (await s.pass(24)).body.living, s.money()]).toEqual([undefined, [], 0]);
    }
  });

  it('a therapy is paid before the rent of the month that begins during it, and says what the week brought', async () => {
    const s = await scene(0);
    const row = SYN_MEDICAL.find((r) => r.kind === 'therapy' && r.therapy === 'standard') as { cost: number };
    sql().prepare('UPDATE character_money SET balance = ? WHERE character_id = ?').run(row.cost + 70, s.id);
    sql().prepare("UPDATE characters SET data = json_set(data, '$.humanity', 20) WHERE id = ?").run(s.id);
    await s.setDate('2045-01-28');
    const res = await request(app).post(`/api/inventory/${s.id}/humanity/therapy`).send({ kind: 'standard', by: 'clinic' });
    expect([res.status, res.body.balance, res.body.living?.map((e: { kind: string }) => e.kind)]).toEqual([200, 0, ['paid', 'unpaid', 'evicted']]);
  });

  it('the date is not set during a fight, whose last Turn can be undone', async () => {
    const s = await scene(5000);
    expect((await request(app).post('/api/game/encounter').send({ campaign_id: s.campaignId })).status).toBe(201);
    expect([(await s.setDate('2045-03-10')).status, await s.date()]).toEqual([409, '2045-01-01']);
  });

  it('an older snapshot from before the character came brings back its date without free months; a new one has nobody', async () => {
    const lib = (await request(app).post('/api/characters').send({ data: base })).body as { id: string; data: never };
    const { id: campaignId } = await campaignManager.create({ name: 'Empty', tone: 'gritty' });
    const snap = await sessionManager.saveSnapshot(campaignId, 'empty');
    await campaignManager.assignCharacter(campaignId, lib.data, lib.id);
    const row = () => JSON.parse((sql().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(campaignId) as { data: string }).data).living;
    await request(app).post('/api/game/pass-time').send({ campaign_id: campaignId, hours: 24 * 40 });
    expect(row().lifestyle.paid_through).toBe('2045-02');
    const whole = fs.readFileSync(path.join(getDataDir(), snap.data_path), 'utf8');
    makeOlder(getDataDir(), snap.data_path);
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect([row().lifestyle, campaignManager.gameTime(campaignId)]).toEqual([{ name: RATIONS }, '2045-01-01T08']);
    fs.writeFileSync(path.join(getDataDir(), snap.data_path), whole);
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect(sql().prepare('SELECT COUNT(*) AS n FROM characters WHERE campaign_id = ?').get(campaignId)).toEqual({ n: 0 });
  });

  it('the exported copy and another campaign start without months; a library character has no bills', async () => {
    const s = await scene(5000);
    await s.pass(24 * 40);
    expect(s.living().lifestyle.paid_through).toBe('2045-02');
    const copy = (await request(app).post(`/api/campaigns/${s.campaignId}/export-character`).send({})).body as { id: string; data: { living: unknown } };
    expect(copy.data.living).toEqual({ lifestyle: { name: RATIONS }, home: { name: SHED, tenure: 'rented' } });
    const res = await request(app).post(`/api/inventory/${copy.id}/pay-bill`).send({ what: 'rent' });
    expect([res.status, res.body.error]).toEqual([409, BILL_ERRORS.NO_CAMPAIGN]);
  });

  it('a snapshot brings back the date with the money; one from before the calendar leaves the date alone', async () => {
    const s = await scene(5000);
    const snap = await sessionManager.saveSnapshot(s.campaignId, 'before');
    await s.pass(24 * 40);
    await sessionManager.restoreSnapshot(snap.id, s.campaignId);
    expect([await s.date(), s.money(), s.living().lifestyle]).toEqual(['2045-01-01', 5000, { name: RATIONS }]);
    const at = path.join(getDataDir(), snap.data_path);
    const { game_time: _time, ...old } = JSON.parse(fs.readFileSync(at, 'utf8'));
    fs.writeFileSync(at, JSON.stringify(old));
    await s.setDate('2046-05-05');
    await sessionManager.restoreSnapshot(snap.id, s.campaignId);
    expect(await s.date()).toBe('2046-05-05');
  });
});

describe('Trauma Team coverage (#541)', () => {
  const cover = (id: string, tier: unknown) => request(app).put(`/api/inventory/${id}/trauma-team`).send({ tier } as object);

  it('is paid now and on the 1st, reaches the world state, and ends when the money is not there', async () => {
    const s = await scene(1700);
    const bought = await cover(s.id, 'silver');
    expect([bought.status, bought.body.balance, s.money()]).toEqual([200, 1615, 1615]);
    expect(s.living().trauma_team).toEqual({ tier: 'silver', since: '2045-01-01', paid_through: '2045-01' });
    expect(s.world().character.living).toEqual(s.living());
    expect([(await cover(s.id, 'silver')).body.balance, (await cover(s.id, 'executive')).body.balance]).toEqual([1615, 1615]);
    const passed = await s.pass(24 * 80); // February 70 + 660 + 145, March 70 + 660, which leaves 10
    expect([passed.body.date, s.living().trauma_team, s.money()]).toEqual(['2045-03-22', undefined, 10]);
  });

  it('refusals change nothing: a wrong tier, too little money, nothing to end, a late payment, the GM plays the character', async () => {
    const s = await scene(80);
    const no = async (tier: unknown, status: number, text?: string) => { const r = await cover(s.id, tier); expect(r.status).toBe(status); if (text) expect(r.body.error).toBe(text); };
    await no('gold', 400, TRAUMA_TEAM_ERRORS.INVALID);
    await no('silver', 400);
    await no('none', 409, TRAUMA_TEAM_ERRORS.NOT_COVERED);
    expect((await s.pay('trauma_team')).body.error).toBe(BILL_ERRORS.INVALID);
    sql().prepare("UPDATE characters SET data = json_set(data, '$.humanity', -1, '$.gm_controlled', json('true')) WHERE id = ?").run(s.id);
    await no('silver', 409, CONTROL_ERRORS.GM);
    expect([s.living().trauma_team, s.money()]).toEqual([undefined, 80]);
  });

  it('is no service to pay once', async () => {
    const s = await scene(5000);
    const res = await request(app).post('/api/game/service').send({ campaign_id: s.campaignId, name: 'Trauma Team (Silver), [EXAMPLE]', quantity: 1 });
    expect([res.body.error, s.money()]).toEqual([SERVICE_ERRORS.ELSEWHERE, 5000]);
  });

  it('a corrected date and the exported copy keep the coverage without its dates; a snapshot brings it back; the library can buy it', async () => {
    const s = await scene(5000, '[EXAMPLE] Covered'); // a second export of one name within a minute gives the first copy
    await cover(s.id, 'executive');
    const snap = await sessionManager.saveSnapshot(s.campaignId, 'covered');
    await s.setDate('2050-05-05');
    expect(s.living().trauma_team).toEqual({ tier: 'executive' });
    const copy = (await request(app).post(`/api/campaigns/${s.campaignId}/export-character`).send({})).body as { id: string; data: { living: { trauma_team: unknown } } };
    expect(copy.data.living.trauma_team).toEqual({ tier: 'executive' });
    await cover(s.id, 'none');
    await sessionManager.restoreSnapshot(snap.id, s.campaignId);
    expect(s.living().trauma_team).toEqual({ tier: 'executive', since: '2045-01-01', paid_through: '2045-01' });
    const lib = (await request(app).post('/api/characters').send({ data: base })).body as { id: string };
    expect((await cover(lib.id, 'silver')).body.living.trauma_team).toEqual({ tier: 'silver' });
  });
});

describe('consequences by date', () => {
  it('trigger when their day has come, and the GM reads each once', async () => {
    const s = await scene(5000);
    const svc = new ConsequenceService(db, campaignManager);
    const plan = (trigger_time: string) => svc.scheduleConsequence(s.campaignId, {
      name: `[EXAMPLE] ${trigger_time}`, description: '[EXAMPLE] The debt\u202E is called in.', trigger_type: 'time_based', time_trigger: { type: 'in_game_time', trigger_time }, effects: ['[EXAMPLE] visit'],
    } as never);
    await plan('2045-01-03'); await plan('2045-02-10');
    await expect(plan('soon')).rejects.toThrow('in-game day');
    await s.pass(24);
    expect(s.world().consequence_state.active).toHaveLength(2);
    const before = new Date(Date.now() - 1).toISOString();
    await s.pass(24);
    expect(s.world().consequence_state.active.map((c: { name: string }) => c.name)).toEqual(['[EXAMPLE] 2045-02-10']);
    expect(await svc.triggeredForGM(s.campaignId, before)).toEqual([{ name: '[EXAMPLE] 2045-01-03', description: '[EXAMPLE] The debt is called in.', effects: ['[EXAMPLE] visit'] }]);
    expect(await svc.triggeredForGM(s.campaignId, new Date(Date.now() + 1000).toISOString())).toBeUndefined();
    const file = `${getDataDir()}/campaigns/${s.campaignId}/world-state.json`;
    const full = s.world();
    full.consequence_state.triggered_history = Array.from({ length: 500 }, (_, i) => ({ ...full.consequence_state.triggered_history[0], id: `old-${i}` }));
    fs.writeFileSync(file, JSON.stringify(full));
    expect((await s.setDate('2045-02-10')).status).toBe(200); // a full history makes room
    expect(s.world().consequence_state.triggered_history.map((c: { id: string }) => c.id).slice(0, 1)).toEqual(['old-1']);
    await plan('2045-01-02'); // planned for a day that has passed: due at the next check
    expect((await svc.checkAllTriggers(s.campaignId)).map((c) => c.name)).toEqual(['[EXAMPLE] 2045-01-02']);
  });
});

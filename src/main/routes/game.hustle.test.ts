// #622: the weekly hustle and what a mission pays, through the routes. Invented [EXAMPLE] rows.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, llmClient, chatService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY, SYN_HUSTLE_SOLO } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { setDiceSource } from '../../shared/dice/index.js';
import { CLOCK_ERRORS } from '../../shared/rules/calendar.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { JOB_ERRORS } from '../../shared/rules/jobs.js';
import type { EconomyRow } from '../../shared/types/gamedata.js';
import { COMPLETED_MISSIONS_MAX, type Mission } from '../../shared/types/mission.js';

const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const load = (economy: readonly EconomyRow[]) => { fs.writeFileSync(coreFile, JSON.stringify({ economy })); gameDataService.reloadGameData(); };
beforeAll(() => { fs.mkdirSync(path.dirname(coreFile), { recursive: true }); load(SYN_ECONOMY); });
afterAll(() => { fs.rmSync(coreFile, { force: true }); gameDataService.reloadGameData(); });
afterEach(() => { setDiceSource(null); vi.restoreAllMocks(); });
const rolls = (n: number) => setDiceSource(() => n);

const sql = () => db.getDatabase();
const base = { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ BODY: 6, WILL: 6, EMP: 6 }), cyberware: [], gear: [], weapons: [] };

async function scene(eb: number) {
  const lib = (await request(app).post('/api/characters').send({ data: base })).body as { id: string; data: never };
  const { id: campaignId } = await campaignManager.create({ name: 'Hustle', tone: 'gritty' });
  await campaignManager.assignCharacter(campaignId, lib.data, lib.id);
  const { id } = sql().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string };
  sql().prepare('UPDATE character_money SET balance = ? WHERE character_id = ?').run(eb, id);
  const file = `${getDataDir()}/campaigns/${campaignId}/world-state.json`;
  const world = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    campaignId, id, world,
    write: (patch: object) => fs.writeFileSync(file, JSON.stringify({ ...world(), ...patch })),
    data: (patch: object) => {
      const row = sql().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string };
      sql().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row.data), ...patch }), id);
    },
    hustle: (more: object = {}) => request(app).post('/api/game/hustle').send({ campaign_id: campaignId, ...more }),
    pass: (hours: number) => request(app).post('/api/game/pass-time').send({ campaign_id: campaignId, hours }),
    date: async () => (await request(app).get(`/api/game/character/${campaignId}`)).body.game_date as string,
    money: () => (sql().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(id) as { balance: number }).balance,
    ledger: () => sql().prepare("SELECT type, amount, description FROM character_transactions WHERE character_id = ? AND type = 'income' ORDER BY rowid").all(id),
  };
}

describe('POST /api/game/hustle', () => {
  it('takes a week and pays what the d6 gives in the column of the rank', async () => {
    const s = await scene(500);
    rolls(1);
    const res = await s.hustle({ from: '2045-01-01' });
    const [text, eb] = [SYN_HUSTLE_SOLO.results[0].text, SYN_HUSTLE_SOLO.results[0].pay[1]]; // rank 4: the second column
    expect([res.status, res.body.hours, res.body.date]).toEqual([200, 168, '2045-01-08']);
    expect(res.body.living).toEqual([expect.objectContaining({ kind: 'hustle', date: '2045-01-08', name: text, eb, roll: 1 })]);
    expect([s.money(), s.ledger()]).toEqual([500 + eb, [{ type: 'income', amount: eb, description: `Hustle: ${text}` }]]);
    expect(s.world().character.living.events).toHaveLength(1);
    const again = await s.hustle({ from: '2045-01-01' }); // the same click twice
    expect([again.status, again.body.error, await s.date()]).toEqual([409, CLOCK_ERRORS.MOVED, '2045-01-08']);
  });

  it('a week that brings nothing is recorded, without a ledger entry', async () => {
    const s = await scene(500);
    s.data({ role_ability_rank: 1 });
    rolls(2);
    const res = await s.hustle();
    expect([res.status, res.body.living[0].eb, s.money(), s.ledger()]).toEqual([200, 0, 500, []]);
  });

  it('bills that fall due in the week are settled first', async () => {
    const s = await scene(10_000);
    await s.pass(24 * 28); // 29 January
    const res = await s.hustle();
    expect(res.body.living.map((e: { kind: string }) => e.kind)).toEqual(['paid', 'paid', 'hustle']);
  });

  it.each([
    ['a Role without a table', { role: 'Media' }, JOB_ERRORS.NO_TABLE], ['no rank', { role_ability_rank: undefined }, JOB_ERRORS.NO_RANK],
    ['a character the GM plays', { humanity: 0, gm_controlled: true }, CONTROL_ERRORS.GM],
  ])('%s: refused, and no time passes', async (_what, patch, text) => {
    const s = await scene(500);
    s.data(patch);
    const res = await s.hustle();
    expect([res.status, res.body.error, await s.date(), s.money()]).toEqual([409, text, '2045-01-01', 500]);
  });

  it('needs a free week: refused in a fight, without a character and with a date that is none', async () => {
    const s = await scene(500);
    expect((await s.hustle({ from: 'today' })).status).toBe(400);
    await request(app).post('/api/game/encounter').send({ campaign_id: s.campaignId });
    expect([(await s.hustle()).status, await s.date()]).toEqual([409, '2045-01-01']);
    const { id } = await campaignManager.create({ name: 'Empty', tone: 'gritty' });
    const res = await request(app).post('/api/game/hustle').send({ campaign_id: id });
    expect([res.status, res.body.error]).toEqual([409, JOB_ERRORS.NO_CHARACTER]);
  });
});

describe('mission pay', () => {
  const mission = (patch: Partial<Mission>): Mission => ({
    id: crypto.randomUUID(), name: '[EXAMPLE] Crates', type: 'sabotage', status: 'active', fixer: '[EXAMPLE] Tam', objectives: [{ id: 'o', description: 'hidden thing', status: 'pending', revealed: false }],
    npcs: [], complications: [], rewards: [], revealed_info: [], created_at: new Date().toISOString(), danger: 'dangerous', pay: 1430, ...patch,
  });
  async function withMission(patch: Partial<Mission> = {}) {
    const s = await scene(100);
    const m = mission(patch);
    s.write({ mission_state: { active_missions: [m], available_gigs: [], completed: [] } });
    return { ...s, m, complete: (body: object) => request(app).post(`/api/missions/complete/${s.campaignId}/${m.id}`).send(body), active: async () => (await request(app).get(`/api/missions/board/${s.campaignId}`)).body.under_way };
  }

  it('success pays what the danger sets, once', async () => {
    const s = await withMission();
    expect(await s.active()).toEqual([expect.objectContaining({ id: s.m.id, name: s.m.name, type: 'sabotage', fixer: s.m.fixer, danger: 'dangerous', pay: 1430 })]);
    const res = await s.complete({ outcome: 'success' });
    expect([res.status, res.body.paid, res.body.mission.status]).toEqual([200, 1430, 'completed']);
    expect([(await s.complete({ outcome: 'success' })).status, s.money(), await s.active()]).toEqual([404, 1530, []]);
    expect(s.ledger()).toEqual([{ type: 'income', amount: 1430, description: 'Job done: [EXAMPLE] Crates' }]);
    expect(s.world().mission_state.completed[0].paid).toBe(1430);
  });

  it.each([['partial', 700], ['failure', 0], ['partial', undefined]])('%s pays what the GM enters (%s)', async (outcome, pay) => {
    const s = await withMission();
    const res = await s.complete({ outcome, ...(pay === undefined ? {} : { pay }) });
    expect([res.status, res.body.paid, s.money(), s.ledger().length]).toEqual([200, pay ?? 0, 100 + (pay ?? 0), pay ? 1 : 0]);
  });

  it('refuses another pay for a success, an amount that is none and a job without danger nobody priced; nothing changes', async () => {
    const s = await withMission();
    for (const body of [{ outcome: 'success', pay: 9000 }, { outcome: 'partial', pay: -1 }, { outcome: 'partial', pay: 1.5 }, { outcome: 'partial', pay: '5' }, { outcome: 'partial', pay: 2_000_000 }]) {
      expect((await s.complete(body)).status).toBe(400);
    }
    expect([s.money(), (await s.active()).length]).toEqual([100, 1]);
    const old = await withMission({ danger: undefined, pay: undefined });
    const res = await old.complete({ outcome: 'success' });
    expect([res.status, res.body.error]).toEqual([400, JOB_ERRORS.PAY_NEEDED]);
    expect((await old.complete({ outcome: 'success', pay: 250 })).body.paid).toBe(250);
  });

  it('the GM reads the jobs under way with what each still hides marked, and the settled ones with what they paid', async () => {
    const s = await withMission({ name: '[EXAMPLE] Bits &amp; &quot;Bobs&quot;' });
    const seen = async () => {
      const session = (await request(app).post('/api/sessions/start').send({ campaign_id: s.campaignId })).body.id as string;
      vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
      vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => ({
        promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
      }));
      const built = vi.spyOn(chatService, 'buildSystemPrompt');
      await request(app).post(`/api/chat/${s.campaignId}/message`).send({ session_id: session, content: 'I look around.' });
      const world = JSON.parse(built.mock.calls[0][3] as string);
      vi.restoreAllMocks();
      return [world.jobs, world.jobs_ended];
    };
    const name = '[EXAMPLE] Bits & "Bobs"';
    expect(await seen()).toEqual([[{ id: s.m.id, name, type: 'sabotage', fixer: '[EXAMPLE] Tam', danger: 'dangerous', pay: 1430, objectives: [{ n: 1, text: 'hidden thing', status: 'pending', known: true }] }], undefined]);
    await s.complete({ outcome: 'partial' });
    expect(await seen()).toEqual([undefined, [{ name, success: false, paid: 0 }]]);
  });

  it('a full list of finished jobs drops the oldest one instead of refusing the pay', async () => {
    const s = await withMission();
    const done = Array.from({ length: COMPLETED_MISSIONS_MAX }, (_, i) => mission({ name: `[EXAMPLE] ${i}`, status: 'completed' }));
    s.write({ mission_state: { active_missions: [s.m], available_gigs: [], completed: done } });
    expect((await s.complete({ outcome: 'success' })).status).toBe(200);
    const kept = s.world().mission_state.completed as Mission[];
    expect([kept.length, kept[0].name, kept.at(-1)!.id]).toEqual([COMPLETED_MISSIONS_MAX, '[EXAMPLE] 1', s.m.id]);
  });

  it('a snapshot brings the pay and its ledger entry back with the job settled', async () => {
    const s = await withMission();
    await s.complete({ outcome: 'success' });
    const saved = await request(app).post('/api/sessions/snapshots').send({ campaign_id: s.campaignId, name: 'after' });
    expect(saved.status).toBeLessThan(300);
    rolls(1);
    await s.hustle();
    const { id } = sql().prepare('SELECT id FROM snapshots WHERE campaign_id = ?').get(s.campaignId) as { id: string };
    expect((await request(app).post(`/api/sessions/snapshots/${s.campaignId}/${id}/restore`).send({})).status).toBe(200);
    expect([s.money(), s.ledger().length, s.world().mission_state.completed[0].paid]).toEqual([1530, 1, 1430]);
  });

  it('a job of a danger without a row is refused before anything is generated', async () => {
    const s = await scene(0);
    const generate = (danger: unknown) => request(app).post(`/api/missions/generate/${s.campaignId}`).send({ type: 'sabotage', danger });
    expect((await generate('lethal')).status).toBe(400);
    load(SYN_ECONOMY.filter((r) => r.kind !== 'job-pay'));
    try {
      const asked = vi.spyOn(llmClient, 'complete');
      const res = await generate('easy');
      expect([res.status, res.body.error, asked.mock.calls.length]).toEqual([409, JOB_ERRORS.NO_PAY, 0]);
    } finally { load(SYN_ECONOMY); }
  });
});

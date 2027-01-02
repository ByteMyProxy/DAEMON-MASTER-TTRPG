import { describe, it, expect, beforeAll } from 'vitest';
import { makeOlder } from '../services/campaign/__fixtures__/olderSnapshot.js';
import { randomUUID } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import request from 'supertest';
import { app, campaignManager, db, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { IP_AWARD_ERRORS } from '../../shared/rules/ipAward.js';
import { SKILL_PRICE_UNKNOWN } from '../../shared/rules/improvement.js';
import { writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';

process.env.NODE_ENV = 'test';

const INVALID_UUID = 'not-a-uuid';

// #629: a skill is raised only at a price the catalog gives.
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    skills: [{ name: 'Brawling', stat: 'DEX', category: 'fighting', description: '[EXAMPLE]' }],
  });
  gameDataService.reloadGameData();
});

async function createCampaign(): Promise<string> {
  const res = await request(app)
    .post('/api/campaigns')
    .send({ name: 'IP Test Campaign', tone: 'gritty' });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function startSession(campaignId: string): Promise<string> {
  const res = await request(app).post('/api/sessions/start').send({ campaign_id: campaignId });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

function insertCharacter(campaignId: string, ip = 0): void {
  const charId = randomUUID();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(charId, 'Test Runner', 'Solo', JSON.stringify({ ip, skills: [{ name: 'Brawling', level: 4, stat: 'BODY' }] }), campaignId, now, now);
}

// ── UUID validation ────────────────────────────────────────────────────────

describe('IP API - UUID validation', () => {
  it('POST /moments returns 400 for invalid campaign UUID', async () => {
    const res = await request(app)
      .post(`/api/campaigns/${INVALID_UUID}/ip/moments`)
      .send({ session_id: randomUUID(), playstyle: 'warrior', tier: 30, note: 'test' });
    expect(res.status).toBe(400);
  });

  it('GET /moments returns 400 for invalid campaign UUID', async () => {
    const res = await request(app)
      .get(`/api/campaigns/${INVALID_UUID}/ip/moments`)
      .query({ session_id: randomUUID() });
    expect(res.status).toBe(400);
  });

  it('POST /award returns 400 for invalid campaign UUID', async () => {
    const res = await request(app)
      .post(`/api/campaigns/${INVALID_UUID}/ip/award`)
      .send({ session_id: randomUUID(), total_ip: 20 });
    expect(res.status).toBe(400);
  });

  it('POST /spend returns 400 for invalid campaign UUID', async () => {
    const res = await request(app)
      .post(`/api/campaigns/${INVALID_UUID}/ip/spend`)
      .send({ cost: 10 });
    expect(res.status).toBe(400);
  });

  it('GET /history returns 400 for invalid campaign UUID', async () => {
    const res = await request(app)
      .get(`/api/campaigns/${INVALID_UUID}/ip/history`);
    expect(res.status).toBe(400);
  });
});

// ── insertMoment ────────────────────────────────────────────────────────────

describe('IP API - POST /moments', () => {
  it('creates a moment and returns 201', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/moments`)
      .send({ session_id: sessionId, playstyle: 'warrior', tier: 30, note: 'Took down two Maelstrom gangers solo' });
    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.playstyle).toBe('warrior');
    expect(res.body.tier).toBe(30);
  });

  it('returns 400 for invalid playstyle', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/moments`)
      .send({ session_id: randomUUID(), playstyle: 'invalid', tier: 30, note: 'test' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for invalid tier', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/moments`)
      .send({ session_id: randomUUID(), playstyle: 'warrior', tier: 99, note: 'test' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for note exceeding 500 chars', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/moments`)
      .send({ session_id: randomUUID(), playstyle: 'explorer', tier: 20, note: 'x'.repeat(501) });
    expect(res.status).toBe(400);
  });

  it('returns 400 for missing session_id', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/moments`)
      .send({ playstyle: 'warrior', tier: 30, note: 'test' });
    expect(res.status).toBe(400);
  });
});

// ── getMoments ──────────────────────────────────────────────────────────────

describe('IP API - GET /moments', () => {
  it('returns empty array when no moments exist', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .get(`/api/campaigns/${campaignId}/ip/moments`)
      .query({ session_id: randomUUID() });
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns moments for the correct session', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    await request(app)
      .post(`/api/campaigns/${campaignId}/ip/moments`)
      .send({ session_id: sessionId, playstyle: 'roleplayer', tier: 40, note: 'Convinced corp exec to defect' });

    const res = await request(app)
      .get(`/api/campaigns/${campaignId}/ip/moments`)
      .query({ session_id: sessionId });
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].playstyle).toBe('roleplayer');
  });

  it('returns 400 when session_id missing', async () => {
    const campaignId = await createCampaign();
    const res = await request(app).get(`/api/campaigns/${campaignId}/ip/moments`);
    expect(res.status).toBe(400);
  });
});

// ── recordAward ─────────────────────────────────────────────────────────────

describe('IP API - POST /award', () => {
  it('records award and updates character ip balance', async () => {
    const campaignId = await createCampaign();
    insertCharacter(campaignId, 0);
    const sessionId = await startSession(campaignId);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/award`)
      .send({ session_id: sessionId, total_ip: 60, warrior_ip: 40, group_ip: 20, notes: 'Great session' });
    expect(res.status).toBe(204);

    // Verify ip_history record created
    const histRes = await request(app).get(`/api/campaigns/${campaignId}/ip/history`);
    expect(histRes.status).toBe(200);
    expect(histRes.body.history).toHaveLength(1);
    expect(histRes.body.history[0].type).toBe('earn');
    expect(histRes.body.history[0].total_ip).toBe(60);
    expect(histRes.body.lifetimeEarned).toBe(60);
  });

  it('returns 404 when no character assigned to campaign', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/award`)
      .send({ session_id: await startSession(campaignId), warrior_ip: 20, total_ip: 20 });
    expect(res.status).toBe(404);
  });

  it('returns 400 when notes exceed 2000 chars', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/award`)
      .send({ session_id: randomUUID(), warrior_ip: 20, total_ip: 20, notes: 'x'.repeat(2001) });
    expect(res.status).toBe(400);
  });

  it('returns 400 when total_ip missing', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/award`)
      .send({ session_id: randomUUID(), warrior_ip: 20 });
    expect(res.status).toBe(400);
  });
});

// ── recordSpend ─────────────────────────────────────────────────────────────

describe('IP API - POST /spend', () => {
  it('spends IP and updates character balance (Brawling 4 -> 5 costs 100, 20 x next level)', async () => {
    const campaignId = await createCampaign();
    insertCharacter(campaignId, 100);
    // Award first so history has an earn record, then spend
    const sessionId = await startSession(campaignId);
    await request(app)
      .post(`/api/campaigns/${campaignId}/ip/award`)
      .send({ session_id: sessionId, warrior_ip: 60, group_ip: 40, total_ip: 100 });

    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/spend`)
      .send({ cost: 100, skill_name: 'Brawling', skill_level_from: 4, skill_level_to: 5 });
    expect(res.status).toBe(204);

    const histRes = await request(app).get(`/api/campaigns/${campaignId}/ip/history`);
    const spendRecord = (histRes.body.history as Array<{ type: string; total_ip: number; skill_name: string }>)
      .find(h => h.type === 'spend');
    expect(spendRecord).toBeTruthy();
    expect(spendRecord!.total_ip).toBe(-100);
    expect(spendRecord!.skill_name).toBe('Brawling');
  });

  it('returns 400 for insufficient IP balance', async () => {
    const campaignId = await createCampaign();
    insertCharacter(campaignId, 10);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/spend`)
      .send({ cost: 100, skill_name: 'Brawling', skill_level_from: 4, skill_level_to: 5 });
    expect([res.status, res.body.error]).toEqual([400, 'Insufficient IP balance']);
  });

  it('returns 400 for invalid cost (zero)', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/spend`)
      .send({ cost: 0 });
    expect(res.status).toBe(400);
  });

  it('returns 404 when no character assigned', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/spend`)
      .send({ role_ability_rank_to: 1, cost: 60 });
    expect(res.status).toBe(404);
  });

  it('refuses a stored skill the catalog does not list and charges nothing (#629)', async () => {
    const id = await createCampaign();
    insertCharacter(id, 500);
    const stored = () => JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(id) as { data: string }).data);
    const data = { ...stored(), skills: [{ name: '[EXAMPLE] Homebrew', level: 4, stat: 'INT' }] };
    db.getDatabase().prepare('UPDATE characters SET data = ? WHERE campaign_id = ?').run(JSON.stringify(data), id);

    const res = await request(app).post(`/api/campaigns/${id}/ip/spend`)
      .send({ cost: 100, skill_name: '[EXAMPLE] Homebrew', skill_level_from: 4, skill_level_to: 5 });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(SKILL_PRICE_UNKNOWN);
    expect(stored()).toEqual(data);
  });

  it('returns 400 when cost 60 is sent for Brawling 4 -> 5 (rule cost 100)', async () => {
    const campaignId = await createCampaign();
    insertCharacter(campaignId, 500);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/spend`)
      .send({ cost: 60, skill_name: 'Brawling', skill_level_from: 4, skill_level_to: 5 });
    expect(res.status).toBe(400);
  });

  it('returns 400 when skipping a level (4 -> 6)', async () => {
    const campaignId = await createCampaign();
    insertCharacter(campaignId, 500);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/spend`)
      .send({ cost: 120, skill_name: 'Brawling', skill_level_from: 4, skill_level_to: 6 });
    expect(res.status).toBe(400);
  });

  it('returns 400 for a non-integer level', async () => {
    const campaignId = await createCampaign();
    insertCharacter(campaignId, 500);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/spend`)
      .send({ cost: 100, skill_name: 'Brawling', skill_level_from: 4, skill_level_to: 4.5 });
    expect(res.status).toBe(400);
  });

  it('returns 400 for skill_name over 200 chars', async () => {
    const campaignId = await createCampaign();
    insertCharacter(campaignId, 500);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/spend`)
      .send({ cost: 20, skill_name: 'x'.repeat(201), skill_level_from: 0, skill_level_to: 1 });
    expect(res.status).toBe(400);
  });

  it("returns 400 for skill_stat 'FOO'", async () => {
    const campaignId = await createCampaign();
    insertCharacter(campaignId, 500);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/spend`)
      .send({ cost: 100, skill_name: 'Brawling', skill_stat: 'FOO', skill_level_from: 4, skill_level_to: 5 });
    expect(res.status).toBe(400);
  });

  it("treats skill_stat '' as absent (200-range success for an upgrade)", async () => {
    const campaignId = await createCampaign();
    insertCharacter(campaignId, 500);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/spend`)
      .send({ cost: 100, skill_name: 'Brawling', skill_stat: '', skill_level_from: 4, skill_level_to: 5 });
    expect(res.status).toBe(204);
  });

  it('returns 400 when notes exceed 2000 chars', async () => {
    const campaignId = await createCampaign();
    insertCharacter(campaignId, 500);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/spend`)
      .send({ cost: 100, skill_name: 'Brawling', skill_level_from: 4, skill_level_to: 5, notes: 'x'.repeat(2001) });
    expect(res.status).toBe(400);
  });
});

// ── getHistory ──────────────────────────────────────────────────────────────

describe('IP API - GET /history', () => {
  it('returns empty history and zero lifetimeEarned for new campaign', async () => {
    const campaignId = await createCampaign();
    const res = await request(app).get(`/api/campaigns/${campaignId}/ip/history`);
    expect(res.status).toBe(200);
    expect(res.body.history).toEqual([]);
    expect(res.body.lifetimeEarned).toBe(0);
  });
});

// #496 (Core PDF p.83-84): a stored bare specialty skill gets its name
describe('IP API - POST /name-skill', () => {
  const nameSkill = (id: string, body: object) => request(app).post(`/api/campaigns/${id}/ip/name-skill`).send(body);

  it('refuses a bad campaign id and malformed fields, and answers 404 without a character', async () => {
    const id = randomUUID();
    expect((await nameSkill('not-a-uuid', { skill_name: 'Science', specialisation: 'Biology' })).status).toBe(400);
    for (const body of [{}, { skill_name: 'Science' }, { skill_name: ['Science'], specialisation: 'Biology' },
      { skill_name: 'Science', specialisation: 5 }, { skill_name: 'Science', specialisation: 'x'.repeat(201) }]) {
      expect((await nameSkill(id, body)).status).toBe(400);
    }
    expect((await nameSkill(id, { skill_name: 'Science', specialisation: 'Biology' })).status).toBe(404);
  });
});

it('refuses a session of another campaign for a moment and an award', async () => {
  const campaignId = await createCampaign();
  insertCharacter(campaignId, 5);
  const foreign = await startSession(await createCampaign());
  const moment = await request(app).post(`/api/campaigns/${campaignId}/ip/moments`)
    .send({ session_id: foreign, playstyle: 'warrior', tier: 30, note: 'test' });
  const award = await request(app).post(`/api/campaigns/${campaignId}/ip/award`).send({ session_id: foreign, warrior_ip: 20, total_ip: 20 });
  expect([moment.status, award.status]).toEqual([400, 404]);
  const row = db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(campaignId) as { data: string };
  expect(JSON.parse(row.data).ip).toBe(5);
});

it('refuses an award that is no whole number from 0 up, and a repeated session_id when moments are read', async () => {
  const campaignId = await createCampaign();
  insertCharacter(campaignId, 5);
  const session_id = await startSession(campaignId);
  for (const total_ip of [-1, 1.5, 1e9]) {
    const res = await request(app).post(`/api/campaigns/${campaignId}/ip/award`).send({ session_id, warrior_ip: 20, total_ip });
    expect(res.status).toBe(400);
  }
  const res = await request(app).get(`/api/campaigns/${campaignId}/ip/moments?session_id=${session_id}&session_id=${session_id}`);
  expect(res.status).toBe(400);
});

// #628: the server checks the award against the house rule and gives one per session
describe('IP API - award checks', () => {
  const award = (id: string, body: object) => request(app).post(`/api/campaigns/${id}/ip/award`).send(body);
  const balance = (id: string) => (JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(id) as { data: string }).data) as { ip: number }).ip;
  const history = async (id: string) => (await request(app).get(`/api/campaigns/${id}/ip/history`)).body as { history: { total_ip: number }[]; lifetimeEarned: number; awardedSessions: string[] };
  async function table() {
    const id = await createCampaign();
    insertCharacter(id, 5);
    return { id, session_id: await startSession(id) };
  }

  it('refuses columns, playstyles and totals off the rule, and writes nothing', async () => {
    const { id, session_id } = await table();
    const bad: [object, string][] = [
      ...[-10, 10.5, 15, 0, '20', null].map((v): [object, string] => [{ warrior_ip: v, total_ip: 20 }, IP_AWARD_ERRORS.STEP]),
      [{ warrior_ip: 20, group_ip: 90, total_ip: 110 }, IP_AWARD_ERRORS.STEP],
      [{ warrior_ip: 20, socializer_ip: 20, explorer_ip: 20, total_ip: 60 }, IP_AWARD_ERRORS.PLAYSTYLES],
      [{ warrior_ip: 20, total_ip: 9000 }, IP_AWARD_ERRORS.TOTAL],
      [{ warrior_ip: 20, total_ip: 0 }, IP_AWARD_ERRORS.TOTAL],
      [{ total_ip: 100 }, IP_AWARD_ERRORS.EMPTY],
    ];
    for (const [body, text] of bad) {
      const res = await award(id, { session_id, ...body });
      expect([res.status, res.body.error]).toEqual([400, text]);
    }
    expect(balance(id)).toBe(5);
    expect(await history(id)).toEqual({ history: [], lifetimeEarned: 0, awardedSessions: [] });
  });

  it('takes a column above the tier that was logged: the GM may override', async () => {
    const { id, session_id } = await table();
    await request(app).post(`/api/campaigns/${id}/ip/moments`).send({ session_id, playstyle: 'warrior', tier: 20, note: '[EXAMPLE]' });
    expect((await award(id, { session_id, warrior_ip: 80, total_ip: 80 })).status).toBe(204);
    expect(balance(id)).toBe(85);
  });

  it('answers 404 for a session nobody knows or of another campaign, and 400 for a malformed id', async () => {
    const { id } = await table();
    const other = await table();
    for (const session_id of [randomUUID(), other.session_id]) {
      const res = await award(id, { session_id, warrior_ip: 20, total_ip: 20 });
      expect([res.status, res.body.error]).toEqual([404, 'Session not found']);
    }
    for (const session_id of ['nope', undefined, 5]) expect((await award(id, { session_id, warrior_ip: 20, total_ip: 20 })).status).toBe(400);
    expect(balance(id)).toBe(5);
  });

  it('awards a session once, also when two requests come together', async () => {
    const { id, session_id } = await table();
    const both = await Promise.all([1, 2].map(() => award(id, { session_id, warrior_ip: 40, total_ip: 40 })));
    expect(both.map((r) => r.status).sort()).toEqual([204, 409]);
    const again = await award(id, { session_id, group_ip: 10, total_ip: 10 });
    expect([again.status, again.body.error]).toEqual([409, IP_AWARD_ERRORS.AWARDED]);
    expect(balance(id)).toBe(45);
    expect(await history(id)).toMatchObject({ history: [{ total_ip: 40 }], lifetimeEarned: 40, awardedSessions: [session_id] });
  });

  it('a restored snapshot takes the award, what was bought and its history back together', async () => {
    const id = await createCampaign();
    await campaignManager.assignCharacter(id, { name: '[EXAMPLE]', role: 'Solo', ip: 5, role_ability_rank: 1, role_ranks: [{ role: 'Solo', gains: [{}] }], skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] } as never);
    const session_id = await startSession(id);
    const world = async () => (await request(app).get(`/api/game/character/${id}`)).body.character as { ip: number; skills: object[] };
    const sheet = () => JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(id) as { data: string }).data) as { ip: number; skills: object[]; role_ability_rank?: number };
    const earlier = await startSession(id);
    expect((await award(id, { session_id: earlier, group_ip: 80, total_ip: 80 })).status).toBe(204);
    const before = sheet();
    expect(before.ip).toBe(85);
    expect((await request(app).post('/api/sessions/snapshots').send({ campaign_id: id, name: 'before' })).status).toBeLessThan(300);
    const snap = db.getDatabase().prepare('SELECT id FROM snapshots WHERE campaign_id = ?').get(id) as { id: string };
    await new Promise((r) => setTimeout(r, 5));

    expect((await award(id, { session_id, warrior_ip: 80, group_ip: 80, total_ip: 160 })).status).toBe(204);
    const spend = (body: object) => request(app).post(`/api/campaigns/${id}/ip/spend`).send(body);
    expect((await spend({ cost: 100, skill_name: 'Brawling', skill_level_from: 4, skill_level_to: 5 })).status).toBe(204);
    expect((await spend({ cost: 120, role_ability_rank_to: 2 })).status).toBe(204);
    expect(sheet()).toMatchObject({ ip: 25, role_ability_rank: 2, skills: [{ name: 'Brawling', level: 5 }] });

    const restore = async () => expect((await request(app).post(`/api/sessions/snapshots/${id}/${snap.id}/restore`).send({})).status).toBeLessThan(300);
    for (let i = 0; i < 2; i++) {
      await restore();
      expect(sheet()).toEqual(before);
      expect(await world()).toMatchObject({ ip: 85, skills: before.skills });
      expect(await history(id)).toMatchObject({ history: [{ total_ip: 80 }], lifetimeEarned: 80, awardedSessions: [earlier] });
      expect((await award(id, { session_id: earlier, group_ip: 80, total_ip: 80 })).status).toBe(409); // paid before the snapshot
      expect((await award(id, { session_id, warrior_ip: 40, total_ip: 40 })).status).toBe(204); // its award is gone, so it can have one
      expect(balance(id)).toBe(125);
    }
  });

  it('goes back to an older snapshot and forward to a newer one, history, moments and beats included', async () => {
    const id = await createCampaign();
    await campaignManager.assignCharacter(id, { name: '[EXAMPLE]', role: 'Solo', ip: 5, skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] } as never);
    const first = await startSession(id);
    const wait = () => new Promise((r) => setTimeout(r, 5));
    const save = async (name: string) => {
      expect((await request(app).post('/api/sessions/snapshots').send({ campaign_id: id, name })).status).toBeLessThan(300);
      await wait();
      return (db.getDatabase().prepare('SELECT id FROM snapshots WHERE campaign_id = ? AND name = ?').get(id, name) as { id: string }).id;
    };
    const restore = async (snap: string) => expect((await request(app).post(`/api/sessions/snapshots/${id}/${snap}/restore`).send({})).status).toBeLessThan(300);
    const all = () => ['ip_history', 'ip_session_moments', 'session_beats'].map((t) => db.getDatabase().prepare(`SELECT * FROM ${t} WHERE campaign_id = ? ORDER BY rowid`).all(id));
    const beat = (session: string) => db.getDatabase().prepare("INSERT INTO session_beats (id, campaign_id, session_id, type, description, created_at) VALUES (?, ?, ?, 'goal_set', '[EXAMPLE]', ?)").run(randomUUID(), id, session, new Date().toISOString());

    const a = await save('a');
    expect((await award(id, { session_id: first, warrior_ip: 80, group_ip: 80, total_ip: 160 })).status).toBe(204);
    expect((await request(app).post(`/api/campaigns/${id}/ip/spend`).send({ cost: 100, skill_name: 'Brawling', skill_level_from: 4, skill_level_to: 5 })).status).toBe(204);
    await request(app).post(`/api/campaigns/${id}/ip/moments`).send({ session_id: first, playstyle: 'warrior', tier: 20, note: '[EXAMPLE]' });
    beat(first);
    const then = all();
    expect(then.map((rows) => rows.length)).toEqual([2, 1, 1]);
    const b = await save('b');

    await restore(a);
    expect([balance(id), all()]).toEqual([5, [[], [], []]]);
    expect((await award(id, { session_id: first, group_ip: 10, total_ip: 10 })).status).toBe(204);
    await restore(b);
    expect([balance(id), all()]).toEqual([65, then]);
    expect((await award(id, { session_id: first, warrior_ip: 40, total_ip: 40 })).status).toBe(409);

    // A session that an earlier restore removed comes back with its beats, whether it was open or over
    const second = await startSession(id);
    beat(second);
    const c = await save('c');
    db.getDatabase().prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(new Date().toISOString(), second);
    const d = await save('d');
    await restore(a);
    await restore(d);
    expect(all()[2]).toHaveLength(2);
    await restore(c);
    expect(all()[2]).toHaveLength(2);
  });

  it('an older snapshot file leaves the I.P. alone, and an edited one cannot put back a balance or a rank that no character can have', async () => {
    const id = await createCampaign();
    await campaignManager.assignCharacter(id, { name: '[EXAMPLE]', role: 'Solo', ip: 5, role_ability_rank: 4, skills: [] } as never);
    expect((await request(app).post('/api/sessions/snapshots').send({ campaign_id: id, name: 'edited' })).status).toBeLessThan(300);
    const snap = db.getDatabase().prepare('SELECT id, data_path FROM snapshots WHERE campaign_id = ?').get(id) as { id: string; data_path: string };
    const onDisk = path.join(getDataDir(), snap.data_path);
    const file = JSON.parse(readFileSync(onDisk, 'utf-8')) as { snapshot_version: number; world_state: { character: object } };
    const sheet = () => JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(id) as { data: string }).data) as { ip?: number; role_ability_rank?: number };
    const session_id = await startSession(id);
    expect((await award(id, { session_id, warrior_ip: 40, total_ip: 40 })).status).toBe(204);
    writeFileSync(onDisk, JSON.stringify({ ...file, snapshot_version: 3 }));
    expect((await request(app).post(`/api/sessions/snapshots/${id}/${snap.id}/restore`).send({})).status).toBeLessThan(300);
    expect([sheet().ip, sheet().role_ability_rank, (await history(id)).lifetimeEarned]).toEqual([45, 4, 40]);
    for (const [ip, rank] of [[-5, 0], [-0.5, 11], [1e300, 2.5]]) {
      file.world_state.character = { ...file.world_state.character, ip, role_ability_rank: rank };
      writeFileSync(onDisk, JSON.stringify(file));
      expect((await request(app).post(`/api/sessions/snapshots/${id}/${snap.id}/restore`).send({})).status).toBeLessThan(300);
      expect([sheet().ip, sheet().role_ability_rank]).toEqual([undefined, 4]); // #501: the record of gains decides, not the number next to it
    }
    file.world_state.character.role_ranks = 'junk';
    writeFileSync(onDisk, JSON.stringify(file));
    expect((await request(app).post(`/api/sessions/snapshots/${id}/${snap.id}/restore`).send({})).status).toBeLessThan(300);
    expect(sheet().role_ability_rank).toBeUndefined();
  });

  it('an older snapshot without this character leaves the I.P. and its history alone; a new one has neither', async () => {
    const id = await createCampaign();
    const session_id = await startSession(id);
    expect((await request(app).post('/api/sessions/snapshots').send({ campaign_id: id, name: 'before' })).status).toBeLessThan(300);
    const snap = db.getDatabase().prepare('SELECT id, data_path FROM snapshots WHERE campaign_id = ?').get(id) as { id: string; data_path: string };
    const whole = readFileSync(path.join(getDataDir(), snap.data_path), 'utf-8');
    makeOlder(getDataDir(), snap.data_path);
    await new Promise((r) => setTimeout(r, 5));
    insertCharacter(id, 5);
    expect((await award(id, { session_id, warrior_ip: 40, total_ip: 40 })).status).toBe(204);
    expect((await request(app).post(`/api/sessions/snapshots/${id}/${snap.id}/restore`).send({})).status).toBeLessThan(300);
    expect(balance(id)).toBe(45);
    expect((await award(id, { session_id, warrior_ip: 40, total_ip: 40 })).status).toBe(409);
    writeFileSync(path.join(getDataDir(), snap.data_path), whole);
    expect((await request(app).post(`/api/sessions/snapshots/${id}/${snap.id}/restore`).send({})).status).toBeLessThan(300);
    expect(['characters', 'ip_history'].map((t) => db.getDatabase().prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE campaign_id = ?`).get(id))).toEqual([{ n: 0 }, { n: 0 }]);
  });
});

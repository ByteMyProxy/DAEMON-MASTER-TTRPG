import { describe, it, expect } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { app, db } from '../server.js';

process.env.NODE_ENV = 'test';

const INVALID_UUID = 'not-a-uuid';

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
      .send({ session_id: await startSession(campaignId), total_ip: 20 });
    expect(res.status).toBe(404);
  });

  it('returns 400 when notes exceed 2000 chars', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/award`)
      .send({ session_id: randomUUID(), total_ip: 20, notes: 'x'.repeat(2001) });
    expect(res.status).toBe(400);
  });

  it('returns 400 when total_ip missing', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/ip/award`)
      .send({ session_id: randomUUID() });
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
      .send({ session_id: sessionId, total_ip: 100 });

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
      .send({ role_ability_rank_to: 1, cost: 60 });
    expect(res.status).toBe(400);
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
  const award = await request(app).post(`/api/campaigns/${campaignId}/ip/award`).send({ session_id: foreign, total_ip: 20 });
  expect([moment.status, award.status]).toEqual([400, 400]);
  const row = db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(campaignId) as { data: string };
  expect(JSON.parse(row.data).ip).toBe(5);
});

it('refuses an award that is no whole number from 0 up, and a repeated session_id when moments are read', async () => {
  const campaignId = await createCampaign();
  insertCharacter(campaignId, 5);
  const session_id = await startSession(campaignId);
  for (const total_ip of [-1, 1.5, 1e9]) {
    const res = await request(app).post(`/api/campaigns/${campaignId}/ip/award`).send({ session_id, total_ip });
    expect(res.status).toBe(400);
  }
  const res = await request(app).get(`/api/campaigns/${campaignId}/ip/moments?session_id=${session_id}&session_id=${session_id}`);
  expect(res.status).toBe(400);
});

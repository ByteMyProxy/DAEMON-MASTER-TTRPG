import { describe, it, expect } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { app } from '../server.js';

process.env.NODE_ENV = 'test';

const INVALID_UUID = 'not-a-uuid';

async function createCampaign(): Promise<string> {
  const res = await request(app)
    .post('/api/campaigns')
    .send({ name: 'Beat Test Campaign', tone: 'gritty' });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function createSession(campaignId: string): Promise<string> {
  const res = await request(app)
    .post('/api/sessions/start')
    .send({ campaign_id: campaignId });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

// ── UUID validation ─────────────────────────────────────────────────────────

describe('Beats API - UUID validation', () => {
  it('POST /beats returns 400 for invalid campaign UUID', async () => {
    const res = await request(app)
      .post(`/api/campaigns/${INVALID_UUID}/beats`)
      .send({ session_id: randomUUID(), type: 'goal_set', description: 'test' });
    expect(res.status).toBe(400);
  });

  it('GET /beats returns 400 for invalid campaign UUID', async () => {
    const res = await request(app)
      .get(`/api/campaigns/${INVALID_UUID}/beats`)
      .query({ session_id: randomUUID() });
    expect(res.status).toBe(400);
  });

  it('POST /beats returns 400 for invalid session UUID', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/beats`)
      .send({ session_id: INVALID_UUID, type: 'goal_set', description: 'test' });
    expect(res.status).toBe(400);
  });

  it('GET /beats returns 400 for invalid session UUID', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .get(`/api/campaigns/${campaignId}/beats`)
      .query({ session_id: INVALID_UUID });
    expect(res.status).toBe(400);
  });
});

// ── POST /beats ─────────────────────────────────────────────────────────────

describe('Beats API - POST /:campaignId/beats', () => {
  it('returns 201 and the beat for a valid goal_set', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/beats`)
      .send({ session_id: sessionId, type: 'goal_set', description: 'Deliver the chip.' });
    expect(res.status).toBe(201);
    expect(res.body.type).toBe('goal_set');
    expect(res.body.description).toBe('Deliver the chip.');
    expect(res.body.outcome).toBeNull();
    expect(res.body.campaign_id).toBe(campaignId);
    expect(res.body.session_id).toBe(sessionId);
  });

  it('returns 201 for beat_resolved with outcome', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/beats`)
      .send({ session_id: sessionId, type: 'beat_resolved', description: 'Done.', outcome: 'success' });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('success');
  });

  it('returns 400 when session_id is missing', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/beats`)
      .send({ type: 'goal_set', description: 'test' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for invalid type', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/beats`)
      .send({ session_id: sessionId, type: 'bad_type', description: 'test' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for outcome on non-beat_resolved', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/beats`)
      .send({ session_id: sessionId, type: 'goal_set', description: 'test', outcome: 'success' });
    expect(res.status).toBe(400);
  });

  it('returns 400 when session belongs to a different campaign', async () => {
    const campaignId = await createCampaign();
    const otherCampaignId = await createCampaign();
    const otherSessionId = await createSession(otherCampaignId);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/beats`)
      .send({ session_id: otherSessionId, type: 'goal_set', description: 'test' });
    expect(res.status).toBe(400);
  });
});

// ── GET /beats ──────────────────────────────────────────────────────────────

describe('Beats API - GET /:campaignId/beats', () => {
  it('returns 200 and empty array when no beats exist', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const res = await request(app)
      .get(`/api/campaigns/${campaignId}/beats`)
      .query({ session_id: sessionId });
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns stored beats in order', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);

    await request(app).post(`/api/campaigns/${campaignId}/beats`)
      .send({ session_id: sessionId, type: 'goal_set', description: 'First' });
    await request(app).post(`/api/campaigns/${campaignId}/beats`)
      .send({ session_id: sessionId, type: 'goal_shift', description: 'Second' });

    const res = await request(app)
      .get(`/api/campaigns/${campaignId}/beats`)
      .query({ session_id: sessionId });
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0].description).toBe('First');
    expect(res.body[1].description).toBe('Second');
  });

  it('returns 400 when session_id query param is missing', async () => {
    const campaignId = await createCampaign();
    const res = await request(app).get(`/api/campaigns/${campaignId}/beats`);
    expect(res.status).toBe(400);
  });
});

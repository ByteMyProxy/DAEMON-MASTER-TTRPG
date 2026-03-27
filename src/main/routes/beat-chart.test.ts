import { describe, it, expect } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { app } from '../server.js';

process.env.NODE_ENV = 'test';

const INVALID_UUID = 'not-a-uuid';
const UNKNOWN_UUID = randomUUID();

const VALID_CHART = {
  beats: [
    { type: 'hook', subtype: 'ambush', summary: 'Gang hits the crew en route.', completed: false },
    { type: 'development', subtype: 'revelation', summary: 'Fixer reveals the target is Arasaka.', completed: false },
    { type: 'climax', subtype: 'confrontation', summary: 'Final standoff at the extraction point.', completed: false },
    { type: 'resolution', subtype: 'aftermath', summary: 'Fixer pays; corpo heat rises.', completed: false },
  ],
  current_index: 0,
  session_start_iso: '2026-03-27T00:00:00.000Z',
};

async function createCampaign(): Promise<string> {
  const res = await request(app)
    .post('/api/campaigns')
    .send({ name: 'Beat Chart Test Campaign', tone: 'gritty' });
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

// ── UUID validation ──────────────────────────────────────────────────────────

describe('Beat Chart API - UUID validation', () => {
  it('GET returns 400 for invalid session UUID', async () => {
    const res = await request(app).get(`/api/sessions/${INVALID_UUID}/beat-chart`);
    expect(res.status).toBe(400);
  });

  it('PUT returns 400 for invalid session UUID', async () => {
    const res = await request(app).put(`/api/sessions/${INVALID_UUID}/beat-chart`).send(VALID_CHART);
    expect(res.status).toBe(400);
  });

  it('PATCH returns 400 for invalid session UUID', async () => {
    const res = await request(app).patch(`/api/sessions/${INVALID_UUID}/beat-chart`).send({ current_index: 0 });
    expect(res.status).toBe(400);
  });

  it('DELETE returns 400 for invalid session UUID', async () => {
    const res = await request(app).delete(`/api/sessions/${INVALID_UUID}/beat-chart`);
    expect(res.status).toBe(400);
  });
});

// ── 404 for unknown session ──────────────────────────────────────────────────

describe('Beat Chart API - unknown session', () => {
  it('GET returns 404 for unknown session', async () => {
    const res = await request(app).get(`/api/sessions/${UNKNOWN_UUID}/beat-chart`);
    expect(res.status).toBe(404);
  });

  it('PUT returns 404 for unknown session', async () => {
    const res = await request(app).put(`/api/sessions/${UNKNOWN_UUID}/beat-chart`).send(VALID_CHART);
    expect(res.status).toBe(404);
  });

  it('DELETE returns 404 for unknown session', async () => {
    const res = await request(app).delete(`/api/sessions/${UNKNOWN_UUID}/beat-chart`);
    expect(res.status).toBe(404);
  });
});

// ── GET ─────────────────────────────────────────────────────────────────────

describe('Beat Chart API - GET /:sessionId/beat-chart', () => {
  it('returns null for session with no chart', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const res = await request(app).get(`/api/sessions/${sessionId}/beat-chart`);
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });
});

// ── PUT ─────────────────────────────────────────────────────────────────────

describe('Beat Chart API - PUT /:sessionId/beat-chart', () => {
  it('stores a valid chart and returns it', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    expect(res.status).toBe(200);
    expect(res.body.beats).toHaveLength(4);
    expect(res.body.current_index).toBe(0);
    expect(res.body.session_start_iso).toBe(VALID_CHART.session_start_iso);
  });

  it('GET after PUT returns stored chart', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    const res = await request(app).get(`/api/sessions/${sessionId}/beat-chart`);
    expect(res.status).toBe(200);
    expect(res.body.beats[0].subtype).toBe('ambush');
  });

  it('strips extra unknown properties from client input', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const chartWithExtra = {
      ...VALID_CHART,
      injected: '<script>alert(1)</script>',
      beats: VALID_CHART.beats.map(b => ({ ...b, extra: 'should-be-stripped' })),
    };
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(chartWithExtra);
    expect(res.status).toBe(200);
    expect(res.body.injected).toBeUndefined();
    expect(res.body.beats[0].extra).toBeUndefined();
  });

  it('returns 400 for invalid beat type', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const bad = { ...VALID_CHART, beats: [{ type: 'bad_type', subtype: 'x', summary: 'y', completed: false }] };
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(bad);
    expect(res.status).toBe(400);
  });

  it('returns 400 for out-of-range current_index', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const bad = { ...VALID_CHART, current_index: 99 };
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(bad);
    expect(res.status).toBe(400);
  });

  it('returns 400 for invalid ISO date', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const bad = { ...VALID_CHART, session_start_iso: 'not-a-date' };
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(bad);
    expect(res.status).toBe(400);
  });

  it('returns 400 when beats exceeds MAX_BEATS (20)', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const manyBeats = Array.from({ length: 21 }, () => ({
      type: 'development', subtype: 'clue', summary: 'A clue is found.', completed: false,
    }));
    const bad = { ...VALID_CHART, beats: manyBeats, current_index: 0 };
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(bad);
    expect(res.status).toBe(400);
  });

  it('returns 400 for oversized summary', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const bad = {
      ...VALID_CHART,
      beats: [{ type: 'hook', subtype: 'ambush', summary: 'x'.repeat(501), completed: false }],
    };
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(bad);
    expect(res.status).toBe(400);
  });

  it('returns 400 for missing beats array', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send({ current_index: 0, session_start_iso: '2026-01-01T00:00:00Z' });
    expect(res.status).toBe(400);
  });
});

// ── PATCH ────────────────────────────────────────────────────────────────────

describe('Beat Chart API - PATCH /:sessionId/beat-chart', () => {
  it('advances current_index', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    const res = await request(app).patch(`/api/sessions/${sessionId}/beat-chart`).send({ current_index: 1 });
    expect(res.status).toBe(200);
    expect(res.body.current_index).toBe(1);
  });

  it('marks a beat as completed', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    const res = await request(app).patch(`/api/sessions/${sessionId}/beat-chart`).send({ beat_index: 0, completed: true });
    expect(res.status).toBe(200);
    expect(res.body.beats[0].completed).toBe(true);
  });

  it('returns 400 when no chart is set', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const res = await request(app).patch(`/api/sessions/${sessionId}/beat-chart`).send({ current_index: 0 });
    expect(res.status).toBe(400);
  });

  it('returns 400 for out-of-range current_index', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    const res = await request(app).patch(`/api/sessions/${sessionId}/beat-chart`).send({ current_index: 99 });
    expect(res.status).toBe(400);
  });

  it('returns 400 for float current_index', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    const res = await request(app).patch(`/api/sessions/${sessionId}/beat-chart`).send({ current_index: 1.5 });
    expect(res.status).toBe(400);
  });

  it('returns 400 for float beat_index', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    const res = await request(app).patch(`/api/sessions/${sessionId}/beat-chart`).send({ beat_index: 0.7, completed: true });
    expect(res.status).toBe(400);
  });

  it('returns 400 for empty body', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    const res = await request(app).patch(`/api/sessions/${sessionId}/beat-chart`).send({});
    expect(res.status).toBe(400);
  });
});

// ── DELETE ───────────────────────────────────────────────────────────────────

describe('Beat Chart API - DELETE /:sessionId/beat-chart', () => {
  it('clears the beat chart and returns success', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    const res = await request(app).delete(`/api/sessions/${sessionId}/beat-chart`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('GET after DELETE returns null', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    await request(app).delete(`/api/sessions/${sessionId}/beat-chart`);
    const res = await request(app).get(`/api/sessions/${sessionId}/beat-chart`);
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });

  it('DELETE is idempotent (returns 200 even when no chart set)', async () => {
    const campaignId = await createCampaign();
    const sessionId = await createSession(campaignId);
    const res = await request(app).delete(`/api/sessions/${sessionId}/beat-chart`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });
});

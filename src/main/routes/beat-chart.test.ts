import { describe, it, expect } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { app, db } from '../server.js';
import { BEAT_CHART_ERRORS } from '../../shared/rules/beatChart.js';

process.env.NODE_ENV = 'test';

const INVALID_UUID = 'not-a-uuid';
const UNKNOWN_UUID = randomUUID();

const VALID_CHART = {
  beats: [
    { type: 'hook', subtype: 'ambush', summary: 'Gang hits the crew en route.', completed: false },
    { type: 'development', subtype: 'revelation', summary: 'Fixer reveals the target is Arasaka.', completed: false },
    { type: 'climax', kind: 'Final Battle', subtype: 'confrontation', summary: 'Final standoff at the extraction point.', completed: false },
    { type: 'resolution', kind: 'Antagonist Escapes', subtype: 'aftermath', summary: 'Fixer pays; corpo heat rises.', completed: false },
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

  it('stores the kinds of the Climax and the Resolution', async () => {
    const sessionId = await createSession(await createCampaign());
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    expect(res.body.beats.map((b: { kind?: string }) => b.kind)).toEqual([undefined, undefined, 'Final Battle', 'Antagonist Escapes']);
  });

  // The rules of the chart (#631): each case is the valid chart with one defect
  const [HOOK, DEVELOPMENT, CLIMAX, RESOLUTION] = VALID_CHART.beats;
  const CLIFFHANGER = { ...DEVELOPMENT, type: 'cliffhanger' };
  it.each([
    ['a first Cliffhanger', [HOOK, CLIFFHANGER, DEVELOPMENT, CLIMAX, RESOLUTION]],
    ['no middle beat', [HOOK, CLIMAX, RESOLUTION]],
    ['24 beats', [HOOK, ...Array.from({ length: 21 }, (_, i) => (i % 2 ? CLIFFHANGER : DEVELOPMENT)), CLIMAX, RESOLUTION]],
  ])('accepts %s', async (_name, beats) => {
    const sessionId = await createSession(await createCampaign());
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send({ ...VALID_CHART, beats });
    expect(res.status).toBe(200);
    expect(res.body.beats).toHaveLength(beats.length);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['an unknown type', { beats: [HOOK, { ...DEVELOPMENT, type: 'bad_type' }, CLIMAX, RESOLUTION] }, BEAT_CHART_ERRORS.TYPE],
    ['a beat that is null', { beats: [HOOK, null, CLIMAX, RESOLUTION] }, BEAT_CHART_ERRORS.BEAT],
    ['25 beats', { beats: [HOOK, ...Array.from({ length: 22 }, (_, i) => (i % 2 ? CLIFFHANGER : DEVELOPMENT)), CLIMAX, RESOLUTION] }, BEAT_CHART_ERRORS.COUNT],
    ['two beats', { beats: [HOOK, RESOLUTION] }, BEAT_CHART_ERRORS.COUNT],
    ['no list of beats', { beats: undefined }, BEAT_CHART_ERRORS.COUNT],
    ['a summary that is too long', { beats: [{ ...HOOK, summary: 'x'.repeat(501) }, CLIMAX, RESOLUTION] }, BEAT_CHART_ERRORS.SUMMARY],
    ['no leading Hook', { beats: [DEVELOPMENT, CLIFFHANGER, CLIMAX, RESOLUTION] }, BEAT_CHART_ERRORS.HOOK_FIRST],
    ['a second Hook', { beats: [HOOK, DEVELOPMENT, HOOK, CLIMAX, RESOLUTION] }, BEAT_CHART_ERRORS.ONE_HOOK],
    ['no Climax', { beats: [HOOK, DEVELOPMENT, CLIFFHANGER, RESOLUTION] }, BEAT_CHART_ERRORS.ONE_CLIMAX],
    ['a second Climax', { beats: [HOOK, CLIMAX, DEVELOPMENT, CLIMAX, RESOLUTION] }, BEAT_CHART_ERRORS.ONE_CLIMAX],
    ['a beat between Climax and Resolution', { beats: [HOOK, CLIMAX, DEVELOPMENT, RESOLUTION] }, BEAT_CHART_ERRORS.ENDING],
    ['a beat after the Resolution', { beats: [HOOK, CLIMAX, RESOLUTION, DEVELOPMENT] }, BEAT_CHART_ERRORS.ENDING],
    ['two Developments in a row', { beats: [HOOK, DEVELOPMENT, DEVELOPMENT, CLIMAX, RESOLUTION] }, BEAT_CHART_ERRORS.ALTERNATE],
    ['two Cliffhangers in a row', { beats: [HOOK, CLIFFHANGER, CLIFFHANGER, CLIMAX, RESOLUTION] }, BEAT_CHART_ERRORS.ALTERNATE],
    ['a Climax without a kind', { beats: [HOOK, { ...CLIMAX, kind: undefined }, RESOLUTION] }, BEAT_CHART_ERRORS.CLIMAX_KIND],
    ['an unknown kind of Resolution', { beats: [HOOK, CLIMAX, { ...RESOLUTION, kind: '[EXAMPLE] Everybody dances' }] }, BEAT_CHART_ERRORS.RESOLUTION_KIND],
    ['an index out of range', { current_index: 99 }, 'current_index out of range'],
    ['a start that is no date', { session_start_iso: 'not-a-date' }, 'session_start_iso must be a valid ISO date string'],
  ])('refuses %s, and stores nothing', async (_name, change, error) => {
    const sessionId = await createSession(await createCampaign());
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send({ ...VALID_CHART, ...change });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
    expect((await request(app).get(`/api/sessions/${sessionId}/beat-chart`)).body).toBeNull();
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

// ── PATCH of a chart that is already stored (#631) ─────────────────────────────

describe('Beat Chart API - PATCH of a stored chart', () => {
  const stored = async (text: string): Promise<string> => {
    const sessionId = await createSession(await createCampaign());
    db.getDatabase().prepare('UPDATE sessions SET beat_chart = ? WHERE id = ?').run(text, sessionId);
    return sessionId;
  };
  const row = (sessionId: string) => (db.getDatabase().prepare('SELECT beat_chart FROM sessions WHERE id = ?').get(sessionId) as { beat_chart: string }).beat_chart;
  const patch = (sessionId: string, body: object) => request(app).patch(`/api/sessions/${sessionId}/beat-chart`).send(body);

  it('one from before the kinds loads and goes on', async () => {
    const old = { ...VALID_CHART, beats: VALID_CHART.beats.map(({ type, subtype, summary, completed }) => ({ type, subtype, summary, completed })) };
    const sessionId = await stored(JSON.stringify(old));
    expect((await request(app).get(`/api/sessions/${sessionId}/beat-chart`)).body).toEqual(old);
    const res = await patch(sessionId, { current_index: 1, beat_index: 0, completed: true });
    expect(res.status).toBe(200);
    expect(res.body.current_index).toBe(1);
    expect(res.body.beats[0].completed).toBe(true);
    expect(JSON.parse(row(sessionId))).toEqual(res.body);
  });

  const [hook, development, climax, resolution] = VALID_CHART.beats;
  it.each([
    ['two Developments in a row', JSON.stringify({ ...VALID_CHART, beats: [hook, development, development, climax, resolution] })],
    ['a beat that is no object', JSON.stringify({ ...VALID_CHART, beats: [hook, 7, climax, resolution] })],
    ['no beats', '{}'],
    ['null', 'null'],
    ['an index of another chart', JSON.stringify({ ...VALID_CHART, current_index: 9 })],
    ['damaged JSON', '{"beats":['],
  ])('one with %s is refused and stays as it is', async (_name, text) => {
    const sessionId = await stored(text);
    const res = await patch(sessionId, { beat_index: 0, completed: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(BEAT_CHART_ERRORS.STORED);
    expect(row(sessionId)).toBe(text);
  });

  it('a wrong request changes nothing', async () => {
    const text = JSON.stringify(VALID_CHART);
    const sessionId = await stored(text);
    expect((await patch(sessionId, { current_index: 1, beat_index: 0 })).body.error).toBe('completed must be a boolean');
    expect(row(sessionId)).toBe(text);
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

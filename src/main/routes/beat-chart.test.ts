import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { app, campaignManager, db, llmClient, missionService, ragSearch } from '../server.js';
import { BEAT_CHART_ERRORS, validateBeatChart } from '../../shared/rules/beatChart.js';

process.env.NODE_ENV = 'test';

const INVALID_UUID = 'not-a-uuid';
const UNKNOWN_UUID = randomUUID();

const VALID_CHART = {
  beats: [
    { type: 'hook', kind: 'Play a Cliffhanger', subtype: 'ambush', summary: 'Gang hits the crew en route.', completed: false },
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

  it('stores the kinds of the Hook, the Climax and the Resolution', async () => {
    const sessionId = await createSession(await createCampaign());
    const res = await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART);
    expect(res.body.beats.map((b: { kind?: string }) => b.kind)).toEqual(['Play a Cliffhanger', undefined, 'Final Battle', 'Antagonist Escapes']);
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
    ['a Hook without a kind', { beats: [{ ...HOOK, kind: undefined }, CLIMAX, RESOLUTION] }, BEAT_CHART_ERRORS.HOOK_KIND],
    ['an unknown kind of Hook', { beats: [{ ...HOOK, kind: '[EXAMPLE] A party' }, CLIMAX, RESOLUTION] }, BEAT_CHART_ERRORS.HOOK_KIND],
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

  it('GET says of a damaged one that it has to be replaced', async () => {
    const res = await request(app).get(`/api/sessions/${await stored('{"beats":[')}/beat-chart`);
    expect([res.status, res.body.error]).toEqual([400, BEAT_CHART_ERRORS.STORED]);
  });

  it('GET gives nothing a chart does not have', async () => {
    const sessionId = await stored(JSON.stringify({ ...VALID_CHART, extra: '[EXAMPLE]' }));
    expect((await request(app).get(`/api/sessions/${sessionId}/beat-chart`)).body).toEqual(VALID_CHART);
  });

  it('a wrong request changes nothing', async () => {
    const text = JSON.stringify(VALID_CHART);
    const sessionId = await stored(text);
    expect((await patch(sessionId, { current_index: 1, beat_index: 0 })).body.error).toBe('completed must be a boolean');
    expect(row(sessionId)).toBe(text);
  });
});

// ── The GM's step (#632) ───────────────────────────────────────────────────────

describe('Beat Chart API - PATCH of the GM', () => {
  const start = async (current_index = 0): Promise<string> => {
    const sessionId = await createSession(await createCampaign());
    await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send({ ...VALID_CHART, current_index }).expect(200);
    return sessionId;
  };
  const step = (sessionId: string, body: object) => request(app).patch(`/api/sessions/${sessionId}/beat-chart`).send({ source: 'gm', ...body });
  const read = async (sessionId: string) => (await request(app).get(`/api/sessions/${sessionId}/beat-chart`)).body;

  it('moves one beat forward once; said again it changes nothing', async () => {
    const sessionId = await start();
    const first = await step(sessionId, { current_index: 1 });
    expect([first.status, first.body.current_index, first.body.beats[0].completed]).toEqual([200, 1, true]);
    const again = await step(sessionId, { current_index: 1 });
    expect([again.status, again.body.error]).toEqual([409, BEAT_CHART_ERRORS.GM_STEP]);
    expect(await read(sessionId)).toEqual(first.body);
  });

  it.each([[0, 2], [0, 3], [1, 0], [1, 1], [3, 4], [0, '1'], [0, undefined]])('from beat %j to %j is refused', async (from, to) => {
    const sessionId = await start(from);
    const before = await read(sessionId);
    const res = await step(sessionId, { current_index: to });
    expect([res.status, res.body.error]).toEqual([409, BEAT_CHART_ERRORS.GM_STEP]);
    expect(await read(sessionId)).toEqual(before);
  });

  it('goes from the Climax to the Resolution', async () => {
    expect((await step(await start(2), { current_index: 3 })).status).toBe(200);
  });

  it('may only say where to', async () => {
    const sessionId = await start();
    expect((await step(sessionId, { current_index: 1, beat_index: 1, completed: true })).status).toBe(400);
    expect((await step(sessionId, { current_index: 1, completed: true })).status).toBe(400);
    expect((await request(app).patch(`/api/sessions/${sessionId}/beat-chart`).send({ source: 'player', current_index: 1 })).status).toBe(400);
    expect((await read(sessionId)).current_index).toBe(0);
  });

  it('does not touch a session that has ended', async () => {
    const sessionId = await start();
    await request(app).post(`/api/sessions/${sessionId}/end`).send({ end_reason: 'new_chat' }).expect(200);
    const res = await step(sessionId, { current_index: 1 });
    expect([res.status, res.body.error]).toEqual([409, BEAT_CHART_ERRORS.ENDED]);
  });
});

// ── A chart without a mission (#632) ───────────────────────────────────────────

describe('Beat Chart API - POST /:sessionId/beat-chart/generate', () => {
  /** An answer of the model with `count` beats that follows the rules. */
  const answer = (count: number) => JSON.stringify([
    { type: 'hook', kind: 'Crisis', subtype: '[EXAMPLE] start', summary: '[EXAMPLE] hook' },
    ...Array.from({ length: count - 3 }, (_, i) => ({ type: i % 2 ? 'cliffhanger' : 'development', subtype: `[EXAMPLE] ${i}`, summary: '[EXAMPLE] middle' })),
    { type: 'climax', kind: 'Final Act', subtype: '[EXAMPLE] end', summary: '[EXAMPLE] climax' },
    { type: 'resolution', kind: 'Happy Ending', subtype: '[EXAMPLE] after', summary: '[EXAMPLE] resolution' },
  ]);
  let asked: { system: string; user: string }[];
  let reply: () => Promise<string>;
  let campaignId: string;
  let sessionId: string;
  beforeEach(async () => {
    asked = [];
    reply = async () => answer(8);
    vi.spyOn(ragSearch, 'getGMContext').mockResolvedValue('');
    vi.spyOn(llmClient, 'complete').mockImplementation(async (system, user) => { asked.push({ system, user }); return { text: await reply() } as never; });
    campaignId = await createCampaign();
    sessionId = await createSession(campaignId);
  });
  afterEach(() => { vi.restoreAllMocks(); });
  const generate = (body: object = {}, id = sessionId) => request(app).post(`/api/sessions/${id}/beat-chart/generate`).send(body);
  const read = async () => (await request(app).get(`/api/sessions/${sessionId}/beat-chart`)).body;

  it('stores a chart of two beats an hour that follows the rules', async () => {
    const res = await generate({ hours: 4 });
    expect([res.status, res.body.beats.length, res.body.current_index]).toEqual([201, 8, 0]);
    expect(validateBeatChart(res.body.beats)).toEqual({ beats: res.body.beats });
    expect(await read()).toEqual(res.body);
    expect(asked[0].system).toContain('Exactly 8 beats');
  });

  it('tells the model the idea, the character and what is known of the missions under way', async () => {
    const objective = (description: string, revealed: unknown) => ({ id: randomUUID(), description, status: 'pending', revealed });
    vi.spyOn(missionService, 'getMissionStatus').mockResolvedValue({
      active_missions: [{ id: randomUUID(), name: '[EXAMPLE] Chip &amp; Run', type: 'datasteal', objectives: [objective('[EXAMPLE] get the chip', true), objective('[EXAMPLE] the betrayal', false), objective('[EXAMPLE] odd', 'yes')] }],
      available_gigs: [], completed: [],
    } as never);
    vi.spyOn(campaignManager, 'exportCharacter').mockResolvedValue({ name: '[EXAMPLE] Vex', role: 'Solo' } as never);
    expect((await generate({ idea: '[EXAMPLE] a quiet evening' })).status).toBe(201);
    const { system, user } = asked[0];
    for (const part of ['[EXAMPLE] a quiet evening', '[EXAMPLE] Chip & Run', '[EXAMPLE] get the chip', '[EXAMPLE] Vex', 'Solo']) expect(user).toContain(part);
    expect(user).not.toMatch(/betrayal|odd/);
    expect(system).not.toContain('quiet evening');
  });

  it('goes on without them when the campaign cannot be read', async () => {
    vi.spyOn(missionService, 'getMissionStatus').mockRejectedValue(new Error('[EXAMPLE]'));
    vi.spyOn(campaignManager, 'exportCharacter').mockRejectedValue(new Error('[EXAMPLE]'));
    expect((await generate()).status).toBe(201);
  });

  it.each([
    [{ hours: 1 }, BEAT_CHART_ERRORS.HOURS], [{ hours: '4' }, BEAT_CHART_ERRORS.HOURS], [{ hours: null }, BEAT_CHART_ERRORS.HOURS],
    [{ only_if_none: false }, BEAT_CHART_ERRORS.ONLY_IF_NONE], [{ only_if_none: 'true' }, BEAT_CHART_ERRORS.ONLY_IF_NONE], [{ mission_id: 'x' }, 'Invalid mission_id format'],
    [{ idea: 7 }, BEAT_CHART_ERRORS.IDEA], [{ idea: 'x'.repeat(1001) }, BEAT_CHART_ERRORS.IDEA],
  ])('%j is refused before the model is asked', async (body, error) => {
    const res = await generate(body);
    expect([res.status, res.body.error, asked.length]).toEqual([400, error, 0]);
  });

  it('refuses an unknown, a badly named and an ended session', async () => {
    expect((await generate({}, UNKNOWN_UUID)).status).toBe(404);
    expect((await generate({}, INVALID_UUID)).status).toBe(400);
    await request(app).post(`/api/sessions/${sessionId}/end`).send({ end_reason: 'new_chat' }).expect(200);
    const res = await generate();
    expect([res.status, res.body.error, asked.length]).toEqual([409, BEAT_CHART_ERRORS.ENDED, 0]);
  });

  it('keeps what the player saved while the model wrote', async () => {
    reply = async () => { await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART).expect(200); return answer(8); };
    const res = await generate();
    expect([res.status, res.body.error]).toEqual([409, BEAT_CHART_ERRORS.CHANGED]);
    expect(await read()).toEqual(VALID_CHART);
  });

  it('only_if_none: never in place of a chart, there before or saved meanwhile (#24)', async () => {
    reply = async () => { await request(app).put(`/api/sessions/${sessionId}/beat-chart`).send(VALID_CHART).expect(200); return answer(8); };
    const meanwhile = await generate({ only_if_none: true });
    expect([meanwhile.status, meanwhile.body.error, asked.length]).toEqual([409, BEAT_CHART_ERRORS.EXISTS, 1]);
    const before = await generate({ only_if_none: true });
    expect([before.status, before.body.error, asked.length]).toEqual([409, BEAT_CHART_ERRORS.EXISTS, 1]);
    expect(await read()).toEqual(VALID_CHART);
    await request(app).delete(`/api/sessions/${sessionId}/beat-chart`).expect(200);
    reply = async () => answer(8);
    expect((await generate({ only_if_none: true })).status).toBe(201);
  });

  it('mission_id: the job just taken comes before the newest ones (#24)', async () => {
    const missions = ['a', 'b', 'c', 'd'].map((n) => ({ id: randomUUID(), name: `[EXAMPLE] job ${n}`, type: 'datasteal', objectives: [] }));
    vi.spyOn(missionService, 'getMissionStatus').mockResolvedValue({ active_missions: missions, available_gigs: [], completed: [] } as never);
    await generate({ mission_id: missions[0].id });
    expect([...asked[0].user.matchAll(/job (\w)/g)].map((m) => m[1])).toEqual(['a', 'd', 'c']);
  });

  it('says so when the session ended while the model wrote', async () => {
    reply = async () => { db.getDatabase().prepare("UPDATE sessions SET ended_at = '2026-12-30' WHERE id = ?").run(sessionId); return answer(8); };
    const res = await generate();
    expect([res.status, res.body.error]).toEqual([409, BEAT_CHART_ERRORS.ENDED]);
  });

  it.each([
    ['fails', async () => { throw new Error('[EXAMPLE] secret detail'); }, 1],
    ['breaks the rules twice', async () => answer(5).replace('secret', ''), 2],
  ])('a model that %s leaves everything as it was', async (_name, says, times) => {
    reply = says as () => Promise<string>;
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await generate();
    expect([res.status, res.body.error, asked.length]).toEqual([503, BEAT_CHART_ERRORS.GENERATE, times]);
    expect(await read()).toBeNull();
    expect(JSON.stringify(log.mock.calls)).not.toContain('[EXAMPLE]');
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

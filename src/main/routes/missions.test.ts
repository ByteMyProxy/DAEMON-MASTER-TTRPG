// #631: how long a session may be for its Beat Chart. Invented [EXAMPLE] data only.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, gameDataService, llmClient, ragSearch } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { BEAT_CHART_ERRORS } from '../../shared/rules/beatChart.js';

let campaignId: string;
beforeAll(async () => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'));
  gameDataService.reloadGameData();
  campaignId = (await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Pacing', tone: 'gritty' })).body.id as string;
  await request(app).post('/api/sessions/start').send({ campaign_id: campaignId }).expect(201);
});

let systems: string[];
beforeEach(() => {
  vi.restoreAllMocks();
  systems = [];
  vi.spyOn(ragSearch, 'getGMContext').mockResolvedValue('');
  vi.spyOn(llmClient, 'complete').mockImplementation(async (system) => { systems.push(system); return { text: '[]' } as never; });
});

const generate = (body: object) => request(app).post(`/api/missions/generate/${campaignId}`).send({ type: 'datasteal', danger: 'typical', ...body });

describe('POST /api/missions/generate/:campaignId, sessionLengthHours', () => {
  it.each([[{ sessionLengthHours: 1.5 }, 3], [{ sessionLengthHours: 12 }, 24], [{}, 8]])('%j asks for %s beats', async (body, count) => {
    expect((await generate(body)).status).toBe(200);
    expect(systems[1]).toContain(`Exactly ${count} beats`);
  });

  it.each([1, 1.25, 12.5, '4', null])('%j is refused before the model is asked', async (sessionLengthHours) => {
    const res = await generate({ sessionLengthHours });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(BEAT_CHART_ERRORS.HOURS);
    expect(systems).toHaveLength(0);
  });
});

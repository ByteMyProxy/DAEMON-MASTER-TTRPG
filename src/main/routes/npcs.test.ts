import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app } from '../server.js';

process.env.NODE_ENV = 'test';

// Helper: create a campaign and return its ID
async function createCampaign(): Promise<string> {
  const res = await request(app)
    .post('/api/campaigns')
    .send({ name: 'NPC Test Campaign', tone: 'neon-noir' });
  return res.body.id as string;
}

// Helper: create an NPC and return its ID
async function createNpc(campaignId: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const res = await request(app)
    .post(`/api/campaigns/${campaignId}/npcs`)
    .send({ name: 'Viktor', relationship: 'friendly', first_met: 'Night City', ...overrides });
  return res.body.id as string;
}

describe('NPC API - list', () => {
  it('returns empty array for new campaign', async () => {
    const campaignId = await createCampaign();
    const res = await request(app).get(`/api/campaigns/${campaignId}/npcs`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns 400 for non-existent campaign with invalid UUID', async () => {
    const res = await request(app).get('/api/campaigns/not-a-uuid/npcs');
    expect(res.status).toBe(400);
  });
});

describe('NPC API - create', () => {
  it('creates an NPC and returns 201', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/npcs`)
      .send({ name: 'Rogue', relationship: 'neutral', first_met: 'Afterlife' });
    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.name).toBe('Rogue');
    expect(res.body.relationship).toBe('neutral');
    expect(Array.isArray(res.body.personality_traits)).toBe(true);
  });

  it('returns 400 for missing required name', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/npcs`)
      .send({ relationship: 'friendly', first_met: 'Night City' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for invalid relationship enum', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/npcs`)
      .send({ name: 'Test', relationship: 'frenemy', first_met: 'bar' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for name exceeding maxLength', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/npcs`)
      .send({ name: 'x'.repeat(200), relationship: 'neutral', first_met: 'somewhere' });
    expect(res.status).toBe(400);
  });
});

describe('NPC API - get', () => {
  it('gets NPC by id', async () => {
    const campaignId = await createCampaign();
    const npcId = await createNpc(campaignId, { name: 'Johnny' });
    const res = await request(app).get(`/api/campaigns/${campaignId}/npcs/${npcId}`);
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Johnny');
  });

  it('returns 404 for non-existent NPC (valid UUID)', async () => {
    const campaignId = await createCampaign();
    const res = await request(app).get(`/api/campaigns/${campaignId}/npcs/00000000-0000-4000-8000-000000000000`);
    expect(res.status).toBe(404);
  });

  it('returns 400 for invalid NPC UUID', async () => {
    const campaignId = await createCampaign();
    const res = await request(app).get(`/api/campaigns/${campaignId}/npcs/not-a-uuid`);
    expect(res.status).toBe(400);
  });
});

describe('NPC API - update', () => {
  it('updates NPC notes and returns 200', async () => {
    const campaignId = await createCampaign();
    const npcId = await createNpc(campaignId);
    const res = await request(app)
      .patch(`/api/campaigns/${campaignId}/npcs/${npcId}`)
      .send({ notes: 'Fixer contact at Afterlife' });
    expect(res.status).toBe(200);
    expect(res.body.notes).toBe('Fixer contact at Afterlife');
  });
});

describe('NPC API - delete', () => {
  it('deletes NPC and returns 204', async () => {
    const campaignId = await createCampaign();
    const npcId = await createNpc(campaignId);
    const deleteRes = await request(app).delete(`/api/campaigns/${campaignId}/npcs/${npcId}`);
    expect(deleteRes.status).toBe(204);
    const getRes = await request(app).get(`/api/campaigns/${campaignId}/npcs/${npcId}`);
    expect(getRes.status).toBe(404);
  });
});

describe('NPC API - relations', () => {
  it('adds a relation and returns 201', async () => {
    const campaignId = await createCampaign();
    const npcId = await createNpc(campaignId, { name: 'Padre' });
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/npcs/${npcId}/relations`)
      .send({ relation_type: 'ally', description: 'Old friend from the Blistering Love era' });
    expect(res.status).toBe(201);
    expect(res.body.relation_type).toBe('ally');
  });

  it('returns 404 when target_npc_id from different campaign', async () => {
    const campaignId = await createCampaign();
    const otherCampaignId = await createCampaign();
    const npcId = await createNpc(campaignId);
    const otherNpcId = await createNpc(otherCampaignId);
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/npcs/${npcId}/relations`)
      .send({ relation_type: 'enemy', target_npc_id: otherNpcId });
    expect(res.status).toBe(404);
  });
});

describe('NPC API - interactions', () => {
  it('adds interaction and updates last_interaction', async () => {
    const campaignId = await createCampaign();
    const npcId = await createNpc(campaignId, { name: 'Dum Dum' });
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/npcs/${npcId}/interactions`)
      .send({ summary: 'Met at the Maelstrom hideout' });
    expect(res.status).toBe(201);
    expect(res.body.summary).toBe('Met at the Maelstrom hideout');
    const npcRes = await request(app).get(`/api/campaigns/${campaignId}/npcs/${npcId}`);
    expect(npcRes.body.last_interaction).not.toBeNull();
  });

  it('#742: a session named with it must be of the same campaign', async () => {
    const [campaignId, other] = [await createCampaign(), await createCampaign()];
    const npcId = await createNpc(campaignId);
    const [own, foreign] = await Promise.all([campaignId, other].map(async (id) => (await request(app).post('/api/sessions/start').send({ campaign_id: id })).body.id as string));
    const add = (sessionId: unknown) => request(app).post(`/api/campaigns/${campaignId}/npcs/${npcId}/interactions`).send({ summary: '[EXAMPLE]', sessionId });
    for (const id of [foreign, 'x', 5]) expect((await add(id)).status).toBe(400);
    expect((await add(own)).status).toBe(201);
    expect((await add(null)).status).toBe(201);
  });
});

describe('NPC API - FTS5 search', () => {
  it('returns NPC when searched by name', async () => {
    const campaignId = await createCampaign();
    await createNpc(campaignId, { name: 'RogueFTS' });
    const res = await request(app).get(`/api/campaigns/${campaignId}/npcs?search=RogueFTS`);
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    expect(res.body[0].name).toBe('RogueFTS');
  });
});

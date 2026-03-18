import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app } from '../server.js';

process.env.NODE_ENV = 'test';

async function createCampaign(): Promise<string> {
  const res = await request(app)
    .post('/api/campaigns')
    .send({ name: 'Intel Test Campaign', tone: 'gritty' });
  return res.body.id as string;
}

async function createNpc(campaignId: string): Promise<string> {
  const res = await request(app)
    .post(`/api/campaigns/${campaignId}/npcs`)
    .send({ name: 'Intel NPC', relationship: 'neutral', first_met: 'Night City' });
  return res.body.id as string;
}

describe('Intel API - list', () => {
  it('returns empty array for new campaign', async () => {
    const campaignId = await createCampaign();
    const res = await request(app).get(`/api/campaigns/${campaignId}/intel`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe('Intel API - create', () => {
  it('creates manual intel item and returns 201', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/intel`)
      .send({
        description: 'Arasaka server login credentials found in R&D lab',
        acquired_at: '2045-03-15',
        source: 'manual',
      });
    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.description).toBe('Arasaka server login credentials found in R&D lab');
    expect(res.body.attributed_npc_id).toBeNull();
  });

  it('returns 400 for missing description', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/campaigns/${campaignId}/intel`)
      .send({ acquired_at: '2045-03-15' });
    expect(res.status).toBe(400);
  });
});

describe('Intel API - attribute', () => {
  it('attributes intel to NPC', async () => {
    const campaignId = await createCampaign();
    const npcId = await createNpc(campaignId);
    const intelRes = await request(app)
      .post(`/api/campaigns/${campaignId}/intel`)
      .send({ description: 'Test intel', acquired_at: '2045-03-15' });
    const intelId = intelRes.body.id as string;

    const res = await request(app)
      .patch(`/api/campaigns/${campaignId}/intel/${intelId}`)
      .send({ attributed_npc_id: npcId });
    expect(res.status).toBe(200);
    expect(res.body.attributed_npc_id).toBe(npcId);
    expect(res.body.attributed_at).not.toBeNull();
  });

  it('returns 404 when npc from different campaign', async () => {
    const campaignId = await createCampaign();
    const otherCampaignId = await createCampaign();
    const otherNpcId = await createNpc(otherCampaignId);
    const intelRes = await request(app)
      .post(`/api/campaigns/${campaignId}/intel`)
      .send({ description: 'Test intel', acquired_at: '2045-03-15' });
    const intelId = intelRes.body.id as string;

    const res = await request(app)
      .patch(`/api/campaigns/${campaignId}/intel/${intelId}`)
      .send({ attributed_npc_id: otherNpcId });
    expect(res.status).toBe(404);
  });
});

describe('Intel API - resolve', () => {
  it('marks intel as resolved', async () => {
    const campaignId = await createCampaign();
    const intelRes = await request(app)
      .post(`/api/campaigns/${campaignId}/intel`)
      .send({ description: 'Resolved item', acquired_at: '2045-03-15' });
    const intelId = intelRes.body.id as string;

    const res = await request(app)
      .patch(`/api/campaigns/${campaignId}/intel/${intelId}`)
      .send({ resolved: true });
    expect(res.status).toBe(200);
    expect(res.body.resolved_at).not.toBeNull();
  });
});

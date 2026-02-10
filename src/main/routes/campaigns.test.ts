import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../server.js';

// Set test environment to prevent server from listening
process.env.NODE_ENV = 'test';

describe('Campaign API - security', () => {
  it('sets security headers', async () => {
    const res = await request(app).get('/health');

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
  });

  it('safely stores SQL injection in campaign names', async () => {
    const malicious = "'; DROP TABLE campaigns; --";
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: malicious, tone: 'gritty' });

    expect(res.status).toBe(201);
    expect(res.body.name).toBe(malicious);

    // Verify API still works
    const listRes = await request(app).get('/api/campaigns');
    expect(listRes.status).toBe(200);
  });

  it('rejects missing campaign name', async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ tone: 'gritty' });

    expect(res.status).toBe(400);
  });

  it('rejects invalid tone', async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Test', tone: 'invalid-tone' });

    expect(res.status).toBe(400);
  });

  it('rejects oversized tone strings', async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Test', tone: 'a'.repeat(21) });

    expect(res.status).toBe(400);
  });
});

describe('Campaign API - CRUD', () => {
  it('creates a campaign', async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Test Campaign', tone: 'neon-noir' });

    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.name).toBe('Test Campaign');
    expect(res.body.tone).toBe('neon-noir');
  });

  it('lists campaigns', async () => {
    await request(app)
      .post('/api/campaigns')
      .send({ name: 'Campaign 1', tone: 'gritty' });

    const res = await request(app).get('/api/campaigns');

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
  });

  it('gets campaign by id', async () => {
    const createRes = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Get Me', tone: 'heroic' });

    const res = await request(app).get(`/api/campaigns/${createRes.body.id}`);

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Get Me');
  });

  it('returns 400 for invalid UUID format', async () => {
    const res = await request(app).get('/api/campaigns/nonexistent-id');

    expect(res.status).toBe(400);
  });

  it('returns 404 for nonexistent campaign with valid UUID', async () => {
    const res = await request(app).get('/api/campaigns/00000000-0000-4000-8000-000000000000');

    expect(res.status).toBe(404);
  });

  it('deletes a campaign', async () => {
    const createRes = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Delete Me', tone: 'survival' });

    const deleteRes = await request(app)
      .delete(`/api/campaigns/${createRes.body.id}`);

    expect(deleteRes.status).toBe(204);
  });

  it('activates a campaign', async () => {
    const createRes = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Activate Me', tone: 'gritty' });

    const activateRes = await request(app)
      .post(`/api/campaigns/${createRes.body.id}/activate`);

    expect(activateRes.status).toBe(200);
    expect(activateRes.body.success).toBe(true);

    const activeRes = await request(app).get('/api/campaigns/active/current');
    expect(activeRes.status).toBe(200);
    expect(activeRes.body.name).toBe('Activate Me');
  });
});

describe('Health check', () => {
  it('returns ok', async () => {
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});

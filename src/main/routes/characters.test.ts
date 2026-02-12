import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app } from '../server.js';

process.env.NODE_ENV = 'test';

const validCharacter = {
  name: 'V',
  role: 'Solo',
  stats: { INT: 6, REF: 8, DEX: 7, TECH: 5, COOL: 6, WILL: 5, LUCK: 4, MOVE: 7, BODY: 7, EMP: 5 },
  hp: { current: 40, max: 40 },
  skills: [],
  cyberware: [],
  gear: [],
  weapons: [],
};

describe('Character Library API - CRUD', () => {
  let characterId: string;

  it('POST /api/characters - creates a character', async () => {
    const res = await request(app)
      .post('/api/characters')
      .send({ data: validCharacter });

    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.name).toBe('V');
    expect(res.body.role).toBe('Solo');
    expect(res.body.data.name).toBe('V');
    expect(res.body.created_at).toBeTruthy();
    expect(res.body.updated_at).toBeTruthy();
    characterId = res.body.id;
  });

  it('POST /api/characters - rejects missing data', async () => {
    const res = await request(app)
      .post('/api/characters')
      .send({});

    expect(res.status).toBe(400);
  });

  it('POST /api/characters - rejects invalid role', async () => {
    const res = await request(app)
      .post('/api/characters')
      .send({ data: { name: 'Bad', role: 'InvalidRole' } });

    expect(res.status).toBe(400);
  });

  it('GET /api/characters - lists characters', async () => {
    const res = await request(app).get('/api/characters');

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
  });

  it('GET /api/characters/:id - gets single character', async () => {
    const res = await request(app).get(`/api/characters/${characterId}`);

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('V');
    expect(res.body.data).toBeTruthy();
  });

  it('GET /api/characters/:id - rejects invalid UUID', async () => {
    const res = await request(app).get('/api/characters/not-a-uuid');

    expect(res.status).toBe(400);
  });

  it('GET /api/characters/:id - returns 404 for nonexistent UUID', async () => {
    const res = await request(app).get('/api/characters/00000000-0000-4000-8000-000000000000');

    expect(res.status).toBe(404);
  });

  it('PUT /api/characters/:id - updates character', async () => {
    const updated = { ...validCharacter, name: 'Johnny', role: 'Rockerboy' as const };
    const res = await request(app)
      .put(`/api/characters/${characterId}`)
      .send({ data: updated });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Johnny');
    expect(res.body.role).toBe('Rockerboy');
  });

  it('PUT /api/characters/:id - rejects invalid data', async () => {
    const res = await request(app)
      .put(`/api/characters/${characterId}`)
      .send({ data: { name: '', role: 'Solo' } });

    expect(res.status).toBe(400);
  });

  it('DELETE /api/characters/:id - deletes character', async () => {
    const res = await request(app).delete(`/api/characters/${characterId}`);

    expect(res.status).toBe(204);
  });

  it('DELETE /api/characters/:id - returns 404 for nonexistent UUID', async () => {
    const res = await request(app).delete('/api/characters/00000000-0000-4000-8000-000000000000');

    expect(res.status).toBe(404);
  });

  it('GET /api/characters/:id - returns 404 after delete', async () => {
    const res = await request(app).get(`/api/characters/${characterId}`);

    expect(res.status).toBe(404);
  });
});

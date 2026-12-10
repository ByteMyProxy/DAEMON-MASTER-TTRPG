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

// #259 2b-8 / 2b-15: library schema accepts the PDF combat fields
describe('Character Library API - combat fields (#259)', () => {
  const create = (data: Record<string, unknown>) =>
    request(app).post('/api/characters').send({ data: { ...validCharacter, ...data } });

  it('accepts death_save 14 (BODY can reach 14)', async () => {
    const res = await create({ name: 'DS14', death_save: 14 });
    expect(res.status).toBe(201);
    expect(res.body.data.death_save).toBe(14);
  });

  it('rejects death_save 15', async () => {
    expect((await create({ name: 'DS15', death_save: 15 })).status).toBe(400);
  });

  it('accepts death_save_penalty 0-50 integers, rejects 51 and 1.5', async () => {
    expect((await create({ name: 'Pen50', death_save_penalty: 50 })).status).toBe(201);
    expect((await create({ name: 'Pen51', death_save_penalty: 51 })).status).toBe(400);
    expect((await create({ name: 'PenFrac', death_save_penalty: 1.5 })).status).toBe(400);
  });

  it('accepts an injury with quick_fixed and the table fields', async () => {
    const res = await create({
      name: 'Quick Fixed',
      critical_injuries: [{
        name: 'Collapsed Lung', effect: 'e', body_part: 'body', treated: false, quick_fixed: true,
        roll: 4, death_save_penalty: 1, quick_fix: 'Paramedic DV15', treatment: 'Surgery DV15',
      }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.critical_injuries[0].quick_fixed).toBe(true);
  });

  it('rejects an unknown injury key', async () => {
    const res = await create({
      name: 'Bad Injury',
      critical_injuries: [{ name: 'X', effect: 'e', body_part: 'body', treated: false, treatment_dv: 13 }],
    });
    expect(res.status).toBe(400);
  });

  it('rejects injury roll 13 and injury penalty 11', async () => {
    const base = { name: 'X', effect: 'e', body_part: 'body', treated: false };
    expect((await create({ name: 'Roll13', critical_injuries: [{ ...base, roll: 13 }] })).status).toBe(400);
    expect((await create({ name: 'Pen11', critical_injuries: [{ ...base, death_save_penalty: 11 }] })).status).toBe(400);
  });

  it('accepts stabilized: true, rejects stabilized: "yes"', async () => {
    expect((await create({ name: 'Stab', stabilized: true })).status).toBe(201);
    expect((await create({ name: 'StabBad', stabilized: 'yes' })).status).toBe(400);
  });

  it('a saved character with a Level 8 skill is created and read back unchanged (no creation cap)', async () => {
    const skills = [{ name: 'Handgun', level: 8, stat: 'REF' }];
    const res = await create({ name: 'Veteran', skills });
    expect(res.status).toBe(201);
    const read = await request(app).get(`/api/characters/${res.body.id}`);
    expect(read.status).toBe(200);
    expect(read.body.data.skills).toEqual(skills);
  });
});

// #270 (plan .omc/02_plans/resolved/issue-270.md Phase 2, security): client-created cyberware item_data can never carry
// armor SP fields (`cyberwareItemSchema` additionalProperties: false), so cyberware SP comes only from server data.
describe('Character Library API - cyberware schema pin (#270)', () => {
  const ware = { name: 'Example Skin Mesh', type: 'internal', humanity_cost: 2, active: true };

  it('accepts a cyberware item with only the schema fields', async () => {
    const res = await request(app).post('/api/characters').send({ data: { ...validCharacter, cyberware: [ware] } });
    expect(res.status).toBe(201);
  });

  for (const extra of [{ sp: 50 }, { description: '[EXAMPLE] armor SP40' }, { current_sp: 40 }]) {
    it(`rejects a cyberware item carrying ${Object.keys(extra)[0]} -> 400`, async () => {
      const res = await request(app).post('/api/characters').send({ data: { ...validCharacter, cyberware: [{ ...ware, ...extra }] } });
      expect(res.status).toBe(400);
    });
  }
});

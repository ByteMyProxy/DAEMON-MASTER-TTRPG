// Issue #293 (plan: .omc/02_plans/issue-293.md, Phase 2). Harness: the routes/inventory.humanity.test.ts pattern (supertest
// against the server.ts app, per-file DATA_DIR, literal rows in <DATA_DIR>/expansions/cyberpunk-red.json):
//   Cybereye { cost:100, humanity_loss:'7 (2d6)', foundational:true, slots_provided:3, max_per_character:2 }
// (the catalog row also carries destroyed: true and medical_grade: true, to check that checkout strips them).
// Routes: POST /api/inventory/:characterId/cyberware/:inventoryId/destroy | /repair | /medical-grade, body {} only.
// Character: EMP 4, humanity 40, balance 1000.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { app, db, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';

process.env.NODE_ENV = 'test';

const CYBEREYE = {
  name: 'Cybereye', type: 'cyberoptics', cost: 100, install: 'clinic', humanity_loss: '7 (2d6)',
  foundational: true, slots_provided: 3, max_per_character: 2,
};
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');

const baseCharacter = {
  name: 'Chrome',
  role: 'Solo',
  ...legalBuild({ BODY: 6, EMP: 4 }),
  hp: { current: 35, max: 35 },
  humanity: 40,
  cyberware: [], gear: [], weapons: [],
};

beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ cyberware: [{ ...CYBEREYE, destroyed: true, medical_grade: true }] }));
  gameDataService.reloadGameData();
});

afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
});

const raw = () => db.getDatabase();

async function createCharacter(): Promise<string> {
  const res = await request(app).post('/api/characters').send({ data: baseCharacter });
  expect(res.status).toBe(201);
  const id = res.body.id as string;
  raw().prepare('INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)').run(id, 1000, 'x');
  return id;
}

function insertEye(c: string, o: { equipped?: 0 | 1; slot?: string | null; destroyed?: boolean } = {}): string {
  const id = uuidv4();
  const data = o.destroyed ? { ...CYBEREYE, destroyed: true } : CYBEREYE;
  raw().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, 'cyberware:Cybereye', 'Cybereye', 'cyberware', ?, 1, 100, ?, ?, ?)
  `).run(id, c, JSON.stringify(data), new Date().toISOString(), o.equipped ?? 0, o.slot ?? null);
  return id;
}

const url = (c: string, i: string, action: string) => `/api/inventory/${c}/cyberware/${i}/${action}`;
const ACTIONS = ['destroy', 'repair', 'medical-grade'] as const;
const dataOf = (id: string): Record<string, unknown> =>
  JSON.parse((raw().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(id) as { item_data: string }).item_data);
const balanceOf = (c: string): number =>
  (raw().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(c) as { balance: number }).balance;

describe('cyberware condition routes (#293)', () => {
  it('POST destroy marks the row; GET items shows the flag', async () => {
    const c = await createCharacter();
    const eye = insertEye(c, { equipped: 1, slot: 'left' });
    const res = await request(app).post(url(c, eye, 'destroy')).send({});
    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(true);
    expect(res.body.item.id).toBe(eye);
    const items = await request(app).get(`/api/inventory/${c}/items`);
    expect(items.status).toBe(200);
    const row = (items.body.items as Array<{ id: string; item_data: string }>).find(i => i.id === eye);
    expect(JSON.parse(row!.item_data).destroyed).toBe(true);
  });

  it('POST repair answers the hint and clears the flag', async () => {
    const c = await createCharacter();
    const eye = insertEye(c, { destroyed: true });
    const res = await request(app).post(url(c, eye, 'repair')).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ repaired: true, hint: { category: 'premium', dv: 17, time: '1 Day' } });
    expect(Object.prototype.hasOwnProperty.call(dataOf(eye), 'destroyed')).toBe(false);
  });

  it('POST medical-grade charges 50eb', async () => {
    const c = await createCharacter();
    const eye = insertEye(c, { equipped: 1, slot: 'left', destroyed: true });
    const res = await request(app).post(url(c, eye, 'medical-grade')).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ cost: 50, balance: 950 });
    const bal = await request(app).get(`/api/inventory/${c}/balance`);
    expect(bal.body.balance).toBe(950);
  });

  it('bodies are strict', async () => {
    const c = await createCharacter();
    const eye = insertEye(c, { equipped: 1, slot: 'left' });
    expect((await request(app).post(url(c, eye, 'destroy')).send({ destroyed: false })).status).toBe(400);
    expect((await request(app).post(url(c, eye, 'repair')).send({ dv: 5 })).status).toBe(400);
    expect((await request(app).post(url(c, eye, 'medical-grade')).send({ cost: 0 })).status).toBe(400);
    expect(Object.prototype.hasOwnProperty.call(dataOf(eye), 'destroyed')).toBe(false);
    expect(balanceOf(c)).toBe(1000);
    expect((await request(app).post(url(c, eye, 'repair')).send({})).status).toBe(200);
  });

  it('UUID checks answer fixed 400 texts', async () => {
    const c = await createCharacter();
    const eye = insertEye(c);
    for (const action of ACTIONS) {
      const badChar = await request(app).post(url('abc', eye, action)).send({});
      expect(badChar.status).toBe(400);
      expect(badChar.body.error).toBe('Invalid character ID format');
      const badItem = await request(app).post(url(c, 'abc', action)).send({});
      expect(badItem.status).toBe(400);
      expect(badItem.body.error).toBe('Invalid inventory item ID format');
    }
  });

  it('unknown or foreign rows answer 404 Inventory item not found', async () => {
    const a = await createCharacter();
    const b = await createCharacter();
    const eye = insertEye(a, { equipped: 1, slot: 'left', destroyed: true });
    for (const action of ACTIONS) {
      for (const [c, i] of [[a, uuidv4()], [b, eye]]) {
        const res = await request(app).post(url(c, i, action)).send({});
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ error: 'Inventory item not found' });
      }
    }
    expect(dataOf(eye).destroyed).toBe(true);
    expect(balanceOf(a)).toBe(1000);
  });

  it('medical-grade on a working row answers the fixed 400', async () => {
    const c = await createCharacter();
    const eye = insertEye(c, { equipped: 1, slot: 'left' });
    const res = await request(app).post(url(c, eye, 'medical-grade')).send({});
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Only destroyed cyberware can be replaced' });
    expect(balanceOf(c)).toBe(1000);
  });

  it('install of a destroyed row answers the fixed 400', async () => {
    const c = await createCharacter();
    const eye = insertEye(c, { destroyed: true });
    const res = await request(app).post(url(c, eye, 'install')).send({ side: 'left', choice: 'average' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Repair this cyberware before installing it' });
  });

  it('selling a destroyed row pays 0', async () => {
    const c = await createCharacter();
    const eye = insertEye(c, { destroyed: true });
    const res = await request(app).post(`/api/inventory/${c}/sell`).send({ inventoryId: eye });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sellPrice: 0, newBalance: 1000 });
  });

  it('checkout response carries no server-only flag', async () => {
    const c = await createCharacter();
    const res = await request(app).post(`/api/inventory/${c}/checkout`)
      .send({ items: [{ itemKey: 'cyberware:cybereye', quantity: 1 }], source: 'street' });
    expect(res.status).toBe(201);
    const data = JSON.parse(res.body.items[0].item_data);
    expect(Object.prototype.hasOwnProperty.call(data, 'destroyed')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(data, 'medical_grade')).toBe(false);
  });

  it('server.ts rate-limits the three paths before app.use(/api/inventory)', () => {
    const src = fs.readFileSync(path.resolve('./src/main/server.ts'), 'utf-8');
    const mount = src.indexOf("app.use('/api/inventory'");
    expect(mount).toBeGreaterThan(0);
    for (const action of ACTIONS) {
      const line = `app.post('/api/inventory/:characterId/cyberware/:inventoryId/${action}', writeRateLimit);`;
      const at = src.indexOf(line);
      expect(at).toBeGreaterThan(0);
      expect(src.indexOf(line, at + 1)).toBe(-1);
      expect(at).toBeLessThan(mount);
    }
  });
});

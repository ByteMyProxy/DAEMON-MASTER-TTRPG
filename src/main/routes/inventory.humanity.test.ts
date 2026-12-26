// Issue #292 (plan: .omc/02_plans/issue-292.md, Phase 2 only; the campaign mirror route tests are Phase 3 in
// inventory.humanityMirror.test.ts). Harness: the routes/inventory.cyberware.test.ts pattern (supertest
// against the server.ts app, per-file DATA_DIR).
// Fixture: <per-file DATA_DIR>/expansions/cyberpunk-red.json with literal Neural Link '7 (2d6)' and Hidden Holster rows.
// Character: EMP 4, humanity 40 unless stated.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { app, db, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_MEDICAL } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';

process.env.NODE_ENV = 'test';

const CW = { cost: 100, install: 'clinic' };
const CYBERWARE = [
  { ...CW, name: 'Neural Link', type: 'neuralware', humanity_loss: '7 (2d6)', foundational: true, slots_provided: 5 },
  { ...CW, name: 'Hidden Holster', type: 'external', humanity_loss: '7 (2d6)' },
];
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');

const baseCharacter = {
  name: 'Chrome',
  role: 'Solo',
  ...legalBuild({ BODY: 6, EMP: 4 }),
  humanity: 40,
  cyberware: [], gear: [], weapons: [],
};

beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ cyberware: CYBERWARE, 'medical-services': SYN_MEDICAL }));
  gameDataService.reloadGameData();
});

afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
});

const raw = () => db.getDatabase();

async function createCharacter(overrides: Record<string, unknown> = {}): Promise<string> {
  const res = await request(app).post('/api/characters').send({ data: { ...baseCharacter, ...overrides } });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function buy(characterId: string, itemKey: string): Promise<string> {
  const res = await request(app).post(`/api/inventory/${characterId}/checkout`)
    .send({ items: [{ itemKey, quantity: 1 }], source: 'street' });
  expect(res.status).toBe(201);
  return res.body.items[0].id as string;
}

function insertCw(characterId: string, name: string, data: unknown): string {
  const id = uuidv4();
  raw().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at)
    VALUES (?, ?, ?, ?, 'cyberware', ?, 1, 100, ?)
  `).run(id, characterId, 'cyberware:custom', name, JSON.stringify(data), new Date().toISOString());
  return id;
}

const humanityOf = (c: string): unknown =>
  JSON.parse((raw().prepare('SELECT data FROM characters WHERE id = ?').get(c) as { data: string }).data).humanity;
const pendingCount = (c: string): number =>
  (raw().prepare('SELECT COUNT(*) AS n FROM cyberware_hl_pending WHERE character_id = ?').get(c) as { n: number }).n;

const hlRollUrl = (c: string, i: string) => `/api/inventory/${c}/cyberware/${i}/hl-roll`;
const installUrl = (c: string, i: string) => `/api/inventory/${c}/cyberware/${i}/install`;
const therapyUrl = (c: string) => `/api/inventory/${c}/humanity/therapy`;

describe('POST /api/inventory/:characterId/cyberware/:inventoryId/hl-roll (#292)', () => {
  it('validates params and body', async () => {
    const c = await createCharacter();
    const nl = await buy(c, 'cyberware:neural link');
    expect((await request(app).post(hlRollUrl('not-a-uuid', nl)).send({})).status).toBe(400);
    expect((await request(app).post(hlRollUrl(c, 'not-a-uuid')).send({})).status).toBe(400);
    expect((await request(app).post(hlRollUrl(c, nl)).send({ total: 1 })).status).toBe(400);
    expect((await request(app).post(hlRollUrl(c, nl)).send({ side: 'up' })).status).toBe(400);
    expect(pendingCount(c)).toBe(0);
  });

  it('returns the server roll', async () => {
    const c = await createCharacter();
    const nl = await buy(c, 'cyberware:neural link');
    const res = await request(app).post(hlRollUrl(c, nl)).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ needs_choice: true, expr: '7 (2d6)', average: 7 });
    expect(res.body.dice).toHaveLength(2);
    for (const d of res.body.dice) expect(d >= 1 && d <= 6).toBe(true);
    expect(res.body.total).toBe(res.body.dice[0] + res.body.dice[1]);
    expect(typeof res.body.expires_at).toBe('string');
  });

  it('an over-long or empty item name gives a fixed 400', async () => {
    const c = await createCharacter();
    const long = insertCw(c, 'L'.repeat(200), { humanity_loss: '2d6' });
    const blank = insertCw(c, '   ', { humanity_loss: '2d6' });
    for (const id of [long, blank]) {
      const res = await request(app).post(hlRollUrl(c, id)).send({});
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Cyberware name is invalid');
    }
    expect(pendingCount(c)).toBe(0);
  });

  it('a pending roll for other dice is void: the install refuses it, hl-roll rolls anew (#546)', async () => {
    const c = await createCharacter();
    const nl = await buy(c, 'cyberware:neural link');
    const now = Date.now();
    raw().prepare(`INSERT INTO cyberware_hl_pending (character_id, item_key, inventory_id, expr, dice, total, average, created_at, expires_at)
      VALUES (?, 'cyberware:neural link', ?, '1d6', '[2]', 2, 3, ?, ?)`)
      .run(c, nl, new Date(now).toISOString(), new Date(now + 15 * 60_000).toISOString());
    const refused = await request(app).post(installUrl(c, nl)).send({});
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('Humanity Loss changed, roll again');
    expect(pendingCount(c)).toBe(1);
    const roll = await request(app).post(hlRollUrl(c, nl)).send({});
    expect(roll.body).toMatchObject({ needs_choice: true, expr: '7 (2d6)', average: 7 });
    expect(roll.body.dice).toHaveLength(2);
    const done = await request(app).post(installUrl(c, nl)).send({});
    expect(done.status).toBe(200);
    expect(done.body.humanity.humanity_after).toBe(40 - roll.body.total);
    expect(done.body).not.toHaveProperty('campaignId');
  });

  it('missing character: 404 Inventory item not found (hl-roll, install), Character not found (therapy)', async () => {
    const ghost = uuidv4();
    const hl = await request(app).post(hlRollUrl(ghost, uuidv4())).send({});
    expect(hl.status).toBe(404);
    expect(hl.body.error).toBe('Inventory item not found');
    const inst = await request(app).post(installUrl(ghost, uuidv4())).send({});
    expect(inst.status).toBe(404);
    expect(inst.body.error).toBe('Inventory item not found');
    const th = await request(app).post(therapyUrl(ghost)).send({ kind: 'standard', by: 'clinic' });
    expect(th.status).toBe(404);
    expect(th.body.error).toBe('Character not found');
  });
});

describe('POST .../install (#292, #546)', () => {
  it('client cannot supply a roll, amount, Humanity or exemption', async () => {
    const c = await createCharacter();
    const nl = await buy(c, 'cyberware:neural link');
    for (const body of [{ total: 1 }, { dice: [1, 1] }, { amount: 1 }, { humanity: 99 }, { exempt: 'medical_grade' }]) {
      expect((await request(app).post(installUrl(c, nl)).send(body)).status).toBe(400);
    }
    expect(humanityOf(c)).toBe(40);
  });

  it('there is no average to choose (#546): any `choice` is refused, also with a roll pending', async () => {
    const c = await createCharacter();
    const nl = await buy(c, 'cyberware:neural link');
    await request(app).post(hlRollUrl(c, nl)).send({});
    for (const choice of ['average', 'roll', 'maybe']) {
      expect((await request(app).post(installUrl(c, nl)).send({ choice })).status).toBe(400);
    }
    expect(humanityOf(c)).toBe(40);
    expect(pendingCount(c)).toBe(1);
  });

  it('roll then install applies the shown roll', async () => {
    const c = await createCharacter();
    const nl = await buy(c, 'cyberware:neural link');
    const roll = await request(app).post(hlRollUrl(c, nl)).send({});
    const total = roll.body.total as number;
    const res = await request(app).post(installUrl(c, nl)).send({});
    expect(res.status).toBe(200);
    expect(res.body.installed).toMatchObject({ id: nl, equipped: 1 });
    expect(res.body.humanity).toMatchObject({
      choice: 'roll', total, humanity_before: 40, humanity_after: 40 - total, emp_before: 4, emp_after: Math.floor((40 - total) / 10),
    });
    expect(humanityOf(c)).toBe(40 - total);
  });

  it('fixed error text without item names', async () => {
    const c = await createCharacter();
    const nl = await buy(c, 'cyberware:neural link');
    const res = await request(app).post(installUrl(c, nl)).send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Roll Humanity Loss first');
  });

  it('double click installs and deducts once', async () => {
    const c = await createCharacter();
    const nl = await buy(c, 'cyberware:neural link');
    const { total } = (await request(app).post(hlRollUrl(c, nl)).send({})).body as { total: number };
    const [a, b] = await Promise.all([
      request(app).post(installUrl(c, nl)).send({}),
      request(app).post(installUrl(c, nl)).send({}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 400]);
    expect([a.body.error, b.body.error]).toContain('Already installed');
    expect(humanityOf(c)).toBe(40 - total);
  });
});

describe('POST /api/inventory/:characterId/humanity/therapy (#292)', () => {
  it('validates kind, required keys, extra keys and the character UUID', async () => {
    const c = await createCharacter({ humanity: 20 });
    for (const body of [{}, { kind: 'standard' }, { kind: 'deluxe', by: 'clinic' }, { kind: 'standard', by: 'clinic', cost: 0 }]) {
      expect((await request(app).post(therapyUrl(c)).send(body)).status).toBe(400);
    }
    expect((await request(app).post(therapyUrl('not-a-uuid')).send({ kind: 'standard', by: 'clinic' })).status).toBe(400);
    expect(humanityOf(c)).toBe(20);
  });

  it('charges and restores', async () => {
    const c = await createCharacter({ humanity: 20 });
    raw().prepare('INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, 500, ?)').run(c, new Date().toISOString());
    const res = await request(app).post(therapyUrl(c)).send({ kind: 'standard', by: 'clinic' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'standard', price: 420, balance: 80, hours: 0, humanity: { max: 40 } });
    expect(res.body.humanity.after).toBeLessThanOrEqual(40);
    expect(res.body.humanity.after).toBe(20 + res.body.humanity.restored);
    expect(res.body).not.toHaveProperty('campaignId');
    expect(humanityOf(c)).toBe(res.body.humanity.after);
  });
});

describe('PUT /api/characters/:id is library-only (#292, F13/S2)', () => {
  it('rejects campaign rows with 404 and leaves their data unchanged', async () => {
    const now = new Date().toISOString();
    const campaignId = uuidv4();
    raw().prepare('INSERT INTO campaigns (id, name, tone, created_at, last_played, session_count) VALUES (?, ?, ?, ?, ?, 0)')
      .run(campaignId, 'Camp', 'gritty', now, now);
    const campRow = uuidv4();
    const stored = JSON.stringify({ ...baseCharacter });
    raw().prepare('INSERT INTO characters (id, name, role, data, created_at, updated_at, campaign_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(campRow, 'Chrome', 'Solo', stored, now, now, campaignId);
    const put = await request(app).put(`/api/characters/${campRow}`).send({ data: { ...baseCharacter, humanity: 100 } });
    expect(put.status).toBe(404);
    expect((raw().prepare('SELECT data FROM characters WHERE id = ?').get(campRow) as { data: string }).data).toBe(stored);

    const lib = await createCharacter();
    const ok = await request(app).put(`/api/characters/${lib}`).send({ data: { ...baseCharacter, humanity: 35 } });
    expect(ok.status).toBe(200);
    // #294: the stored Humanity (40) is server-authoritative; the sheet save's value is ignored.
    expect(humanityOf(lib)).toBe(40);
  });
});

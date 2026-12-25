// Issue #288 (plan: .omc/02_plans/issue-288.md, Phase 2). Routes POST /api/inventory/:characterId/cyberware/:inventoryId/install
// and .../uninstall, via the server.ts app + supertest (per-file DATA_DIR).
// Fixture: <per-file DATA_DIR>/expansions/cyberpunk-red.json with literal Cybereye / TeleOptics / Virtuality rows.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { app, db, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { postInstallAverage } from '../services/inventory/__fixtures__/installAverage.js';

process.env.NODE_ENV = 'test';

const CW_BASE = { type: 'cyberoptics', humanity_loss: '2d6', cost: 100, install: 'clinic' };
const CYBERWARE = [
  { ...CW_BASE, name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 2 },
  { ...CW_BASE, name: 'TeleOptics', requires: 'Cybereye' },
  { ...CW_BASE, name: 'Virtuality', requires: 'Cybereye', paired: true },
];
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');

const baseCharacter = {
  name: 'Chrome',
  role: 'Solo',
  ...legalBuild({ BODY: 6, EMP: 5 }),
  cyberware: [], gear: [], weapons: [],
};

beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ cyberware: CYBERWARE }));
  gameDataService.reloadGameData();
});

afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
});

async function createCharacter(name: string): Promise<string> {
  const res = await request(app).post('/api/characters').send({ data: { ...baseCharacter, name } });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function buy(characterId: string, itemKey: string): Promise<string> {
  const res = await request(app).post(`/api/inventory/${characterId}/checkout`)
    .send({ items: [{ itemKey, quantity: 1 }], source: 'street' });
  expect(res.status).toBe(201);
  return res.body.items[0].id as string;
}

const installUrl = (c: string, i: string) => `/api/inventory/${c}/cyberware/${i}/install`;
const uninstallUrl = (c: string, i: string) => `/api/inventory/${c}/cyberware/${i}/uninstall`;

describe('cyberware install routes (#288)', () => {
  let charA: string;
  let charB: string;
  beforeAll(async () => {
    charA = await createCharacter('Route A');
    charB = await createCharacter('Route B');
  });

  it('400 on a non-UUID characterId or inventoryId', async () => {
    expect((await request(app).post(installUrl('not-a-uuid', uuidv4())).send({ side: 'left' })).status).toBe(400);
    expect((await request(app).post(installUrl(charA, 'not-a-uuid')).send({ side: 'left' })).status).toBe(400);
    expect((await request(app).post(uninstallUrl('not-a-uuid', uuidv4())).send({})).status).toBe(400);
    expect((await request(app).post(uninstallUrl(charA, 'not-a-uuid')).send({})).status).toBe(400);
  });

  it('400 on an extra body key or a bad side', async () => {
    const eye = await buy(charA, 'cyberware:cybereye');
    expect((await request(app).post(installUrl(charA, eye)).send({ side: 'left', slot: 'x' })).status).toBe(400);
    expect((await request(app).post(installUrl(charA, eye)).send({ side: 'up' })).status).toBe(400);
    expect((await request(app).post(uninstallUrl(charA, eye)).send({ side: 'left' })).status).toBe(400);
  });

  it('404 for another character\'s inventory row', async () => {
    const eye = await buy(charA, 'cyberware:cybereye');
    const res = await postInstallAverage(app, db.getDatabase(), installUrl(charB, eye), { side: 'left' });
    expect(res.status).toBe(404);
  });

  it('200 install returns the installed row; uninstall returns the cascaded rows', async () => {
    const c = await createCharacter('Route C');
    const eye = await buy(c, 'cyberware:cybereye');
    const tele = await buy(c, 'cyberware:teleoptics');
    const res = await postInstallAverage(app, db.getDatabase(), installUrl(c, eye), { side: 'left' });
    expect(res.status).toBe(200);
    expect(res.body.installed).toMatchObject({ id: eye, equipped: 1, slot: 'left' });
    expect((await postInstallAverage(app, db.getDatabase(), installUrl(c, tele), { side: 'left' })).status).toBe(200);

    const un = await request(app).post(uninstallUrl(c, eye)).send({});
    expect(un.status).toBe(200);
    expect(un.body.uninstalled).toHaveLength(2);
    for (const r of un.body.uninstalled) expect(r).toMatchObject({ equipped: 0, slot: null });
    expect(un.body.uninstalled.map((r: { id: string }) => r.id)).toEqual([eye, tele]);
  });

  it('rejection body is fixed text without the item name', async () => {
    const c = await createCharacter('Route D');
    const virt = await buy(c, 'cyberware:virtuality');
    const res = await postInstallAverage(app, db.getDatabase(), installUrl(c, virt), { side: 'left' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Install the required foundation first');
    expect(JSON.stringify(res.body)).not.toContain('Virtuality');
  });

  it('PATCH equip on a cyberware row returns 400', async () => {
    const eye = await buy(charA, 'cyberware:cybereye');
    const res = await request(app).patch(`/api/inventory/${charA}/items/${eye}`).send({ equipped: true, slot: 'left' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Install cyberware from the Cyberware tab');
  });
});

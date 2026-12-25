// #315 (Core PDF p.111, p.227): the install and hl-roll routes refuse cyberware related to an untreated Critical
// Injury, read from the campaign's world-state or, for a library character, from the character row.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { postInstallAverage } from '../services/inventory/__fixtures__/installAverage.js';

process.env.NODE_ENV = 'test';

const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const TEXT = 'Treat the Critical Injury first';

beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ cyberware: [
    { name: 'Cybereye', type: 'cyberoptics', foundational: true, slots_provided: 3, humanity_loss: '2d6', cost: 100, install: 'clinic' },
  ] }));
  gameDataService.reloadGameData();
});
afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
});

const data = { name: 'Chrome', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] };
const injury = (treated: boolean) => [{ name: 'Lost Eye', effect: 'x', body_part: 'head', treated }];
const rowOf = (id: string) => db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string };
const setRowInjuries = (id: string, list: unknown) => db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?')
  .run(JSON.stringify({ ...JSON.parse(rowOf(id).data), critical_injuries: list }), id);

async function libraryCharacter() {
  const res = await request(app).post('/api/characters').send({ data });
  expect(res.status).toBe(201);
  return res.body as { id: string; data: typeof data };
}
async function buyEye(c: string): Promise<string> {
  const res = await request(app).post(`/api/inventory/${c}/checkout`)
    .send({ items: [{ itemKey: 'cyberware:cybereye', quantity: 1 }], source: 'street' });
  expect(res.status).toBe(201);
  return res.body.items[0].id as string;
}
const url = (c: string, i: string, what: string) => `/api/inventory/${c}/cyberware/${i}/${what}`;

async function expectBlockedThenOk(c: string, treat: () => void) {
  const eye = await buyEye(c);
  const before = rowOf(c).data;
  for (const [what, body] of [['hl-roll', { side: 'left' }], ['install', { side: 'left' }]] as const) {
    const res = await request(app).post(url(c, eye, what)).send(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(TEXT);
  }
  expect(rowOf(c).data).toBe(before);
  const raw = db.getDatabase();
  expect(raw.prepare('SELECT equipped FROM character_inventory WHERE id = ?').get(eye)).toEqual({ equipped: 0 });
  expect(raw.prepare('SELECT COUNT(*) AS n FROM cyberware_hl_pending WHERE character_id = ?').get(c)).toEqual({ n: 0 });
  treat();
  expect((await request(app).post(url(c, eye, 'hl-roll')).send({ side: 'left' })).status).toBe(200);
  expect((await request(app).post(url(c, eye, 'install')).send({ side: 'left' })).status).toBe(200);
}

describe('cyberware related to an untreated Critical Injury (#315)', () => {
  it('campaign character: world-state decides', async () => {
    const lib = await libraryCharacter();
    const campaign = await campaignManager.create({ name: 'Injury', tone: 'gritty' });
    await campaignManager.assignCharacter(campaign.id, lib.data as never, lib.id);
    const { id } = db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaign.id) as { id: string };
    const file = path.join(getDataDir(), 'campaigns', campaign.id, 'world-state.json');
    const setInjuries = (list: unknown) => {
      const ws = JSON.parse(fs.readFileSync(file, 'utf8'));
      ws.character.critical_injuries = list;
      fs.writeFileSync(file, JSON.stringify(ws));
    };
    // An injury left on the row does not count in play.
    setInjuries([]);
    setRowInjuries(id, injury(false));
    const eye = await buyEye(id);
    expect((await postInstallAverage(app, db.getDatabase(), url(id, eye, 'install'), { side: 'right' })).status).toBe(200);
    setInjuries(injury(false));
    await expectBlockedThenOk(id, () => setInjuries(injury(true)));
  });

  it('library character: its own row decides', async () => {
    const { id } = await libraryCharacter();
    setRowInjuries(id, injury(false));
    await expectBlockedThenOk(id, () => setRowInjuries(id, injury(true)));
  });
});

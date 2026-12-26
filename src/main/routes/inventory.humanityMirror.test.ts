// Issue #292 (plan: .omc/02_plans/issue-292.md, Phase 3): campaign character mirror through the routes.
// Harness: supertest against the server.ts app (per-file DATA_DIR), a campaign with an assigned character so the
// inventory characterId is the campaign `characters` row. Mirror-failure seam: the exported singleton from
// server.ts, `vi.spyOn(campaignManager, 'mirrorCharacterSheet').mockRejectedValueOnce(new Error('disk'))`
// (restored in afterEach).
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_MEDICAL } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { postInstallAverage } from '../services/inventory/__fixtures__/installAverage.js';

process.env.NODE_ENV = 'test';

const CYBERWARE = [
  { name: 'Hidden Holster', type: 'external', humanity_loss: '7 (2d6)', cost: 100, install: 'clinic' },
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

afterEach(() => {
  vi.restoreAllMocks();
});

const raw = () => db.getDatabase();

/** Campaign with an assigned character; returns the campaign id and the campaign characters row id. */
async function campaignWithCharacter(humanity = 40): Promise<{ campaignId: string; rowId: string }> {
  const lib = await request(app).post('/api/characters').send({ data: { ...baseCharacter, humanity } });
  expect(lib.status).toBe(201);
  const campaign = await campaignManager.create({ name: `Mirror ${Math.random().toString(36).slice(2, 8)}`, tone: 'gritty' });
  await campaignManager.assignCharacter(campaign.id, lib.body.data, lib.body.id);
  const row = raw().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaign.id) as { id: string };
  return { campaignId: campaign.id, rowId: row.id };
}

async function buy(characterId: string): Promise<string> {
  const res = await request(app).post(`/api/inventory/${characterId}/checkout`)
    .send({ items: [{ itemKey: 'cyberware:hidden holster', quantity: 1 }], source: 'street' });
  expect(res.status).toBe(201);
  return res.body.items[0].id as string;
}

const wsHumanity = (campaignId: string): unknown =>
  JSON.parse(fs.readFileSync(path.join(getDataDir(), 'campaigns', campaignId, 'world-state.json'), 'utf8')).character?.humanity;
const dataHumanity = (rowId: string): unknown =>
  JSON.parse((raw().prepare('SELECT data FROM characters WHERE id = ?').get(rowId) as { data: string }).data).humanity;

describe('campaign character mirror (#292)', () => {
  it('install on a campaign character updates world-state and the character endpoint', async () => {
    const { campaignId, rowId } = await campaignWithCharacter();
    const item = await buy(rowId);
    expect((await request(app).post(`/api/inventory/${rowId}/cyberware/${item}/hl-roll`).send({})).status).toBe(200);
    const res = await postInstallAverage(app, db.getDatabase(), `/api/inventory/${rowId}/cyberware/${item}/install`);
    expect(res.status).toBe(200);
    expect(res.body.humanity.humanity_after).toBe(33);
    expect(res.body).not.toHaveProperty('campaignId');
    expect(dataHumanity(rowId)).toBe(33);
    expect(wsHumanity(campaignId)).toBe(33);
    const get = await request(app).get(`/api/game/character/${campaignId}`);
    expect(get.status).toBe(200);
    expect(get.body.character.humanity).toBe(33);
  });

  it('a failed mirror does not fail the request and reads stay consistent', async () => {
    const { campaignId, rowId } = await campaignWithCharacter();
    const item = await buy(rowId);
    // An install is one write with the hours it takes (#558); an uninstall is still mirrored after the change
    expect((await postInstallAverage(app, db.getDatabase(), `/api/inventory/${rowId}/cyberware/${item}/install`)).status).toBe(200);
    vi.spyOn(campaignManager, 'mirrorCharacterSheet').mockRejectedValueOnce(new Error('disk'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await request(app).post(`/api/inventory/${rowId}/cyberware/${item}/uninstall`).send({});
    expect(res.status).toBe(200);
    const lines = errors.mock.calls.map(c => c.map(String).join(' '));
    expect(lines).toContain('[inventory] world-state character mirror failed');
    for (const line of lines.filter(l => l.includes('mirror'))) {
      expect(line).not.toMatch(/Chrome|disk|33|humanity":/);
    }
    expect(wsHumanity(campaignId)).toBe(33);
    const get = await request(app).get(`/api/game/character/${campaignId}`);
    expect(get.body.character.humanity).toBe(33);
  });

  it('therapy mirrors too', async () => {
    const { campaignId, rowId } = await campaignWithCharacter(20);
    raw().prepare('INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, 500, ?)').run(rowId, new Date().toISOString());
    const res = await request(app).post(`/api/inventory/${rowId}/humanity/therapy`).send({ kind: 'standard', by: 'clinic' });
    expect(res.status).toBe(200);
    expect(res.body.humanity.after).toBeGreaterThan(20);
    expect(dataHumanity(rowId)).toBe(res.body.humanity.after);
    expect(wsHumanity(campaignId)).toBe(res.body.humanity.after);
  });
});

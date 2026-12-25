// Issue #477 Phase 3. Routes POST .../cyberware/:inventoryId/install and .../hl-roll with `host`: Ajv bounds and the
// fixed texts of the new install codes (no item name). Fixture: <per-file DATA_DIR>/expansions/cyberpunk-red.json with
// literal [EXAMPLE] rows (structural names Cyberarm, Cyberleg only).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { postInstallAverage } from '../services/inventory/__fixtures__/installAverage.js';

process.env.NODE_ENV = 'test';

const CW = { humanity_loss: '2d6', cost: 100, install: 'clinic' };
const CYBERWARE = [
  { ...CW, type: 'cyberlimbs', name: 'Cyberarm', foundational: true, slots_provided: 4 },
  { ...CW, type: 'cyberlimbs', name: 'Cyberleg', foundational: true, slots_provided: 3 },
  { ...CW, name: '[EXAMPLE] Chrome Skin', type: 'cyberlimbs', requires: 'Cyberarm or Cyberleg', limb_type: 'covering', slot_cost: 0 },
  { ...CW, name: '[EXAMPLE] Muscle Graft Kit', type: 'borgware', description: 'Multiple installations stack.' },
  { ...CW, name: '[EXAMPLE] Frame Omega', type: 'borgware', requires: 'BODY 8 and 2 [EXAMPLE] Muscle Graft Kits' },
  { ...CW, name: '[EXAMPLE] Odd Frame', type: 'borgware', requires: 'BODY 8 and [EXAMPLE] Unknown' },
  { ...CW, name: '[EXAMPLE] Knuckle Spurs', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm', slot_cost: 2 },
  { ...CW, name: '[EXAMPLE] Palm Blade', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm', slot_cost: 1 },
];
const NAMES = CYBERWARE.map(r => r.name).filter(n => n.startsWith('[EXAMPLE]'));
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const STATS = { INT: 5, REF: 7, DEX: 6, TECH: 5, COOL: 6, WILL: 6, LUCK: 5, MOVE: 5, BODY: 9, EMP: 5 };

beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ cyberware: CYBERWARE }));
  gameDataService.reloadGameData();
});

afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
});

async function createCharacter(name: string, stats: Record<string, number> = STATS): Promise<string> {
  const data = { name, role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] };
  const res = await request(app).post('/api/characters').send({ data });
  expect(res.status).toBe(201);
  // STATs past the creation limits (#480) are set by an edit, as in play.
  expect((await request(app).put(`/api/characters/${res.body.id}`).send({ data: { ...data, stats } })).status).toBe(200);
  return res.body.id as string;
}

async function buy(c: string, name: string, quantity = 1): Promise<string[]> {
  const res = await request(app).post(`/api/inventory/${c}/checkout`)
    .send({ items: [{ itemKey: `cyberware:${name.toLowerCase()}`, quantity }], source: 'street' });
  expect(res.status).toBe(201);
  return (res.body.items as { id: string }[]).map(i => i.id);
}

const installUrl = (c: string, i: string) => `/api/inventory/${c}/cyberware/${i}/install`;
const rollUrl = (c: string, i: string) => `/api/inventory/${c}/cyberware/${i}/hl-roll`;

async function install(c: string, i: string, body: Record<string, unknown>) {
  return postInstallAverage(app, db.getDatabase(), installUrl(c, i), body);
}

function expectFixed(res: request.Response, text: string): void {
  expect(res.status).toBe(400);
  expect(res.body.error).toBe(text);
  const json = JSON.stringify(res.body);
  for (const n of NAMES) expect(json).not.toContain(n);
}

describe('cyberware install routes with host (#477)', () => {
  let c: string;
  let skin: string;
  beforeAll(async () => {
    c = await createCharacter('Host Route');
    const [arm] = await buy(c, 'Cyberarm');
    const [leg] = await buy(c, 'Cyberleg');
    expect((await install(c, arm, { side: 'left' })).status).toBe(200);
    expect((await install(c, leg, { side: 'left' })).status).toBe(200);
    [skin] = await buy(c, '[EXAMPLE] Chrome Skin');
  });

  it.each([
    ['a number', 5],
    ['an empty string', ''],
    ['201 characters', 'x'.repeat(201)],
  ])('400 Ajv text for host as %s, on install and hl-roll', async (_label, host) => {
    for (const url of [installUrl(c, skin), rollUrl(c, skin)]) {
      const res = await request(app).post(url).send({ side: 'left', host });
      expect(res.status).toBe(400);
      expect(typeof res.body.error).toBe('string');
      expect(JSON.stringify(res.body)).not.toContain('x'.repeat(50));
    }
  });

  it('400 on an extra body key next to host, on install and hl-roll', async () => {
    expect((await request(app).post(installUrl(c, skin)).send({ side: 'left', host: 'Cyberleg', slot: 'x' })).status).toBe(400);
    expect((await request(app).post(rollUrl(c, skin)).send({ side: 'left', host: 'Cyberleg', choice: 'roll' })).status).toBe(400);
  });

  it('host_required and host_not_allowed are fixed texts, on hl-roll and install', async () => {
    expectFixed(await request(app).post(rollUrl(c, skin)).send({ side: 'left' }), 'Choose which cyberlimb');
    expectFixed(await request(app).post(rollUrl(c, skin)).send({ side: 'left', host: 'Neural Link' }),
      'This cyberware does not fit that foundation');
    expectFixed(await install(c, skin, { side: 'left' }), 'Choose which cyberlimb');
    expectFixed(await install(c, skin, { side: 'left', host: 'Neural Link' }), 'This cyberware does not fit that foundation');
  });

  it('host Cyberleg -> 200 on hl-roll and install; installed_in is stored', async () => {
    const roll = await request(app).post(rollUrl(c, skin)).send({ side: 'left', host: 'Cyberleg' });
    expect(roll.status).toBe(200);
    expect(roll.body.needs_choice).toBe(true);
    const res = await install(c, skin, { side: 'left', host: 'Cyberleg' });
    expect(res.status).toBe(200);
    expect(res.body.installed).toMatchObject({ id: skin, equipped: 1, slot: 'left' });
    expect(JSON.parse(res.body.installed.item_data).installed_in).toBe('Cyberleg:left');
  });

  it('natural_limb_taken, requirement_missing, stat_too_low, stat_unknown, requirement_unreadable are fixed texts', async () => {
    const [spurs] = await buy(c, '[EXAMPLE] Knuckle Spurs');
    const [blade] = await buy(c, '[EXAMPLE] Palm Blade');
    expect((await install(c, spurs, { side: 'right' })).status).toBe(200);
    expectFixed(await install(c, blade, { side: 'right' }), 'A natural limb holds only one piece of cyberware');

    const [frame] = await buy(c, '[EXAMPLE] Frame Omega');
    expectFixed(await install(c, frame, {}), 'Install the required cyberware first');
    const [odd] = await buy(c, '[EXAMPLE] Odd Frame');
    expectFixed(await install(c, odd, {}), "This cyberware's requirements could not be read");

    const low = await createCharacter('Low Body', { ...STATS, BODY: 7 });
    const { BODY: _omit, ...noBody } = STATS;
    const unknown = await createCharacter('No Body', noBody);
    for (const [who, text] of [[low, 'A STAT requirement is not met'], [unknown, 'Character STAT is not set']] as const) {
      for (const kit of await buy(who, '[EXAMPLE] Muscle Graft Kit', 2)) expect((await install(who, kit, {})).status).toBe(200);
      const [f] = await buy(who, '[EXAMPLE] Frame Omega');
      expectFixed(await install(who, f, {}), text);
    }
  });
});

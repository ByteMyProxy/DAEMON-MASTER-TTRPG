// #547: chips need a Chipware Socket, sockets and Interface Plugs are Neural Link options (Core PDF p.113, p.360-361).
// Real app and SQLite; the rows say as little as an older import did; invented [EXAMPLE] prices.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { makeCyberwareLookup, readCyberware } from '../../shared/data/cyberwareInstall.js';

const cw = (name: string, more: object = {}) => ({ name, type: 'neuralware', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const option = { requires: 'Neural Link', slot_cost: 1 };

beforeAll(() => {
  const dir = path.join(getDataDir(), 'expansions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cyberpunk-red.json'), JSON.stringify({ cyberware: [
    cw('Neural Link', { foundational: true, slots_provided: 5 }), cw('Chipware Socket', { ...option, chipware_socket: true }),
    cw('Interface Plugs', option), cw('Memory Chip'), cw('Skill Chip', { notes: '10eb (Cheap) or 1,020eb (Dear), dearer with (x2)' }),
  ] }));
  gameDataService.reloadGameData();
});

async function made(cyberware: object[] = []): Promise<string> {
  const res = await request(app).post('/api/characters')
    .send({ data: { name: '[EXAMPLE] Chips', role: 'Solo', ...legalBuild({ EMP: 8 }), cyberware, gear: [], weapons: [] } });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
const buy = (c: string, name: string): string => inventoryService.checkout(c, [{ itemKey: `cyberware:${name}`, quantity: 1 }], 'street').items[0].id;
const install = (c: string, id: string) => request(app).post(`/api/inventory/${c}/cyberware/${id}/install`).send({});
const states = (c: string) => {
  const rows = db.getDatabase().prepare("SELECT * FROM character_inventory WHERE character_id = ? AND item_category = 'cyberware' ORDER BY acquired_at, id").all(c);
  return readCyberware(rows as never, makeCyberwareLookup(gameDataService.getCyberware()));
};

describe('neuralware options and chips (#547)', () => {
  it('a Memory Chip goes in only when there is a free socket', async () => {
    const c = await made();
    const [link, chip] = [buy(c, 'neural link'), buy(c, 'memory chip')];
    expect((await install(c, link)).status).toBe(200);
    expect((await install(c, chip)).status).toBe(400);
    expect((await install(c, buy(c, 'chipware socket'))).status).toBe(200);
    expect((await install(c, chip)).status).toBe(200);
    expect((await install(c, buy(c, 'skill chip'))).status).toBe(400);
  });

  it('a second set of Interface Plugs goes in and both work', async () => {
    const c = await made();
    for (const name of ['neural link', 'interface plugs', 'interface plugs']) expect((await install(c, buy(c, name))).status, name).toBe(200);
    expect(states(c).map((s) => s.working)).toEqual([true, true, true]);
  });

  it('the dearer Skill Chip is sold at its own price', async () => {
    const c = await made();
    const sold = inventoryService.checkout(c, [{ itemKey: 'cyberware:skill chip (x2)', quantity: 1 }], 'street');
    expect(db.getDatabase().prepare('SELECT purchase_price AS p FROM character_inventory WHERE id = ?').get(sold.items[0].id)).toEqual({ p: 1020 });
  });

  it('a wizard build with two sockets, two chips and plugs is stored with every piece in its place', async () => {
    const piece = (name: string, installed_in: string) => ({ name, type: 'neuralware', humanity_cost: 0, active: true, installed_in });
    const c = await made([
      piece('Neural Link', ''), piece('Chipware Socket', 'Neural Link'), piece('Chipware Socket', 'Neural Link'), piece('Interface Plugs', 'Neural Link'),
      piece('Memory Chip', 'Chipware Socket'), piece('Skill Chip', 'Chipware Socket'),
    ]);
    const rows = db.getDatabase().prepare("SELECT equipped FROM character_inventory WHERE character_id = ? AND item_category = 'cyberware'").all(c);
    expect(rows).toEqual(Array(6).fill({ equipped: 1 }));
    expect(states(c).map((s) => s.working)).toEqual(Array(6).fill(true));
  });
});

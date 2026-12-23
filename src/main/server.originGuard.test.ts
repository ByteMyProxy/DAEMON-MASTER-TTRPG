// Issue #319 (plan: .omc/02_plans/issue-319.md rev 2, Phase 2). supertest against the server.ts app singleton, per-file
// DATA_DIR from vitest.setup.ts. The env below must be set before server.ts is imported (vi.hoisted), because
// server.ts reads ALLOWED_ORIGINS / ALLOWED_HOSTS at module load:
//   ALLOWED_ORIGINS = 'http://localhost:3000, https://gm.example:8443/'  (space and trailing slash: trim + normalise are tested)
//   ALLOWED_HOSTS   = 'daemon.internal'
// Harness for the cyberware rows: the routes/inventory.cyberwareCondition.test.ts pattern (Cybereye literal in
// <DATA_DIR>/expansions/cyberpunk-red.json, character created with POST /api/characters, row inserted directly).
// freshEye(): every destroy that expects changed === true uses its own new row.
// supertest's default request: Host '127.0.0.1:<ephemeral>', plain HTTP, no Origin, no Sec-Fetch-Site.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { v4 as uuidv4 } from 'uuid';

const savedEnv = vi.hoisted(() => {
  const saved = { origins: process.env.ALLOWED_ORIGINS, hosts: process.env.ALLOWED_HOSTS };
  process.env.ALLOWED_ORIGINS = 'http://localhost:3000, https://gm.example:8443/';
  process.env.ALLOWED_HOSTS = 'daemon.internal';
  return saved;
});

import { app, db, gameDataService } from './server.js';
import { getDataDir } from './utils/dataDir.js';
import { legalBuild } from '../shared/data/__fixtures__/legalCharacter.js';

const CYBEREYE = {
  name: 'Cybereye', type: 'cyberoptics', cost: 100, install: 'clinic', humanity_loss: '7 (2d6)',
  foundational: true, slots_provided: 3, max_per_character: 2,
};
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const baseCharacter = {
  name: 'Guarded', role: 'Solo',
  ...legalBuild({ BODY: 6, EMP: 4 }),
  hp: { current: 35, max: 35 }, humanity: 40,
  cyberware: [], gear: [], weapons: [],
};
const CROSS_ORIGIN = { error: 'Cross-origin request rejected' };
const HOST_NOT_ALLOWED = { error: 'Host not allowed' };

const raw = () => db.getDatabase();
let character = '';

function freshEye(): string {
  const id = uuidv4();
  raw().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, 'cyberware:Cybereye', 'Cybereye', 'cyberware', ?, 1, 100, ?, 0, NULL)
  `).run(id, character, JSON.stringify(CYBEREYE), new Date().toISOString());
  return id;
}
const destroyUrl = (eye: string) => `/api/inventory/${character}/cyberware/${eye}/destroy`;
const dataOf = (id: string): Record<string, unknown> =>
  JSON.parse((raw().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(id) as { item_data: string }).item_data);
const isDestroyed = (id: string) => Object.prototype.hasOwnProperty.call(dataOf(id), 'destroyed');
const balance = (): number =>
  (raw().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(character) as { balance: number }).balance;

async function createCampaign(name: string): Promise<string> {
  const res = await request(app).post('/api/campaigns').send({ name, tone: 'gritty' });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

beforeAll(async () => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ cyberware: [CYBEREYE] }));
  gameDataService.reloadGameData();
  const res = await request(app).post('/api/characters').send({ data: baseCharacter });
  expect(res.status).toBe(201);
  character = res.body.id as string;
  raw().prepare('INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)').run(character, 1000, 'x');
});

afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
  if (savedEnv.origins === undefined) delete process.env.ALLOWED_ORIGINS;
  else process.env.ALLOWED_ORIGINS = savedEnv.origins;
  if (savedEnv.hosts === undefined) delete process.env.ALLOWED_HOSTS;
  else process.env.ALLOWED_HOSTS = savedEnv.hosts;
});

describe('request origin guard through the app (#319)', () => {
  it('text/plain cross-origin POST to a cyberware route is rejected with no state change', async () => {
    const eye = freshEye();
    const res = await request(app).post(destroyUrl(eye))
      .set('Content-Type', 'text/plain').set('Origin', 'http://evil.example').send('{}');
    expect(res.status).toBe(403);
    expect(res.body).toEqual(CROSS_ORIGIN);
    expect(isDestroyed(eye)).toBe(false);
    expect(balance()).toBe(1000);
  });

  it('negative control: the same text/plain POST without Origin reaches the route and changes state', async () => {
    const eye = freshEye();
    const res = await request(app).post(destroyUrl(eye)).set('Content-Type', 'text/plain').send('{}');
    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(true);
    expect(dataOf(eye).destroyed).toBe(true);
  });

  it('bodiless cross-origin POST to campaign activate is rejected (pre-epic empty-body route)', async () => {
    const a = await createCampaign('Guard A');
    const b = await createCampaign('Guard B');
    expect((await request(app).post(`/api/campaigns/${a}/activate`)).status).toBe(200);
    const res = await request(app).post(`/api/campaigns/${b}/activate`).set('Origin', 'http://evil.example');
    expect(res.status).toBe(403);
    expect(res.body).toEqual(CROSS_ORIGIN);
    const active = await request(app).get('/api/campaigns/active/current');
    expect(active.status).toBe(200);
    expect(active.body.id).toBe(a);
  });

  it('cross-site Sec-Fetch-Site without Origin is rejected with no state change', async () => {
    const eye = freshEye();
    const res = await request(app).post(destroyUrl(eye)).set('Sec-Fetch-Site', 'cross-site').send({});
    expect(res.status).toBe(403);
    expect(res.body).toEqual(CROSS_ORIGIN);
    expect(isDestroyed(eye)).toBe(false);
  });

  it('a foreign Origin with a malformed JSON body gets 403 before body parsing', async () => {
    const eye = freshEye();
    const res = await request(app).post(destroyUrl(eye))
      .set('Origin', 'http://evil.example').set('Content-Type', 'application/json').send('{bad');
    expect(res.status).toBe(403);
    expect(res.body).toEqual(CROSS_ORIGIN);
    expect(isDestroyed(eye)).toBe(false);
  });

  it('a GET with a foreign Host is rejected (DNS rebinding read)', async () => {
    const res = await request(app).get('/api/characters').set('Host', 'evil.example:3000');
    expect(res.status).toBe(403);
    expect(res.body).toEqual(HOST_NOT_ALLOWED);
    expect(JSON.stringify(res.body)).not.toContain(character);
  });

  it('X-Forwarded-Host and Forwarded never override the raw Host', async () => {
    const xfh = await request(app).get('/api/catalog/version')
      .set('Host', 'evil.example:3000').set('X-Forwarded-Host', 'localhost:3000');
    expect(xfh.status).toBe(403);
    expect(xfh.body).toEqual(HOST_NOT_ALLOWED);
    const fwd = await request(app).get('/api/catalog/version')
      .set('Host', 'evil.example:3000').set('Forwarded', 'host=localhost');
    expect(fwd.status).toBe(403);
    const ok = await request(app).get('/api/catalog/version')
      .set('Host', 'localhost:3000').set('X-Forwarded-Host', 'evil.example:3000');
    expect(ok.status).toBe(200);
  });

  it('a same-origin JSON POST behaves as before', async () => {
    const eye = freshEye();
    const res = await request(app).post(destroyUrl(eye))
      .set('Host', 'localhost:3000').set('Origin', 'http://localhost:3000').send({});
    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(true);
  });

  it('a request with neither Origin nor Sec-Fetch-Site behaves as before', async () => {
    const eye = freshEye();
    const res = await request(app).post(destroyUrl(eye)).send({});
    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(true);
  });

  it('hosts from ALLOWED_ORIGINS and ALLOWED_HOSTS are accepted, the normalised origin is allowed to write', async () => {
    expect((await request(app).get('/api/catalog/version').set('Host', 'gm.example:8443')).status).toBe(200);
    expect((await request(app).get('/api/catalog/version').set('Host', 'daemon.internal:3000')).status).toBe(200);
    const eye = freshEye();
    const res = await request(app).post(destroyUrl(eye))
      .set('Host', 'localhost:3000').set('Origin', 'https://gm.example:8443').send({});
    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(true);
  });

  it('/health answers with the loopback Hosts and rejects a foreign one', async () => {
    for (const host of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000']) {
      const res = await request(app).get('/health').set('Host', host);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
    }
    expect((await request(app).get('/health').set('Host', 'evil.example:3000')).status).toBe(403);
  });

  it('cross-site GET to export-training-data is rejected without spending rate-limit budget', async () => {
    const c = await createCampaign('Guard export');
    const url = `/api/chat/${c}/export-training-data`;
    const first = await request(app).get(url).set('Host', 'localhost:3000').set('Sec-Fetch-Site', 'same-origin');
    expect(first.status).toBe(200);
    const r1 = Number(first.headers['ratelimit-remaining']);
    expect(Number.isFinite(r1)).toBe(true);
    const cross = await request(app).get(url).set('Sec-Fetch-Site', 'cross-site');
    expect(cross.status).toBe(403);
    expect(cross.body).toEqual(CROSS_ORIGIN);
    expect(cross.headers['ratelimit-remaining']).toBeUndefined();
    const again = await request(app).get(url).set('Host', 'localhost:3000').set('Sec-Fetch-Site', 'same-origin');
    expect(again.status).toBe(200);
    expect(Number(again.headers['ratelimit-remaining'])).toBe(r1 - 1);
    const bad = await request(app).get('/api/chat/x/export-training-data').set('Sec-Fetch-Site', 'cross-site');
    expect(bad.status).toBe(403);
    expect(bad.body).toEqual(CROSS_ORIGIN);
  });

  it('export-training-data has its own limiter and no longer spends the write budget', async () => {
    const c = await createCampaign('Guard limiter');
    const eye = freshEye();
    expect((await request(app).post(destroyUrl(eye)).send({})).status).toBe(200);
    const before = await request(app).post(destroyUrl(eye)).send({});
    const w1 = Number(before.headers['ratelimit-remaining']);
    expect(Number.isFinite(w1)).toBe(true);
    for (let i = 0; i < 2; i++) {
      const res = await request(app).get(`/api/chat/${c}/export-training-data`)
        .set('Host', 'localhost:3000').set('Sec-Fetch-Site', 'same-origin');
      expect(res.status).toBe(200);
    }
    const after = await request(app).post(destroyUrl(eye)).send({});
    expect(Number(after.headers['ratelimit-remaining'])).toBe(w1 - 1);
  });

  it('cors() normalises and trims ALLOWED_ORIGINS, foreign origins get no ACAO', async () => {
    const preflight = (origin: string) => request(app).options('/api/characters')
      .set('Origin', origin).set('Access-Control-Request-Method', 'POST');
    const local = await preflight('http://localhost:3000');
    expect(local.status).toBe(204);
    expect(local.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    const gm = await preflight('https://gm.example:8443');
    expect(gm.status).toBe(204);
    expect(gm.headers['access-control-allow-origin']).toBe('https://gm.example:8443');
    const evil = await preflight('http://evil.example');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('the guard is mounted before body parsing, the limiters and the routers (source order)', () => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'server.ts'), 'utf8');
    const guard = src.indexOf('createRequestOriginGuard(');
    const json = src.indexOf('express.json(');
    const limiter = src.indexOf("app.use('/api', generalRateLimit)");
    const router = src.indexOf("app.use('/api/campaigns'");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(json);
    expect(json).toBeLessThan(limiter);
    expect(limiter).toBeLessThan(router);
    expect(src).not.toContain('JSON content type + CORS preflight provides protection');
  });
});

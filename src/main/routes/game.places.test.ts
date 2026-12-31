// #636: places through the routes: saved, refused, restored, and gone with another character. Invented [EXAMPLE] places.
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import fs from 'fs';
import { app, campaignManager, combatService, sessionManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { PLACE_ERRORS as E } from '../../shared/rules/places.js';

const DOCK = '[EXAMPLE] Dock Nine';
const build = { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ BODY: 6 }), cyberware: [], gear: [], weapons: [] };

async function campaign() {
  const { id } = await campaignManager.create({ name: 'Places', tone: 'gritty' });
  const file = `${getDataDir()}/campaigns/${id}/world-state.json`;
  const post = (path: string, body: object) => request(app).post(`/api/game/${path}`).send({ campaign_id: id, ...body });
  return {
    id, post, read: () => fs.readFileSync(file, 'utf8'), world: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    write: (patch: object) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...patch })),
    get: async () => (await request(app).get(`/api/game/places/${id}`)).body,
    person: async () => {
      const lib = (await request(app).post('/api/characters').send({ data: build })).body as { id: string; data: never };
      await campaignManager.assignCharacter(id, lib.data, lib.id);
    },
  };
}

describe('/api/game/place', () => {
  it('saves a rating and where the character is, and answers with it', async () => {
    const c = await campaign();
    expect(await c.get()).toEqual({ current: null, places: [] });
    const res = await c.post('place', { name: DOCK, threat_rating: 'combat', here: true });
    const view = { current: DOCK, places: [{ name: DOCK, threat_rating: 'Combat' }] };
    expect([res.status, res.body, await c.get()]).toEqual([200, view, view]);
    expect(c.world()).toMatchObject({ current_location: DOCK, locations: [{ name: DOCK, threat_rating: 'Combat' }] });
  });

  it('refuses what is no rating and leaves the file as it is', async () => {
    const c = await campaign();
    await c.post('place', { name: DOCK, here: true });
    const before = c.read();
    for (const [body, text] of [[{ name: DOCK, threat_rating: 'Hot' }, E.RATING], [{ name: '' }, E.NAME], [{ name: 'x'.repeat(101) }, E.NAME], [{ name: DOCK, notes: 'x' }, E.INVALID]] as const) {
      const res = await c.post('place', body);
      expect([res.status, res.body.error]).toEqual([400, text]);
    }
    const gone = await c.post('place/remove', { name: 'nowhere' });
    expect([gone.status, gone.body.error, c.read()]).toEqual([404, E.UNKNOWN, before]);
  });

  it('needs a campaign that exists', async () => {
    const nobody = crypto.randomUUID();
    expect((await request(app).post('/api/game/place').send({ campaign_id: nobody, name: DOCK })).status).toBe(404);
    expect((await request(app).get(`/api/game/places/${nobody}`)).status).toBe(404);
    expect((await request(app).get('/api/game/places/..%2f..')).status).toBe(400);
  });

  it('keeps the old text of a place and removes it on request', async () => {
    const c = await campaign();
    c.write({ locations: [{ name: DOCK, dangerLevel: '[EXAMPLE] rough', description: 'd' }] });
    await c.post('place', { name: DOCK.toUpperCase(), threat_rating: 'Moderate', here: true });
    expect(c.world().locations).toEqual([{ name: DOCK, dangerLevel: '[EXAMPLE] rough', description: 'd', threat_rating: 'Moderate' }]);
    expect((await c.post('place/remove', { name: DOCK })).body).toEqual({ current: null, places: [] });
    expect(c.world()).not.toHaveProperty('current_location');
  });

  it('other services still write the file, a snapshot brings the place back, another character starts nowhere', async () => {
    const c = await campaign();
    await c.person();
    await c.post('place', { name: DOCK, threat_rating: 'Combat', here: true });
    const { id: snapshot } = await sessionManager.saveSnapshot(c.id, '[EXAMPLE]');
    expect((await c.post('damage', { amount: 1 })).status).toBe(200);
    await c.post('place', { name: 'B', here: true });
    expect((await request(app).post(`/api/sessions/snapshots/${c.id}/${snapshot}/restore`)).status).toBe(200);
    expect(await c.get()).toEqual({ current: DOCK, places: [{ name: DOCK, threat_rating: 'Combat' }] });
    await c.person();
    expect(await c.get()).toEqual({ current: null, places: [{ name: DOCK, threat_rating: 'Combat' }] });
    expect((await combatService.getStatus(c.id)).hp).toBeDefined();
  });
});

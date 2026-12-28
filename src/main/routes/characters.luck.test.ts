// #488: current Luck through the routes (supertest, per-file DATA_DIR). Invented characters.
import { describe, it, expect } from 'vitest';
import { makeOlder } from '../services/campaign/__fixtures__/olderSnapshot.js';
import request from 'supertest';
import fs from 'fs';
import { app, db, campaignManager, characterManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { MAX_CHARACTER_DATA_LENGTH } from '../../shared/schemas/character-library.js';

const base = { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [] };
const sql = () => db.getDatabase();
const stored = (id: string) => JSON.parse((sql().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data);
const worldFile = (campaignId: string) => `${getDataDir()}/campaigns/${campaignId}/world-state.json`;
const world = (campaignId: string) => JSON.parse(fs.readFileSync(worldFile(campaignId), 'utf8')).character;

const made = async (over: object = {}) => {
  const res = await request(app).post('/api/characters').send({ data: { ...base, ...over } });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; data: Record<string, unknown> };
};
const inCampaign = async () => {
  const lib = await made();
  const campaign = await campaignManager.create({ name: 'Luck', tone: 'gritty' });
  await campaignManager.assignCharacter(campaign.id, lib.data as never, lib.id);
  const id = (sql().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaign.id) as { id: string }).id;
  const luck = (n: number) => sql().prepare("UPDATE characters SET data = json_set(data, '$.current_luck', ?) WHERE id = ?").run(n, id);
  return { campaignId: campaign.id, id, luck };
};
const start = async (campaign_id: string) => {
  const res = await request(app).post('/api/sessions/start').send({ campaign_id });
  expect(res.status).toBe(201);
  return res.body.id as string;
};
const end = (id: string, end_reason: string) => request(app).post(`/api/sessions/${id}/end`).send({ end_reason });
const shown = async (campaignId: string) => (await request(app).get(`/api/game/character/${campaignId}`)).body.character.current_luck;

describe('a client cannot set current Luck', () => {
  it('starts full on create', async () => {
    expect((await made()).data.current_luck).toBe(6);
    expect(stored((await made({ current_luck: 1 })).id).current_luck).toBe(6);
  });
  it('refuses a value outside the pool range', async () => {
    const res = await request(app).post('/api/characters').send({ data: { ...base, current_luck: 21 } });
    expect(res.status).toBe(400);
  });
  it('a body that only the server fields take past the row limit is a 400, and nothing is stored', async () => {
    const count = () => (sql().prepare('SELECT COUNT(*) AS n FROM characters').get() as { n: number }).n;
    const before = count();
    const injury = { name: '[EXAMPLE]', effect: 'x'.repeat(500), quick_fix: 'x'.repeat(500), treatment: 'x'.repeat(500), body_part: 'body', treated: false };
    const data = { ...base, critical_injuries: Array.from({ length: 38 }, () => injury), lifepath: '' };
    data.lifepath = 'x'.repeat(MAX_CHARACTER_DATA_LENGTH - JSON.stringify(data).length);
    await expect(characterManager.create({ data } as never)).rejects.toThrow('Character data exceeds size limit');
    expect(count()).toBe(before);
  });
  it('a PUT follows the LUCK STAT and ignores the sent value', async () => {
    const c = await made();
    const res = await request(app).put(`/api/characters/${c.id}`)
      .send({ data: { ...c.data, current_luck: 2, stats: { ...base.stats, LUCK: 4 } } });
    expect(res.status).toBe(200);
    expect(stored(c.id).current_luck).toBe(4);
  });
});

describe('session start', () => {
  it('refills to the LUCK STAT, in the row and the world state', async () => {
    const c = await inCampaign();
    c.luck(1);
    expect(await shown(c.campaignId)).toBe(1);
    await start(c.campaignId);
    expect(stored(c.id).current_luck).toBe(6);
    expect(world(c.campaignId).current_luck).toBe(6);
    expect(await shown(c.campaignId)).toBe(6);
  });
  it('a new chat goes on with the game and keeps the Luck spent', async () => {
    const c = await inCampaign();
    await end(await start(c.campaignId), 'new_chat');
    c.luck(2);
    await start(c.campaignId);
    expect(stored(c.id).current_luck).toBe(2);
    await start(c.campaignId); // the second one is still open
    expect(stored(c.id).current_luck).toBe(2);
  });
  it('New Chat pressed days after the last play starts a new game session', async () => {
    const c = await inCampaign();
    const old = await start(c.campaignId);
    const ago = (hours: number) => new Date(Date.now() - hours * 60 * 60_000).toISOString();
    sql().prepare('UPDATE sessions SET started_at = ? WHERE id = ?').run(ago(100), old);
    const message = sql().prepare("INSERT INTO messages (id, campaign_id, session_id, role, content, created_at) VALUES (?, ?, ?, 'player', 'x', ?)");
    message.run('m1', c.campaignId, old, ago(96));
    await end(old, 'new_chat');
    c.luck(1);
    await start(c.campaignId);
    expect(stored(c.id).current_luck).toBe(6);
    // a session begun long ago but played an hour ago is still tonight's game
    sql().prepare('DELETE FROM sessions WHERE campaign_id = ? AND id <> ?').run(c.campaignId, old);
    message.run('m2', c.campaignId, old, ago(1));
    c.luck(1);
    await start(c.campaignId);
    expect(stored(c.id).current_luck).toBe(1);
  });
  it('refills after an ended session', async () => {
    const c = await inCampaign();
    await end(await start(c.campaignId), 'manual');
    c.luck(0);
    await start(c.campaignId);
    expect(stored(c.id).current_luck).toBe(6);
  });
  it('starts without a character, and with a row at the size limit', async () => {
    const empty = await campaignManager.create({ name: 'Empty', tone: 'gritty' });
    await start(empty.id);
    const c = await inCampaign();
    const data = { ...stored(c.id), current_luck: 1 };
    delete data.current_luck;
    data.lifepath = 'x'.repeat(MAX_CHARACTER_DATA_LENGTH - JSON.stringify({ ...data, lifepath: '' }).length);
    sql().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify(data), c.id);
    await start(c.campaignId);
    expect(await shown(c.campaignId)).toBeUndefined(); // absent = full
  });
});

describe('snapshots', () => {
  it('restore brings back the Luck of that moment; an older snapshot leaves the stored value', async () => {
    const c = await inCampaign();
    c.luck(3);
    const save = async (name: string) => {
      const res = await request(app).post('/api/sessions/snapshots').send({ campaign_id: c.campaignId, name });
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      return (sql().prepare('SELECT id, data_path FROM snapshots WHERE campaign_id = ? AND name = ?').get(c.campaignId, name)) as { id: string; data_path: string };
    };
    const restore = (id: string) => request(app).post(`/api/sessions/snapshots/${c.campaignId}/${id}/restore`).send({});
    const snap = await save('now');
    c.luck(5);
    expect((await restore(snap.id)).status).toBe(200);
    expect(await shown(c.campaignId)).toBe(3);
    const old = await save('old');
    makeOlder(getDataDir(), old.data_path, (env) => { delete (env.world_state.character as { current_luck?: number }).current_luck; });
    c.luck(1);
    await restore(old.id);
    expect(await shown(c.campaignId)).toBe(1);
  });
});

it('an exported copy starts full', async () => {
  const c = await inCampaign();
  c.luck(0);
  const res = await request(app).post(`/api/campaigns/${c.campaignId}/export-character`).send({});
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  const copy = sql().prepare("SELECT data FROM characters WHERE origin = 'exported' ORDER BY created_at DESC LIMIT 1").get() as { data: string };
  expect(JSON.parse(copy.data).current_luck).toBe(6);
});

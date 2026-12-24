// #586: a run ends with its character, so the Defenses it moved in the queue get their place again at once. Invented [EXAMPLE] data.
import { it, expect } from 'vitest';
import request from 'supertest';
import { app, campaignManager, db, encounterService } from '../server.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';

const BASE = { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [] };
const sql = () => db.getDatabase();
const stored = (id: string) => JSON.parse((sql().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data);
const worldFile = (campaignId: string) => `${getDataDir()}/campaigns/${campaignId}/world-state.json`;
const world = (campaignId: string) => JSON.parse(fs.readFileSync(worldFile(campaignId), 'utf8')).character;

const made = async (over: object = {}) => {
  const res = await request(app).post('/api/characters').send({ data: { ...base, ...over } });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; data: Record<string, unknown> };
};

it('taking the character out, and putting one in, puts the queue right', async () => {
  const { id } = await campaignManager.create({ name: '[EXAMPLE] Queue', tone: 'gritty' });
  encounterService.start(id, 'V');
  const row = encounterService.addNpc(id, { name: '[EXAMPLE] Turret', hp_max: 25 }).id;
  const spot = () => encounterService.getActive(id)!.combatants.find((c) => c.id === row)!.defense_spot;
  const stale = () => { db.getDatabase().prepare("UPDATE encounter_combatants SET defense_spot = '' WHERE id = ?").run(row); expect(spot()).toBe(''); };
  const { body: character } = await request(app).post('/api/characters').send({ data: BASE });

  stale();
  expect((await request(app).post(`/api/characters/${character.id}/assign/${id}`)).status).toBe(200);
  expect(spot()).toBeNull();
  stale();
  expect((await request(app).post(`/api/campaigns/${id}/unassign-character`)).status).toBe(200);
  expect(spot()).toBeNull();
});

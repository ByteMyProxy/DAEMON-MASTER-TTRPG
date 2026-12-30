// #535 (Core Rulebook PDF p.223-224, owner ruling): new damage ends a stabilization, and natural healing waits for a new one. Through the
// real app and SQLite. Invented [EXAMPLE] data.
import { afterEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, db } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';

afterEach(() => { vi.restoreAllMocks(); });
type Data = Record<string, any>;

async function scene(sp = 0) {
  const id = (await campaignManager.create({ name: '[EXAMPLE] Relapse', tone: 'gritty' })).id;
  const file = path.join(getDataDir(), 'campaigns', id, 'world-state.json');
  const world = () => JSON.parse(fs.readFileSync(file, 'utf8')) as Data;
  fs.writeFileSync(file, JSON.stringify({ ...world(), character: {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 8, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 30, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: sp, max: sp } }, skills: [{ name: 'First Aid', level: 6 }],
    death_save: 6, critical_injuries: [], stabilized: true,
  } }));
  const post = async (url: string, body: object = {}) => {
    const res = await request(app).post(url).send({ ...(url.includes('/encounter/') ? {} : { campaign_id: id }), ...body });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    return res.body as Data;
  };
  return {
    id, post, hp: () => world().character.hp.current as number,
    stabilized: async () => (await request(app).get(`/api/game/combat-status/${id}`)).body.stabilized as boolean,
    healed: async () => (await post('/api/game/rest')).healed as number,
  };
}

it('damaged: a rest heals nothing; stabilized again: it heals', async () => {
  const s = await scene();
  expect(await s.healed()).toBe(6);
  expect(await s.post('/api/game/damage', { amount: 9, location: 'body' })).toMatchObject({ hp_after: 27, stabilization_lost: true });
  expect([await s.stabilized(), await s.healed(), s.hp()]).toEqual([false, 0, 27]);
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => a.fill(4)) as never); // a 5
  expect((await s.post('/api/game/stabilize', { skill: 'First Aid' })).success).toBe(true);
  expect([await s.stabilized(), await s.healed(), s.hp()]).toEqual([true, 6, 33]);
});

it('a hit that armor stops whole leaves it, and the next rest heals', async () => {
  const s = await scene(11);
  expect(await s.post('/api/game/damage', { amount: 11, location: 'body' })).not.toHaveProperty('stabilization_lost');
  expect([await s.stabilized(), await s.healed()]).toEqual([true, 6]);
});

it('fire at the end of the own Turn ends it too', async () => {
  const s = await scene();
  const you = (await s.post('/api/game/encounter')).encounter.combatants[0].id as string;
  const at = `/api/game/encounter/${s.id}`;
  const { encounter } = await s.post(`${at}/initiative`);
  db.getDatabase().prepare('UPDATE encounter_combatants SET conditions = ? WHERE id = ?').run(JSON.stringify({ burning: 3 }), you);
  await s.post(`${at}/next-turn`, { expected_active_id: you, expected_version: encounter.turn_version });
  expect([s.hp(), await s.stabilized()]).toEqual([27, false]);
});

// #272 Phase 4 (plan .omc/02_plans/resolved/issue-272.md): encounter and attack routes. Invented [EXAMPLE] data only.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, gameDataService, netrunningService } from '../server.js';
import { writeJsonAtomic } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import { atDv, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import type { WorldState } from '../../shared/types/session.js';

process.env.NODE_ENV = 'test';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'));
  gameDataService.reloadGameData();
});

async function campaign(withCharacter = true): Promise<string> {
  const res = await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Encounter', tone: 'gritty' });
  expect(res.status).toBe(201);
  const id = res.body.id as string;
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  if (withCharacter) {
    const state: WorldState = {
      character: {
        name: 'V', role: 'Solo',
        stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
        hp: { current: 40, max: 40 },
        armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 11, max: 11 } },
        skills: [{ name: 'Handgun', level: 5, stat: 'REF' }, { name: 'Evasion', level: 2, stat: 'DEX' }],
        death_save: 6, critical_injuries: [],
      },
      npcs: [], locations: [], facts: [],
      reputation: { base: 0, faction_modifiers: {} },
      corpo_heat: { level: 0, decay: 0.1, sources: [] },
    };
    await writeJsonAtomic(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), state); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
  }
  return id;
}

async function start(cId: string): Promise<{ encounterId: string; playerId: string }> {
  const res = await request(app).post('/api/game/encounter').send({ campaign_id: cId });
  expect([200, 201]).toContain(res.status);
  const player = res.body.encounter.combatants.find((c: { kind: string }) => c.kind === 'player');
  return { encounterId: res.body.encounter.id, playerId: player.id };
}

async function addNpc(cId: string, body: Record<string, unknown> = {}): Promise<string> {
  const res = await request(app).post(`/api/game/encounter/${cId}/combatants`)
    .send({ name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6 }, hp_max: 30, ...body });
  expect(res.status).toBe(201);
  return res.body.combatant.id as string;
}

describe('Game API encounter routes (#272)', () => {
  it('POST /api/game/attack without encounter/attacker/target ids answers 400 with fixed text', async () => {
    const cId = await campaign();
    const res = await request(app).post('/api/game/attack')
      .send({ campaign_id: cId, attacker_stat: 8, attacker_skill: 5, weapon_damage: '3d6', distance: atDv(13), weapon_type: 'Pistol' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'encounter_id, attacker_id and target_id are required' });
  });

  it('encounter start, add NPC, PATCH, DELETE and end round-trip', async () => {
    const cId = await campaign();
    const first = await request(app).post('/api/game/encounter').send({ campaign_id: cId });
    expect(first.status).toBe(201);
    const again = await request(app).post('/api/game/encounter').send({ campaign_id: cId });
    expect(again.status).toBe(200);
    expect(again.body.encounter.id).toBe(first.body.encounter.id);
    const player = first.body.encounter.combatants.find((c: { kind: string }) => c.kind === 'player');
    // The player row resolves live from the world-state character
    expect(player).toMatchObject({ name: 'V', hp: { current: 40, max: 40 }, can_dodge: true, stats: { REF: 8, DEX: 6 } });
    expect(player.skills).toEqual({ Handgun: 5, Evasion: 2 });
    expect(player.armor.body).toEqual({ current: 11, max: 11 });

    const npcId = await addNpc(cId);
    const hp = await request(app).patch(`/api/game/encounter/${cId}/combatants/${npcId}`).send({ hp_current: 12 });
    expect(hp.status).toBe(200);
    expect(hp.body.combatant.hp).toEqual({ current: 12, max: 30 });

    const defeated = await request(app).patch(`/api/game/encounter/${cId}/combatants/${npcId}`).send({ defeated: true });
    expect(defeated.status).toBe(200);
    expect(defeated.body.combatant.defeated).toBe(true);

    const attack = await request(app).post('/api/game/attack').send({
      campaign_id: cId, encounter_id: first.body.encounter.id, attacker_id: player.id, target_id: npcId,
      weapon_damage: '2d6', weapon_skill: 'Handgun', distance: atDv(13), weapon_type: 'Pistol',
    });
    expect(attack.status).toBe(409);
    expect(attack.body).toEqual({ error: 'Combatant is defeated' });

    const delPlayer = await request(app).delete(`/api/game/encounter/${cId}/combatants/${player.id}`);
    expect(delPlayer.status).toBe(409);
    expect(delPlayer.body).toEqual({ error: 'The player combatant is edited on the character' });

    const delNpc = await request(app).delete(`/api/game/encounter/${cId}/combatants/${npcId}`);
    expect(delNpc.status).toBe(204);

    const endFight = vi.spyOn(netrunningService, 'endFight'); // #584: with what the fight left on Defenses and for a minute
    const ended = await request(app).post(`/api/game/encounter/${cId}/end`);
    expect(ended.status).toBe(200);
    expect(endFight).toHaveBeenCalledWith(cId);
    const get = await request(app).get(`/api/game/encounter/${cId}`);
    expect(get.status).toBe(200);
    expect(get.body).toEqual({ encounter: null });
    const endAgain = await request(app).post(`/api/game/encounter/${cId}/end`);
    expect(endAgain.status).toBe(404);
  });

  it('mass assignment and the player lock answer 400/409 with fixed text', async () => {
    const cId = await campaign();
    const { playerId } = await start(cId);
    for (const extra of [{ critical_injuries: [{ name: 'x' }] }, { death_save_penalty: 5 }, { kind: 'player' }]) {
      const res = await request(app).post(`/api/game/encounter/${cId}/combatants`).send({ name: '[EXAMPLE] Ganger', ...extra });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Invalid combatant' });
    }
    const npcId = await addNpc(cId);
    const npcLink = await request(app).patch(`/api/game/encounter/${cId}/combatants/${npcId}`)
      .send({ npc_id: '00000000-0000-4000-8000-000000000001' });
    expect(npcLink.status).toBe(400);
    expect(npcLink.body).toEqual({ error: 'Invalid combatant' });
    const locked = await request(app).patch(`/api/game/encounter/${cId}/combatants/${playerId}`).send({ hp_current: 1 });
    expect(locked.status).toBe(409);
    expect(locked.body).toEqual({ error: 'The player combatant is edited on the character' });
  });

  it('a campaign without a world-state character answers 400 on GET and start', async () => {
    const cId = await campaign(false);
    const get = await request(app).get(`/api/game/encounter/${cId}`);
    expect(get.status).toBe(400);
    expect(get.body).toEqual({ error: 'No character in campaign' });
    const post = await request(app).post('/api/game/encounter').send({ campaign_id: cId });
    expect(post.status).toBe(400);
    expect(post.body).toEqual({ error: 'No character in campaign' });
  });

  it('invalid UUIDs and foreign-campaign ids answer 400/404 with fixed text', async () => {
    const a = await campaign();
    const b = await campaign();
    const encA = await start(a);
    const encB = await start(b);
    const npcB = await addNpc(b);

    expect((await request(app).get('/api/game/encounter/not-a-uuid')).status).toBe(400);
    expect((await request(app).patch(`/api/game/encounter/${a}/combatants/not-a-uuid`).send({ defeated: true })).status).toBe(400);
    expect((await request(app).delete(`/api/game/encounter/not-a-uuid/combatants/${npcB}`)).status).toBe(400);

    const base = { campaign_id: a, encounter_id: encA.encounterId, attacker_id: encA.playerId, weapon_damage: '2d6', weapon_skill: 'Handgun', distance: atDv(13), weapon_type: 'Pistol' };
    const badTarget = await request(app).post('/api/game/attack').send({ ...base, target_id: 'nope' });
    expect(badTarget.status).toBe(400);
    expect(badTarget.body).toEqual({ error: 'Invalid target_id format' });

    // B's NPC addressed through A's encounter, and A's player through B's encounter
    const foreign = await request(app).post('/api/game/attack').send({ ...base, target_id: npcB });
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual({ error: 'Combatant not found' });
    const foreignEnc = await request(app).post('/api/game/attack').send({ ...base, encounter_id: encB.encounterId, target_id: npcB });
    expect(foreignEnc.status).toBe(404);
    expect(foreignEnc.body).toEqual({ error: 'Encounter not found' });
    const patchForeign = await request(app).patch(`/api/game/encounter/${a}/combatants/${npcB}`).send({ defeated: true });
    expect(patchForeign.status).toBe(404);
    expect(patchForeign.body).toEqual({ error: 'Combatant not found' });
  });

  it('attack body validation: ranged weapon_skill, dv only for ranged, dodge boolean', async () => {
    const cId = await campaign();
    const { encounterId, playerId } = await start(cId);
    const npcId = await addNpc(cId);
    const base = { campaign_id: cId, encounter_id: encounterId, attacker_id: playerId, target_id: npcId, weapon_damage: '2d6' };

    const noSkill = await request(app).post('/api/game/attack').send({ ...base, distance: atDv(13), weapon_type: 'Pistol' });
    expect(noSkill.status).toBe(400);
    expect(noSkill.body).toEqual({ error: 'weapon_skill must be one of: Archery, Handgun, Heavy Weapons, Shoulder Arms' });
    const bow = await request(app).post('/api/game/attack').send({ ...base, distance: atDv(13), weapon_type: 'Pistol', weapon_skill: 'Bow' });
    expect(bow.status).toBe(400);
    const dodge = await request(app).post('/api/game/attack').send({ ...base, distance: atDv(13), weapon_type: 'Pistol', weapon_skill: 'Handgun', dodge: 'yes' });
    expect(dodge.status).toBe(400);
    expect(dodge.body).toEqual({ error: 'dodge must be a boolean' });
    const same = await request(app).post('/api/game/attack').send({ ...base, target_id: playerId, distance: atDv(13), weapon_type: 'Pistol', weapon_skill: 'Handgun' });
    expect(same.status).toBe(400);
    expect(same.body).toEqual({ error: 'Attacker and target must differ' });
    const melee = await request(app).post('/api/game/attack').send({ ...base, attack_kind: 'melee', in_reach: true });
    expect(melee.status).toBe(200);
  });

  it('POST /api/game/attack between combatants returns the defense resolution', async () => {
    const cId = await campaign();
    const { encounterId, playerId } = await start(cId);
    const npcId = await addNpc(cId, { skills: { 'Melee Weapon': 4 } });
    const res = await request(app).post('/api/game/attack').send({
      campaign_id: cId, encounter_id: encounterId, attacker_id: npcId, target_id: playerId,
      weapon_damage: '2d6', attack_kind: 'melee', in_reach: true, attacker_stat: 10,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ attacker_id: npcId, target_id: playerId, target_kind: 'player' });
    expect(res.body.attack).toMatchObject({ stat: 6, skill: 4 });
    // The player's DEX 6 + Evasion 2 + d10
    expect(res.body.defense).toMatchObject({ mode: 'opposed', stat: 6, skill: 2 });
    expect(res.body.attack.dv).toBe(res.body.defense.total);
  });

  it.each(['put', 'patch', 'delete'])('%s under /api/netrunning is on the write rate limiter, before the router', (method) => {
    const src = fs.readFileSync(path.resolve('./src/main/server.ts'), 'utf-8');
    const limiterAt = src.indexOf(`app.${method}('/api/netrunning/*', writeRateLimit);`);
    expect(limiterAt).toBeGreaterThan(-1);
    expect(limiterAt).toBeLessThan(src.indexOf("app.use('/api/netrunning',"));
  });

  it('PATCH and DELETE under /api/game are on the write rate limiter, before the router', () => {
    const src = fs.readFileSync(path.resolve('./src/main/server.ts'), 'utf-8');
    const patchAt = src.indexOf("app.patch('/api/game/*', writeRateLimit);");
    const deleteAt = src.indexOf("app.delete('/api/game/*', writeRateLimit);");
    const routerAt = src.indexOf("app.use('/api/game', turnDice('game'), gameRoutes);");
    expect(patchAt).toBeGreaterThan(-1);
    expect(deleteAt).toBeGreaterThan(-1);
    expect(patchAt).toBeLessThan(routerAt);
    expect(deleteAt).toBeLessThan(routerAt);
  });
});

// #494: spending Luck before a roll, through the routes (supertest, per-file DATA_DIR). Invented [EXAMPLE] characters.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import fs from 'fs';
import { app, db, campaignManager, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { ROLE_RANK_ERRORS } from '../../shared/rules/roleRanks.js';
import { LUCK_ERRORS } from '../../shared/rules/luck.js';
import { MAX_CHARACTER_DATA_LENGTH } from '../../shared/schemas/character-library.js';
import { spendLuck } from '../services/rolls/luckPool.js';
import type { EncounterView } from '../../shared/types/combat.js';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'));
  gameDataService.reloadGameData();
});

const sql = () => db.getDatabase();
const post = (url: string, body: object) => request(app).post(url).send(body);

async function played(role = 'Solo') {
  const lib = await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role, ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [] } });
  expect(lib.status, JSON.stringify(lib.body)).toBe(201);
  const id = (await campaignManager.create({ name: '[EXAMPLE] Luck', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, lib.body.data, lib.body.id);
  const row = () => sql().prepare('SELECT id, data FROM characters WHERE campaign_id = ?').get(id) as { id: string; data: string };
  return {
    id, row,
    left: () => JSON.parse(row().data).current_luck as number,
    set: (n: number) => sql().prepare("UPDATE characters SET data = json_set(data, '$.current_luck', ?) WHERE campaign_id = ?").run(n, id),
    world: () => JSON.parse(fs.readFileSync(`${getDataDir()}/campaigns/${id}/world-state.json`, 'utf8')).character.current_luck,
    roll: (body: object) => post('/api/game/roll', { campaign_id: id, stat_name: 'COOL', skill: 2, ...body }),
  };
}
const luckOf = (terms: Array<{ source: string; value: number }>) => terms.filter((t) => t.source === 'luck').map((t) => t.value);
type Pool = { d10Roll: number; explodingD10?: number; penaltyD10?: number };
const die = (r: Pool) => r.d10Roll + (r.explodingD10 ?? 0) - (r.penaltyD10 ?? 0);

describe('POST /roll', () => {
  it('adds the points as a named term and takes them out of the pool, roll after roll', async () => {
    const c = await played();
    const first = await c.roll({ luck_spent: 4, modifiers: [{ source: 'gm', label: '[EXAMPLE] Hint', value: 2 }, { source: 'manual', label: '[EXAMPLE] Tool', value: 1 }] });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.applied_modifiers.map((t: { label: string }) => t.label)).toEqual(['[EXAMPLE] Hint', '[EXAMPLE] Tool', 'LUCK']);
    expect(first.body.modifier).toBe(7);
    expect(first.body.total).toBe(die(first.body) + first.body.stat + 2 + 7);
    expect([c.left(), c.world()]).toEqual([2, 2]);
    const refused = await c.roll({ luck_spent: 3 });
    expect([refused.status, refused.body.error]).toEqual([400, LUCK_ERRORS.TOO_MUCH]);
    expect(c.left()).toBe(2);
    expect((await c.roll({ luck_spent: 2 })).status).toBe(200);
    expect(c.left()).toBe(0);
    expect((await c.roll({ luck_spent: 0 })).status).toBe(200);
  });

  it.each([[-1], [1.5], ['2'], [null], [21], [[1]]])('refuses luck_spent %j and changes nothing', async (luck_spent) => {
    const c = await played();
    const res = await c.roll({ luck_spent });
    expect([res.status, res.body.error]).toEqual([400, LUCK_ERRORS.INVALID]);
    expect(c.left()).toBe(6);
  });

  it('two rolls at the same time cannot spend the same points', async () => {
    const c = await played();
    const both = await Promise.all([c.roll({ luck_spent: 4 }), c.roll({ luck_spent: 4 })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(c.left()).toBe(2);
  });

  it('a new game session fills the pool again', async () => {
    const c = await played();
    await c.roll({ luck_spent: 5 });
    expect((await post('/api/sessions/start', { campaign_id: c.id })).status).toBe(201);
    expect(c.left()).toBe(6);
  });

  it('a snapshot brings back the pool of its moment', async () => {
    const c = await played();
    await c.roll({ luck_spent: 1 });
    await post('/api/sessions/snapshots', { campaign_id: c.id, name: 'now' });
    const snap = sql().prepare('SELECT id FROM snapshots WHERE campaign_id = ?').get(c.id) as { id: string };
    await c.roll({ luck_spent: 4 });
    expect((await post(`/api/sessions/snapshots/${c.id}/${snap.id}/restore`, {})).status).toBe(200);
    expect(c.left()).toBe(5);
  });

  it('only the player\'s side of an opposed check gets it, and a refused one costs nothing', async () => {
    const c = await played();
    const opposed = { opponent: '[EXAMPLE] Doorman', skill: 'Perception' };
    expect((await c.roll({ luck_spent: 2, opposed })).status).toBe(409); // no STAT for the opponent
    expect(c.left()).toBe(6);
    const res = await c.roll({ luck_spent: 2, opposed: { ...opposed, stat_value: 5 } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(luckOf(res.body.applied_modifiers)).toEqual([2]);
    expect(luckOf(res.body.opposed.opponent.applied_modifiers)).toEqual([]);
  });

  it('Role Abilities: Charismatic Impact and Interface only', async () => {
    const ability = { stat_name: undefined, role_ability: true, luck_spent: 2 };
    for (const [role, status, left] of [['Rockerboy', 200, 4], ['Netrunner', 200, 4], ['Media', 400, 6], ['Solo', 400, 6]] as const) {
      const c = await played(role);
      const res = await c.roll(ability);
      expect([role, res.status, c.left()]).toEqual([role, status, left]);
      if (status === 400) expect(res.body.error).toBe(role === 'Media' ? LUCK_ERRORS.ROLL_TYPE : ROLE_RANK_ERRORS.NO_CHECK);
      else expect(res.body.total).toBe(die(res.body) + 4 + 2);
    }
  });

  it('of several Roles the ability that is rolled decides, and only one the character has (#503)', async () => {
    const c = await played('Solo');
    const row = sql().prepare('SELECT id, data FROM characters WHERE campaign_id = ?').get(c.id) as { id: string; data: string };
    const gains = Array.from({ length: 4 }, () => ({}));
    sql().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row.data), role_ranks: [{ role: 'Rockerboy', gains }, { role: 'Solo', gains }] }), row.id);
    const ability = { stat_name: undefined, role_ability: true, skill: 4, luck_spent: 2 };
    for (const [role, status, left] of [[undefined, 400, 6], ['Solo', 400, 6], ['Netrunner', 400, 6], ['Rockerboy', 200, 4]] as const) {
      expect([role, (await c.roll({ ...ability, role })).status, c.left()]).toEqual([role, status, left]);
    }
    for (const bad of [{ ...ability, role: 'rocker' }, { role: 'Rockerboy' }]) expect((await c.roll(bad)).status).toBe(400);
  });

  it('refuses a roll outside a campaign, a campaign without a character of its own, and a client `luck` term', async () => {
    const free = await post('/api/game/roll', { stat: 5, skill: 2, luck_spent: 1 });
    expect([free.status, free.body.error]).toEqual([400, LUCK_ERRORS.ROLL_TYPE]);
    expect((await post('/api/game/roll', { stat: 5, skill: 2, luck_spent: 0 })).status).toBe(200);
    const c = await played();
    const claimed = await c.roll({ modifiers: [{ source: 'luck', label: 'LUCK', value: 5 }] });
    expect([claimed.status, claimed.body.error]).toEqual([400, 'Invalid modifiers']);
    sql().prepare('DELETE FROM characters WHERE campaign_id = ?').run(c.id);
    const none = await c.roll({ luck_spent: 1 });
    expect([none.status, none.body.error]).toEqual([400, LUCK_ERRORS.NO_POOL]);
  });
});

describe('spendLuck', () => {
  it('a STAT above 10 gives two terms; a row at the size limit is refused, never emptied', async () => {
    const c = await played();
    const spend = (n: number) => sql().transaction(() => spendLuck(sql(), c.id, n, 'skill_check'))();
    const data = JSON.parse(c.row().data);
    const write = (d: object) => sql().prepare('UPDATE characters SET data = ? WHERE campaign_id = ?').run(JSON.stringify(d), c.id);
    write({ ...data, stats: { ...data.stats, LUCK: 14 }, current_luck: 14 });
    expect(luckOf(spend(13))).toEqual([10, 3]);
    expect(c.left()).toBe(1);
    const full = { ...data, lifepath: '' };
    delete full.current_luck;
    full.lifepath = 'x'.repeat(MAX_CHARACTER_DATA_LENGTH - JSON.stringify(full).length);
    write(full);
    expect(() => spend(1)).toThrow('Character data exceeds size limit');
    expect(c.left()).toBeUndefined();
    expect(() => spendLuck(sql(), c.id, 1, 'skill_check')).toThrow('spendLuck needs a transaction');
  });
});

describe('in a fight', () => {
  const fight = async (stats: object = { REF: 6, DEX: 6 }) => {
    const c = await played();
    const { encounter } = (await post('/api/game/encounter', { campaign_id: c.id })).body as { encounter: EncounterView };
    const npc = await post(`/api/game/encounter/${c.id}/combatants`, { name: '[EXAMPLE] Ganger', stats, hp_max: 200 });
    expect(npc.status).toBe(201);
    const you = encounter.combatants[0].id;
    const foe = npc.body.combatant.id as string;
    const attack = (body: object = {}, attacker_id = you, target_id = foe) => post('/api/game/attack', {
      campaign_id: c.id, encounter_id: encounter.id, attacker_id, target_id, in_reach: true, attack_kind: 'brawling', location: 'body', ...body,
    });
    const initiative = (body: object = {}) => post(`/api/game/encounter/${c.id}/initiative`, body);
    return { ...c, you, foe, attack, initiative };
  };

  it('an attack spends it, hit or miss; not the defense, and never for an NPC', async () => {
    const f = await fight();
    const res = await f.attack({ luck_spent: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(luckOf(res.body.attack.applied_modifiers)).toEqual([2]);
    expect(luckOf(res.body.defense.applied_modifiers)).toEqual([]);
    expect(res.body.attack.rollResult).toBe(die(res.body.attack) + res.body.attack.stat + res.body.attack.skill + res.body.attack.modifier);
    expect([f.left(), f.world()]).toEqual([4, 4]);
    expect((await f.attack({ luck_spent: 5 })).body.error).toBe(LUCK_ERRORS.TOO_MUCH);
    const theirs = await f.attack({ luck_spent: 1 }, f.foe, f.you);
    expect([theirs.status, theirs.body.error, f.left()]).toEqual([400, LUCK_ERRORS.ROLL_TYPE, 4]);
  });

  it('an attack that cannot be rolled gives it back', async () => {
    const f = await fight({ REF: 6 }); // no DEX to defend with
    expect((await f.attack({ luck_spent: 3 })).status).toBe(409);
    expect(f.left()).toBe(6);
  });

  it('Initiative takes it once, on the player\'s own roll', async () => {
    const f = await fight();
    const res = await f.initiative({ luck_spent: 3 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [you, foe] = [f.you, f.foe].map((id) => (res.body.encounter as EncounterView).combatants.find((x) => x.id === id)!);
    expect(luckOf(you.initiative_roll!.applied_modifiers)).toEqual([3]);
    expect(luckOf(foe.initiative_roll!.applied_modifiers)).toEqual([]);
    expect([f.left(), f.world()]).toEqual([3, 3]);
    const again = await f.initiative({ luck_spent: 1 });
    expect([again.status, again.body.error, f.left()]).toEqual([400, LUCK_ERRORS.ROLL_TYPE, 3]);
  });

  it('Initiative refused for an NPC without REF leaves the pool', async () => {
    const f = await fight({ DEX: 6 });
    expect((await f.initiative({ luck_spent: 3 })).status).toBe(409);
    expect(f.left()).toBe(6);
  });

  it('every other roll of the game routes refuses it', async () => {
    const f = await fight();
    for (const [url, body] of [
      ['/api/game/death-save', { campaign_id: f.id }], ['/api/game/damage', { campaign_id: f.id, amount: 1 }],
      ['/api/game/defense-attack', { campaign_id: f.id }], ['/api/game/stabilize', { campaign_id: f.id }],
    ] as const) {
      const res = await post(url, { ...body, luck_spent: 1 });
      expect([url, res.status, res.body.error]).toEqual([url, 400, LUCK_ERRORS.ROLL_TYPE]);
      expect((await post(url, { ...body, luck_spent: 'x' })).body.error).toBe(LUCK_ERRORS.INVALID);
    }
    expect((await post('/api/game/damage', { campaign_id: f.id, amount: 1, luck_spent: 0 })).status).toBe(200);
    expect((await request(app).get(`/api/game/combat-status/${f.id}`)).status).toBe(200);
    expect(f.left()).toBe(6);
  });
});

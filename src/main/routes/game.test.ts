import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import { app, gameDataService } from '../server.js';
import fs from 'fs/promises';
import path from 'path';
import { getDataDir } from '../utils/dataDir.js';
import { synInjury, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { DAMAGE_ROUTE_ERRORS } from '../../shared/combat/damageErrors.js';

process.env.NODE_ENV = 'test';

// #255: the synthetic Core catalog in this file's DATA_DIR. File scope, so it runs before every describe-level hook.
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'));
  gameDataService.reloadGameData();
});

// Body roll 6 of the synthetic table: Quick Fix 'Paramedic DV13', Treatment 'Paramedic DV15 or Surgery DV13'.
const INJURY = synInjury('body', 6);

let campaignId: string;

// Helper to set up world state with a character
async function setupCharacter(cId: string, overrides: Record<string, unknown> = {}) {
  const wsDir = path.join(getDataDir(), 'campaigns', cId); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture: ids and names are test-generated constants inside the per-file temp DATA_DIR, never user input
  await fs.mkdir(wsDir, { recursive: true });
  const worldState = {
    character: {
      name: 'V',
      role: 'Solo',
      stats: { INT: 6, REF: 8, DEX: 7, TECH: 5, COOL: 6, WILL: 5, LUCK: 4, MOVE: 7, BODY: 7, EMP: 5 },
      hp: { current: 40, max: 40 },
      armor: { head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 } },
      weapons: [],
      cyberware: [],
      skills: [],
      critical_injuries: [],
      death_save: 0,
      ...overrides
    },
    npcs: [],
    locations: [],
    facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] }
  };
  await fs.writeFile(path.join(wsDir, 'world-state.json'), JSON.stringify(worldState, null, 2)); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture: ids and names are test-generated constants inside the per-file temp DATA_DIR, never user input
}

// ================================================================
// Dice Roll Tests
// ================================================================

describe('Game API - dice roll', () => {
  it('POST /api/game/roll - succeeds with valid input', async () => {
    const res = await request(app)
      .post('/api/game/roll')
      .send({ stat: 7, skill: 5, dv: 15 });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('total');
    expect(res.body).toHaveProperty('success');
    expect(typeof res.body.total).toBe('number');
    expect(typeof res.body.success).toBe('boolean');
  });

  it('POST /api/game/roll - accepts optional modifiers (#468)', async () => {
    const res = await request(app)
      .post('/api/game/roll')
      .send({ stat: 5, skill: 5, modifiers: [{ source: 'manual', label: '[EXAMPLE] Cover', value: 2 }], dv: 10 });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('total');
    expect(res.body.modifier).toBe(2);
  });

  it('POST /api/game/roll - rejects stat < 1', async () => {
    const res = await request(app)
      .post('/api/game/roll')
      .send({ stat: 0, skill: 5, dv: 15 });
    expect(res.status).toBe(400);
  });

  it('POST /api/game/roll - rejects stat > 10', async () => {
    const res = await request(app)
      .post('/api/game/roll')
      .send({ stat: 11, skill: 5, dv: 15 });
    expect(res.status).toBe(400);
  });

  // #252: RAW "When You Don't Have A Skill" is level 0; skill is an integer 0-10
  it('POST /api/game/roll - accepts skill 0', async () => {
    const res = await request(app)
      .post('/api/game/roll')
      .send({ stat: 7, skill: 0, dv: 15 });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('total');
  });

  it.each([-1, 11, 2.5])('POST /api/game/roll - rejects skill %s', async (skill) => {
    const res = await request(app)
      .post('/api/game/roll')
      .send({ stat: 7, skill, dv: 15 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('skill must be an integer between 0 and 10');
  });

  it('POST /api/game/roll - rejects negative dv', async () => {
    const res = await request(app)
      .post('/api/game/roll')
      .send({ stat: 5, skill: 5, dv: -1 });
    expect(res.status).toBe(400);
  });

  it('POST /api/game/roll - the removed numeric modifier answers 400 (#468)', async () => {
    for (const modifier of ['abc', 999, -999, 2]) {
      const res = await request(app)
        .post('/api/game/roll')
        .send({ stat: 5, skill: 5, modifier, dv: 10 });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('modifier is replaced by modifiers');
    }
  });

  it('POST /api/game/roll - a modifiers term outside -10..10 answers 400 (#468)', async () => {
    const res = await request(app)
      .post('/api/game/roll')
      .send({ stat: 5, skill: 5, dv: 10, modifiers: [{ source: 'manual', label: '[EXAMPLE] Cover', value: 11 }] });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid modifiers');
  });

  it('POST /api/game/roll - no modifiers echoes an empty applied_modifiers (#468)', async () => {
    const res = await request(app)
      .post('/api/game/roll')
      .send({ stat: 5, skill: 5, dv: 10 });
    expect(res.status).toBe(200);
    expect(res.body.applied_modifiers).toEqual([]);
    expect(res.body.modifier).toBe(0);
  });
});

// ================================================================
// Combat Tests
// ================================================================

describe('Game API - combat', () => {
  beforeAll(async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Combat Test', tone: 'gritty' });
    campaignId = res.body.id;
    await setupCharacter(campaignId);
  });

  // #272: attacks name the encounter, attacker and target; the server reads the attacker's STAT/skill
  async function encounterIds(cId: string): Promise<{ encounter_id: string; player: string; npc: string }> {
    const started = await request(app).post('/api/game/encounter').send({ campaign_id: cId });
    expect([200, 201]).toContain(started.status);
    const enc = started.body.encounter;
    const player = enc.combatants.find((c: { kind: string }) => c.kind === 'player').id as string;
    const existing = enc.combatants.find((c: { kind: string }) => c.kind === 'npc');
    if (existing) return { encounter_id: enc.id, player, npc: existing.id };
    const added = await request(app).post(`/api/game/encounter/${cId}/combatants`)
      .send({ name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6 }, hp_max: 200 });
    expect(added.status).toBe(201);
    return { encounter_id: enc.id, player, npc: added.body.combatant.id };
  }

  async function attackBody(extra: Record<string, unknown>) {
    const ids = await encounterIds(campaignId);
    return { campaign_id: campaignId, encounter_id: ids.encounter_id, attacker_id: ids.player, target_id: ids.npc, ...extra };
  }

  it('POST /api/game/attack - resolves attack', async () => {
    const res = await request(app)
      .post('/api/game/attack')
      .send(await attackBody({ weapon_damage: '3d6', weapon_skill: 'Handgun', dv: 13, location: 'body' }));
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('attack');
    expect(res.body).toHaveProperty('hp_before');
    expect(res.body).toHaveProperty('hp_after');
    expect(res.body).toHaveProperty('death_save_required');
    expect(res.body.attack).toHaveProperty('hit');
    expect(res.body.attack).toHaveProperty('rollResult');
    expect(res.body.attack).toHaveProperty('dv');
  });

  it('POST /api/game/attack - accepts attack_kind melee (no dv)', async () => {
    await setupCharacter(campaignId);
    const res = await request(app)
      .post('/api/game/attack')
      .send(await attackBody({ weapon_damage: '2d6', attack_kind: 'melee' }));
    expect(res.status).toBe(200);
    expect(res.body.defense.mode).toBe('opposed');
    if (res.body.attack.hit) expect(res.body.damage.attack_kind).toBe('melee');
  });

  // #272: attacker_stat / attacker_skill are ignored; the stored REF 8 is used
  it('POST /api/game/attack - ignores attacker_stat and attacker_skill', async () => {
    await setupCharacter(campaignId);
    const res = await request(app)
      .post('/api/game/attack')
      .send(await attackBody({ attacker_stat: 10, attacker_skill: 10, weapon_damage: '2d6', weapon_skill: 'Handgun', dv: 13, location: 'body' }));
    expect(res.status).toBe(200);
    expect(res.body.attack.stat).toBe(8);
    expect(res.body.attack.skill).toBe(0);
  });

  it('POST /api/game/attack - the legacy body without ids answers 400 IDS_REQUIRED', async () => {
    const res = await request(app)
      .post('/api/game/attack')
      .send({ campaign_id: campaignId, attacker_stat: 8, attacker_skill: 5, weapon_damage: '2d6', dv: 13, location: 'body' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('encounter_id, attacker_id and target_id are required');
  });

  it('POST /api/game/attack - rejects attack_kind kick', async () => {
    const res = await request(app)
      .post('/api/game/attack')
      .send(await attackBody({ weapon_damage: '2d6', dv: 13, attack_kind: 'kick' }));
    expect(res.status).toBe(400);
  });

  it('POST /api/game/attack - rejects invalid weapon_damage format', async () => {
    const res = await request(app)
      .post('/api/game/attack')
      .send(await attackBody({ weapon_damage: 'bad', weapon_skill: 'Handgun', dv: 13 }));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('weapon_damage must be in format XdY (e.g., "3d6")');
  });

  it('POST /api/game/damage - a body hit stopped by SP 11 changes nothing (#472)', async () => {
    // Reset character state first
    await setupCharacter(campaignId);
    const res = await request(app)
      .post('/api/game/damage')
      .send({
        campaign_id: campaignId,
        amount: 5,
        location: 'body'
      });
    expect(res.status).toBe(200);
    expect(res.body.hp_before).toBe(40);
    expect(res.body.hp_after).toBe(40);
    expect(res.body.damage.penetrating_damage).toBe(0);
    const status = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(status.body.armor.body_sp.current).toBe(11);
  });

  it('POST /api/game/damage - without a location is direct damage (no SP)', async () => {
    await setupCharacter(campaignId);
    const res = await request(app).post('/api/game/damage').send({ campaign_id: campaignId, amount: 10 });
    expect(res.status).toBe(200);
    expect(res.body.hp_after).toBe(30);
    expect(res.body.damage.location).toBeUndefined();
    expect(res.body.damage.kind).toBe('direct');
    const status = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(status.body.armor.body_sp.current).toBe(11);
  });

  it('POST /api/game/damage - a body hit through SP ablates legacy armor; melee halves SP', async () => {
    await setupCharacter(campaignId);
    const ranged = await request(app).post('/api/game/damage').send({ campaign_id: campaignId, amount: 15, location: 'body' });
    expect(ranged.status).toBe(200);
    expect(ranged.body.hp_after).toBe(36);
    expect(ranged.body.damage.penetrating_damage).toBe(4);
    let status = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(status.body.armor.body_sp.current).toBe(10);

    await setupCharacter(campaignId);
    const melee = await request(app).post('/api/game/damage')
      .send({ campaign_id: campaignId, amount: 10, location: 'body', attack_kind: 'melee' });
    expect(melee.status).toBe(200);
    expect(melee.body.hp_after).toBe(36);
    status = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(status.body.armor.body_sp.current).toBe(10);
  });

  it('POST /api/game/damage - a head hit is x2 after SP', async () => {
    await setupCharacter(campaignId, { armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 11, max: 11 } } });
    const res = await request(app).post('/api/game/damage').send({ campaign_id: campaignId, amount: 6, location: 'head' });
    expect(res.status).toBe(200);
    expect(res.body.hp_after).toBe(28);
    expect(res.body.damage.multiplier).toBe(2);
  });

  it.each([7.5, -1, 1001, '5', null])('POST /api/game/damage - amount %j -> 400 (fixed text)', async (amount) => {
    await setupCharacter(campaignId);
    const res = await request(app).post('/api/game/damage').send({ campaign_id: campaignId, amount, location: 'body' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(DAMAGE_ROUTE_ERRORS.AMOUNT);
    const status = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(status.body.hp.current).toBe(40);
  });

  it('POST /api/game/damage - location leg and attack_kind kick -> 400 (fixed texts)', async () => {
    const leg = await request(app).post('/api/game/damage').send({ campaign_id: campaignId, amount: 5, location: 'leg' });
    expect(leg.status).toBe(400);
    expect(leg.body.error).toBe(DAMAGE_ROUTE_ERRORS.LOCATION);
    const kick = await request(app).post('/api/game/damage')
      .send({ campaign_id: campaignId, amount: 5, location: 'body', attack_kind: 'kick' });
    expect(kick.status).toBe(400);
    expect(kick.body.error).toBe(DAMAGE_ROUTE_ERRORS.ATTACK_KIND);
  });

  it('POST /api/game/damage - a world state that fails the schema -> 400 fixed text, no Ajv detail', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await setupCharacter(campaignId);
    const wsPath = path.join(getDataDir(), 'campaigns', campaignId, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture: ids are test-generated constants inside the per-file temp DATA_DIR, never user input
    const ws = JSON.parse(await fs.readFile(wsPath, 'utf8')) as Record<string, unknown>;
    await fs.writeFile(wsPath, JSON.stringify({ ...ws, npcs: '[EXAMPLE] not an array' })); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture, see above
    const res = await request(app).post('/api/game/damage').send({ campaign_id: campaignId, amount: 5, location: 'body' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid world state' });
    expect(res.body.error).toBe(DAMAGE_ROUTE_ERRORS.WORLD_STATE);
    expect(err).toHaveBeenCalledWith('[combat] world state invalid', expect.any(String));
    err.mockRestore();
    await setupCharacter(campaignId);
  });

  it.each([2.5, 0, 1001])('POST /api/game/heal - amount %j -> 400 (fixed text)', async (amount) => {
    const res = await request(app).post('/api/game/heal').send({ campaign_id: campaignId, amount });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(DAMAGE_ROUTE_ERRORS.HEAL_AMOUNT);
  });

  it('POST /api/game/damage - rejects negative amount', async () => {
    const res = await request(app)
      .post('/api/game/damage')
      .send({
        campaign_id: campaignId,
        amount: -5
      });
    expect(res.status).toBe(400);
  });

  it('POST /api/game/heal - heals character', async () => {
    // Set character to damaged state
    await setupCharacter(campaignId);
    // Apply some damage first
    await request(app)
      .post('/api/game/damage')
      .send({ campaign_id: campaignId, amount: 10 });

    const res = await request(app)
      .post('/api/game/heal')
      .send({
        campaign_id: campaignId,
        amount: 5
      });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('hp_before', 30);
    expect(res.body).toHaveProperty('hp_after', 35);
    expect(res.body).toHaveProperty('amount_healed', 5);
  });

  it('POST /api/game/heal - rejects zero amount', async () => {
    const res = await request(app)
      .post('/api/game/heal')
      .send({
        campaign_id: campaignId,
        amount: 0
      });
    expect(res.status).toBe(400);
  });

  it('POST /api/game/repair-armor - repairs armor', async () => {
    await setupCharacter(campaignId);
    // First apply an attack to ablate armor, then repair
    const res = await request(app)
      .post('/api/game/repair-armor')
      .send({
        campaign_id: campaignId,
        location: 'body',
        amount: 1
      });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('location', 'body');
    expect(res.body).toHaveProperty('sp_before');
    expect(res.body).toHaveProperty('sp_after');
  });

  // #270: SP is whole points; amount must be an integer 1-50 (fixed text)
  it.each([0.5, 0, 51, '2'])('POST /api/game/repair-armor - rejects amount %j', async (amount) => {
    await setupCharacter(campaignId, { armor: { head_sp: { current: 11, max: 11 }, body_sp: { current: 5, max: 11 } } });
    const res = await request(app)
      .post('/api/game/repair-armor')
      .send({ campaign_id: campaignId, location: 'body', amount });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'amount must be an integer between 1 and 50' });
  });

  it('POST /api/game/repair-armor - integer amount 2 repairs 2 SP (world-state campaign)', async () => {
    await setupCharacter(campaignId, { armor: { head_sp: { current: 11, max: 11 }, body_sp: { current: 5, max: 11 } } });
    const res = await request(app)
      .post('/api/game/repair-armor')
      .send({ campaign_id: campaignId, location: 'body', amount: 2 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ location: 'body', sp_before: 5, sp_after: 7 });
  });

  it('POST /api/game/death-save - 400 when HP > 0 (not Mortally Wounded)', async () => {
    await setupCharacter(campaignId);
    const res = await request(app)
      .post('/api/game/death-save')
      .send({ campaign_id: campaignId });
    expect(res.status).toBe(400);
  });

  it('POST /api/game/death-save - performs death save at 0 HP', async () => {
    await setupCharacter(campaignId, { hp: { current: 0, max: 40 } });
    const res = await request(app)
      .post('/api/game/death-save')
      .send({ campaign_id: campaignId });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('roll');
    expect(res.body).toHaveProperty('target');
    expect(res.body).toHaveProperty('survived');
  });

  it('GET /api/game/combat-status/:campaignId - returns status', async () => {
    const res = await request(app)
      .get(`/api/game/combat-status/${campaignId}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('hp');
    expect(res.body).toHaveProperty('armor');
    expect(res.body).toHaveProperty('critical_injuries');
    expect(res.body).toHaveProperty('death_save_penalty');
    expect(res.body.hp).toHaveProperty('current');
    expect(res.body.hp).toHaveProperty('max');
  });
});

// ================================================================
// Combat Flow Test
// ================================================================

describe('Game API - combat flow', () => {
  let flowCampaignId: string;

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Combat Flow Test', tone: 'gritty' });
    flowCampaignId = res.body.id;
    await setupCharacter(flowCampaignId);
  });

  it('attack -> check status -> heal flow', async () => {
    // Step 1: Apply direct damage
    const dmgRes = await request(app)
      .post('/api/game/damage')
      .send({ campaign_id: flowCampaignId, amount: 10 });
    expect(dmgRes.status).toBe(200);
    expect(dmgRes.body.hp_after).toBe(30);

    // Step 2: Check combat status
    const statusRes = await request(app)
      .get(`/api/game/combat-status/${flowCampaignId}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.hp.current).toBe(30);

    // Step 3: Heal
    const healRes = await request(app)
      .post('/api/game/heal')
      .send({ campaign_id: flowCampaignId, amount: 5 });
    expect(healRes.status).toBe(200);
    expect(healRes.body.hp_after).toBe(35);
  });
});

// ================================================================
// Treat Injury Tests
// ================================================================

describe('Game API - treat injury', () => {
  let injuryCampaignId: string;

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Injury Test', tone: 'gritty' });
    injuryCampaignId = res.body.id;
    // Set up a character with an existing critical injury
    const wsDir = path.join(getDataDir(), 'campaigns', injuryCampaignId);
    await fs.mkdir(wsDir, { recursive: true });
    const worldState = {
      character: {
        name: 'V',
        role: 'Solo',
        stats: { INT: 6, REF: 8, DEX: 7, TECH: 5, COOL: 6, WILL: 5, LUCK: 4, MOVE: 7, BODY: 7, EMP: 5 },
        hp: { current: 10, max: 40 },
        armor: { head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 } },
        weapons: [],
        cyberware: [],
        skills: [],
        critical_injuries: [
          { name: INJURY.name, effect: 'Cannot use arm', body_part: 'body', treated: false }
        ],
        death_save: 0
      },
      npcs: [],
      locations: [],
      facts: [],
      reputation: { base: 0, faction_modifiers: {} },
      corpo_heat: { level: 0, decay: 0.1, sources: [] }
    };
    await fs.writeFile(path.join(wsDir, 'world-state.json'), JSON.stringify(worldState, null, 2));
  });

  const treat = (body: Record<string, unknown>) =>
    request(app).post('/api/game/treat-injury').send({
      campaign_id: injuryCampaignId,
      injury_name: INJURY.name,
      body_part: 'body',
      kind: 'quick_fix',
      skill: 'Paramedic',
      skill_level: 5,
      ...body,
    });

  it('POST /api/game/treat-injury - attempts a Quick Fix', async () => {
    const res = await treat({});
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('success');
    expect(res.body).toHaveProperty('roll');
    expect(res.body).toHaveProperty('dv', 13);
    expect(res.body).toHaveProperty('kind', 'quick_fix');
    expect(res.body).toHaveProperty('skill_used', 'Paramedic');
    expect(res.body).toHaveProperty('injury');
    expect(typeof res.body.success).toBe('boolean');
  });

  it('POST /api/game/treat-injury - rejects nonexistent injury', async () => {
    const res = await treat({ injury_name: 'Nonexistent Injury' });
    expect(res.status).toBe(404);
  });

  it('POST /api/game/treat-injury - rejects a bad kind', async () => {
    expect((await treat({ kind: 'surgery' })).status).toBe(400);
  });

  it('POST /api/game/treat-injury - rejects skill Cybertech', async () => {
    expect((await treat({ skill: 'Cybertech' })).status).toBe(400);
  });

  it('POST /api/game/treat-injury - rejects a missing body_part', async () => {
    expect((await treat({ body_part: undefined })).status).toBe(400);
  });

  it('POST /api/game/treat-injury - rejects treatment without actor_tech', async () => {
    expect((await treat({ kind: 'treatment', skill: 'Surgery' })).status).toBe(400);
  });

  it('POST /api/game/treat-injury - rejects a non-integer skill_level and an out-of-range actor_tech', async () => {
    expect((await treat({ skill_level: 2.5 })).status).toBe(400);
    expect((await treat({ skill_level: 11 })).status).toBe(400);
    expect((await treat({ actor_tech: 0 })).status).toBe(400);
    expect((await treat({ cybertech: 'yes' })).status).toBe(400);
  });

  it('POST /api/game/treat-injury - rejects the removed medtech_skill-only body', async () => {
    const res = await request(app).post('/api/game/treat-injury')
      .send({ campaign_id: injuryCampaignId, injury_name: INJURY.name, medtech_skill: 5 });
    expect(res.status).toBe(400);
  });

  it('POST /api/game/treat-injury - Treatment with actor_tech', async () => {
    const res = await treat({ kind: 'treatment', skill: 'Surgery', skill_level: 6, actor_tech: 7 });
    expect(res.status).toBe(200);
    expect(res.body.dv).toBe(13);
  });
});

// ================================================================
// Rest / Stabilize Tests
// ================================================================

describe('Game API - rest and stabilize', () => {
  let restCampaignId: string;

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Rest Test', tone: 'gritty' });
    restCampaignId = res.body.id;
  });

  it('POST /api/game/rest - 200 and reports reverted Quick Fixes', async () => {
    await setupCharacter(restCampaignId, {
      critical_injuries: [{ name: INJURY.name, effect: 'e', body_part: 'body', treated: false, quick_fixed: true }],
    });
    const res = await request(app).post('/api/game/rest').send({ campaign_id: restCampaignId });
    expect(res.status).toBe(200);
    expect(res.body.reverted).toEqual([{ name: INJURY.name, body_part: 'body' }]);
  });

  it('POST /api/game/rest - pushed: true 200, pushed: "y" 400', async () => {
    await setupCharacter(restCampaignId, { hp: { current: 20, max: 40 }, stabilized: true });
    const ok = await request(app).post('/api/game/rest').send({ campaign_id: restCampaignId, pushed: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ healed: 0, reopened: true });
    const bad = await request(app).post('/api/game/rest').send({ campaign_id: restCampaignId, pushed: 'y' });
    expect(bad.status).toBe(400);
  });

  it('POST /api/game/rest - rejects an invalid UUID', async () => {
    expect((await request(app).post('/api/game/rest').send({ campaign_id: 'not-a-uuid' })).status).toBe(400);
  });

  it('POST /api/game/stabilize - 200 when wounded', async () => {
    await setupCharacter(restCampaignId, { hp: { current: 0, max: 40 } });
    const res = await request(app).post('/api/game/stabilize')
      .send({ campaign_id: restCampaignId, skill: 'Paramedic', skill_level: 6, actor_tech: 6 });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('success');
    expect(res.body).toHaveProperty('dv', 15);
    expect(res.body).toHaveProperty('wound_state', 'mortal');
  });

  it('POST /api/game/stabilize - 400 at full HP', async () => {
    await setupCharacter(restCampaignId);
    const res = await request(app).post('/api/game/stabilize')
      .send({ campaign_id: restCampaignId, skill: 'First Aid', skill_level: 2 });
    expect(res.status).toBe(400);
  });

  it('POST /api/game/stabilize - rejects skill Cybertech / Surgery and bad levels', async () => {
    await setupCharacter(restCampaignId, { hp: { current: 10, max: 40 } });
    const send = (body: Record<string, unknown>) => request(app).post('/api/game/stabilize')
      .send({ campaign_id: restCampaignId, skill: 'First Aid', skill_level: 2, ...body });
    expect((await send({ skill: 'Cybertech' })).status).toBe(400);
    expect((await send({ skill: 'Surgery' })).status).toBe(400);
    expect((await send({ skill_level: -1 })).status).toBe(400);
    expect((await send({ actor_tech: 11 })).status).toBe(400);
  });

  it('POST /api/game/stabilize - rejects an invalid UUID', async () => {
    const res = await request(app).post('/api/game/stabilize')
      .send({ campaign_id: 'not-a-uuid', skill: 'First Aid', skill_level: 2 });
    expect(res.status).toBe(400);
  });
});

// ================================================================
// Reputation Tests
// ================================================================

describe('Game API - reputation', () => {
  let repCampaignId: string;

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Rep Test', tone: 'gritty' });
    repCampaignId = res.body.id;
    await setupCharacter(repCampaignId);
  });

  it('POST /api/game/reputation - modifies reputation', async () => {
    const res = await request(app)
      .post('/api/game/reputation')
      .send({
        campaign_id: repCampaignId,
        amount: 5,
        reason: 'Completed a high-profile gig'
      });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('previous_base', 0);
    expect(res.body).toHaveProperty('new_base', 5);
    expect(res.body).toHaveProperty('reason');
  });

  it('POST /api/game/faction-rep - modifies faction reputation', async () => {
    const res = await request(app)
      .post('/api/game/faction-rep')
      .send({
        campaign_id: repCampaignId,
        faction: 'Arasaka',
        amount: -3,
        reason: 'Stole corporate data'
      });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('previous_base', 0);
    expect(res.body).toHaveProperty('new_base', -3);
    expect(res.body).toHaveProperty('reason');
  });

  it('GET /api/game/reputation-status/:campaignId - returns reputation status', async () => {
    const res = await request(app)
      .get(`/api/game/reputation-status/${repCampaignId}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('base', 5);
    expect(res.body).toHaveProperty('faction_modifiers');
    expect(res.body).toHaveProperty('corpo_heat');
    expect(res.body.faction_modifiers).toHaveProperty('Arasaka', -3);
  });
});

// ================================================================
// Reputation Flow Test
// ================================================================

describe('Game API - reputation flow', () => {
  let flowRepCampaignId: string;

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Rep Flow Test', tone: 'gritty' });
    flowRepCampaignId = res.body.id;
    await setupCharacter(flowRepCampaignId);
  });

  it('modify reputation -> check status', async () => {
    // Step 1: Modify reputation
    const modRes = await request(app)
      .post('/api/game/reputation')
      .send({
        campaign_id: flowRepCampaignId,
        amount: 3,
        reason: 'Helped the locals'
      });
    expect(modRes.status).toBe(200);

    // Step 2: Check status
    const statusRes = await request(app)
      .get(`/api/game/reputation-status/${flowRepCampaignId}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.base).toBe(3);
  });
});

// ================================================================
// Heat Tests
// ================================================================

describe('Game API - heat', () => {
  let heatCampaignId: string;

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Heat Test', tone: 'gritty' });
    heatCampaignId = res.body.id;
    await setupCharacter(heatCampaignId);
  });

  it('POST /api/game/heat - adds corpo heat', async () => {
    const res = await request(app)
      .post('/api/game/heat')
      .send({
        campaign_id: heatCampaignId,
        amount: 5,
        source: 'Raided Arasaka warehouse'
      });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('previous_level', 0);
    expect(res.body).toHaveProperty('new_level', 5);
    expect(res.body).toHaveProperty('source');
    expect(res.body).toHaveProperty('consequence_tier');
  });

  it('POST /api/game/heat-decay - applies heat decay', async () => {
    const res = await request(app)
      .post('/api/game/heat-decay')
      .send({ campaign_id: heatCampaignId });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('previous_level', 5);
    expect(res.body.new_level).toBeLessThan(5);
    expect(res.body).toHaveProperty('consequence_tier');
  });
});

// ================================================================
// Heat Flow Test
// ================================================================

describe('Game API - heat flow', () => {
  let heatFlowCampaignId: string;

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Heat Flow Test', tone: 'gritty' });
    heatFlowCampaignId = res.body.id;
    await setupCharacter(heatFlowCampaignId);
  });

  it('add heat -> check status -> decay', async () => {
    // Step 1: Add heat
    const heatRes = await request(app)
      .post('/api/game/heat')
      .send({
        campaign_id: heatFlowCampaignId,
        amount: 4,
        source: 'Killed corpo guards'
      });
    expect(heatRes.status).toBe(200);
    expect(heatRes.body.new_level).toBe(4);

    // Step 2: Check reputation status includes heat
    const statusRes = await request(app)
      .get(`/api/game/reputation-status/${heatFlowCampaignId}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.corpo_heat.level).toBe(4);

    // Step 3: Apply decay
    const decayRes = await request(app)
      .post('/api/game/heat-decay')
      .send({ campaign_id: heatFlowCampaignId });
    expect(decayRes.status).toBe(200);
    expect(decayRes.body.new_level).toBeLessThan(4);
  });
});

// ================================================================
// Input Validation Tests
// ================================================================

describe('Game API - input validation', () => {
  it('rejects invalid UUID format', async () => {
    const res = await request(app)
      .post('/api/game/attack')
      .send({
        campaign_id: 'not-a-uuid',
        attacker_stat: 8,
        attacker_skill: 5,
        weapon_damage: '3d6',
        dv: 13
      });
    expect(res.status).toBe(400);
  });

  it('rejects missing campaign_id', async () => {
    const res = await request(app)
      .post('/api/game/damage')
      .send({ amount: 5 });
    expect(res.status).toBe(400);
  });

  it('returns 404 for nonexistent campaign with valid UUID', async () => {
    const res = await request(app)
      .post('/api/game/damage')
      .send({
        campaign_id: '00000000-0000-4000-8000-000000000000',
        amount: 5
      });
    expect(res.status).toBe(404);
  });

  it('rejects stat out of range (0)', async () => {
    const res = await request(app)
      .post('/api/game/roll')
      .send({ stat: 0, skill: 5, dv: 10 });
    expect(res.status).toBe(400);
  });

  it('rejects stat out of range (11)', async () => {
    const res = await request(app)
      .post('/api/game/roll')
      .send({ stat: 11, skill: 5, dv: 10 });
    expect(res.status).toBe(400);
  });

  it('rejects negative damage amount', async () => {
    const res = await request(app)
      .post('/api/game/damage')
      .send({
        campaign_id: '00000000-0000-4000-8000-000000000000',
        amount: -5
      });
    expect(res.status).toBe(400);
  });

  it('rejects oversized reason string (501 chars)', async () => {
    const res = await request(app)
      .post('/api/game/reputation')
      .send({
        campaign_id: '00000000-0000-4000-8000-000000000000',
        amount: 1,
        reason: 'a'.repeat(501)
      });
    expect(res.status).toBe(400);
  });

  it('rejects invalid faction name with special characters', async () => {
    const res = await request(app)
      .post('/api/game/faction-rep')
      .send({
        campaign_id: '00000000-0000-4000-8000-000000000000',
        faction: '<script>alert("xss")</script>',
        amount: 1,
        reason: 'test'
      });
    expect(res.status).toBe(400);
  });

  it('rejects prototype pollution key as faction name', async () => {
    const res = await request(app)
      .post('/api/game/faction-rep')
      .send({
        campaign_id: '00000000-0000-4000-8000-000000000000',
        faction: '__proto__',
        amount: 1,
        reason: 'test'
      });
    expect(res.status).toBe(400);
  });

  it('rejects invalid weapon_damage format (no dice notation)', async () => {
    const res = await request(app)
      .post('/api/game/attack')
      .send({
        campaign_id: '00000000-0000-4000-8000-000000000000',
        encounter_id: '00000000-0000-4000-8000-000000000001',
        attacker_id: '00000000-0000-4000-8000-000000000002',
        target_id: '00000000-0000-4000-8000-000000000003',
        weapon_skill: 'Handgun',
        weapon_damage: 'fifteen',
        dv: 10
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('weapon_damage must be in format XdY (e.g., "3d6")');
  });

  it('rejects invalid location', async () => {
    const res = await request(app)
      .post('/api/game/attack')
      .send({
        campaign_id: '00000000-0000-4000-8000-000000000000',
        encounter_id: '00000000-0000-4000-8000-000000000001',
        attacker_id: '00000000-0000-4000-8000-000000000002',
        target_id: '00000000-0000-4000-8000-000000000003',
        weapon_skill: 'Handgun',
        weapon_damage: '3d6',
        dv: 10,
        location: 'arm'
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('location must be "head" or "body"');
  });

  it('rejects non-finite amount for reputation', async () => {
    const res = await request(app)
      .post('/api/game/reputation')
      .send({
        campaign_id: '00000000-0000-4000-8000-000000000000',
        amount: Infinity,
        reason: 'test'
      });
    expect(res.status).toBe(400);
  });

  it('rejects invalid campaign_id format for GET combat-status', async () => {
    const res = await request(app)
      .get('/api/game/combat-status/not-a-uuid');
    expect(res.status).toBe(400);
  });

  it('rejects invalid campaign_id format for GET reputation-status', async () => {
    const res = await request(app)
      .get('/api/game/reputation-status/not-a-uuid');
    expect(res.status).toBe(400);
  });

  it('rejects zero heat amount', async () => {
    const res = await request(app)
      .post('/api/game/heat')
      .send({
        campaign_id: '00000000-0000-4000-8000-000000000000',
        amount: 0,
        source: 'test'
      });
    expect(res.status).toBe(400);
  });

  it('rejects empty string for source', async () => {
    const res = await request(app)
      .post('/api/game/heat')
      .send({
        campaign_id: '00000000-0000-4000-8000-000000000000',
        amount: 1,
        source: ''
      });
    expect(res.status).toBe(400);
  });
});

// ================================================================
// Character Endpoint Tests
// ================================================================

describe('Game API - character endpoints', () => {
  let charCampaignId: string;
  let emptyCharCampaignId: string;

  beforeAll(async () => {
    // Campaign with character
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Character Test', tone: 'gritty' });
    charCampaignId = res.body.id;
    await setupCharacter(charCampaignId);

    // Campaign without character (no setupCharacter call)
    const res2 = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Empty Character Test', tone: 'heroic' });
    emptyCharCampaignId = res2.body.id;
    // Ensure world-state dir exists with default state (no character)
    const wsDir = path.join(getDataDir(), 'campaigns', emptyCharCampaignId);
    await fs.mkdir(wsDir, { recursive: true });
    await fs.writeFile(path.join(wsDir, 'world-state.json'), JSON.stringify({
      character: null,
      npcs: [],
      locations: [],
      facts: [],
      reputation: { base: 0, faction_modifiers: {} },
      corpo_heat: { level: 0, decay: 0.1, sources: [] }
    }, null, 2));
  });

  // Test 1: Full character + reputation + corpo_heat
  it('GET /api/game/character/:campaignId - returns full character with reputation and corpo_heat', async () => {
    const res = await request(app)
      .get(`/api/game/character/${charCampaignId}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('character');
    expect(res.body).toHaveProperty('reputation');
    expect(res.body).toHaveProperty('corpo_heat');
    expect(res.body.character).toHaveProperty('name', 'V');
    expect(res.body.character).toHaveProperty('role', 'Solo');
    expect(res.body.character).toHaveProperty('stats');
    expect(res.body.character).toHaveProperty('hp');
    expect(res.body.reputation).toHaveProperty('base');
    expect(res.body.corpo_heat).toHaveProperty('level');
  });

  // Test 2: Null character with consistent response shape
  it('GET /api/game/character/:campaignId - returns null character with reputation/corpo_heat for empty campaign', async () => {
    const res = await request(app)
      .get(`/api/game/character/${emptyCharCampaignId}`);
    expect(res.status).toBe(200);
    expect(res.body.character).toBeNull();
    expect(res.body).toHaveProperty('reputation');
    expect(res.body).toHaveProperty('corpo_heat');
    expect(res.body.reputation).toHaveProperty('base');
    expect(res.body.corpo_heat).toHaveProperty('level');
  });

  // Test 3: Invalid UUID
  it('GET /api/game/character/:campaignId - returns 400 for invalid UUID', async () => {
    const res = await request(app)
      .get('/api/game/character/not-a-uuid');
    expect(res.status).toBe(400);
  });

  // Test 4: Nonexistent campaign with valid UUID
  it('GET /api/game/character/:campaignId - returns 404 for nonexistent campaign', async () => {
    const res = await request(app)
      .get('/api/game/character/00000000-0000-4000-8000-000000000000');
    expect(res.status).toBe(404);
  });

  // Test 5: Character summaries across campaigns
  it('GET /api/game/characters - returns array of character summaries', async () => {
    const res = await request(app)
      .get('/api/game/characters');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    // At least one character should exist (from charCampaignId)
    const match = res.body.find((c: { campaign_id: string }) => c.campaign_id === charCampaignId);
    expect(match).toBeDefined();
    expect(match).toHaveProperty('campaign_name', 'Character Test');
    expect(match).toHaveProperty('campaign_tone', 'gritty');
    expect(match).toHaveProperty('name', 'V');
    expect(match).toHaveProperty('role', 'Solo');
  });

  // Test 6: Empty array when no characters
  it('GET /api/game/characters - excludes campaigns with no character', async () => {
    const res = await request(app)
      .get('/api/game/characters');
    expect(res.status).toBe(200);
    const emptyMatch = res.body.find((c: { campaign_id: string }) => c.campaign_id === emptyCharCampaignId);
    expect(emptyMatch).toBeUndefined();
  });

  // Test 7: Skips campaigns without characters gracefully
  it('GET /api/game/characters - skips campaigns with no character gracefully', async () => {
    // Create a third campaign without any world-state file at all
    const res3 = await request(app)
      .post('/api/campaigns')
      .send({ name: 'No WS Test', tone: 'survival' });
    const noWsCampaignId = res3.body.id;

    const res = await request(app)
      .get('/api/game/characters');
    expect(res.status).toBe(200);
    // Should not include the campaign without world-state
    const match = res.body.find((c: { campaign_id: string }) => c.campaign_id === noWsCampaignId);
    expect(match).toBeUndefined();
  });

  // Test 8: Corrupted world-state file
  it('GET /api/game/character/:campaignId - handles corrupted world-state file', async () => {
    const corruptCampaignRes = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Corrupt WS Test', tone: 'gritty' });
    const corruptId = corruptCampaignRes.body.id;
    const wsDir = path.join(getDataDir(), 'campaigns', corruptId);
    await fs.mkdir(wsDir, { recursive: true });
    await fs.writeFile(path.join(wsDir, 'world-state.json'), '{invalid json!!!');

    const res = await request(app)
      .get(`/api/game/character/${corruptId}`);
    expect(res.status).toBe(500);
  });

  // Test 9: Cache-Control on characters list
  it('GET /api/game/characters - has Cache-Control: no-store header', async () => {
    const res = await request(app)
      .get('/api/game/characters');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  // Test 10: Cache-Control on character detail
  it('GET /api/game/character/:campaignId - has Cache-Control: no-store header', async () => {
    const res = await request(app)
      .get(`/api/game/character/${charCampaignId}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('Game API - an action without its STAT is refused (#650)', () => {
  it('answers 409 with fixed text on all four routes', async () => {
    const created = await request(app).post('/api/campaigns').send({ name: 'No STATs', tone: 'gritty' });
    const id = created.body.id as string;
    const post = (route: string, body: Record<string, unknown> = {}) =>
      request(app).post(`/api/game/${route}`).send({ campaign_id: id, ...body });
    const noTech = { error: 'Your character has no usable TECH STAT for this action' };
    const noBody = { error: 'Your character has no usable BODY STAT for this action' };

    await setupCharacter(id, {
      stats: { REF: 6 }, hp: { current: 20, max: 40 }, stabilized: true,
      critical_injuries: [{ name: INJURY.name, effect: 'e', body_part: 'body', treated: false }],
    });
    const answers = [
      [await post('stabilize', { skill: 'First Aid', skill_level: 4 }), noTech],
      [await post('treat-injury', { injury_name: INJURY.name, body_part: 'body', kind: 'quick_fix', skill: 'Paramedic', skill_level: 4 }), noTech],
      [await post('rest'), noBody],
    ] as const;
    for (const [res, body] of answers) {
      expect(res.status).toBe(409);
      expect(res.body).toEqual(body);
    }

    await setupCharacter(id, { stats: { REF: 6 }, hp: { current: 0, max: 40 } });
    const save = await post('death-save');
    expect(save.status).toBe(409);
    expect(save.body).toEqual(noBody);
  });
});

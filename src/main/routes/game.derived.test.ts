// #470 Phase 3 (plan .omc/02_plans/resolved/issue-470.md): the /roll campaign + stat_name contract (validation order S5),
// /attack weapon_inventory_id refusals, /clear-jam scope and the combat-status additions. Supertest uses the real
// CSPRNG, so these assert terms and refusals, not totals. Catalog rows are invented [EXAMPLE] data (RTG policy).
import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs/promises';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { app, db, gameDataService, combatService, campaignManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { atDv, SYNTHETIC_CORE, SYN_PROGRAM_BOOSTER, SYN_SHIELD, SYN_WEAPON_EXOTIC, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { WEAPON_ERRORS } from '../../shared/combat/combatants.js';

const JUNK_PISTOL = {
  name: '[EXAMPLE] Junk Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 8, cost: 20, skill: 'Handgun',
  availability: 'cheap', quality: 'poor', description: '[EXAMPLE] invented weapon.',
};
/** #475: an exotic melee weapon: a melee class, dice damage, no skill. */
const GLOW_KNIFE = {
  name: '[EXAMPLE] Glow Knife', type: 'exotic', damage: '1d6', melee_class: 'light', counterpart: '[EXAMPLE] Light Blade',
  cost: 60, availability: 'premium', quality: 'average', description: '[EXAMPLE] invented weapon.',
};
const { damage: _damage, skill: _skill, counterpart: _counterpart, ...EXOTIC_BASE } = SYN_WEAPON_EXOTIC;
/** #662: a catalog weapon without damage dice, skill or class. */
const SPARK_GLOVE = { ...EXOTIC_BASE, name: '[EXAMPLE] Spark Glove' };
const STEEL_HELM = {
  name: '[EXAMPLE] Steel Helm', sp: 12, penalty: -4, covers: ['head'], cost: 500, availability: 'expensive',
  description: '[EXAMPLE] invented armor.',
};

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [...SYNTHETIC_CORE.weapons, JUNK_PISTOL, SYN_WEAPON_EXOTIC, GLOW_KNIFE, SPARK_GLOVE],
    armor: [...SYNTHETIC_CORE.armor, STEEL_HELM],
  });
  gameDataService.reloadGameData();
});

afterEach(() => { vi.restoreAllMocks(); });

let n = 0;
function insertRow(characterId: string, category: string, row: { name: string }, extra: Record<string, unknown> = {}, slot: string | null = null): string {
  const id = uuidv4();
  const acquiredAt = new Date(Date.UTC(2026, 0, 1, 0, 0, n++)).toISOString();
  db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data,
    quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, ?, ?, ?, ?, 1, 50, ?, 1, ?)`)
    .run(id, characterId, `${category}:${row.name}`, row.name, category, JSON.stringify({ ...row, ...extra }), acquiredAt, slot);
  return id;
}

const itemData = (id: string): string =>
  (db.getDatabase().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(id) as { item_data: string }).item_data;

async function campaign(linked = true): Promise<{ campaignId: string; characterId: string | null }> {
  const res = await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Derived Route', tone: 'gritty' });
  expect(res.status).toBe(201);
  const campaignId = res.body.id as string;
  const wsDir = path.join(getDataDir(), 'campaigns', campaignId); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture: the id is a server-generated UUID inside the per-file temp DATA_DIR
  await fs.mkdir(wsDir, { recursive: true });
  await fs.writeFile(path.join(wsDir, 'world-state.json'), JSON.stringify({
    character: {
      name: 'V', role: 'Netrunner', role_ability_rank: 6,
      stats: { INT: 6, REF: 8, DEX: 7, TECH: 5, COOL: 6, WILL: 5, LUCK: 4, MOVE: 7, BODY: 7, EMP: 5 },
      hp: { current: 10, max: 40 },
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
      weapons: [], cyberware: [], skills: [{ name: 'Handgun', level: 4, stat: 'REF' }], critical_injuries: [], death_save: 0,
    },
    npcs: [], locations: [], facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }));
  if (!linked) return { campaignId, characterId: null };
  const characterId = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, origin, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
  ).run(characterId, 'V', 'Netrunner', JSON.stringify({ name: 'V', role: 'Netrunner', role_ability_rank: 6 }), campaignId, now, now);
  return { campaignId, characterId };
}

async function fight(campaignId: string): Promise<{ encounterId: string; playerId: string; npcId: string }> {
  const start = await request(app).post('/api/game/encounter').send({ campaign_id: campaignId });
  expect(start.status).toBe(201);
  const encounterId = start.body.encounter.id as string;
  const playerId = (start.body.encounter.combatants as Array<{ id: string; kind: string }>).find(c => c.kind === 'player')!.id;
  const npc = await request(app).post(`/api/game/encounter/${campaignId}/combatants`)
    .send({ name: '[EXAMPLE] Ganger', hp_max: 30, stats: { REF: 5, DEX: 5 } });
  expect(npc.status).toBe(201);
  return { encounterId, playerId, npcId: npc.body.combatant.id as string };
}

describe('POST /api/game/roll with a campaign (#470)', () => {
  it('stat_name without campaign_id is 400 before any read', async () => {
    const roll = vi.spyOn(combatService, 'characterRoll');
    const get = vi.spyOn(campaignManager, 'get');
    const res = await request(app).post('/api/game/roll').send({ stat_name: 'REF', skill: 3, dv: 10 });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'stat_name requires campaign_id' });
    expect(roll).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('an unknown stat_name is 400; an unknown campaign 404', async () => {
    const bad = await request(app).post('/api/game/roll').send({ campaign_id: uuidv4(), stat_name: 'LUCKY', skill: 3, dv: 10 });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/^stat_name must be one of/);
    const missing = await request(app).post('/api/game/roll').send({ campaign_id: uuidv4(), stat_name: 'REF', skill: 3, dv: 10 });
    expect(missing.status).toBe(404);
  });

  it('stat_name: the server STAT after armor, the wound term, the client stat ignored', async () => {
    const { campaignId, characterId } = await campaign();
    insertRow(characterId!, 'armor', STEEL_HELM, {}, 'head');
    const res = await request(app).post('/api/game/roll').send({ campaign_id: campaignId, stat_name: 'REF', stat: 10, skill: 3, dv: 10 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ stat_name: 'REF', base_stat: 8, stat: 4, armor_penalty: -4, skill: 3, modifier: -2 });
    expect(res.body.applied_modifiers).toEqual([{ source: 'wound', label: 'Seriously Wounded', value: -2 }]);
  });

  it('#471: no DV -> 200 with the wound term and no success', async () => {
    const { campaignId } = await campaign();
    const res = await request(app).post('/api/game/roll').send({ campaign_id: campaignId, stat_name: 'REF', skill: 4 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ stat_name: 'REF', stat: 8, skill: 4, modifier: -2 });
    expect(res.body.applied_modifiers).toEqual([{ source: 'wound', label: 'Seriously Wounded', value: -2 }]);
    expect(Object.hasOwn(res.body, 'success')).toBe(false);
  });

  it('campaign_id without stat_name is 400 before any read (a client stat never gets the wound term); no campaign: unchanged', async () => {
    const { campaignId } = await campaign(false);
    const roll = vi.spyOn(combatService, 'characterRoll');
    const get = vi.spyOn(campaignManager, 'get');
    for (const body of [{ campaign_id: campaignId, stat: 6, skill: 3, dv: 10 }, { campaign_id: campaignId, skill: 3, dv: 10 }]) {
      const res = await request(app).post('/api/game/roll').send(body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'stat_name is required with campaign_id' });
    }
    expect(roll).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    const free = await request(app).post('/api/game/roll').send({ stat: 6, skill: 3, dv: 10 });
    expect(free.status).toBe(200);
    expect(free.body).toMatchObject({ stat: 6, modifier: 0, applied_modifiers: [] });
  });
});

describe('POST /api/game/roll role_ability (#652)', () => {
  const PROGRAM = { source: 'program', label: '[EXAMPLE] Booster', value: 2 };

  it.each([[true], [false]])('a campaign role roll needs no stat_name, takes the wound term, and the rank is the character\'s (row: %s), never the one sent (#504)', async (linked) => {
    const { campaignId } = await campaign(linked);
    const res = await request(app).post('/api/game/roll')
      .send({ campaign_id: campaignId, role_ability: true, skill: 10 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ stat: 0, skill: 6, modifier: -2 });
    expect(res.body.applied_modifiers).toEqual([{ source: 'wound', label: 'Seriously Wounded', value: -2 }]);
  });

  it('without a campaign it is a free roll with STAT 0 and no wound term', async () => {
    const res = await request(app).post('/api/game/roll').send({ role_ability: true, skill: 6 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ stat: 0, skill: 6, applied_modifiers: [] });
  });

  it('bad bodies are 400 with fixed text and reach no service', async () => {
    const roll = vi.spyOn(combatService, 'characterRoll');
    const campaign_id = uuidv4();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ role_ability: false, skill: 6 }, 'role_ability must be true'],
      [{ role_ability: 'interface', skill: 6 }, 'role_ability must be true'],
      [{ role_ability: null, skill: 6 }, 'role_ability must be true'],
      [{ role_ability: true, campaign_id, stat: 6, skill: 6 }, 'role_ability takes no STAT'],
      [{ role_ability: true, campaign_id, stat_name: 'INT', skill: 6 }, 'role_ability takes no STAT'],
      [{ role_ability: true, skill: 11 }, 'skill must be an integer between 0 and 10'],
      [{ role_ability: true, campaign_id, interface_ability: 'zap', role: 'Media' }, 'interface_ability is a Netrunner\'s'],
      [{ role_ability: true, campaign_id, skill: 6, modifiers: [{ source: 'wound', label: 'x', value: 1 }] }, 'Invalid modifiers'],
      [{ role_ability: true, campaign_id, skill: 6, modifiers: [PROGRAM] }, 'Invalid modifiers'],
      [{ campaign_id, stat_name: 'REF', skill: 6, modifiers: [PROGRAM] }, 'Invalid modifiers'],
    ];
    for (const [body, error] of cases) {
      const res = await request(app).post('/api/game/roll').send(body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error });
    }
    expect(roll).not.toHaveBeenCalled();
  });
});

describe('POST /api/game/attack with an inventory weapon (#470)', () => {
  it('refusals: missing id, unarmed with an id, a foreign row, a server-derived modifier source', async () => {
    const { campaignId, characterId } = await campaign();
    const { encounterId, playerId, npcId } = await fight(campaignId);
    const pistol = insertRow(characterId!, 'weapons', JUNK_PISTOL);
    const base = { campaign_id: campaignId, encounter_id: encounterId, attacker_id: playerId, target_id: npcId, distance: atDv(15), weapon_type: 'Pistol' };

    const missing = await request(app).post('/api/game/attack').send({ ...base, weapon_damage: '2d6', weapon_skill: 'Handgun' });
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ error: WEAPON_ERRORS.REQUIRED });

    const brawl = await request(app).post('/api/game/attack')
      .send({ ...base, attack_kind: 'brawling', in_reach: true, weapon_inventory_id: pistol });
    expect(brawl.status).toBe(400);
    expect(brawl.body).toEqual({ error: WEAPON_ERRORS.UNARMED });

    const other = await campaign();
    const foreign = insertRow(other.characterId!, 'weapons', JUNK_PISTOL);
    const notMine = await request(app).post('/api/game/attack').send({ ...base, weapon_inventory_id: foreign });
    expect(notMine.status).toBe(404);
    expect(notMine.body).toEqual({ error: 'Inventory item not found' });

    for (const source of ['quality', 'program']) {
      const refused = await request(app).post('/api/game/attack')
        .send({ ...base, weapon_inventory_id: pistol, modifiers: [{ source, label: '[EXAMPLE] Bonus', value: 1 }] });
      expect(refused.status).toBe(400);
      expect(refused.body).toEqual({ error: 'Invalid modifiers' });
    }

    const melee = await request(app).post('/api/game/attack').send({ ...base, weapon_inventory_id: pistol, attack_kind: 'melee', in_reach: true });
    expect(melee.status).toBe(400);
    expect(melee.body).toEqual({ error: WEAPON_ERRORS.MISMATCH });
  });

  it('#662: a catalog weapon without damage cannot attack, with or without a client damage; Brawling still works', async () => {
    const { campaignId, characterId } = await campaign();
    const { encounterId, playerId, npcId } = await fight(campaignId);
    const glove = insertRow(characterId!, 'weapons', SPARK_GLOVE, { damage: '6d6' });
    const base = { campaign_id: campaignId, encounter_id: encounterId, attacker_id: playerId, target_id: npcId };
    const before = itemData(glove);
    const npcRow = () => db.getDatabase().prepare('SELECT * FROM encounter_combatants WHERE id = ?').get(npcId);
    const npcBefore = npcRow();
    for (const body of [
      { attack_kind: 'melee', in_reach: true }, { attack_kind: 'melee', in_reach: true, weapon_damage: '6d6' },
      { attack_kind: 'ranged', weapon_skill: 'Handgun', distance: atDv(15), weapon_type: 'Pistol' },
      { attack_kind: 'ranged', weapon_skill: 'Handgun', distance: atDv(15), weapon_type: 'Pistol', weapon_damage: '6d6' },
    ]) {
      const res = await request(app).post('/api/game/attack').send({ ...base, ...body, weapon_inventory_id: glove });
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: WEAPON_ERRORS.NO_DAMAGE });
    }
    expect(npcRow()).toEqual(npcBefore);
    expect(itemData(glove)).toBe(before);

    const status = await request(app).get(`/api/game/combat-status/${campaignId}`);
    const row = (status.body.weapons as Array<Record<string, unknown>>).find(w => w.inventory_id === glove)!;
    expect(row.damage_missing).toBe(true);
    expect(row).not.toHaveProperty('damage');

    const brawl = await request(app).post('/api/game/attack').send({ ...base, attack_kind: 'brawling', in_reach: true });
    expect(brawl.status).toBe(200);
  });

  it('#662: a weapon that is not in the catalog keeps the free damage entry', async () => {
    const { campaignId, characterId } = await campaign();
    const { encounterId, playerId, npcId } = await fight(campaignId);
    const heirloom = insertRow(characterId!, 'weapons', { name: '[EXAMPLE] Heirloom' });
    const res = await request(app).post('/api/game/attack').send({
      campaign_id: campaignId, encounter_id: encounterId, attacker_id: playerId, target_id: npcId,
      attack_kind: 'ranged', weapon_skill: 'Handgun', distance: atDv(15), weapon_type: 'Pistol', weapon_damage: '3d6', weapon_inventory_id: heirloom,
    });
    expect(res.status).toBe(200);
    const status = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect((status.body.weapons as Array<Record<string, unknown>>)[0]).not.toHaveProperty('damage_missing');
  });

  it('the row decides: damage/skill omitted, body weapon_quality ignored, wound term applied', async () => {
    const { campaignId, characterId } = await campaign();
    const { encounterId, playerId, npcId } = await fight(campaignId);
    const pistol = insertRow(characterId!, 'weapons', JUNK_PISTOL);
    const res = await request(app).post('/api/game/attack').send({
      campaign_id: campaignId, encounter_id: encounterId, attacker_id: playerId, target_id: npcId, distance: atDv(15), weapon_type: 'Pistol',
      weapon_inventory_id: pistol, weapon_quality: 'excellent',
    });
    expect(res.status).toBe(200);
    expect(res.body.attack.applied_modifiers).toEqual([{ source: 'wound', label: 'Seriously Wounded', value: -2 }]);
    expect(res.body.attack).toMatchObject({ stat: 8, skill: 4, armor_penalty: 0 });
  });
});

describe('POST /api/game/attack with a resolved exotic (#475)', () => {
  it('a catalog exotic with counterpart damage/skill attacks with only weapon_inventory_id; melee is refused', async () => {
    const { campaignId, characterId } = await campaign();
    const { encounterId, playerId, npcId } = await fight(campaignId);
    const glow = insertRow(characterId!, 'weapons', { name: SYN_WEAPON_EXOTIC.name });
    const base = { campaign_id: campaignId, encounter_id: encounterId, attacker_id: playerId, target_id: npcId, distance: atDv(15), weapon_inventory_id: glow };

    const ok = await request(app).post('/api/game/attack').send(base);
    expect(ok.status).toBe(200);
    expect(ok.body.attack).toMatchObject({ stat: 8, skill: 4 }); // REF and the character's Handgun level
    // the row's 2d6/Handgun decide: the same values pass, another damage or skill is a mismatch
    expect((await request(app).post('/api/game/attack').send({ ...base, weapon_damage: '2d6', weapon_skill: 'Handgun' })).status).toBe(200);
    const otherDamage = await request(app).post('/api/game/attack').send({ ...base, weapon_damage: '3d6' });
    expect(otherDamage.status).toBe(400);
    expect(otherDamage.body).toEqual({ error: WEAPON_ERRORS.MISMATCH });
    const otherSkill = await request(app).post('/api/game/attack').send({ ...base, weapon_skill: 'Archery' });
    expect(otherSkill.body).toEqual({ error: WEAPON_ERRORS.MISMATCH });

    const melee = await request(app).post('/api/game/attack').send({ ...base, attack_kind: 'melee', in_reach: true });
    expect(melee.status).toBe(400);
    expect(melee.body).toEqual({ error: 'Weapon does not match the attack' });
  });

  it('a melee exotic (melee_class, no skill) attacks in melee; its ranged attack is refused', async () => {
    const { campaignId, characterId } = await campaign();
    const { encounterId, playerId, npcId } = await fight(campaignId);
    const knife = insertRow(characterId!, 'weapons', { name: GLOW_KNIFE.name });
    const base = { campaign_id: campaignId, encounter_id: encounterId, attacker_id: playerId, target_id: npcId, weapon_inventory_id: knife };

    const melee = await request(app).post('/api/game/attack').send({ ...base, attack_kind: 'melee', in_reach: true });
    expect(melee.status).toBe(200);
    expect(melee.body.attack).toMatchObject({ stat: 7 }); // DEX
    const ranged = await request(app).post('/api/game/attack').send({ ...base, attack_kind: 'ranged', distance: atDv(15), weapon_type: 'Pistol' });
    expect(ranged.status).toBe(400);
    expect(ranged.body).toEqual({ error: WEAPON_ERRORS.MISMATCH });
  });
});

describe('POST /api/game/clear-jam (#470)', () => {
  it('clears own weapon jams only; a foreign campaign row, armor and shields are 404 and unchanged', async () => {
    const { campaignId, characterId } = await campaign();
    const pistol = insertRow(characterId!, 'weapons', JUNK_PISTOL, { jammed: true, note: 'x' });
    const res = await request(app).post('/api/game/clear-jam').send({ campaign_id: campaignId, inventory_id: pistol });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ inventory_id: pistol, name: JUNK_PISTOL.name, was_jammed: true });
    expect(JSON.parse(itemData(pistol))).toEqual({ ...JUNK_PISTOL, note: 'x' });

    const other = await campaign();
    const foreign = insertRow(other.characterId!, 'weapons', JUNK_PISTOL, { jammed: true });
    const before = itemData(foreign);
    const notMine = await request(app).post('/api/game/clear-jam').send({ campaign_id: campaignId, inventory_id: foreign });
    expect(notMine.status).toBe(404);
    expect(itemData(foreign)).toBe(before);

    const helm = insertRow(characterId!, 'armor', STEEL_HELM, { current_sp: 3, jammed: true }, 'head');
    const shield = insertRow(characterId!, 'armor', SYN_SHIELD, { current_hp: 2, jammed: true }, 'shield');
    for (const id of [helm, shield]) {
      const was = itemData(id);
      const r = await request(app).post('/api/game/clear-jam').send({ campaign_id: campaignId, inventory_id: id });
      expect(r.status).toBe(404);
      expect(itemData(id)).toBe(was);
    }

    const bad = await request(app).post('/api/game/clear-jam').send({ campaign_id: campaignId, inventory_id: 'nope' });
    expect(bad.status).toBe(400);
  });
});

describe('GET /api/game/combat-status (#470)', () => {
  it('adds armor_penalty, wound, effective_stats and weapons', async () => {
    const { campaignId, characterId } = await campaign();
    insertRow(characterId!, 'armor', STEEL_HELM, {}, 'head');
    const pistol = insertRow(characterId!, 'weapons', JUNK_PISTOL, { jammed: true });
    const res = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      armor_penalty: -4, wound_state: 'serious', wound_penalty: -2,
      effective_stats: { REF: 4, DEX: 3, MOVE: 3, EMP: 5 },
    });
    expect(res.body.weapons).toEqual([{
      inventory_id: pistol, name: JUNK_PISTOL.name, damage: '2d6', skill: 'Handgun', kind: 'ranged',
      quality: 'poor', jammed: true, equipped: true, quantity: 1, rof: 2, range_names: [JUNK_PISTOL.name], untracked: true, // no ammo_type in the row
    }]);
  });
});

describe('POST /api/game/roll with interface_ability (#564)', () => {
  const programs = (status: string) => [1, 2].map((i) => ({ id: `p${i}`, name: SYN_PROGRAM_BOOSTER.name, type: 'booster', active: false, status }));
  async function running(active: boolean, status = 'rezzed'): Promise<string> {
    const { campaignId } = await campaign(false);
    const file = path.join(getDataDir(), 'campaigns', campaignId, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture: the id is a server-generated UUID inside the per-file temp DATA_DIR
    const ws = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
    await fs.writeFile(file, JSON.stringify({ ...ws, netrun_state: { active, programs: programs(status) } }));
    return campaignId;
  }
  const roll = (body: Record<string, unknown>) => request(app).post('/api/game/roll').send({ role_ability: true, skill: 4, ...body });
  const WOUND = { source: 'wound', label: 'Seriously Wounded', value: -2 };

  it('adds the Rezzed Boosters of the run to that ability only, beside the wound term', async () => {
    const campaign_id = await running(true);
    const res = await roll({ campaign_id, interface_ability: 'pathfinder' });
    expect(res.status).toBe(200);
    expect(res.body.applied_modifiers).toEqual([WOUND, { source: 'program', label: `${SYN_PROGRAM_BOOSTER.name} x2`, value: 6 }]);
    expect((await roll({ campaign_id, interface_ability: 'cloak' })).body.applied_modifiers).toEqual([WOUND]);
    expect((await roll({ campaign_id })).body.applied_modifiers).toEqual([WOUND]);
  });

  it('no running program or no active run adds nothing', async () => {
    for (const campaign_id of [await running(true, 'ready'), await running(false)]) {
      expect((await roll({ campaign_id, interface_ability: 'pathfinder' })).body.applied_modifiers).toEqual([WOUND]);
    }
  });

  it('refuses an unknown ability, a missing campaign, a STAT roll and a client program term', async () => {
    const campaign_id = await running(true);
    for (const body of [
      { campaign_id, interface_ability: 'speed' }, { campaign_id, interface_ability: ['zap'] }, { interface_ability: 'zap' },
      { campaign_id, interface_ability: 'zap', modifiers: [{ source: 'program', label: 'x', value: 5 }] },
    ]) expect((await roll(body)).status).toBe(400);
    const stat = await request(app).post('/api/game/roll').send({ campaign_id, stat_name: 'REF', skill: 4, interface_ability: 'zap' });
    expect(stat.status).toBe(400);
  });
});

describe('POST /api/game/roll opposed (#493)', () => {
  const against = { opponent: '[EXAMPLE] Doorman', skill: 'Human Perception', stat: 'EMP', stat_value: 5, skill_value: 4 };
  const post = (body: Record<string, unknown>) => request(app).post('/api/game/roll').send({ stat_name: 'COOL', skill: 3, ...body });

  it('answers both rolls and who won', async () => {
    const { campaignId } = await campaign();
    const res = await post({ campaign_id: campaignId, opposed: { ...against, side: 'defender' } });
    expect(res.status).toBe(200);
    const { side, opponent } = res.body.opposed;
    expect(side).toBe('defender');
    expect(opponent).toMatchObject({ name: '[EXAMPLE] Doorman', stat: 5, skill: 4, d10Roll: expect.any(Number) });
    expect(res.body.success).toBe(res.body.total >= opponent.total);
  });

  it('refuses values out of range, a dv beside it, no campaign and a NET ability, with fixed texts', async () => {
    const { campaignId } = await campaign();
    const cases: [Record<string, unknown>, string][] = [
      [{ campaign_id: campaignId, opposed: { ...against, stat_value: 21 } }, 'Invalid opposed roll'],
      [{ campaign_id: campaignId, opposed: { ...against, skill_value: 11 } }, 'Invalid opposed roll'],
      [{ campaign_id: campaignId, opposed: null }, 'Invalid opposed roll'],
      [{ campaign_id: campaignId, dv: 13, opposed: against }, 'An opposed roll takes no dv'],
      [{ stat_name: undefined, stat: 5, opposed: against }, 'An opposed roll needs campaign_id'],
      [{ campaign_id: campaignId, stat_name: undefined, role_ability: true, interface_ability: 'backdoor', opposed: against }, 'An opposed roll takes no interface_ability'],
    ];
    for (const [body, error] of cases) {
      const res = await post(body);
      expect([res.status, res.body.error]).toEqual([400, error]);
    }
  });
});

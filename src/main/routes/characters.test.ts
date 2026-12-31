import { PATRON_HOLDS } from '../../shared/data/patron.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYNTHETIC_CORE, SYN_KIT_CHOICES, SYN_KIT_LOSS, SYN_ROLE_TEMPLATES, SYN_CYBER_FOUNDATION, SYN_PROGRAM_CYBERDECK, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { CHARACTER_STATS } from '../../shared/data/catalogGuards.js';
import { BASIC_SKILLS } from '../../shared/data/creationRules.js';
import { LEGAL_ORIGIN, legalBuild, legalStats, legalSkills } from '../../shared/data/__fixtures__/legalCharacter.js';

process.env.NODE_ENV = 'test';

const validCharacter = {
  name: 'V',
  role: 'Solo',
  ...legalBuild({ BODY: 7, EMP: 5 }),
  cyberware: [],
  gear: [],
  weapons: [],
};

describe('Character Library API - CRUD', () => {
  let characterId: string;

  it('POST /api/characters - creates a character', async () => {
    const res = await request(app)
      .post('/api/characters')
      .send({ data: validCharacter });

    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.name).toBe('V');
    expect(res.body.role).toBe('Solo');
    expect(res.body.data.name).toBe('V');
    expect(res.body.created_at).toBeTruthy();
    expect(res.body.updated_at).toBeTruthy();
    characterId = res.body.id;
  });

  it('POST /api/characters - rejects missing data', async () => {
    const res = await request(app)
      .post('/api/characters')
      .send({});

    expect(res.status).toBe(400);
  });

  it('POST /api/characters - rejects invalid role', async () => {
    const res = await request(app)
      .post('/api/characters')
      .send({ data: { name: 'Bad', role: 'InvalidRole' } });

    expect(res.status).toBe(400);
  });

  it('GET /api/characters - lists characters', async () => {
    const res = await request(app).get('/api/characters');

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
  });

  it('GET /api/characters/:id - gets single character', async () => {
    const res = await request(app).get(`/api/characters/${characterId}`);

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('V');
    expect(res.body.data).toBeTruthy();
  });

  it('GET /api/characters/:id - rejects invalid UUID', async () => {
    const res = await request(app).get('/api/characters/not-a-uuid');

    expect(res.status).toBe(400);
  });

  it('GET /api/characters/:id - returns 404 for nonexistent UUID', async () => {
    const res = await request(app).get('/api/characters/00000000-0000-4000-8000-000000000000');

    expect(res.status).toBe(404);
  });

  it('PUT /api/characters/:id - updates character', async () => {
    const updated = { ...validCharacter, name: 'Johnny', role: 'Rockerboy' as const };
    const res = await request(app)
      .put(`/api/characters/${characterId}`)
      .send({ data: updated });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Johnny');
    expect(res.body.role).toBe('Rockerboy');
  });

  it('PUT /api/characters/:id - rejects invalid data', async () => {
    const res = await request(app)
      .put(`/api/characters/${characterId}`)
      .send({ data: { name: '', role: 'Solo' } });

    expect(res.status).toBe(400);
  });

  it('DELETE /api/characters/:id - deletes character', async () => {
    const res = await request(app).delete(`/api/characters/${characterId}`);

    expect(res.status).toBe(204);
  });

  it('DELETE /api/characters/:id - returns 404 for nonexistent UUID', async () => {
    const res = await request(app).delete('/api/characters/00000000-0000-4000-8000-000000000000');

    expect(res.status).toBe(404);
  });

  it('GET /api/characters/:id - returns 404 after delete', async () => {
    const res = await request(app).get(`/api/characters/${characterId}`);

    expect(res.status).toBe(404);
  });
});

// #259 2b-8 / 2b-15: library schema accepts the PDF combat fields
describe('Character Library API - combat fields (#259)', () => {
  const create = (data: Record<string, unknown>) =>
    request(app).post('/api/characters').send({ data: { ...validCharacter, ...data } });

  it('takes the Death Save from BODY, whatever the client sends (#487)', async () => {
    const res = await create({ name: 'DS14', death_save: 14 });
    expect(res.status).toBe(201);
    expect(res.body.data.death_save).toBe(res.body.data.stats.BODY);
    expect((await create({ name: 'DS21', death_save: 21 })).status).toBe(400);
  });

  it('accepts death_save_penalty 0-50 integers, rejects 51 and 1.5', async () => {
    expect((await create({ name: 'Pen50', death_save_penalty: 50 })).status).toBe(201);
    expect((await create({ name: 'Pen51', death_save_penalty: 51 })).status).toBe(400);
    expect((await create({ name: 'PenFrac', death_save_penalty: 1.5 })).status).toBe(400);
  });

  it('accepts an injury with quick_fixed and the table fields', async () => {
    const res = await create({
      name: 'Quick Fixed',
      critical_injuries: [{
        name: 'Collapsed Lung', effect: 'e', body_part: 'body', treated: false, quick_fixed: true,
        roll: 4, death_save_penalty: 1, quick_fix: 'Paramedic DV15', treatment: 'Surgery DV15',
      }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.critical_injuries[0].quick_fixed).toBe(true);
  });

  it('rejects an unknown injury key', async () => {
    const res = await create({
      name: 'Bad Injury',
      critical_injuries: [{ name: 'X', effect: 'e', body_part: 'body', treated: false, treatment_dv: 13 }],
    });
    expect(res.status).toBe(400);
  });

  it('rejects injury roll 13 and injury penalty 11', async () => {
    const base = { name: 'X', effect: 'e', body_part: 'body', treated: false };
    expect((await create({ name: 'Roll13', critical_injuries: [{ ...base, roll: 13 }] })).status).toBe(400);
    expect((await create({ name: 'Pen11', critical_injuries: [{ ...base, death_save_penalty: 11 }] })).status).toBe(400);
  });

  it('accepts stabilized: true, rejects stabilized: "yes"', async () => {
    expect((await create({ name: 'Stab', stabilized: true })).status).toBe(201);
    expect((await create({ name: 'StabBad', stabilized: 'yes' })).status).toBe(400);
  });

  it('a saved character may go past the creation limits (IP advancement): PUT and read back unchanged', async () => {
    const created = await create({ name: 'Veteran' });
    expect(created.status).toBe(201);
    const advanced = { skills: [{ name: 'Handgun', level: 8, stat: 'REF' }], role_ability_rank: 5 };
    const put = await request(app).put(`/api/characters/${created.body.id}`).send({ data: { ...created.body.data, ...advanced } });
    expect(put.status).toBe(200);
    const read = await request(app).get(`/api/characters/${created.body.id}`);
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject(advanced);
  });
});

// #270 (plan .omc/02_plans/resolved/issue-270.md Phase 2, security): client-created cyberware item_data can never carry
// armor SP fields (`cyberwareItemSchema` additionalProperties: false), so cyberware SP comes only from server data.
describe('Character Library API - cyberware schema pin (#270)', () => {
  const ware = { name: 'Example Skin Mesh', type: 'internal', humanity_cost: 2, active: true };

  it('accepts a cyberware item with only the schema fields', async () => {
    const res = await request(app).post('/api/characters').send({ data: { ...validCharacter, cyberware: [ware] } });
    expect(res.status).toBe(201);
  });

  for (const extra of [{ sp: 50 }, { description: '[EXAMPLE] armor SP40' }, { current_sp: 40 }]) {
    it(`rejects a cyberware item carrying ${Object.keys(extra)[0]} -> 400`, async () => {
      const res = await request(app).post('/api/characters').send({ data: { ...validCharacter, cyberware: [{ ...ware, ...extra }] } });
      expect(res.status).toBe(400);
    });
  }
});

// #473 (S1, S6): creation money is server-priced. Synthetic catalog in this file's DATA_DIR for this block only.
describe('Character Library API - server-priced creation (#473)', () => {
  const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
  const BRICK = { name: '[EXAMPLE] Gold Brick', category: 'Tools', cost: 2600, availability: 'luxury', description: 'Invented.' };
  const COAT = { name: '[EXAMPLE] Gold Coat', category: 'Jacket', style: '[EXAMPLE] Gilt', cost: 820, availability: 'luxury' };
  const tableCount = (t: string) => (db.getDatabase().prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  const tables = ['characters', 'character_money', 'character_inventory', 'character_transactions'];

  beforeAll(() => {
    writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
      gear: [...SYNTHETIC_CORE.gear, BRICK],
      fashion: [...SYNTHETIC_CORE.fashion, COAT],
    });
    gameDataService.reloadGameData();
  });

  afterAll(() => {
    fs.rmSync(coreFile, { force: true });
    gameDataService.reloadGameData();
  });

  it('S1: gear totalling 2600 -> 400 Creation budget exceeded, nothing written', async () => {
    const before = tables.map(tableCount);
    const res = await request(app).post('/api/characters')
      .send({ data: { ...validCharacter, name: 'Overspender', gear: [{ name: BRICK.name, cost: 0, category: 'Tools' }] } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Creation budget exceeded');
    expect(tables.map(tableCount)).toEqual(before);
  });

  it('#481: fashion totalling 820 takes 20 from the equipment money; five such coats -> 400, nothing written', async () => {
    const coats = (n: number) => Array.from({ length: n }, () => ({ name: COAT.name, cost: 0 }));
    const ok = await request(app).post('/api/characters')
      .send({ data: { ...validCharacter, name: 'Well Dressed', fashion: coats(1) } });
    expect(ok.status).toBe(201);
    expect(ok.body.data.money).toBe(2530);
    const before = tables.map(tableCount);
    const res = await request(app).post('/api/characters')
      .send({ data: { ...validCharacter, name: 'Overdresser', fashion: coats(5) } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Creation budget exceeded');
    expect(tables.map(tableCount)).toEqual(before);
  });

  it('S6: PUT with money 100000000 keeps the stored money (2380)', async () => {
    const created = await request(app).post('/api/characters').send({
      data: {
        ...validCharacter, name: 'Saver', money: 100000000,
        gear: [{ name: 'Fold Ladder', cost: 0, category: 'Tools' }, { name: 'Glimmerscan', cost: 0, category: 'Program' }],
        fashion: [{ name: 'Plain Weave Top', cost: 0 }],
      },
    });
    expect(created.status).toBe(201);
    expect(created.body.data.money).toBe(2380);
    const put = await request(app).put(`/api/characters/${created.body.id}`)
      .send({ data: { ...created.body.data, money: 100000000 } });
    expect(put.status).toBe(200);
    expect(put.body.data.money).toBe(2380);
    const read = await request(app).get(`/api/characters/${created.body.id}`);
    expect(read.body.data.money).toBe(2380);
  });

  it('#658: PUT cannot add or remove purchases; the assigned campaign gets the original ones', async () => {
    const DECK = { name: SYN_PROGRAM_CYBERDECK.name, cost: 0, category: 'Program' };
    const LADDER = { name: 'Fold Ladder', cost: 0, category: 'Tools' };
    const created = await request(app).post('/api/characters').send({ data: { ...validCharacter, name: 'Editor', gear: [LADDER] } });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const items = (charId: string) => db.getDatabase()
      .prepare('SELECT item_key, quantity FROM character_inventory WHERE character_id = ? ORDER BY item_key').all(charId);
    const before = items(id);
    expect(before).toEqual([{ item_key: 'gear:Fold Ladder', quantity: 1 }]);

    const put = await request(app).put(`/api/characters/${id}`).send({ data: { ...created.body.data, name: 'Edited', gear: [DECK] } });
    expect(put.status).toBe(200);
    const read = await request(app).get(`/api/characters/${id}`);
    expect(read.body.data).toMatchObject({ name: 'Edited', gear: [LADDER] });
    expect(items(id)).toEqual(before);

    const campaign = await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Edit Run', tone: 'gritty' });
    const campaignId = campaign.body.id as string;
    expect((await request(app).post(`/api/characters/${id}/assign/${campaignId}`)).status).toBeLessThan(300);
    const state = JSON.parse(fs.readFileSync(path.join(getDataDir(), 'campaigns', campaignId, 'world-state.json'), 'utf8'));
    expect(state.character.gear).toEqual([LADDER]);
    const clone = db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string };
    expect(items(clone.id)).toEqual(before);
  });

  it.each([
    ['quantity 11', { quantity: 11 }],
    ['quantity 0', { quantity: 0 }],
    ['quantity 2.5', { quantity: 2.5 }],
    ['ammo_type laser', { ammo_type: 'laser' }],
    ['an extra key', { cost_unit: 'per_unit' }],
  ])('#474 Ajv: a gear entry with %s -> 400, nothing written', async (_label, extra) => {
    const before = tables.map(tableCount);
    const res = await request(app).post('/api/characters').send({
      data: {
        ...validCharacter, name: 'Ammo Hoarder',
        gear: [{ name: 'Practice Rounds', cost: 0, category: 'Ammunition', ammo_type: 'rifle', quantity: 3, ...extra }],
      },
    });
    expect(res.status).toBe(400);
    expect(tables.map(tableCount)).toEqual(before);
  });

  it('#474: a typed ammunition entry seeds one row of 3 purchases at the catalog price', async () => {
    const res = await request(app).post('/api/characters').send({
      data: { ...validCharacter, name: 'Ammo Buyer', gear: [{ name: 'Practice Rounds', cost: 0, category: 'Ammunition', ammo_type: 'rifle', quantity: 3 }] },
    });
    expect(res.status).toBe(201);
    expect(res.body.data.money).toBe(2550 - 30);
    const row = db.getDatabase()
      .prepare("SELECT quantity, purchase_price, item_category FROM character_inventory WHERE item_key = 'ammunition:Practice Rounds'")
      .get() as { quantity: number; purchase_price: number; item_category: string } | undefined;
    expect(row).toEqual({ quantity: 3, purchase_price: 10, item_category: 'ammunition' });
  });

  it('#597: a new character buys rounds by calibre; a stored one with plain bullets still saves', async () => {
    const gear = [{ name: 'Practice Rounds', cost: 0, category: 'Ammunition', ammo_type: 'bullet', quantity: 1 }];
    const data = { ...validCharacter, name: 'Old Hand' };
    const refused = await request(app).post('/api/characters').send({ data: { ...data, gear } });
    expect([refused.status, refused.body.error]).toEqual([400, 'Invalid ammunition type']);
    const { id } = (await request(app).post('/api/characters').send({ data })).body as { id: string };
    expect((await request(app).put(`/api/characters/${id}`).send({ data: { ...data, gear } })).status).toBe(200);
  });
});

// #480 (Core PDF p.43, p.79, p.91): a new character must fit the creation limits. Synthetic (x2) skill row.
describe('Character Library API - rank of character (#482)', () => {
  const hero = { ...validCharacter, name: 'Big Name', stats: legalStats({}, 'major_hero'), stat_rank: 'major_hero' };
  const post = (data: object) => request(app).post('/api/characters').send({ data });

  it('stores the rank and checks the STAT total against it', async () => {
    const res = await post(hero);
    expect(res.status).toBe(201);
    expect(res.body.data.stat_rank).toBe('major_hero');
    for (const bad of [{ ...hero, stat_rank: undefined }, { ...hero, stat_rank: 'minor_hero' }]) {
      const refused = await post(bad);
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe('Character breaks the creation rules');
    }
    const unknown = await post({ ...hero, stat_rank: 'legend' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toContain('/stat_rank');
  });

  it('a sheet save neither changes, drops nor adds the rank', async () => {
    const saved = async (data: object, change: object) => {
      const { id } = (await post(data)).body as { id: string };
      const res = await request(app).put(`/api/characters/${id}`).send({ data: { ...data, ...change } });
      expect(res.status).toBe(200);
      return res.body.data.stat_rank as unknown;
    };
    expect(await saved(hero, { stat_rank: 'starting' })).toBe('major_hero');
    expect(await saved(hero, { stat_rank: undefined })).toBe('major_hero');
    expect(await saved({ ...validCharacter, name: 'Plain' }, { stat_rank: 'major_hero' })).toBeUndefined();
  });
});

// #484, #485 (Core PDF p.74, p.78, p.87-89): STATs and skills come from the role's templates in the server's catalog. Invented numbers.
describe('Character Library API - creation method (#484, #485)', () => {
  const dir = path.join(getDataDir(), 'expansions');
  const statRow = (value: number) => Object.fromEntries(CHARACTER_STATS.map((s) => [s, value]));
  const TEMPLATE = { name: 'Solo STAT template', role: 'Solo', kind: 'stats', rows: Array.from({ length: 10 }, (_, n) => statRow(3 + (n % 3))) };
  // 13 x 4 + 6 x 5 + 4 = 86 points
  const LIST = [
    ...BASIC_SKILLS.map((s) => ({ name: s.name, level: 4 })),
    ...['Handgun', 'Tactics', 'Bribery', 'Forgery', 'Dance', 'Science'].map((name) => ({ name, level: 5 })), { name: 'Riding', level: 4 },
  ];
  const SKILL_TEMPLATE = { name: 'Solo skill template', role: 'Solo', kind: 'skills', skills: LIST };
  const listSkills = (change: Record<string, number> = {}) => [...LIST, { name: `Language (${LEGAL_ORIGIN.language})`, level: 4 }]
    .map((s) => ({ name: s.name === 'Science' ? 'Science (Biology)' : s.name, level: change[s.name] ?? s.level, stat: 'INT' }));
  /** The synthetic kit of a role, as the wizard sends it. */
  const GLAND = { name: '[EXAMPLE] Gland', type: 'internal', humanity_loss: '1d6', cost: 300, install: 'clinic', description: 'Invented.' };
  const KIT = {
    kit_choices: SYN_KIT_CHOICES,
    weapons: [{ name: 'Training Sidearm', type: 'ranged', damage: '2d6', equipped: true }],
    armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, head_name: 'Padded Cap', body_name: 'Padded Vest' },
    gear: [{ name: 'Pocket Lamp', cost: 0, category: 'Gear', quantity: 2 }, { name: 'Lucky Coin', cost: 0, category: 'Gear' }, { name: 'Fold Ladder', cost: 0, category: 'Gear' }],
    fashion: ['Plain Weave Top', 'Plain Weave Top', 'Plain Weave Footwear'].map((name) => ({ name, cost: 0 })),
    cyberware: [
      { name: 'Synapse Spine', type: 'neuralware', humanity_cost: 0, active: true },
      { name: 'Reflex Tap', type: 'neuralware', humanity_cost: 0, active: true, installed_in: 'Synapse Spine' },
    ],
  };
  const rolled = { ...validCharacter, name: 'Rolled', role: 'Solo', creation_method: 'streetrat', stats: statRow(4), skills: listSkills(), ...KIT };
  const post = (data: object) => request(app).post('/api/characters').send({ data });
  const unseed = () => {
    fs.rmSync(path.join(dir, 'cyberpunk-red.json'), { force: true });
    gameDataService.reloadGameData();
  };

  beforeAll(() => {
    writeSyntheticCore(dir, { cyberware: [...SYNTHETIC_CORE.cyberware, GLAND], 'role-templates': [TEMPLATE, SKILL_TEMPLATE, ...SYN_ROLE_TEMPLATES.filter((t) => t.kind.startsWith('kit'))] });
    gameDataService.reloadGameData();
  });
  afterAll(unseed);

  it('stores the method and STATs on the template; a sheet save neither changes, drops nor adds the method', async () => {
    const mixed = { ...rolled, name: 'Mixed', creation_method: 'edgerunner', stats: { ...statRow(4), INT: 5, EMP: 3 } };
    for (const data of [rolled, mixed]) {
      const res = await post(data);
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ creation_method: data.creation_method, stats: data.stats });
      for (const creation_method of ['complete-package', undefined]) {
        const saved = await request(app).put(`/api/characters/${res.body.id}`)
          .send({ data: { ...data, creation_method, stats: { ...data.stats, INT: 8 } } });
        expect(saved.status).toBe(200);
        expect(saved.body.data.creation_method).toBe(data.creation_method);
        expect(saved.body.data.stats.INT).toBe(8); // advancement is not held to the template
      }
    }
    const { id } = (await post({ ...validCharacter, name: 'Plain' })).body as { id: string };
    const plain = await request(app).put(`/api/characters/${id}`).send({ data: { ...validCharacter, name: 'Plain', creation_method: 'streetrat' } });
    expect(plain.body.data.creation_method).toBeUndefined();
  });

  it('refuses STATs that are not on the template and writes nothing', async () => {
    const count = () => (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM characters').get() as { n: number }).n;
    const before = count();
    for (const bad of [
      { ...rolled, stats: { ...statRow(4), INT: 5 } },                                  // two rows, one roll
      { ...rolled, stats: validCharacter.stats },                                       // point buy
      { ...rolled, creation_method: 'edgerunner', stats: { ...statRow(4), INT: 6 } },   // in no row
      { ...rolled, creation_method: 'complete-package', kit_choices: undefined },                               // 40 points
      { ...rolled, role: 'Media' },                                                     // no template for the role
      { ...rolled, stat_rank: 'starting' },
    ]) {
      const res = await post(bad);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Character breaks the creation rules');
    }
    const unknown = await post({ ...rolled, creation_method: 'legend' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toContain('/creation_method');
    expect(count()).toBe(before);
  });

  it('stores the skills of each method and refuses a tampered list (#485)', async () => {
    const edgerunner = { ...rolled, name: 'Edge', creation_method: 'edgerunner' };
    const extra = { name: 'Archery', level: 1, stat: 'REF' };
    const bought = await post({ ...edgerunner, skills: listSkills({ Handgun: 6, Riding: 3 }) });
    expect(bought.status).toBe(201);
    expect(bought.body.data.skills).toContainEqual({ name: 'Science (Biology)', level: 5, stat: 'INT' });
    for (const bad of [
      { ...rolled, skills: listSkills({ Handgun: 6 }) },              // not the listed level
      { ...rolled, skills: listSkills({ Handgun: 6, Riding: 3 }) },   // the same total
      { ...rolled, skills: [...listSkills(), extra] },
      { ...rolled, skills: listSkills().slice(1) },
      { ...rolled, skills: validCharacter.skills },                   // point buy
      { ...edgerunner, skills: listSkills({ Handgun: 6 }) },          // 87 points
      { ...edgerunner, skills: listSkills({ Handgun: 7, Riding: 2 }) },
      { ...edgerunner, skills: [...listSkills({ Handgun: 4 }), extra] },
      { ...edgerunner, skills: listSkills({ [`Language (${LEGAL_ORIGIN.language})`]: 5 }) },
      { ...rolled, creation_method: undefined, kit_choices: undefined, stats: validCharacter.stats, skills: [...listSkills({ Handgun: 6 })] }, // Complete Package
    ]) {
      const res = await post(bad);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Character breaks the creation rules');
    }
  });

  type Row = { item_name: string; item_category: string; quantity: number; purchase_price: number | null; equipped: number; slot: string | null };
  const inventory = (id: string) => db.getDatabase()
    .prepare('SELECT item_name, item_category, quantity, purchase_price, equipped, slot FROM character_inventory WHERE character_id = ?').all(id) as Row[];

  it('seeds the whole starting kit for free, installs its cyberware at the preset Humanity Loss and leaves 500eb (#486)', async () => {
    const res = await post({ ...rolled, name: 'Kitted', humanity: 99, money: 9999 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ money: 500, humanity: 4 * 10 - SYN_KIT_LOSS, kit_choices: SYN_KIT_CHOICES });
    const rows = inventory(res.body.id);
    expect(rows.map((r) => `${r.item_category}:${r.item_name} x${r.quantity}`).sort()).toEqual([
      'armor:Padded Cap x1', 'armor:Padded Vest x1', 'cyberware:Reflex Tap x1', 'cyberware:Synapse Spine x1',
      'fashion:Plain Weave Footwear x1', 'fashion:Plain Weave Top x1', 'fashion:Plain Weave Top x1',
      'gear:Fold Ladder x1', 'gear:Lucky Coin x1', 'gear:Pocket Lamp x2', 'weapon:Training Sidearm x1',
    ]);
    expect(rows.every((r) => r.purchase_price === null)).toBe(true); // a sale gives nothing back
    expect(rows.filter((r) => r.equipped === 1).map((r) => r.item_name).sort())
      .toEqual(['Padded Cap', 'Padded Vest', 'Reflex Tap', 'Synapse Spine', 'Training Sidearm']);
  });

  it('extra purchases come out of the 500eb, priced by the server; bought cyberware lowers Humanity too (#486)', async () => {
    const baton = { name: 'Practice Baton', type: 'melee', damage: '1d6', equipped: false };
    const lamp = { name: 'Pocket Lamp', cost: 0, category: 'Tools', quantity: 3 };
    const jacket = { name: 'Plain Weave Top', cost: 0 };
    const res = await post({ ...rolled, name: 'Shopper', weapons: [...KIT.weapons, baton], gear: [...KIT.gear, lamp], fashion: [...KIT.fashion, jacket] });
    expect(res.status).toBe(201);
    expect(res.body.data.money).toBe(500 - 40 - 3 * 20 - 20); // no fashion budget
    const bought = inventory(res.body.id).filter((r) => r.purchase_price !== null).map((r) => [r.item_name, r.quantity, r.purchase_price]);
    expect(bought).toEqual(expect.arrayContaining([['Practice Baton', 1, 40], ['Pocket Lamp', 3, 20], ['Plain Weave Top', 1, 20]]));
    expect(bought).toHaveLength(3);
    const wired = await post({ ...rolled, name: 'Wired', cyberware: [...KIT.cyberware, { name: GLAND.name, type: 'internal', humanity_cost: 0, active: true }] });
    expect(wired.body.data).toMatchObject({ money: 200, humanity: 40 - SYN_KIT_LOSS - 3 });
    // a copy with no place in the body is bought, not installed: no Humanity Loss (#544)
    const twice = await post({ ...rolled, name: 'Twice', cyberware: [...KIT.cyberware, KIT.cyberware[1]] });
    expect(twice.body.data).toMatchObject({ money: 200, humanity: 40 - SYN_KIT_LOSS });
  });

  it('refuses an overspend, an incomplete kit, a wrong choice or an item off the kit (#486)', async () => {
    const count = () => (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM characters').get() as { n: number }).n;
    const before = count();
    const cleaver = { name: 'Practice Cleaver', type: 'melee', damage: '2d6', equipped: false };
    const kitText = "Choose every item of the role's starting kit";
    const cases: [object, string][] = [
      [{ gear: [...KIT.gear, { name: 'Fold Ladder', cost: 0, category: 'Tools', quantity: 10 }, { name: 'Pocket Lamp', cost: 0, category: 'Tools' }] }, 'Creation budget exceeded'],
      [{ kit_choices: undefined }, kitText],
      [{ kit_choices: { weapons: [], outfit: [], cyberware: [] } }, kitText],
      [{ kit_choices: { weapons: [2], outfit: [], cyberware: [] } }, kitText],
      [{ kit_choices: { weapons: [0, 1], outfit: [], cyberware: [] } }, kitText],
      [{ weapons: [cleaver] }, kitText],                                  // the other option than chosen
      [{ gear: KIT.gear.slice(1) }, kitText],
      [{ gear: [{ ...KIT.gear[0], quantity: 1 }, ...KIT.gear.slice(1)] }, kitText],
      [{ fashion: KIT.fashion.slice(1) }, kitText],
      [{ armor: undefined }, kitText],
      [{ cyberware: [KIT.cyberware[0], { ...KIT.cyberware[1], active: false }] }, kitText], // not installed
      [{ role: 'Media' }, 'Character breaks the creation rules'],
    ];
    for (const [change, text] of cases) {
      const res = await post({ ...rolled, ...change });
      expect([JSON.stringify(change), res.status, res.body.error]).toEqual([JSON.stringify(change), 400, text]);
    }
    for (const kit_choices of [{ weapons: [-1], outfit: [], cyberware: [] }, { weapons: [0.5], outfit: [], cyberware: [] }, { weapons: [0] }, [0]]) {
      expect((await post({ ...rolled, kit_choices })).status).toBe(400);
    }
    // the other weapon with its own choice is fine; both weapons means one is bought
    const both = await post({ ...rolled, name: 'Both', weapons: [...KIT.weapons, cleaver] });
    expect(both.body.data.money).toBe(500 - 60);
    expect(count()).toBe(before + 1);
    // the Complete Package has no kit
    expect((await post({ ...validCharacter, name: 'Bought', kit_choices: SYN_KIT_CHOICES })).status).toBe(400);
  });

  it('a sheet save cannot change the kit choices (#486)', async () => {
    const { id } = (await post({ ...rolled, name: 'Saved' })).body as { id: string };
    for (const kit_choices of [undefined, { weapons: [1], outfit: [], cyberware: [] }]) {
      const saved = await request(app).put(`/api/characters/${id}`).send({ data: { ...rolled, name: 'Saved', kit_choices } });
      expect(saved.status).toBe(200);
      expect(saved.body.data.kit_choices).toEqual(SYN_KIT_CHOICES);
    }
  });

  it('without template rows a guided method is refused; the Complete Package works', async () => {
    unseed();
    expect((await post(rolled)).status).toBe(400);
    expect((await post({ ...validCharacter, name: 'Bought', creation_method: 'complete-package' })).status).toBe(201);
  });
});

// #483 (Core PDF p.119): a patron pays 1500eb of cyberware and the Neural Link. Invented prices; the install's name is real.
describe('Character Library API - patron (#483)', () => {
  const dir = path.join(getDataDir(), 'expansions');
  const implant = (name: string, cost: number) => ({ name, type: 'internal', humanity_loss: '2', cost, install: 'clinic', description: 'Invented.' });
  const LINK = { ...SYN_CYBER_FOUNDATION, name: 'Neural Link', cost: 333 };
  const BIG = implant('[EXAMPLE] Big Gland', 1000);
  const HUGE = implant('[EXAMPLE] Huge Gland', 2000);
  const BRICK = { name: '[EXAMPLE] Gold Brick', category: 'Tools', cost: 2600, availability: 'luxury', description: 'Invented.' };
  const installed = (...rows: Array<{ name: string }>) => rows.map(({ name }) => ({ name, type: 'internal', humanity_cost: 0, active: true }));
  const signed = { ...validCharacter, name: 'Signed', patron: { kind: 'corporation', name: '[EXAMPLE] Orbis' }, cyberware: installed(LINK, BIG, HUGE) };
  const post = (data: object) => request(app).post('/api/characters').send({ data });

  beforeAll(() => {
    writeSyntheticCore(dir, { cyberware: [...SYNTHETIC_CORE.cyberware, LINK, BIG, HUGE], gear: [...SYNTHETIC_CORE.gear, BRICK] });
    gameDataService.reloadGameData();
  });
  afterAll(() => {
    fs.rmSync(path.join(dir, 'cyberpunk-red.json'), { force: true });
    gameDataService.reloadGameData();
  });

  it('pays for cyberware the budget alone cannot; the server sets what was paid', async () => {
    const alone = await post({ ...signed, patron: undefined });
    expect(alone.status).toBe(400);
    expect(alone.body.error).toBe('Creation budget exceeded');
    const res = await post({ ...signed, patron: { ...signed.patron, paid_eb: 7 } });
    expect(res.status).toBe(201);
    expect(res.body.data.patron).toEqual({ kind: 'corporation', name: '[EXAMPLE] Orbis', paid_eb: 1500 });
    expect(res.body.data.money).toBe(2550 - 1500);
    const small = await post({ ...signed, cyberware: installed(LINK, BIG) });
    expect(small.body.data.patron.paid_eb).toBe(1000);
    expect(small.body.data.money).toBe(2550);
  });

  it('has a hold over the character that no answer says (#641)', async () => {
    const holdOf = (id: string) => db.getDatabase().prepare('SELECT patron_hold FROM characters WHERE id = ?').pluck().get(id) as string | null;
    const made = await post(signed);
    expect(made.status).toBe(201);
    const { id, data } = made.body as { id: string; data: object };
    const hold = holdOf(id)!;
    expect(PATRON_HOLDS).toContain(hold);
    const url = `/api/characters/${id}`;
    const answers = [made, await request(app).get(url), await request(app).get('/api/characters'), await request(app).put(url).send({ data }), await request(app).patch(`${url}/sheet`).send({ housing: '[EXAMPLE] Cube' })];
    for (const res of answers) {
      expect([200, 201]).toContain(res.status);
      expect(res.text).toContain('[EXAMPLE] Orbis');
      expect(res.text).not.toMatch(/patron_?hold|secret_?hold/i);
      expect(res.text).not.toContain(hold);
    }
    expect(holdOf(id)).toBe(hold);
    const free = await post({ ...validCharacter, name: 'Free' });
    expect([free.status, holdOf(free.body.id as string)]).toEqual([201, null]);
    const rows = () => db.getDatabase().prepare('SELECT COUNT(*) FROM characters').pluck().get();
    const before = rows();
    expect((await post({ ...signed, patron_hold: 'Blackmail' })).status).toBe(400);
    expect((await post({ ...signed, patron: { ...signed.patron, secret_hold: 'Blackmail' } })).status).toBe(400);
    expect(rows()).toBe(before);
  });

  it('the ledger keeps the own money apart from what the patron paid, and throwing it away gives nothing back', async () => {
    const { id } = (await post(signed)).body as { id: string };
    const rows = () => db.getDatabase().prepare('SELECT id, item_name, purchase_price FROM character_inventory WHERE character_id = ?')
      .all(id) as Array<{ id: string; item_name: string; purchase_price: number | null }>;
    expect(Object.fromEntries(rows().map((r) => [r.item_name, r.purchase_price]))).toEqual({ [LINK.name]: null, [BIG.name]: null, [HUGE.name]: 1500 });
    for (const r of rows()) {
      expect((await request(app).post(`/api/inventory/${id}/cyberware/${r.id}/uninstall`).send({})).status).toBe(200);
      expect((await request(app).post(`/api/inventory/${id}/sell`).send({ inventoryId: r.id, route: 'discard' })).status).toBe(200);
    }
    expect(rows()).toHaveLength(0);
    expect((db.getDatabase().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(id) as { balance: number }).balance).toBe(1050);
  });

  it('refuses a patron without an installed Neural Link, and patron money for gear', async () => {
    for (const cyberware of [[], installed(BIG), [{ ...installed(LINK)[0], active: false }]]) {
      const res = await post({ ...signed, cyberware });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('A patron requires an installed Neural Link');
    }
    const gear = await post({ ...signed, cyberware: installed(LINK), gear: [{ name: BRICK.name, cost: 0, category: 'Tools' }] });
    expect(gear.status).toBe(400);
    expect(gear.body.error).toBe('Creation budget exceeded');
    expect((await post({ ...signed, patron: { kind: 'fixer' } })).status).toBe(400);
  });

  it('a sheet save neither changes, drops nor adds the patron', async () => {
    const saved = async (data: object, change: object) => {
      const { id } = (await post(data)).body as { id: string };
      const res = await request(app).put(`/api/characters/${id}`).send({ data: { ...data, ...change } });
      expect(res.status).toBe(200);
      return res.body.data.patron as unknown;
    };
    const stored = { kind: 'corporation', name: '[EXAMPLE] Orbis', paid_eb: 1500 };
    expect(await saved(signed, { patron: { kind: 'military', paid_eb: 0 } })).toEqual(stored);
    expect(await saved(signed, { patron: undefined })).toEqual(stored);
    expect(await saved({ ...validCharacter, name: 'Free' }, { patron: { kind: 'military' } })).toBeUndefined();
  });

  it('reaches the campaign, and an export keeps it', async () => {
    const character = (await post(signed)).body as { id: string };
    const campaign = (await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Owned', tone: 'gritty' })).body as { id: string };
    const assigned = await request(app).post(`/api/characters/${character.id}/assign/${campaign.id}`);
    expect(assigned.status).toBe(200);
    const stored = { kind: 'corporation', name: '[EXAMPLE] Orbis', paid_eb: 1500 };
    expect((await request(app).get(`/api/game/character/${campaign.id}`)).body.character.patron).toEqual(stored);
    const exported = await request(app).post(`/api/campaigns/${campaign.id}/export-character`).send({});
    expect(exported.status).toBeLessThan(300);
    expect(exported.body.data.patron).toEqual(stored);
  });
});

describe('Character Library API - creation limits (#480)', () => {
  const dir = path.join(getDataDir(), 'expansions');
  const count = () => (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM characters').get() as { n: number }).n;
  const { role_ability_rank: _rank, ...noRank } = validCharacter;
  /** legalSkills with one row changed; `null` removes it. */
  const skills = (name: string, level: number | null) =>
    legalSkills().flatMap((s) => (s.name !== name ? [s] : level === null ? [] : [{ ...s, level }]));
  const LANGUAGE = `Language (${LEGAL_ORIGIN.language})`;

  beforeAll(() => {
    writeSyntheticCore(dir, {
      skills: [...SYNTHETIC_CORE.skills, { name: 'Martial Arts', stat: 'DEX', category: 'fighting', description: '[EXAMPLE]', cost_multiplier: 2 }],
    });
    gameDataService.reloadGameData();
  });
  afterAll(() => {
    fs.rmSync(path.join(dir, 'cyberpunk-red.json'), { force: true });
    gameDataService.reloadGameData();
  });

  it('a legal character is created', async () => {
    expect((await request(app).post('/api/characters').send({ data: validCharacter })).status).toBe(201);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a STAT under the floor', { stats: legalStats({ LUCK: 1 }) }],
    ['a STAT over the ceiling', { stats: legalStats({ REF: 9 }) }],
    ['a STAT total of 61', { stats: { ...legalStats({ LUCK: 5 }), LUCK: 4 } }],
    ['a STAT total of 63', { stats: { ...legalStats({ LUCK: 5 }), LUCK: 6 } }],
    ['no stats', { stats: undefined }],
    ['a skill over the cap', { skills: skills('Handgun', 7) }],
    ['a Basic Skill under the floor', { skills: skills('Stealth', 1) }],
    ['a missing Basic Skill', { skills: skills('Stealth', null) }],
    ['85 skill points', { skills: skills('Shoulder Arms', 1) }],
    ['87 skill points', { skills: skills('Shoulder Arms', 3) }],
    ['no skills', { skills: [] }],
    ['no native language (#489)', { cultural_origin: undefined }],
    ['an unusable native language (#489)', { cultural_origin: { language: 'A/B' } }],
    ['a free language other than the chosen one (#489)', { cultural_origin: { language: 'Otherish' } }],
    ['the free language missing', { skills: skills(LANGUAGE, null) }],
    ['an (x2) skill paid once', { skills: [...skills('Shoulder Arms', null), { name: 'Martial Arts (Karate)', level: 2, stat: 'DEX' }] }],
    ['an (x2) skill under a name that hides its price', {
      skills: [...skills('Shoulder Arms', null), { name: 'Martial Arts (Kung.Fu)', level: 2, stat: 'DEX' }],
    }],
    ['a bare specialty skill (#496)', { skills: [...skills('Shoulder Arms', null), { name: 'Science', level: 2, stat: 'INT' }] }],
    ['starting rank 5', { role_ability_rank: 5 }],
    ['starting rank 3', { role_ability_rank: 3 }],
  ])('%s -> the fixed 400, nothing stored', async (_label, broken) => {
    const before = count();
    const res = await request(app).post('/api/characters').send({ data: { ...validCharacter, ...broken } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Character breaks the creation rules');
    expect(count()).toBe(before);
  });

  it('a missing starting rank -> the fixed 400', async () => {
    const res = await request(app).post('/api/characters').send({ data: noRank });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Character breaks the creation rules');
  });

  it('an (x2) skill paid twice and a raised free language are legal', async () => {
    const paid = [...skills('Shoulder Arms', null), { name: 'Martial Arts (Karate)', level: 1, stat: 'DEX' }];
    expect((await request(app).post('/api/characters').send({ data: { ...validCharacter, skills: paid } })).status).toBe(201);
    const languages = ['LangA', 'LangB'].map((l) => ({ name: `Language (${l})`, level: 1, stat: 'INT' })); // #496
    expect((await request(app).post('/api/characters').send({ data: { ...validCharacter, skills: [...skills('Shoulder Arms', null), ...languages] } })).status).toBe(201);
    const fluent = skills('Shoulder Arms', null).map((s) => (s.name === LANGUAGE ? { ...s, level: 6 } : s));
    expect((await request(app).post('/api/characters').send({ data: { ...validCharacter, skills: fluent } })).status).toBe(201);
  });
});

// #489 (Core PDF p.45-46): the region and native language are stored with the character.
describe('Character Library API - cultural origin (#489)', () => {
  const save = (id: string, data: object) => request(app).put(`/api/characters/${id}`).send({ data });

  it('is stored; a sheet save neither changes nor drops it', async () => {
    const res = await request(app).post('/api/characters').send({ data: { ...validCharacter, name: 'Origin' } });
    expect(res.body.data.cultural_origin).toEqual(LEGAL_ORIGIN);
    expect(res.body.data.skills).toContainEqual({ name: `Language (${LEGAL_ORIGIN.language})`, level: 4, stat: 'INT' });
    for (const cultural_origin of [{ language: 'Otherish' }, undefined]) {
      const saved = await save(res.body.id, { ...validCharacter, name: 'Origin', cultural_origin });
      expect(saved.status).toBe(200);
      expect(saved.body.data.cultural_origin).toEqual(LEGAL_ORIGIN);
    }
  });

  it('an older character without one can name it once', async () => {
    const { id } = (await request(app).post('/api/characters').send({ data: { ...validCharacter, name: 'Older' } })).body as { id: string };
    db.getDatabase().prepare("UPDATE characters SET data = json_remove(data, '$.cultural_origin') WHERE id = ?").run(id);
    const older = { ...validCharacter, name: 'Older' };
    expect((await save(id, { ...older, cultural_origin: undefined })).body.data.cultural_origin).toBeUndefined();
    expect((await save(id, { ...older, cultural_origin: { language: 'Streetslang' } })).body.data.cultural_origin).toBeUndefined();
    expect((await save(id, { ...older, cultural_origin: { language: 'Otherish' } })).body.data.cultural_origin).toEqual({ language: 'Otherish' });
    expect((await save(id, { ...older, cultural_origin: { language: 'Thirdish' } })).body.data.cultural_origin).toEqual({ language: 'Otherish' });
  });

  it.each([['a long region', { region: 'x'.repeat(101), language: 'Examplese' }], ['an extra field', { language: 'Examplese', note: 'x' }],
    ['a text', 'Examplese'], ['no language', { region: 'x' }]])('%s is refused by the schema', async (_label, cultural_origin) => {
    expect((await request(app).post('/api/characters').send({ data: { ...validCharacter, cultural_origin } })).status).toBe(400);
  });
});

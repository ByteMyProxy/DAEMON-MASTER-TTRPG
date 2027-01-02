// #549, #608: Skill bonuses of cyberware and carried gear on the player's checks, through the real app and SQLite (Core PDF p.353-368).
// Invented [EXAMPLE] rows and numbers.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, chatService, combatService, db, gameDataService, inventoryService, llmClient } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SKILL_BONUS_ERRORS } from '../../shared/data/skillBonus.js';
import { SYNTHETIC_CORE, SYN_BODY_ARMOR, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import type { WorldState } from '../../shared/types/session.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';

const cw = (name: string, description: string) => ({ name: `[EXAMPLE] ${name}`, type: 'external', humanity_loss: '0', cost: 10, install: 'clinic', description });
const PIECES = {
  EYES: cw('Sharp Lens', 'User adds +2 to Signal Reading Skill for Checks which include light.'),
  SENSE: cw('Signal Skin', 'User adds +3 to Signal Reading & Crate Hauling Skill Checks.'),
  HAND: cw('Steady Hand', 'User adds +1 to First Aid, Basic Tech, Cybertech, and Electronics/Security Tech Skills.'),
};
const LIMBS = [
  { ...cw('Plain Arm', 'An arm.'), name: 'Cyberarm', type: 'cyberlimbs', foundational: true, slots_provided: 4, limb_type: 'arm' },
  { ...cw('Gloss Covering', 'Very shiny. +2 to Signal Reading. This bonus only applies once .'), type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 0, limb_type: 'covering' },
];
const GEAR = {
  HORN: { name: '[EXAMPLE] Signal Horn', category: 'Tools', cost: 10, availability: 'cheap', description: 'In addition to all this, adds +2 to Signal Reading Skill, and adds +3 to Crate Hauling Skill, but only if you wear the strap.' },
  KIT: { name: '[EXAMPLE] Mender', category: 'Tools', cost: 10, availability: 'cheap', description: 'Adds +2 to First Aid and Basic Tech Skills.' },
};
const IMPLANT = cw('Inner Horn', 'Fully functional Signal Horn (see there) in the arm.');
const skill = (name: string, stat: string) => ({ name, stat, category: 'technique', description: 'A synthetic skill.' });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    cyberware: [...SYNTHETIC_CORE.cyberware.filter((c) => c.name !== 'Cyberarm'), ...Object.values(PIECES), ...LIMBS, IMPLANT],
    gear: [...SYNTHETIC_CORE.gear, ...Object.values(GEAR), { ...GEAR.HORN, name: 'Signal Horn' }],
    skills: [...SYNTHETIC_CORE.skills, ...['First Aid', 'Basic Tech', 'Cybertech', 'Electronics/Security Tech', 'Paramedic'].map((n) => skill(n, 'TECH'))],
  } as never);
  gameDataService.reloadGameData();
});

type Piece = keyof typeof PIECES;
const term = (p: Piece) => ({ source: 'cyberware', label: PIECES[p].name, value: { EYES: 2, SENSE: 3, HAND: 1 }[p] });
const post = (url: string, body: object) => request(app).post(url).send(body);

async function scene(pieces: Piece[], more: object = {}) {
  const id = (await post('/api/campaigns', { name: '[EXAMPLE] Bonus', tone: 'gritty' })).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [], death_save: 6, critical_injuries: [], ...more,
  } as never);
  const character = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(character, 5000, 'test funds');
  const items: string[] = [];
  for (const p of pieces) {
    const item = inventoryService.checkout(character, [{ itemKey: `cyberware:${PIECES[p].name.toLowerCase()}`, quantity: 1 }], 'street').items[0].id;
    const res = await post(`/api/inventory/${character}/cyberware/${item}/install`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    items.push(item);
  }
  const roll = (body: object) => post('/api/game/roll', { campaign_id: id, stat_name: 'INT', skill: 2, ...body });
  const luck = () => (JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(character) as { data: string }).data) as { current_luck: number }).current_luck;
  return { id, character, items, roll, luck };
}
const terms = (res: { status: number; body: { applied_modifiers?: unknown } }) => { expect(res.status, JSON.stringify(res.body)).toBe(200); return res.body.applied_modifiers; };

describe('POST /roll', () => {
  it('adds the bonus of the rolled Skill, a conditional one only when the player says so', async () => {
    const s = await scene(['EYES', 'SENSE']);
    const plain = await s.roll({ skill_name: 'Signal Reading' });
    expect(terms(plain)).toEqual([term('SENSE')]);
    expect(plain.body.modifier).toBe(3);
    expect(terms(await s.roll({ skill_name: 'signal reading', cyberware: [PIECES.EYES.name] }))).toEqual([term('SENSE'), term('EYES')]);
    expect(terms(await s.roll({ skill_name: 'Tide Tables' }))).toEqual([]);
    expect(terms(await s.roll({}))).toEqual([]);
  });

  it('a covering on two limbs adds its bonus once (#559)', async () => {
    const s = await scene([]);
    for (const { name } of LIMBS) for (const side of ['left', 'right']) {
      const item = inventoryService.checkout(s.character, [{ itemKey: `cyberware:${name.toLowerCase()}`, quantity: 1 }], 'street').items[0].id;
      const res = await post(`/api/inventory/${s.character}/cyberware/${item}/install`, { side });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    expect(terms(await s.roll({ skill_name: 'Signal Reading' }))).toEqual([{ source: 'cyberware', label: LIMBS[1].name, value: 2 }]);
  });

  it('a destroyed piece gives nothing, and a claim for it is refused before any Luck is spent', async () => {
    const s = await scene(['EYES']);
    const full = s.luck();
    const claim = { skill_name: 'Signal Reading', cyberware: [PIECES.EYES.name], luck_spent: 1 };
    for (const [skillName, cyberware] of [['Tide Tables', PIECES.EYES.name], ['Signal Reading', '[EXAMPLE] Other']] as const) {
      const res = await s.roll({ ...claim, skill_name: skillName, cyberware: [cyberware] });
      expect([res.status, res.body]).toEqual([409, { error: SKILL_BONUS_ERRORS.NONE }]);
    }
    await post(`/api/inventory/${s.character}/cyberware/${s.items[0]}/destroy`, {});
    expect((await s.roll(claim)).status).toBe(409);
    expect(s.luck()).toBe(full);
  });

  it.each([
    [{ skill_name: 7 }], [{ skill_name: '' }], [{ skill_name: 'x'.repeat(51) }], [{ cyberware: ['a'] }],
    [{ skill_name: 'Signal Reading', cyberware: 'a' }], [{ skill_name: 'Signal Reading', cyberware: [7] }],
    [{ skill_name: 'Signal Reading', cyberware: ['a'.repeat(201)] }], [{ skill_name: 'Signal Reading', cyberware: Array(6).fill('a') }],
    [{ skill_name: 'Signal Reading', stat_name: undefined, role_ability: true }],
    [{ skill_name: 'Signal Reading', stat_name: undefined, campaign_id: undefined, stat: 5 }],
  ])('400 for %j', async (body) => {
    const s = await scene([]);
    const res = await s.roll(body);
    expect([res.status, res.body]).toEqual([400, { error: SKILL_BONUS_ERRORS.INVALID }]);
  });

  it('a client cannot send the term', async () => {
    const s = await scene(['SENSE']);
    expect((await s.roll({ modifiers: [term('SENSE')] })).status).toBe(400);
  });
});

describe('carried gear (#608)', () => {
  const buy = (character: string, name: string, category = 'gear') => inventoryService.checkout(character, [{ itemKey: `${category}:${name.toLowerCase()}`, quantity: 1 }], 'street').items[0].id;
  const horn = { source: 'gear', label: GEAR.HORN.name, value: 2 };
  const mark = (item: string, json: string) => db.getDatabase().prepare('UPDATE character_inventory SET item_data = json_patch(item_data, ?) WHERE id = ?').run(json, item);

  it('adds its bonus once however many are carried, and none to a Skill it does not name', async () => {
    const s = await scene([]);
    expect(terms(await s.roll({ skill_name: 'Signal Reading' }))).toEqual([]);
    buy(s.character, GEAR.HORN.name); buy(s.character, GEAR.HORN.name);
    expect(terms(await s.roll({ skill_name: 'Signal Reading' }))).toEqual([horn]);
    expect(terms(await s.roll({ skill_name: 'Tide Tables' }))).toEqual([]);
  });

  it('a conditional one counts only when the player says so', async () => {
    const s = await scene([]);
    buy(s.character, GEAR.HORN.name);
    expect(terms(await s.roll({ skill_name: 'Crate Hauling' }))).toEqual([]);
    expect(terms(await s.roll({ skill_name: 'Crate Hauling', cyberware: [GEAR.HORN.name] }))).toEqual([{ ...horn, value: 3 }]);
    expect((await request(app).get(`/api/game/character/${s.id}`)).body.skill_bonuses).toContainEqual({ name: GEAR.HORN.name, value: 3, skills: ['Crate Hauling'], when: 'only if you wear the strap', gear: true });
  });

  it.each([['out of order after an EMP', '{"shorted":{}}'], ['on the ground', '{"dropped":true}'], ['taken by somebody', '{"dropped":true,"taken_by":"x"}']])('nothing while it is %s', async (_what, json) => {
    const s = await scene([]);
    mark(buy(s.character, GEAR.HORN.name), json);
    expect(terms(await s.roll({ skill_name: 'Signal Reading' }))).toEqual([]);
  });

  it('an implant that is the gear gives the same bonus, once with a carried one', async () => {
    const s = await scene([]);
    const res = await post(`/api/inventory/${s.character}/cyberware/${buy(s.character, IMPLANT.name, 'cyberware')}/install`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const inner = { source: 'cyberware', label: 'Signal Horn', value: 2 };
    expect(terms(await s.roll({ skill_name: 'Signal Reading' }))).toEqual([inner]);
    buy(s.character, 'Signal Horn');
    expect(terms(await s.roll({ skill_name: 'Signal Reading' }))).toEqual([inner]);
  });

  it('counts for own first aid and repairs; a client cannot send the term', async () => {
    const s = await scene([], { hp: { current: 5, max: 40 } });
    buy(s.character, GEAR.KIT.name);
    const kit = { source: 'gear', label: GEAR.KIT.name, value: 2 };
    expect(terms(await post('/api/game/stabilize', { campaign_id: s.id, skill: 'First Aid', skill_level: 0 }))).toContainEqual(kit);
    const vest = buy(s.character, SYN_BODY_ARMOR.name, 'armor');
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.current_sp', 1), equipped = 1, slot = 'body' WHERE id = ?").run(vest);
    const fixed = await post('/api/game/repair', { campaign_id: s.id, inventory_id: vest });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(fixed.body.check.applied_modifiers).toContainEqual(kit);
    expect((await s.roll({ modifiers: [kit] })).status).toBe(400);
  });
});

describe('checks the server makes', () => {
  it('own first aid, Quick Fix and repair; never those of a helper', async () => {
    const injury = (n: number) => ({ name: `[EXAMPLE] Cut ${n}`, effect: 'x', body_part: 'body', treated: false, quick_fix: 'Paramedic DV13' });
    const s = await scene(['HAND'], { hp: { current: 5, max: 40 }, critical_injuries: [injury(1), injury(2), injury(3)] });
    const fix = (n: number, more: object = {}) => post('/api/game/treat-injury', {
      campaign_id: s.id, injury_name: `[EXAMPLE] Cut ${n}`, body_part: 'body', kind: 'quick_fix', skill: 'Paramedic', skill_level: 0, ...more,
    });
    const doc = helperNpc(db, s.id);
    // Paramedic is not in the piece's list
    expect(terms(await fix(1))).toEqual([expect.objectContaining({ source: 'wound' })]);
    expect(terms(await fix(3, { actor_tech: 5, treater_id: doc }))).toEqual([]);
    const stable = await post('/api/game/stabilize', { campaign_id: s.id, skill: 'First Aid', skill_level: 0 });
    expect(terms(stable)).toEqual([expect.objectContaining({ source: 'wound' }), term('HAND')]);
    expect(terms(await post('/api/game/stabilize', { campaign_id: s.id, skill: 'First Aid', skill_level: 0, actor_tech: 5, treater_id: doc }))).toEqual([]);
    const vest = inventoryService.checkout(s.character, [{ itemKey: `armor:${SYN_BODY_ARMOR.name.toLowerCase()}`, quantity: 1 }], 'street').items[0].id;
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.current_sp', 1), equipped = 1, slot = 'body' WHERE id = ?").run(vest);
    const fixed = await post('/api/game/repair', { campaign_id: s.id, inventory_id: vest });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(fixed.body.check.applied_modifiers).toContainEqual(term('HAND'));
  });

  it('a check against an area, and only the character\'s own', async () => {
    const s = await scene(['SENSE'], { skills: [] });
    await post('/api/game/encounter', { campaign_id: s.id });
    const added = await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6, BODY: 6 }, hp_max: 30 });
    expect(added.status).toBe(201);
    const e = (await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter;
    const state = JSON.parse(fs.readFileSync(`${getDataDir()}/campaigns/${s.id}/world-state.json`, 'utf8')) as WorldState;
    const hits = db.getDatabase().transaction(() => combatService.areaStrike(s.id, state, e.combatants.map((c: { id: string }) => c.id), { dv: 13, skill: 'Crate Hauling', dice: { count: 1, sides: 6 } }))();
    expect(hits.map((h) => h.resist.applied_modifiers)).toEqual([[term('SENSE')], undefined]);
  });
});

describe('who is told', () => {
  it('the character read of the campaign, and the GM', async () => {
    const s = await scene(['EYES', 'SENSE']);
    inventoryService.checkout(s.character, [{ itemKey: `gear:${GEAR.KIT.name.toLowerCase()}`, quantity: 1 }], 'street');
    const views = [
      { name: PIECES.EYES.name, value: 2, skills: ['Signal Reading'], when: 'Checks which include light' },
      { name: PIECES.SENSE.name, value: 3, skills: ['Signal Reading', 'Crate Hauling'] },
      { name: GEAR.KIT.name, value: 2, skills: ['First Aid', 'Basic Tech'], gear: true },
    ];
    expect((await request(app).get(`/api/game/character/${s.id}`)).body.skill_bonuses).toEqual(views);
    const session = (await post('/api/sessions/start', { campaign_id: s.id })).body.id as string;
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_s, _u, onChunk) => ({
      promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
    }));
    const prompt = vi.spyOn(chatService, 'buildSystemPrompt');
    await post(`/api/chat/${s.id}/message`, { session_id: session, content: 'I look around.' });
    expect(JSON.parse(prompt.mock.calls[0][3] as string).character.skill_bonuses).toEqual(views);
  });

  it('a campaign without a character has none', async () => {
    const id = (await post('/api/campaigns', { name: '[EXAMPLE] Empty', tone: 'gritty' })).body.id as string;
    expect((await request(app).get(`/api/game/character/${id}`)).body.skill_bonuses).toEqual([]);
  });
});

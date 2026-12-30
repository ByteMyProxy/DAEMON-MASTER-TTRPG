// #316 (Core PDF p.110, p.226-227): Treatment of a lost part puts a cloned or medical-grade one in its place.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, combatService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { REPLACEMENT_ERRORS } from '../../shared/data/cyberwareCondition.js';
import { validateCharacterData } from '../../shared/schemas/character-library.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';
import { CARE_ERRORS } from '../../shared/combat/care.js';

process.env.NODE_ENV = 'test';
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const FOUNDATION = { foundational: true, humanity_loss: '2d6', cost: 100, install: 'clinic', description: '[EXAMPLE]' };
const writeCore = (cyberware: object[]) => { fs.writeFileSync(coreFile, JSON.stringify({ cyberware })); gameDataService.reloadGameData(); };
const CORE = [
  { ...FOUNDATION, name: 'Cybereye', type: 'cyberoptics', slots_provided: 3 },
  { ...FOUNDATION, name: 'Cyberarm', type: 'cyberlimbs', slots_provided: 4, limb_type: 'arm' },
  { ...FOUNDATION, name: 'Cyberaudio Suite', type: 'cyberaudio', slots_provided: 3, max_per_character: 1 },
];
beforeAll(() => { fs.mkdirSync(path.dirname(coreFile), { recursive: true }); writeCore(CORE); });
afterAll(() => { fs.rmSync(coreFile, { force: true }); gameDataService.reloadGameData(); });

let doc: string; let campaignId: string; let characterId: string; let file: string;
const world = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const patchWorld = (fn: (ws: any) => void) => { const ws = world(); fn(ws); fs.writeFileSync(file, JSON.stringify(ws)); };
const injury = (name: string, body_part = 'head') => ({ name, effect: '[EXAMPLE]', body_part, treated: false, quick_fix: 'N/A', treatment: 'Surgery DV17' });
const setInjuries = (...list: object[]) => patchWorld((ws) => { ws.character.critical_injuries = list; });
const cyberware = () => inventoryService.getInventory(characterId).filter((r) => r.item_category === 'cyberware');
const balance = () => inventoryService.getBalance(characterId);
const body = (injury_name: string, replacement?: unknown, more: object = {}) => ({
  campaign_id: campaignId, injury_name, body_part: 'head', kind: 'treatment', skill: 'Surgery', skill_level: 10, actor_tech: 10, treater_id: doc, ...(replacement !== undefined && { replacement }), ...more,
});
const treat = (b: object) => request(app).post('/api/game/treat-injury').send(b);
const rolled = (injuryName: string, replacement: unknown, die: number, bodyPart: 'head' | 'body' = 'head') => combatService.treatInjury(campaignId, {
  injuryName, bodyPart, kind: 'treatment', skill: 'Surgery', treaterId: doc, skillLevel: 6, actorTech: 6, replacement,
}, () => die);

beforeEach(async () => {
  const data = { name: 'Chrome', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] };
  const lib = (await request(app).post('/api/characters').send({ data })).body;
  const campaign = await campaignManager.create({ name: 'Parts', tone: 'gritty' });
  await campaignManager.assignCharacter(campaign.id, lib.data, lib.id);
  campaignId = campaign.id;
  doc = helperNpc(db, campaignId);
  characterId = campaignManager.getCampaignCharacterId(campaignId)!;
  file = path.join(getDataDir(), 'campaigns', campaignId, 'world-state.json');
  setInjuries(injury('Lost Eye'), injury('Lost Ear'), injury('Dismembered Hand', 'body'), injury('[EXAMPLE] Bruise'));
});

describe('Treatment of a lost part', () => {
  it('medical-grade: an installed part without Humanity Loss, included in the hospital visit', async () => {
    const before = balance(); const humanity = world().character.humanity;
    const { injury: treated } = await rolled('Lost Eye', { part: 'medical_grade', side: 'right' }, 9);
    expect(treated).toMatchObject({ treated: true, replaced_by: 'medical_grade', side: 'right' });
    const [row] = cyberware();
    expect(row).toMatchObject({ item_name: 'Cybereye', equipped: 1, slot: 'right', purchase_price: null });
    expect(JSON.parse(row.item_data!)).toMatchObject({ medical_grade: true, hl_install: { total: 0 } });
    expect([balance(), world().character.humanity]).toEqual([before, humanity]);
    expect(validateCharacterData({ ...world().character, critical_injuries: [treated] }), JSON.stringify(validateCharacterData.errors)).toBe(true);
  });

  it('a part bought separately costs 50eb, and only when the Treatment works', async () => {
    inventoryService.adjustBalance(characterId, 60 - balance(), 'test');
    expect((await rolled('Lost Eye', { part: 'medical_grade', side: 'left', bought: true }, 2)).success).toBe(false);
    expect([balance(), cyberware().length]).toEqual([60, 0]);
    expect((await rolled('Lost Eye', { part: 'medical_grade', side: 'left', bought: true }, 9)).success).toBe(true);
    expect([balance(), cyberware()[0].purchase_price]).toEqual([10, 50]);
    // the next one cannot be paid: refused before the roll
    await expect(combatService.treatInjury(campaignId, { injuryName: 'Lost Ear', bodyPart: 'head', kind: 'treatment', skill: 'Surgery', treaterId: doc, skillLevel: 6, actorTech: 6, replacement: { part: 'cloned', bought: true } },
      () => { throw new Error('rolled'); })).rejects.toThrow('Insufficient funds');
  });

  it('goes to the side where the part was lost (#533)', async () => {
    setInjuries({ ...injury('Lost Eye'), side: 'left' });
    const other = await treat(body('Lost Eye', { part: 'medical_grade', side: 'right' }));
    expect([other.status, other.body.error]).toEqual([400, REPLACEMENT_ERRORS.OTHER_SIDE]);
    expect((await rolled('Lost Eye', { part: 'medical_grade' }, 9)).injury).toMatchObject({ side: 'left', replaced_by: 'medical_grade' });
    expect(cyberware()).toMatchObject([{ item_name: 'Cybereye', slot: 'left' }]);
  });

  it('a cloned part is no item; nothing said means cloned', async () => {
    expect((await rolled('Lost Eye', undefined, 9)).injury).toMatchObject({ treated: true, replaced_by: 'cloned' });
    expect(cyberware()).toEqual([]);
    expect((await rolled('[EXAMPLE] Bruise', undefined, 9)).injury).not.toHaveProperty('replaced_by');
  });

  it('covers an ear (two at most) and a hand (as an arm)', async () => {
    await rolled('Lost Ear', { part: 'medical_grade' }, 9);
    await rolled('Dismembered Hand', { part: 'medical_grade', side: 'left' }, 9, 'body');
    expect(cyberware().map((r) => [r.item_name, r.equipped, r.slot]).sort()).toEqual([['Cyberarm', 1, 'left'], ['Cyberaudio Suite', 1, null]]);
    setInjuries(injury('Lost Ear')); await rolled('Lost Ear', { part: 'medical_grade' }, 9);
    setInjuries(injury('Lost Ear'));
    const res = await treat(body('Lost Ear', { part: 'medical_grade' }));
    expect([res.status, res.body.error]).toEqual([400, REPLACEMENT_ERRORS.NOT_LOST]); // no ear of flesh is left (#534)
  });

  it('cyberware is no lost flesh: nothing takes its place, and only the side counts (#534)', async () => {
    await rolled('Lost Eye', { part: 'medical_grade', side: 'left' }, 9);
    setInjuries({ ...injury('Lost Eye'), side: 'left' }, { ...injury('Lost Eye'), side: 'right' });
    const no = await treat(body('Lost Eye', { part: 'cloned' }, { side: 'left' }));
    expect([no.status, no.body.error]).toEqual([400, REPLACEMENT_ERRORS.NOT_LOST]);
    const flesh = await treat(body('Lost Eye', undefined, { side: 'right', skill: 'Cybertech' }));
    expect([flesh.status, flesh.body.error]).toEqual([409, CARE_ERRORS.NOT_CYBER]);
    const { injury: treated } = await combatService.treatInjury(campaignId, { injuryName: 'Lost Eye', bodyPart: 'head', side: 'left', kind: 'treatment', skill: 'Cybertech', treaterId: doc, skillLevel: 6, actorTech: 6 }, () => 9);
    expect(treated).toMatchObject({ treated: true, side: 'left' });
    expect(treated).not.toHaveProperty('replaced_by');
  });

  it('refuses, and changes nothing', async () => {
    await rolled('Lost Eye', { part: 'medical_grade', side: 'left' }, 9);
    setInjuries(injury('Lost Eye'), injury('[EXAMPLE] Bruise'));
    const cases: [object, number, string][] = [
      [body('Lost Eye', { part: 'medical_grade', side: 'left' }), 409, REPLACEMENT_ERRORS.TAKEN],
      [body('Lost Eye', { part: 'medical_grade' }), 400, REPLACEMENT_ERRORS.SIDE],
      [body('Lost Eye', { part: 'cloned', cost: 1 }), 400, REPLACEMENT_ERRORS.INVALID],
      [body('Lost Eye', null), 400, REPLACEMENT_ERRORS.INVALID],
      [body('Lost Eye', { part: 'cloned' }, { skill: 'Cybertech' }), 400, REPLACEMENT_ERRORS.NOT_LOST],
      [body('[EXAMPLE] Bruise', { part: 'cloned' }), 400, REPLACEMENT_ERRORS.NOT_LOST],
    ];
    for (const [b, status, text] of cases) {
      const res = await treat(b);
      expect([res.status, res.body.error]).toEqual([status, text]);
    }
    expect(world().character.critical_injuries.every((i: { treated: boolean }) => !i.treated)).toBe(true);
    expect(cyberware()).toHaveLength(1);
  });

  it('refuses during a net run, without the catalog row, and without an inventory character', async () => {
    const part = { part: 'medical_grade', side: 'left' };
    patchWorld((ws) => { ws.netrun_state = { active: true }; });
    expect((await treat(body('Lost Eye', part))).status).toBe(409);
    patchWorld((ws) => { delete ws.netrun_state; });
    writeCore(CORE.slice(1));
    expect((await treat(body('Lost Eye', part))).body.error).toBe(REPLACEMENT_ERRORS.NO_CATALOG);
    writeCore(CORE);
    db.getDatabase().prepare('DELETE FROM characters WHERE id = ?').run(characterId);
    expect((await treat(body('Lost Eye', part))).body.error).toBe(REPLACEMENT_ERRORS.NO_CHARACTER);
    expect((await treat(body('Lost Eye', { part: 'cloned' }))).status).toBe(200);
  });
});

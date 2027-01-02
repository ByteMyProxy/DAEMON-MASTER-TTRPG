// #556: therapy in a campaign, through the real app and SQLite (Core PDF p.150, p.230-231). Invented [EXAMPLE] rows: standard
// therapy 420eb, DV12, materials 90, 3d6; addiction 910eb, DV11, materials 410.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, campaignManager, chatService, db, gameDataService, inventoryService, llmClient } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { SYN_BODY_ARMOR, SYN_MEDICAL, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { CLEAN_HOURS, THERAPY_ERRORS, THERAPY_HOURS } from '../../shared/rules/therapy.js';
import type { WorldState } from '../../shared/types/session.js';

const expansions = () => path.join(getDataDir(), 'expansions');
beforeAll(() => { writeSyntheticCore(expansions()); gameDataService.reloadGameData(); });

const seam = inventoryService as unknown as { rng: (min: number, max: number) => number };
const realRng = seam.rng;
/** The dice in order; one die more than the list is an error. */
const dice = (...values: number[]) => { seam.rng = () => { if (values.length === 0) throw new Error('unexpected die'); return values.shift()!; }; };
afterEach(() => { seam.rng = realRng; vi.restoreAllMocks(); });

const raw = () => db.getDatabase();
const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const file = (id: string) => {
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  return path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
};
type Data = Record<string, any>;

/** A campaign whose character (EMP 6, Humanity 30 of 60) is addicted to two invented drugs and has 2000eb. */
async function scene(more: Data = {}) {
  const id = (await campaignManager.create({ name: '[EXAMPLE] Couch', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [], death_save: 6, critical_injuries: [], humanity: 30, addictions: ['[EXAMPLE] Glitter', '[EXAMPLE] Fizz'], ...more,
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  const stored = () => JSON.parse((raw().prepare('SELECT data FROM characters WHERE id = ?').get(c) as { data: string }).data) as Data;
  inventoryService.adjustBalance(c, 2000 - inventoryService.getBalance(c), 'test funds');
  const world = () => JSON.parse(fs.readFileSync(file(id), 'utf8')) as WorldState & Data;
  const vest = () => {
    const item = randomUUID();
    raw().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, 'armor', ?, 1, 90, 'now', 0, NULL)`).run(item, c, `armor:${SYN_BODY_ARMOR.name.toLowerCase()}`, SYN_BODY_ARMOR.name, JSON.stringify({ ...SYN_BODY_ARMOR, current_sp: 1 }));
    return item;
  };
  return {
    id, c, stored, world, vest,
    edit: (change: (w: Data) => void) => { const w = world(); change(w); fs.writeFileSync(file(id), JSON.stringify(w)); },
    money: () => inventoryService.getBalance(c),
    therapy: (body: object, who = c) => post(`/api/inventory/${who}/humanity/therapy`, body),
    /** Row and world-state never disagree. */
    clean: () => { expect(world().character!.addiction_recovery).toEqual(stored().addiction_recovery); return stored().addiction_recovery; },
    hold: (item: string) => (JSON.parse(inventoryService.getInventory(c).find((r) => r.id === item)!.item_data) as Data).repair_job,
  };
}
const MEDTECH = { by: 'medtech', tech: 4, skill_level: 3 };
const refused = (res: { status: number; body: { error?: string } }) => [res.status, res.body.error];

describe('the week (Core PDF p.230-231)', () => {
  it('a clinic works without a roll: price, a week, dice of Humanity on both records', async () => {
    const s = await scene({ hp: { current: 22, max: 40 } });
    dice(2, 3, 4);
    const res = await s.therapy({ kind: 'standard', by: 'clinic' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ kind: 'standard', by: 'clinic', price: 420, balance: 1580, check: null, success: true, hours: THERAPY_HOURS, humanity: { dice: [2, 3, 4], rolled: 9, restored: 9, before: 30, after: 39, max: 60 } });
    expect([s.stored().humanity, s.world().character!.humanity, s.money()]).toEqual([39, 39, 1580]);
    expect(s.world().character!.hp!.current).toBe(22); // the week heals nothing
  });

  it('a Medtech rolls against the DV: above it works, the DV itself is a failure that costs the materials and the week', async () => {
    const s = await scene();
    const own = s.vest();
    const theirs = s.vest();
    expect((await post('/api/game/repair', { campaign_id: s.id, inventory_id: own })).status).toBe(200);
    expect((await post('/api/game/repair', { campaign_id: s.id, inventory_id: theirs, treater_id: helperNpc(db, s.id), actor_tech: 8, skill_level: 6 })).status).toBe(200);
    const before = s.hold(own);
    dice(5); // 4 + 3 + 5 = 12, the DV
    const lost = await s.therapy({ kind: 'standard', ...MEDTECH });
    expect(lost.body).toMatchObject({ success: false, price: 90, balance: 1910, hours: THERAPY_HOURS, check: { total: 12, dv: 12, success: false } });
    expect(lost.body).not.toHaveProperty('humanity');
    expect([s.stored().humanity, s.money()]).toEqual([30, 1910]);
    // The character did nothing else in that week; somebody else's work went on
    expect(s.hold(own)).toEqual(before);
    expect(s.hold(theirs)).toBeUndefined();
    dice(6, 1, 1, 1);
    expect((await s.therapy({ kind: 'standard', ...MEDTECH })).body).toMatchObject({ success: true, check: { total: 13 }, humanity: { restored: 3, after: 33 } });
  });

  it('never above the maximum', async () => {
    const s = await scene({ humanity: 58 });
    dice(6, 6, 6);
    expect((await s.therapy({ kind: 'standard', by: 'clinic' })).body.humanity).toMatchObject({ rolled: 18, restored: 2, after: 60 });
    expect(refused(await s.therapy({ kind: 'standard', by: 'clinic' }))).toEqual([400, THERAPY_ERRORS.MAXIMUM]);
  });
});

describe('refusals leave the money, the hours and all work alone', () => {
  it('self, no Skill, no money, no such addiction, a run, a fight, no data', async () => {
    const s = await scene();
    const theirs = s.vest();
    await post('/api/game/repair', { campaign_id: s.id, inventory_id: theirs, treater_id: helperNpc(db, s.id), actor_tech: 8, skill_level: 6 });
    const snapshot = () => JSON.stringify([s.stored(), s.world().character, s.world().therapy_done, s.hold(theirs)]);
    const start = snapshot();
    dice();
    const clinic = { kind: 'standard', by: 'clinic' };
    expect(refused(await s.therapy({ kind: 'standard', by: 'self', tech: 8, skill_level: 6 }))).toEqual([400, THERAPY_ERRORS.SELF]);
    expect(refused(await s.therapy({ kind: 'standard', by: 'medtech', tech: 8, skill_level: 0 }))).toEqual([400, THERAPY_ERRORS.MEDTECH]);
    expect(refused(await s.therapy({ kind: 'addiction', by: 'clinic', addiction: '[EXAMPLE] Other' }))).toEqual([400, THERAPY_ERRORS.ADDICTION]);
    expect((await s.therapy({ ...clinic, price: 0 })).status).toBe(400);
    inventoryService.adjustBalance(s.c, -1600, 'spent');
    const poor = snapshot();
    expect(refused(await s.therapy(clinic))).toEqual([400, THERAPY_ERRORS.FUNDS]);
    expect(snapshot()).toBe(poor);
    inventoryService.adjustBalance(s.c, 1600, 'found');
    s.edit((w) => { w.netrun_state = { active: true }; });
    expect((await s.therapy(clinic)).status).toBe(409);
    s.edit((w) => { delete w.netrun_state; });
    s.edit((w) => { w.netrun_state = { active: false, status_effects: [{ type: 'cyberdeck_fire' }] }; });
    expect((await s.therapy(clinic)).status).toBe(409);
    s.edit((w) => { delete w.netrun_state; });
    await post('/api/game/encounter', { campaign_id: s.id });
    expect((await s.therapy(clinic)).status).toBe(409);
    await post(`/api/game/encounter/${s.id}/end`);
    fs.rmSync(expansions(), { recursive: true });
    gameDataService.reloadGameData();
    try {
      expect(refused(await s.therapy(clinic))).toEqual([409, THERAPY_ERRORS.NO_TABLE]);
    } finally { writeSyntheticCore(expansions()); gameDataService.reloadGameData(); }
    expect(snapshot()).toBe(start);
    expect(s.money()).toBe(2000);
  });
});

describe('an addiction (Core PDF p.150)', () => {
  it('works at full Humanity: the addiction goes, a year clean begins and counts down with the hours', async () => {
    const s = await scene({ humanity: 60 });
    dice();
    const res = await s.therapy({ kind: 'addiction', by: 'clinic', addiction: '[example] glitter' });
    expect(res.body, JSON.stringify(res.body)).toMatchObject({ price: 910, success: true, addiction: '[EXAMPLE] Glitter' });
    expect(res.body).not.toHaveProperty('humanity');
    expect(s.stored().addictions).toEqual(['[EXAMPLE] Fizz']);
    expect(s.world().character!.addictions).toEqual(['[EXAMPLE] Fizz']);
    expect(s.clean()).toEqual([{ name: '[EXAMPLE] Glitter', hours_left: CLEAN_HOURS }]);
    dice(10, 5); // 4 + 3 + 10 + 5
    expect((await s.therapy({ kind: 'addiction', ...MEDTECH, addiction: '[EXAMPLE] Fizz' })).body.success).toBe(true);
    expect(s.stored()).not.toHaveProperty('addictions');
    expect(s.clean()).toEqual([{ name: '[EXAMPLE] Fizz', hours_left: CLEAN_HOURS }, { name: '[EXAMPLE] Glitter', hours_left: CLEAN_HOURS - THERAPY_HOURS }]);
    expect((await post('/api/game/pass-time', { campaign_id: s.id, hours: 10 })).status).toBe(200);
    expect(s.clean()[1].hours_left).toBe(CLEAN_HOURS - THERAPY_HOURS - 10);
    expect((await post('/api/game/rest', { campaign_id: s.id })).status).toBe(200);
    expect(s.clean()[0].hours_left).toBe(CLEAN_HOURS - 34);
    expect((await post('/api/game/pass-time', { campaign_id: s.id, hours: 8760 })).status).toBe(200);
    expect(s.clean()).toBeUndefined();
  });

  it('a failure leaves the addiction', async () => {
    const s = await scene();
    dice(4); // 11, the DV
    expect((await s.therapy({ kind: 'addiction', ...MEDTECH, addiction: '[EXAMPLE] Fizz' })).body).toMatchObject({ success: false, price: 410 });
    expect(s.stored().addictions).toHaveLength(2);
    expect(s.clean()).toBeUndefined();
  });
});

describe('the year clean is the server\'s', () => {
  const year = [{ name: '[EXAMPLE] Glitter', hours_left: 500 }];
  it('no client can write it: create, PUT and the sheet', async () => {
    const lib = await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [], addiction_recovery: year } });
    expect(lib.status, JSON.stringify(lib.body)).toBe(201);
    expect(lib.body.data).not.toHaveProperty('addiction_recovery');
    const put = await request(app).put(`/api/characters/${lib.body.id}`).send({ data: { ...lib.body.data, addiction_recovery: year } });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.data).not.toHaveProperty('addiction_recovery');
    expect((await request(app).patch(`/api/characters/${lib.body.id}/sheet`).send({ addiction_recovery: year })).status).toBe(400);
  });

  it('a library character is treated without a clock', async () => {
    const lib = await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ EMP: 6 }), humanity: 40, cyberware: [], gear: [], weapons: [] } });
    dice(1, 1, 1);
    expect((await post(`/api/inventory/${lib.body.id}/humanity/therapy`, { kind: 'standard', by: 'clinic' })).body).toMatchObject({ hours: 0, humanity: { restored: 3, after: 43 } });
  });

  it('goes with an exported copy and with a snapshot; another character starts without it', async () => {
    const s = await scene();
    const save = async (name: string) => {
      expect((await post('/api/sessions/snapshots', { campaign_id: s.id, name })).status).toBe(201);
      return (raw().prepare('SELECT id FROM snapshots WHERE campaign_id = ? AND name = ?').get(s.id, name) as { id: string }).id;
    };
    const restore = async (snap: string) => expect((await post(`/api/sessions/snapshots/${s.id}/${snap}/restore`)).status).toBe(200);
    const before = await save('[EXAMPLE] before');
    await s.therapy({ kind: 'addiction', by: 'clinic', addiction: '[EXAMPLE] Glitter' });
    const after = await save('[EXAMPLE] after');
    await restore(before);
    expect([s.clean(), s.stored().addictions.length]).toEqual([undefined, 2]);
    await restore(after);
    expect(s.clean()).toEqual([{ name: '[EXAMPLE] Glitter', hours_left: CLEAN_HOURS }]);
    expect((await post(`/api/campaigns/${s.id}/export-character`)).status).toBeLessThan(300);
    const copy = raw().prepare("SELECT data FROM characters WHERE origin = 'exported' ORDER BY rowid DESC LIMIT 1").get() as { data: string };
    expect(JSON.parse(copy.data).addiction_recovery).toEqual(s.stored().addiction_recovery);
    const lib = await post('/api/characters', { data: { name: '[EXAMPLE] Neu', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] } });
    await campaignManager.assignCharacter(s.id, lib.body.data, lib.body.id);
    expect(s.world().character).not.toHaveProperty('addiction_recovery');
    expect(s.world()).not.toHaveProperty('therapy_done');
  });
});

it('the GM hears of it once, and of the year clean as long as it lasts', async () => {
  const s = await scene();
  await s.therapy({ kind: 'addiction', by: 'clinic', addiction: '[EXAMPLE] Glitter' });
  vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
  vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => ({
    promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
  }));
  const build = vi.spyOn(chatService, 'buildSystemPrompt');
  let session = (await post('/api/sessions/start', { campaign_id: s.id })).body.id as string;
  const say = async () => {
    build.mockClear();
    await post(`/api/chat/${s.id}/message`, { session_id: session, content: 'What now?' });
    await new Promise((r) => setTimeout(r, 5));
    return JSON.parse(build.mock.calls[0][3] as string) as Data;
  };
  const first = await say();
  expect(first.therapy).toEqual({ therapy: 'Addiction', by: 'a clinic', success: true, days: 7 });
  expect(first.character.addiction_recovery).toEqual([{ name: '[EXAMPLE] Glitter', days_left: 365 }]);
  const second = await say();
  expect(second).not.toHaveProperty('therapy');
  expect(second.character.addiction_recovery).toHaveLength(1);
  // Taken while the GM was still writing: told next time
  dice(1, 1, 1);
  await s.therapy({ kind: 'standard', by: 'clinic' });
  raw().prepare("UPDATE messages SET created_at = ? WHERE id = (SELECT id FROM messages WHERE campaign_id = ? AND role = 'assistant' ORDER BY created_at DESC LIMIT 1)")
    .run(new Date().toISOString(), s.id);
  await new Promise((r) => setTimeout(r, 5));
  expect((await say()).therapy).toMatchObject({ therapy: 'Standard Humanity Loss', success: true });
  // A new session does not bring it up again; the next week, a failure, is told in it
  const next = (await post('/api/sessions/start', { campaign_id: s.id })).body.id as string;
  expect(next).not.toBe(session);
  session = next;
  expect(await say()).not.toHaveProperty('therapy');
  dice(1, 2); // a natural 1
  expect((await s.therapy({ kind: 'standard', ...MEDTECH })).body.success).toBe(false);
  expect((await say()).therapy).toEqual({ therapy: 'Standard Humanity Loss', by: 'another Medtech', success: false, days: 7 });
});

it('the fixture rows are what the numbers above are about', () => {
  expect(SYN_MEDICAL.filter((r) => r.kind === 'therapy').map((r) => [r.cost, 'dv' in r && r.dv])).toEqual([[910, 11], [420, 12], [930, 14]]);
});

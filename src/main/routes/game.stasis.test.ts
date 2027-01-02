// #540: Cryopump and Cryotank through the real app and SQLite (Core Rulebook PDF p.150, p.353-354). Invented [EXAMPLE] data.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'crypto';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';
import { getDataDir } from '../utils/dataDir.js';
import { readJson, updateJson } from '../utils/json.js';
import { SYN_GEAR, SYN_PUMP, SYN_TANK, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { STASIS_ERRORS } from '../../shared/combat/stasis.js';
import type { CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

const load = (gear: object[] = [SYN_GEAR, SYN_PUMP, SYN_TANK]) => { writeSyntheticCore(path.join(getDataDir(), 'expansions'), { gear } as never); gameDataService.reloadGameData(); };
beforeAll(() => { load(); });
/** What every die shows. */
let face = 5;
beforeEach(() => { face = 5; vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => a.fill(face - 1)) as never); });
afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const no = async (res: PromiseLike<{ status: number; body: { error?: string } }>, text: string, status = 409) => { const r = await res; expect([r.status, r.body.error]).toEqual([status, text]); };
const file = (id: string) => path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(file(id), {} as WorldState, getDataDir());

/** V acts first (REF 8), then the Doc (REF 6), then the Thug (REF 4). */
async function scene({ fight = false, role = 'Solo', level = 0, doc = {}, rolled = false }: { fight?: boolean; role?: string; level?: number; doc?: object; rolled?: boolean } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Cold', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role, role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 }, money: 100,
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills: level ? [{ name: 'Medical Tech', level, stat: 'TECH' }] : [], death_save: 6, critical_injuries: [],
  } as never);
  const character = campaignManager.getCampaignCharacterId(id)!;
  const own = (item: { name: string }, quantity = 1) => {
    const row = randomUUID();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, 'gear', '{}', ?, 900, 'now', 0, NULL)`).run(row, character, `gear:${item.name}`, item.name, quantity);
    return row;
  };
  const at = `/api/game/encounter/${id}`;
  const npc = helperNpc(db, id, { rank: 4, ...doc });
  let ids = { you: '', doc: '', thug: '' };
  if (fight) {
    const e = ok(await post('/api/game/encounter', { campaign_id: id }), 201).body.encounter as EncounterView;
    const add = async (name: string, more: object) => ok(await post(`${at}/combatants`, { name, skills: {}, hp_max: 20, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, ...more }), 201).body.combatant.id as string;
    ids = {
      you: e.combatants.find((c) => c.kind === 'player')!.id,
      doc: await add('[EXAMPLE] Doc', { npc_id: npc, stats: { REF: 6, DEX: 6, BODY: 5, TECH: 6 }, skills: { 'Medical Tech': 3 } }),
      thug: await add('[EXAMPLE] Thug', { stats: { REF: 4, DEX: 8, BODY: 5 }, skills: { 'Melee Weapon': 6, Brawling: 6 } }),
    };
    if (rolled) ok(await post(`${at}/initiative`));
  }
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const row = async (who: keyof typeof ids) => (await view()).combatants.find((c) => c.id === ids[who])!;
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const stasis = (more: object) => post('/api/game/stasis', { campaign_id: id, ...more });
  const end = (more: object = {}) => post('/api/game/stasis/end', { campaign_id: id, ...more });
  const next = async () => { const v = await view(); return post(`${at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }); };
  const change = (over: object) => updateJson<WorldState>(file(id), (s) => ({ ...s, character: { ...s.character!, ...over } as never }), {} as WorldState, getDataDir());
  const attack = async (by: keyof typeof ids, target: keyof typeof ids, more: object = {}) =>
    post('/api/game/attack', { campaign_id: id, encounter_id: (await view()).id, attacker_id: ids[by], target_id: ids[target], attack_kind: 'melee', weapon_damage: '1d6', in_reach: true, ...more });
  const hp = (who: 'doc' | 'thug', current: number) => request(app).patch(`${at}/combatants/${ids[who]}`).send({ hp_current: current });
  return { id, character, own, at, npc, ids, view, row, status, stasis, end, next, change, attack, hp };
}

describe('into a device', () => {
  it('a Cryopump of the character takes one charge and no roll; one of a stack is split off', async () => {
    const s = await scene({ fight: true });
    const item = s.own(SYN_PUMP, 2);
    await s.change({ hp: { current: 0, max: 40 } });
    face = 1; // no die could help
    expect(ok(await s.stasis({ item_id: item, combatant_id: s.ids.doc })).body).toMatchObject({ patient: '[EXAMPLE] V', by: '[EXAMPLE] Doc', device: 'Chill Case', kind: 'pump', success: true });
    const { stasis, stasis_gear, unconscious } = await s.status();
    expect([stasis, unconscious]).toMatchObject([{ kind: 'pump', name: 'Chill Case', hp: 9, max: 9, hours: 24 }, true]);
    expect(stasis_gear).toHaveLength(2);
    expect(stasis_gear.find((d) => d.item_id === item)).toMatchObject({ quantity: 1, charges: 2, occupied: false });
    expect(stasis_gear.find((d) => d.item_id === stasis!.item)).toMatchObject({ quantity: 1, charges: 1, max_charges: 2, occupied: true });
    expect(await s.row('you')).toMatchObject({ stasis: { hp: 9 }, unconscious: true });
  });

  it('one that an EMP put out of order is refused, and shown so (#601)', async () => {
    const s = await scene({ fight: true });
    const item = s.own(SYN_PUMP);
    await s.change({ hp: { current: 0, max: 40 } });
    ok(await post(`/api/inventory/${s.character}/cyberware/${item}/shorted`, { on: true }));
    expect((await s.status()).stasis_gear).toMatchObject([{ item_id: item, shorted: true, charges: 2 }]);
    await no(s.stasis({ item_id: item, combatant_id: s.ids.doc }), STASIS_ERRORS.SHORTED);
    expect((await s.status()).stasis_gear).toMatchObject([{ charges: 2 }]);
  });

  it('a Cryotank takes a Medical Tech Check: a failure costs the Action and nothing else', async () => {
    const s = await scene({ fight: true, rolled: true });
    ok(await s.next()); // the Doc's Turn
    ok(await s.hp('thug', 0));
    face = 3; // TECH 6 + 3 + 3 is the DV: a tie fails
    expect(ok(await s.stasis({ patient_id: s.ids.thug, gear: 'tank', combatant_id: s.ids.doc })).body).toMatchObject({ success: false, roll: 12, dv: 12 });
    expect((await s.row('thug')).stasis).toBeNull();
    await no(s.stasis({ patient_id: s.ids.thug, gear: 'tank', combatant_id: s.ids.doc }), ATTACK_ERRORS.USED);
    // Undone, the same dice come again
    const v = await s.view();
    ok(await post(`${s.at}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    face = 9;
    ok(await s.hp('thug', 0));
    expect(ok(await s.stasis({ patient_id: s.ids.thug, gear: 'tank', combatant_id: s.ids.doc })).body).toMatchObject({ success: false, roll: 12 });
  });

  it('trying it touches: whoever sleeps is awake again, also when it fails (#600)', async () => {
    const s = await scene({ fight: true });
    ok(await post(`${s.at}/combatants/${s.ids.thug}/condition`, { asleep: true }));
    face = 1;
    expect(ok(await s.stasis({ patient_id: s.ids.thug, gear: 'tank', combatant_id: s.ids.doc })).body).toMatchObject({ success: false });
    expect((await s.row('thug')).unconscious).toBe(false);
  });

  it('the character operates their own with their own numbers, also from the skills of the sheet', async () => {
    const s = await scene({ fight: true, role: 'Medtech', level: 4 });
    const item = s.own(SYN_TANK);
    ok(await s.hp('thug', 0));
    expect(ok(await s.stasis({ patient_id: s.ids.thug, item_id: item })).body).toMatchObject({ by: '[EXAMPLE] V', success: true, roll: 14, dv: 12 });
    expect(await s.row('thug')).toMatchObject({ stasis: { kind: 'tank', hp: 20, item }, unconscious: true });
    await no(s.stasis({ patient_id: s.ids.doc, item_id: item, willing: true }), STASIS_ERRORS.OCCUPIED);
    await no(request(app).post(`/api/inventory/${s.character}/sell`).send({ inventoryId: item, route: 'discard' }), STASIS_ERRORS.OCCUPIED);
  });

  it('a Medtech who became something else still can (#503)', async () => {
    const s = await scene({ fight: true, role: 'Solo', level: 4 });
    const item = s.own(SYN_TANK);
    ok(await s.hp('thug', 0));
    const gains = (n: number) => Array.from({ length: n }, () => ({}));
    await s.change({ role_ranks: [{ role: 'Medtech', gains: gains(4) }, { role: 'Solo', gains: gains(4) }] });
    expect(ok(await s.stasis({ patient_id: s.ids.thug, item_id: item })).body).toMatchObject({ by: '[EXAMPLE] V', success: true });
  });

  it('a helper who is not in the fight, with typed numbers up to their Rank where nobody entered one', async () => {
    const s = await scene();
    await no(s.stasis({ gear: 'tank', treater_id: s.npc, actor_tech: 6 }), STASIS_ERRORS.LEVEL, 400);
    await no(s.stasis({ gear: 'tank', treater_id: s.npc, actor_tech: 6, skill_level: 5 }), STASIS_ERRORS.LEVEL, 400);
    expect(ok(await s.stasis({ gear: 'tank', treater_id: s.npc, actor_tech: 6, skill_level: 4 })).body).toMatchObject({ success: true, roll: 15 });
    expect((await s.status()).stasis).toMatchObject({ kind: 'tank', healing: 2 });
    expect(await s.view()).toBeNull(); // no fight began
  });

  it('refusals cost no Action, no charge and no die', async () => {
    const s = await scene({ fight: true, rolled: true });
    const item = s.own(SYN_PUMP);
    const lamp = s.own(SYN_GEAR);
    vi.mocked(globalThis.crypto.getRandomValues).mockClear();
    await no(s.stasis({ patient_id: s.ids.thug, item_id: item, combatant_id: s.ids.doc }), STASIS_ERRORS.AWAKE);
    await no(s.stasis({ patient_id: s.ids.doc, item_id: item, combatant_id: s.ids.doc, willing: true }), STASIS_ERRORS.SELF);
    await no(s.stasis({ item_id: item }), STASIS_ERRORS.SELF);
    await no(s.stasis({ patient_id: s.ids.thug, item_id: item, willing: true }), STASIS_ERRORS.MEDTECH); // V is a Solo
    await no(s.stasis({ item_id: item, combatant_id: s.ids.thug }), STASIS_ERRORS.MEDTECH); // nobody knows their Role
    await no(s.stasis({ item_id: lamp, combatant_id: s.ids.doc }), STASIS_ERRORS.NOT_GEAR);
    expect((await s.stasis({ item_id: randomUUID(), combatant_id: s.ids.doc })).status).toBe(404);
    expect((await s.stasis({ patient_id: randomUUID(), item_id: item, combatant_id: s.ids.doc })).status).toBe(404);
    await no(s.stasis({ gear: 'pump', combatant_id: s.ids.doc, dv: 1 }), STASIS_ERRORS.INVALID, 400);
    await no(s.end(), STASIS_ERRORS.NOT_IN);
    load([SYN_GEAR]);
    try { await no(s.stasis({ gear: 'pump', combatant_id: s.ids.doc }), STASIS_ERRORS.NO_DATA); } finally { load(); }
    expect(vi.mocked(globalThis.crypto.getRandomValues)).not.toHaveBeenCalled();
    expect((await s.status()).stasis_gear).toMatchObject([{ charges: 2, occupied: false }]);
    expect((await s.row('doc')).turn_action).toBeNull();
    db.getDatabase().prepare(`UPDATE character_inventory SET item_data = '{"stasis_charges":0}' WHERE id = ?`).run(item);
    await no(s.stasis({ item_id: item, combatant_id: s.ids.doc }), STASIS_ERRORS.EMPTY);
    ok(await s.stasis({ gear: 'pump', combatant_id: s.ids.doc })); // held Actions: also outside the own Turn
    await no(s.stasis({ gear: 'pump', combatant_id: s.ids.doc }), STASIS_ERRORS.ALREADY);
  });

  it('refuel at the price of the text, and not over what it takes', async () => {
    const s = await scene();
    const item = s.own(SYN_PUMP);
    ok(await s.stasis({ item_id: item, treater_id: s.npc }));
    ok(await s.end());
    const refuel = (charges: number) => post('/api/game/stasis/refuel', { campaign_id: s.id, item_id: item, charges });
    const before = inventoryService.adjustBalance(s.character, 1000, 'test funds');
    await no(refuel(2), STASIS_ERRORS.FULL);
    expect(ok(await refuel(1)).body).toEqual({ charges: 2, balance: before - 40 });
    await no(refuel(1), STASIS_ERRORS.FULL);
    expect((await refuel(0)).status).toBe(400);
  });
});

describe('in stasis', () => {
  it('a Death Save that was due is not rolled, no later one either; out again at 0 HP the next Turn brings one', async () => {
    const s = await scene({ fight: true, rolled: true });
    await s.change({ hp: { current: 0, max: 40 } });
    for (let i = 0; i < 3; i++) ok(await s.next()); // V's Turn at 0 HP
    expect((await s.row('you')).death_save_due).toBe(true);
    ok(await s.stasis({ gear: 'pump', combatant_id: s.ids.doc }));
    expect((await s.row('you')).death_save_due).toBe(false);
    await no(post('/api/game/death-save', { campaign_id: s.id }), STASIS_ERRORS.SAVE);
    ok(await s.next());
    ok(await s.next());
    const { round } = await s.view();
    ok(await s.next()); // passed over, as somebody Unconscious
    expect([(await s.view()).round, (await s.view()).active_combatant_id]).toEqual([round! + 1, s.ids.doc]);
    expect((await world(s.id)).character!.dead).toBeUndefined();
    ok(await s.end({ patient_id: s.ids.you }));
    expect((await s.row('you')).unconscious).toBe(false);
    ok(await s.next());
    ok(await s.next());
    expect((await s.row('you')).death_save_due).toBe(true);
  });

  it('the device takes the hits: no HP, no armor, no injury; what is left over is lost, and at 0 HP they are out and it is broken', async () => {
    const s = await scene({ fight: true });
    const item = s.own(SYN_PUMP);
    ok(await s.stasis({ item_id: item, combatant_id: s.ids.doc }));
    face = 6;
    expect(ok(await s.attack('thug', 'you')).body).toMatchObject({ attack: { hit: true }, shield: { name: 'Chill Case', hp_before: 9, hp_after: 3, destroyed: false }, hp_after: 40 });
    expect((await s.status()).stasis).toMatchObject({ hp: 3 });
    // Two sixes would be a Critical Injury of somebody without a device around them
    expect(ok(await s.attack('thug', 'you', { weapon_damage: '3d6' })).body).toMatchObject({ shield: { hp_before: 3, hp_after: 0, excess_lost: 15, destroyed: true } });
    expect(await s.status()).toMatchObject({ stasis: null, unconscious: false, hp: { current: 40 }, critical_injuries: [], stasis_gear: [{ broken: true, occupied: false }] });
    expect(await s.row('you')).toMatchObject({ stasis: null, unconscious: false });
    await no(s.stasis({ item_id: item, combatant_id: s.ids.doc }), STASIS_ERRORS.BROKEN);
    ok(await post('/api/game/stasis/mend', { campaign_id: s.id, item_id: item }));
    await no(post('/api/game/stasis/mend', { campaign_id: s.id, item_id: item }), STASIS_ERRORS.NOT_BROKEN);
    ok(await s.stasis({ item_id: item, combatant_id: s.ids.doc }));
  });

  it('a row without room for the mark keeps the mark, and the hit lands', async () => {
    const s = await scene();
    const item = s.own(SYN_PUMP);
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ notes: 'x'.repeat(4060), stasis_charges: 1 }), item);
    ok(await s.stasis({ item_id: item, treater_id: s.npc }));
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 200, location: 'body' }));
    expect((await s.status()).stasis).toBeNull();
    expect(JSON.parse((db.getDatabase().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(item) as { item_data: string }).item_data)).toEqual({ stasis_charges: 0, stasis_broken: true });
  });

  it('a hit typed in meets it too, direct damage does not', async () => {
    const s = await scene({ fight: true });
    ok(await s.stasis({ gear: 'pump', combatant_id: s.ids.doc }));
    ok(await s.stasis({ patient_id: s.ids.thug, gear: 'tank', combatant_id: s.ids.doc, willing: true }));
    expect(ok(await post('/api/game/damage', { campaign_id: s.id, amount: 4, location: 'body' })).body).toMatchObject({ shield: { hp_after: 5 }, hp_after: 40 });
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 4 }));
    expect(await s.status()).toMatchObject({ hp: { current: 36 }, stasis: { hp: 5 } });
    const hit = (body: object) => post(`${s.at}/combatants/${s.ids.thug}/damage`, body);
    expect(ok(await hit({ amount: 6, location: 'head' })).body).toMatchObject({ shield: { hp_after: 14 } });
    ok(await hit({ amount: 3 }));
    expect(await s.row('thug')).toMatchObject({ hp: { current: 17 }, stasis: { hp: 14 } });
  });

  it('nobody gets hold of them, they do nothing, and a fall meets the device', async () => {
    const s = await scene({ fight: true });
    ok(await s.stasis({ gear: 'tank', combatant_id: s.ids.doc }));
    await no(post('/api/game/grab', { campaign_id: s.id, attacker_id: s.ids.thug, target_id: s.ids.you, in_reach: true, goal: 'hold' }), STASIS_ERRORS.INSIDE);
    expect((await s.attack('you', 'thug', { attack_kind: 'brawling', weapon_damage: undefined })).status).toBe(409);
    face = 4;
    expect(ok(await post('/api/game/fall', { campaign_id: s.id, distance: 8 })).body).toMatchObject({ landing: 'device', device: { hp_before: 20, hp_after: 16 }, hp_after: 40 });
    ok(await post('/api/game/hazard', { campaign_id: s.id, combatant_id: s.ids.you, hazard: 'electrocution' })); // a current too
    expect(await s.row('you')).toMatchObject({ hp: { current: 40 }, stasis: null });
  });

  it('no therapy in there', async () => {
    const s = await scene();
    ok(await s.stasis({ gear: 'tank', treater_id: s.npc, actor_tech: 8, skill_level: 4 }));
    await no(post(`/api/inventory/${s.character}/humanity/therapy`, { kind: 'standard', by: 'clinic' }), STASIS_ERRORS.OUT);
  });

  it('they can be stabilized inside, and Initiative does not begin a minute of its own', async () => {
    const s = await scene({ fight: true });
    await s.change({ hp: { current: 0, max: 40 } });
    ok(await s.stasis({ gear: 'pump', combatant_id: s.ids.doc }));
    ok(await post(`${s.at}/initiative`));
    ok(await s.end({ patient_id: s.ids.you }));
    expect(await s.row('you')).toMatchObject({ unconscious: false });
    ok(await s.next()); // the Doc's own Turn
    ok(await s.stasis({ gear: 'pump', combatant_id: s.ids.doc }));
    face = 9;
    ok(await post('/api/game/stabilize', { campaign_id: s.id, combatant_id: s.ids.thug, skill: 'First Aid', actor_tech: 8, skill_level: 6 }));
    expect(await s.status()).toMatchObject({ hp: { current: 1 }, stabilized: true, stasis: { kind: 'pump' } });
  });

  it('the days: a tank doubles the healing, a pump runs out and time stops there', async () => {
    const s = await scene();
    await s.change({ hp: { current: 10, max: 40 }, stabilized: true });
    ok(await s.stasis({ gear: 'tank', treater_id: s.npc, actor_tech: 8, skill_level: 4 }));
    await no(post('/api/game/rest', { campaign_id: s.id, pushed: true }), STASIS_ERRORS.PUSHED);
    expect(ok(await post('/api/game/rest', { campaign_id: s.id })).body).toMatchObject({ healed: 12 });
    ok(await s.end());
    ok(await s.stasis({ gear: 'pump', treater_id: s.npc }));
    ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 4 }));
    expect((await s.status()).stasis).toMatchObject({ hours: 20 });
    const { date } = (await request(app).get(`/api/game/character/${s.id}`)).body as { date?: string };
    const long = ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 100, ...(date ? { from: date } : {}) })).body;
    expect(long).toMatchObject({ stasis_over: 'Chill Case', stopped: true });
    expect((await s.status()).stasis).toBeNull();
  });

  it('is not exported, and not for another character', async () => {
    const s = await scene();
    ok(await s.stasis({ gear: 'pump', treater_id: s.npc }));
    expect(JSON.stringify(ok(await post(`/api/campaigns/${s.id}/export-character`), 201).body)).not.toContain('Chill Case');
    await campaignManager.assignCharacter(s.id, { ...(await world(s.id)).character!, name: '[EXAMPLE] W', stasis: undefined } as never);
    expect((await s.status()).stasis).toBeNull();
  });

  it('ends with a death', async () => {
    const s = await scene({ fight: true });
    ok(await s.stasis({ gear: 'pump', combatant_id: s.ids.doc }));
    const v = await combatService.getEncounterView(s.id);
    expect(v!.combatants.find((c) => c.kind === 'player')!.stasis).not.toBeNull();
    ok(await post('/api/game/fall', { campaign_id: s.id, fatal: true }));
    expect((await world(s.id)).character).not.toHaveProperty('stasis');
    expect(await s.row('you')).toMatchObject({ dead: true, stasis: null });
  });
});

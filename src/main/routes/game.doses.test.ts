// #539: poisons and drugs through the real app and SQLite (Core Rulebook PDF p.182). Invented [EXAMPLE] data.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, db, encounterService, gameDataService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { readJson, updateJson } from '../utils/json.js';
import { SYN_HAZARDS, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { DYING_ERRORS } from '../../shared/combat/dying.js';
import { DOSE_ERRORS, RESIST_SKILL } from '../../shared/combat/doses.js';
import { enemyOptions } from '../../shared/combat/enemyTurn.js';
import { HAZARD_ERRORS } from '../../shared/combat/hazards.js';
import type { DoseRequest } from '../../shared/combat/doses.js';
import type { CombatStatus, DoseResult, DrugEndResult, EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

const RESIST = { name: RESIST_SKILL, stat: 'WILL', category: 'body', description: '[EXAMPLE]' };
const load = (more: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    skills: [RESIST], ...more,
  } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { load(); });
/** What every die the test does not name shows. */
let face = 1;
beforeEach(() => { face = 1; vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => a.fill(face - 1)) as never); });
afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const no = async (res: PromiseLike<{ status: number; body: { error?: string } }>, text: string, status = 409) => { const r = await res; expect([r.status, r.body.error]).toEqual([status, text]); };
const file = (id: string) => path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(file(id), {} as WorldState, getDataDir());

/** V: WILL 5, no level in the Skill, 40 HP. The guard: WILL 4, 20 HP, body SP 2. */
async function scene({ fight = false, stats = {}, role = 'Solo' }: { fight?: boolean; stats?: object; role?: string } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Falls', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role, role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5, ...stats },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills: [], death_save: 6, critical_injuries: [],
  } as never);
  const at = `/api/game/encounter/${id}`;
  let guard = '';
  if (fight) {
    ok(await post('/api/game/encounter', { campaign_id: id }), 201);
    guard = ok(await post(`${at}/combatants`, { name: '[EXAMPLE] Guard', stats: { REF: 6, DEX: 6, BODY: 5, WILL: 4 }, skills: {}, hp_max: 20, armor: { head: { current: 0, max: 0 }, body: { current: 2, max: 2 } } }), 201).body.combatant.id;
  }
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const row = async () => (await view()).combatants.find((c) => c.id === guard)!;
  const dose = (more: object) => post('/api/game/dose', { campaign_id: id, ...more });
  const end = (more: object) => post('/api/game/dose/end', { campaign_id: id, ...more });
  /** With its dice named: the d10 of the check, then the damage. */
  const dice = (req: DoseRequest, ...d: number[]): Promise<DoseResult> => netrunningService.dose(id, req, () => { if (d.length === 0) throw new Error('one die too many'); return d.shift()!; });
  const change = (over: object) => updateJson<WorldState>(file(id), (s) => ({ ...s, character: { ...s.character!, ...over } as never }), {} as WorldState, getDataDir());
  return { id, guard, view, row, status, dose, end, dice, change };
}

describe('a poison', () => {
  it('is resisted with WILL and the Skill, and then does nothing', async () => {
    const s = await scene();
    // WILL 5, no level: 5 + 5 beats 9; a tie does not
    expect(await s.dice({ kind: 'poison', intensity: 'mild' }, 5)).toMatchObject({ combatant_id: null, check: { total: 10, dv: 9, passed: true } });
    expect((await s.status()).hp.current).toBe(40);
    const tie = await s.dice({ kind: 'poison', intensity: 'mild' }, 4, 3);
    expect(tie).toMatchObject({ check: { total: 9, passed: false }, damage: 3, hp_after: 37 });
    expect(encounterService.getActive(s.id)).toBeNull(); // no fight began
  });

  it('goes straight to HP: armor neither helps nor wears down, and no Critical Injury', async () => {
    const s = await scene({ fight: true });
    expect(await s.dice({ who: { id: s.guard }, kind: 'poison', intensity: 'deadly' }, 2, 4, 4, 4)).toMatchObject({ combatant_id: s.guard, damage: 12, hp_after: 8 });
    expect(await s.row()).toMatchObject({ hp: { current: 8 }, armor: { body: { current: 2 } }, critical_injuries: [] });
  });

  it('is no Attack for somebody at 0 HP, but ends a stabilization and says so', async () => {
    const s = await scene();
    await s.change({ hp: { current: 0, max: 40 }, stabilized: true, death_save_penalty: 1 });
    // Mortally Wounded: the check has its penalty
    const r = await s.dice({ kind: 'poison', intensity: 'mild' }, 5, 2);
    expect(r).toMatchObject({ check: { total: 6, applied_modifiers: [{ source: 'wound', value: -4 }] }, damage: 2, hp_after: 0, stabilization_lost: true });
    expect(await s.status()).toMatchObject({ stabilized: false, critical_injuries: [], death_save_penalty: 1 });
    expect((await world(s.id)).doses_done!.at(-1)!.text).toContain('no longer stabilized');
  });

  it('is not for a machine or a Defense of a NET Architecture', async () => {
    const s = await scene({ fight: true });
    ok(await post(`/api/game/encounter/${s.id}/combatants/${s.guard}/condition`, { machine: true })); // #600
    for (const kind of ['poison', 'drug']) await no(s.dose({ combatant_id: s.guard, kind, intensity: 'mild' }), DOSE_ERRORS.MACHINE);
    db.getDatabase().prepare("UPDATE encounter_combatants SET defense_spot = '' WHERE id = ?").run(s.guard);
    await no(s.dose({ combatant_id: s.guard, kind: 'poison', intensity: 'mild' }), HAZARD_ERRORS.DEFENSE);
    expect((await s.row()).hp!.current).toBe(20);
  });

  it('goes with the Turn when it is undone', async () => {
    const s = await scene({ fight: true });
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    ok(await s.dose({ kind: 'poison', intensity: 'strong' }));
    ok(await s.dose({ kind: 'drug', intensity: 'mild' }));
    expect([(await s.status()).hp.current, (await s.status()).drugged.length]).toEqual([38, 1]);
    const v = await s.view();
    ok(await post(`/api/game/encounter/${s.id}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect(await s.status()).toMatchObject({ hp: { current: 40 }, drugged: [] });
  });
});

describe('a drug', () => {
  const giggles = { intensity: 'mild', effect: '[EXAMPLE] Giggles' };
  it('stays in the character through the end of a fight, a rest and hours, until the table ends it', async () => {
    const s = await scene({ fight: true });
    expect((ok(await s.dose({ name: '[example] v', kind: 'drug', intensity: 'mild' })).body as DoseResult)).toMatchObject({ effect: giggles.effect, check: { passed: false } });
    expect((await s.view()).combatants.find((c) => c.kind === 'player')!.drugged).toEqual([giggles]);
    await no(s.dose({ kind: 'drug', intensity: 'mild' }), DOSE_ERRORS.ALREADY);
    ok(await s.dose({ kind: 'drug', intensity: 'deadly' })); // another one on top
    ok(await post(`/api/game/encounter/${s.id}/end`));
    ok(await post('/api/game/rest', { campaign_id: s.id }));
    ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 5 }));
    expect((await s.status()).drugged.map((d) => d.intensity)).toEqual(['mild', 'deadly']);
    expect((ok(await s.end({ intensity: 'mild' })).body as DrugEndResult).ended).toEqual([giggles]);
    await no(s.end({ intensity: 'mild' }), DOSE_ERRORS.NOT_ON);
    ok(await s.end({}));
    expect((await s.status()).drugged).toEqual([]);
    expect((await world(s.id)).character).not.toHaveProperty('drugged');
  });

  it('of an NPC is on their row, for the GM and for the model that plays them, and can be ended when they are down', async () => {
    const s = await scene({ fight: true });
    ok(await s.dose({ name: '[EXAMPLE] Guard', kind: 'drug', intensity: 'strong' }));
    expect((await s.row()).drugged).toEqual([{ intensity: 'strong', effect: '[EXAMPLE] Tells secrets' }]);
    const view = await s.view();
    const me = view.combatants.find((c) => c.kind === 'player')!;
    expect(enemyOptions(me, view.combatants, [], { handFree: true, arms: 2, taken: () => false }).targets[0].note).toContain('drugged: [EXAMPLE] Tells secrets');
    ok(await request(app).patch(`/api/game/encounter/${s.id}/combatants/${s.guard}`).send({ defeated: true }));
    await no(s.dose({ combatant_id: s.guard, kind: 'drug', intensity: 'mild' }), HAZARD_ERRORS.DOWN);
    load({ hazards: SYN_HAZARDS.filter((h) => h.kind !== 'drug') });
    try { ok(await s.end({ combatant_id: s.guard })); } finally { load(); }
    expect((await s.row()).drugged).toEqual([]);
  });

  it('is not for another character, and not for a copy in the Library', async () => {
    const s = await scene();
    ok(await s.dose({ kind: 'drug', intensity: 'mild' }));
    const copy = ok(await post(`/api/campaigns/${s.id}/export-character`), 201).body;
    expect(JSON.stringify(copy)).not.toContain('Giggles');
    await campaignManager.assignCharacter(s.id, { ...(await world(s.id)).character!, name: '[EXAMPLE] W', drugged: undefined } as never);
    expect((await s.status()).drugged).toEqual([]);
    expect(await world(s.id)).not.toHaveProperty('doses_done');
  });
});

it('every refusal comes before a die', async () => {
  const s = await scene({ fight: true });
  await no(s.dose({ kind: 'gas', intensity: 'mild' }), DOSE_ERRORS.INVALID, 400);
  await no(s.dose({ kind: 'poison', intensity: 'mild', dv: 1 }), DOSE_ERRORS.INVALID, 400);
  await no(s.end({ intensity: 'odd' }), DOSE_ERRORS.INVALID, 400);
  await no(s.dose({ name: '[EXAMPLE] Nobody', kind: 'poison', intensity: 'mild' }), HAZARD_ERRORS.WHO);
  load({ hazards: SYN_HAZARDS.filter((h) => h.kind !== 'drug') });
  try { await expect(s.dice({ kind: 'drug', intensity: 'mild' })).rejects.toThrow(DOSE_ERRORS.NO_DATA); } finally { load(); }
  const t = ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Blank', stats: { REF: 5 }, skills: {}, hp_max: 10, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } } }), 201).body.combatant.id;
  await expect(s.dice({ who: { id: t }, kind: 'poison', intensity: 'mild' })).rejects.toThrow(DOSE_ERRORS.STAT);
  await s.change({ dead: { at: 'x', cause: 'fall' } });
  await no(s.dose({ kind: 'poison', intensity: 'mild' }), DYING_ERRORS.DEAD);
  expect(await world(s.id)).not.toHaveProperty('doses_done');
});

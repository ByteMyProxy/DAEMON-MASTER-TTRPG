// #786: first aid by somebody in the fight is their Action (Core Rulebook PDF p.127-128, p.223-224). Invented [EXAMPLE] data.
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, campaignManager, db, encounterService, netrunningService } from '../server.js';
import { updateJson } from '../utils/json.js';
import path from 'path';
import { getDataDir } from '../utils/dataDir.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { AID_ERRORS } from '../../shared/combat/rules.js';
import type { EncounterView } from '../../shared/types/combat.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };

/** V: TECH 5, 10 of 40 HP (Seriously Wounded, DV 13); the medic: TECH 7, 9 of 20 HP (Seriously Wounded). Round 1. */
async function scene(hp = 10) {
  const id = (await post('/api/campaigns', { name: '[EXAMPLE] Aid', tone: 'gritty' })).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills: [{ name: 'First Aid', level: 6 }], death_save: 6, critical_injuries: [],
  } as never);
  await updateJson<{ character?: { hp: object } }>(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), (s) => ({ ...s, character: { ...s.character!, hp: { current: hp, max: 40 } } }), {}, getDataDir());
  await post('/api/game/encounter', { campaign_id: id });
  const at = `/api/game/encounter/${id}`;
  const add = async (name: string, more: object = {}) => (await post(`${at}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { REF: 5, DEX: 5, BODY: 5 }, hp_max: 20, ...more })).body.combatant.id as string;
  const medic = await add('Medic');
  await request(app).patch(`${at}/combatants/${medic}`).send({ hp_current: 9 });
  const view = async () => (await request(app).get(at)).body.encounter as EncounterView;
  const you = (await view()).combatants.find((c) => c.kind === 'player')!.id;
  encounterService.rollInitiative(id, { playerRef: 8, playerTerms: [] }, () => 5);
  const aid = (combatant_id: string | undefined, more: object = {}) => post('/api/game/stabilize', { campaign_id: id, skill: 'First Aid', skill_level: 6, combatant_id, ...more });
  const used = async (who: string) => (await view()).combatants.find((c) => c.id === who)!.turn_action !== null;
  return { id, at, you, medic, view, aid, used };
}

describe('POST /api/game/stabilize with combatant_id', () => {
  it("uses the character's own Action, with their own wounds", async () => {
    const s = await scene();
    const res = await s.aid(s.you);
    expect([res.status, res.body.dv, res.body.modifier]).toEqual([200, 13, -2]);
    expect(await s.used(s.you)).toBe(true);
    expect(await said(s.aid(s.you))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
  });

  it("an NPC's own wounds count, and it is their Action", async () => {
    const s = await scene();
    const res = await s.aid(s.medic, { actor_tech: 7 });
    expect([res.status, res.body.modifier]).toEqual([200, -2]);
    expect([await s.used(s.medic), await s.used(s.you)]).toEqual([true, false]);
    expect(await said(s.aid(s.medic, { actor_tech: 7 }))).toEqual([409, ATTACK_ERRORS.USED]);
  });

  it('what is stored counts, not what the request says (#531)', async () => {
    const s = await scene();
    // The server's dice come from crypto; a 4 is a 5 on a d10
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((buf) => { (buf as Uint8Array).fill(4); return buf; });
    await request(app).patch(`${s.at}/combatants/${s.medic}`).send({ stats: { REF: 5, DEX: 5, BODY: 5, TECH: 3 }, skills: { 'First Aid': 2 } });
    const theirs = await s.aid(s.medic, { actor_tech: 20, skill_level: 10 });
    expect([theirs.status, theirs.body.roll]).toEqual([200, 3 + 2 - 2 + 5]);
    expect((await s.aid(s.you, { skill_level: 10 })).body.roll).toBe(5 + 6 - 2 + 5);
    vi.restoreAllMocks();
    const t = await scene();
    await request(app).patch(`${t.at}/combatants/${t.medic}`).send({ stats: { REF: 5, DEX: 5, BODY: 5, TECH: 3 } });
    expect((await t.aid(t.medic)).status).toBe(200); // nothing to ask for
  });

  it('whose TECH it is has to be clear', async () => {
    const s = await scene();
    expect(await said(s.aid(s.you, { actor_tech: 7 }))).toEqual([400, AID_ERRORS.OWN_TECH]);
    expect(await said(s.aid(s.medic))).toEqual([400, AID_ERRORS.THEIR_TECH]);
    expect((await s.aid('nobody', { actor_tech: 7 })).status).toBe(400);
    expect((await s.aid('99999999-9999-4999-8999-999999999999', { actor_tech: 7 })).status).toBe(404);
  });

  it('a refused one costs nothing: nobody wounded, the helper out or down', async () => {
    const well = await scene(40);
    expect((await well.aid(well.you)).status).toBeGreaterThanOrEqual(400);
    expect((await well.aid(well.medic, { actor_tech: 7 })).status).toBeGreaterThanOrEqual(400);
    expect([await well.used(well.you), await well.used(well.medic)]).toEqual([false, false]);
    const s = await scene();
    await post(`${s.at}/combatants/${s.medic}/condition`, { unconscious: true });
    expect(await said(s.aid(s.medic, { actor_tech: 7 }))).toEqual([409, GRAPPLE_ERRORS.UNCONSCIOUS]);
    await post(`${s.at}/combatants/${s.medic}/condition`, { unconscious: false });
    await request(app).patch(`${s.at}/combatants/${s.medic}`).send({ defeated: true });
    expect(await said(s.aid(s.medic, { actor_tech: 7 }))).toEqual([409, AID_ERRORS.DEFEATED]);
    await request(app).patch(`${s.at}/combatants/${s.medic}`).send({ defeated: false });
    db.getDatabase().prepare("UPDATE encounter_combatants SET defense_spot = '' WHERE id = ?").run(s.medic);
    expect(await said(s.aid(s.medic, { actor_tech: 7 }))).toEqual([409, AID_ERRORS.DEFENSE]);
  });

  it('the character is meant when nobody is named', async () => {
    const s = await scene();
    expect((await s.aid(undefined)).status).toBe(200);
    expect(await s.used(s.you)).toBe(true);
    expect((await s.aid(s.medic, { actor_tech: 12 })).status).toBe(200); // a row's STAT goes to 20
    expect((await s.aid(undefined, { actor_tech: 12 })).status).toBe(400);
  });

  it('an NPC of the campaign who is not on the board helps too: no Action (#534)', async () => {
    const s = await scene();
    expect((await s.aid(undefined, { actor_tech: 7, treater_id: helperNpc(db, s.id) })).body.modifier).toBe(0);
    expect(await s.used(s.you)).toBe(false);
  });

  it('without a fight it still goes through the Meat Action, which a netrun counts', async () => {
    const s = await scene();
    await post(`${s.at}/end`);
    const meat = vi.spyOn(netrunningService, 'meatAction');
    expect((await s.aid(undefined)).status).toBe(200);
    expect(meat).toHaveBeenCalledTimes(1);
    expect((await s.aid(undefined, { actor_tech: 7, treater_id: helperNpc(db, s.id) })).status).toBe(200);
    expect(meat).toHaveBeenCalledTimes(1);
    meat.mockRestore();
  });
});

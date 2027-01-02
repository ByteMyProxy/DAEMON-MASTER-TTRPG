// #612: what street drugs do, through the real app and SQLite (Core Rulebook PDF p.228-230, p.358-359). Invented [EXAMPLE] drugs and values; the wording is the one the app reads.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, characterManager, combatService, db, gameDataService, inventoryService, llmClient, chatService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { readJson, updateJson } from '../utils/json.js';
import { freshDive, installKit } from '../services/netrunning/__fixtures__/dive.js';
import { SYNTHETIC_CORE, SYN_PROGRAM_CYBERDECK, synKey, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { RESIST_SKILL } from '../../shared/combat/doses.js';
import { HAZARD_ERRORS } from '../../shared/combat/hazards.js';
import { FLASH_ERRORS, NPC_DRUG_NOTE } from '../../shared/rules/drugEffects.js';
import type { CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

const P = 'For the duration of the Primary Effect, ';
const drug = (name: string, primary: string, secondary: string) => ({
  name, category: 'Street Drugs', cost: 20, availability: 'everyday',
  description: `Primary Effect: Lasts 4 Hours\n\n- ${primary}\n\nSecondary Effect (DV13):\n\n- If the user wasn't already addicted to ${name}, they are now.\n- ${secondary}`,
});
const gear = [...SYNTHETIC_CORE.gear,
  { name: 'Puffer', category: 'Tools', cost: 50, availability: 'premium', description: '[EXAMPLE] As an Action, gives a single dose of a desired drug to a willing target. A User can also try to use it as a Melee Weapon Attack on an unwilling target.' },
  drug('Veil', `User takes 1d6 Humanity Loss upon taking a dose, which is returned if the user isn't affected by Veil's Secondary Effect.\n- ${P}the user ignores the effects of the Seriously Wounded Wound State.`,
    'While addicted, unless the user is currently experiencing the Primary Effect of Veil, their REF is lowered by 3 points.'),
  drug('Prism', `${P}the GM will occasionally tell you when you are "flashing out," meaning you hum. You lose your ability to do an Action on a Turn while in this state.`, '[EXAMPLE] User hums.'),
  drug('Spark', `${P}the user's INT increases by 3 points. This can raise your INT above 8.`, 'While addicted, their INT is lowered by 1 point.'),
  drug('Froth', `${P}this gives the user +3 to the following Skills: Brawling, Perception, and Evasion.`, 'While addicted, the user feels flat and has -1 to the following Skills: Brawling, Perception, and Evasion.'),
  drug('Zip', `${P}the user's REF increases by 2 points.`, 'While addicted, their REF is lowered by 4 points, unless the user is currently experiencing the Primary Effect of Zip.'),
];
const skill = (name: string, stat: string) => ({ name, stat, category: 'body', description: '[EXAMPLE]' });
const SKILLS = [skill('Brawling', 'DEX'), skill('Evasion', 'DEX'), skill('Perception', 'INT'), skill('Stealth', 'DEX'), skill('Handgun', 'REF'), skill(RESIST_SKILL, 'WILL')];
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { gear, skills: [...SYNTHETIC_CORE.skills.filter((k: { name: string }) => !SKILLS.some((s) => s.name === k.name)), ...SKILLS] } as never);
  gameDataService.reloadGameData();
});
/** What every die shows. */
let face = 5;
beforeEach(() => { face = 5; vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => a.fill(face - 1)) as never); });
afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const no = async (res: PromiseLike<{ status: number; body: { error?: string } }>, text: string, status = 409) => { const r = await res; expect([r.status, r.body.error]).toEqual([status, text]); };
const file = (id: string) => path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids

/** V: REF 8, INT 5, WILL 5 and no level in the resistance: a d10 of 5 makes 10 and fails DV 13, 9 passes. EMP 5. */
async function scene(more: object = {}, stats: object = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Effects', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5, ...stats },
    hp: { current: 40, max: 40 }, humanity: 40, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Brawling', stat: 'DEX', level: 4 }], death_save: 6, critical_injuries: [], ...more,
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 9000, 'test funds');
  const buy = (name: string, quantity = 1) => inventoryService.checkout(c, [{ itemKey: `gear:${name.toLowerCase()}`, quantity }], 'street').items[0].id;
  buy('Puffer');
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const world = () => readJson<WorldState>(file(id), {} as WorldState, getDataDir());
  const change = (over: object) => updateJson<WorldState>(file(id), (s) => ({ ...s, character: { ...s.character!, ...over } as never }), {} as WorldState, getDataDir());
  const on = (...names: string[]) => change({ street_drugs: names.map((name) => ({ name, hours_left: 4 })) });
  const given = async (name: string) => ok(await post('/api/game/street-drug', { campaign_id: id, name })).body.dosed as { humanity?: number };
  const pass = async (hours: number) => ok(await post('/api/game/pass-time', { campaign_id: id, hours })).body.living.map((e: { name?: string }) => e.name) as string[];
  const stored = async () => (await characterManager.get(c))!.data as unknown as { humanity: number; gm_controlled?: boolean; addictions?: string[] };
  /** Humanity of the sheet and of the world state, and who plays them. */
  const humanity = async () => {
    const [row, now] = [await stored(), (await world()).character as unknown as { humanity: number; gm_controlled?: boolean }];
    expect([now.humanity, now.gm_controlled]).toEqual([row.humanity, row.gm_controlled]);
    return row.humanity;
  };
  const roll = async (body: object) => ok(await post('/api/game/roll', { campaign_id: id, skill: 4, dv: 15, ...body })).body;
  return { id, c, buy, status, world, change, on, given, pass, stored, humanity, roll };
}
type Scene = Awaited<ReturnType<typeof scene>>;

async function fight(s: Scene, npc: object = {}) {
  ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
  const at = `/api/game/encounter/${s.id}`;
  const guard = ok(await post(`${at}/combatants`, { name: '[EXAMPLE] Guard', stats: { REF: 1, DEX: 3, BODY: 6, WILL: 4, INT: 4 }, skills: {}, hp_max: 90, ...npc }), 201).body.combatant.id as string;
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const e = await view();
  const player = e.combatants.find((x) => x.kind === 'player')!.id;
  const row = async (id: string) => (await view()).combatants.find((x) => x.id === id)!;
  const punch = (by: string, target: string, more: object = {}) => post('/api/game/attack', { campaign_id: s.id, encounter_id: e.id, attacker_id: by, target_id: target, attack_kind: 'brawling', in_reach: true, ...more });
  const next = async () => { const v = await view(); ok(await post(`${at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
  const flash = (body: object) => post('/api/game/flash-out', { campaign_id: s.id, ...body });
  return { at, e, guard, player, view, row, punch, next, flash };
}
const DRUGGED = { source: 'drug', label: 'Froth', value: 3 };

describe('STATs', () => {
  it('a raised REF counts in checks, Initiative and the status; above 8 too', async () => {
    const s = await scene();
    await s.on('Zip', 'Spark');
    expect((await s.status()).effective_stats).toMatchObject({ REF: 10, INT: 8, DEX: 6 });
    expect(await s.roll({ stat_name: 'REF', skill_name: 'Handgun' })).toMatchObject({ stat: 10, base_stat: 8 });
    expect(await s.roll({ stat_name: 'INT', skill_name: 'Perception' })).toMatchObject({ stat: 8 });
    const f = await fight(s);
    ok(await post(`${f.at}/initiative`));
    expect((await f.row(f.player)).initiative).toBe(15);
    expect((await s.status()).drug_effects.stats).toHaveLength(2);
  });

  it('an addiction lowers it: for one drug only without it, for another always, and it begins when the drug wears off', async () => {
    const s = await scene({ addictions: ['Spark'] });
    expect((await s.status()).effective_stats.INT).toBe(4);
    await s.on('Spark');
    expect((await s.status()).effective_stats.INT).toBe(7);
    await s.on('Zip');
    expect((await s.status()).effective_stats.REF).toBe(10);
    expect((await s.pass(4))[0]).toContain('Addicted to Zip until therapy.');
    expect((await s.status()).effective_stats.REF).toBe(4);
    await s.on('Zip');
    expect((await s.status()).effective_stats.REF).toBe(10);
  });

  it('the limit for dodging a bullet, both ways', async () => {
    const low = await scene({}, { REF: 6 });
    const f = await fight(low);
    expect((await f.row(f.player)).can_dodge).toBe(false);
    await low.on('Zip');
    expect((await f.row(f.player)).can_dodge).toBe(true);
    const high = await scene({ addictions: ['Veil'] });
    const g = await fight(high);
    expect((await g.row(g.player)).can_dodge).toBe(false);
    await high.on('Veil');
    expect((await g.row(g.player)).can_dodge).toBe(true);
  });

  it('a bullet is dodged only on the drug', async () => {
    const s = await scene({ addictions: ['Spark'] }, { REF: 6 });
    await s.on('Zip');
    const f = await fight(s);
    const shot = { campaign_id: s.id, encounter_id: f.e.id, attacker_id: f.guard, target_id: f.player, attack_kind: 'ranged', weapon_type: 'Pistol', weapon_skill: 'Handgun', weapon_damage: '2d6', distance: 5, dodge: true };
    expect(ok(await post('/api/game/attack', shot)).body.defense).toMatchObject({ mode: 'dodge', stat: 6 });
    await s.change({ street_drugs: [] });
    expect((await post('/api/game/attack', shot)).status).toBe(409);
  });

  it('INT in a vacuum is what is left with the drug', async () => {
    const s = await scene({}, { INT: 2 });
    await s.on('Spark');
    face = 3;
    const f = await fight(s, { stats: { REF: 1, DEX: 3, BODY: 6, INT: 4 } });
    ok(await post('/api/game/hazard', { campaign_id: s.id, combatant_id: f.player, hazard: 'vacuum', out_of_breath: true }));
    ok(await post(`${f.at}/initiative`));
    await f.next(); await f.next();
    expect([(await s.status()).dead, (await s.status()).effective_stats.INT]).toEqual([null, 2]);
  });
});

describe('Skills and wounds', () => {
  it('a Skill Check, the character\'s side of an opposed one, a Grab; never an attack, Evasion in a defense or an NPC', async () => {
    const s = await scene({ addictions: ['Froth'] });
    await s.on('Froth');
    const both = [DRUGGED, { source: 'drug', label: 'Addicted: Froth', value: -1 }];
    expect((await s.roll({ stat_name: 'INT', skill_name: 'Perception' })).applied_modifiers).toEqual(both);
    expect((await s.roll({ stat_name: 'DEX', skill_name: 'Stealth' })).applied_modifiers).toEqual([]);
    const f = await fight(s);
    const against = await s.roll({ dv: undefined, stat_name: 'INT', skill_name: 'Perception', opposed: { side: 'attacker', player_skill: 'Perception', opponent_id: f.guard, skill: 'Perception', stat: 'INT' } });
    expect([against.applied_modifiers, against.opposed.opponent.modifier]).toEqual([both, 0]);
    const hit = ok(await f.punch(f.player, f.guard)).body;
    const back = ok(await f.punch(f.guard, f.player)).body;
    for (const side of [hit.attack, hit.defense, back.attack, back.defense]) expect(JSON.stringify(side.applied_modifiers ?? [])).not.toContain('"drug"');
    const grab = ok(await post('/api/game/grab', { campaign_id: s.id, attacker_id: f.player, target_id: f.guard, in_reach: true, goal: 'hold' })).body;
    expect(JSON.stringify(grab.attacker ?? grab.roll ?? grab)).toContain('"Froth"');
  });

  it('Seriously Wounded costs nothing in a check, an attack and a NET check; Mortally Wounded does', async () => {
    const s = await scene({ hp: { current: 12, max: 40 }, role: 'Netrunner' });
    await s.on('Veil');
    const ignored = { source: 'wound', label: 'Seriously Wounded (ignored)', value: 0 };
    expect(await s.status()).toMatchObject({ wound_state: 'serious', wound_ignored: true, wound_penalty: 0 });
    expect((await s.roll({ stat_name: 'DEX', skill_name: 'Stealth' })).applied_modifiers).toEqual([ignored]);
    expect(ok(await post(`/api/netrunning/abilities/scanner/${s.id}`, {})).body.roll.applied_modifiers).toEqual([ignored]);
    const f = await fight(s);
    expect(ok(await f.punch(f.player, f.guard)).body.attack.applied_modifiers).toEqual([ignored]);
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 50 }));
    expect(await s.status()).toMatchObject({ wound_ignored: false, wound_penalty: -4 });
  });

  it('a client cannot claim a drug', async () => {
    const s = await scene();
    await no(post('/api/game/roll', { campaign_id: s.id, skill: 4, stat_name: 'INT', dv: 9, modifiers: [{ source: 'drug', label: 'x', value: 5 }] }), 'Invalid modifiers', 400);
  });
});

describe('Humanity', () => {
  it('each dose takes some; it comes back when the character resists, all of it at once', async () => {
    const s = await scene();
    const veil = s.buy('Veil', 2);
    const first = ok(await post('/api/game/street-drug', { campaign_id: s.id, item_id: veil })).body.dosed;
    expect([first.humanity, await s.humanity()]).toEqual([5, 35]);
    face = 3;
    await s.given('Veil');
    expect([await s.humanity(), (await s.status()).street_drugs]).toMatchObject([32, [{ name: 'Veil', hours_left: 8, humanity: 8 }]]);
    face = 9;
    expect(await s.pass(8)).toEqual([expect.stringMatching(/resisted\. 8 Humanity comes back\.$/)]);
    expect([await s.humanity(), (await s.stored()).addictions]).toEqual([40, undefined]);
  });

  it.each([
    ['not resisted', {}, 1, 35], ['addicted before, not resisted', { addictions: ['Veil'] }, 1, 35],
    ['addicted before, but resisted', { addictions: ['Veil'] }, 9, 40], ['the list on the sheet is full', { addictions: Array.from({ length: 20 }, (_, i) => `[EXAMPLE] ${i}`) }, 1, 35],
  ])('%s', async (_, more, die, left) => {
    const s = await scene(more);
    await s.given('Veil');
    face = die;
    expect((await s.pass(4))[0]).toContain(left === 40 ? '5 Humanity comes back' : '5 Humanity stays lost');
    expect([await s.humanity(), (await s.stored()).addictions]).toEqual([left, (more as { addictions?: string[] }).addictions ?? ['Veil']]);
  });

  it('a rest settles it too; in the year after therapy it stays lost', async () => {
    const s = await scene();
    await s.given('Veil');
    face = 9;
    ok(await post('/api/game/rest', { campaign_id: s.id }));
    expect(await s.humanity()).toBe(40);
    face = 5;
    await s.given('Veil');
    const c = (await characterManager.get(s.c))!;
    db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify({ ...c.data, addiction_recovery: [{ name: 'Veil', hours_left: 900 }] }), s.c);
    face = 9;
    expect((await s.pass(4))[0]).toContain('5 Humanity stays lost');
    expect(await s.humanity()).toBe(35);
  });

  it('below 0 the GM plays them, until it comes back: by time, a rest, or on the table\'s word', async () => {
    for (const over of ['pass', 'rest', 'end'] as const) {
      const s = await scene({ humanity: 2 });
      face = 5;
      await s.given('Veil');
      expect([await s.humanity(), (await s.stored()).gm_controlled]).toEqual([-3, true]);
      face = 9;
      if (over === 'end') expect(ok(await post('/api/game/street-drug/end', { campaign_id: s.id, name: 'veil' })).body.ended).toMatchObject({ drug: 'Veil', humanity: 5 });
      else if (over === 'rest') ok(await post('/api/game/rest', { campaign_id: s.id }));
      else await s.pass(4);
      expect([await s.humanity(), (await s.stored()).gm_controlled ?? false]).toEqual([2, false]);
    }
  });

  it('only what was really lost is at stake, and no more than the maximum comes back', async () => {
    const s = await scene({ humanity: -97 });
    expect(await s.given('Veil')).toMatchObject({ humanity: 3 });
    expect([await s.humanity(), (await s.status()).street_drugs[0].humanity]).toEqual([-100, 3]);
    await s.given('Veil');
    expect((await s.status()).street_drugs[0].humanity).toBe(3);
    const t = await scene({ humanity: 49 });
    await t.change({ street_drugs: [{ name: 'Veil', hours_left: 4, humanity: 900 }] });
    ok(await post('/api/game/street-drug/end', { campaign_id: t.id, name: 'Veil' }));
    expect(await t.humanity()).toBe(50);
  });

  it('an NPC loses none the app knows; a campaign without a sheet settles it at the table; a sheet without EMP is refused before the dose', async () => {
    const s = await scene();
    const veil = s.buy('Veil', 2);
    const f = await fight(s);
    const dosed = ok(await post('/api/game/street-drug', { campaign_id: s.id, item_id: veil, patient_id: f.guard })).body.dosed;
    expect([dosed.humanity, await s.humanity()]).toEqual([undefined, 40]);
    const c = (await characterManager.get(s.c))!;
    db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify({ ...c.data, stats: { ...c.data.stats, EMP: undefined } }), s.c);
    expect((await post('/api/game/street-drug', { campaign_id: s.id, item_id: veil })).status).toBe(400);
    expect([inventoryService.getInventory(s.c).find((r) => r.id === veil)?.quantity, (await s.status()).street_drugs]).toEqual([1, []]);
    db.getDatabase().prepare('UPDATE characters SET campaign_id = NULL WHERE id = ?').run(s.c);
    expect(await s.given('Veil')).toMatchObject({ humanity: '1d6' });
  });

  it('hours pass also for a sheet that lost its EMP meanwhile', async () => {
    const s = await scene();
    await s.given('Veil');
    const c = (await characterManager.get(s.c))!;
    db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify({ ...c.data, stats: { ...c.data.stats, EMP: undefined } }), s.c);
    face = 9;
    expect((await s.pass(4))[0]).toContain('5 Humanity stays lost');
  });

  it('is back after an undo of the Turn and after a restored snapshot', async () => {
    const s = await scene();
    const veil = s.buy('Veil', 2);
    ok(await post('/api/sessions/snapshots', { campaign_id: s.id, name: '[EXAMPLE]' }), 201);
    const f = await fight(s);
    ok(await post(`${f.at}/initiative`));
    ok(await post('/api/game/street-drug', { campaign_id: s.id, item_id: veil }));
    expect(await s.humanity()).toBe(35);
    const v = await f.view();
    ok(await post(`${f.at}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect([await s.humanity(), (await s.status()).street_drugs]).toEqual([40, []]);
    await s.given('Veil');
    const saved = (await request(app).get(`/api/sessions/snapshots/${s.id}`)).body[0].id as string;
    ok(await post(`/api/sessions/snapshots/${s.id}/${saved}/restore`));
    expect([await s.humanity(), (await s.status()).street_drugs]).toEqual([40, []]);
  });
});

describe('flashing out', () => {
  it('costs the Action of this Turn while it is free, else that of the next one, each once', async () => {
    const s = await scene();
    await s.on('Prism');
    const f = await fight(s);
    ok(await post(`${f.at}/initiative`));
    expect((await f.view()).active_combatant_id).toBe(f.player);
    const r = ok(await f.flash({ combatant_id: f.player })).body;
    expect([r.flashed, r.encounter.combatants.find((c: { id: string }) => c.id === f.player).no_action]).toEqual([{ name: '[EXAMPLE] V', now: true }, true]);
    expect((await f.punch(f.player, f.guard)).status).toBe(409);
    await no(f.flash({ name: '[EXAMPLE] V' }), FLASH_ERRORS.LOST);
    await f.next(); await f.next();
    expect((await f.row(f.player)).no_action).toBe(false);
    ok(await f.punch(f.player, f.guard));
    expect(ok(await f.flash({ name: '[EXAMPLE] V' })).body.flashed.now).toBe(false);
    await no(f.flash({ combatant_id: f.player }), FLASH_ERRORS.LOST);
    await f.next(); await f.next();
    expect((await f.row(f.player)).no_action).toBe(true);
    await f.next(); await f.next();
    expect((await f.row(f.player)).no_action).toBe(false);
  });

  it('after a NET Action it is the next Turn\'s', async () => {
    const s = await scene({ role: 'Netrunner' });
    await s.on('Prism');
    const f = await fight(s);
    installKit(db, s.c);
    inventoryService.checkout(s.c, [{ itemKey: synKey('programs', SYN_PROGRAM_CYBERDECK), quantity: 1 }] as never, 'street');
    await freshDive(netrunningService, getDataDir(), s.id);
    ok(await post(`${f.at}/initiative`));
    ok(await post(`/api/netrunning/abilities/pathfinder/${s.id}`, {}));
    expect(ok(await f.flash({ combatant_id: f.player })).body.flashed.now).toBe(false);
  });

  it('an NPC by what is in them; nobody without a cause, a fight, or on their feet; a strict request', async () => {
    const s = await scene();
    await no(post('/api/game/flash-out', { campaign_id: s.id, name: '[EXAMPLE] V' }), FLASH_ERRORS.NOT_IN_FIGHT);
    const f = await fight(s);
    await no(f.flash({ combatant_id: f.player }), FLASH_ERRORS.NO_CAUSE);
    await no(f.flash({ combatant_id: f.guard }), FLASH_ERRORS.NO_CAUSE);
    db.getDatabase().prepare(`UPDATE encounter_combatants SET conditions = '{"street_drugs":[{"name":"Prism","hours_left":4}]}' WHERE id = ?`).run(f.guard);
    expect(ok(await f.flash({ combatant_id: f.guard })).body.flashed).toEqual({ name: '[EXAMPLE] Guard', now: false });
    ok(await request(app).patch(`${f.at}/combatants/${f.guard}`).send({ defeated: true }));
    await no(f.flash({ combatant_id: f.guard }), HAZARD_ERRORS.DOWN);
    await s.on('Prism');
    for (const body of [{}, { name: '' }, { name: 7 }, { combatant_id: 'x' }, { combatant_id: f.player, name: 'V' }, { combatant_id: f.player, more: 1 }]) await no(f.flash(body), FLASH_ERRORS.INVALID, 400);
    await s.change({ dead: { at: 'x', cause: 'fall' } });
    expect((await f.flash({ combatant_id: f.player })).status).toBe(409);
  });
});

it('the GM reads what the app applies, and what it does not for NPCs', async () => {
  const s = await scene({ addictions: ['Spark'] });
  await s.change({ street_drugs: [{ name: 'Prism', hours_left: 4, humanity: 7 }] });
  const f = await fight(s);
  db.getDatabase().prepare(`UPDATE encounter_combatants SET conditions = '{"street_drugs":[{"name":"Zip","hours_left":4},{"name":"Prism","hours_left":4}]}' WHERE id = ?`).run(f.guard);
  const session = (await post('/api/sessions/start', { campaign_id: s.id })).body.id as string;
  vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
  vi.spyOn(llmClient, 'completeStream').mockImplementation((_s, _u, onChunk) => ({
    promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
  }));
  const prompt = vi.spyOn(chatService, 'buildSystemPrompt');
  await post(`/api/chat/${s.id}/message`, { session_id: session, content: 'I look around.' });
  const world = JSON.parse(prompt.mock.calls[0][3] as string);
  expect(world.character.street_drugs).toEqual([{ name: 'Prism', hours_left: 4 }]);
  expect(world.character.drug_effects.applied_by_the_app).toEqual(['INT -1 (addicted to Spark)']);
  expect(world.character.drug_effects.flashing_out).toContain('"drug.flash"');
  expect(world.combat).toMatchObject({ on_street_drugs: [{ name: '[EXAMPLE] Guard', on: ['Zip', 'Prism'], effects: ['REF +2 (Zip)', expect.stringContaining('Flashes out')], flashing_out: expect.stringContaining('{"field":"drug.flash","value":"[EXAMPLE] Guard"}') }], on_street_drugs_note: NPC_DRUG_NOTE });
  expect(combatService.drugsNow({ character: undefined } as never).stats).toEqual([]);
});

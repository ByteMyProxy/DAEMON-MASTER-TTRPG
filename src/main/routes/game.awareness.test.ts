// #505: Combat Awareness of a Solo through the real app and SQLite (Core Rulebook PDF p.147, FAQ p.9). Invented [EXAMPLE] costs and data.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, chatService, combatService, db, gameDataService, inventoryService, llmClient, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { updateJson } from '../utils/json.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { installKit } from '../services/netrunning/__fixtures__/dive.js';
import { SYNTHETIC_CORE, SYN_PROGRAM_CYBERDECK, SYN_RANGE_TABLE, SYN_ROLE_ABILITIES, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { AWARENESS_ERRORS, type Split } from '../../shared/rules/combatAwareness.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { ROLE_RANK_ERRORS } from '../../shared/rules/roleRanks.js';
import type { AreaAttackRequest, AttackRequest } from '../services/combat/CombatService.js';
import type { RollModifier } from '../../shared/dice/modifiers.js';
import type { EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

const gun = (name: string, more: object = {}) => ({ name, type: 'ranged', skill: 'Handgun', damage: '2d6', rof: 2, hands: 1, ammo_type: 'rifle', cost: 50, availability: 'costly', description: '[EXAMPLE] invented.', ...more });
const skill = (name: string, stat: string) => ({ name, stat, category: 'awareness', description: 'A synthetic skill.' });
const NAMES = /^(Stealth|Perception|Human Perception|Concentration|Autofire)$/;
const seed = (over: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [gun('Tin Pistol'), gun('Grenade Launcher', { skill: 'Heavy Weapons', rof: 1, hands: 2, ammo_type: 'grenade' }), gun('Tin Rifle', { rof: 1, alt_fire: { autofire: 4, suppressive_fire: true, shotgun_shell: true } }),
      gun('Tin Knife', { type: 'melee', skill: 'Melee Weapon', melee_class: 'light', ammo_type: undefined })],
    skills: [...SYNTHETIC_CORE.skills.filter((s: { name: string }) => !NAMES.test(s.name)), skill('Stealth', 'DEX'), skill('Perception', 'INT'), skill('Human Perception', 'EMP'), skill('Concentration', 'WILL'), skill('Autofire', 'REF')],
    'range-table': [...SYN_RANGE_TABLE, { name: '[EXAMPLE] Grenade range', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 60, dv: 10 }] }, ...['Tin Pistol', 'Tin Rifle'].flatMap((weapon) => ['single', 'autofire'].map((mode) => ({ name: `[EXAMPLE] ${weapon} ${mode}`, mode, weapon, bands: [{ from: 0, to: 60, dv: 10 }] })))],
    ...over,
  } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { seed(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const ranks = (...list: [string, number][]) => list.map(([role, n]) => ({ role, gains: Array.from({ length: n }, () => ({})) }));
const own = (terms: RollModifier[] | undefined) => (terms ?? []).filter((t) => t.source === 'role').map((t) => [t.label, t.value]);
const AIM = ['Sharp Beak', 2];
const five = () => 5;

async function scene({ role_ranks = ranks(['Solo', 8]), more = {} as object, fight = true } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Points', tone: 'gritty' }), 201).body.id as string;
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  const last = role_ranks.at(-1);
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: last?.role ?? 'Solo', role_ability_rank: last?.gains.length, role_ranks,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Handgun', level: 4, stat: 'REF' }, { name: 'Autofire', level: 4, stat: 'REF' }, { name: 'Perception', level: 2, stat: 'INT' }], death_save: 6, critical_injuries: [], ip: 5000, ...more,
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const file = path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
  const world = () => JSON.parse(fs.readFileSync(file, 'utf8')) as WorldState & { character: Record<string, unknown> };
  const change = (run: (w: ReturnType<typeof world>) => void) => updateJson<WorldState>(file, (w) => { run(w as never); return w; }, {} as never, getDataDir());
  const stored = () => (JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(c) as { data: string }).data) as { combat_awareness?: unknown }).combat_awareness;
  const split = (s: unknown) => request(app).put(`/api/inventory/${c}/combat-awareness`).send({ split: s as Split });
  const at = `/api/game/encounter/${id}`;
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const carry = (name: string) => { const row = inventoryService.checkout(c, [{ itemKey: `weapons:${name}`, quantity: 1 }] as never, 'street').items[0].id; inventoryService.setEquipped(c, row, true); return row; };
  const [pistol, knife] = ['tin pistol', 'tin knife'].map(carry);
  let player = '', npc = '';
  if (fight) {
    ok(await post('/api/game/encounter', { campaign_id: id }), 201);
    npc = ok(await post(`${at}/combatants`, { name: '[EXAMPLE] Ganger', stats: { INT: 5, REF: 6, DEX: 6, WILL: 5, BODY: 5 }, skills: { Stealth: 2, Perception: 2, Handgun: 2 }, hp_max: 200 }), 201).body.combatant.id;
    player = (await view()).combatants.find((x) => x.kind === 'player')!.id;
  }
  const next = async () => { const v = await view(); return ok(await post(`${at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })).body.encounter as EncounterView; };
  /** Initiative, and then the Turns until it is `who`'s. */
  const turnOf = async (who: string) => { if ((await view()).round === null) ok(await post(`${at}/initiative`)); while ((await view()).active_combatant_id !== who) await next(); };
  const attack = async (attackerId: string, targetId: string, attackKind: AttackRequest['attackKind'], more: Partial<AttackRequest> = {}) => combatService.resolveAttack(id, {
    encounterId: (await view()).id, attackerId, targetId, attackKind, location: 'body', dodge: false, modifiers: [], ...(attackKind === 'ranged' ? { distance: 5 } : {}),
    ...(attackerId !== player ? { weaponName: attackKind === 'melee' ? 'Tin Knife' : 'Tin Pistol' } : attackKind === 'melee' ? { weaponInventoryId: knife } : attackKind === 'ranged' ? { weaponInventoryId: pistol } : {}), ...more,
  } as AttackRequest, five);
  const area = async (more: Partial<AreaAttackRequest>) => combatService.areaAttack(id, { encounterId: (await view()).id, attackerId: player, targets: [{ id: npc }], modifiers: [], ...more } as AreaAttackRequest, five);
  return { id, c, at, player, npc, pistol, knife, world, change, stored, split, view, carry, next, turnOf, attack, area };
}

describe('a split', () => {
  it('goes by the rank and the costs of the book, and a refusal changes nothing', async () => {
    const s = await scene({ role_ranks: ranks(['Solo', 5]), fight: false });
    expect(ok(await s.split({ precision: 2, detection: 1, fumble: 0 })).body).toEqual({ combat_awareness: { rank: 5, split: { precision: 2, detection: 1 }, spent: 5 } });
    expect(s.stored()).toEqual({ precision: 2, detection: 1 });
    for (const [bad, status, error] of [
      [{ precision: 2, detection: 2 }, 400, AWARENESS_ERRORS.TOO_MANY], [{ fumble: 2 }, 400, AWARENESS_ERRORS.MAXIMUM], [{ luck: 1 }, 400, AWARENESS_ERRORS.INVALID], [{ initiative: '1' }, 400, AWARENESS_ERRORS.INVALID],
      [[1], 400, AWARENESS_ERRORS.INVALID], [null, 400, AWARENESS_ERRORS.INVALID], [{ detection: 1, precision: 2 }, 409, AWARENESS_ERRORS.SAME],
    ] as const) expect(await said(s.split(bad)), JSON.stringify(bad)).toEqual([status, error]);
    expect(await said(request(app).put(`/api/inventory/${s.c}/combat-awareness`).send({ split: {}, rank: 10 }))).toEqual([400, AWARENESS_ERRORS.INVALID]);
    expect(s.stored()).toEqual({ precision: 2, detection: 1 });
    ok(await s.split({}));
    expect(s.stored()).toEqual({});
  });

  it('is for a Solo with a rank, an older Role too, and needs the book', async () => {
    const media = await scene({ role_ranks: ranks(['Media', 6]), fight: false });
    expect(await said(media.split({ detection: 1 }))).toEqual([400, AWARENESS_ERRORS.NOT_A_SOLO]);
    const both = await scene({ role_ranks: ranks(['Solo', 4], ['Media', 1]), fight: false });
    expect(await said(both.split({ detection: 5 }))).toEqual([400, AWARENESS_ERRORS.TOO_MANY]);
    ok(await both.split({ detection: 4 }));
    const unset = await scene({ role_ranks: [], fight: false });
    expect(await said(unset.split({ detection: 1 }))).toEqual([409, ROLE_RANK_ERRORS.NOT_SET]);
    try {
      seed({ 'role-abilities': SYN_ROLE_ABILITIES.filter((r) => r.kind !== 'awareness') });
      expect(await said(both.split({ detection: 1 }))).toEqual([409, AWARENESS_ERRORS.NO_TABLE]);
      const r = ok(await post('/api/game/roll', { campaign_id: both.id, stat_name: 'INT', skill: 2, skill_name: 'Perception' })).body;
      expect(own(r.applied_modifiers)).toEqual([]);
    } finally { seed(); }
  });

  it('that no longer fits counts for nothing and can be cleared', async () => {
    const s = await scene({ more: { combat_awareness: { precision: 4, detection: 3 } } }); // 11 of 8 points
    expect(own((await s.attack(s.player, s.npc, 'ranged')).attack.applied_modifiers)).toEqual([]);
    ok(await s.split({}));
    expect(s.stored()).toEqual({});
  });

  it('is written by this route only, and a copy keeps it', async () => {
    const made = ok(await post('/api/characters', { name: '[EXAMPLE] New', role: 'Solo', data: { name: '[EXAMPLE] New', role: 'Solo', role_ability_rank: 4, ...legalBuild(), cyberware: [], gear: [], weapons: [], combat_awareness: { detection: 4 } } }), 201).body;
    expect(made.data).not.toHaveProperty('combat_awareness');
    // a library character: no fight, no clock
    const put = (split: object) => request(app).put(`/api/inventory/${made.id}/combat-awareness`).send({ split });
    expect(ok(await put({ detection: 4 })).body).toEqual({ combat_awareness: { rank: 4, split: { detection: 4 }, spent: 4 } });
    const saved = ok(await request(app).put(`/api/characters/${made.id}`).send({ data: { ...made.data, combat_awareness: { precision: 1 } } })).body;
    expect(saved.data.combat_awareness).toEqual({ detection: 4 });
    const other = ok(await post('/api/campaigns', { name: '[EXAMPLE] Copy', tone: 'gritty' }), 201).body.id as string;
    await campaignManager.assignCharacter(other, saved.data);
    const copy = campaignManager.getCampaignCharacterId(other)!;
    expect(ok(await request(app).get(`/api/characters/${copy}`)).body.data.combat_awareness).toEqual({ detection: 4 });
  });

  it('is refused while the GM plays the character, and for the dead', async () => {
    const s = await scene({ fight: false });
    db.getDatabase().prepare("UPDATE characters SET data = json_set(data, '$.humanity', -1, '$.gm_controlled', json('true')) WHERE id = ?").run(s.c);
    expect(await said(s.split({ precision: 1 }))).toEqual([409, CONTROL_ERRORS.GM]);
    const d = await scene({ fight: false });
    await d.change((w) => { w.character.dead = { at: '2045-01-01T00', cause: 'damage' }; });
    expect((await d.split({ precision: 1 })).status).toBe(409);
    expect(d.stored()).toBeUndefined();
  });
});

describe('what it takes', () => {
  it('nothing before Initiative; the Action of the own Turn afterwards, once, and a refusal none', async () => {
    const s = await scene();
    ok(await s.split({ precision: 1 }));
    ok(await s.split({ precision: 2 }));
    await s.turnOf(s.npc);
    expect((await s.split({ detection: 1 })).status).toBe(409);
    await s.turnOf(s.player);
    expect(await said(s.split({ detection: 9 }))).toEqual([400, AWARENESS_ERRORS.TOO_MANY]);
    expect(await said(s.split({ precision: 2 }))).toEqual([409, AWARENESS_ERRORS.SAME]);
    ok(await s.split({ detection: 8 }));
    expect((await s.split({ detection: 1 })).status).toBe(409);
    const shot = { campaign_id: s.id, encounter_id: (await s.view()).id, attacker_id: s.player, target_id: s.npc, attack_kind: 'ranged', weapon_inventory_id: s.pistol, distance: 5 };
    expect(await said(post('/api/game/attack', shot))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    expect(s.stored()).toEqual({ detection: 8 });
    // #789: the undone Turn brings the old split back
    const v = await s.view();
    ok(await post(`${s.at}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect(s.stored()).toEqual({ precision: 2 });
    expect(own((await s.attack(s.player, s.npc, 'ranged')).attack.applied_modifiers)).toEqual([AIM]);
  });

  it('in a run the Meat Action, but nothing before Initiative of a fight', async () => {
    const s = await scene({ role_ranks: ranks(['Solo', 8], ['Netrunner', 4]), fight: false });
    installKit(db, s.c);
    inventoryService.checkout(s.c, [{ itemKey: `programs:${SYN_PROGRAM_CYBERDECK.name}`, quantity: 1 }], 'street');
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    ok(await post(`/api/netrunning/jack-in/${s.id}`, { architectureId: 'net' })); // a NET Action
    expect((await s.split({ precision: 1 })).status).toBe(409);
    expect(s.stored()).toBeUndefined();
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    ok(await s.split({ precision: 1 }));
    expect(s.world().netrun_state).toMatchObject({ turn_action: 'meat', net_actions_remaining: 0 });
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    await netrunningService.useAbility(s.id, 'cloak');
    ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
    const before = s.world().netrun_state;
    ok(await s.split({ precision: 2 }));
    expect(s.world().netrun_state).toEqual(before);
  });
});

describe('what it gives', () => {
  it('Initiative of the player, rolled straight after the split; the world state is not asked', async () => {
    const s = await scene();
    ok(await s.split({ initiative: 3 }));
    await s.change((w) => { w.character.combat_awareness = { initiative: 8 }; });
    const e = ok(await post(`${s.at}/initiative`)).body.encounter as EncounterView;
    const roll = (kind: string) => e.combatants.find((c) => c.kind === kind)!.initiative_roll!.applied_modifiers;
    expect([own(roll('player')), own(roll('npc'))]).toEqual([[['Early Bird', 3]], []]);
  });

  it('every attack of the character, never a defense, Suppressive Fire or an NPC', async () => {
    const s = await scene();
    ok(await s.split({ precision: 2 }));
    for (const kind of ['ranged', 'melee', 'brawling'] as const) expect(own((await s.attack(s.player, s.npc, kind)).attack.applied_modifiers), kind).toEqual([AIM]);
    const back = await s.attack(s.npc, s.player, 'melee');
    expect([own(back.attack.applied_modifiers), own((back.defense as { applied_modifiers?: RollModifier[] }).applied_modifiers)]).toEqual([[], []]);
    const rifle = s.carry('tin rifle');
    expect(own((await s.attack(s.player, s.npc, 'ranged', { weaponInventoryId: rifle, fireMode: 'autofire' })).attack.applied_modifiers)).toEqual([AIM]);
    expect(own((await s.area({ weaponInventoryId: rifle, mode: 'shell' }) as { attack: { applied_modifiers?: RollModifier[] } }).attack.applied_modifiers)).toEqual([AIM]);
    expect(JSON.stringify(await s.area({ weaponInventoryId: rifle, mode: 'suppressive' }))).not.toContain('Sharp Beak');
    // a Defense the character runs themselves, and one a Demon runs (Core PDF p.214-215)
    const side = (combatNumber?: number) => (combatService as unknown as { defenseAttacker: (...a: unknown[]) => { role?: RollModifier } })
      .defenseAttacker(s.id, s.world(), { id: s.npc }, { arm: { kind: 'ranged', skill: 'Handgun' }, combatNumber }).role;
    expect([side()?.value, side(14)]).toEqual([2, undefined]);
  });

  it('a thrown weapon, a grenade and the strike of a Special Move too', async () => {
    const s = await scene({ more: { skills: [{ name: 'Athletics', level: 3, stat: 'DEX' }, { name: 'Martial Arts (Karate)', level: 4, stat: 'DEX' }] } });
    ok(await s.split({ precision: 2 }));
    const { strike } = await combatService.specialMove(s.id, { attackerId: s.player, targetId: s.npc, move: 'bone_breaking', modifiers: [] } as never, five);
    expect(own(strike!.attack.applied_modifiers)).toEqual([AIM]);
    const launcher = s.carry('grenade launcher');
    expect(own((await s.area({ weaponInventoryId: launcher, mode: 'blast', distance: 5 }) as { attack: { applied_modifiers?: RollModifier[] } }).attack.applied_modifiers)).toEqual([AIM]);
    expect(own((await s.attack(s.player, s.npc, 'thrown', { weaponInventoryId: s.knife, distance: 5 })).attack.applied_modifiers)).toEqual([AIM]);
  });

  it('follows a rank bought with Improvement Points', async () => {
    const s = await scene({ role_ranks: ranks(['Solo', 4]), more: { combat_awareness: { precision: 2, detection: 1 } } }); // 5 points
    expect(own((await s.attack(s.player, s.npc, 'ranged')).attack.applied_modifiers)).toEqual([]);
    ok(await post(`/api/campaigns/${s.id}/ip/spend`, { role_ability_rank_to: 5, cost: 300, spend_type: 'role_ability' }), 204);
    expect(own((await s.attack(s.player, s.npc, 'ranged')).attack.applied_modifiers)).toEqual([AIM]);
  });

  it('Perception wherever the character rolls it, and nothing else', async () => {
    const s = await scene();
    ok(await s.split({ detection: 4 }));
    const check = async (skill_name: string, stat_name: string, more: object = {}) => own(ok(await post('/api/game/roll', { campaign_id: s.id, stat_name, skill: 2, skill_name, ...more })).body.applied_modifiers);
    const OWL = [['Owl Eyes', 4]];
    expect(await check('Perception', 'INT')).toEqual(OWL);
    expect(await check('Perception', 'INT', { opposed: { skill: 'Stealth', stat: 'DEX', stat_value: 5 } })).toEqual(OWL);
    expect(await check('Human Perception', 'EMP')).toEqual([]);
    expect(await check('Stealth', 'DEX')).toEqual([]);
    const ambush = await combatService.ambush(s.id, { ambushers: [s.npc], victims: [s.player] } as never, five);
    expect(JSON.stringify(ambush)).toContain('Owl Eyes');
    const world = s.world();
    const trap = (which: string) => combatService.trapStrike(s.id, world, [which], { dice: { count: 1, sides: 6 }, check: { dv: 1, skill: 'Perception' } } as never, { rng: five });
    expect(JSON.stringify(trap(s.player))).toContain('Owl Eyes');
    expect(JSON.stringify(trap(s.npc))).not.toContain('Owl Eyes');
  });

  it('a client cannot send the term, and a reported one is the GM\'s', async () => {
    const s = await scene();
    const modifiers = [{ source: 'role', label: 'x', value: 2 }];
    expect((await post('/api/game/roll', { campaign_id: s.id, stat_name: 'INT', skill: 2, skill_name: 'Perception', modifiers })).status).toBe(400);
    expect((await post(`${s.at}/initiative`, { modifiers })).status).toBe(400);
  });

  it('the GM reads what the app applies and what is left to them', async () => {
    const s = await scene();
    ok(await s.split({ precision: 1, deflection: 1 }));
    const session = (await post('/api/sessions/start', { campaign_id: s.id })).body.id as string;
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_s, _u, onChunk) => ({
      promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
    }));
    const prompt = vi.spyOn(chatService, 'buildSystemPrompt');
    await post(`/api/chat/${s.id}/message`, { session_id: session, content: 'I look around.' });
    const { character } = JSON.parse(prompt.mock.calls[0][3] as string);
    expect(character.combat_awareness).toMatchObject({ points: 8, points_spent: 7, applied_by_the_app: ['Sharp Beak: +1 to attacks'], for_you_to_apply: ['Hard Shell: the first damage of each Round is 1 less'] });
  });
});

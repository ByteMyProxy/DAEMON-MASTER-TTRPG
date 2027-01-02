// #785: the chance the Combat window shows is worked out from the very numbers the server then rolls with. Real app and SQLite, invented [EXAMPLE] data.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { updateJson } from '../utils/json.js';
import { SYNTHETIC_CORE, SYN_BODY_ARMOR, SYN_WEAPON_PISTOL, atDv, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { attackOdds, grabOdds, type OddsAttack, type OwnFacts } from '../../renderer/lib/attackOdds.js';
import { attackSkillLevel, skillLookupFromMap } from '../../shared/combat/combatants.js';
import { isAfraid } from '../../shared/combat/facedown.js';
import { sumModifiers, type RollModifier } from '../../shared/dice/modifiers.js';
import { awarenessTerm, awarenessView } from '../../shared/rules/combatAwareness.js';
import { luckTerms } from '../../shared/rules/luck.js';
import type { CombatStatus, CombatantView, EncounterView } from '../../shared/types/combat.js';

const cw = (name: string, more: object = {}) => ({ name, type: 'neuralware', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const skill = (name: string, stat: string, more: object = {}) => ({ name, stat, category: 'technique', description: 'A synthetic skill.', ...more });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    gear: [...SYNTHETIC_CORE.gear, { name: 'Puffer', category: 'Tools', cost: 50, availability: 'premium', description: '[EXAMPLE] Gives a single dose of a desired drug to a willing target, or as a Melee Weapon Attack to an unwilling target.' },
      { name: 'Fizz', category: 'Street Drugs', cost: 20, availability: 'everyday', description: 'Primary Effect: Lasts 4 Hours. [EXAMPLE]. Secondary Effect (DV13): [EXAMPLE]' },
      { name: 'Zip', category: 'Street Drugs', cost: 20, availability: 'everyday', description: "Primary Effect: Lasts 4 Hours. For the duration of the Primary Effect, the user's REF increases by 2 points. In game terms, this gives the user +3 to the following Skills: Brawling. For the duration of the Primary Effect, the user ignores the effects of the Seriously Wounded Wound State. Secondary Effect (DV13): [EXAMPLE]" }],
    armor: [...SYNTHETIC_CORE.armor, { ...SYN_BODY_ARMOR, name: '[EXAMPLE] Heavy Coat', penalty: -2 }],
    weapons: [...SYNTHETIC_CORE.weapons, { ...SYN_WEAPON_PISTOL, name: '[EXAMPLE] Fine Pistol', quality: 'excellent', magazine: undefined }],
    cyberware: [
      cw('Neural Link', { foundational: true, slots_provided: 5 }), cw('Chipware Socket', { requires: 'Neural Link', slot_cost: 1, chipware_socket: true }),
      cw('Skill Chip', { requires: 'Chipware Socket', chipware: true, description: 'Chipware. User has one Skill at Level 4.' }),
      cw('Cybereye', { type: 'cyberoptics', foundational: true, slots_provided: 3 }),
      cw('Targeting Scope', { type: 'cyberoptics', requires: 'Cybereye', description: '[EXAMPLE] Reticle. +2 to the Check when making an Aimed Shot.' }),
      cw('TeleOptics', { type: 'cyberoptics', requires: 'Cybereye', description: '[EXAMPLE] Zoom. When attacking a target 30m/yds or farther: single shot and Aimed Shot, +3 to your Check.' }),
    ],
    skills: [...SYNTHETIC_CORE.skills.filter((s: { name: string }) => !/^(Handgun|Evasion|Brawling|Melee Weapon)$/.test(s.name)),
      skill('Handgun', 'REF'), skill('Evasion', 'DEX'), skill('Brawling', 'DEX'), skill('Melee Weapon', 'DEX')],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
type Side = { stat: number; skill: number; applied_modifiers?: RollModifier[] };
const bonusOf = (side: Side): number => side.stat + side.skill + sumModifiers(side.applied_modifiers ?? []);

async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Odds', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 8, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 6, critical_injuries: [],
    skills: [{ name: 'Handgun', level: 2, stat: 'REF' }, { name: 'Brawling', level: 3, stat: 'DEX' }],
  } as never);
  const character = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(character, 5000, 'test funds');
  const buy = (key: string) => inventoryService.checkout(character, [{ itemKey: key, quantity: 1 }], 'street').items[0].id;
  const install = async (item: string, body: object = {}) => ok(await post(`/api/inventory/${character}/cyberware/${item}/install`, body));
  await install(buy('cyberware:neural link'));
  for (const name of ['Handgun', 'Evasion']) {
    await install(buy('cyberware:chipware socket'));
    const chip = buy('cyberware:skill chip');
    ok(await post(`/api/inventory/${character}/cyberware/${chip}/chip-skill`, { skill: name }));
    await install(chip);
  }
  for (const name of ['cybereye', 'targeting scope', 'teleoptics']) await install(buy(`cyberware:${name}`), { side: 'left' });
  const pistol = buy('weapons:[example] fine pistol');
  for (const item of [pistol, buy('armor:[example] heavy coat')]) inventoryService.setEquipped(character, item, true);
  await post('/api/game/encounter', { campaign_id: id });
  ok(await post(`/api/game/encounter/${id}/combatants`, {
    name: '[EXAMPLE] Ganger', stats: { REF: 9, DEX: 7, BODY: 6 }, skills: { Handgun: 4, Evasion: 3, Brawling: 5 }, hp_max: 200, armor_penalty: -1, weapon_quality: { ranged: 'excellent' },
  }), 201);

  /** What the window has at this moment. */
  const read = async () => {
    const get = async (url: string) => ok(await request(app).get(url)).body;
    const [{ encounter }, status, own] = await Promise.all([get(`/api/game/encounter/${id}`), get(`/api/game/combat-status/${id}`), get(`/api/game/character/${id}`)]) as [{ encounter: EncounterView }, CombatStatus, Record<string, never>];
    const facts: OwnFacts = { status, own: { skillChips: own.skill_chips, skillBonuses: own.skill_bonuses, attackBonuses: own.attack_bonuses }, precision: awarenessTerm(awarenessView(own.character, gameDataService.getRoleAbilities()), gameDataService.getRoleAbilities(), 'precision') };
    const [you, npc] = (['player', 'npc'] as const).map((k) => encounter.combatants.find((c) => c.kind === k)!);
    return { encounter, facts, you, npc };
  };
  /** The window's numbers, and then the server's own for the same attack. */
  const compare = async (by: 'you' | 'npc', a: Partial<OddsAttack> & Pick<OddsAttack, 'attackKind'>, body: object) => {
    const now = await read();
    const [attacker, target] = by === 'you' ? [now.you, now.npc] : [now.npc, now.you];
    const own = by === 'you' && a.attackKind === 'ranged';
    const level = attackSkillLevel(a.attackKind, a.skill, skillLookupFromMap(attacker.skills));
    const shown = attackOdds(attacker, target, { mode: 'single', location: 'body', dodge: false, skill: undefined, afraid: isAfraid(now.encounter.fears, attacker.id, [target.id]), ...a, level }, now.encounter.combatants, [], now.facts);
    const res = ok(await post('/api/game/attack', {
      campaign_id: id, encounter_id: now.encounter.id, attacker_id: attacker.id, target_id: target.id, attack_kind: a.attackKind, location: a.location ?? 'body', dodge: a.dodge ?? false,
      ...(a.attackKind === 'ranged' ? { weapon_skill: 'Handgun', distance: a.distance } : { in_reach: true }), ...(own ? { weapon_inventory_id: pistol } : {}), ...body,
    })).body as { attack: Side & { dv?: number }; defense: Side & { mode: string; dv?: number } };
    expect(shown).toMatchObject({ bonus: bonusOf(res.attack), against: res.defense.mode === 'dv' ? { dv: res.defense.dv } : { bonus: bonusOf(res.defense) } });
    return res;
  };
  return { id, buy, read, compare };
}
const NPC_GUN = { weapon_type: 'Pistol', weapon_damage: '1d6' };
const FAR = 30;

describe('the chance and the roll have the same numbers', () => {
  it("the player's shot: chip, quality, cyberoptics, armor, wounds, Luck and a modifier", async () => {
    const s = await scene();
    const shot = { attackKind: 'ranged' as const, skill: 'Handgun', quality: 'excellent' as const, distance: atDv(13), dv: 13 };
    await s.compare('npc', shot, NPC_GUN);
    const plain = await s.compare('you', shot, {});
    expect(plain.attack.stat).toBe(6); // the coat
    expect(plain.attack.applied_modifiers!.map((t) => t.source)).toEqual(expect.arrayContaining(['quality', 'cyberware']));
    await s.compare('you', { ...shot, location: 'head' }, {});
    const modifiers: RollModifier[] = [{ source: 'manual', label: '[EXAMPLE] Smoke', value: -3 }];
    const lucky = await s.compare('you', { ...shot, modifiers: [...modifiers, ...luckTerms(2)] }, { modifiers, luck_spent: 2 });
    expect(lucky.attack.applied_modifiers!.map((t) => t.source)).toEqual(expect.arrayContaining(['manual', 'luck']));
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 24 }));
    const hurt = await s.compare('you', { ...shot, dodge: true }, {}); // the target rolls instead of the DV
    expect(hurt.defense.mode).toBe('dodge');
    expect(hurt.attack.applied_modifiers!.map((t) => t.source)).toContain('wound');
  });

  it('Precision Attack of a Solo (#505): in a shot and a blow, not in the dodge or a Grab', async () => {
    const s = await scene();
    ok(await request(app).put(`/api/inventory/${campaignManager.getCampaignCharacterId(s.id)}/combat-awareness`).send({ split: { precision: 2 } }));
    const shot = { attackKind: 'ranged' as const, skill: 'Handgun', quality: 'excellent' as const, distance: atDv(13), dv: 13 };
    for (const r of [await s.compare('you', shot, {}), await s.compare('you', { attackKind: 'brawling' }, {})]) expect(r.attack.applied_modifiers).toContainEqual({ source: 'role', label: 'Sharp Beak', value: 2 });
    const r = await s.compare('npc', { attackKind: 'brawling' }, {});
    for (const side of [r.attack, r.defense]) expect(side.applied_modifiers!.map((t) => t.source)).not.toContain('role');
    const { facts, you, npc } = await s.read();
    const grab = ok(await post('/api/game/grab', { campaign_id: s.id, attacker_id: you.id, target_id: npc.id, in_reach: true, goal: 'hold' })).body as { roll: Side };
    expect(grabOdds(you, npc, { unseen: false, afraid: false, modifiers: [] }, facts)).toMatchObject({ bonus: bonusOf(grab.roll) });
  });

  it('TeleOptics count from their distance on', async () => {
    const s = await scene();
    const dv = (await post('/api/game/attack', await body(s, FAR))).body.attack.dv as number;
    const far = await s.compare('you', { attackKind: 'ranged', skill: 'Handgun', quality: 'excellent', distance: FAR, dv }, {});
    expect(far.attack.applied_modifiers!.map((t) => t.label)).toContain('TeleOptics');
  });

  it("the enemy's blow against the player's Evasion, with a chip, a wound and a Grapple", async () => {
    const s = await scene();
    const first = await s.compare('npc', { attackKind: 'brawling' }, {});
    expect(first.defense.applied_modifiers!.map((t) => t.label)).toContain('Skill Chip');
    await s.compare('you', { attackKind: 'brawling' }, {});
    // #626: the loser of a Facedown
    const dice = [2, 9];
    ok(await request(app).patch(`/api/game/encounter/${s.id}/combatants/${(await s.read()).npc.id}`).send({ stats: { REF: 9, DEX: 7, BODY: 6, COOL: 5 } }));
    expect((await combatService.facedown(s.id, { opponent_id: (await s.read()).npc.id }, [], () => dice.pop()!)).outcome).toBe('player');
    expect((await s.compare('npc', { attackKind: 'brawling' }, {})).attack.applied_modifiers!.map((t) => t.source)).toContain('fear');
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 20 }));
    for (let won = false; !won;) {
      const { encounter, facts, you, npc } = await s.read();
      const shown = grabOdds(npc, you, { unseen: false, afraid: isAfraid(encounter.fears, npc.id, [you.id]), modifiers: [] }, facts);
      const res = ok(await post('/api/game/grab', { campaign_id: s.id, attacker_id: npc.id, target_id: you.id, in_reach: true, goal: 'hold' })).body as { won: boolean; roll: Side; opponent: Side };
      expect(encounter.round).toBeNull();
      expect(shown).toMatchObject({ bonus: bonusOf(res.roll), against: { bonus: bonusOf(res.opponent) } });
      won = res.won;
    }
    for (const by of ['npc', 'you'] as const) {
      const held = await s.compare(by, { attackKind: 'brawling' }, {});
      for (const side of [held.attack, held.defense]) expect(side.applied_modifiers!.map((t) => t.source)).toContain('grapple');
    }
  });

  it('a dose forced on somebody (#611): a wound, a modifier and a Grapple count, no quality', async () => {
    const s = await scene();
    const dose = { weapon_inventory_id: s.buy('gear:puffer'), drug_inventory_id: s.buy('gear:fizz') };
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 24 }));
    const modifiers: RollModifier[] = [{ source: 'manual', label: '[EXAMPLE] Smoke', value: -3 }];
    const r = await s.compare('you', { attackKind: 'melee', skill: 'Melee Weapon', modifiers }, { ...dose, modifiers });
    expect(r.attack.applied_modifiers!.map((m) => m.source)).toEqual(['wound', 'manual']);
  });

  it('street drugs (#612): REF and the wound in a shot, the Skill in a Grab only', async () => {
    const s = await scene();
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 24 }));
    ok(await post('/api/game/street-drug', { campaign_id: s.id, name: 'Zip' }));
    const r = await s.compare('you', { attackKind: 'ranged', skill: 'Handgun', quality: 'excellent', distance: atDv(13), dv: 13 }, {});
    expect([r.attack.stat, r.attack.applied_modifiers!.find((t) => t.source === 'wound')!.value]).toEqual([8, 0]); // 8 + 2, and the coat
    expect((await s.compare('npc', { attackKind: 'ranged', skill: 'Handgun', quality: 'excellent', distance: atDv(13), dv: 13, dodge: true }, NPC_GUN)).defense.mode).toBe('dodge');
    expect((await s.compare('you', { attackKind: 'brawling' }, {})).attack.applied_modifiers!.map((t) => t.source)).not.toContain('drug');
    const { facts, you, npc } = await s.read();
    const shown = grabOdds(you, npc, { unseen: false, afraid: false, modifiers: [] }, facts);
    const grab = ok(await post('/api/game/grab', { campaign_id: s.id, attacker_id: you.id, target_id: npc.id, in_reach: true, goal: 'hold' })).body as { roll: Side; opponent: Side };
    expect(grab.roll.applied_modifiers).toContainEqual({ source: 'drug', label: 'Zip', value: 3 });
    expect(shown).toMatchObject({ bonus: bonusOf(grab.roll), against: { bonus: bonusOf(grab.opponent) } });
  });

  it('who cannot dodge (#533): a shot has its DV to beat, a Melee Attack is sure', async () => {
    const s = await scene();
    const lame = [{ name: 'Lame', effect: 'You cannot dodge attacks.', treated: false, body_part: 'body' }];
    await updateJson<{ character?: object }>(path.join(getDataDir(), 'campaigns', s.id, 'world-state.json'), (w) => ({ ...w, character: { ...w.character!, critical_injuries: lame } }), {}, getDataDir());
    db.getDatabase().prepare('UPDATE encounter_combatants SET critical_injuries = ? WHERE id = ?').run(JSON.stringify(lame), (await s.read()).npc.id);
    const shot = { attackKind: 'ranged' as const, skill: 'Handgun', quality: 'excellent' as const, distance: atDv(13), dv: 13 };
    for (const [by, more] of [['you', {}], ['npc', NPC_GUN]] as const) {
      expect((await s.compare(by, shot, more)).defense.mode).toBe('dv');
      const { encounter, facts, you, npc } = await s.read();
      const [a, t] = by === 'you' ? [you, npc] : [npc, you];
      expect(attackOdds(a, t, { mode: 'single', attackKind: 'brawling', location: 'body', dodge: false, skill: undefined, level: 4 }, encounter.combatants, [], facts)).toEqual({ sure: true });
    }
  });

  it('a vehicle (#590): a shot has its DV, its weak point -8, a Melee Attack only a DV when it goes for the weak point of a moving one', async () => {
    const s = await scene();
    const van = ok(await post(`/api/game/encounter/${s.id}/vehicles`, { name: '[EXAMPLE] Van', sdp: 1000, sp: 5 }), 201).body.combatant.id as string;
    const pistol = (await s.read()).facts.status!.effective_stats!.REF;
    expect(pistol).toBe(6);
    const weapon = ((await request(app).get(`/api/game/combat-status/${s.id}`)).body as CombatStatus).weapons!.find((w) => w.equipped)!.inventory_id;
    const numbers = async (a: Partial<OddsAttack> & Pick<OddsAttack, 'attackKind' | 'location'>, more: object) => {
      const { encounter, facts, you } = await s.read();
      const level = attackSkillLevel(a.attackKind, a.skill, skillLookupFromMap(you.skills));
      const shown = attackOdds(you, encounter.combatants.find((c) => c.id === van)!, { mode: 'single', dodge: false, skill: undefined, ...a, level }, encounter.combatants, [], facts);
      const res = ok(await post('/api/game/attack', { campaign_id: s.id, encounter_id: encounter.id, attacker_id: you.id, target_id: van, attack_kind: a.attackKind, location: a.location, ...more })).body as { attack: Side; defense: { mode: string; dv?: number } };
      if (res.defense.mode === 'none') expect(shown).toEqual({ sure: true });
      else expect(shown).toMatchObject({ bonus: bonusOf(res.attack), against: { dv: res.defense.dv } });
      return res;
    };
    const shot = { attackKind: 'ranged' as const, skill: 'Handgun', quality: 'excellent' as const, distance: atDv(13), dv: 13 };
    for (const location of ['body', 'weak_point'] as const) await numbers({ ...shot, location }, { weapon_inventory_id: weapon, weapon_skill: 'Handgun', distance: atDv(13) });
    const blow = (location: 'body' | 'weak_point') => numbers({ attackKind: 'brawling', location }, { in_reach: true });
    expect([(await blow('body')).defense.mode, (await blow('weak_point')).defense.mode]).toEqual(['none', 'none']);
    ok(await post(`/api/game/encounter/${s.id}/combatants/${van}/condition`, { moving: true }));
    expect((await blow('body')).defense.mode).toBe('none');
    expect((await blow('weak_point')).defense).toMatchObject({ mode: 'dv', dv: 13 });
  });

  it('Critical Injuries on both sides (#532)', async () => {
    const s = await scene();
    const injury = (name: string, effect: string) => ({ name, effect, treated: false, body_part: 'head', roll: 4, quick_fix: 'N/A', treatment: 'N/A', death_save_penalty: 0 });
    const both = [injury('Eye', '-4 to Ranged Attacks & Perception Checks involving vision.'), injury('Bruise', '-2 to all Actions.'), injury('Knuckles', '-3 to Melee Attacks.')];
    await updateJson<{ character?: object }>(path.join(getDataDir(), 'campaigns', s.id, 'world-state.json'), (w) => ({ ...w, character: { ...w.character!, critical_injuries: both } }), {}, getDataDir());
    db.getDatabase().prepare('UPDATE encounter_combatants SET critical_injuries = ? WHERE id = ?').run(JSON.stringify(both), (await s.read()).npc.id);
    const shot = { attackKind: 'ranged' as const, skill: 'Handgun', quality: 'excellent' as const, distance: atDv(13), dv: 13 };
    const names = (side: Side) => side.applied_modifiers!.filter((t) => t.source === 'injury').map((t) => t.label);
    for (const [by, body] of [['you', {}], ['npc', NPC_GUN]] as const) {
      const res = await s.compare(by, { ...shot, dodge: by === 'you' }, body);
      expect(names(res.attack)).toEqual(['Eye', 'Bruise']);
      const blow = await s.compare(by, { attackKind: 'brawling' }, {});
      expect([names(blow.attack), names(blow.defense)]).toEqual([['Bruise', 'Knuckles'], ['Bruise']]);
    }
    // The last good hand is gone: a Grab needs the one that is hurt, for the character and for an NPC
    const hands = [injury('Fingers', '-4 to all Actions involving that hand.'), injury('Dismembered Hand', 'The Left Hand is gone.')];
    await updateJson<{ character?: object }>(path.join(getDataDir(), 'campaigns', s.id, 'world-state.json'), (w) => ({ ...w, character: { ...w.character!, critical_injuries: hands } }), {}, getDataDir());
    db.getDatabase().prepare('UPDATE encounter_combatants SET critical_injuries = ? WHERE id = ?').run(JSON.stringify(hands), (await s.read()).npc.id);
    for (const by of ['you', 'npc'] as const) {
      const now = await s.read();
      const [a, t] = by === 'you' ? [now.you, now.npc] : [now.npc, now.you];
      const shown = grabOdds(a, t, { unseen: false, afraid: false, modifiers: [] }, now.facts);
      const res = await combatService.grab(s.id, { attackerId: a.id, targetId: t.id, goal: 'hold', modifiers: [] }, () => 5);
      expect(names(res.roll as Side)).toEqual(['Fingers']);
      expect(shown).toMatchObject({ bonus: bonusOf(res.roll as Side), against: { bonus: bonusOf(res.opponent as Side) } });
      if (res.won) break;
    }
  });
});

async function body(s: Awaited<ReturnType<typeof scene>>, distance: number) {
  const { encounter, you, npc } = await s.read();
  const status = (await request(app).get(`/api/game/combat-status/${s.id}`)).body as CombatStatus;
  return {
    campaign_id: s.id, encounter_id: encounter.id, attacker_id: (you as CombatantView).id, target_id: npc.id, attack_kind: 'ranged', weapon_skill: 'Handgun', distance,
    weapon_inventory_id: status.weapons!.find((w) => w.equipped)!.inventory_id,
  };
}

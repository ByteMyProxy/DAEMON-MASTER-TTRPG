// #788: what the board says of an enemy's Turn. Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import { activeEnemy, attackParts, canBegin, newEntries, reactionChoices, shotHeadline, targetName, turnKey } from './enemyTurn';
import type { EnemyIntent, EnemyShot, EnemyTurnView } from '@shared/combat/enemyTurn';
import type { CombatResult, CombatStatus, CombatantView, EncounterView } from '@shared/types/combat';
import type { RangeTableRow, Weapon } from '@shared/types/gamedata';

const row = (id: string, more: object = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, hp: { current: 30, max: 30 }, armor: { head: { current: 7, max: 7 }, body: { current: 11, max: 11 } }, stats: { REF: 6, DEX: 6, BODY: 6 },
  skills: { Handgun: 4 }, critical_injuries: [], defeated: false, defense_spot: null, armor_penalty: 0, timed_penalties: [], shield: null, turn_action: null, grapple: null, unconscious: false,
  weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } }, ...more,
} as unknown as CombatantView);
const YOU = row('V', { kind: 'player', weapons: null, skills: { Evasion: 4 } });
const FOE = row('Ganger');
const catalog = {
  weapons: [
    { name: '[EXAMPLE] Pistol', type: 'ranged', damage: '2d6', rof: 2, skill: 'Handgun' }, { name: '[EXAMPLE] Knife', type: 'melee', damage: '1d6', melee_class: 'light' },
  ] as unknown as Weapon[],
  ranges: [{ name: 'p', mode: 'single', weapon: 'Pistol', bands: [{ from: 0, to: 6, dv: 13 }, { from: 7, to: 50, dv: 15 }] }] as RangeTableRow[],
};
const own = { status: { effective_stats: { REF: 8, DEX: 7 }, wound_state: 'light', armor_penalty: 0 } as unknown as CombatStatus, own: null };
const SHOT: EnemyIntent = { act: 'attack', kind: 'ranged', target: 'V', weapon: '[EXAMPLE] Pistol', distance: 10, area: 'body', attacks: 1, line: 'It aims at you.' };
const NONE = 'No shield in hand';
const turn = (intent: Partial<EnemyIntent> = {}, more: Partial<EnemyTurnView> = {}): EnemyTurnView => (
  { id: 't', by: 'Ganger', round: 2, step: 'reaction', intent: { ...SHOT, ...intent }, shot: 1, shots: [], reactions: { dodge: true, shield: NONE }, ...more });
const fight = (enemy_turn: EnemyTurnView | null = null, combatants = [YOU, FOE], more: object = {}): EncounterView => (
  { id: 'e', campaign_id: 'c', round: 2, active_combatant_id: 'Ganger', turn_version: 3, order: [], combatants, blast: null, enemy_turn, ...more } as EncounterView);
const choices = (t: EnemyTurnView, combatants?: CombatantView[]) => reactionChoices(fight(t, combatants), t, catalog, [], own);
const result = (more: object = {}): CombatResult => ({
  attack: { hit: true, rollResult: 18, dv: 15, d10Roll: 8, stat: 6, skill: 4 }, defense: { mode: 'dv', dv: 15 }, hp_before: 30, hp_after: 26, death_save_required: false,
  damage: { kind: 'attack', location: 'body', raw_damage: 15, armor_sp: 11, penetrating_damage: 4 }, ...more } as unknown as CombatResult);

describe('whose Turn it is', () => {
  it('a Death Save that is due comes first, also of somebody Unconscious; the dead keep the panel of their Turn (#531)', () => {
    const can = (more: object) => canBegin(fight(null, [YOU, row('Ganger', more)]), row('Ganger', more));
    expect([can({}), can({ unconscious: true }), can({ unconscious: true, death_save_due: true }), can({ defeated: true, dead: true })]).toEqual([true, false, true, false]);
    expect(activeEnemy(fight(null, [YOU, row('Ganger', { defeated: true, dead: true })]))?.id).toBe('Ganger');
  });

  it('names the NPC only, and one key per Turn', () => {
    expect(activeEnemy(fight())?.id).toBe('Ganger');
    for (const other of [fight(null, undefined, { active_combatant_id: 'V' }), fight(null, undefined, { round: null }), fight(null, [YOU, row('Ganger', { defense_spot: 'top' })]), fight(null, [YOU, row('Ganger', { defeated: true })]), null]) {
      expect(activeEnemy(other)).toBeUndefined();
    }
    expect(new Set([fight(), fight(null, undefined, { round: 3 }), fight(null, undefined, { active_combatant_id: 'V' }), fight(null, undefined, { id: 'f' })].map(turnKey)).size).toBe(4);
    expect(turnKey(fight(null, undefined, { turn_version: 9 }))).toBe(turnKey(fight()));
  });

  it('the GM can begin while the whole Action is there and nothing waits', () => {
    expect(canBegin(fight(), FOE)).toBe(true);
    expect(canBegin(fight(turn()), FOE)).toBe(false);
    expect(canBegin(fight(null, undefined, { blast: { id: 'b' } }), FOE)).toBe(false);
    expect(canBegin(fight(), row('Ganger', { unconscious: true }))).toBe(false);
    expect(canBegin(fight(), row('Ganger', { turn_action: { round: 2, act: 'other' } }))).toBe(false);
  });
});

describe('the choices', () => {
  it('a shot: hold still or dodge in numbers, and why the shield is none', () => {
    const [still, dodge, shield] = choices(turn());
    // REF 6 + Handgun 4 against DV 15: six or more of the die, a natural 1 fails anyway
    expect(still).toEqual({ reaction: 'none', name: 'Hold still', off: '', chance: '50%', note: expect.stringMatching(/^The attacker needs 6\+ on the die: 1d10 \+10 against DV 15$/) });
    expect(dodge).toMatchObject({ name: 'Dodge', off: '', note: 'Their attack against your defense: 1d10 +10 against 1d10 +11' });
    expect(shield).toEqual({ reaction: 'shield', name: 'Take it on the shield', off: NONE, chance: '', note: '' });
  });

  it('is a sentence also where the die hardly matters', () => {
    const at = (Handgun: number) => choices(turn(), [YOU, { ...FOE, skills: { Handgun } } as CombatantView])[0].note;
    expect(at(8)).toMatch(/^Only a natural 1 can fail: /);
    expect(at(0)).toMatch(/^The attacker needs 10\+ on the die: /);
  });

  it('says why a dodge is not possible', () => {
    expect(choices(turn({}, { reactions: { dodge: 'REF 8 only', shield: NONE } })).map((c) => c.off)).toEqual(['', 'REF 8 only', NONE]);
  });

  it('a Melee Attack is defended against with a roll, or lands on the shield', () => {
    const shield = { name: 'Lid', current: 9, max: 10, in_hand: true };
    const melee = choices(turn({ kind: 'melee', weapon: '[EXAMPLE] Knife', distance: undefined }, { reactions: { dodge: 'never', shield: true } }), [{ ...YOU, shield } as CombatantView, FOE]);
    expect(melee.map((c) => [c.name, c.off])).toEqual([['Defend', ''], ['Take it on the shield', '']]);
    expect(melee[0].note).toMatch(/^Their attack against your defense/);
    expect(melee[1]).toMatchObject({ note: 'It takes the whole hit: 9 HP left', chance: '100%' });
  });

  it('a number nobody knows is named, never made up', () => {
    const [still] = choices(turn({ weapon: '[EXAMPLE] Gone' }));
    expect([still.chance, still.note]).toEqual(['', 'The weapon is not in the catalog']);
  });

  it('says what comes, and what stands against it', () => {
    expect(attackParts(fight(), turn(), catalog)).toEqual(['[EXAMPLE] Pistol', 'from 10 m/yds', '2d6 damage against 11 SP']);
    expect(attackParts(fight(), turn({ area: 'head', attacks: 2 }, { shot: 2 }), catalog)).toEqual(['[EXAMPLE] Pistol', 'from 10 m/yds', 'aimed at the head', 'attack 2 of 2', '2d6 damage against 7 SP']);
    expect(attackParts(fight(), turn({ kind: 'melee', weapon: '[EXAMPLE] Knife', distance: undefined }), catalog)).toEqual(['[EXAMPLE] Knife', 'within reach', '1d6 damage against 11 SP, halved']);
    expect(attackParts(fight(), turn({ burst: true }), catalog)).toContain('2d6 times the margin damage against 11 SP');
  });
});

describe('what came of it', () => {
  const said = (r: object, reaction: EnemyShot['reaction'] = 'none', target = 'you') => shotHeadline({ reaction, result: result(r) }, target);
  it('in a few words', () => {
    const miss = { attack: { hit: false } };
    expect([said({}), said({}, 'none', 'Rook'), said(miss), said(miss, 'dodge'), said(miss, 'dodge', 'Rook')]).toEqual(['You lose 4 HP', 'Rook loses 4 HP', 'Missed you', 'You dodge it', 'Rook dodges it']);
    expect(said({ hp_after: 30, damage: { kind: 'attack', location: 'body', raw_damage: 5, armor_sp: 11, penetrating_damage: 0 } })).toBe('The armor held');
    expect(said({ hp_before: 0, hp_after: 0 })).toBe('You are hit');
    expect([said({ shield: { name: '[EXAMPLE] Buckler', destroyed: false } }), said({ shield: { name: '[EXAMPLE] Chill Vat', destroyed: true } })]).toEqual(['[EXAMPLE] Buckler took it', '[EXAMPLE] Chill Vat is destroyed']);
  });

  it('logs each roll once, mechanics only', () => {
    const shots: EnemyShot[] = [{ reaction: 'none', result: result() }, { reaction: 'dodge', result: result({ attack: { ...result().attack, hit: false } }) }];
    const t = turn({ attacks: 2 }, { shots });
    const all = newEntries(fight(t), t, null);
    expect(all.map((e) => e.text.split(' (')[0])).toEqual(['[EXAMPLE] Ganger → [EXAMPLE] V with [EXAMPLE] Pistol: HIT', '[EXAMPLE] Ganger → [EXAMPLE] V with [EXAMPLE] Pistol: MISS']);
    expect(all.map((e) => e.text).join()).not.toContain('It aims at you');
    expect(newEntries(fight(t), t, { id: 't', shots: 1, grab: false })).toEqual([all[1]]);
    expect(newEntries(fight(t), t, { id: 'before', shots: 2, grab: true })).toHaveLength(2);
    const up = turn({ act: 'get_up', kind: undefined, target: undefined }, { step: 'told' });
    expect(newEntries(fight(up), up, null)).toEqual([{ text: '[EXAMPLE] Ganger gets up.' }]);
    expect(newEntries(fight(up), up, { id: 't', shots: 0, grab: false })).toEqual([]);
  });

  it('names the player "you"', () => {
    expect([targetName(fight(), 'V'), targetName(fight(), 'Ganger'), targetName(fight(), undefined)]).toEqual(['you', '[EXAMPLE] Ganger', '?']);
  });
});

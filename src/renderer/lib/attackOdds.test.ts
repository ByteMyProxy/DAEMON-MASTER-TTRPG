import { describe, expect, it } from 'vitest';
import type { CombatantView } from '@shared/types/combat';
import type { DefenseView } from '@shared/types/netrun';
import { attackOdds, areaOdds, grabOdds, oddsText, type OddsAttack, type OwnFacts } from './attackOdds';

// Invented [EXAMPLE] data. That the numbers are the server's own is checked in src/main/routes/game.odds.test.ts.
const row = (id: string, extra: Partial<CombatantView> = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, hp: { current: 20, max: 20 }, stats: { REF: 6, DEX: 5 }, skills: { Brawling: 2 }, armor_penalty: 0, timed_penalties: [],
  shield: null, grapple: null, unconscious: false, defense_spot: null, ...extra,
} as CombatantView);
const YOU = row('you', { kind: 'player' });
const NPC = row('npc');
const FACTS: OwnFacts = { status: { effective_stats: { REF: 7, DEX: 6, MOVE: 5, EMP: 5 }, armor_penalty: 0, wound_state: 'none' } as never, own: null };
const SHOT: OddsAttack = { mode: 'single', attackKind: 'ranged', location: 'body', dodge: false, skill: 'Handgun', level: 3, dv: 13 };
const BLOW: OddsAttack = { mode: 'single', attackKind: 'melee', location: 'body', dodge: false, skill: 'Melee Weapon', level: 3 };
const drone = (more: Partial<DefenseView>): DefenseView => ({ combatant_id: 'npc', kind: 'active', controller: 'demon', ...more }) as DefenseView;
const odds = (a: OddsAttack, target = NPC, defenses: DefenseView[] = [], facts = FACTS) => attackOdds(YOU, target, a, [YOU, NPC], defenses, facts);

describe('attackOdds (#785)', () => {
  it('a shot goes against the DV, a blow and a dodge against the roll of the target', () => {
    expect(odds(SHOT)).toMatchObject({ bonus: 10, against: { dv: 13 } });
    expect(odds(BLOW)).toMatchObject({ bonus: 9, against: { bonus: 5 } });
    expect(odds({ ...SHOT, dodge: true }, row('npc', { stats: { REF: 8, DEX: 7 }, skills: { Evasion: 2 } }))).toMatchObject({ against: { bonus: 9 } });
  });

  it('nothing is guessed: what is missing is named', () => {
    expect(odds({ ...SHOT, dv: undefined })).toEqual({ missing: 'Choose the distance' });
    expect(odds(BLOW, row('npc', { stats: { REF: 6 } }))).toEqual({ missing: "The target's DEX is not known", stat: true });
    expect(odds(SHOT, NPC, [], { status: null, own: null })).toEqual({ missing: "The attacker's REF is not known" });
    expect(odds({ ...SHOT, dodge: true })).toEqual({ missing: 'The target cannot dodge this' });
    expect(attackOdds(row('x', { stats: {} }), YOU, SHOT, [], [], FACTS)).toEqual({ missing: "The attacker's REF is not known", stat: true });
  });

  it('a blow at somebody who cannot defend lands', () => {
    expect(odds(BLOW, row('npc', { unconscious: true }))).toEqual({ sure: true });
    expect(odds({ ...BLOW, unseen: true })).toEqual({ sure: true });
    expect(odds({ ...BLOW, interpose: true })).toEqual({ sure: true });
  });

  it('a Defense: a fixed weapon never defends, a Demon has a Combat Number the player is not told', () => {
    const bare = row('npc', { stats: {} });
    expect(odds(BLOW, bare, [drone({ kind: 'emplaced' })])).toEqual({ sure: true });
    expect(odds(BLOW, bare, [drone({ controller: 'nobody' })])).toEqual({ sure: true });
    expect(odds(BLOW, bare, [drone({})])).toEqual({ missing: "The target's Combat Number is not known" });
    expect(odds(SHOT, bare, [drone({})])).toMatchObject({ against: { dv: 13 } });
    expect(odds(BLOW, bare, [drone({ controller: 'runner' })])).toMatchObject({ against: { bonus: 6 } }); // the character's own DEX
  });

  it('a Cyberleg that is out keeps the character from dodging (#601)', () => {
    const gone = [{ name: 'Lost Leg', side: 'left', effect: 'You cannot dodge attacks.', treated: false }];
    const facts = (legs_out: object[]) => ({ ...FACTS, status: { ...FACTS.status!, effective_stats: { REF: 8, DEX: 6, MOVE: 5, EMP: 5 }, critical_injuries: [], legs_out } }) as OwnFacts;
    const blow = (legs: object[]) => attackOdds(NPC, YOU, BLOW, [YOU, NPC], [], facts(legs));
    expect([blow([]), blow(gone)]).toEqual([expect.objectContaining({ against: expect.anything() }), { sure: true }]);
  });

  it('a place has only its DV; a Grab is rolled by both', () => {
    expect(areaOdds(YOU, { ...SHOT, dv: 15 }, FACTS)).toMatchObject({ bonus: 10, against: { dv: 15 } });
    expect(grabOdds(YOU, NPC, { unseen: false, modifiers: [] }, FACTS)).toMatchObject({ bonus: 8, against: { bonus: 7 } });
    expect(grabOdds(YOU, NPC, { unseen: true, modifiers: [] }, FACTS)).toEqual({ sure: true });
  });
});

describe('oddsText', () => {
  const at = (dv: number) => oddsText(odds({ ...SHOT, dv }));
  it('the chance, what the die needs and the numbers', () => {
    expect(at(13)).toEqual({ chance: '70%', need: '4+ on the die', numbers: '1d10 +10 against DV 13' });
    expect(at(11).need).toBe('Only a natural 1 can fail');
    expect(at(20)).toMatchObject({ chance: '10%', need: 'A natural 10' });
    expect(at(24)).toMatchObject({ chance: '6%', need: 'A natural 10, then 5+' });
    expect(at(30)).toMatchObject({ chance: '0%', need: 'Out of reach of the dice' });
    expect(at(0)).toMatchObject({ chance: '100%', need: 'Cannot fail' });
  });
  it('a second chance is part of the chance and is named (#599)', () => {
    const wise = (dv: number, extra: Partial<OddsAttack> = {}) => oddsText(odds({ ...SHOT, dv, second: { by: 3, bonus: 8 }, ...extra }));
    expect(wise(14)).toMatchObject({ chance: '72%', need: '5+ on the die, or the second chance' }); // 6 in 10, then 3 in 10 (a 2, 3 or 4) times 4 in 10
    expect(wise(31, { second: { by: 3, bonus: 18 } }).need).toBe('Only the second chance can hit');
    expect(wise(40)).toMatchObject({ chance: '0%', need: 'Out of reach of the dice' });
    expect(wise(11).need).toBe('Only a natural 1 can fail');
    expect(oddsText(attackOdds(YOU, row('npc', { stats: { REF: 8, DEX: 7 } }), { ...SHOT, dodge: true, second: { by: 3, bonus: 8 } }, [], [], FACTS)).need).toBe('Beat their roll, or the second chance');
  });
  it('no 0 or 100 while the dice can still decide', () => {
    expect(oddsText({ chance: 0.996, bonus: 1, mods: 0, against: { bonus: 1 } }).chance).toBe('99%');
    expect(oddsText({ chance: 0.001, bonus: 1, mods: 0, against: { bonus: 1 } }).chance).toBe('1%');
  });
  it('a landing blow, a missing number and a negative bonus', () => {
    expect(oddsText({ sure: true })).toMatchObject({ chance: '100%', need: 'It lands' });
    expect(oddsText({ missing: 'Choose the distance' })).toMatchObject({ chance: '—', need: 'Choose the distance' });
    expect(oddsText({ chance: 0.2, bonus: -2, mods: 0, against: { bonus: 4 } }).numbers).toBe('1d10 -2 against 1d10 +4');
  });
  it('modifiers move what has to be beaten; the own number stays', () => {
    const text = (mods: number, against: { dv: number } | { bonus: number }) => oddsText({ chance: 0.5, bonus: 10 + mods, mods, against });
    expect(text(-8, { dv: 13 })).toMatchObject({ need: 'A natural 10, then 2+', numbers: '1d10 +10 against DV 21 (13 + 8)' });
    expect(text(2, { dv: 13 })).toMatchObject({ need: 'Only a natural 1 can fail', numbers: '1d10 +10 against DV 11 (13 - 2)' });
    expect(text(-8, { bonus: 5 }).numbers).toBe('1d10 +10 against 1d10 +13 (5 + 8)');
    expect(text(5, { bonus: 3 }).numbers).toBe('1d10 +10 against 1d10 -2 (3 - 5)');
  });
});

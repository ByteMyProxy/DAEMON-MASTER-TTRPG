/**
 * #542: a call for Trauma Team in a fight (Core Rulebook PDF p.224-225): a die says in how many Rounds they come, then they join on top of the
 * Initiative queue, and leave with their client. Who they are is read from the rows of the player's own rulebook (`medical-services`, kinds
 * `team` and `team-call`); without all of them there is no call (#252). Pure: server and UI.
 */
import type { Armor, MedicalServiceRow, TraumaTeamRow, Weapon } from '../types/gamedata.js';
import type { CombatantInput } from '../schemas/encounter.js';
import type { CombatantView, NpcWeaponKind, TraumaCallView } from '../types/combat.js';
import { meaningNameKey } from '../types/gamedata.js';
import { TRAUMA_TIERS, type TraumaTier } from '../rules/traumaTeam.js';
import { capCodePoints } from '../utils/displayText.js';
import { asObject, ownValue, parseJsonObject } from '../utils/rawObject.js';
import { COMBATANT_LIMITS, DODGE_MIN_REF, RANGED_WEAPON_SKILLS, SKILL_NAME_RE } from './combatants.js';
import { AUTOFIRE_SKILL } from './fireModes.js';

export const CALL_ERRORS = Object.freeze({
  /** 400 */
  INVALID: 'Invalid Trauma Team request',
  /** 409s */
  NO_DATA: 'The rulebook data for Trauma Team is missing: import the Core Rulebook first',
  NOT_COVERED: 'The character has no Trauma Team coverage',
  NOT_HURT: 'Trauma Team comes for somebody who is injured',
  NO_ROUNDS: 'Roll Initiative first: they come after a number of Rounds. Outside a fight the GM brings them',
  CALLED: 'Trauma Team has been called in this fight already',
  NOT_HERE: 'Trauma Team is not here',
  NO_MEDIC: 'No medic of the team is on their feet',
  NOT_READY: 'The team leaves with a character who is stabilized or in stasis',
  HELD: 'Somebody holds the character',
  IN_RUN: 'The character is jacked in: Jack Out first',
});

/** What a member is on the board: the row as the tracker takes it, and whether they are a Medtech with a Cryopump. */
export interface TeamMember { medic: boolean; weapon?: { kind: NpcWeaponKind; name: string }; row: CombatantInput & { name: string } }

const TEAM_MAX = COMBATANT_LIMITS.combatants;
const DEFENSE_SKILLS = ['Evasion', 'Brawling', 'Melee Weapon', AUTOFIRE_SKILL, ...RANGED_WEAPON_SKILLS] as const;

/** STAT and Skill that add up to a Combat Number, with a STAT too low to dodge a bullet (p.225). Null: it cannot be split so. */
export function splitCombatNumber(n: number): { stat: number; skill: number } | null {
  const stat = Math.min(DODGE_MIN_REF - 1, Math.floor(n / 2));
  const skill = n - stat;
  return Number.isInteger(n) && stat >= COMBATANT_LIMITS.stat[0] && skill <= COMBATANT_LIMITS.skill[1] ? { stat, skill } : null;
}

/** The rows of the members, medics first. */
export const teamRows = (rows: readonly MedicalServiceRow[]): TraumaTeamRow[] =>
  rows.filter((r): r is TraumaTeamRow => r.kind === 'team').sort((a, b) => Number(b.medtech === true) - Number(a.medtech === true));

/** The sides of the die and the team, medics first; null: a row is missing or cannot be used. */
export function traumaTeam(rows: readonly MedicalServiceRow[], weapons: readonly Weapon[], armor: readonly Armor[]): { sides: number; team: TeamMember[] } | null {
  const call = rows.find((r) => r.kind === 'team-call');
  const members = teamRows(rows);
  if (!call || !members.some((m) => m.medtech)) return null;
  const team: TeamMember[] = [];
  for (const m of members) {
    const numbers = splitCombatNumber(m.combat_number);
    if (!numbers) return null;
    const { stat, skill } = numbers;
    const carried = m.carries.map(meaningNameKey);
    const weapon = weapons.find((w) => carried.includes(meaningNameKey(w.name)));
    const shield = armor.find((a) => typeof a.hp === 'number' && a.hp >= 1 && carried.includes(meaningNameKey(a.name)))?.hp;
    const sp = { current: m.sp, max: m.sp };
    for (let i = 1; i <= m.count; i++) {
      team.push({
        medic: m.medtech === true,
        ...(weapon ? { weapon: { kind: weapon.type === 'melee' ? 'melee' as const : 'ranged' as const, name: weapon.name } } : {}),
        row: {
          name: capCodePoints(m.count > 1 ? `${m.name} ${i}` : m.name, COMBATANT_LIMITS.name),
          stats: { REF: stat, DEX: stat, TECH: stat, BODY: m.body, MOVE: m.move },
          skills: Object.fromEntries([...DEFENSE_SKILLS, ...m.skills.filter((s) => SKILL_NAME_RE.test(s))].map((s) => [s, skill])),
          hp_max: m.hp, armor: { head: sp, body: sp }, ...(shield === undefined ? {} : { shield: { current: shield, max: shield } }),
        },
      });
    }
  }
  return { sides: call.sides, team: team.slice(0, TEAM_MAX) };
}

/**
 * `encounters.trauma_team`: a call of this fight. `round`: the one they come in; `team`: whoever is still on the way; `here`: the rows of
 * those who came, once they did. Gone with the fight.
 */
export interface TraumaCall { tier: TraumaTier; round: number; team: TeamMember[]; here?: { id: string; medic: boolean }[] }

/** The stored call; null for none, or one that cannot be read. The rows of `team` are checked as any new combatant is before they are used. */
export function readCall(json: unknown): TraumaCall | null {
  const o = parseJsonObject(json);
  const [tier, round, rawTeam, rawHere] = [TRAUMA_TIERS.find((t) => t === ownValue(o, 'tier')), ownValue(o, 'round'), ownValue(o, 'team'), ownValue(o, 'here')];
  if (!tier || typeof round !== 'number' || !Number.isSafeInteger(round) || round < 1) return null;
  const team = (Array.isArray(rawTeam) ? rawTeam.slice(0, TEAM_MAX) : []).flatMap((m): TeamMember[] => {
    const [row, weapon] = [asObject(ownValue(asObject(m), 'row')), asObject(ownValue(asObject(m), 'weapon'))];
    if (!row) return [];
    const [kind, name] = [ownValue(weapon, 'kind'), ownValue(weapon, 'name')];
    return [{
      medic: ownValue(asObject(m), 'medic') === true, row: row as unknown as TeamMember['row'],
      ...((kind === 'ranged' || kind === 'melee') && typeof name === 'string' && name !== '' && name.length <= 200 ? { weapon: { kind, name } } : {}),
    }];
  });
  if (!Array.isArray(rawHere)) return { tier, round, team };
  return {
    tier, round, team,
    here: rawHere.slice(0, TEAM_MAX).flatMap((h) => { const id = ownValue(asObject(h), 'id'); return typeof id === 'string' && id !== '' ? [{ id, medic: ownValue(asObject(h), 'medic') === true }] : []; }),
  };
}

/** What a row is in the team that came. */
export const teamRole = (call: TraumaCall | null, id: string): 'medic' | 'crew' | undefined => {
  const member = call?.here?.find((h) => h.id === id);
  return member && (member.medic ? 'medic' : 'crew');
};

/** Whether somebody of the team can look after the client now. */
const medicUp = (combatants: readonly CombatantView[]): boolean =>
  combatants.some((c) => c.trauma_team === 'medic' && !c.defeated && !c.dead && !c.unconscious && c.hp?.current !== 0);

export const callView = (call: TraumaCall | null, round: number | null, combatants: readonly CombatantView[]): TraumaCallView | null => call && ({
  tier: call.tier, rounds_left: call.here ? null : Math.max(1, call.round - (round ?? 0)), medic: medicUp(combatants),
});

/** Injured: HP lost, or a Critical Injury that is not treated. */
export const isHurt = (hp: { current: number; max: number }, injuries: readonly { treated?: boolean }[]): boolean => hp.current < hp.max || injuries.some((i) => !i.treated);

/** Why nobody can be called now; null: it can be done. */
export function callProblem(tier: TraumaTier | undefined, hurt: boolean, round: number | null, call: TraumaCallView | TraumaCall | null | undefined): string | null {
  if (call) return CALL_ERRORS.CALLED;
  if (!tier) return CALL_ERRORS.NOT_COVERED;
  if (!hurt) return CALL_ERRORS.NOT_HURT;
  return round === null ? CALL_ERRORS.NO_ROUNDS : null;
}

/** Why the team cannot leave with the client yet; null: it can. */
export function leaveProblem(call: TraumaCallView | null | undefined, client: { hp: { current: number; max: number }; stabilized: boolean; stasis: boolean; held: boolean; jackedIn: boolean }): string | null {
  if (!call || call.rounds_left !== null) return CALL_ERRORS.NOT_HERE;
  if (!call.medic) return CALL_ERRORS.NO_MEDIC;
  if (!client.stabilized && !client.stasis && client.hp.current < client.hp.max) return CALL_ERRORS.NOT_READY;
  if (client.held) return CALL_ERRORS.HELD;
  return client.jackedIn ? CALL_ERRORS.IN_RUN : null;
}

export interface TraumaCallResult { tier: TraumaTier; roll: number; sides: number; by: string }
export const callText = (r: TraumaCallResult): string => `${r.by} called Trauma Team: they come in ${r.roll} ${r.roll === 1 ? 'Round' : 'Rounds'} (1d${r.sides}).`;

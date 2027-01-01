/**
 * #534: who treats a Critical Injury or gives first aid, and with what (Core Rulebook PDF p.223-224). A treater is the character, a combatant
 * (first aid, #786) or an NPC of the campaign: what is stored for them counts, never what the request says. Pure: server and renderer share it.
 */
import type { RepairSkill } from '../data/itemRepair.js';
import type { NpcRole } from '../data/npcRole.js';
import { HOSPITAL_TREATMENT_HOURS } from '../rules/services.js';
import { dedupNameKey } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { inRange } from '../rules/medtech.js';
import { cleanCombatantSkills, cleanCombatantStats, skillLookupFromMap } from './combatants.js';
import { AID_ERRORS, HEAL_SKILLS, TREATMENT_KINDS, type HealSkill, type TreatmentKind, type TreatmentOption } from './rules.js';

/** Cybertech treats injuries to cyberware that replaced a body part; it stabilizes nobody. */
export type CareSkill = HealSkill | 'Cybertech';
/** What a helper can be asked for: care, or a repair (#536, #588). */
export type HelperSkill = CareSkill | RepairSkill;
export const CARE_SKILLS: readonly CareSkill[] = [...HEAL_SKILLS, 'Cybertech'];

export const CARE_ERRORS = {
  /** 400 */
  OWN_TREATMENT: 'Nobody can do a Treatment on themselves: choose who treats the character',
  /** 409s */
  SURGERY: 'Only a Medtech who has learned Surgery can do that',
  NOT_CYBER: 'Cybertech only treats a body part that is cyberware',
  IN_FIGHT: 'They are in the fight: their first aid is an Action of theirs',
} as const;

/** What one attempt takes, whether it works or not. */
export const CARE_TIME: Readonly<Record<TreatmentKind, string>> = { quick_fix: '1 minute', treatment: `${HOSPITAL_TREATMENT_HOURS} hours` };

/** The NPC record of a treater, as stored (untrusted JSON columns). */
export interface TreaterRecord extends NpcRole { stats: unknown; skills: unknown }
/** What the GM says where nothing is stored. */
export interface TypedNumbers { tech?: number; level?: number }

/** Whether this NPC is somebody in the fight: by their record, by name where a row was added without one. Who is down is still there. */
export const isInFight = (npc: { id: string; name: string }, rows: readonly { kind: string; npc_id?: string | null; name: string; vehicle?: unknown }[]): boolean =>
  rows.some((c) => c.kind === 'npc' && !c.vehicle && (c.npc_id ? c.npc_id === npc.id : dedupNameKey(c.name) === dedupNameKey(npc.name)));

/** A name for the record and the GM. */
export const careName = (name: string): string => capCodePoints(stripInvisible(name).trim(), 60) || 'an NPC';

/** Whether that level makes the Skill usable; Surgery is only learned, never tried at level 0. */
export const knowsSkill = (skill: HelperSkill, level: number | undefined): boolean => skill !== 'Surgery' || (level ?? 0) >= 1;

/**
 * The numbers an NPC rolls with, else the fixed text of what is missing. Surgery nobody entered is the GM's word for a Medtech only, at
 * most twice their rank (Medicine is a Role Ability, p.149-150).
 */
export function treaterNumbers(npc: TreaterRecord, skill: HelperSkill, typed: TypedNumbers): { tech: number; level: number } | string {
  const stored = skillLookupFromMap(cleanCombatantSkills(npc.skills))(skill);
  const level = stored ?? typed.level ?? 0;
  const theirWord = stored === undefined && npc.role === 'Medtech' && inRange(typed.level, Math.min(10, 2 * (npc.role_ability_rank ?? 10)));
  if (!knowsSkill(skill, stored) && !theirWord) return CARE_ERRORS.SURGERY;
  const tech = cleanCombatantStats(npc.stats).TECH ?? typed.tech;
  return tech === undefined ? AID_ERRORS.THEIR_TECH : { tech, level };
}

/** What has to be asked about this NPC: numbers nobody stored. `never`: they cannot use the Skill at all. */
export function askTreater(npc: TreaterRecord, skill: HelperSkill): { tech: boolean; level: boolean; never: boolean } {
  const stored = skillLookupFromMap(cleanCombatantSkills(npc.skills))(skill);
  const never = !knowsSkill(skill, stored) && (stored !== undefined || npc.role !== 'Medtech');
  return { tech: cleanCombatantStats(npc.stats).TECH === undefined, level: stored === undefined, never };
}

/** The Skills that treat this injury: its own, and Cybertech at the lowest DV listed when the part is, or may be, cyberware. */
export function careOptions(options: readonly TreatmentOption[], cyber: unknown): { skill: CareSkill; dv: number }[] {
  return cyber && options.length > 0 ? [...options, { skill: 'Cybertech', dv: Math.min(...options.map((o) => o.dv)) }] : [...options];
}

/** World-state `care_done`: the newest Quick Fixes and Treatments, each told to the GM once. */
export interface CareDone {
  injury: string;
  kind: TreatmentKind;
  /** The NPC's name; absent: the character did it themselves. */
  by?: string;
  skill: CareSkill;
  success: boolean;
  /** ISO time of the request. */
  at: string;
}
export const CARE_DONE_MAX = 20;

/** What the GM reads: every attempt after `since` (their last message; undefined: they have not spoken yet); undefined without one. */
export function careForGM(raw: unknown, since: string | undefined): { injury: string; kind: string; by: string; skill: CareSkill; success: boolean; time: string }[] | undefined {
  const list = (Array.isArray(raw) ? raw : []).slice(-CARE_DONE_MAX).flatMap((entry) => {
    const o = asObject(entry);
    const [injury, by, success, at] = ['injury', 'by', 'success', 'at'].map((k) => ownValue(o, k));
    const kind = TREATMENT_KINDS.find((k) => k === ownValue(o, 'kind'));
    const skill = CARE_SKILLS.find((s) => s === ownValue(o, 'skill'));
    if (!kind || !skill || typeof injury !== 'string' || typeof success !== 'boolean' || typeof at !== 'string') return [];
    if (since !== undefined && !(Date.parse(at) > Date.parse(since))) return [];
    return [{ injury: capCodePoints(injury, 100), kind: kind === 'quick_fix' ? 'Quick Fix' : 'Treatment', by: typeof by === 'string' ? careName(by) : 'the character', skill, success, time: CARE_TIME[kind] }];
  });
  return list.length > 0 ? list : undefined;
}

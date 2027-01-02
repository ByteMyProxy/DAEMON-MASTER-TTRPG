/**
 * Dice Tray server roll (#470, plan Assumption 4 / A7): pure helpers for `POST /api/game/roll`.
 *
 * With an active campaign and a picked skill that names a STAT, the body carries `campaign_id` and `stat_name` (never
 * `stat`): the server reads that STAT itself, adds the character's wound term and applies the worn-armor penalty
 * (REF/DEX/MOVE) or Humanity (EMP). Otherwise (no campaign, or no STAT key) the body is the old free roll with the
 * typed `stat`: the server refuses a campaign roll without `stat_name`. A role ability uses `roleRollBody` (#652).
 */
import type { DrugEffects } from '@shared/rules/drugEffects';
import { CPR_STATS, SKILL_NAME_RE } from '@shared/combat/combatants';
import type { CprStat } from '@shared/combat/combatants';
import type { RequestTerm, RollModifier } from '@shared/dice/modifiers';
import type { PlayerRollBlock } from '@shared/types/chat';
import type { CyberpunkCharacter, CyberpunkRole } from '@shared/types/character';
import { plainSkill } from '@shared/data/skillBonus';
import type { SkillCatalogMap } from '@shared/rules/improvement';
import type { InterfaceAbility } from '@shared/netrunning/programEffects';
import { readOpposedBlock } from '@shared/dice/opposed';
import type { SkillRollResponse } from '@shared/types/combat';
import type { ImpactRequest } from '@shared/rules/charismaticImpact';
import type { Involves } from '@shared/combat/injuryEffects';
import type { BodyEffect } from '@shared/rules/derived';
import { linkedStat, statDisplay } from './statDisplay';

export interface DiceTrayRollInput {
  campaignId: string | null | undefined;
  /** The picked skill's STAT key; anything outside CPR_STATS sends the typed `stat` as a free roll. */
  statName: string | null | undefined;
  stat: number;
  skill: number;
  /** #471: optional; sent only when `validDv` holds (finite integer >= 1). */
  dv?: number;
  terms: readonly RequestTerm[];
  /** #549: the Skill, for the cyberware that adds to it, and the pieces whose condition the player ticked. */
  skillName?: string;
  cyberware?: readonly string[];
  /** #532: what the check involves; only a campaign roll says it. */
  involves?: readonly Involves[];
}

/** The name the server takes for a Skill: a specialty it cannot ("Language (Español)") goes by its base, which has the bonuses anyway. */
function sentSkillName(name: string | undefined): string | undefined {
  const own = name?.trim() ?? '';
  return [own, plainSkill(own)].find((n) => SKILL_NAME_RE.test(n));
}

/** #471 (S5): a DV is sent only as a finite integer >= 1. */
export function validDv(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1;
}

function cprStat(name: string | null | undefined): CprStat | undefined {
  return CPR_STATS.find((s) => s === name);
}

export function diceTrayRollBody(i: DiceTrayRollInput): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const statName = cprStat(i.statName);
  if (i.campaignId && statName !== undefined) {
    body.campaign_id = i.campaignId;
    body.stat_name = statName;
    if (i.involves) body.involves = [...i.involves];
    const skillName = sentSkillName(i.skillName);
    if (skillName !== undefined) {
      body.skill_name = skillName;
      if (i.cyberware?.length) body.cyberware = [...i.cyberware];
    }
  } else {
    body.stat = i.stat;
  }
  body.skill = i.skill;
  if (validDv(i.dv)) body.dv = i.dv;
  if (i.terms.length > 0) body.modifiers = [...i.terms];
  return body;
}

/** #652: a role-ability check, 1d10 + rank and no STAT; with a campaign the server reads the rank itself (#504) and adds the wound term. */
export function roleRollBody(i: {
  campaignId: string | null | undefined; rank: number; dv?: number; terms: readonly RequestTerm[];
  /** #503: whose ability it is, for a character with several Roles. */
  role?: CyberpunkRole;
  /** #564: the server adds this ability's Rezzed Boosters (a campaign roll only). */
  ability?: InterfaceAbility;
  involves?: readonly Involves[];
  /** #504: what a Charismatic Impact check is for (a campaign roll only). */
  impact?: ImpactRequest;
}): Record<string, unknown> {
  const body: Record<string, unknown> = { role_ability: true, ...(i.campaignId ? {} : { skill: i.rank }) };
  if (i.campaignId) {
    if (i.impact) body.impact = { ...i.impact };
    body.campaign_id = i.campaignId;
    if (i.role !== undefined) body.role = i.role;
    if (i.involves) body.involves = [...i.involves];
    if (i.ability !== undefined) body.interface_ability = i.ability;
  }
  if (validDv(i.dv)) body.dv = i.dv;
  if (i.terms.length > 0) body.modifiers = [...i.terms];
  return body;
}

const isStat = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 20;

/**
 * The STAT the chat roll block shows: the server's echoed effective `stat` when present (never the typed value), and
 * its `base_stat` when the server changed it (armor penalty, Humanity).
 */
export function diceTrayChatStat(resp: { stat?: unknown; base_stat?: unknown }, typedStat: number): { stat: number; base_stat?: number } {
  const stat = isStat(resp.stat) ? resp.stat : typedStat;
  return isStat(resp.base_stat) && resp.base_stat !== stat ? { stat, base_stat: resp.base_stat } : { stat };
}

/** The `POST /api/game/roll` answer fields the chat block reads (`success` only when a DV was sent, #471). */
export interface ServerRollResponse {
  d10Roll: number;
  total: number;
  critical: boolean;
  fumble: boolean;
  explodingD10?: number;
  penaltyD10?: number;
  success?: boolean;
  modifier?: number;
  applied_modifiers?: RollModifier[];
  stat?: unknown;
  base_stat?: unknown;
  skill?: number;
  /** #493: the opponent's own roll. */
  opposed?: SkillRollResponse['opposed'];
  /** #504: what a Charismatic Impact check was for, with the DV it had. */
  impact?: SkillRollResponse['impact'];
}

/**
 * #471: the chat roll block for a server skill check (Roll Now, Dice Tray). The expression is the skill-check shape of
 * `ROLL_EXPRESSION_RE`; `stat` is the server's effective STAT; `modifiers` the server's `applied_modifiers`; `hit`
 * is the server's `success` only when there was a DV: the one of the audience (#504), else the valid one that was sent. The rank of a
 * Role Ability is the server's. `baseStat` is set when the server changed the STAT.
 */
export function playerRollFromServer(
  resp: ServerRollResponse,
  label: string,
  skillLevel: number,
  dv?: number,
): { block: PlayerRollBlock; baseStat?: number } {
  const chatStat = diceTrayChatStat(resp, 0);
  const level = isStat(resp.skill) ? resp.skill : skillLevel;
  const against = resp.impact ? resp.impact.dv : dv;
  const modifier = typeof resp.modifier === 'number' && Number.isInteger(resp.modifier) ? resp.modifier : 0;
  const extra = resp.explodingD10 !== undefined
    ? `+crit(${resp.explodingD10}) `
    : resp.penaltyD10 !== undefined
    ? `-fumble(${resp.penaltyD10}) `
    : '';
  const block: PlayerRollBlock = {
    label,
    expression: `1d10(${resp.d10Roll}) ${extra}+ stat(${chatStat.stat}) + skill(${level}) + mod(${modifier})`,
    d10: resp.d10Roll,
    stat: chatStat.stat,
    skill: level,
    modifier,
    modifiers: Array.isArray(resp.applied_modifiers) ? resp.applied_modifiers : [],
    total: resp.total,
    crit: resp.critical,
    fumble: resp.fumble,
    explodingD10: resp.explodingD10,
    penaltyD10: resp.penaltyD10,
  };
  if (validDv(against)) {
    block.dv = against;
    if (typeof resp.success === 'boolean') block.hit = resp.success;
  }
  if (resp.impact) {
    const { act, audience, npc } = resp.impact;
    block.impact = { act, audience, ...(npc ? { npc_id: npc.id } : {}), ...(npc?.dislikes ? { dislikes: true as const } : {}) };
  }
  if (resp.opposed) {
    const { side, opponent } = resp.opposed;
    const opposed = readOpposedBlock({ ...opponent, side, d10: opponent.d10Roll });
    if (opposed) {
      block.opposed = opposed;
      block.hit = resp.success === true;
    }
  }
  return chatStat.base_stat !== undefined ? { block, baseStat: chatStat.base_stat } : { block };
}

/** Dice Tray skill entry: a sheet skill, or the synthetic role-ability entry (`stat: '_role'`). */
export interface DiceTraySkillEntry {
  name: string;
  level: number;
  stat: string;
}

export const ROLE_STAT_SENTINEL = '_role';

/**
 * #471: what picking a Dice Tray skill fills in. A role entry: STAT 0 and the sentinel key. Any other: the linked
 * STAT (catalog row, then sheet; `linkedStat`) and its displayed value through `statDisplay`, so a free roll sends a
 * lowered EMP and a BODY raised by the working implants `body` (#487). Armor is not applied here: a campaign roll gets
 * it on the server. An unknown STAT fills '0' and ''.
 */
export function diceTrayFill(
  entry: DiceTraySkillEntry,
  char: Pick<CyberpunkCharacter, 'stats' | 'humanity'> | null | undefined,
  catalogMap: SkillCatalogMap,
  body: readonly BodyEffect[] = [],
  drugs: DrugEffects['stats'] = [],
): { stat: string; statName: string; skill: string } {
  const skill = String(entry.level);
  if (entry.stat === ROLE_STAT_SENTINEL) return { stat: '0', statName: ROLE_STAT_SENTINEL, skill };
  const statName = linkedStat(entry, catalogMap);
  if (statName === undefined) return { stat: '0', statName: '', skill };
  const shown = statDisplay(statName, char?.stats?.[statName], { armorPenalty: 0, humanity: char?.humanity, body, drugs });
  return { stat: shown.value !== null ? String(shown.value) : '0', statName, skill };
}

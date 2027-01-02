/**
 * Roll Now (#468, #471): plan a roll from a parsed GM ROLL_REQUEST (pure; ChatPanel executes the plan).
 *
 * Order (plan .omc/02_plans/resolved/issue-471.md):
 * 1. A `/death save/i` label is always a raw 1d10: no crits, no modifiers (FAQ p.2), whatever else it carries.
 * 2. Dice: `1d100` is a percentile roll; d6, or more than one d10, is a raw roll (modifiers ignored); any other
 *    dice are refused. Only a single d10 that names a STAT or a skill continues as a check.
 * 3. Role ability (roleAbilityName, rank integer 0-10): a server check with the rank and no STAT (#652).
 * 4. Skill: the skill's linked STAT (catalog row, then sheet entry, Core PDF p.82) wins over a GM-named STAT; a
 *    skill with no usable linked STAT, or an unknown skill, uses the GM STAT at the sheet level (else 0); with no
 *    GM STAT it is refused. A bare `Science` takes the one specialty on the sheet; several are refused (#496). An opposed request (#493) goes along with a STAT, skill or role check only. A STAT-only request is a STAT check at level 0. Server checks go to POST /api/game/roll.
 */
import { abilityIn } from '@shared/netrunning/programEffects';
import { IMPACT_ROLE, type ImpactRequest } from '@shared/rules/charismaticImpact';
import type { InterfaceAbility } from '@shared/netrunning/programEffects';
import type { RollRequestBlock } from '@shared/types/chat';
import type { RollModifier } from '@shared/dice/modifiers';
import type { CyberpunkCharacter, CyberpunkRole } from '@shared/types/character';
import { hasRoleCheck, roleOfAbility } from '@shared/types/character';
import { hasRole, rankIn, ROLE_RANK_ERRORS } from '@shared/rules/roleRanks';
import { isSpecialisationBase, normSkillName, parseSpecialised, resolveCatalogSkill } from '@shared/rules/improvement';
import type { SkillCatalogMap } from '@shared/rules/improvement';
import { withChipSkills } from '@shared/data/chipGear';
import type { SkillChipView } from '@shared/data/skillChip';
import { CPR_STATS, SKILL_NAME_RE } from '@shared/combat/combatants';
import type { CprStat } from '@shared/combat/combatants';
import { linkedStat } from './statDisplay';
import type { Involves } from '@shared/combat/injuryEffects';
import type { OpposedRequest } from '@shared/dice/opposed';
import { diceTrayRollBody, roleRollBody, validDv } from './diceTrayRoll';

/** Fixed texts only (S6): never LLM text, never `err.message` of a non-ApiError. */
export const ROLL_NOW_ERRORS = {
  UNKNOWN_SKILL: 'Roll request names an unknown skill and no STAT',
  UNSUPPORTED_DICE: 'Roll request uses dice the app does not roll',
  WHICH_SPECIALTY: 'The character has several specialties of this skill; the GM has to name one',
  OPPOSED_CHECK: 'Roll request names no STAT or skill for the player\'s side',
  NO_ROLE_CHECK: ROLE_RANK_ERRORS.NO_CHECK,
  NO_ROLE_RANK: ROLE_RANK_ERRORS.NOT_SET,
  NO_CHARACTER: 'No character in this campaign',
  NO_CAMPAIGN: 'Open a campaign to roll a skill check',
  FAILED: 'Roll failed',
} as const;

export type RollNowPlan =
  | {
    kind: 'server'; label: string; statName: CprStat; skillLevel: number; modifiers: RollModifier[]; dv?: number; opposed?: OpposedRequest;
    /** The GM-named STAT when the linked STAT replaced it. */
    gmStatIgnored?: CprStat;
    /** #549: the Skill as the sheet has it. */
    skillName?: string;
  }
  | { kind: 'role'; role: CyberpunkRole; label: string; rank: number; modifiers: RollModifier[]; dv?: number; opposed?: OpposedRequest; ability?: InterfaceAbility; /** #504 */ impact?: ImpactRequest }
  | { kind: 'raw'; label: string; count: number; sides: 6 | 10; dv?: number }
  | { kind: 'percentile'; label: string; dv?: number }
  | { kind: 'refused'; error: string };

export type RollNowCharacter = Pick<CyberpunkCharacter, 'skills' | 'role' | 'role_ability_rank' | 'role_ranks'>;

const DEATH_SAVE_RE = /death save/i;
export const isDeathSave = (request: Pick<RollRequestBlock, 'label'>): boolean => DEATH_SAVE_RE.test(request.label);
const DICE_RE = /^(\d{1,2})d(\d{1,3})$/;
/** Raw Roll Now counts stay 1-10 as before #471. */
const MAX_RAW_COUNT = 10;

const isLevel = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10;

/** `GM named COOL; rolled with the linked STAT REF` (CPR_STATS keys only). */
export function gmStatNote(gmStat: CprStat, linked: CprStat): string {
  return `GM named ${gmStat}; rolled with the linked STAT ${linked}`;
}

/** The Role and rank for an ability of one of the character's Roles (#503), why it is not rolled (#501), or undefined for any other skill. */
function roleRank(char: RollNowCharacter, skill: string): { role: CyberpunkRole; rank: number } | string | undefined {
  const role = roleOfAbility(skill);
  if (role === undefined || !hasRole(char, role)) return undefined;
  if (!hasRoleCheck(role)) return ROLL_NOW_ERRORS.NO_ROLE_CHECK;
  const rank = rankIn(char, role);
  return rank === null ? ROLL_NOW_ERRORS.NO_ROLE_RANK : { role, rank };
}

/** The person a request is rolled against: not on a Death Save, nor for a NET ability, whose contests have their own resolver (the server refuses the pair). */
export function opposedOf(request: RollRequestBlock): OpposedRequest | undefined {
  return DEATH_SAVE_RE.test(request.label) || netAbilityOf(request) !== undefined ? undefined : request.opposed;
}

function netAbilityOf(request: RollRequestBlock): InterfaceAbility | undefined {
  return request.skill?.trim().toLowerCase() === 'interface' ? abilityIn(request.label) : undefined;
}

export function planRollNow(
  request: RollRequestBlock,
  char: RollNowCharacter | null | undefined,
  catalogMap: SkillCatalogMap,
  /** #550: a Skill the character only has on a chip is on no sheet; it rolls at level 0 and the server adds the chip. */
  chips: readonly SkillChipView[] = [],
): RollNowPlan {
  const label = request.label;
  const dv = validDv(request.dv) ? request.dv : undefined;
  const netAbility = netAbilityOf(request);
  const asked = opposedOf(request);
  const withDv = <T extends object>(p: T): T & { dv?: number } => (dv !== undefined ? { ...p, dv } : p);
  /** A check: against the person who resists it, else against the DV. */
  const check = <T extends object>(p: T): T & { dv?: number; opposed?: OpposedRequest } =>
    (asked ? { ...p, opposed: { ...asked, ...(request.skill && SKILL_NAME_RE.test(request.skill) ? { player_skill: request.skill } : {}) } } : withDv(p));

  if (DEATH_SAVE_RE.test(label)) return { kind: 'raw', label, count: 1, sides: 10 };

  const m = typeof request.dice === 'string' ? DICE_RE.exec(request.dice) : null;
  if (!m) return { kind: 'refused', error: ROLL_NOW_ERRORS.UNSUPPORTED_DICE };
  const count = Math.min(MAX_RAW_COUNT, Math.max(1, parseInt(m[1], 10)));
  const sides = parseInt(m[2], 10);
  if (sides === 100) {
    return parseInt(m[1], 10) === 1
      ? withDv({ kind: 'percentile' as const, label })
      : { kind: 'refused', error: ROLL_NOW_ERRORS.UNSUPPORTED_DICE };
  }
  if (sides !== 6 && sides !== 10) return { kind: 'refused', error: ROLL_NOW_ERRORS.UNSUPPORTED_DICE };
  const skillName = request.skill;
  const gmStat = CPR_STATS.find((s) => s === request.stat);
  if (asked && sides === 10 && count === 1 && gmStat === undefined && !skillName) return { kind: 'refused', error: ROLL_NOW_ERRORS.OPPOSED_CHECK };
  if (sides === 6 || count > 1 || (gmStat === undefined && !skillName)) {
    return withDv({ kind: 'raw' as const, label, count, sides: sides as 6 | 10 });
  }

  if (!char) return { kind: 'refused', error: ROLL_NOW_ERRORS.NO_CHARACTER };
  const modifiers = [...(request.modifiers ?? [])];

  if (!skillName) {
    return check({ kind: 'server' as const, label, statName: gmStat as CprStat, skillLevel: 0, modifiers });
  }

  const ability = roleRank(char, skillName);
  if (typeof ability === 'string') return { kind: 'refused', error: ability };
  if (ability !== undefined) {
    // #504: against the DV of the audience, never against a person's roll
    if (ability.role === IMPACT_ROLE && request.impact) return withDv({ kind: 'role' as const, label, ...ability, modifiers, impact: request.impact });
    return check({ kind: 'role' as const, label, ...ability, modifiers, ...(netAbility ? { ability: netAbility } : {}) });
  }

  const want = skillName.trim().toLowerCase();
  const held = withChipSkills(
    (Array.isArray(char.skills) ? char.skills : []).filter((s) => typeof s?.name === 'string'), chips, (name) => ({ name, level: 0, stat: '' }),
  );
  const onChip = (name: string): boolean => chips.some((c) => normSkillName(c.skill) === normSkillName(name));
  let sheet = held.find((s) => s.name.toLowerCase() === want);
  if (!sheet && isSpecialisationBase(skillName)) {
    // #496: the sheet has the skill per specialty; the only one of its kind is meant
    const own = held.filter((s) => ((isLevel(s.level) && s.level > 0) || onChip(s.name)) && normSkillName(parseSpecialised(s.name.trim())?.base ?? '') === want);
    if (own.length > 1) return { kind: 'refused', error: ROLL_NOW_ERRORS.WHICH_SPECIALTY };
    sheet = own[0];
  }
  const skillLevel = sheet && isLevel(sheet.level) ? sheet.level : 0;
  const known = sheet !== undefined || resolveCatalogSkill(catalogMap, skillName) !== undefined;
  const rolled = { kind: 'server' as const, label, skillLevel, modifiers, skillName: sheet?.name ?? skillName };
  const linked = known ? linkedStat({ name: skillName, stat: sheet?.stat }, catalogMap) : undefined;

  if (linked !== undefined) {
    const plan = check({ ...rolled, statName: linked });
    return gmStat !== undefined && gmStat !== linked ? { ...plan, gmStatIgnored: gmStat } : plan;
  }
  if (gmStat !== undefined) return check({ ...rolled, statName: gmStat });
  return { kind: 'refused', error: ROLL_NOW_ERRORS.UNKNOWN_SKILL };
}

/** The `POST /api/game/roll` body of a planned check. `cyberware`: the pieces whose condition the player ticked (#549); `involves`: `involvesToSend` (#532). */
export function rollNowBody(plan: Extract<RollNowPlan, { kind: 'server' | 'role' }>, campaignId: string, cyberware: readonly string[] = [], involves?: readonly Involves[]): Record<string, unknown> {
  const terms = plan.modifiers.map((t) => ({ source: 'gm' as const, label: t.label, value: t.value }));
  const body = plan.kind === 'role'
    ? roleRollBody({ campaignId, role: plan.role, rank: plan.rank, dv: plan.dv, terms, ability: plan.ability, impact: plan.impact, involves })
    : diceTrayRollBody({ campaignId, statName: plan.statName, stat: 0, skill: plan.skillLevel, dv: plan.dv, terms, skillName: plan.skillName, cyberware, involves });
  return plan.opposed ? { ...body, opposed: plan.opposed } : body;
}

/** Apply an async Roll Now answer only for the same non-empty campaign while the panel is still mounted. */
export function shouldApplyRollAnswer(captured: string, current: string | null | undefined, mounted: boolean): boolean {
  return mounted && captured !== '' && captured === current;
}

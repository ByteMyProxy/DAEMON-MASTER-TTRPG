/**
 * Skill Chip and Pain Editor (#550, Core Rulebook PDF p.113, p.361). A working Skill Chip gives the one Skill it was made
 * for the printed level, unless the character's own level is that high already; the dearer one is for a Skill with (x2)
 * cost. A working Pain Editor makes the character ignore the Seriously Wounded state; Mortally Wounded is another state.
 *
 * Pure, for the server and the UI. What a chip does is read from its catalog text when it is needed (#252); which Skill
 * it was made for is `item_data.chip_skill` of its row, written by the server only and only once.
 */
import type { AttackKind } from '../combat/rules.js';
import type { RollModifier } from '../dice/modifiers.js';
import { SKILL_NAME_RE } from '../combat/combatants.js';
import { isSpecialisationBase, normSkillName, parseSpecialised, type SkillCatalogMap } from '../rules/improvement.js';
import { asObject, ownValue } from '../utils/rawObject.js';

export const CHIP_SKILL_KEY = 'chip_skill';

export const CHIP_ERRORS = Object.freeze({
  INVALID: 'Invalid skill',
  NOT_A_CHIP: 'This is not a Skill Chip',
  NAMED: 'The Skill of this chip is already chosen',
  UNKNOWN: 'That Skill is not in the catalog',
  SPECIALTY: 'Name the specialty of that Skill',
  NEEDS_X2: 'A Skill with (x2) cost needs the (x2) Skill Chip',
  ONLY_X2: 'The (x2) Skill Chip is for a Skill with (x2) cost',
  CHOOSE: 'Choose the Skill of this chip first',
} as const);

/** One working Skill Chip whose Skill is known. */
export interface SkillChipView { skill: string; level: number }

const TEXT_MAX = 2000;
const LEVEL_RE = /\bSkill\b[^.]{0,120}? at (?:Level |\+)(\d{1,2})\b/i;
const PAIN_RE = /\bignor(?:es?|ing) [^.]{0,80}\bSeriously Wounded\b/i;

/** The level a Skill Chip gives, undefined when the text does not say one from 1 to 10. */
export function readChipLevel(description: unknown): number | undefined {
  const level = typeof description === 'string' ? Number(LEVEL_RE.exec(description.slice(0, TEXT_MAX))?.[1]) : NaN;
  return level >= 1 && level <= 10 ? level : undefined;
}

export const readPainEditor = (description: unknown): boolean =>
  typeof description === 'string' && PAIN_RE.test(description.slice(0, TEXT_MAX));

/** The Skill as it is stored for this chip, or the fixed text why it cannot be made for it. `raw` is untrusted. */
export function readChipSkill(raw: unknown, chipName: string, catalog: SkillCatalogMap): { skill: string } | { error: string } {
  if (typeof raw !== 'string' || !SKILL_NAME_RE.test(raw.trim())) return { error: CHIP_ERRORS.INVALID };
  const name = raw.trim();
  if (isSpecialisationBase(name)) return { error: CHIP_ERRORS.SPECIALTY };
  const special = parseSpecialised(name);
  const row = catalog.get(normSkillName(name)) ?? (special ? catalog.get(normSkillName(special.base)) : undefined);
  if (!row) return { error: CHIP_ERRORS.UNKNOWN };
  if (row.mult === 2 !== /\(x2\)/i.test(chipName)) return { error: row.mult === 2 ? CHIP_ERRORS.NEEDS_X2 : CHIP_ERRORS.ONLY_X2 };
  return { skill: special ? `${special.base} (${special.spec})` : row.name };
}

/** The Skill a stored row was made for, undefined while it is not chosen. */
export function chipSkillOf(itemData: unknown): string | undefined {
  const skill = ownValue(asObject(itemData), CHIP_SKILL_KEY);
  return typeof skill === 'string' && SKILL_NAME_RE.test(skill) ? skill : undefined;
}

function termOver(chips: readonly SkillChipView[], fits: (skill: string) => boolean, own: number): RollModifier | null {
  const best = Math.max(0, ...chips.filter((c) => fits(normSkillName(c.skill))).map((c) => c.level));
  return best > own ? { source: 'cyberware', label: 'Skill Chip', value: best - own } : null;
}

/** What a chip adds to a check with exactly this Skill (a specialty by its full name) over the character's own level. */
export const chipTerm = (chips: readonly SkillChipView[], skill: string, own: number): RollModifier | null =>
  termOver(chips, (s) => s === normSkillName(skill), own);

/** The same for an attack, whose level is `attackSkillLevel`: Martial Arts counts the best form, trained or on a chip. */
export function attackChipTerm(chips: readonly SkillChipView[], kind: AttackKind, weaponSkill: string | undefined, own: number): RollModifier | null {
  if (kind === 'martial_arts') return termOver(chips, (s) => s.startsWith('martial arts ('), own);
  const skill = kind === 'ranged' ? weaponSkill : kind === 'thrown' ? 'Athletics' : kind === 'melee' ? 'Melee Weapon' : 'Brawling';
  return skill === undefined ? null : chipTerm(chips, skill, own);
}

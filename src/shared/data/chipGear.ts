/**
 * What the working chips in the body do to the character's rolls (#550): the Skills on Skill Chips, and whether a Pain
 * Editor makes them ignore the Seriously Wounded state. Pure, for the server and the sheet.
 */
import { readCyberware, type CyberwareLookup, type CyberwareRowInput } from './cyberwareInstall.js';
import { chipSkillOf, type SkillChipView } from './skillChip.js';
import { normSkillName } from '../rules/improvement.js';

export interface ChipGear { chips: readonly SkillChipView[]; painless: boolean }

export const NO_CHIP_GEAR: ChipGear = Object.freeze({ chips: Object.freeze([]), painless: false });

/** Rows of other categories are ignored. A chip whose Skill is not chosen does nothing. */
export function chipGear(rows: readonly (CyberwareRowInput & { item_category?: string })[], lookup: CyberwareLookup): ChipGear {
  const cyberware = rows.filter((r) => r.item_category === undefined || r.item_category === 'cyberware');
  if (cyberware.length === 0) return NO_CHIP_GEAR;
  const data = new Map(cyberware.map((r) => [r.id, r.item_data]));
  const chips: SkillChipView[] = [];
  let painless = false;
  for (const { id, working, rules } of readCyberware(cyberware, lookup)) {
    if (!working) continue;
    if (rules.ignores_serious) painless = true;
    const skill = rules.chip_level === undefined ? undefined : chipSkillOf(data.get(id));
    if (rules.chip_level !== undefined && skill !== undefined) chips.push({ skill, level: rules.chip_level });
  }
  return { chips, painless };
}

/** The sheet's Skills and, at level 0, those the character only has on a chip, with the STAT `statOf` gives. */
export function withChipSkills<T extends { name: string }>(skills: readonly T[], chips: readonly SkillChipView[], entry: (skill: string) => T): T[] {
  const held = new Set(skills.map((s) => normSkillName(s.name)));
  const missing = [...new Map(chips.map((c) => [normSkillName(c.skill), c.skill]))].filter(([key]) => !held.has(key));
  return [...skills, ...missing.map(([, skill]) => entry(skill))];
}

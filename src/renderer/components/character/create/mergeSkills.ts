import type { CharacterSkill } from '@shared/types/character';
import type { Skill } from '@shared/types/gamedata';
import { CORE_SLUG } from '@shared/types/gamedata';
import { characterSkillName, normSkillName } from '@shared/rules/improvement';
import { BASIC_SKILL_NAMES, CULTURAL_LANGUAGE } from './wizardState';

/** Merged list cap (library schema `maxItems` is 100); only catalog-derived level-0 rows are dropped. */
export const MAX_MERGED_SKILLS = 90;

function isCore(skill: Skill): boolean {
  const source = skill.source;
  return source === undefined || source === CORE_SLUG;
}

/**
 * Merge the catalog skill list with the wizard's state skills.
 * Core/base catalog rows come first; catalog rows are deduped on the resolved (display-alias,
 * case-insensitive) name, first wins; a row matching a state skill shows that state skill.
 * Every state skill is kept; catalog-only level-0 rows are capped so the list is <= 90.
 */
export function mergeSkills(catalogSkills: Skill[], stateSkills: CharacterSkill[]): CharacterSkill[] {
  const stateByKey = new Map<string, CharacterSkill>();
  for (const s of stateSkills) {
    const key = normSkillName(s.name);
    if (!stateByKey.has(key)) stateByKey.set(key, s);
  }

  const ordered = [...catalogSkills.filter(isCore), ...catalogSkills.filter((s) => !isCore(s))];
  const seen = new Set<string>();
  const used = new Set<CharacterSkill>();
  const entries: { skill: CharacterSkill; fromCatalog: boolean }[] = [];

  for (const row of ordered) {
    const key = normSkillName(characterSkillName(row.name));
    if (seen.has(key)) continue;
    seen.add(key);
    const existing = stateByKey.get(key);
    if (existing) {
      used.add(existing);
      entries.push({ skill: existing, fromCatalog: false });
    } else {
      entries.push({ skill: { name: row.name, level: 0, stat: row.stat }, fromCatalog: true });
    }
  }
  for (const s of stateSkills) {
    if (!used.has(s)) entries.push({ skill: s, fromCatalog: false });
  }

  let catalogSlots = Math.max(0, MAX_MERGED_SKILLS - stateSkills.length);
  const result: CharacterSkill[] = [];
  for (const e of entries) {
    if (e.fromCatalog) {
      if (catalogSlots === 0) continue;
      catalogSlots--;
    }
    result.push(e.skill);
  }
  return result;
}

/** True while the state holds only Basic Skills and the free cultural language (full list not loaded yet). */
export function needsFullSkillList(skills: CharacterSkill[]): boolean {
  return skills.every((s) => BASIC_SKILL_NAMES.has(s.name) || s.name === CULTURAL_LANGUAGE.name);
}

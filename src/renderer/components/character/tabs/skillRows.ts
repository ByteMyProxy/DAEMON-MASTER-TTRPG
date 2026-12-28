// Pure SkillsTab/OverviewTab helpers implementing the #259 "Skill naming rules":
// a catalog row matches only the stored skill named characterSkillName(row) (by normSkillName) and
// spends under that stored name; every other stored skill (variants, legacy bare names, custom skills)
// is its own row; costs come from the shared IP rules and catalog multipliers.
import {
  SKILL_PRICE_UNKNOWN,
  buildSkillCatalogMap,
  characterSkillName,
  isSpecialisationBase,
  normSkillName,
  resolveCatalogSkill,
  skillIpCostOrNull,
} from '@shared/rules/improvement';
import type { SkillCatalogMap } from '@shared/rules/improvement';

export interface SkillRow {
  /** Unique React key. */
  key: string;
  /** Display name: the stored name, or the stored-style name for an unmatched catalog row. */
  name: string;
  /** Name sent to /ip/spend. */
  spendName: string;
  stat: string;
  level: number;
  /** Absent when the catalog does not have the skill. */
  mult?: 1 | 2;
  /** IP cost of the next level, or null at the maximum / for an invalid stored level. */
  cost: number | null;
  /** False for a bare specialisation base, held or not (the PDF requires choosing one), and for a skill without a price. */
  buyable: boolean;
  hint?: string;
  /** A held bare specialisation base: it has to be named before it can be raised (#496). */
  unnamed?: true;
  /** Below the maximum, but not in the catalog: what the next level costs is unknown (#629). */
  unpriced?: true;
}

export const SPECIALISE_HINT = 'choose a specialisation: Add specialised skill';
export const NAME_HINT = 'name this skill first';

interface StoredSkill { name: string; level: number; stat: string }

function storedSkills(characterSkills: unknown): StoredSkill[] {
  if (!Array.isArray(characterSkills)) return [];
  const out: StoredSkill[] = [];
  for (const s of characterSkills) {
    if (!s || typeof s !== 'object') continue;
    const { name, level, stat } = s as { name?: unknown; level?: unknown; stat?: unknown };
    if (typeof name !== 'string' || name.trim().length === 0) continue;
    out.push({ name, level: typeof level === 'number' ? level : 0, stat: typeof stat === 'string' ? stat : '' });
  }
  return out;
}

function heldRow(key: string, name: string, stat: string, level: number, map: SkillCatalogMap): SkillRow {
  const row = makeRow(key, name, stat, level, map);
  return !isSpecialisationBase(name) ? row : { ...row, hint: NAME_HINT, unnamed: true };
}

function makeRow(key: string, spendName: string, stat: string, level: number, map: SkillCatalogMap): SkillRow {
  const mult = resolveCatalogSkill(map, spendName)?.mult;
  const bare = isSpecialisationBase(spendName);
  const unpriced = !bare && mult === undefined && skillIpCostOrNull(level + 1, 1) !== null;
  return {
    key, name: spendName, spendName, stat, level, mult, cost: skillIpCostOrNull(level + 1, mult), buyable: !bare && !unpriced,
    ...(bare ? { hint: SPECIALISE_HINT } : unpriced ? { hint: SKILL_PRICE_UNKNOWN, unpriced } : {}),
  };
}

export function buildSkillRows(catalog: unknown, characterSkills: unknown): SkillRow[] {
  const map = buildSkillCatalogMap(catalog);
  const stored = storedSkills(characterSkills);
  const used = new Set<number>();
  const rows: SkillRow[] = [];
  const seen = new Set<string>();

  for (const entry of map.values()) {
    const target = normSkillName(characterSkillName(entry.name));
    if (seen.has(target)) continue; // e.g. a catalog with both `Language` and `Language (Streetslang)`
    seen.add(target);
    const idx = stored.findIndex((s, i) => !used.has(i) && normSkillName(s.name) === target);
    if (idx >= 0) {
      used.add(idx);
      const s = stored[idx];
      rows.push(heldRow(`c:${target}`, s.name, entry.stat || s.stat, s.level, map));
      continue;
    }
    rows.push(makeRow(`c:${target}`, characterSkillName(entry.name), entry.stat, 0, map));
  }

  stored.forEach((s, i) => {
    if (used.has(i)) return;
    const stat = s.stat || resolveCatalogSkill(map, s.name)?.stat || '';
    rows.push(heldRow(`s:${i}`, s.name, stat, s.level, map));
  });
  return rows;
}

export interface SpendBody {
  skill_name: string;
  skill_stat?: string;
  skill_level_from: number;
  skill_level_to: number;
  cost: number;
}

/** /ip/spend body for a row, or null when it cannot be bought. `skill_stat` only for a new skill. */
export function spendPayload(row: SkillRow): SpendBody | null {
  if (!row.buyable || row.cost === null) return null;
  return {
    skill_name: row.spendName,
    ...(row.level === 0 && row.stat ? { skill_stat: row.stat } : {}),
    skill_level_from: row.level,
    skill_level_to: row.level + 1,
    cost: row.cost,
  };
}

/** OverviewTab "next upgrade" options over the stored skills: null costs (max level, not in the catalog) dropped, cheapest first. */
export function skillUpgradeOptions(characterSkills: unknown, map: SkillCatalogMap): { label: string; cost: number }[] {
  const options: { label: string; cost: number }[] = [];
  for (const s of storedSkills(characterSkills)) {
    if (isSpecialisationBase(s.name)) continue; // has to be named first
    const cost = skillIpCostOrNull(s.level + 1, resolveCatalogSkill(map, s.name)?.mult);
    if (cost !== null) options.push({ label: `${s.name} (${s.level}→${s.level + 1})`, cost });
  }
  return options.sort((a, b) => a.cost - b.cost);
}

/**
 * Improvement Point rules and skill naming (Core Rulebook, Improvement Points md :15694-15718).
 *
 * Costs are by the NEXT Level/Rank and Levels cannot be skipped:
 * - Typical skills: 20 x next level (20..200, printed p.411 table)
 * - Difficult (x2) skills: 40 x next level (40..400, md :15708)
 * - Role Ability: 60 x next rank (60..600, md :15716)
 *
 * The creation cap (Level 6) is a wizard-only rule and is deliberately not used here.
 *
 * Skill naming rules: `normSkillName` (trim + lowercase) is the only identity comparison;
 * `characterSkillName` is a client-only display alias; `resolveCatalogSkill` is the only
 * variant-to-base mapping (exact catalog hit, else `Base (Specialisation)` of the PDF bases).
 */

export const MAX_IMPROVEMENT_LEVEL = 10;

function isLevel(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_IMPROVEMENT_LEVEL;
}

/** IP cost to raise a skill to `levelTo` (1-10). Throws RangeError on invalid input. */
export function skillIpCost(levelTo: number, multiplier: number): number {
  if (!isLevel(levelTo)) throw new RangeError('levelTo must be an integer 1-10');
  if (multiplier !== 1 && multiplier !== 2) throw new RangeError('multiplier must be 1 or 2');
  return levelTo * 20 * multiplier;
}

/** IP cost to raise the Role Ability to `rankTo` (1-10). Throws RangeError on invalid input. */
export function roleIpCost(rankTo: number): number {
  if (!isLevel(rankTo)) throw new RangeError('rankTo must be an integer 1-10');
  return rankTo * 60;
}

/** Display-safe variant: `null` instead of throwing (e.g. a Level 10 skill => "MAX"). */
export function skillIpCostOrNull(levelTo: unknown, multiplier: unknown): number | null {
  if (!isLevel(levelTo) || (multiplier !== 1 && multiplier !== 2)) return null;
  return skillIpCost(levelTo, multiplier);
}

/** Display-safe variant: `null` instead of throwing (e.g. Rank 10 => "MAX"). */
export function roleIpCostOrNull(rankTo: unknown): number | null {
  if (!isLevel(rankTo)) return null;
  return roleIpCost(rankTo);
}

/** The single skill identity normaliser: trim + lowercase (inner whitespace kept). */
export function normSkillName(s: string): string {
  return s.trim().toLowerCase();
}

/** Catalog basic-skill rows stored on characters under a specialised name. Read with Object.hasOwn. */
export const BASIC_SKILL_MAP: Readonly<Record<string, string>> = Object.freeze({
  'Language': 'Language (Streetslang)',
  'Local Expert': 'Local Expert (Your Home)',
});

/** Client-only display alias: catalog row name => stored-style character skill name. */
export function characterSkillName(catalogName: string): string {
  return Object.hasOwn(BASIC_SKILL_MAP, catalogName) ? BASIC_SKILL_MAP[catalogName] : catalogName;
}

export interface CatalogSkillEntry {
  name: string;
  stat: string;
  mult: 1 | 2;
}

export type SkillCatalogMap = Map<string, CatalogSkillEntry>;

const MAX_CATALOG_SKILL_NAME = 200;

/** Map keyed by `normSkillName(name)`; non-object rows and non-string names skipped; first row wins. */
export function buildSkillCatalogMap(skills: unknown): SkillCatalogMap {
  const map: SkillCatalogMap = new Map();
  if (!Array.isArray(skills)) return map;
  for (const row of skills) {
    if (!row || typeof row !== 'object') continue;
    const { name, stat, cost_multiplier } = row as { name?: unknown; stat?: unknown; cost_multiplier?: unknown };
    if (typeof name !== 'string') continue;
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_CATALOG_SKILL_NAME) continue;
    const key = normSkillName(trimmed);
    if (map.has(key)) continue;
    map.set(key, { name: trimmed, stat: typeof stat === 'string' ? stat : '', mult: cost_multiplier === 2 ? 2 : 1 });
  }
  return map;
}

/** Skills whose PDF entry requires choosing a language/location/area/form/instrument. */
export const SPECIALISATION_BASES = ['Language', 'Local Expert', 'Science', 'Martial Arts', 'Play Instrument'] as const;
export type SpecialisationBase = typeof SPECIALISATION_BASES[number];

/** What the player is asked for (Core PDF p.83-84). Local Expert covers no more than one neighborhood or community. */
export const SPECIALISATION_PROMPTS: Readonly<Record<SpecialisationBase, string>> = Object.freeze({
  'Language': 'Which language?',
  'Local Expert': 'Which one neighborhood or community?',
  'Science': 'Which field?',
  'Martial Arts': 'Which form?',
  'Play Instrument': 'Which instrument?',
});

/** The prompt for a base name (trimmed, case-insensitive); '' for any other name. */
export function specialisationPrompt(base: string): string {
  const known = BASE_BY_LOWER.get(normSkillName(base));
  return known ? SPECIALISATION_PROMPTS[known] : '';
}

const BASE_BY_LOWER = new Map<string, SpecialisationBase>(SPECIALISATION_BASES.map(b => [b.toLowerCase(), b]));
export const MAX_SPECIALISED_NAME = 200;
// Bounded: base 1-20 letters/spaces, one space, spec 1-100 safe chars without outer spaces.
const SPECIALISED_RE = /^([A-Za-z ]{1,20}) \(([A-Za-z0-9'-](?:[A-Za-z0-9 '-]{0,98}[A-Za-z0-9'-])?)\)$/;

/** `Base (Specialisation)` for the 5 PDF bases (base case-insensitive, not trimmed), else null. */
export function parseSpecialised(name: unknown): { base: SpecialisationBase; spec: string } | null {
  if (typeof name !== 'string' || name.length > MAX_SPECIALISED_NAME) return null;
  const m = SPECIALISED_RE.exec(name);
  if (!m) return null;
  const base = BASE_BY_LOWER.get(m[1].toLowerCase());
  return base ? { base, spec: m[2] } : null;
}

/** True when the (trimmed, case-insensitive) name is a bare specialisation base such as `Martial Arts`. */
export function isSpecialisationBase(name: unknown): boolean {
  return typeof name === 'string' && BASE_BY_LOWER.has(normSkillName(name));
}

/** Exact catalog hit on the trimmed name, else the base entry of a specialisation variant, else undefined. */
export function resolveCatalogSkill(map: SkillCatalogMap, name: unknown): CatalogSkillEntry | undefined {
  if (typeof name !== 'string') return undefined;
  const trimmed = name.trim();
  const exact = map.get(normSkillName(trimmed));
  if (exact) return exact;
  const parsed = parseSpecialised(trimmed);
  return parsed ? map.get(normSkillName(parsed.base)) : undefined;
}

/** #629: no catalog row, so nobody knows whether it is a Difficult skill: it cannot be raised (never a guessed rate, #252). */
export const SKILL_PRICE_UNKNOWN = 'This skill is not in the loaded catalog, so its I.P. cost is unknown';

/** For creation; spending I.P. asks `resolveCatalogSkill` and refuses. Cost multiplier from the catalog (`cost_multiplier: 2` => 2), 1 when unresolved. */
export function skillMultiplier(map: SkillCatalogMap, name: unknown): 1 | 2 {
  return resolveCatalogSkill(map, name)?.mult ?? 1;
}

/**
 * Name for a new specialised skill (`Language (Japanese)`), or null when the base is not a
 * specialisation base, the specialisation is invalid, or the character already holds that name.
 */
export function buildSpecialisedName(base: unknown, spec: unknown, storedSkills: unknown): string | null {
  if (typeof base !== 'string' || typeof spec !== 'string') return null;
  const parsed = parseSpecialised(`${base} (${spec.trim()})`);
  if (!parsed) return null;
  const name = `${parsed.base} (${parsed.spec})`;
  const key = normSkillName(name);
  const held = Array.isArray(storedSkills) && storedSkills.some(s =>
    !!s && typeof s === 'object' && typeof (s as { name?: unknown }).name === 'string'
    && normSkillName((s as { name: string }).name) === key);
  return held ? null : name;
}

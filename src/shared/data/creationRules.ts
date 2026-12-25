/**
 * Creation limits (#480), shared by the wizard and `CharacterManager.create`. Ajv-free, so the
 * renderer can import it. They apply to a new character only: edits and IP advancement may go past them.
 */
import type { CharacterSkill } from '../types/character.js';
import { CHARACTER_STATS } from './catalogGuards.js';
import { CREATION_METHODS, guidedMethod, statsOnTemplate, type GuidedMethod, type GuidedTemplates } from './creationMethods.js';
import type { TemplateSkill } from '../types/gamedata.js';
import { freeLanguageName, NATIVE_LANGUAGE_PLACEHOLDER } from './culturalOrigin.js';
import { isSpecialisationBase, normSkillName, parseSpecialised } from '../rules/improvement.js';

/**
 * STAT points by rank of character (Core Rulebook PDF p.79). The rank changes nothing else: skills, money and the Role
 * Ability rank stay the same. One table for player characters and for NPC tools that spend STAT points.
 */
export const STAT_RANKS = [
  { id: 'minor_supporting', label: 'Minor Supporting Character', points: 50 },
  { id: 'starting', label: 'Starting Character', points: 62 },
  { id: 'major_supporting', label: 'Major Supporting Character', points: 70 },
  { id: 'minor_hero', label: 'Minor Hero', points: 75 },
  { id: 'major_hero', label: 'Major Hero', points: 80 },
] as const satisfies readonly { id: string; label: string; points: number }[];
export type StatRank = (typeof STAT_RANKS)[number]['id'];

/** The rank the book recommends for a new player character (p.79); an absent rank means this one. */
export const DEFAULT_STAT_RANK: StatRank = 'starting';

/** STAT points of a rank; the starting rank's for an absent or unknown one. */
export function statPointBudget(rank: unknown): number {
  const row = STAT_RANKS.find((r) => r.id === rank) ?? STAT_RANKS.find((r) => r.id === DEFAULT_STAT_RANK)!;
  return row.points;
}

/** The range of each STAT (Core Rulebook PDF p.79). */
export const CREATION_STAT_MIN = 2;
export const CREATION_STAT_MAX = 8;

/** Skill points, the Basic Skill floor and the highest Level of any skill (Core Rulebook PDF p.91). */
export const CREATION_SKILL_POINTS = 86;
export const CREATION_BASIC_SKILL_MIN = 2;
export const CREATION_MAX_SKILL_LEVEL = 6;

/**
 * Starting Role Ability rank (Core Rulebook PDF p.43). FAQ p.2: it counts as having gained a Rank this many separate
 * times, so a role with sub-choices (e.g. Medtech specialties) makes one choice per gain. The per-role spread is #312.
 */
export const CREATION_ROLE_RANK = 4;

const basic = (name: string, stat: string): CharacterSkill =>
  ({ name, level: CREATION_BASIC_SKILL_MIN, stat } as CharacterSkill);

export const BASIC_SKILLS: readonly Readonly<CharacterSkill>[] = [
  basic('Athletics', 'DEX'),
  basic('Brawling', 'DEX'),
  basic('Concentration', 'WILL'),
  basic('Conversation', 'EMP'),
  basic('Education', 'INT'),
  basic('Evasion', 'DEX'),
  basic('First Aid', 'TECH'),
  basic('Human Perception', 'EMP'),
  basic('Language (Streetslang)', 'INT'),
  basic('Local Expert (Your Home)', 'INT'),
  basic('Perception', 'INT'),
  basic('Persuasion', 'COOL'),
  basic('Stealth', 'DEX'),
];

/**
 * Free Language from Cultural Origin: these Levels cost nothing, the ones above cost points (PDF p.43, p.91). The skill
 * is stored under the chosen language's name (`freeLanguageName`, #489); this is its name before the choice.
 */
export const CULTURAL_LANGUAGE: Readonly<CharacterSkill> = Object.freeze({
  name: NATIVE_LANGUAGE_PLACEHOLDER,
  level: 4,
  stat: 'INT',
});

/** The free skill of a character, under its own name. */
export function freeLanguageSkill(character: { cultural_origin?: unknown }): CharacterSkill {
  return { ...CULTURAL_LANGUAGE, name: freeLanguageName(character) };
}

/** Lowest creation Level per Basic Skill, keyed by `normSkillName`; every other skill but the free language may be 0. */
const FLOORS: ReadonlyMap<string, number> = new Map(
  BASIC_SKILLS.map((s) => [normSkillName(s.name), s.level]),
);

/** `freeLanguage`: the name of the character's free Language skill. */
export function creationSkillFloor(name: string, freeLanguage: string): number {
  if (normSkillName(name) === normSkillName(freeLanguage)) return CULTURAL_LANGUAGE.level;
  return FLOORS.get(normSkillName(name)) ?? 0;
}

/**
 * True for `Base (...)` of a specialised skill whose specialisation cannot be parsed. Such a name misses the catalog
 * price ((x2) for Martial Arts) while combat still reads it as that skill, so a new character may not have one.
 */
function unreadableSpecialisation(name: string): boolean {
  const trimmed = name.trim();
  const paren = trimmed.indexOf('(');
  return paren > 0 && isSpecialisationBase(trimmed.slice(0, paren)) && parseSpecialised(trimmed) === null;
}

type SkillLevel = { name: string; level: number };

/** Skill points spent: every Level costs its multiplier, Basic Skills included; the free Levels cost nothing. */
export function skillPointCost(
  skills: readonly SkillLevel[], multiplierOf: (name: string) => number, freeLanguage: string,
): number {
  const language = normSkillName(freeLanguage);
  return skills.reduce((sum, s) => {
    const paid = normSkillName(s.name) === language ? Math.max(0, s.level - CULTURAL_LANGUAGE.level) : s.level;
    return sum + paid * multiplierOf(s.name);
  }, 0);
}

export interface CreationProblem {
  /** `creation_method`, `cultural_origin`, `stat_rank`, `stats`, `stats.<STAT>`, `skills`, `skills.<name>` or `role_ability_rank`. */
  field: string;
  message: string;
}

function overUnder(value: number, target: number): string {
  return `${value > target ? 'over' : 'under'} by ${Math.abs(value - target)}`;
}

function statProblems(stats: unknown, budget: number): CreationProblem[] {
  const own = stats !== null && typeof stats === 'object' ? new Map(Object.entries(stats)) : new Map<string, unknown>();
  const problems: CreationProblem[] = [];
  let total = 0;
  for (const name of CHARACTER_STATS) {
    const value = own.get(name);
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      problems.push({ field: `stats.${name}`, message: `${name} needs a whole number` });
      continue;
    }
    total += value;
    if (value < CREATION_STAT_MIN) {
      problems.push({ field: `stats.${name}`, message: `${name} is below minimum (${CREATION_STAT_MIN})` });
    } else if (value > CREATION_STAT_MAX) {
      problems.push({ field: `stats.${name}`, message: `${name} exceeds maximum (${CREATION_STAT_MAX})` });
    }
  }
  if (total !== budget) {
    problems.unshift({
      field: 'stats',
      message: `Stats total is ${total}/${budget} (${overUnder(total, budget)})`,
    });
  }
  return problems;
}

/** The usable skills by `normSkillName`; what is wrong with an entry itself goes to `problems`. */
function readSkills(skills: unknown, problems: CreationProblem[]): Map<string, SkillLevel> {
  const levels = new Map<string, SkillLevel>();
  for (const s of Array.isArray(skills) ? (skills as unknown[]) : []) {
    const { name, level } = (s ?? {}) as Partial<SkillLevel>;
    if (typeof name !== 'string' || typeof level !== 'number' || !Number.isInteger(level) || level < 0) {
      problems.push({ field: 'skills', message: 'Every skill needs a name and a whole level' });
      continue;
    }
    const key = normSkillName(name);
    if (levels.has(key)) {
      problems.push({ field: `skills.${name}`, message: `${name} is listed twice` });
      continue;
    }
    levels.set(key, { name, level });
    if (level > 0 && unreadableSpecialisation(name)) {
      problems.push({ field: `skills.${name}`, message: `${name} is not a valid specialisation` });
    }
    if (level > CREATION_MAX_SKILL_LEVEL) {
      problems.push({
        field: `skills.${name}`, message: `${name} exceeds the creation maximum (${CREATION_MAX_SKILL_LEVEL})`,
      });
    }
  }
  return levels;
}

/** The points spent on `skills` must be exactly the pool; the problem goes first. */
function pointProblem(
  skills: readonly SkillLevel[], multiplierOf: (name: string) => number, freeLanguage: string, problems: CreationProblem[],
): void {
  const cost = skillPointCost(skills, multiplierOf, freeLanguage);
  if (cost === CREATION_SKILL_POINTS) return;
  problems.unshift({
    field: 'skills',
    message: `Skill points used: ${cost}/${CREATION_SKILL_POINTS} (${overUnder(cost, CREATION_SKILL_POINTS)})`,
  });
}

function skillProblems(skills: unknown, multiplierOf: (name: string) => number, language: CharacterSkill): CreationProblem[] {
  const problems: CreationProblem[] = [];
  const levels = readSkills(skills, problems);
  // #496 (Core PDF p.83-84): each specialty is a skill of its own, so the bare name cannot have levels.
  for (const s of levels.values()) {
    if (s.level > 0 && isSpecialisationBase(s.name)) {
      problems.push({ field: `skills.${s.name}`, message: `Name the ${s.name.trim()} skill` });
    }
  }
  for (const floor of [...BASIC_SKILLS, language]) {
    if ((levels.get(normSkillName(floor.name))?.level ?? 0) < floor.level) {
      problems.push({ field: `skills.${floor.name}`, message: `${floor.name} is below minimum (${floor.level})` });
    }
  }
  pointProblem([...levels.values()], multiplierOf, language.name, problems);
  return problems;
}

/** The specialisation base of a name (`Science (Biology)` gives `science`), else undefined. */
const baseOf = (name: string): string | undefined => {
  const parsed = parseSpecialised(name.trim());
  return parsed ? normSkillName(parsed.base) : undefined;
};

/**
 * The character's skill for each entry of a role's list, in list order; undefined when it is missing. A bare
 * specialisation base in the list (`Science`) takes the one skill of that base which the list does not name itself.
 */
export function matchTemplateSkills<T extends { name: string }>(
  template: readonly TemplateSkill[], skills: readonly T[], freeLanguage: string,
): (T | undefined)[] {
  const named = new Set([...template.map((t) => t.name), freeLanguage].map(normSkillName));
  return template.map((t) => {
    const key = normSkillName(t.name);
    return isSpecialisationBase(t.name)
      ? skills.find((s) => !named.has(normSkillName(s.name)) && baseOf(s.name) === key)
      : skills.find((s) => normSkillName(s.name) === key);
  });
}

/**
 * #485: the skills of a guided method are the role's list and the free language, nothing else. A Streetrat has them at the
 * listed levels (Core Rulebook PDF p.87), an Edgerunner spreads the skill points over the list, 2 to 6 each (p.89).
 */
function guidedSkillProblems(
  skills: unknown, method: GuidedMethod, template: readonly TemplateSkill[], multiplierOf: (name: string) => number,
  free: CharacterSkill,
): CreationProblem[] {
  const problems: CreationProblem[] = [];
  const levels = readSkills(skills, problems);
  const held = [...levels.values()].filter((s) => s.level > 0);
  const listed = matchTemplateSkills(template, held, free.name);
  template.forEach((t, i) => {
    const level = listed[i]?.level;
    if (level === undefined) {
      problems.push({
        field: `skills.${t.name}`, message: isSpecialisationBase(t.name) ? `Name the ${t.name} skill` : `${t.name} is missing`,
      });
    } else if (method === 'streetrat' && level !== t.level) {
      problems.push({ field: `skills.${t.name}`, message: `${t.name} must be Level ${t.level}` });
    } else if (level < CREATION_BASIC_SKILL_MIN) {
      problems.push({ field: `skills.${t.name}`, message: `${t.name} is below minimum (${CREATION_BASIC_SKILL_MIN})` });
    }
  });
  const language = normSkillName(free.name);
  if (levels.get(language)?.level !== free.level) {
    problems.push({ field: `skills.${free.name}`, message: `${free.name} must be Level ${free.level}` });
  }
  // A bare base is reported once, as the missing entry; beside its named skill it is one skill too many.
  const expected = new Set([language, ...template.filter((_, i) => !listed[i]).map((t) => normSkillName(t.name))]);
  for (const s of held) {
    if (!listed.includes(s) && !expected.has(normSkillName(s.name))) {
      problems.push({ field: `skills.${s.name}`, message: `${s.name} is not on the role's skill list` });
    }
  }
  if (method === 'edgerunner') pointProblem(listed.filter((s) => s !== undefined), multiplierOf, free.name, problems);
  return problems;
}

/**
 * What breaks the creation limits; empty for a legal new character. Input is untrusted: never throws.
 * `multiplierOf` is the catalog's skill cost multiplier ((x2) skills give 2, unresolved 1). `templatesOf` gives a role's
 * templates: a guided method's STATs (#484) and skills (#485) must come from them, and without them it is refused.
 */
export function creationProblems(
  character: { role?: unknown; creation_method?: unknown; stats?: unknown; stat_rank?: unknown; skills?: unknown; role_ability_rank?: unknown; kit_choices?: unknown; cultural_origin?: unknown },
  multiplierOf: (name: string) => number,
  templatesOf: (role: unknown) => GuidedTemplates = () => ({}),
): CreationProblem[] {
  const guided = guidedMethod(character.creation_method);
  const language = freeLanguageSkill(character);
  const problems: CreationProblem[] = [];
  if (guided) {
    const { stats: table, skills: list } = templatesOf(character.role);
    problems.push(...(list
      ? guidedSkillProblems(character.skills, guided, list, multiplierOf, language)
      : [{ field: 'skills', message: 'No skill template for this role in the catalog' }]));
    if (!table) {
      problems.unshift({ field: 'stats', message: 'No STAT template for this role in the catalog' });
    } else if (!statsOnTemplate(table, guided, character.stats)) {
      problems.unshift({ field: 'stats', message: 'Roll the STATs on the role\'s template' });
    }
    if (character.stat_rank !== undefined) {
      problems.push({ field: 'stat_rank', message: 'A rank of character applies to the Complete Package only' });
    }
  } else {
    problems.push(...statProblems(character.stats, statPointBudget(character.stat_rank)), ...skillProblems(character.skills, multiplierOf, language));
  }
  // #489: the free skill is a language the player names (PDF p.45-46).
  if (language.name === NATIVE_LANGUAGE_PLACEHOLDER) problems.push({ field: 'cultural_origin', message: 'Choose a native language' });
  if (!guided && character.kit_choices !== undefined) {
    problems.push({ field: 'kit_choices', message: 'A starting kit applies to a Streetrat or an Edgerunner only' });
  }
  if (!guided && character.creation_method !== undefined && !CREATION_METHODS.some((m) => m.id === character.creation_method)) {
    problems.push({ field: 'creation_method', message: 'Unknown creation method' });
  }
  if (!guided && character.stat_rank !== undefined && !STAT_RANKS.some((r) => r.id === character.stat_rank)) {
    problems.push({ field: 'stat_rank', message: 'Unknown character rank' });
  }
  if (character.role_ability_rank !== CREATION_ROLE_RANK) {
    problems.push({ field: 'role_ability_rank', message: `Role Ability rank must be ${CREATION_ROLE_RANK} at creation` });
  }
  return problems;
}

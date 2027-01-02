import type {
  CyberpunkCharacter,
  CharacterStats,
  CharacterSkill,
  CharacterWeapon,
  CharacterCyberware,
  CharacterArmor,
  GearItem,
} from '@shared/types/character';
import { cachedCyberwareLookup } from '@shared/data/cyberwareInstall';
import { getCyberware, getNetrunnerPrograms, getRoleTemplates, getSkillCostMultiplier, getSkills } from '@shared/data/GameDataLoader';
import {
  guidedMethod, guidedTemplates, statsFromRolls, DEFAULT_CREATION_METHOD, type CreationMethod, type GuidedMethod,
} from '@shared/data/creationMethods';
import type { KitPart } from '@shared/data/roleKits';
import { isKitPiece, syncKit } from './kitState';
import { mergeGearEntry, setGearQuantity } from './gearQuantity';
import { withoutRoleTables } from '@shared/data/lifepath';
import { limbKindOf } from '@shared/data/cyberwarePrereqs';
import { isPatronInstall, type Patron } from '@shared/data/patron';
import { readRoleRanks, START_RANK } from '@shared/rules/roleRanks';
import { CHARACTER_STATS } from '@shared/data/catalogGuards';
import {
  BASIC_SKILLS, CULTURAL_LANGUAGE, CREATION_MAX_SKILL_LEVEL, CREATION_ROLE_RANK, CREATION_STAT_MIN,
  CREATION_BASIC_SKILL_MIN, creationSkillFloor, freeLanguageSkill, matchTemplateSkills,
} from '@shared/data/creationRules';
import { freeLanguageName, NATIVE_LANGUAGE_PLACEHOLDER, type CulturalOrigin } from '@shared/data/culturalOrigin';
import {
  buildSkillCatalogMap, buildSpecialisedName, isSpecialisationBase, normSkillName, parseSpecialised, resolveCatalogSkill,
} from '@shared/rules/improvement';

/** #477: at most this many names of a re-key list are applied (the component builds them, capped the same). */
const REKEY_LIST_MAX = 20;

/** Multiset of the first `REKEY_LIST_MAX` names (Map, names never become object keys). */
function nameCounts(names: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const n of names.slice(0, REKEY_LIST_MAX)) if (typeof n === 'string') m.set(n, (m.get(n) ?? 0) + 1);
  return m;
}

/** Consumes one occurrence of `name` (exact match); false when none is left. */
function takeName(m: Map<string, number>, name: string): boolean {
  const left = m.get(name) ?? 0;
  if (left <= 0) return false;
  m.set(name, left - 1);
  return true;
}

/** Without the chips that have no socket left (one chip each, the last bought go first; kit pieces come first). */
function dropLooseChips(cyberware: (string | CharacterCyberware)[]): (string | CharacterCyberware)[] {
  const lookup = cachedCyberwareLookup(getCyberware());
  const isSocket = (name: string | undefined): boolean => name !== undefined && lookup(name)?.chipware_socket === true;
  let free = cyberware.filter((c) => typeof c !== 'string' && isSocket(c.name)).length;
  return cyberware.filter((c) => typeof c === 'string' || !isSocket(c.installed_in) || free-- > 0);
}

export interface FashionItem {
  name: string;
  cost: number;
}

export interface ProgramSelection {
  name: string;
  cost: number;
  type: string;
  slot_cost: number;
}

export interface WizardState {
  step: number;
  character: Partial<CyberpunkCharacter>;
  locks: Record<string, boolean>;
  /** #484: the d10s of a guided method's STATs; one roll per method, kept while the wizard is open. Never saved. */
  statRolls?: Partial<Record<GuidedMethod, readonly number[]>>;
  equipmentBudget: { spent: number; fashionSpent: number };
  armorSelections: { head?: string; body?: string; shield?: string };
  fashionItems: FashionItem[];
  programSelections: ProgramSelection[];
  sourcebookFilter: 'all' | string;
  /** #489 edit mode: the saved character still has the unnamed free language, so it can be named once. */
  nameLanguage?: boolean;
  /** #658 edit mode: purchases and money are read-only. Absent in create mode. Renderer-only: never saved. */
  editing?: boolean;
}

export type WizardAction =
  | { type: 'SET_STEP'; step: number }
  | { type: 'SET_FIELD'; field: keyof CyberpunkCharacter; value: unknown }
  /** #489: the region and native language; the free Language skill takes the language's name. */
  | { type: 'SET_ORIGIN'; origin: CulturalOrigin | undefined }
  /** #484, #485: starts the STATs and skills over; a method that was rolled before keeps its roll. */
  | { type: 'SET_METHOD'; method: CreationMethod }
  /** #484: the first roll counts; later ones only read the template again. */
  | { type: 'ROLL_STATS'; rolls: readonly number[] }
  | { type: 'SET_STAT'; stat: keyof CharacterStats; value: number }
  | { type: 'SET_SKILL'; name: string; level: number; stat: CharacterSkill['stat'] }
  /** #496, Complete Package and edit mode: a new specialty at level 0, or the name of a bare skill that has levels. */
  | { type: 'ADD_SPECIALISED'; base: string; specialisation: string; stat: CharacterSkill['stat'] }
  /** #496: takes an unbought specialty out again. */
  | { type: 'REMOVE_SPECIALISED'; name: string }
  /** #485: names a choose-one skill of the role's list (`Science`); an unusable specialisation leaves it open. */
  | { type: 'NAME_SKILL'; base: string; specialisation: string }
  /** #485: reads the role's skill list again, after an import replaced it. */
  | { type: 'READ_SKILL_TEMPLATE' }
  /** #486: picks one option of a pick-one kit entry. */
  | { type: 'SET_KIT_CHOICE'; part: KitPart; entry: number; option: number }
  /** #486: reads the starting kit again, after an import replaced the catalog. */
  | { type: 'READ_KIT' }
  | { type: 'ADD_WEAPON'; weapon: CharacterWeapon }
  | { type: 'REMOVE_WEAPON'; index: number }
  | { type: 'SET_ARMOR'; armor: CyberpunkCharacter['armor'] }
  | { type: 'SELECT_ARMOR'; slot: 'head' | 'body'; armorName: string | null; sp: number }
  | { type: 'SELECT_SHIELD'; shieldName: string | null }
  /** #477 C1: `rekeyIntoLimb` (from `rekeyIntoLimbOnAdd`) names natural-limb entries that move into an added cyberlimb. */
  | { type: 'ADD_CYBERWARE'; cyberware: CharacterCyberware; rekeyIntoLimb?: readonly string[] }
  | { type: 'ADD_CYBERWARE_PAIRED'; item: CharacterCyberware; pairedItem: CharacterCyberware }
  | { type: 'REMOVE_CYBERWARE'; index: number }
  /** #550: the Skill of the Skill Chip at this place; without one it is open again. */
  | { type: 'SET_CHIP_SKILL'; index: number; skill?: string }
  /** #477 R-A9: `rekeyNatural` (from `rekeyNaturalOnRemove`) names children that move back to the natural limb. */
  | { type: 'REMOVE_CYBERWARE_CASCADE'; foundationName: string; location?: 'left' | 'right'; rekeyNatural?: readonly string[] }
  | { type: 'REMOVE_CYBERWARE_PAIRED'; name: string; foundationName: string }
  /** #483: `install` (the Neural Link) is added with a patron unless the character already has one. */
  | { type: 'SET_PATRON'; patron: Patron | null; install?: CharacterCyberware }
  | { type: 'ADD_GEAR'; item: GearItem }
  | { type: 'REMOVE_GEAR'; index: number }
  | { type: 'SET_GEAR_QUANTITY'; index: number; quantity: number }
  | { type: 'ADD_FASHION'; item: FashionItem }
  | { type: 'REMOVE_FASHION'; index: number }
  | { type: 'ADD_PROGRAM'; program: ProgramSelection }
  | { type: 'REMOVE_PROGRAM'; index: number }
  | { type: 'TOGGLE_LOCK'; field: string }
  | { type: 'SET_CHARACTER'; character: Partial<CyberpunkCharacter> }
  | { type: 'SET_BUDGET'; spent: number; fashionSpent: number }
  | { type: 'SET_SOURCEBOOK_FILTER'; filter: 'all' | string }
  | { type: 'CLEAR_STEP'; step: number };

export { BASIC_SKILLS, CULTURAL_LANGUAGE, CREATION_MAX_SKILL_LEVEL };

export const BASIC_SKILL_NAMES = new Set(BASIC_SKILLS.map((s) => s.name));

/** Creation skill-point multiplier, catalog-driven ((x2) skills cost 2 points per level). */
export { getSkillCostMultiplier };

/**
 * Next level for a StepSkills +/- click. Increments stop at the creation maximum but never
 * lower a saved higher level; decrements go down one level, not below `floor` (`creationSkillFloor`).
 */
export function nextSkillLevel(level: number, delta: number, floor = 0): number {
  if (delta > 0) return Math.max(level, Math.min(CREATION_MAX_SKILL_LEVEL, level + 1));
  if (delta < 0) return Math.max(floor, level - 1);
  return level;
}

/** Initial creation skills: the 13 Basic Skills at Level 2 plus the free cultural language. */
function initialSkills(character: Partial<CyberpunkCharacter> = {}): CharacterSkill[] {
  return [...BASIC_SKILLS.map((s) => ({ ...s })), freeLanguageSkill(character)];
}

const minimumStats = (): CharacterStats =>
  Object.fromEntries(CHARACTER_STATS.map((s) => [s, CREATION_STAT_MIN])) as unknown as CharacterStats;

/** The guided method of a new character (#484); undefined for the Complete Package and in edit mode. */
export function activeGuidedMethod(state: Pick<WizardState, 'character' | 'editing'>): GuidedMethod | undefined {
  return state.editing ? undefined : guidedMethod(state.character.creation_method);
}

/** A guided method's STATs, read from the template of the current role with the stored rolls (minimum without them). */
function withRolledStats(state: WizardState): WizardState {
  const method = activeGuidedMethod(state);
  if (!method) return state;
  const table = guidedTemplates(getRoleTemplates(), state.character.role).stats;
  const stats = (table && state.statRolls?.[method] && statsFromRolls(table, method, state.statRolls[method])) ?? minimumStats();
  return { ...state, character: { ...state.character, stats } };
}

/**
 * A guided method's skills (#485): the role's list plus the free language. A Streetrat gets the listed levels; an
 * Edgerunner keeps the levels of the skills already held when `keep` is set, else starts at the minimum. A named
 * choose-one skill keeps its name. Undefined when the catalog lacks the list or the STAT of one of its skills (#252).
 */
export function guidedSkills(state: WizardState, keep: boolean): CharacterSkill[] | undefined {
  const method = activeGuidedMethod(state);
  const template = guidedTemplates(getRoleTemplates(), state.character.role).skills;
  if (!method || !template) return undefined;
  const catalog = buildSkillCatalogMap(getSkills());
  const held = matchTemplateSkills(template, state.character.skills ?? [], freeLanguageName(state.character));
  const skills: CharacterSkill[] = [];
  for (const [i, t] of template.entries()) {
    const stat = BASIC_SKILLS.find((b) => normSkillName(b.name) === normSkillName(t.name))?.stat
      ?? CHARACTER_STATS.find((s) => s === resolveCatalogSkill(catalog, t.name)?.stat);
    if (!stat) return undefined;
    const bought = Math.min(CREATION_MAX_SKILL_LEVEL, Math.max(CREATION_BASIC_SKILL_MIN, (keep && held[i]?.level) || 0));
    skills.push({ name: held[i]?.name ?? t.name, level: method === 'streetrat' ? t.level : bought, stat } as CharacterSkill);
  }
  return [...skills, freeLanguageSkill(state.character)];
}

function withGuidedSkills(state: WizardState, keep: boolean): WizardState {
  if (!activeGuidedMethod(state)) return state;
  return { ...state, character: { ...state.character, skills: guidedSkills(state, keep) ?? initialSkills(state.character) } };
}

/** Most skills a character can hold (library schema `maxItems`). */
const MAX_CHARACTER_SKILLS = 100;

/** An added specialty nobody has bought yet; a wrong name can be taken out again. */
export function removableSpecialty(skill: CharacterSkill): boolean {
  return skill.level === 0 && parseSpecialised(skill.name) !== null;
}

/** True while one more specialty fits; unbought catalog rows do not count, they are never saved. */
export function specialtyRoom(skills: readonly CharacterSkill[]): boolean {
  return skills.filter((s) => s.level > 0 || removableSpecialty(s)).length < MAX_CHARACTER_SKILLS;
}

/** True while the origin can be chosen: always for a new character, once for a saved one without a named language. */
export function canSetOrigin(state: Pick<WizardState, 'editing' | 'nameLanguage'>): boolean {
  return !state.editing || state.nameLanguage === true;
}

/** True when the character already has levels in this language beside the free one: naming it would lose one of the two. */
export function knowsLanguage(state: WizardState, name: string): boolean {
  const free = normSkillName(freeLanguageName(state.character));
  const key = normSkillName(name);
  return key !== free && (state.character.skills ?? []).some((s) => s.level > 0 && normSkillName(s.name) === key);
}

/**
 * #489: stores the origin and renames the free Language skill, its lock included. A language the character already has
 * levels in is refused; an unbought row of it gives way.
 */
function withOrigin(state: WizardState, origin: CulturalOrigin | undefined): WizardState {
  if (!canSetOrigin(state)) return state;
  const from = freeLanguageName(state.character);
  const to = freeLanguageName({ cultural_origin: origin });
  if (knowsLanguage(state, to)) return state;
  const character = { ...state.character, cultural_origin: origin };
  if (from === to) return { ...state, character };
  const isOther = (s: CharacterSkill) => s.name !== from && normSkillName(s.name) === normSkillName(to);
  const { [from]: locked, [to]: _bought, ...locks } = state.locks;
  return {
    ...state,
    locks: locked ? { ...locks, [to]: true } : locks,
    character: {
      ...character,
      skills: (state.character.skills ?? []).filter((s) => !isOther(s)).map((s) => (s.name === from ? { ...s, name: to } : s)),
    },
  };
}

/** #503: with several Roles the Role stands: only Improvement Points bring another one. */
export const hasSeveralRoles = (state: WizardState): boolean => readRoleRanks(state.character).length > 1;

/** Runtime allowlist for SET_FIELD — rejects unknown field names at dispatch time. */
const ALLOWED_CHARACTER_FIELDS = new Set<keyof CyberpunkCharacter>([
  'name', 'role', 'handle', 'stats', 'stat_rank', 'humanity',
  'skills', 'cyberware', 'gear', 'weapons',
  'armor', 'money', 'lifepath', 'lifepath_record', 'role_ability_rank',
]);

export const STAT_NAMES: readonly (keyof CharacterStats)[] = CHARACTER_STATS;

export const STEP_COUNT = 7;

export const initialWizardState: WizardState = {
  step: 0,
  character: {
    stats: minimumStats(),
    skills: initialSkills(),
    weapons: [],
    cyberware: [],
    gear: [],
    money: 2550,
    role_ability_rank: CREATION_ROLE_RANK,
  },
  locks: {},
  equipmentBudget: { spent: 0, fashionSpent: 0 },
  armorSelections: {},
  fashionItems: [],
  programSelections: [],
  sourcebookFilter: 'all',
};

export function wizardReducer(
  state: WizardState,
  action: WizardAction
): WizardState {
  switch (action.type) {
    case 'SET_STEP':
      return {
        ...state,
        step: Math.max(0, Math.min(action.step, STEP_COUNT - 1)),
      };

    case 'SET_FIELD':
      if (!ALLOWED_CHARACTER_FIELDS.has(action.field) || (action.field === 'role' && hasSeveralRoles(state))) return state;
      // A new role reads its own template with the same rolls (#484), and its own kit (#486).
      return (action.field === 'role' ? (s: WizardState) => syncKit(withGuidedSkills(withRolledStats(s), true), false) : (s: WizardState) => s)({
        ...state,
        character: {
          ...state.character,
          ...(action.field === 'role' && { lifepath_record: withoutRoleTables(state.character.lifepath_record, state.character.role, action.value) }),
          [action.field]: action.value,
          // #501: another Role starts at the starting rank at least
          ...(action.field === 'role' && action.value !== state.character.role && { role_ability_rank: Math.max(START_RANK, state.character.role_ability_rank ?? 0) }),
        },
      });

    case 'SET_ORIGIN':
      return withOrigin(state, action.origin);

    case 'SET_METHOD': {
      if (state.editing || action.method === (state.character.creation_method ?? DEFAULT_CREATION_METHOD)) return state;
      const reset = new Set<string>([...CHARACTER_STATS, ...(state.character.skills ?? []).map((s) => s.name)]);
      const locks = Object.fromEntries(Object.entries(state.locks).filter(([k]) => !reset.has(k)));
      const character = { ...state.character, creation_method: action.method, stat_rank: undefined, stats: minimumStats() };
      // The kit does not depend on which guided method it is, so its choices stay.
      return syncKit(guidedMethod(action.method)
        ? withGuidedSkills(withRolledStats({ ...state, locks, character }), false)
        : { ...state, locks, character: { ...character, skills: initialSkills(character) } }, true);
    }

    case 'ROLL_STATS': {
      const method = activeGuidedMethod(state);
      // Without a template (no role picked yet) there is nothing to roll on.
      if (!method || !guidedTemplates(getRoleTemplates(), state.character.role).stats) return state;
      return withRolledStats({ ...state, statRolls: { ...state.statRolls, [method]: state.statRolls?.[method] ?? action.rolls } });
    }

    case 'SET_STAT':
      if (activeGuidedMethod(state)) return state; // rolled STATs are not edited
      return {
        ...state,
        character: {
          ...state.character,
          stats: {
            ...state.character.stats,
            [action.stat]: action.value,
          } as CharacterStats,
        },
      };

    case 'NAME_SKILL': {
      const guided = activeGuidedMethod(state);
      const template = guidedTemplates(getRoleTemplates(), state.character.role).skills;
      if (!guided || !template || !isSpecialisationBase(action.base)) return state;
      const at = template.findIndex((t) => normSkillName(t.name) === normSkillName(action.base));
      if (at === -1) return state;
      const skills = [...(state.character.skills ?? [])];
      const current = matchTemplateSkills(template, skills, freeLanguageName(state.character))[at];
      const idx = skills.findIndex((s) => (current ? s === current : normSkillName(s.name) === normSkillName(template[at].name)));
      if (idx === -1) return state;
      const parsed = parseSpecialised(`${template[at].name} (${action.specialisation.trim()})`);
      skills[idx] = { ...skills[idx], name: parsed ? `${parsed.base} (${parsed.spec})` : template[at].name };
      return { ...state, character: { ...state.character, skills } };
    }

    case 'ADD_SPECIALISED': {
      if (activeGuidedMethod(state)) return state;
      const skills = [...(state.character.skills ?? [])];
      const name = buildSpecialisedName(action.base, action.specialisation, skills);
      if (!name) return state;
      const bare = skills.findIndex((s) => s.level > 0 && normSkillName(s.name) === normSkillName(action.base));
      if (bare === -1 && !specialtyRoom(skills)) return state;
      const { [name]: _old, ...locks } = state.locks;
      if (bare === -1) skills.push({ name, level: 0, stat: action.stat });
      else {
        delete locks[skills[bare].name];
        skills[bare] = { ...skills[bare], name };
      }
      return { ...state, locks, character: { ...state.character, skills } };
    }

    case 'REMOVE_SPECIALISED': {
      const skills = state.character.skills ?? [];
      if (!skills.some((s) => removableSpecialty(s) && s.name === action.name)) return state;
      const { [action.name]: _lock, ...locks } = state.locks;
      return { ...state, locks, character: { ...state.character, skills: skills.filter((s) => s.name !== action.name) } };
    }

    case 'READ_SKILL_TEMPLATE':
      return withGuidedSkills(state, true);

    case 'READ_KIT':
      return syncKit(state, true);

    case 'SET_KIT_CHOICE': {
      const choices = state.character.kit_choices;
      if (!choices || !(action.entry in choices[action.part])) return state;
      const part = choices[action.part].map((c, i) => (i === action.entry ? action.option : c));
      return syncKit({ ...state, character: { ...state.character, kit_choices: { ...choices, [action.part]: part } } }, true);
    }

    case 'SET_SKILL': {
      const skills = [...(state.character.skills || [])];
      const idx = skills.findIndex((s) => s.name === action.name);
      const guided = activeGuidedMethod(state);
      if (guided) {
        // #485: a Streetrat's levels are fixed; an Edgerunner buys only the listed skills
        if (guided === 'streetrat' || idx === -1 || action.name === freeLanguageName(state.character)) return state;
        skills[idx] = {
          ...skills[idx], level: Math.min(CREATION_MAX_SKILL_LEVEL, Math.max(CREATION_BASIC_SKILL_MIN, action.level)),
        };
      } else if (isSpecialisationBase(action.name) && action.level > (skills[idx]?.level ?? 0)) {
        return state; // #496: levels only for a named specialty
      } else if (idx !== -1) {
        skills[idx] = { ...skills[idx], level: action.level };
      } else {
        // Skill not yet in list (e.g. catalog skill never added during creation) — add it
        skills.push({ name: action.name, level: action.level, stat: action.stat });
      }
      return {
        ...state,
        character: {
          ...state.character,
          skills,
        },
      };
    }

    case 'ADD_WEAPON':
      return {
        ...state,
        character: {
          ...state.character,
          weapons: [...(state.character.weapons || []), action.weapon],
        },
      };

    case 'REMOVE_WEAPON': {
      const weapons = [...(state.character.weapons || [])];
      weapons.splice(action.index, 1);
      return {
        ...state,
        character: {
          ...state.character,
          weapons,
        },
      };
    }

    case 'SET_ARMOR':
      return {
        ...state,
        character: {
          ...state.character,
          armor: action.armor,
        },
      };

    case 'SELECT_ARMOR': {
      const newSelections = { ...state.armorSelections };
      if (action.armorName) {
        newSelections[action.slot] = action.armorName;
      } else {
        delete newSelections[action.slot];
      }

      const currentArmor = state.character.armor as CharacterArmor | undefined;

      let headSp = currentArmor?.head_sp ?? { current: 0, max: 0 };
      let bodySp = currentArmor?.body_sp ?? { current: 0, max: 0 };

      if (action.slot === 'head') {
        headSp = action.armorName
          ? { current: action.sp, max: action.sp }
          : { current: 0, max: 0 };
      } else {
        bodySp = action.armorName
          ? { current: action.sp, max: action.sp }
          : { current: 0, max: 0 };
      }

      const hasArmor = newSelections.head || newSelections.body || newSelections.shield;

      return {
        ...state,
        armorSelections: newSelections,
        character: {
          ...state.character,
          armor: hasArmor ? {
            head_sp: headSp,
            body_sp: bodySp,
            head_name: newSelections.head,
            body_name: newSelections.body,
            shield_name: newSelections.shield,
          } : undefined,
        },
      };
    }

    case 'SELECT_SHIELD': {
      // One shield at most (Core Rulebook p.725); carried in addition to head/body armor.
      const newSelections = { ...state.armorSelections };
      if (action.shieldName) {
        newSelections.shield = action.shieldName;
      } else {
        delete newSelections.shield;
      }
      const currentArmor = state.character.armor as CharacterArmor | undefined;
      const hasArmor = newSelections.head || newSelections.body || newSelections.shield;
      return {
        ...state,
        armorSelections: newSelections,
        character: {
          ...state.character,
          armor: hasArmor ? {
            head_sp: currentArmor?.head_sp ?? { current: 0, max: 0 },
            body_sp: currentArmor?.body_sp ?? { current: 0, max: 0 },
            head_name: newSelections.head,
            body_name: newSelections.body,
            shield_name: newSelections.shield,
          } : undefined,
        },
      };
    }

    case 'ADD_CYBERWARE': {
      const added = action.cyberware;
      const kind = limbKindOf(added.name);
      let existing = state.character.cyberware || [];
      // #477 C1/C3: natural-limb pieces of the same kind and side move into the added cyberlimb (names matched exactly).
      if (kind !== undefined && added.location && action.rekeyIntoLimb && action.rekeyIntoLimb.length > 0) {
        const naturalKey = `natural-${kind}:${added.location}`;
        const limbKey = `${added.name}:${added.location}`;
        const pending = nameCounts(action.rekeyIntoLimb);
        existing = existing.map((c) => {
          if (typeof c === 'string' || c.installed_in !== naturalKey || !takeName(pending, c.name)) return c;
          return { ...c, installed_in: limbKey };
        });
      }
      return {
        ...state,
        character: {
          ...state.character,
          cyberware: [...existing, added],
        },
      };
    }

    case 'ADD_CYBERWARE_PAIRED':
      return {
        ...state,
        character: {
          ...state.character,
          cyberware: [...(state.character.cyberware || []), action.item, action.pairedItem],
        },
      };

    case 'REMOVE_CYBERWARE': {
      const cyberware = [...(state.character.cyberware || [])];
      const [removed] = cyberware.splice(action.index, 1);
      if (removed && isKitPiece(removed)) return state; // the starting kit stays whole (#486)
      const isInstall = (c: string | CharacterCyberware | undefined): boolean =>
        c !== undefined && isPatronInstall(typeof c === 'string' ? c : c.name);
      // The patron requires one Neural Link (#483).
      if (state.character.patron && isInstall(removed) && !cyberware.some(isInstall)) return state;
      return {
        ...state,
        character: {
          ...state.character,
          cyberware: dropLooseChips(cyberware),
        },
      };
    }

    case 'SET_CHIP_SKILL': {
      const cyberware = [...(state.character.cyberware || [])];
      const chip = cyberware[action.index];
      if (!chip || typeof chip === 'string') return state;
      const { chip_skill: _old, ...rest } = chip;
      cyberware[action.index] = action.skill === undefined ? rest : { ...rest, chip_skill: action.skill };
      return { ...state, character: { ...state.character, cyberware } };
    }

    case 'REMOVE_CYBERWARE_CASCADE': {
      const { foundationName, location } = action;
      if ((state.character.cyberware ?? []).some((c) => isKitPiece(c) && typeof c !== 'string' && c.name === foundationName && c.location === location)) return state;
      if (state.character.patron && isPatronInstall(foundationName)) return state; // the patron requires it (#483)
      const key = location ? `${foundationName}:${location}` : foundationName;
      // #477 R-A9: listed children of a removed cyberlimb go back to the natural limb of its kind and side.
      const kind = limbKindOf(foundationName);
      const naturalKey = kind !== undefined && location ? `natural-${kind}:${location}` : undefined;
      const pending = nameCounts(naturalKey !== undefined ? action.rekeyNatural ?? [] : []);
      const filtered = (state.character.cyberware || []).flatMap((c): (string | CharacterCyberware)[] => {
        if (typeof c === 'string') return [c];
        // Remove the foundation itself
        if (c.name === foundationName && c.location === location) return [];
        // Remove all children installed in this foundation (except the re-keyed ones)
        if (c.installed_in === key) {
          return naturalKey !== undefined && (takeName(pending, c.name) || isKitPiece(c)) ? [{ ...c, installed_in: naturalKey }] : [];
        }
        return [c];
      });
      return {
        ...state,
        character: { ...state.character, cyberware: dropLooseChips(filtered) },
      };
    }

    case 'REMOVE_CYBERWARE_PAIRED': {
      // One bought copy per side, the last one (#545); a kit piece stays.
      const cyberware = state.character.cyberware || [];
      const removed = ['left', 'right'].map((side) => cyberware.map((c) =>
        typeof c !== 'string' && !isKitPiece(c) && c.name === action.name && c.installed_in === `${action.foundationName}:${side}`).lastIndexOf(true));
      const filtered = cyberware.filter((_, i) => !removed.includes(i));
      return {
        ...state,
        character: { ...state.character, cyberware: filtered },
      };
    }

    case 'SET_PATRON': {
      const { patron, install } = action;
      const cyberware = state.character.cyberware ?? [];
      const has = cyberware.some((c) => typeof c !== 'string' && isPatronInstall(c.name));
      return {
        ...state,
        character: {
          ...state.character,
          patron: patron ?? undefined,
          cyberware: patron && install && !has ? [...cyberware, install] : cyberware,
        },
      };
    }

    case 'ADD_GEAR':
      // The same line again raises its count (#474 A3, #481)
      return {
        ...state,
        character: {
          ...state.character,
          gear: mergeGearEntry(state.character.gear || [], action.item),
        },
      };

    case 'SET_GEAR_QUANTITY':
      return {
        ...state,
        character: {
          ...state.character,
          gear: setGearQuantity(state.character.gear || [], action.index, action.quantity),
        },
      };

    case 'REMOVE_GEAR': {
      const gear = [...(state.character.gear || [])];
      gear.splice(action.index, 1);
      return {
        ...state,
        character: {
          ...state.character,
          gear,
        },
      };
    }

    case 'ADD_FASHION':
      return {
        ...state,
        fashionItems: [...state.fashionItems, action.item],
      };

    case 'REMOVE_FASHION': {
      const fashionItems = [...state.fashionItems];
      fashionItems.splice(action.index, 1);
      return { ...state, fashionItems };
    }

    case 'ADD_PROGRAM':
      return { ...state, programSelections: [...state.programSelections, action.program] };

    case 'REMOVE_PROGRAM': {
      const programSelections = [...state.programSelections];
      programSelections.splice(action.index, 1);
      return { ...state, programSelections };
    }

    case 'TOGGLE_LOCK':
      return {
        ...state,
        locks: {
          ...state.locks,
          [action.field]: !state.locks[action.field],
        },
      };

    case 'SET_CHARACTER':
      return {
        ...state,
        character: {
          ...state.character,
          ...action.character,
        },
      };

    case 'SET_BUDGET':
      return {
        ...state,
        equipmentBudget: {
          spent: action.spent,
          fashionSpent: action.fashionSpent,
        },
      };

    case 'SET_SOURCEBOOK_FILTER':
      return { ...state, sourcebookFilter: action.filter };

    case 'CLEAR_STEP': {
      switch (action.step) {
        case 0: {
          // Basics: clear unlocked fields
          const char = { ...state.character };
          if (!state.locks.name) char.name = '';
          if (!state.locks.handle) char.handle = '';
          if (!state.locks.role && !hasSeveralRoles(state)) {
            char.lifepath_record = withoutRoleTables(char.lifepath_record, char.role, undefined);
            char.role = undefined;
          }
          if (!state.locks.lifepath) {
            char.lifepath = '';
            char.lifepath_record = undefined;
          }
          const cleared = { ...state, character: char };
          const named = state.locks.cultural_origin ? cleared : withOrigin(cleared, undefined);
          return syncKit(withGuidedSkills(withRolledStats(named), true), char.role === state.character.role);
        }
        case 1: {
          if (activeGuidedMethod(state)) return state; // a roll stands (#484)
          // Stats: reset unlocked stats to minimum (2); a new character's rank is fixed, a saved one keeps its own
          const clearedStats = { ...state.character.stats } as CharacterStats;
          for (const statName of STAT_NAMES) {
            if (!state.locks[statName]) {
              clearedStats[statName] = 2;
            }
          }
          return {
            ...state,
            character: {
              ...state.character,
              stats: clearedStats,
              role_ability_rank: state.editing ? state.character.role_ability_rank : CREATION_ROLE_RANK,
            },
          };
        }
        case 2: {
          if (activeGuidedMethod(state)) return withGuidedSkills(state, false);
          // Skills: reset unlocked skills to their creation floor; editing keeps a language raised with IP
          const free = freeLanguageName(state.character);
          const clearedSkills = (state.character.skills || []).map((s) => {
            if (state.locks[s.name] || (state.editing && s.name === free)) return s;
            return { ...s, level: creationSkillFloor(s.name, free) };
          });
          return { ...state, character: { ...state.character, skills: clearedSkills } };
        }
        case 3:
          // Gear & Weapons: clear all weapons, gear, fashion, programs
          return {
            ...state,
            character: { ...state.character, weapons: [], gear: [] },
            fashionItems: [],
            programSelections: [],
          };
        case 4:
          // Armor: clear selections
          return {
            ...state,
            armorSelections: {},
            character: { ...state.character, armor: undefined },
          };
        case 5:
          // Cyberware: clear all but the starting kit (#486), and the patron who pays for it
          return syncKit({
            ...state,
            character: { ...state.character, cyberware: [], patron: undefined },
          }, true);
        default:
          return state;
      }
    }

    default:
      return state;
  }
}

/**
 * Build wizard state from an existing character for edit mode.
 * Maps stored character data back into the wizard's state shape.
 */
export function buildWizardStateFromCharacter(character: CyberpunkCharacter): WizardState {
  return {
    step: 0,
    character: {
      name: character.name,
      role: character.role,
      handle: character.handle,
      lifepath: character.lifepath,
      lifepath_record: character.lifepath_record,
      stats: character.stats,
      creation_method: character.creation_method,
      stat_rank: character.stat_rank,
      kit_choices: character.kit_choices,
      cultural_origin: character.cultural_origin,
      patron: character.patron,
      skills: character.skills && character.skills.length > 0 ? character.skills : initialSkills(character),
      weapons: character.weapons || [],
      cyberware: character.cyberware || [],
      gear: (character.gear || []).filter(g => typeof g === 'string' || g.category !== 'Program'),
      armor: character.armor,
      money: character.money,
      humanity: character.humanity,
      role_ability_rank: character.role_ability_rank,
      role_ranks: character.role_ranks, // #503: what may be changed goes by the number of Roles; only the server writes it
    },
    locks: {},
    equipmentBudget: { spent: 0, fashionSpent: 0 },
    armorSelections: character.armor ? {
      head: character.armor.head_name,
      body: character.armor.body_name,
      shield: character.armor.shield_name,
    } : {},
    fashionItems: (character.fashion || []),
    programSelections: (character.gear || [])
      .filter((g): g is GearItem => typeof g !== 'string' && g.category === 'Program')
      .map((g): ProgramSelection => {
        const cat = getNetrunnerPrograms().find(p => p.name === g.name);
        if (cat) {
          // A catalog program without slot_cost is in practice a cyberdeck (0 slots, gamedata.ts slot_cost doc).
          return { name: cat.name, cost: cat.cost, type: cat.type as string, slot_cost: cat.slot_cost ?? (cat.type === 'cyberdeck' ? 0 : 1) };
        }
        // Not in the current catalog (empty/partial): keep the saved row so saving does not drop it.
        const cost = typeof g.cost === 'number' && Number.isFinite(g.cost) && g.cost >= 0 ? g.cost : 0;
        return { name: g.name, cost, type: 'unknown', slot_cost: 1 };
      }),
    sourcebookFilter: 'all',
    editing: true,
    nameLanguage: !character.cultural_origin && (character.skills ?? []).some((s) => s.name === NATIVE_LANGUAGE_PLACEHOLDER),
  };
}

export function isFieldLocked(state: WizardState, fieldPath: string): boolean {
  return state.locks[fieldPath] === true;
}

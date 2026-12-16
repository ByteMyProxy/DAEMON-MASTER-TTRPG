import type {
  CyberpunkCharacter,
  CharacterStats,
  CharacterSkill,
  CharacterWeapon,
  CharacterCyberware,
  CharacterArmor,
  GearItem,
} from '@shared/types/character';
import { getNetrunnerPrograms, getSkillCostMultiplier } from '@shared/data/GameDataLoader';
// Call-time only (no top-level use in either module), so this import cycle with compliance.ts is safe.
import { computeEquipmentBudget } from './compliance';
import { mergeGearEntry, setGearQuantity } from './gearQuantity';
import { limbKindOf } from '@shared/data/cyberwarePrereqs';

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
  method: 'complete-package';
  equipmentBudget: { spent: number; fashionSpent: number };
  armorSelections: { head?: string; body?: string; shield?: string };
  fashionItems: FashionItem[];
  programSelections: ProgramSelection[];
  sourcebookFilter: 'all' | string;
  /** #344 edit mode: equipment spend of the character as loaded; money then moves only by the change since load.
   *  Absent in create mode. Renderer-only: never part of the saved character. */
  spentAtLoad?: number;
}

export type WizardAction =
  | { type: 'SET_STEP'; step: number }
  | { type: 'SET_FIELD'; field: keyof CyberpunkCharacter; value: unknown }
  | { type: 'SET_STAT'; stat: keyof CharacterStats; value: number }
  | { type: 'SET_SKILL'; name: string; level: number; stat: CharacterSkill['stat'] }
  | { type: 'ADD_WEAPON'; weapon: CharacterWeapon }
  | { type: 'REMOVE_WEAPON'; index: number }
  | { type: 'SET_ARMOR'; armor: CyberpunkCharacter['armor'] }
  | { type: 'SELECT_ARMOR'; slot: 'head' | 'body'; armorName: string | null; sp: number }
  | { type: 'SELECT_SHIELD'; shieldName: string | null }
  /** #477 C1: `rekeyIntoLimb` (from `rekeyIntoLimbOnAdd`) names natural-limb entries that move into an added cyberlimb. */
  | { type: 'ADD_CYBERWARE'; cyberware: CharacterCyberware; rekeyIntoLimb?: readonly string[] }
  | { type: 'ADD_CYBERWARE_PAIRED'; item: CharacterCyberware; pairedItem: CharacterCyberware }
  | { type: 'REMOVE_CYBERWARE'; index: number }
  /** #477 R-A9: `rekeyNatural` (from `rekeyNaturalOnRemove`) names children that move back to the natural limb. */
  | { type: 'REMOVE_CYBERWARE_CASCADE'; foundationName: string; location?: 'left' | 'right'; rekeyNatural?: readonly string[] }
  | { type: 'REMOVE_CYBERWARE_PAIRED'; name: string; foundationName: string }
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

export const BASIC_SKILLS: CharacterSkill[] = [
  { name: 'Athletics', level: 2, stat: 'DEX' },
  { name: 'Brawling', level: 2, stat: 'DEX' },
  { name: 'Concentration', level: 2, stat: 'WILL' },
  { name: 'Conversation', level: 2, stat: 'EMP' },
  { name: 'Education', level: 2, stat: 'INT' },
  { name: 'Evasion', level: 2, stat: 'DEX' },
  { name: 'First Aid', level: 2, stat: 'TECH' },
  { name: 'Human Perception', level: 2, stat: 'EMP' },
  { name: 'Language (Streetslang)', level: 2, stat: 'INT' },
  { name: 'Local Expert (Your Home)', level: 2, stat: 'INT' },
  { name: 'Perception', level: 2, stat: 'INT' },
  { name: 'Persuasion', level: 2, stat: 'COOL' },
  { name: 'Stealth', level: 2, stat: 'DEX' },
];

export const BASIC_SKILL_NAMES = new Set(BASIC_SKILLS.map((s) => s.name));

/** Free Language from Cultural Origin: 4 Levels at no cost, fixed in the wizard (Complete Package). */
export const CULTURAL_LANGUAGE: Readonly<CharacterSkill> = Object.freeze({
  name: 'Language (Based on Cultural Origin)',
  level: 4,
  stat: 'INT',
});

/** No skill higher than Level 6 at character creation (wizard only; IP improvement goes to 10). */
export const CREATION_MAX_SKILL_LEVEL = 6;

/** Creation skill-point multiplier, catalog-driven ((x2) skills cost 2 points per level). */
export { getSkillCostMultiplier };

/**
 * Next level for a StepSkills +/- click. Increments stop at the creation maximum but never
 * lower a saved higher level; decrements go down one level, not below the minimum.
 */
export function nextSkillLevel(level: number, delta: number, basic = false): number {
  if (delta > 0) return Math.max(level, Math.min(CREATION_MAX_SKILL_LEVEL, level + 1));
  if (delta < 0) return Math.max(basic ? 2 : 0, level - 1);
  return level;
}

/** Initial creation skills: the 13 Basic Skills at Level 2 plus the free cultural language. */
function initialSkills(): CharacterSkill[] {
  return [...BASIC_SKILLS.map((s) => ({ ...s })), { ...CULTURAL_LANGUAGE }];
}

/** Runtime allowlist for SET_FIELD — rejects unknown field names at dispatch time. */
const ALLOWED_CHARACTER_FIELDS = new Set<keyof CyberpunkCharacter>([
  'name', 'role', 'handle', 'stats', 'hp', 'humanity',
  'death_save', 'skills', 'cyberware', 'gear', 'weapons',
  'armor', 'money', 'lifepath', 'role_ability_rank',
]);

export const STAT_NAMES: (keyof CharacterStats)[] = [
  'INT',
  'REF',
  'DEX',
  'TECH',
  'COOL',
  'WILL',
  'LUCK',
  'MOVE',
  'BODY',
  'EMP',
];

export const STEP_COUNT = 7;

export const initialWizardState: WizardState = {
  step: 0,
  character: {
    stats: {
      INT: 2,
      REF: 2,
      DEX: 2,
      TECH: 2,
      COOL: 2,
      WILL: 2,
      LUCK: 2,
      MOVE: 2,
      BODY: 2,
      EMP: 2,
    },
    skills: initialSkills(),
    weapons: [],
    cyberware: [],
    gear: [],
    money: 2550,
    role_ability_rank: 4,
  },
  locks: {},
  method: 'complete-package',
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
      if (!ALLOWED_CHARACTER_FIELDS.has(action.field)) return state;
      return {
        ...state,
        character: {
          ...state.character,
          [action.field]: action.value,
        },
      };

    case 'SET_STAT':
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

    case 'SET_SKILL': {
      const skills = [...(state.character.skills || [])];
      const idx = skills.findIndex((s) => s.name === action.name);
      if (idx !== -1) {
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
      cyberware.splice(action.index, 1);
      return {
        ...state,
        character: {
          ...state.character,
          cyberware,
        },
      };
    }

    case 'REMOVE_CYBERWARE_CASCADE': {
      const { foundationName, location } = action;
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
          return naturalKey !== undefined && takeName(pending, c.name) ? [{ ...c, installed_in: naturalKey }] : [];
        }
        // Remove chipware if removing Chipware Socket
        if (foundationName === 'Chipware Socket' && c.installed_in === 'Chipware Socket') return [];
        return [c];
      });
      return {
        ...state,
        character: { ...state.character, cyberware: filtered },
      };
    }

    case 'REMOVE_CYBERWARE_PAIRED': {
      const leftKey = `${action.foundationName}:left`;
      const rightKey = `${action.foundationName}:right`;
      const filtered = (state.character.cyberware || []).filter((c) => {
        if (typeof c === 'string') return true;
        return !(c.name === action.name && (c.installed_in === leftKey || c.installed_in === rightKey));
      });
      return {
        ...state,
        character: { ...state.character, cyberware: filtered },
      };
    }

    case 'ADD_GEAR':
      // #474 A3: ammunition and attachment entries merge into one counted line; other gear appends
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
          if (!state.locks.role) char.role = undefined;
          if (!state.locks.lifepath) char.lifepath = '';
          return { ...state, character: char };
        }
        case 1: {
          // Stats: reset unlocked stats to minimum (2) and clear role ability rank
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
              role_ability_rank: state.locks['role_ability_rank'] ? state.character.role_ability_rank : undefined,
            },
          };
        }
        case 2: {
          // Skills: reset unlocked skills to baseline; the free cultural language stays as is
          const clearedSkills = (state.character.skills || []).map((s) => {
            if (state.locks[s.name] || s.name === CULTURAL_LANGUAGE.name) return s;
            const baseline = BASIC_SKILL_NAMES.has(s.name) ? 2 : 0;
            return { ...s, level: baseline };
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
          // Cyberware: clear all
          return {
            ...state,
            character: { ...state.character, cyberware: [] },
          };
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
  const state: WizardState = {
    step: 0,
    character: {
      name: character.name,
      role: character.role,
      handle: character.handle,
      lifepath: character.lifepath,
      stats: character.stats,
      skills: character.skills && character.skills.length > 0 ? character.skills : initialSkills(),
      weapons: character.weapons || [],
      cyberware: character.cyberware || [],
      gear: (character.gear || []).filter(g => typeof g === 'string' || g.category !== 'Program'),
      armor: character.armor,
      money: character.money,
      hp: character.hp,
      humanity: character.humanity,
      death_save: character.death_save,
      role_ability_rank: character.role_ability_rank,
    },
    locks: {},
    method: 'complete-package',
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
  };
  // #344: the spend as loaded (catalog hydrated by CatalogGate before the wizard renders). A sourcebook import while
  // the wizard is open re-prices previously unpriced items and shifts the delta by their price (same cliff as the
  // creation rule); accepted limitation.
  return { ...state, spentAtLoad: computeEquipmentBudget(state).spent };
}

export function isFieldLocked(state: WizardState, fieldPath: string): boolean {
  return state.locks[fieldPath] === true;
}

import type { ExoticRules } from '../combat/exoticRules.js';
import type { SpecialMoveId } from '../combat/specialMoves.js';
import type { CharacterStats, CyberpunkRole } from './character.js';
import type { BlockChange, GroupSize } from '../combat/encounterGroup.js';
import { DEFENSE_KINDS, type DefenseKind, type NetRating } from './netrun.js';
import { cutText } from '../utils/wellFormed.js';
import type { AMMO_TYPES, MELEE_CLASSES, WEAPON_AMMO_TYPES } from '../data/catalogGuards.js';

export type MeleeClass = typeof MELEE_CLASSES[number];
export type AmmoType = typeof WEAPON_AMMO_TYPES[number];

/** Structured alt fire (#475): `autofire` is the multiplier (integer 2-10); flags are only ever true. */
export interface WeaponAltFire {
  autofire?: number;
  suppressive_fire?: true;
  shotgun_shell?: true;
  explosive?: true;
}

export interface Weapon {
  name: string;
  type: 'melee' | 'ranged' | 'exotic';
  damage?: string;      // e.g., "3d6"; optional for an exotic only (#475: no invented number, #252)
  rof?: number;         // Rate of fire; optional for an exotic only (#475)
  magazine?: number;    // Ammo capacity (undefined for melee)
  cost: number;
  skill?: string;       // Governing skill name (optional: extractor/table fallback may omit it)
  concealable?: boolean;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  quality?: 'poor' | 'average' | 'excellent'; // Weapon quality tier (default: 'average')
  hands?: 1 | 2;        // Hands required (ranged table column, Core PDF p.95, p.342)
  melee_class?: MeleeClass;   // Melee weight class (melee table, Core PDF p.92-93)
  ammo_type?: AmmoType;       // From the magazine cell's ammunition kind (Core PDF p.344-347)
  alt_fire?: WeaponAltFire;   // Alt. fire modes line (Core PDF p.95, p.173)
  counterpart?: string;       // Exotic only: the ordinary row it resolved to (code-set, #475)
  burns?: number;             // Exotic only, read from its own text (code-set, #773): HP a target it set on fire loses each Turn
  no_critical_injury?: true;  // Exotic only, same: its damage causes no Critical Injury
  exotic_rules?: ExoticRules; // Exotic only, same (#598); there = its text was read
  notes?: string;
  description?: string;
  flavorText?: string;
  source?: string;  // Expansion slug (e.g., "black-chrome"); undefined for Core Rulebook items
}

export interface WeaponAttachment {
  name: string;
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  slot_cost: number;                          // 1-2 attachment slots required
  eligible_weapons: string[];                 // as printed, e.g. ['All Non-Exotic Ranged Weapons except Bows/Crossbows']; read by isMadeFor (#604)
  prevents_concealment: boolean;              // true if attachment prevents weapon from being concealed
  effect: string;
  special_requirements?: string;              // e.g., "Requires Interface Plugs + Neural Link"
  restrictions?: string;                      // e.g., "Only one clip attachment per weapon"
  does_not_stack_with?: string[];            // e.g., ["TeleOptics Cyberware"]
  clip_sizes?: { weapon: string; size: number }[]; // #604: a magazine's column of the Clip Chart (code only, never the LLM)
  description?: string;
}

export interface Ammunition {
  name: string;
  cost: number;
  cost_unit: 'per_10_units' | 'per_unit';    // Basic/special types vs grenades/rockets
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  compatible_ammo_types: (typeof AMMO_TYPES[number])[];
  effect: string;
  special_effect?: {
    damage_type?: 'direct_hp' | 'standard';
    resistance_check?: {
      skill: string;                          // e.g., "Resist Torture/Drugs", "Cybertech"
      dv: number;
    };
    critical_injury?: string;
    duration?: string;
    area_of_effect?: string;
  };
  requirements?: string;                      // e.g., "Targeting Scope Cyberware"
  restrictions?: string;                      // e.g., "Only affects meat targets", "Does not stack"
  description?: string;
}

export interface Armor {
  name: string;
  sp?: number;          // Stopping Power (standard armor; shields use hp instead)
  hp?: number;          // Hit Points (shields only, CPR p.195)
  penalty: number;      // REF/DEX/MOVE penalty (0 for light armor; only the worst worn penalty applies, #470)
  covers: ('head' | 'body')[];
  /** True only for "set" armor (e.g. Bodyweight Suit) that simultaneously covers head AND body.
   *  Items with covers: ["head","body"] but is_set absent/false fit in EITHER slot (player's choice). */
  is_set?: boolean;
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  notes?: string;
  description?: string;
  flavorText?: string;
  source?: string;  // Expansion slug (e.g., "black-chrome"); undefined for Core Rulebook items
}

export type CyberwareCategory =
  | 'neuralware'
  | 'cyberoptics'
  | 'cyberaudio'
  | 'internal'
  | 'external'
  | 'fashionware'
  | 'borgware'
  | 'cyberlimbs';

export type InstallType = 'mall' | 'clinic' | 'hospital';

export interface Cyberware {
  name: string;
  type: CyberwareCategory;
  humanity_loss: string;        // e.g., "2d6" or "0"
  cost: number;
  description?: string;
  install: InstallType;

  // Hierarchy
  foundational?: boolean;       // True for Neural Link, Cybereye, Cyberaudio Suite, Cyberarm, Cyberleg
  slots_provided?: number;      // How many child option slots this provides
  requires?: string;            // Parent foundation name (e.g., "Neural Link", "Cyberarm")
  slot_cost?: number;           // Slots consumed in parent (default: 1; 0 for free items like Scratchers)

  // Special rules
  paired?: boolean;             // Must be installed in both L+R (doubled cost/HL)
  meat_limb?: boolean;          // Can install in natural limb (no Cyberarm/Cyberleg required)
  cross_slots?: string[];       // Also consumes a slot in another foundation (e.g., Subdermal Grip → Neural Link)
  max_per_character?: number;   // Limit (e.g., 1 for Cyberaudio Suite, 2 for Cybereye)

  // Sub-typing
  limb_type?: 'arm' | 'leg' | 'both' | 'covering';   // For cyberlimbs options
  chipware?: boolean;           // Goes into Chipware Socket (3rd-level nesting)
  chipware_socket?: boolean;    // Special container that doesn't consume Neural Link slot

  notes?: string;
  source?: string;  // Expansion slug (e.g., "black-chrome"); undefined for Core Rulebook items
}

/**
 * Flat critical-injury record: one per location + 2d6 roll (Core Rulebook Critical Injury tables, rolls 2-12).
 * `quick_fix` / `treatment` hold the table text verbatim (e.g. "Paramedic DV15 or Surgery DV13", "N/A").
 */
export interface CriticalInjuryRecord {
  name: string;
  location: 'body' | 'head';
  roll: number;               // 2d6 result, integer 2-12
  effect: string;
  quick_fix: string;
  treatment: string;
  death_save_penalty: number; // Base Death Save Penalty increase, integer 0-10
  source?: string;            // Expansion slug; undefined for Core Rulebook items
}

export interface Skill {
  name: string;
  stat: string;         // Governing stat (e.g., 'REF', 'INT')
  category: 'awareness' | 'body' | 'control' | 'education' | 'fighting' | 'performance' | 'ranged_weapon' | 'social' | 'technique';
  description: string;
  cost_multiplier?: number; // 1 or 2: (x2) skills cost double to raise (default: 1)
  source?: string;      // Expansion slug; undefined for Core Rulebook items
}

export interface Gear {
  name: string;
  category: string;           // Electronics, Medical, Tools, Survival, Netrunning, Entertainment
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  description?: string;
  special_requirements?: string;  // e.g., "Requires Interface Plugs", "Medtech only"
  /** As the model read it. Nothing uses it: what gear adds to Skills comes from its own text (#608, `gearSkillBonuses`). */
  skill_bonus?: {
    skills: string[];
    bonus: number;
    notes?: string;               // e.g., "Does not stack with itself"
  };
  quality?: 'poor' | 'standard' | 'excellent';  // For Cyberdecks
  notes?: string;
  source?: string;  // Expansion slug (e.g., "black-chrome"); undefined for Core Rulebook items
}

/**
 * #476 (Core PDF p.373): a Demon's printed stat block. Not `stats` (that is ATK/DEF/REZ). Caps are invented (DEMON_STAT_LIMITS, catalogGuards.ts).
 */
export interface DemonStats {
  rez: number;
  interface: number;
  net_actions: number;
  combat_number: number;
}

export interface NetrunnerProgram {
  name: string;
  type: 'booster' | 'defender' | 'attacker' | 'black_ice' | 'cyberdeck' | 'hardware' | 'demon' | 'utility';
  class?: string;            // Full class (e.g., "Anti-Personnel Black ICE", "Booster", "Cyberdeck")
  cost: number;
  availability?: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  slot_cost?: number;        // 0 for cyberdecks, 1 for regular programs, 2 for Black ICE/some hardware
  stats?: {                  // Optional — cyberdecks and hardware don't have ATK/DEF/REZ
    atk: number;             // Attack bonus
    def: number;             // Defense bonus
    rez: number;             // Hit points (REZ)
    per?: number;            // Perception (Black ICE only)
    spd?: number;            // Speed (Black ICE only)
  };
  effect?: string;           // Effect description
  slots?: number;            // Total option slots provided (cyberdecks only)
  icon?: string;             // Icon description
  demon_stats?: DemonStats;  // #476: Demon rows only (type 'demon'), from the printed table
  notes?: string;            // Special notes (restrictions, once per Netrun, etc.)
  source?: string;           // Expansion slug (e.g., "black-chrome"); undefined for Core Rulebook items
}

export interface Fashion {
  name: string;              // "Bag Lady Chic Hat"
  category: string;          // Slot: "Hats" (primary filter - like cyberware body location)
  style: string;             // Style: "Bag Lady Chic" (secondary filter)
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  style_descriptors?: string[];  // e.g., ["[EXAMPLE] Shiny", "Loud"]
  description?: string;
  source?: string;  // Expansion slug (e.g., "black-chrome"); undefined for Core Rulebook items
}

/**
 * Flat lifepath record (#260): one per printed roll row of a Core Rulebook lifepath table, extracted from the
 * player's own book at import (no lifepath data ships). A multi-column roll table is split one `table` per column.
 */
export interface LifepathEntry {
  table: string;        // slug /^[a-z][a-z0-9_]{0,63}$/, e.g. 'cultural_origins', 'enemies_cause', 'solo_type'
  table_label: string;  // heading or column header as printed, <=120
  role?: CyberpunkRole; // only for role-based tables
  die: 6 | 10;
  roll_min: number;     // integer 1..die
  roll_max: number;     // integer roll_min..die (range rows such as '1-2')
  result: string;       // cell text, non-empty, <=500
  detail?: string;      // second column where the table has one (e.g. languages), <=500
  source?: string;      // load-time expansion tag
}

/** The generic Core Rulebook lifepath tables (19, PDF p.46-54), in roller order (completeness counts complete tables of these). */
export const LIFEPATH_GENERIC_TABLES = [
  'cultural_origins', 'personality', 'clothing_style', 'hairstyle', 'affectation', 'values_most',
  'feel_about_people', 'valued_person', 'valued_possession', 'family_background', 'childhood_environment', 'family_crisis', 'friends',
  'enemies_who', 'enemies_cause', 'enemies_power', 'sweet_revenge', 'tragic_love_affairs', 'life_goals',
] as const;

/** Lifepath table slug: lowercase, starts with a letter, at most 64 chars. */
export const LIFEPATH_SLUG_RE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * A generic lifepath table is complete when all its rows share one die and their roll_min..roll_max ranges cover
 * 1..die with no gap and no overlap (T1-A2). Used by the extractor's completeness rule and the wizard roller.
 */
export function isCompleteLifepathTable(rows: readonly { die: number; roll_min: number; roll_max: number }[]): boolean {
  if (rows.length === 0) return false;
  const die = rows[0].die;
  if (!rows.every(r => r.die === die)) return false;
  const sorted = [...rows].sort((a, b) => a.roll_min - b.roll_min);
  let next = 1;
  for (const r of sorted) {
    if (r.roll_min !== next || r.roll_max < r.roll_min) return false;
    next = r.roll_max + 1;
  }
  return next === die + 1;
}

/** Number of LIFEPATH_GENERIC_TABLES present as complete tables in rows (Map-grouped by table). */
export function countCompleteLifepathTables(rows: readonly LifepathEntry[]): number {
  const byTable = new Map<string, LifepathEntry[]>();
  for (const r of rows) {
    const list = byTable.get(r.table);
    if (list) list.push(r); else byTable.set(r.table, [r]);
  }
  return LIFEPATH_GENERIC_TABLES.filter(t => isCompleteLifepathTable(byTable.get(t) ?? [])).length;
}

/**
 * #311: every table present in rows (generic or role) that is not complete, sorted. An LLM pass can drop one row of a
 * column-split table (Nomad "If on Land", roll 10, gate run 3), which the generic-only count above cannot see.
 */
export function incompleteLifepathTables(rows: readonly LifepathEntry[]): string[] {
  const byTable = new Map<string, LifepathEntry[]>();
  for (const r of rows) {
    const list = byTable.get(r.table);
    if (list) list.push(r); else byTable.set(r.table, [r]);
  }
  return [...byTable].filter(([, list]) => !isCompleteLifepathTable(list)).map(([t]) => t).sort();
}

/**
 * #311: per-table merge of two lifepath passes (first pass, suspicious retry). Each printed table takes the first complete
 * version (first pass before retry), else the version with more rows (first pass on a tie). Rows are never mixed within
 * a table (no overlap can appear). Generic tables match by slug (fixed by the prompt); role tables match by role plus
 * normalised table_label, since the LLM writes their slugs and a retry can spell one differently (#401 review).
 * Order follows the first pass, then tables only the retry has.
 */
export function mergeLifepathPasses(first: readonly LifepathEntry[], retry: readonly LifepathEntry[]): LifepathEntry[] {
  const norm = (v: unknown) => (typeof v === 'string' ? v.toLowerCase().replace(/[^a-z0-9]+/g, '') : '');
  const keyOf = (r: LifepathEntry) => (r.role ? `r:${norm(r.role)}|${norm(r.table_label)}` : `t:${r.table}`);
  const group = (rows: readonly LifepathEntry[]) => {
    const m = new Map<string, LifepathEntry[]>();
    for (const r of rows) {
      const k = keyOf(r);
      const list = m.get(k);
      if (list) list.push(r); else m.set(k, [r]);
    }
    return m;
  };
  const complete = (rows: LifepathEntry[]) => {
    const slugs = new Map<string, LifepathEntry[]>();
    for (const r of rows) {
      const list = slugs.get(r.table);
      if (list) list.push(r); else slugs.set(r.table, [r]);
    }
    return rows.length > 0 && [...slugs.values()].every(list => isCompleteLifepathTable(list));
  };
  const a = group(first);
  const b = group(retry);
  const out: LifepathEntry[] = [];
  for (const k of [...a.keys(), ...[...b.keys()].filter(x => !a.has(x))]) {
    const fa = a.get(k) ?? [];
    const fb = b.get(k) ?? [];
    out.push(...(complete(fa) ? fa : complete(fb) ? fb : fb.length > fa.length ? fb : fa));
  }
  return out;
}

/**
 * #468: one row of a situational roll-modifier table (Core Rulebook PDF p.131), extracted at import from the player's
 * PDF. Mirrors SITUATIONAL_MODIFIER_SCHEMA in src/main/services/GameDataExtractor.ts. Not purchasable.
 */
export interface SituationalModifier {
  name: string;           // the condition as printed (1-200 characters)
  value: number;          // integer -10..10, added to the roll's pool
  description?: string;
  source?: string;        // Expansion slug; set by GameDataService at load
}

interface RoleTemplateBase {
  name: string;           // set in code: `<Role> STAT template`, `<Role> skill template`
  role: CyberpunkRole;
  source?: string;        // Expansion slug; set by GameDataService at load
}

/** Rows[n - 1] holds the STATs of roll n of the role's d10 table (Core Rulebook PDF p.74-78). */
export interface RoleStatTemplate extends RoleTemplateBase {
  kind: 'stats';
  rows: CharacterStats[]; // exactly ROLE_STAT_ROLLS
}

/** One skill of a role's list, at the Streetrat's level. A bare specialisation base (`Science`): the player picks one. */
export interface TemplateSkill { name: string; level: number }

/** #485: the role's skill list (Core Rulebook PDF p.87-90). The Edgerunner uses the names and buys the levels. */
export interface RoleSkillTemplate extends RoleTemplateBase {
  kind: 'skills';
  skills: TemplateSkill[]; // exactly ROLE_SKILL_COUNT, no name twice
}

/**
 * #486: one part of the role's starting kit (Core Rulebook PDF p.99, p.104, p.118) as printed, whitespace collapsed.
 * `roleKit` (`src/shared/data/roleKits.ts`) reads it against the catalog.
 */
export interface RoleKitTemplate extends RoleTemplateBase {
  kind: 'kit-weapons' | 'kit-outfit' | 'kit-cyberware';
  text: string;
  /** Cyberware only: the Humanity Loss the book prints for the role. */
  humanity_loss?: number;
}

/**
 * #484: a role template of the guided creation methods, extracted at import from the player's PDF. One row per role and
 * kind, stored only when its printed table was read completely. Mirrors ROLE_TEMPLATE_SCHEMA in GameDataExtractor.ts.
 * Not purchasable.
 */
export type RoleTemplate = RoleStatTemplate | RoleSkillTemplate | RoleKitTemplate;
export const ROLE_TEMPLATE_KINDS = ['stats', 'skills', 'kit-weapons', 'kit-outfit', 'kit-cyberware'] as const satisfies readonly RoleTemplate['kind'][];

/** Rows of a role STAT table (1d10). */
export const ROLE_STAT_ROLLS = 10;
/** Skills of a role's list (Core Rulebook PDF p.89). */
export const ROLE_SKILL_COUNT = 20;

/** Rolls of the Lobby table (1d6) and the Body table (3d6), Core Rulebook PDF p.212. */
export const NET_LOBBY_ROLLS = 6;
export const NET_BODY_ROLL = { min: 3, max: 18 } as const;

interface NetArchitectureBase {
  name: string;           // set in code, unique per row (it is the correction key)
  source?: string;        // Expansion slug; set by GameDataService at load
}

/** Core PDF p.211: the DV of every Password, File and Control Node, and the Interface rank it suits. */
export interface NetDifficultyRow extends NetArchitectureBase {
  kind: 'difficulty';
  rating: NetRating;
  dv: number;
  rank: number;           // a fair fight
  risky_rank?: number;    // this rank or lower may die in there; absent when the book prints none
}

/** What a roll puts on one of the first two floors, as printed. */
export interface NetLobbyRow extends NetArchitectureBase { kind: 'lobby'; roll: number; text: string }

/** What a roll puts on a deeper floor, per rating, as printed. */
export interface NetBodyRow extends NetArchitectureBase { kind: 'body'; rating: NetRating; roll: number; text: string }

/** #582: one Defense of the Active, Emplaced or Environmental table (Core PDF p.214-217, p.374-376), its cells as printed. */
export interface NetDefenseRow extends NetArchitectureBase {
  kind: DefenseKind;
  description: string;    // weapons, effect, the DV and time to counter it
  trigger?: string;
  data: string;           // MOVE, HP, Combat Number, Perception DV, range
}

/** #585: the price of one floor in an Architecture of that many (Core PDF p.218, p.373). */
export interface NetPriceFloorsRow extends NetArchitectureBase {
  kind: 'price-floors';
  min_floors: number;
  max_floors: number;
  portable: boolean;
  cost: number;               // per floor
  max_control_nodes?: number; // absent when the book prints none
}

/** #585: what a Password, File or Control Node costs by its DV, and a Defense by the DV to counter it (p.218-219, p.373-374). */
export interface NetPriceRow extends NetArchitectureBase { kind: 'price-feature' | 'price-defense'; dv: number; cost: number }

/**
 * #573: the tables that build a NET Architecture (Core Rulebook PDF p.211-212), extracted at import from the player's
 * PDF, each table whole or not at all; #582: the Defenses a Control Node can run, row by row; #585: the price tables. Mirrors
 * NET_ARCHITECTURE_SCHEMA in GameDataExtractor.ts. Not purchasable.
 */
export type NetArchitectureRow = NetDifficultyRow | NetLobbyRow | NetBodyRow | NetDefenseRow | NetPriceFloorsRow | NetPriceRow;
export const NET_ARCHITECTURE_KINDS = ['difficulty', 'lobby', 'body', ...DEFENSE_KINDS, 'price-floors', 'price-feature', 'price-defense'] as const satisfies readonly NetArchitectureRow['kind'][];

/** Mirrors VEHICLES_SCHEMA in src/main/services/GameDataExtractor.ts. */
export interface Vehicle {
  name: string;
  category?: string;          // e.g., 'Ground Vehicle', 'AV', 'Motorcycle'
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  seats?: number;             // with per_room: seats per room
  // #476 (Core PDF p.191-192): printed table numbers only; caps invented (VEHICLE_LIMITS, catalogGuards.ts)
  sdp?: number;
  combat_move?: number;
  narrative_mph?: number;
  narrative_kph?: number;
  per_room?: true;            // seats and cost are per room
  min_rooms?: number;         // #587: the smallest number of rooms, with per_room
  description?: string;
  notes?: string;
  source?: string;            // Expansion slug; undefined for Core Rulebook items
}

/** The one list of catalog category keys (hyphenated, matching admin SYNC_GAMEDATA_CATEGORIES). */
export const CATALOG_CATEGORIES = [
  'weapons',
  'armor',
  'cyberware',
  'gear',
  'fashion',
  'programs',
  'vehicles',
  'skills',
  'critical-injuries',
  'ammunition',
  'weapon-attachments',
  // #260: appended last (extraction order and order-based test mocks keep the first 11 positions); not purchasable
  'lifepath',
  // #468: appended after lifepath; the rulebook's situational roll-modifier table (Core PDF p.131); not purchasable
  'situational-modifiers',
  // #484: role templates of the guided creation methods (Core PDF p.74-78); not purchasable
  'role-templates',
  // #573: difficulty, Lobby and Body tables of NET Architectures (Core PDF p.211-212); not purchasable
  'net-architecture',
  // #495: DV and time of an Item Repair per Price Category (Core PDF p.141); not purchasable
  'item-repair',
  // #556: therapy, install surgery, bodysculpting and mental trauma (Core PDF p.227-232); not purchasable
  'medical-services',
  // #519: DV of a ranged attack by weapon type and range (Core PDF p.173-174); not purchasable
  'range-table',
  // #527: what the Martial Arts Special Moves need and do (Core PDF p.179-181); not purchasable
  'special-moves',
  // #616: Lifestyles, housing and what a new character starts with (Core PDF p.106, p.378-379); not purchasable
  'economy',
  // #537: fire, vacuum, electrocution, radiation, exposure, falling, poisons and drugs (Core PDF p.181-182); not purchasable
  'hazards',
  // #634: the stock opponents, ready to be put into a fight (Core PDF p.413-417); not purchasable
  'npc-stat-blocks',
  // #637: who is met on the street by time of day (Core PDF p.418-426); not purchasable
  'encounters',
  // #502: Team Members, Backup and the Operator ranks (Core PDF p.156-162); not purchasable
  'role-abilities',
] as const;

export type CatalogCategory = typeof CATALOG_CATEGORIES[number];

/** Price Categories, lowest first: the values of a catalog row's `availability`. */
export const PRICE_CATEGORIES = ['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'] as const;
export type PriceCategory = typeof PRICE_CATEGORIES[number];

/** #495: what repairing an item of a Price Category takes (Core Rulebook PDF p.141); with `per_eb`, `hours` for every started `per_eb` of its price. */
export interface ItemRepairRow {
  name: string;
  category: PriceCategory;
  dv: number;
  hours: number;
  per_eb?: number;
  source?: string;
}

/** #588: how badly a vehicle is damaged. */
export const VEHICLE_DAMAGE = ['minor', 'major', 'destroyed'] as const;
export type VehicleDamage = typeof VEHICLE_DAMAGE[number];
/** #588: what repairing a vehicle takes (Core Rulebook PDF p.141); also a row of `item-repair`. */
export interface VehicleRepairRow {
  name: string;
  damage: VehicleDamage;
  dv: number;
  hours: number;
  source?: string;
}

/** #556: the medical procedures the book prints as tables (Core Rulebook PDF p.227-232), by `kind`. */
export const MEDICAL_SERVICE_KINDS = ['therapy', 'install', 'bodysculpt', 'trauma', 'team', 'team-call'] as const;
export type MedicalServiceKind = typeof MEDICAL_SERVICE_KINDS[number];
export const THERAPY_KINDS = ['addiction', 'standard', 'extreme'] as const;
export type TherapyKind = typeof THERAPY_KINDS[number];
export const INSTALL_VENUES = ['mall', 'clinic', 'hospital'] as const;
export type InstallVenue = typeof INSTALL_VENUES[number];
export const SCULPT_TYPES = ['standard', 'exotic'] as const;
export type SculptType = typeof SCULPT_TYPES[number];

/** `dice` (`<n>d6`): the Humanity it gives back; none for an addiction. `materials`: what a Medtech pays for them. */
export interface TherapyServiceRow { name: string; kind: 'therapy'; therapy: TherapyKind; cost: number; dv: number; materials: number; dice?: string; source?: string }
export interface InstallServiceRow { name: string; kind: 'install'; venue: InstallVenue; cost: number; dv: number; source?: string }
export interface SculptServiceRow { name: string; kind: 'bodysculpt'; sculpt: SculptType; venue: InstallVenue; cost: number; dv: number; materials: number; humanity_loss?: string; source?: string }
export interface TraumaServiceRow { name: string; kind: 'trauma'; description: string; humanity_loss: string; source?: string }
/** #542: who comes when Trauma Team is called (Core Rulebook PDF p.225). `carries` and `skills` as printed; one SP for head and body. */
export interface TraumaTeamRow { name: string; kind: 'team'; count: number; combat_number: number; sp: number; hp: number; move: number; body: number; medtech?: true; carries: string[]; skills: string[]; source?: string }
/** The die that says in how many Rounds they come. */
export interface TraumaCallRow { name: string; kind: 'team-call'; sides: number; source?: string }
/** #519: the two range tables (Core Rulebook PDF p.173-174). */
export const RANGE_MODES = ['single', 'autofire'] as const;
export type RangeMode = typeof RANGE_MODES[number];
/** Both ends included, in m/yds; `dv: null`: the weapon does not reach that far. */
export interface RangeBand { from: number; to: number; dv: number | null }
/** #527: the numbers and injuries of a Martial Arts Special Move (Core Rulebook PDF p.179-181); `moved` and `reach` in m/yds. */
export interface SpecialMoveRow {
  name: string;
  move: SpecialMoveId;
  form: string;
  dv?: number;
  requires?: { stat: 'WILL' | 'MOVE'; min: number };
  injury?: string;
  head_injury?: string;
  ablate?: number;
  moved?: number;
  reach?: number;
  source?: string;
}
export interface RangeTableRow { name: string; mode: RangeMode; weapon: string; bands: RangeBand[]; source?: string }

/** #616: the economy tables (Core Rulebook PDF p.106, p.378-379), by `kind`. */
export const ECONOMY_KINDS = ['lifestyle', 'housing', 'start', 'corporate-home', 'operator', 'market-type', 'market-stock', 'job-pay', 'hustle', 'service', 'weapon-quality', 'motorpool', 'vehicle-upgrade'] as const;
export type EconomyKind = typeof ECONOMY_KINDS[number];
/** `cost` per month. */
export interface LifestyleRow { name: string; kind: 'lifestyle'; description: string; cost: number; source?: string }
/** `rent` per month and `price` to buy: null = not offered; no `price` = printed, but not readable. `corporate`: a Corporation gives it. */
export interface HousingRow { name: string; kind: 'housing'; rent: number | null; price?: number | null; corporate?: true; source?: string }
/** The home and Lifestyle of a new character, by the names of their rows. */
export interface StartingLivingRow { name: string; kind: 'start'; who: 'exec' | 'everyone'; housing: string; lifestyle: string; source?: string }
/** #617: the homes a Corporation gives an Exec from this Teamwork rank on (PDF p.154), by the names of their rows; several = the Exec picks one. */
export interface CorporateHomeRow { name: string; kind: 'corporate-home'; rank: number; homes: string[]; source?: string }
/**
 * #619: what the Operator ranks `from`-`to` give a Fixer (PDF p.161-162). `reach`: the highest price category they source piece by
 * piece; `night_market`: they can set one up; `haggle_percent`: how far a won Haggle moves the price of a purchase or sale.
 */
export interface OperatorRow { name: string; kind: 'operator'; from: number; to: number; reach?: PriceCategory; night_market?: true; haggle_percent?: number; source?: string }
/** #620: a kind of goods a Night Market can have, by the d6 (PDF p.339). */
export interface MarketTypeRow { name: string; kind: 'market-type'; roll: number; description: string; source?: string }
export interface MarketStockEntry { from: number; to: number; text: string }
/** What a shelf of these goods can have, by the d100; `text` as printed, read at use time (`src/shared/rules/nightMarket.ts`). */
export interface MarketStockRow { name: string; kind: 'market-stock'; goods: string; entries: MarketStockEntry[]; source?: string }
/** #622: how dangerous a job is, and what it pays each person for it (PDF p.382). */
export const DANGER_TIERS = ['easy', 'typical', 'dangerous'] as const;
export type DangerTier = typeof DANGER_TIERS[number];
export interface JobPayRow { name: string; kind: 'job-pay'; danger: DangerTier; description: string; pay: number; source?: string }
export interface HustleResult { text: string; pay: number[] }
/** #622: what a week of hustling brings a Role (PDF p.383-386): `results` by the d6, each with its pay per band of the Role Ability rank. */
export interface HustleRow { name: string; kind: 'hustle'; role: CyberpunkRole; bands: { from: number; to: number }[]; results: HustleResult[]; source?: string }
export const SERVICE_UNITS = ['hour', 'night', 'month', 'job'] as const;
/**
 * #623: a price of the services list (PDF p.377). `per`: what the price is for; `treatment_dv`: a hospital treatment up to this DV
 * (the last one: or higher); `bed`: a night in a hospital bed (p.226).
 */
export interface ServiceRow { name: string; kind: 'service'; cost: number; per?: typeof SERVICE_UNITS[number]; treatment_dv?: number; bed?: true; source?: string }
/** #607: what a weapon of this standard price costs in Poor and in Excellent quality (PDF p.343). */
export interface WeaponQualityRow { name: string; kind: 'weapon-quality'; cost: number; poor: number; excellent: number; source?: string }
/** #592: the vehicles a Nomad's Family lends from Moto rank `from` on (PDF p.163), by their printed names. */
export interface MotorpoolRow { name: string; kind: 'motorpool'; from: number; to: number; vehicles: string[]; source?: string }
/** #592: what an upgrade can say a vehicle is: where it moves, or one of the named craft. */
export const UPGRADE_CLASSES = ['all', 'land', 'sea', 'air', 'bike', 'jetski', 'gyrocopter', 'groundcar', 'av4', 'aerozep', 'cabin_cruiser', 'yacht'] as const;
export type UpgradeClass = typeof UPGRADE_CLASSES[number];
/** `on`: only on the vehicles with these names. */
export interface UpgradeRequirement { upgrade: string; on?: string[] }
/** Absent on a row: once per vehicle. `max`: that often; `except`: once on these; `only`: several on these alone, `with` another upgrade on it. */
export interface UpgradeRepeat { max?: number; except?: UpgradeClass[]; only?: { class: UpgradeClass; with?: string }[] }
/** #592: a vehicle upgrade (PDF p.164-166). `rank`: the Moto rank a Nomad needs; `cost`: on the open market. */
export interface VehicleUpgradeRow {
  name: string; kind: 'vehicle-upgrade'; rank: number; fits: UpgradeClass[]; except?: UpgradeClass[]; requires?: UpgradeRequirement; repeat?: UpgradeRepeat;
  cost: number; availability: PriceCategory; description: string; source?: string;
}
export type EconomyRow = LifestyleRow | HousingRow | StartingLivingRow | CorporateHomeRow | OperatorRow | MarketTypeRow | MarketStockRow | JobPayRow | HustleRow | ServiceRow | WeaponQualityRow | MotorpoolRow | VehicleUpgradeRow;

/** #537: other ways to get hurt (Core Rulebook PDF p.181-182), by `kind`; `dice` is `<n>d<sides>`, distances in m/yds. */
export const HAZARD_KINDS = ['fire', 'vacuum', 'electrocution', 'radiation', 'exposure', 'fall', 'poison', 'drug', 'ram'] as const;
export type HazardKind = typeof HAZARD_KINDS[number];
export const HAZARD_INTENSITIES = ['mild', 'strong', 'deadly'] as const;
export type HazardIntensity = typeof HAZARD_INTENSITIES[number];
export const RADIATION_ZONES = ['hot', 'extreme'] as const;
export type RadiationZone = typeof RADIATION_ZONES[number];
/** `damage`: HP at the end of each Turn. */
export interface FireHazardRow { name: string; kind: 'fire'; intensity: HazardIntensity; damage: number; source?: string }
/** `vacuum`: what a Turn without air in space takes from INT, REF and DEX; `electrocution`: each hit; `exposure`: each day. */
export interface DiceHazardRow { name: string; kind: 'vacuum' | 'electrocution' | 'exposure'; dice: string; source?: string }
/** `as`: the fire this zone counts as. */
export interface RadiationHazardRow { name: string; kind: 'radiation'; zone: RadiationZone; as: HazardIntensity; source?: string }
/** From `from` on, `dice` for every `per`; two Cyberlegs help up to `cyberleg_limit`. */
export interface FallHazardRow { name: string; kind: 'fall'; edge_dv: number; from: number; per: number; dice: string; landing_dv: number; cyberleg_limit: number; source?: string }
export interface PoisonHazardRow { name: string; kind: 'poison'; intensity: HazardIntensity; dv: number; dice: string; source?: string }
export interface DrugHazardRow { name: string; kind: 'drug'; intensity: HazardIntensity; dv: number; effect: string; source?: string }
/** #634: how dangerous the book calls a stock opponent. */
export const NPC_TIERS = ['mook', 'lieutenant', 'mini_boss', 'boss'] as const;
export type NpcTier = typeof NPC_TIERS[number];
export const NPC_BLOCK_STATS = ['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'MOVE', 'BODY', 'EMP'] as const;

/** #634: a stock opponent as printed (Core Rulebook PDF p.413-417). `stats` are before the armor penalty; nobody of them has LUCK. */
export interface NpcStatBlockRow {
  name: string;
  tier?: NpcTier;
  stats: Record<typeof NPC_BLOCK_STATS[number], number>;
  /** Negative; only where the book prints what armor leaves of REF, DEX and MOVE. */
  armor_penalty?: number;
  /** STAT + Skill + everything they own, not the Skill's level: the level is worked out when it is needed (`combat/statBlocks.ts`). */
  skill_bases: { name: string; base: number }[];
  hp: number;
  armor: { name: string; head: number; body: number };
  weapons: { name: string; damage: string }[];
  shield_hp?: number;
  gear?: string;
  programs?: string[];
  /** Only with a printed Role Ability. */
  role?: CyberpunkRole;
  role_ability_rank?: number;
  source?: string;
}

export const ENCOUNTER_TABLES = ['daytime', 'evening', 'midnight'] as const;
export type EncounterTable = typeof ENCOUNTER_TABLES[number];

/** #637: people of an entry, exactly one of `block` (the name as printed, see `encounterTarget`) and `reroll` (they are somebody else on the table). */
export interface EncounterGroup {
  block?: string;
  reroll?: true;
  /** What the entry calls them. */
  name?: string;
  changes?: Exclude<BlockChange, { kind: 'block' }>[];
  /** Absent: the entry does not say how many, the GM does. */
  size?: GroupSize;
  /** They only turn up with the outcome that begins at this number. */
  on?: number;
}
export interface EncounterOutcome { from: number; to: number; text: string }

/** #637: an entry of a street encounter table (Core Rulebook PDF p.418-426), rolled for with a percentile die. */
export interface EncounterRow {
  /** Unique, made by the app: titles repeat. */
  name: string;
  table: EncounterTable;
  from: number;
  to: number;
  title: string;
  /** The whole entry as printed. */
  text: string;
  /** Two sides that fight each other: everybody in `groups` is there once for each. Never together with `each_side`. */
  sides?: 2;
  groups?: EncounterGroup[];
  /** 1d10. `each_side`: rolled once for each of two sides, and each roll says who that side is. */
  follow_up?: { each_side?: true; outcomes: EncounterOutcome[] };
  source?: string;
}

/** #502: the STATs a Team Member has (Core Rulebook PDF p.156-158): no LUCK. */
export const TEAM_MEMBER_STATS = ['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'MOVE', 'BODY', 'EMP'] as const;
export type TeamMemberStat = typeof TEAM_MEMBER_STATS[number];
export const ROLE_ABILITY_KINDS = ['team-member', 'backup', 'operator'] as const;
/** #502: a class of Team Members of an Exec. `stats[n]`: with n + 1 on the 1d6. Skill names without "(x2)". */
export interface TeamMemberRow {
  name: string; kind: 'team-member'; job: string; cover?: string;
  stats: Record<TeamMemberStat, number>[]; skills: { name: string; level: number }[]; cyberware: string[]; gear: string[];
  role?: CyberpunkRole; role_ability_rank?: number; source?: string;
}
/** #502: who answers a Lawman's call at the ranks `from`-`to` (PDF p.159-160). `text`: as printed; `skills`: what the Combat Number also stands for. */
export interface BackupRow {
  name: string; kind: 'backup'; from: number; to: number; count: number; combat_number: number;
  sp: number; hp: number; move: number; body: number; text: string; skills?: string[]; source?: string;
}
/** #502: what a won haggle gives. `extra_item`: one more for free when buying `per`; `half_later`: half the price after `months`. */
export type OperatorDeal =
  | { type: 'percent'; percent: number }
  | { type: 'extra_item'; per: number }
  | { type: 'job_pay'; percent: number; dangerous?: true }
  | { type: 'half_later'; categories: PriceCategory[]; months: number };
/** #502: the Operator ranks of a Fixer (PDF p.161-162); Reach and Night Market are the `operator` rows of `economy`. `grease_gain`: newly gained at this band. */
export interface OperatorRankRow {
  name: string; kind: 'operator'; from: number; to: number; contacts: string; haggle: string; deal: OperatorDeal; grease: string;
  grease_gain?: { cultures: number; language_level: number }; source?: string;
}
/** #504: the DV of Charismatic Impact by the size of the audience (PDF p.145). `up_to`: how many people a small group has at most. */
export const AUDIENCES = ['single', 'small', 'huge'] as const;
export type Audience = typeof AUDIENCES[number];
export interface ImpactRow { name: string; kind: 'impact'; audience: Audience; dv: number; up_to?: number; source?: string }
/** #505: one ability of a Solo's Combat Awareness (PDF p.147): each step costs `cost` points of the rank and is worth 1; `max`: how many steps there are. */
export const AWARENESS_ABILITIES = ['deflection', 'fumble', 'initiative', 'precision', 'weakness', 'detection'] as const;
export type AwarenessAbility = typeof AWARENESS_ABILITIES[number];
export interface AwarenessRow { name: string; kind: 'awareness'; ability: AwarenessAbility; cost: number; max?: number; source?: string }
export type RoleAbilityRow = TeamMemberRow | BackupRow | OperatorRankRow | ImpactRow | AwarenessRow;

/** #591: `dodge_dv`: of somebody on foot; `injury`: the name of the Critical Injury everybody in the crash suffers. */
export interface RamHazardRow { name: string; kind: 'ram'; dice: string; dodge_dv: number; injury: string; source?: string }
export type HazardRow = RamHazardRow | FireHazardRow | DiceHazardRow | RadiationHazardRow | FallHazardRow | PoisonHazardRow | DrugHazardRow;

export type MedicalServiceRow = TherapyServiceRow | InstallServiceRow | SculptServiceRow | TraumaServiceRow | TraumaTeamRow | TraumaCallRow;

export interface CatalogItemMap {
  weapons: Weapon;
  armor: Armor;
  cyberware: Cyberware;
  gear: Gear;
  fashion: Fashion;
  programs: NetrunnerProgram;
  vehicles: Vehicle;
  skills: Skill;
  'critical-injuries': CriticalInjuryRecord;
  ammunition: Ammunition;
  'weapon-attachments': WeaponAttachment;
  lifepath: LifepathEntry;
  'situational-modifiers': SituationalModifier;
  'role-templates': RoleTemplate;
  'net-architecture': NetArchitectureRow;
  'item-repair': ItemRepairRow | VehicleRepairRow;
  'medical-services': MedicalServiceRow;
  'range-table': RangeTableRow;
  'special-moves': SpecialMoveRow;
  economy: EconomyRow;
  hazards: HazardRow;
  'npc-stat-blocks': NpcStatBlockRow;
  encounters: EncounterRow;
  'role-abilities': RoleAbilityRow;
}

/** Fixed 400 text for an unknown catalog category (lists every CATALOG_CATEGORIES key). */
export const CATEGORY_ERROR = `category must be one of: ${CATALOG_CATEGORIES.join(', ')}`;

/** Slug of the Core Rulebook expansion file (`<expansionsDir>/cyberpunk-red.json`). */
export const CORE_SLUG = 'cyberpunk-red';

/**
 * Categories where a later source must never shadow an earlier (core/base) record with the same precedenceKey.
 * programs (#261 S1a): a supplement can never shadow a core program or Black ICE by name.
 */
export const PRECEDENCE_CATEGORIES = ['critical-injuries', 'skills', 'lifepath', 'programs', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities'] as const satisfies readonly CatalogCategory[];

/** Categories with tables that come from one source, and from one reading, as a whole (#260 A7, #637, #502). */
export const WHOLE_TABLE_CATEGORIES: ReadonlySet<CatalogCategory> = new Set<CatalogCategory>(['lifepath', 'encounters', 'role-abilities']);

/** The table of such a category a row belongs to; undefined for a row that stands for itself (a class of Team Members). */
export function tableOf(category: CatalogCategory, row: unknown): string | undefined {
  if (!WHOLE_TABLE_CATEGORIES.has(category) || typeof row !== 'object' || row === null) return undefined;
  const { table, kind } = row as Record<string, unknown>;
  if (category === 'role-abilities') return kind === 'backup' || kind === 'operator' || kind === 'impact' || kind === 'awareness' ? kind : undefined;
  return typeof table === 'string' ? table : undefined;
}

/**
 * Name key that folds trademark signs, Unicode compatibility forms, whitespace and case (#282, #261):
 * "Kevlar ®" and "Kevlar®" collide. The signs are removed BEFORE NFKC, which would otherwise turn "™" into the
 * letters "TM". Used only as a Map/Set key, never as an object key.
 * The input is capped before NFKC (which can expand one code unit up to 18x): every schema rejects names over 200
 * characters, so the cap only bounds the work on hostile table cells (#261 security run-2). Neither cut splits a
 * surrogate pair: some ids of the search index are made from this key (#889).
 */
export const DEDUP_NAME_KEY_MAX_INPUT = 512;
export function dedupNameKey(name: string): string {
  const key = cutText(name, DEDUP_NAME_KEY_MAX_INPUT)
    .replace(/[®™©℠]/g, '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return cutText(key, DEDUP_NAME_KEY_MAX_INPUT);
}

/**
 * Programs precedence/dedup name key (#257): dedupNameKey without whitespace, so the Core table's "DNALock" (printed run
 * together) and "DNA Lock" are one program for the extractor, dedupByPrecedence, the S1b core-name rule and overlay
 * collision checks alike. Map/Set key only.
 */
export function programNameKey(name: string): string {
  return dedupNameKey(name).replace(/\s+/g, '');
}

const MEANING_STOPWORDS: ReadonlySet<string> = new Set(['and', 'or', 'other', 'another', 'the', 'a', 'an']);

/**
 * Name key for "the same item by meaning" inside one category (#357): dedupNameKey, then `&` reads as `and`, every
 * non letter/digit character separates words, the stopwords above are dropped, one trailing `s` is stripped from words
 * of 3+ characters (not `ss`), and the words are sorted. So "Rope (60m/yd)" = "Rope (60m/yds)", "Tent & Camping
 * Equipment" = "Tent and Camping Equipment", "Poor Quality Cyberdeck" = "Cyberdeck (Poor Quality)". A name made only of
 * stopwords/punctuation falls back to dedupNameKey. Input is bounded by dedupNameKey; Map/Set key only.
 */
export function meaningNameKey(name: string): string {
  const base = dedupNameKey(name);
  const tokens = base.replace(/&/g, ' and ').split(/[^\p{L}\p{N}]+/u)
    .filter(t => t !== '' && !MEANING_STOPWORDS.has(t))
    .map(t => (t.length >= 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t));
  return tokens.length > 0 ? tokens.sort().join(' ') : base;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isKeyPart(v: unknown): v is string | number {
  return typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
}

/** Critical-injury correction keys: `location:name` when the prefix before the first ':' is body|head. */
export function parseInjuryKey(itemName: string): { location?: 'body' | 'head'; name: string } {
  const idx = itemName.indexOf(':');
  if (idx !== -1) {
    const prefix = itemName.slice(0, idx);
    if (prefix === 'body' || prefix === 'head') return { location: prefix, name: itemName.slice(idx + 1) };
  }
  return { name: itemName };
}

/**
 * Correction/audit key of a catalog item: `location:name` for critical injuries, `table:roll_min` for lifepath
 * (rows have no name), else `name`.
 * undefined unless every key part is a string or finite number (objects are never stringified).
 */
export function catalogItemKey(category: CatalogCategory, item: unknown): string | undefined {
  if (!isPlainRecord(item)) return undefined;
  if (category === 'lifepath') {
    return typeof item.table === 'string' && isKeyPart(item.roll_min) ? `${item.table}:${item.roll_min}` : undefined;
  }
  if (typeof item.name !== 'string') return undefined;
  if (category !== 'critical-injuries') return item.name;
  return typeof item.location === 'string' ? `${item.location}:${item.name}` : undefined;
}

/**
 * Precedence key: `location|roll` for critical injuries, lowercase name for skills, `table|roll_min` for lifepath,
 * programNameKey(name) for programs, dedupNameKey(name) for situational modifiers (#468), `role|kind` for role templates (#484), `kind|rating|roll` for NET Architecture tables (#573), `defense|<name>` for its Defenses (#582), `kind|<first floor count or DV>` for its prices (#585), the Price Category for item repairs (#495), undefined for other categories.
 * undefined unless every key part is a string or finite number (objects are never stringified).
 */
export function precedenceKey(category: CatalogCategory, item: unknown): string | undefined {
  if (!isPlainRecord(item)) return undefined;
  if (category === 'critical-injuries') {
    return typeof item.location === 'string' && isKeyPart(item.roll) ? `${item.location}|${item.roll}` : undefined;
  }
  if (category === 'skills') return typeof item.name === 'string' ? item.name.toLowerCase() : undefined;
  if (category === 'programs') return typeof item.name === 'string' ? programNameKey(item.name) : undefined;
  if (category === 'situational-modifiers') return typeof item.name === 'string' ? dedupNameKey(item.name) : undefined;
  if (category === 'net-architecture') {
    const part = (v: unknown): string => (typeof v === 'string' || isKeyPart(v) ? String(v) : '');
    if ((DEFENSE_KINDS as readonly unknown[]).includes(item.kind)) return typeof item.name === 'string' ? `defense|${meaningNameKey(item.name)}` : undefined;
    if (typeof item.kind === 'string' && item.kind.startsWith('price-')) return `${item.kind}|${part(item.min_floors ?? item.dv)}`;
    return typeof item.kind === 'string' ? `${item.kind}|${part(item.rating)}|${part(item.roll)}` : undefined;
  }
  if (category === 'item-repair') return typeof item.damage === 'string' ? `vehicle|${item.damage}` : typeof item.category === 'string' ? item.category : undefined;
  if (category === 'economy' && item.kind === 'vehicle-upgrade') return typeof item.name === 'string' ? `vehicle-upgrade|${meaningNameKey(item.name)}` : undefined; // #592: many of one rank
  if (category === 'economy') return typeof item.kind === 'string' && typeof item.name === 'string' ? `${item.kind}|${typeof item.who === 'string' ? item.who : typeof item.rank === 'number' ? item.rank : typeof item.from === 'number' ? item.from : meaningNameKey(item.name)}` : undefined;
  if (category === 'hazards') return typeof item.kind === 'string' ? `${item.kind}|${typeof item.intensity === 'string' ? item.intensity : typeof item.zone === 'string' ? item.zone : ''}` : undefined;
  if (category === 'role-abilities') {
    if (item.kind === 'team-member') return typeof item.name === 'string' ? `team-member|${meaningNameKey(item.name)}` : undefined;
    if (item.kind === 'impact') return typeof item.audience === 'string' ? `impact|${item.audience}` : undefined;
    if (item.kind === 'awareness') return typeof item.ability === 'string' ? `awareness|${item.ability}` : undefined;
    return typeof item.kind === 'string' && isKeyPart(item.from) ? `${item.kind}|${item.from}` : undefined;
  }
  if (category === 'encounters') return typeof item.table === 'string' && isKeyPart(item.from) ? `${item.table}|${item.from}` : undefined;
  if (category === 'npc-stat-blocks') return typeof item.name === 'string' ? dedupNameKey(item.name) : undefined;
  if (category === 'special-moves') return typeof item.move === 'string' ? item.move : undefined;
  if (category === 'range-table') return typeof item.mode === 'string' && typeof item.weapon === 'string' ? `${item.mode}|${meaningNameKey(item.weapon)}` : undefined;
  if (category === 'medical-services') return typeof item.kind === 'string' && typeof item.name === 'string' ? `${item.kind}|${typeof item.therapy === 'string' ? item.therapy : meaningNameKey(item.name)}` : undefined;
  if (category === 'role-templates') {
    return typeof item.role === 'string' && typeof item.kind === 'string' ? `${item.role}|${item.kind}` : undefined;
  }
  if (category === 'lifepath') {
    return typeof item.table === 'string' && isKeyPart(item.roll_min) ? `${item.table}|${item.roll_min}` : undefined;
  }
  return undefined;
}

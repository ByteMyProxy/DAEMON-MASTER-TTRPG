export interface Weapon {
  name: string;
  type: 'melee' | 'ranged' | 'exotic';
  damage: string;       // e.g., "3d6"
  rof: number;          // Rate of fire
  magazine?: number;    // Ammo capacity (undefined for melee)
  cost: number;
  skill?: string;       // Governing skill name (optional: extractor/table fallback may omit it)
  concealable?: boolean;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  quality?: 'poor' | 'average' | 'excellent'; // Weapon quality tier (default: 'average')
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
  eligible_weapons: string[];                 // e.g., ['shoulder_arms'], ['all_ranged'], ['all_ranged_except_bows_crossbows']
  prevents_concealment: boolean;              // true if attachment prevents weapon from being concealed
  effect: string;
  special_requirements?: string;              // e.g., "Requires Interface Plugs + Neural Link"
  restrictions?: string;                      // e.g., "Only one clip attachment per weapon"
  does_not_stack_with?: string[];            // e.g., ["TeleOptics Cyberware"]
  description?: string;
}

export interface Ammunition {
  name: string;
  cost: number;
  cost_unit: 'per_10_units' | 'per_unit';    // Basic/special types vs grenades/rockets
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  compatible_ammo_types: ('bullet' | 'slug' | 'shell' | 'arrow' | 'grenade' | 'rocket')[];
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
  penalty: number;      // REF/DEX penalty (0 for light armor)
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

export interface CriticalInjury {
  name: string;
  effect: string;
  death_save_penalty: number;
  treatment_dv: number;
}

export interface CriticalInjuryTable {
  body: Record<string, CriticalInjury>;   // keyed by d6 roll (1-6)
  head: Record<string, CriticalInjury>;   // keyed by d6 roll (1-6)
}

/** Flat critical-injury record (one per location + d6 roll). Replaces the legacy {body,head} table shape. */
export interface CriticalInjuryRecord {
  name: string;
  location: 'body' | 'head';
  roll: number;               // d6 result, integer 1-6
  effect: string;
  death_save_penalty: number;
  treatment_dv: number;
  source?: string;            // Expansion slug; undefined for Core Rulebook items
}

export interface Skill {
  name: string;
  stat: string;         // Governing stat (e.g., 'REF', 'INT')
  category: 'awareness' | 'body' | 'control' | 'education' | 'fighting' | 'performance' | 'ranged_weapon' | 'social' | 'technique';
  description: string;
  cost_multiplier?: number; // x2 skills cost double IP to improve (default: 1)
}

export interface Gear {
  name: string;
  category: string;           // Electronics, Medical, Tools, Survival, Netrunning, Entertainment
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  description?: string;
  special_requirements?: string;  // e.g., "Requires Interface Plugs", "Medtech only"
  skill_bonus?: {                 // e.g., Agent: +2 Library Search
    skills: string[];
    bonus: number;
    notes?: string;               // e.g., "Does not stack with itself"
  };
  quality?: 'poor' | 'standard' | 'excellent';  // For Cyberdecks
  notes?: string;
  source?: string;  // Expansion slug (e.g., "black-chrome"); undefined for Core Rulebook items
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
  notes?: string;            // Special notes (restrictions, once per Netrun, etc.)
  source?: string;           // Expansion slug (e.g., "black-chrome"); undefined for Core Rulebook items
}

export interface Fashion {
  name: string;              // "Bag Lady Chic Hat"
  category: string;          // Slot: "Hats" (primary filter - like cyberware body location)
  style: string;             // Style: "Bag Lady Chic" (secondary filter)
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  style_descriptors?: string[];  // e.g., ["Homeless", "Ragged"]
  description?: string;
  source?: string;  // Expansion slug (e.g., "black-chrome"); undefined for Core Rulebook items
}

export interface LifepathTable {
  category: string;
  entries: { roll: string; result: string; description?: string }[];
}

export type LifepathData = Record<string, LifepathTable>;

/** Mirrors VEHICLES_SCHEMA in src/main/services/GameDataExtractor.ts. */
export interface Vehicle {
  name: string;
  category?: string;          // e.g., 'Ground Vehicle', 'AV', 'Motorcycle'
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  seats?: number;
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
] as const;

export type CatalogCategory = typeof CATALOG_CATEGORIES[number];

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
}

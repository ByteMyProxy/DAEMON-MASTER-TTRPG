export interface Weapon {
  name: string;
  type: 'melee' | 'ranged' | 'exotic';
  damage: string;       // e.g., "3d6"
  rof: number;          // Rate of fire
  magazine?: number;    // Ammo capacity (undefined for melee)
  cost: number;
  skill: string;        // Governing skill name
  concealable: boolean;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  notes?: string;
  description?: string;
  flavorText?: string;
}

export interface Armor {
  name: string;
  sp: number;           // Stopping Power
  penalty: number;      // REF/DEX penalty (0 for light armor)
  covers: ('head' | 'body')[];
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  notes?: string;
  description?: string;
  flavorText?: string;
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
  description: string;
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

export interface Skill {
  name: string;
  stat: string;         // Governing stat (e.g., 'REF', 'INT')
  category: 'awareness' | 'body' | 'control' | 'education' | 'fighting' | 'performance' | 'ranged_weapon' | 'social' | 'technique';
  description: string;
  cost_multiplier?: number; // x2 skills cost double IP to improve (default: 1)
}

export interface Gear {
  name: string;
  category: string;
  cost: number;
  description?: string;
}

export interface Fashion {
  name: string;
  category: string;
  cost: number;
  description?: string;
}

export interface LifepathTable {
  category: string;
  entries: { roll: string; result: string; description?: string }[];
}

export type LifepathData = Record<string, LifepathTable>;

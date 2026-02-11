export interface Weapon {
  name: string;
  type: 'melee' | 'ranged' | 'exotic';
  damage: string;       // e.g., "3d6"
  rof: number;          // Rate of fire
  magazine?: number;    // Ammo capacity (undefined for melee)
  cost: number;
  skill: string;        // Governing skill name
  concealability: 'pocket' | 'jacket' | 'long_coat' | 'cannot';
  availability: 'common' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  notes?: string;
}

export interface Armor {
  name: string;
  sp: number;           // Stopping Power
  penalty: number;      // REF/DEX penalty (0 for light armor)
  covers: ('head' | 'body')[];
  cost: number;
  availability: 'common' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  notes?: string;
}

export interface Cyberware {
  name: string;
  type: 'neuralware' | 'cyberoptics' | 'cyberaudio' | 'internal' | 'external' | 'fashionware' | 'borgware';
  humanity_loss: string;  // e.g., "2d6" or "2"
  cost: number;
  description: string;
  slots?: number;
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
}

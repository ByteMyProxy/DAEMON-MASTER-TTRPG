import type { CampaignTone } from './campaign.js';

export type CyberpunkRole = 'Solo' | 'Netrunner' | 'Tech' | 'Medtech' | 'Media' | 'Exec' | 'Lawman' | 'Fixer' | 'Nomad' | 'Rockerboy';

/** Per-role ability metadata. Add new roles here to extend role ability support. */
export const ROLE_ABILITIES: Record<CyberpunkRole, { name: string; stat: string }> = {
  Solo:      { name: 'Combat Sense',       stat: 'REF'  },
  Netrunner: { name: 'Interface',          stat: 'INT'  },
  Tech:      { name: 'Maker',              stat: 'TECH' },
  Medtech:   { name: 'Medicine',           stat: 'TECH' },
  Media:     { name: 'Credibility',        stat: 'COOL' },
  Exec:      { name: 'Teamwork',           stat: 'COOL' },
  Lawman:    { name: 'Backup',             stat: 'COOL' },
  Fixer:     { name: 'Operator',           stat: 'COOL' },
  Nomad:     { name: 'Moto',              stat: 'TECH' },
  Rockerboy: { name: 'Charismatic Impact', stat: 'COOL' },
};

export type CharacterOrigin = 'template' | 'exported';

export interface CharacterStats {
  INT?: number;
  REF?: number;
  DEX?: number;
  TECH?: number;
  COOL?: number;
  WILL?: number;
  LUCK?: number;
  MOVE?: number;
  BODY?: number;
  EMP?: number;
}

export interface CharacterWeapon {
  name: string;
  type: 'melee' | 'ranged' | 'exotic';
  damage: string;
  ammo?: number;
  equipped: boolean;
  quality?: 'poor' | 'standard' | 'excellent';
}

export interface CharacterCyberware {
  name: string;
  type: string;
  humanity_cost: number;
  active: boolean;
  location?: 'left' | 'right';   // For paired foundations (Cybereye, Cyberarm, Cyberleg)
  installed_in?: string;          // Parent foundation + side (e.g., "Neural Link", "Cybereye:left", "Cyberarm:right")
}

export interface CharacterArmor {
  head_sp: { current: number; max: number };
  body_sp: { current: number; max: number };
  name?: string;  // Display name of the selected armor type (e.g., "Bodyweight Suit")
}

export interface CharacterSkill {
  name: string;
  level: number;
  stat: string;
  ip_spent?: number;
}

export interface ActiveCriticalInjury {
  name: string;
  effect: string;
  body_part: 'head' | 'body';
  treated: boolean;
}

export interface GearItem {
  name: string;
  cost: number;
  category: string;
}

export interface CyberpunkCharacter {
  name: string;
  role: CyberpunkRole;
  handle?: string;
  stats?: CharacterStats;
  hp?: { current?: number; max?: number };
  humanity?: number;
  death_save?: number;
  skills?: CharacterSkill[];
  cyberware?: (string | CharacterCyberware)[];
  gear?: (string | GearItem)[];
  fashion?: { name: string; cost: number }[];
  weapons?: (string | CharacterWeapon)[];
  armor?: { head?: number; body?: number } | CharacterArmor;
  money?: number;
  lifepath?: string;
  ip?: number;
  wounds?: string[];
  conditions?: string[];
  critical_injuries?: ActiveCriticalInjury[];
  role_ability_rank?: number;
}

export interface CharacterSummary {
  campaign_id: string;
  campaign_name: string;
  campaign_tone: CampaignTone;
  name: string;
  role: CyberpunkRole;
  handle?: string;
}

export interface LibraryCharacter {
  id: string;
  name: string;
  role: CyberpunkRole;
  origin?: CharacterOrigin;
  created_at: string;
  updated_at: string;
  data: CyberpunkCharacter;
}

export interface CreateCharacterInput {
  data: CyberpunkCharacter;
  origin?: CharacterOrigin;
}

export interface UpdateCharacterInput {
  data: CyberpunkCharacter;
}

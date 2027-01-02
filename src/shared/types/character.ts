import type { DeathRecord, UnconsciousRecord } from '../combat/dying.js';
import type { Living } from '../rules/living.js';
import type { AddictionRecovery } from '../rules/therapy.js';
import type { CulturalOrigin } from '../data/culturalOrigin.js';
import type { Drugged } from '../combat/doses.js';
import type { Exposure } from '../combat/exposure.js';
import type { Stasis } from '../combat/stasis.js';
import type { ActiveDrug } from '../rules/streetDrugs.js';
import type { TimedPenalty } from '../combat/timedPenalties.js';
import type { CampaignTone } from './campaign.js';
import type { AmmoType } from '../data/ammoUnit.js';
import type { CreationMethod } from '../data/creationMethods.js';
import type { StatRank } from '../data/creationRules.js';
import type { Patron } from '../data/patron.js';
import type { BoughtQuality } from '../data/weaponQuality.js';
import type { KitChoices } from '../data/roleKits.js';
import type { SheetFields } from '../data/sheetNotes.js';
import type { RoleRank } from '../rules/roleRanks.js';
import type { Split } from '../rules/combatAwareness.js';

/** The 10 Core Rulebook roles (runtime list; CyberpunkRole is derived from it). */
export const CYBERPUNK_ROLES = ['Solo', 'Netrunner', 'Tech', 'Medtech', 'Media', 'Exec', 'Lawman', 'Fixer', 'Nomad', 'Rockerboy'] as const;

export type CyberpunkRole = typeof CYBERPUNK_ROLES[number];

/** How a Role Ability is rolled by itself (#501): `check` is 1d10 + rank without a STAT (FAQ p.2); `none` has no such roll (PDF p.145-166). */
export type RoleAbilityRoll = 'check' | 'none';

/** The Role Ability of each role, named as in the Core Rulebook (PDF p.31-40). */
export const ROLE_ABILITIES: Record<CyberpunkRole, { name: string; roll: RoleAbilityRoll }> = {
  Solo:      { name: 'Combat Awareness', roll: 'none' },
  Netrunner: { name: 'Interface', roll: 'check' },
  Tech:      { name: 'Maker', roll: 'none' },
  Medtech:   { name: 'Medicine', roll: 'none' },
  Media:     { name: 'Credibility', roll: 'check' },
  Exec:      { name: 'Teamwork', roll: 'none' },
  // Not 1d10 + rank against a DV: its own roll is #514
  Lawman:    { name: 'Backup', roll: 'none' },
  Fixer:     { name: 'Operator', roll: 'none' },
  Nomad:     { name: 'Moto', roll: 'none' },
  Rockerboy: { name: 'Charismatic Impact', roll: 'check' },
};

/** The Role Ability name of a stored role; undefined for anything but the ten roles (prototype names included). */
export function roleAbilityName(role: unknown): string | undefined {
  return typeof role === 'string' && Object.hasOwn(ROLE_ABILITIES, role) ? ROLE_ABILITIES[role as CyberpunkRole].name : undefined;
}

/** The Role whose ability has this name ("interface"); undefined for any other text. */
export function roleOfAbility(name: unknown): CyberpunkRole | undefined {
  const wanted = typeof name === 'string' ? name.trim().toLowerCase() : '';
  return CYBERPUNK_ROLES.find((r) => ROLE_ABILITIES[r].name.toLowerCase() === wanted);
}

/** Whether the Role Ability of a stored role is rolled as a check of its own. */
export function hasRoleCheck(role: unknown): boolean {
  return typeof role === 'string' && Object.hasOwn(ROLE_ABILITIES, role) && ROLE_ABILITIES[role as CyberpunkRole].roll === 'check';
}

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
  /** #607: bought in this quality; absent = standard. */
  quality?: BoughtQuality;
}

export interface CharacterCyberware {
  name: string;
  type: string;
  humanity_cost: number;
  active: boolean;
  location?: 'left' | 'right';   // For paired foundations (Cybereye, Cyberarm, Cyberleg)
  installed_in?: string;          // Parent foundation + side (e.g., "Neural Link", "Cybereye:left", "Cyberarm:right")
  /** #550: the Skill a Skill Chip was made for, as chosen at creation; later the inventory row has it. */
  chip_skill?: string;
}

export interface CharacterArmor {
  head_sp: { current: number; max: number };
  body_sp: { current: number; max: number };
  head_name?: string;
  body_name?: string;
  /** Wizard-selected shield (catalog armor name); seeded to inventory server-side, not equipped. */
  shield_name?: string;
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
  /** true = Injury Effect removed permanently (Treatment, or a permanent Quick Fix). */
  treated: boolean;
  roll?: number;               // 2d6 table roll, integer 2-12
  death_save_penalty?: number; // Base Death Save Penalty increase while active, integer 0-10
  quick_fix?: string;          // table text, <= 500 chars
  treatment?: string;          // table text, <= 500 chars
  /** true = Injury Effect removed until the end of the day (reverted by Rest). */
  quick_fixed?: boolean;
  /** #316: what took the place of a lost part at its Treatment, and on which side (absent: not said). */
  replaced_by?: 'cloned' | 'medical_grade';
  side?: 'left' | 'right';
  /** #584: a trap's, for a minute only: gone at the top of this Round of that fight, or when the fight ends. No Bonus Damage, no treatment. */
  until?: { encounter: string; round: number };
}

export interface GearItem {
  name: string;
  cost: number;
  category: string;
  /** #474: the ammunition type of an `Ammunition` entry (one of AMMO_TYPES). */
  ammo_type?: AmmoType;
  /** Purchases of this entry, 1-10 (#474, #481); a program entry is always 1. */
  quantity?: number;
}

/** `SheetFields` (#487): what the player keeps on the sheet, and the GM's maximum-HP override. */
export interface CyberpunkCharacter extends SheetFields {
  name: string;
  role: CyberpunkRole;
  handle?: string;
  stats?: CharacterStats;
  /** How it was created (#484, Core PDF p.41), fixed at creation; absent = Complete Package. */
  creation_method?: CreationMethod;
  /** Rank of character whose STAT points built it (Core PDF p.79), fixed at creation; absent = the starting rank. */
  stat_rank?: StatRank;
  /** Who paid for cyberware at creation in exchange for service (#483, Core PDF p.119); fixed at creation. */
  patron?: Patron;
  /** #489: the cultural region and the native language (Core PDF p.45); absent on older characters. */
  cultural_origin?: CulturalOrigin;
  /** #486, guided methods only: the option taken for each pick-one entry of the role's starting kit. */
  kit_choices?: KitChoices;
  /** `max` is derived from BODY and WILL on the server (#487), or the recorded `hp_max_override`. */
  /** `carried_damage` (#487) is server-kept: see `shiftHp`. */
  hp?: { current?: number; max?: number; carried_damage?: number };
  humanity?: number;
  /** STATs a Liche or a Scorpion lowered for an hour (#570); campaign play state, read with `readTimedPenalties`. */
  timed_penalties?: TimedPenalty[];
  /** Out in extreme cold or heat (#538); campaign play state, read with `readExposure`. */
  exposed?: Exposure;
  /** #539: drugs not resisted; read through `readDrugged`. */
  drugged?: Drugged[];
  /** #611: the street drugs in them; server-owned, on the world-state character only, read through `readActiveDrugs`. */
  street_drugs?: ActiveDrug[];
  /** #540: server-owned, on the world-state character only. */
  stasis?: Stasis;
  /** A year clean after an addiction therapy, per drug (#556); server-owned. */
  addiction_recovery?: AddictionRecovery[];
  /** #616: the paid Lifestyle and the home; server-owned, read it with `readLiving`. */
  living?: Living;
  /** #594: a Nomad's Family has given its weapon for the first mount; server-owned. */
  family_gift?: boolean;
  /** The GM plays the character (#557, `isGmControlled`); server-owned, always stored with `humanity`. */
  gm_controlled?: boolean;
  /** What is left of the LUCK STAT this game session (#488); absent = full. Set on the server: read it with `currentLuck`. */
  current_luck?: number;
  /** Death Save threshold: BODY with its working implants (a Death Save must roll under it). Set on the server (#487). */
  death_save?: number;
  /** Running Death Save Penalty (+1 per save and per hit while Mortally Wounded), integer 0-50. */
  death_save_penalty?: number;
  /** Set by a successful Stabilization; natural healing on Rest only applies while true. */
  stabilized?: boolean;
  /** #531: server-owned and only in play (world-state): read it with `deathOf`. */
  dead?: DeathRecord;
  /** #531: out for a minute, set while no fight counts Rounds; server-owned, world-state only. */
  unconscious?: UnconsciousRecord;
  skills?: CharacterSkill[];
  cyberware?: (string | CharacterCyberware)[];
  gear?: (string | GearItem)[];
  fashion?: { name: string; cost: number }[];
  weapons?: (string | CharacterWeapon)[];
  armor?: CharacterArmor;
  money?: number;
  /** Free text: the player's own notes, and the whole lifepath of characters from before #490. */
  lifepath?: string;
  ip?: number;
  wounds?: string[];
  conditions?: string[];
  critical_injuries?: ActiveCriticalInjury[];
  /** The rank in `role`; derived from `role_ranks` (`rules/roleRanks.ts`, which alone writes both). */
  role_ability_rank?: number;
  /** #501: server-owned. */
  role_ranks?: RoleRank[];
  /** #505: how a Solo has split the points of Combat Awareness (`rules/combatAwareness.ts`). Server-owned. */
  combat_awareness?: Split;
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

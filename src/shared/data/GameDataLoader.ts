import type { Weapon, Armor, Cyberware, CyberwareCategory, CriticalInjury, CriticalInjuryTable, Skill, NetrunnerProgram, Gear, Fashion, Ammunition, WeaponAttachment } from '../types/gamedata.js';

import weaponsData from './cyberpunk-red/weapons.json' with { type: 'json' };
import armorData from './cyberpunk-red/armor.json' with { type: 'json' };
import cyberwareData from './cyberpunk-red/cyberware.json' with { type: 'json' };
import criticalInjuriesData from './cyberpunk-red/critical-injuries.json' with { type: 'json' };
import skillsData from './cyberpunk-red/skills.json' with { type: 'json' };
import programsData from './cyberpunk-red/programs.json' with { type: 'json' };
import gearData from './cyberpunk-red/gear.json' with { type: 'json' };
import fashionData from './cyberpunk-red/fashion.json' with { type: 'json' };
import ammunitionData from './cyberpunk-red/ammunition.json' with { type: 'json' };
import weaponAttachmentsData from './cyberpunk-red/weapon-attachments.json' with { type: 'json' };

// Runtime validation functions
function validateWeapon(item: unknown): item is Weapon {
  if (typeof item !== 'object' || item === null) return false;
  const w = item as Record<string, unknown>;

  return (
    typeof w.name === 'string' && w.name.length > 0 && w.name.length <= 200 &&
    (w.type === 'melee' || w.type === 'ranged' || w.type === 'exotic') &&
    typeof w.damage === 'string' && w.damage.length > 0 && w.damage.length <= 50 &&
    typeof w.rof === 'number' &&
    (w.magazine === undefined || typeof w.magazine === 'number') &&
    typeof w.cost === 'number' &&
    typeof w.skill === 'string' && w.skill.length > 0 && w.skill.length <= 100 &&
    typeof w.concealable === 'boolean' &&
    ['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'].includes(w.availability as string) &&
    (w.notes === undefined || (typeof w.notes === 'string' && w.notes.length <= 500)) &&
    (w.description === undefined || (typeof w.description === 'string' && w.description.length <= 1000)) &&
    (w.flavorText === undefined || (typeof w.flavorText === 'string' && w.flavorText.length <= 1000))
  );
}

function validateArmor(item: unknown): item is Armor {
  if (typeof item !== 'object' || item === null) return false;
  const a = item as Record<string, unknown>;

  return (
    typeof a.name === 'string' && a.name.length > 0 && a.name.length <= 200 &&
    typeof a.sp === 'number' &&
    typeof a.penalty === 'number' &&
    Array.isArray(a.covers) &&
    a.covers.every((c: unknown) => c === 'head' || c === 'body') &&
    typeof a.cost === 'number' &&
    ['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'].includes(a.availability as string) &&
    (a.description === undefined || (typeof a.description === 'string' && a.description.length <= 1000))
  );
}

function validateGear(item: unknown): item is Gear {
  if (typeof item !== 'object' || item === null) return false;
  const g = item as Record<string, unknown>;

  const AVAILABILITIES = ['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'];

  if (
    !(typeof g.name === 'string' && g.name.length > 0 && g.name.length <= 200) ||
    !(typeof g.category === 'string' && g.category.length > 0 && g.category.length <= 100) ||
    typeof g.cost !== 'number' ||
    !AVAILABILITIES.includes(g.availability as string)
  ) {
    return false;
  }

  if (g.description !== undefined && (typeof g.description !== 'string' || g.description.length > 2000)) return false;
  if (g.special_requirements !== undefined && typeof g.special_requirements !== 'string') return false;
  if (g.notes !== undefined && (typeof g.notes !== 'string' || g.notes.length > 500)) return false;
  if (g.source !== undefined && typeof g.source !== 'string') return false;
  if (g.quality !== undefined && !['poor', 'standard', 'excellent'].includes(g.quality as string)) return false;

  if (g.skill_bonus !== undefined) {
    if (typeof g.skill_bonus !== 'object' || g.skill_bonus === null) return false;
    const sb = g.skill_bonus as Record<string, unknown>;
    if (!Array.isArray(sb.skills) || !sb.skills.every((s: unknown) => typeof s === 'string')) return false;
    if (typeof sb.bonus !== 'number') return false;
    if (sb.notes !== undefined && typeof sb.notes !== 'string') return false;
  }

  return true;
}

function validateFashion(item: unknown): item is Fashion {
  if (typeof item !== 'object' || item === null) return false;
  const f = item as Record<string, unknown>;

  const AVAILABILITIES = ['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'];

  if (
    !(typeof f.name === 'string' && f.name.length > 0 && f.name.length <= 200) ||
    !(typeof f.category === 'string' && f.category.length > 0 && f.category.length <= 100) ||
    !(typeof f.style === 'string' && f.style.length > 0 && f.style.length <= 100) ||
    typeof f.cost !== 'number' ||
    !AVAILABILITIES.includes(f.availability as string)
  ) {
    return false;
  }

  if (f.style_descriptors !== undefined && (!Array.isArray(f.style_descriptors) || !f.style_descriptors.every((s: unknown) => typeof s === 'string'))) return false;
  if (f.description !== undefined && (typeof f.description !== 'string' || f.description.length > 2000)) return false;
  if (f.source !== undefined && typeof f.source !== 'string') return false;

  return true;
}

function validateCyberware(item: unknown): item is Cyberware {
  if (typeof item !== 'object' || item === null) return false;
  const c = item as Record<string, unknown>;
  const CYBERWARE_CATEGORIES = ['neuralware', 'cyberoptics', 'cyberaudio', 'internal', 'external', 'fashionware', 'borgware', 'cyberlimbs'];
  const INSTALL_TYPES = ['mall', 'clinic', 'hospital'];
  return (
    typeof c.name === 'string' && c.name.length > 0 && c.name.length <= 200 &&
    CYBERWARE_CATEGORIES.includes(c.type as string) &&
    typeof c.humanity_loss === 'string' && c.humanity_loss.length > 0 &&
    typeof c.cost === 'number' &&
    typeof c.description === 'string' &&
    INSTALL_TYPES.includes(c.install as string)
  );
}

function validateAmmunition(item: unknown): item is Ammunition {
  if (typeof item !== 'object' || item === null) return false;
  const a = item as Record<string, unknown>;
  const AMMO_TYPES = ['bullet', 'slug', 'shell', 'arrow', 'grenade', 'rocket'];
  return (
    typeof a.name === 'string' && a.name.length > 0 && a.name.length <= 200 &&
    typeof a.cost === 'number' &&
    (a.cost_unit === 'per_10_units' || a.cost_unit === 'per_unit') &&
    ['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'].includes(a.availability as string) &&
    Array.isArray(a.compatible_ammo_types) && a.compatible_ammo_types.every((t: unknown) => AMMO_TYPES.includes(t as string)) &&
    typeof a.effect === 'string'
  );
}

function validateWeaponAttachment(item: unknown): item is WeaponAttachment {
  if (typeof item !== 'object' || item === null) return false;
  const w = item as Record<string, unknown>;
  return (
    typeof w.name === 'string' && w.name.length > 0 && w.name.length <= 200 &&
    typeof w.cost === 'number' &&
    ['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'].includes(w.availability as string) &&
    typeof w.slot_cost === 'number' &&
    Array.isArray(w.eligible_weapons) && w.eligible_weapons.every((s: unknown) => typeof s === 'string') &&
    typeof w.prevents_concealment === 'boolean' &&
    typeof w.effect === 'string'
  );
}

function validateNetrunnerProgram(item: unknown): item is NetrunnerProgram {
  if (typeof item !== 'object' || item === null) return false;
  const p = item as Record<string, unknown>;

  // Validate base fields
  if (
    !(typeof p.name === 'string' && p.name.length > 0 && p.name.length <= 200) ||
    !(p.type === 'booster' || p.type === 'defender' || p.type === 'attacker' || p.type === 'black_ice' || p.type === 'cyberdeck' || p.type === 'hardware' || p.type === 'demon') ||
    !(typeof p.class === 'string' && p.class.length > 0 && p.class.length <= 100) ||
    typeof p.cost !== 'number' ||
    !['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'].includes(p.availability as string) ||
    typeof p.slot_cost !== 'number' ||
    typeof p.effect !== 'string'
  ) {
    return false;
  }

  // Validate stats object (optional — cyberdecks and hardware omit it)
  if (p.stats !== undefined) {
    if (typeof p.stats !== 'object' || p.stats === null) return false;
    const stats = p.stats as Record<string, unknown>;
    if (
      typeof stats.atk !== 'number' ||
      typeof stats.def !== 'number' ||
      typeof stats.rez !== 'number' ||
      (stats.per !== undefined && typeof stats.per !== 'number') ||
      (stats.spd !== undefined && typeof stats.spd !== 'number')
    ) {
      return false;
    }
  }

  // Validate optional fields
  if (p.slots !== undefined && typeof p.slots !== 'number') return false;
  if (p.icon !== undefined && typeof p.icon !== 'string') return false;
  if (p.notes !== undefined && (typeof p.notes !== 'string' || p.notes.length > 1000)) return false;
  if (p.source !== undefined && typeof p.source !== 'string') return false;

  return true;
}

function validateGameData<T>(data: unknown[], validator: (item: unknown) => item is T, dataType: string): T[] {
  if (!Array.isArray(data)) {
    throw new Error(`Invalid ${dataType} data: expected an array`);
  }

  const validated: T[] = [];
  for (let i = 0; i < data.length; i++) {
    if (!validator(data[i])) {
      // Security: Do not log raw data object (could contain sensitive info if data source changes)
      console.error(`Invalid ${dataType} item at index ${i}: validation failed`);
      throw new Error(`Invalid ${dataType} item at index ${i}: data does not match expected schema`);
    }
    validated.push(data[i] as T);
  }

  return validated;
}

// Validate data at load time
const weapons = validateGameData(weaponsData, validateWeapon, 'weapon');
const armor = validateGameData(armorData, validateArmor, 'armor');
const cyberware = validateGameData(cyberwareData as unknown[], validateCyberware, 'cyberware');
const criticalInjuries = criticalInjuriesData as unknown as CriticalInjuryTable;
const skills = skillsData as Skill[];
const netrunnerPrograms = validateGameData(programsData, validateNetrunnerProgram, 'netrunner program');
const gear = validateGameData(gearData, validateGear, 'gear');
const fashion = validateGameData(fashionData, validateFashion, 'fashion');
const ammunition = validateGameData(ammunitionData as unknown[], validateAmmunition, 'ammunition');
const weaponAttachments = validateGameData(weaponAttachmentsData as unknown[], validateWeaponAttachment, 'weapon attachment');

export function getWeapons(): Weapon[] {
  return weapons;
}

export function getArmor(): Armor[] {
  return armor;
}

export function getCyberware(): Cyberware[] {
  return cyberware;
}

export function getCriticalInjuries(): CriticalInjuryTable {
  return criticalInjuries;
}

export function getSkills(): Skill[] {
  return skills;
}

export function getWeaponByName(name: string): Weapon | undefined {
  return weapons.find(w => w.name === name);
}

export function getCyberwareByName(name: string): Cyberware | undefined {
  return cyberware.find(c => c.name === name);
}

export function getCyberwareByCategory(category: CyberwareCategory): Cyberware[] {
  return cyberware.filter(c => c.type === category);
}

export function getCyberwareOptions(foundationName: string): Cyberware[] {
  return cyberware.filter(c => c.requires === foundationName);
}

export function getCriticalInjury(location: 'body' | 'head', roll: number): CriticalInjury {
  const table = criticalInjuries[location];
  const key = String(Math.max(1, Math.min(6, roll)));
  const injury = table[key];
  if (!injury) {
    throw new Error(`No critical injury found for ${location} roll ${roll}`);
  }
  return injury;
}

export function getNetrunnerPrograms(): NetrunnerProgram[] {
  return netrunnerPrograms;
}

export function getGear(): Gear[] {
  return gear;
}

export function getFashion(): Fashion[] {
  return fashion;
}

export function getAmmunition(): Ammunition[] {
  return ammunition;
}

export function getWeaponAttachments(): WeaponAttachment[] {
  return weaponAttachments;
}

export function getProgramsByType(type: 'booster' | 'defender' | 'attacker' | 'black_ice' | 'cyberdeck' | 'hardware'): NetrunnerProgram[] {
  return netrunnerPrograms.filter(p => p.type === type);
}

export function getBlackICE(): NetrunnerProgram[] {
  return netrunnerPrograms.filter(p => p.type === 'black_ice');
}

/** Look up canonical Black ICE stats by ICE type name (case-insensitive). */
export function getBlackICEByType(type: string): NetrunnerProgram | undefined {
  return netrunnerPrograms.find(
    p => p.type === 'black_ice' && p.name.toLowerCase() === type.toLowerCase()
  );
}

export function getProgramByName(name: string): NetrunnerProgram | undefined {
  return netrunnerPrograms.find(p => p.name === name);
}

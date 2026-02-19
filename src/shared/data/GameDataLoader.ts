import type { Weapon, Armor, Cyberware, CyberwareCategory, CriticalInjury, CriticalInjuryTable, Skill, NetrunnerProgram } from '../types/gamedata.js';

import weaponsData from './cyberpunk-red/weapons.json' with { type: 'json' };
import armorData from './cyberpunk-red/armor.json' with { type: 'json' };
import cyberwareData from './cyberpunk-red/cyberware.json' with { type: 'json' };
import criticalInjuriesData from './cyberpunk-red/critical-injuries.json' with { type: 'json' };
import skillsData from './cyberpunk-red/skills.json' with { type: 'json' };
import netrunnerData from './cyberpunk-red/netrunner.json' with { type: 'json' };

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

function validateNetrunnerProgram(item: unknown): item is NetrunnerProgram {
  if (typeof item !== 'object' || item === null) return false;
  const p = item as Record<string, unknown>;

  // Validate base fields
  if (
    !(typeof p.name === 'string' && p.name.length > 0 && p.name.length <= 200) ||
    !(p.type === 'booster' || p.type === 'defender' || p.type === 'attacker' || p.type === 'black_ice') ||
    !(typeof p.class === 'string' && p.class.length > 0 && p.class.length <= 100) ||
    typeof p.cost !== 'number' ||
    !['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'].includes(p.availability as string) ||
    typeof p.slot_cost !== 'number' ||
    typeof p.effect !== 'string'
  ) {
    return false;
  }

  // Validate stats object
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

  // Validate optional fields
  if (p.icon !== undefined && typeof p.icon !== 'string') return false;
  if (p.notes !== undefined && (typeof p.notes !== 'string' || p.notes.length > 1000)) return false;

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
const cyberware = cyberwareData as Cyberware[];
const criticalInjuries = criticalInjuriesData as unknown as CriticalInjuryTable;
const skills = skillsData as Skill[];
const netrunnerPrograms = validateGameData(netrunnerData, validateNetrunnerProgram, 'netrunner program');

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

export function getProgramsByType(type: 'booster' | 'defender' | 'attacker' | 'black_ice'): NetrunnerProgram[] {
  return netrunnerPrograms.filter(p => p.type === type);
}

export function getBlackICE(): NetrunnerProgram[] {
  return netrunnerPrograms.filter(p => p.type === 'black_ice');
}

export function getProgramByName(name: string): NetrunnerProgram | undefined {
  return netrunnerPrograms.find(p => p.name === name);
}

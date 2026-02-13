import type { Weapon, Armor, Cyberware, CyberwareCategory, CriticalInjury, CriticalInjuryTable, Skill } from '../types/gamedata.js';

import weaponsData from './cyberpunk-red/weapons.json';
import armorData from './cyberpunk-red/armor.json';
import cyberwareData from './cyberpunk-red/cyberware.json';
import criticalInjuriesData from './cyberpunk-red/critical-injuries.json';
import skillsData from './cyberpunk-red/skills.json';

const weapons = weaponsData as Weapon[];
const armor = armorData as Armor[];
const cyberware = cyberwareData as Cyberware[];
const criticalInjuries = criticalInjuriesData as unknown as CriticalInjuryTable;
const skills = skillsData as Skill[];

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

import {
  getWeapons, getArmor, getCyberware, getGear, getFashion, getNetrunnerPrograms, getSkills, getLifepath,
  getAmmunition, getWeaponAttachments, getRoleTemplates,
} from '@shared/data/GameDataLoader';
import type {
  Weapon, Armor, Cyberware, Gear, Fashion, NetrunnerProgram, Skill, LifepathEntry, Ammunition, WeaponAttachment, RoleTemplate,
} from '@shared/types/gamedata';

export { catalogAvailability, type CatalogAvailability } from '@/components/catalog/catalogAvailability';

/** The catalog categories the character creation wizard reads. */
export interface WizardCatalog {
  weapons: Weapon[];
  armor: Armor[];
  cyberware: Cyberware[];
  gear: Gear[];
  fashion: Fashion[];
  programs: NetrunnerProgram[];
  skills: Skill[];
  lifepath: LifepathEntry[];
  ammunition: Ammunition[];
  weaponAttachments: WeaponAttachment[];
  roleTemplates: RoleTemplate[];
}

/** Read the wizard's categories from the hydrated catalog snapshot (the one source shared with the market and compliance). */
export function readWizardCatalog(): WizardCatalog {
  return {
    weapons: getWeapons(),
    armor: getArmor(),
    cyberware: getCyberware(),
    gear: getGear(),
    fashion: getFashion(),
    programs: getNetrunnerPrograms(),
    skills: getSkills(),
    lifepath: getLifepath(),
    ammunition: getAmmunition(),
    weaponAttachments: getWeaponAttachments(),
    roleTemplates: getRoleTemplates(),
  };
}

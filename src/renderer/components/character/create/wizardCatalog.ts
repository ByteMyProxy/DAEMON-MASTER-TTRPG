import {
  getWeapons, getArmor, getCyberware, getGear, getFashion, getNetrunnerPrograms, getSkills,
} from '@shared/data/GameDataLoader';
import type { CatalogStatus } from '@/state/catalogStore';
import type { Weapon, Armor, Cyberware, Gear, Fashion, NetrunnerProgram, Skill } from '@shared/types/gamedata';

/** What a wizard catalog section can show. */
export type CatalogAvailability = 'loading' | 'error' | 'empty' | 'examples' | 'ready';

/** The catalog categories the character creation wizard reads. */
export interface WizardCatalog {
  weapons: Weapon[];
  armor: Armor[];
  cyberware: Cyberware[];
  gear: Gear[];
  fashion: Fashion[];
  programs: NetrunnerProgram[];
  skills: Skill[];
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
  };
}

/**
 * Classify one catalog section. A store that has never applied a snapshot is loading (or failed);
 * otherwise the section is empty, holds only #258 example templates, or has real items.
 */
export function catalogAvailability(
  status: CatalogStatus,
  snapshotVersion: string | null,
  items: readonly { source?: unknown }[],
): CatalogAvailability {
  if (snapshotVersion === null) return status === 'error' ? 'error' : 'loading';
  if (items.length === 0) return 'empty';
  return items.every((i) => i.source === 'template') ? 'examples' : 'ready';
}

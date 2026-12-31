import { useMemo } from 'react';
import { catalogAvailability, type CatalogAvailability } from '@/components/catalog/catalogAvailability';
import { useCatalogStore } from '@/state/catalogStore';
import { npcTemplates, type BlockCatalog, type NpcTemplate } from '@shared/combat/statBlocks';
import { getArmor, getCyberware, getMedicalServices, getNpcStatBlocks, getSkills, getWeapons } from '@shared/data/GameDataLoader';

export interface StatBlocks { templates: NpcTemplate[]; catalog: BlockCatalog; availability: CatalogAvailability }

/** #634: the stock opponents of the player's own books, and Trauma Team; a new list with every catalog that arrives. */
export function useStatBlocks(): StatBlocks {
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  const status = useCatalogStore((s) => s.status);
  const read = useMemo(() => {
    const catalog: BlockCatalog = { blocks: getNpcStatBlocks(), medical: getMedicalServices(), weapons: getWeapons(), armor: getArmor(), cyberware: getCyberware(), skills: getSkills() };
    return { catalog, templates: npcTemplates(catalog) };
  }, [snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps -- the loader's snapshot is the one this version names
  return { ...read, availability: catalogAvailability(status, snapshotVersion, read.templates.map(() => ({}))) };
}

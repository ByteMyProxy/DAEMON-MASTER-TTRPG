/** #612: what street drugs and addictions do, for the windows. The rule is in `@shared/rules/drugEffects`; the server decides. */
import { useMemo } from 'react';
import { useCatalogStore } from '@/state/catalogStore';
import { getGear, getSkills } from '@shared/data/GameDataLoader';
import { drugLookup, streetDrugEffects, type DrugEffects } from '@shared/rules/drugEffects';

const skillNames = (): string[] => getSkills().map((s) => s.name);

/** What the drugs of this record do now, by the catalog of this window. */
export const drugEffectsOf = (who: object | null | undefined): DrugEffects => streetDrugEffects(who, drugLookup(getGear()), skillNames);

/** Of a campaign's character; null (a Library character, whose rolls no server counts them in) is nobody. */
export function useDrugEffects(who: object | null | undefined): DrugEffects {
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  return useMemo(() => drugEffectsOf(who), [who, catalogVersion]);
}

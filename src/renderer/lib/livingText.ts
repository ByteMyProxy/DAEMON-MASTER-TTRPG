/** Texts of the home and the Lifestyle (#616). Pure. */
import { lifestyleRow, monthlyRent, type Living } from '@shared/rules/living';
import type { EconomyRow } from '@shared/types/gamedata';

export interface LivingLine { label: string; value: string; detail?: string }

const TENURE_TEXT = { rented: 'rented', owned: 'owned', corporate: 'from the Corporation' } as const;
const cost = (eb: number | null | undefined): string => (typeof eb === 'number' ? `${eb.toLocaleString()} eb a month` : 'cost not in catalog');

export function livingLines(living: Living | undefined, rows: readonly EconomyRow[]): LivingLine[] {
  const { lifestyle, home } = living ?? {};
  const row = lifestyle && lifestyleRow(rows, lifestyle.name);
  const rent = home && monthlyRent(home, rows);
  return [
    { label: 'Home', value: home ? `${home.name}, ${TENURE_TEXT[home.tenure]}` : 'None', ...(home ? { detail: rent === 0 ? 'No rent' : cost(rent) } : {}) },
    { label: 'Lifestyle paid for', value: lifestyle ? `${lifestyle.name}, ${cost(row?.cost)}` : 'None', ...(row ? { detail: row.description } : {}) },
  ];
}

/** Texts of the home and the Lifestyle (#616). Pure. */
import { corporateHomes, housingRows, lifestyleRow, monthlyRent, moveHome, LIVING_ERRORS, type HomeAct, type Living, type Resident } from '@shared/rules/living';
import type { EconomyRow } from '@shared/types/gamedata';

export interface LivingLine { label: string; value: string; detail?: string }

const TENURE_TEXT = { rented: 'rented', owned: 'owned', corporate: 'from the Corporation', none: 'free' } as const;
const cost = (eb: number | null | undefined): string => (typeof eb === 'number' ? `${eb.toLocaleString()} eb a month` : 'cost not in catalog');

export function livingLines(living: Living | undefined, rows: readonly EconomyRow[]): LivingLine[] {
  const { lifestyle, home } = living ?? {};
  const row = lifestyle && lifestyleRow(rows, lifestyle.name);
  const rent = home && monthlyRent(home, rows);
  return [
    { label: 'Home', value: home ? `${home.name}, ${TENURE_TEXT[home.tenure]}` : 'None', ...(home ? { detail: rent === 0 ? 'No rent' : cost(rent) } : {}) },
    ...(living?.owned ? [{ label: 'Also owned', value: living.owned.join(', ') }] : []),
    { label: 'Lifestyle paid for', value: lifestyle ? `${lifestyle.name}, ${cost(row?.cost)}` : 'None', ...(row ? { detail: row.description } : {}) },
  ];
}

export interface HomeChoice { act: HomeAct; label: string }
/** What can be done with each home of the catalog now, cheapest rule first; `why` says why there is nothing to do. */
export function homeChoices(living: Living | undefined, who: Resident, rows: readonly EconomyRow[]): { name: string; choices: HomeChoice[]; why?: string }[] {
  return housingRows(rows).map((row) => {
    const tried = (['move', 'rent', 'buy'] as const).map((act) => ({ act, moved: moveHome(living, act, row, who, rows) }));
    const choices = tried.flatMap(({ act, moved }): HomeChoice[] => {
      if (typeof moved === 'string') return [];
      if (act === 'move') return [{ act, label: moved.living.home?.tenure === 'corporate' ? 'Move in (Corporation pays)' : 'Move in' }];
      return [{ act, label: `${act === 'rent' ? 'Rent, first month' : 'Buy'} ${moved.cost.toLocaleString()} eb` }];
    });
    const reasons = tried.map(({ moved }) => moved).filter((m) => typeof m === 'string');
    const why = choices.length > 0 ? undefined
      : reasons.includes(LIVING_ERRORS.LIVES_THERE) ? LIVING_ERRORS.LIVES_THERE
        : row.corporate && corporateHomes(living, who, rows).length === 0 ? 'Only a Corporation gives this home' : 'Not offered at this rank';
    return { name: row.name, choices, ...(why ? { why } : {}) };
  });
}

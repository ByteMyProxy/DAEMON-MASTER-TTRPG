/** Texts of the home and the Lifestyle (#616). Pure. */
import { stasisOverText } from '@shared/combat/stasis';
import { corporateHomes, housingRows, lifestyleRow, monthlyRent, moveHome, LIVING_ERRORS, type HomeAct, type Living, type Resident } from '@shared/rules/living';
import { dateText, monthOf } from '@shared/rules/calendar';
import { livingEventText, type LivingEvent } from '@shared/rules/livingEvents';
import { dueBills, type Bill } from '@shared/rules/settlement';
import { exposureText } from '@shared/combat/exposure';
import type { PassTimeResult } from '@shared/types/combat';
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
    ...(living?.hospital_debts ?? []).map((d) => ({ label: 'Owed to the hospital', value: `${d.eb.toLocaleString()} eb`, detail: `Due from ${dateText(`${d.due}-01`)}` })),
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

/** #618: what new days brought, a sentence each; repeats of the same day keep their date. */
export const eventLines = (events: readonly LivingEvent[]): string[] => events.map((e) => `${dateText(e.date)}: ${livingEventText(e)}`);

/** #618: the answer of `pass-time`. */
export function passedText(done: Pick<PassTimeResult, 'date' | 'living' | 'stopped' | 'exposure' | 'stasis_over'>): string {
  return [`It is ${dateText(done.date)}.`, ...(done.living ?? []).map(livingEventText), ...(done.exposure ? [exposureText(done.exposure)] : []), ...(done.stasis_over ? [stasisOverText(done.stasis_over)] : []), ...(done.stopped ? ['Time stopped here, so that you can do something about it.'] : [])].join(' ');
}

/** #618: what is due and what comes of it, null when nothing is. */
export function dueNow(living: Living | undefined, date: string | null, rows: readonly EconomyRow[]): { bills: Bill[]; text: string } | null {
  if (living?.hunger?.failed) return { bills: [], text: 'The character starved to death.' };
  const bills = date === null ? [] : dueBills(living, monthOf(date), rows).filter((b) => b.what !== 'trauma_team'); // #541: never paid late
  if (bills.length === 0) return null;
  const monthly = bills.some((b) => b.what !== 'hospital');
  const text = [...(monthly ? ['Not paid this month.'] : []),
    ...(bills.some((b) => b.what === 'rent') ? ['Unpaid rent means eviction tomorrow.'] : []),
    ...(bills.some((b) => b.what === 'lifestyle')
      ? [living?.hunger ? 'Every day begins with a Death Save until the Lifestyle is paid.' : 'After a week without a paid Lifestyle every day begins with a Death Save. A cheaper one can be chosen below.'] : []),
    ...(bills.some((b) => b.what === 'hospital') ? ['A hospital bill is overdue: the GM may send somebody to collect it.'] : []),
  ].join(' ');
  return { bills, text };
}

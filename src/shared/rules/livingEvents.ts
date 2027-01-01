/** What the months brought (#618): one short record per bill, eviction and Death Save, for the sheet and the GM. Pure. */
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { isGameDate } from './calendar.js';

/** Due every month, and the hospital bills that were put off (#623). */
export const MONTHLY_BILLS = ['lifestyle', 'rent'] as const;
export const BILLS = [...MONTHLY_BILLS, 'hospital', 'trauma_team'] as const; // in the order they are paid
export type BillKind = typeof BILLS[number];
export const LIVING_EVENT_KINDS = ['paid', 'unpaid', 'unknown', 'evicted', 'death_save', 'hustle', 'service', 'hospital', 'sale', 'barter', 'lapsed', 'rescued', 'drug'] as const;

/** `drug`: a street drug wore off; `name` is the whole sentence (#611). `rescued`: Trauma Team took the character out of a fight (#542). `lapsed`: the Trauma Team coverage ended (#541), with `eb` because that was not there to pay. `barter`: gear for gear at a Night Market (#122). `sale`: an item went to a Fixer or through one (#621). `service`: something from the services list was paid (#623); `hospital`: a visit ended, `eb` was paid and `owed` put off. `unknown`: the catalog does not say what it costs: nothing was charged, and the month counts as settled (#252). */
export interface LivingEvent {
  date: string;
  kind: typeof LIVING_EVENT_KINDS[number];
  what?: BillKind;
  name?: string;
  eb?: number;
  owed?: number;
  /** A Death Save, or the d6 of a hustle (#622; `name` is what it brought): absent when nobody knows the BODY. The roll with its penalty has to stay under BODY: `target` is what is left of it. */
  roll?: number;
  target?: number;
  survived?: boolean;
  /** When it was written down (ISO): the GM hears of it once. */
  at: string;
}
/** Invented caps. */
export const LIVING_EVENTS_MAX = 20;
export const EVENT_NAME_MAX = 300;

const int = (v: unknown, min: number, max: number): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : undefined);

/** Stored events (untrusted), the newest last; whatever is not one is left out. */
export function readLivingEvents(raw: unknown): LivingEvent[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-LIVING_EVENTS_MAX).flatMap((e): LivingEvent[] => {
    const o = asObject(e);
    const [date, at, name, survived] = ['date', 'at', 'name', 'survived'].map((k) => ownValue(o, k));
    const kind = LIVING_EVENT_KINDS.find((k) => k === ownValue(o, 'kind'));
    if (!kind || !isGameDate(date) || typeof at !== 'string' || at.length > 40 || Number.isNaN(Date.parse(at))) return [];
    const what = BILLS.find((b) => b === ownValue(o, 'what'));
    const owed = int(ownValue(o, 'owed'), 1, 1_000_000_000);
    const [eb, roll, target] = [int(ownValue(o, 'eb'), 0, 1_000_000_000), int(ownValue(o, 'roll'), 1, 10), int(ownValue(o, 'target'), -1000, 100)];
    const label = typeof name === 'string' ? capCodePoints(stripInvisible(name).trim(), EVENT_NAME_MAX) : '';
    return [{
      date, kind, ...(what ? { what } : {}), ...(label !== '' ? { name: label } : {}), ...(eb !== undefined ? { eb } : {}), ...(kind === 'hospital' && owed !== undefined ? { owed } : {}),
      ...(kind === 'hustle' && roll !== undefined && roll <= 6 ? { roll } : {}),
      ...(kind !== 'hustle' && roll !== undefined && target !== undefined && typeof survived === 'boolean' ? { roll, target, survived } : {}), at,
    }];
  });
}

export const BILL_TEXT: Readonly<Record<BillKind, string>> = { lifestyle: 'Lifestyle', rent: 'Rent', hospital: 'Hospital bill', trauma_team: 'Trauma Team' };

/** One sentence for the sheet and the GM. */
export function livingEventText(e: LivingEvent): string {
  const bill = `${e.what ? BILL_TEXT[e.what] : 'Bill'}${e.name ? ` (${e.name})` : ''}`;
  const eb = e.eb === undefined ? '' : ` ${e.eb.toLocaleString('en-US')} eb`;
  switch (e.kind) {
    case 'paid': return `${bill} paid:${eb}.`;
    case 'unpaid': return `${bill} not paid: there was not enough money for${eb}.`;
    case 'lapsed': return `${bill} coverage ended: ${e.eb === undefined ? 'it was cancelled' : `the money did not cover this month (${eb.trim()}) and the bills before it`}.`;
    case 'unknown': return `${bill}: the catalog does not say what it costs, so nothing was charged. Settle it at the table.`;
    case 'evicted': return `Evicted from ${e.name ?? 'the home'}: the rent was not paid.`;
    case 'service': return `Paid for ${e.name ?? 'a service'}:${eb}.`;
    case 'sale': return `Sold ${e.name ?? 'an item'}.`;
    case 'rescued': return `Trauma Team (${e.name ?? 'coverage'}) took the character out of the fight and to a hospital.`;
    case 'drug': return e.name ?? 'A street drug wore off.';
    case 'barter': return `Traded ${e.name ?? 'gear'}.`;
    case 'hospital': return `Left the hospital (${e.name ?? 'treatment'}). Paid:${eb}.${e.owed === undefined ? '' : ` Still owed: ${e.owed.toLocaleString('en-US')} eb, due when the next month begins.`}`;
    case 'hustle': return `Hustled for a week${e.roll === undefined ? '' : `, rolled ${e.roll}`}: ${e.name ?? ''} Earned:${eb}.`;
    case 'death_save':
      if (e.roll === undefined || e.target === undefined) return 'Starving: a Death Save is due, but the sheet has no BODY. Settle it at the table.';
      return `Starving: Death Save, rolled ${e.roll}, under ${e.target} needed: ${e.survived ? 'survived' : 'failed, the character dies'}.`;
  }
}

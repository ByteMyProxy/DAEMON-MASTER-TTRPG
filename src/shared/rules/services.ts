/**
 * #623: the services list and the hospital bill (Core Rulebook PDF p.226, p.377). Pure, server and UI. Prices are rows of the
 * player's import, read at use time; what they do not say is refused with a fixed text (#252).
 */
import { dedupNameKey, type EconomyRow, type ServiceRow } from '../types/gamedata.js';
import { readFence, withoutFences } from '../utils/chatFence.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { ownValue } from '../utils/rawObject.js';
import type { ActiveCriticalInjury } from '../types/character.js';
import type { LivingEvent } from './livingEvents.js';
import type { TraumaTier } from './traumaTeam.js';

/** Invented cap: drinks, hours, nights, months or jobs of one purchase. */
export const SERVICE_QUANTITY_MAX = 99;

export const SERVICE_ERRORS = Object.freeze({
  INVALID: 'Name a service and a quantity, or the message that offers one',
  NO_TABLE: 'The list of services is not in the catalog: import the Core Rulebook first',
  UNKNOWN: 'That service is not in the catalog',
  QUANTITY: `quantity must be a whole number from 1 to ${SERVICE_QUANTITY_MAX}`,
  ELSEWHERE: 'The app does this elsewhere: therapy, Bodysculpting and installations on the character sheet, hospital care under Care and repairs, Trauma Team coverage under Status on the sheet',
  NO_CHARACTER: 'This campaign has no character with an inventory. Assign the character again.',
  NOT_NEWEST: 'Only the service in the newest message of the GM can be paid',
  NO_OFFER: 'This message offers no service',
  DONE: 'This service has been paid for already',
});

/** Rows with a procedure of their own in the app; it charges them there. */
const ELSEWHERE_RE = /^(?:Bodysculpting|Therapy|Trauma ?Team|Found Cyberware Installation)\b/i;
const isElsewhere = (r: ServiceRow): boolean => r.treatment_dv !== undefined || r.bed === true || ELSEWHERE_RE.test(r.name);

const serviceRows = (rows: readonly EconomyRow[]): ServiceRow[] => rows.filter((r): r is ServiceRow => r.kind === 'service');
/** What can be bought from the list as it stands. */
export const services = (rows: readonly EconomyRow[]): ServiceRow[] => serviceRows(rows).filter((r) => !isElsewhere(r));

/** The names and prices for the GM: an offer has to name a row exactly. Undefined without rows. */
export function servicesForGM(rows: readonly EconomyRow[]): Record<string, number> | undefined {
  const listed = services(rows);
  return listed.length > 0 ? Object.fromEntries(listed.map((r) => [r.name, r.cost])) : undefined;
}

export interface ServiceOffer { name: string; quantity: number }
/** What this order costs, or the fixed text it is refused with. */
export function priceService(rows: readonly EconomyRow[], { name, quantity }: ServiceOffer): { row: ServiceRow; eb: number } | string {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > SERVICE_QUANTITY_MAX) return SERVICE_ERRORS.QUANTITY;
  const listed = serviceRows(rows);
  if (listed.length === 0) return SERVICE_ERRORS.NO_TABLE;
  const row = listed.find((r) => dedupNameKey(r.name) === dedupNameKey(name));
  if (!row) return SERVICE_ERRORS.UNKNOWN;
  return isElsewhere(row) ? SERVICE_ERRORS.ELSEWHERE : { row, eb: row.cost * quantity };
}
export const serviceText = (name: string, quantity: number): string => (quantity === 1 ? name : `${quantity} x ${name}`);

const FENCE = 'SERVICE';
/** The first valid `SERVICE` fence of a message, null without one. Its text is untrusted; the price is the catalog's. */
export const readServiceOffer = (message: string): ServiceOffer | null => readFence(message, FENCE, (block) => {
  const [raw, quantity] = [ownValue(block, 'name'), Object.hasOwn(block, 'quantity') ? ownValue(block, 'quantity') : 1];
  if (typeof raw !== 'string' || raw.length > 500 || typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > SERVICE_QUANTITY_MAX) return null;
  const name = capCodePoints(stripInvisible(raw.replace(/\s/g, ' ')).trim(), 200);
  return name === '' || /[<>]/.test(name) ? null : { name, quantity };
});
export const withoutServiceOffers = (message: string): string => withoutFences(message, FENCE);

/** World state `service_done`: the message whose service was paid last. */
export interface ServiceDone { message_id: string; at: string }
/** A deleted session can make an old message the newest again. */
export const servicePast = (done: ServiceDone | undefined, message: { id: string; created_at: string }): boolean =>
  done !== undefined && (done.message_id === message.id || Date.parse(message.created_at) <= Date.parse(done.at));

// ── The hospital ─────────────────────────────────────────────────────────────

/** PDF p.226: at most this long for each Treatment. */
export const HOSPITAL_TREATMENT_HOURS = 4;
/** Invented caps. */
export const HOSPITAL_LIMITS = Object.freeze({ treated: 50, name: 200, nights: 10_000 });

export const HOSPITAL_ERRORS = Object.freeze({
  NO_TABLE: 'What a hospital costs is not in the catalog: import the Core Rulebook first',
  NOT_THERE: 'The character is not in a hospital',
  INCLUDED: 'The hospital bill covers the replacement part',
  STABLE: 'The character is stabilized already',
  FULL: 'This visit is too long for one bill: check out first',
  CARE: 'care must be "stabilize" or "treat"',
});

/**
 * World state `hospital`: the visit under way. `dv`: the highest one that has to be paid so far, 0 for none. `covered`: Trauma Team brought the
 * character (#542), and what this tier pays for from then on is not in `dv`.
 */
export interface HospitalVisit { dv: number; treated: string[]; nights: number; covered?: TraumaTier }

export interface HospitalBill { eb: number; treatment: number; bed: number }
/** Only the hardest treatment of the visit is charged, and the nights in bed (PDF p.226); a string says why there is no bill. */
export function hospitalBill(rows: readonly EconomyRow[], { dv, nights }: Pick<HospitalVisit, 'dv' | 'nights'>): HospitalBill | string {
  const listed = serviceRows(rows);
  const steps = listed.filter((r) => r.treatment_dv !== undefined).sort((a, b) => a.treatment_dv! - b.treatment_dv!);
  const step = steps.find((r) => r.treatment_dv! >= dv) ?? steps.at(-1); // the last one is for its DV "or higher"
  const bed = listed.find((r) => r.bed)?.cost;
  if (!step || bed === undefined) return HOSPITAL_ERRORS.NO_TABLE;
  const treatment = dv === 0 ? 0 : step.cost;
  return { eb: treatment + nights * bed, treatment, bed: nights * bed };
}

/** The visit after one more treatment; `dv`: the one to be paid, 0 when Trauma Team pays it (`chargedDv`). */
export function afterCare(visit: HospitalVisit | undefined, what: string, dv: number): HospitalVisit | string {
  const treated = [...(visit?.treated ?? []), capCodePoints(what, HOSPITAL_LIMITS.name)];
  return treated.length > HOSPITAL_LIMITS.treated ? HOSPITAL_ERRORS.FULL : { ...visit, dv: Math.max(dv, visit?.dv ?? 0), treated, nights: visit?.nights ?? 0 };
}

/** The visit with its bill so far, for the combat status and the GM. */
export interface HospitalView extends HospitalVisit { bill: HospitalBill | null }
export function hospitalView(visit: HospitalVisit | undefined, rows: readonly EconomyRow[]): HospitalView | null {
  if (!visit) return null;
  const bill = hospitalBill(rows, visit);
  return { ...visit, bill: typeof bill === 'string' ? null : bill };
}

export type HospitalCare = { care: 'stabilize' }
  | { care: 'treat'; injury_name: string; body_part: 'head' | 'body'; /** #533: of two injuries with one name. */ side?: 'left' | 'right'; replacement?: unknown };
export interface HospitalCareResult { care: string; dv: number; injury?: ActiveCriticalInjury; living?: LivingEvent[] }
export interface HospitalCheckout { bill: HospitalBill; event: LivingEvent; balance: number }

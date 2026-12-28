/**
 * Cyberware tab Humanity view model (#292). Pure: every rule comes from `@shared/rules/humanity`;
 * this module only arranges the numbers and fixed texts the tab shows.
 */
import {
  HUMANITY_MIN,
  cyberpsychosisTier,
  installedHlPieces,
  isValidHumanity,
  loweredEmp,
  maxHumanity,
  parseHumanityLoss,
  pieceHl,
  readHlInstall,
  type CyberpsychosisTier,
  type HlLookupEntry,
} from '@shared/rules/humanity';
import { THERAPY_ERRORS, THERAPY_LABELS, therapyPrice, type TherapyBy } from '@shared/rules/therapy';
import { SCULPT_LABELS, sculptPrice, type SculptBy } from '@shared/rules/bodysculpt';
import { SURGERY_HOURS, type SurgeryMethod } from '@shared/rules/surgery';
import type { InstallServiceRow, SculptServiceRow, TherapyServiceRow } from '@shared/types/gamedata';
import { livingEventText, type LivingEvent } from '@shared/rules/livingEvents';
import type { HarvestResult, HlInstallSummary, HlRollResult, InstallResult, SculptResult, TherapyResult } from '@shared/types/humanity';
import { ownValue, parseJsonObject } from '@shared/utils/rawObject';

export const TIER_LABEL: Readonly<Record<CyberpsychosisTier, string>> = {
  none: 'Stable',
  borderline_dissociative: 'Borderline: dissociative',
  borderline_cyberpsychosis: 'Borderline: cyberpsychosis',
  cyberpsychosis: 'Cyberpsychosis',
  extreme: 'Extreme cyberpsychosis: handed to the GM',
};

export interface HumanityPanelInput {
  /** `character.humanity`; absent or invalid means EMP x 10, as on the server. */
  humanity: unknown;
  baseEmp: number;
  /** Installed (`equipped = 1`) cyberware rows only. */
  installedRows: readonly { item_name: string; item_data: string | null }[];
  lookup: (name: string) => HlLookupEntry | undefined;
}

export interface HumanityPanelModel {
  current: number;
  max: number;
  /** Bar fill 0-1: min(current, max) / max. */
  barPct: number;
  aboveMax: boolean;
  /** floor(Humanity / 10), shown capped at the base EMP. */
  effectiveEmp: number;
  baseEmp: number;
  tier: CyberpsychosisTier;
  /** EMP x 10 - current (never below 0). */
  lost: number;
  /** Sum of the HL taken by the installed pieces. */
  chromeHl: number;
  /** What therapy can restore: max - current (never below 0). */
  therapyCap: number;
}

/** The HL expression of a row: the catalog's (canonical name) first, else the row's own `humanity_loss`. */
export function rowCatalogHl(row: { item_name: string; item_data: string | null }, lookup: HumanityPanelInput['lookup']): unknown {
  const entry = lookup(row.item_name);
  if (entry) return entry.humanity_loss;
  return ownValue(parseJsonObject(row.item_data), 'humanity_loss');
}

export function humanityPanelModel(input: HumanityPanelInput): HumanityPanelModel {
  const { baseEmp, installedRows, lookup } = input;
  const base = baseEmp * 10;
  const current = isValidHumanity(input.humanity) ? input.humanity : base;
  const max = maxHumanity(baseEmp, installedHlPieces(installedRows, lookup));
  const chromeHl = installedRows.reduce((sum, r) => sum + pieceHl(r.item_data, rowCatalogHl(r, lookup)), 0);
  return {
    current,
    max,
    barPct: max > 0 ? Math.max(0, Math.min(current, max)) / max : 0,
    aboveMax: current > max,
    effectiveEmp: loweredEmp(baseEmp, current),
    baseEmp,
    tier: cyberpsychosisTier(current),
    lost: Math.max(0, base - current),
    chromeHl,
    therapyCap: Math.max(0, max - current),
  };
}

/** HL taken by one piece and how it was decided ('roll 3+4', 'average', 'preset'; null for fixed HL). */
export function pieceHlLabel(itemData: unknown, catalogHl: unknown): { hl: number; note: string | null } {
  const hl = pieceHl(itemData, catalogHl);
  const record = readHlInstall(itemData);
  if (!record) return { hl, note: 'preset' };
  if (record.choice === 'fixed') return { hl, note: null };
  if (record.choice === 'average') return { hl, note: 'average' };
  const divisor = parseHumanityLoss(record.expr)?.dice?.divisor ?? 1;
  return { hl, note: `roll ${record.dice.join('+')}${divisor > 1 ? `/${divisor}` : ''}` };
}

export interface HlOptionView { amount: number; after: number; empAfter: number }

interface HlRollView extends HlOptionView {
  /** 'Humanity Loss 2d6: 3 + 4 = 7' */
  rollText: string;
  empBefore: number;
}

function option(current: number, amount: number, baseEmp: number): HlOptionView {
  const after = Math.max(HUMANITY_MIN, current - amount);
  return { amount, after, empAfter: loweredEmp(baseEmp, after) };
}

/** What installing takes for a rolled Humanity Loss, at the current Humanity (EMP never above `baseEmp`). */
export function hlRollView(
  roll: Extract<HlRollResult, { needs_choice: true }>,
  current: number,
  baseEmp: number,
): HlRollView {
  const divisor = parseHumanityLoss(roll.expr)?.dice?.divisor ?? 1;
  const sum = roll.dice.join(' + ');
  const shown = divisor > 1 ? `${roll.dice.length > 1 ? `(${sum})` : sum} / ${divisor} rounded up` : sum;
  return {
    rollText: `Humanity Loss ${roll.expr}: ${shown} = ${roll.total}`,
    empBefore: loweredEmp(baseEmp, current),
    ...option(current, roll.total, baseEmp),
  };
}

const eb = (n: number): string => `${n.toLocaleString('en-US')}eb`;

/** Why a therapy cannot start, null when it can. */
export function therapyAvailability(
  row: TherapyServiceRow,
  by: TherapyBy,
  { balance, current, max, addiction }: { balance: number | null; current: number; max: number; addiction?: string },
): string | null {
  if (row.therapy === 'addiction') {
    if (addiction === undefined) return 'No addiction noted on the Status tab';
  } else if (current >= max) return THERAPY_ERRORS.MAXIMUM;
  if (balance === null) return 'Balance not loaded';
  return balance < therapyPrice(row, by) ? THERAPY_ERRORS.FUNDS : null;
}

/** One therapy with its price, the Medtech's check and what it does. */
export function therapyOfferLine(row: TherapyServiceRow, by: TherapyBy): string {
  const how = by === 'clinic' ? eb(row.cost) : `materials ${eb(row.materials)}, TECH + Medical Tech over DV${row.dv}`;
  return `${THERAPY_LABELS[row.therapy]}: ${how}, ${row.dice === undefined ? 'ends one addiction' : `gives back ${row.dice} Humanity`}`;
}

/** A Bodysculpting with its price, the Medtech's check and its Humanity Loss (#557). */
export function sculptOfferLine(row: SculptServiceRow, by: SculptBy, therapeutic: boolean): string {
  const how = by === 'bought' ? `${eb(row.cost)} at a ${row.venue}` : `materials ${eb(sculptPrice(row, by))}, TECH + Surgery over DV${row.dv}`;
  return `${how}, ${row.sculpt === 'exotic' && !therapeutic ? `Humanity Loss ${row.humanity_loss}` : 'no Humanity Loss'}`;
}

/** What a surgeon costs or has to beat (#558); a harvest has no hospital. */
export function surgeryOfferLine(row: InstallServiceRow, method: SurgeryMethod, inCampaign: boolean): string {
  const how = method === 'hospital' ? `${eb(row.cost)}, it always works` : `TECH + Surgery over DV${row.dv}, a failure destroys the cyberware`;
  return `${how}${inCampaign ? `. ${SURGERY_HOURS} hours pass` : ''}.`;
}

/** #618: a bill, an eviction or a Death Save in those hours. */
const broughtText = (events: readonly LivingEvent[] | undefined): string[] => (events ?? []).map(livingEventText);
const hoursText = (hours: number): string[] => (hours > 0 ? [`${hours} hours passed.`] : []);

/** An install with its surgery, if it took one (#558). */
export function installAnswerLine(name: string, r: InstallResult): string {
  const parts: string[] = [];
  if (r.surgery?.check) parts.push(`The surgeon rolled ${r.surgery.check.total} against DV${r.surgery.check.dv}.`);
  if (r.surgery && r.surgery.price > 0) parts.push(`Paid ${eb(r.surgery.price)}.`);
  parts.push(r.humanity ? installResultLine(r.humanity) : `The surgery failed: ${name} is destroyed and not installed. No Humanity Loss.`);
  return [...parts, ...hoursText(r.hours), ...broughtText(r.living)].join(' ');
}

export function harvestResultLine(r: HarvestResult): string {
  return [
    ...(r.check ? [`The surgeon rolled ${r.check.total} against DV${r.check.dv}.`] : []),
    r.success ? `${r.cyberware} is yours.` : `${r.cyberware} was destroyed on the way out.`,
    ...hoursText(r.hours), ...broughtText(r.living),
  ].join(' ');
}

export function sculptResultLine(s: SculptResult): string {
  const parts = [`${SCULPT_LABELS[s.type]} (${eb(s.price)}):`];
  if (s.check) parts.push(`the Medtech rolled ${s.check.total} against DV${s.check.dv}.`);
  parts.push(s.success ? `done: ${s.change}.` : 'It failed: the materials are lost and nothing changed.');
  if (s.humanity) parts.push(`Humanity Loss ${s.humanity.dice.join(' + ')} = ${s.humanity.rolled}. Humanity ${s.humanity.before} -> ${s.humanity.after}.`);
  parts.push(...hoursText(s.hours), ...broughtText(s.living));
  return parts.join(' ');
}

export function installResultLine(h: HlInstallSummary): string {
  const how = h.choice === 'fixed' ? '' : ` (${h.choice})`;
  return `Humanity Loss ${h.total}${how}. Humanity ${h.humanity_before} -> ${h.humanity_after}, `
    + `EMP ${h.emp_before} -> ${h.emp_after}, maximum ${h.max_after}. ${TIER_LABEL[h.tier_after]}.`;
}

export function therapyResultLine(t: TherapyResult): string {
  const parts = [`${THERAPY_LABELS[t.kind]} (${eb(t.price)}):`];
  if (t.check) parts.push(`the Medtech rolled ${t.check.total} against DV${t.check.dv}.`);
  if (!t.success) parts.push('It failed: the materials and the week are lost.');
  if (t.humanity) {
    const h = t.humanity;
    parts.push(`rolled ${h.dice.join(' + ')} = ${h.rolled}, restored ${h.restored}. Humanity ${h.before} -> ${h.after} (maximum ${h.max}).`);
  }
  if (t.addiction !== undefined) parts.push(`free of ${t.addiction}. For a year every roll against its Secondary Effect fails.`);
  if (t.hours > 0) parts.push('A week passed.', ...broughtText(t.living));
  parts.push(`Balance ${eb(t.balance)}.`);
  return parts.join(' ');
}

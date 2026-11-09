/**
 * Cyberware tab Humanity view model (#292). Pure: every rule comes from `@shared/rules/humanity`;
 * this module only arranges the numbers and fixed texts the tab shows.
 */
import {
  HUMANITY_MIN,
  THERAPY,
  cyberpsychosisTier,
  effectiveEmp,
  installedHlPieces,
  isValidHumanity,
  maxHumanity,
  parseHumanityLoss,
  pieceHl,
  readHlInstall,
  type CyberpsychosisTier,
  type HlLookupEntry,
} from '@shared/rules/humanity';
import type { HlInstallSummary, HlRollResult, HumanityTherapyResult, TherapyKind } from '@shared/types/humanity';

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
  try {
    const data: unknown = row.item_data ? JSON.parse(row.item_data) : null;
    if (data !== null && typeof data === 'object' && !Array.isArray(data) && Object.prototype.hasOwnProperty.call(data, 'humanity_loss')) {
      return (data as { humanity_loss?: unknown }).humanity_loss;
    }
  } catch {
    /* unreadable item_data: no HL expression */
  }
  return undefined;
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
    effectiveEmp: Math.min(baseEmp, effectiveEmp(current)),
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

export interface HlChoiceView {
  expr: string;
  blocked: boolean;
  /** 'Humanity Loss 2d6: 3 + 4 = 7 (average 7)'; null when the roll is blocked. */
  rollText: string | null;
  empBefore: number;
  roll: HlOptionView | null;
  average: HlOptionView;
}

function option(current: number, amount: number): HlOptionView {
  const after = Math.max(HUMANITY_MIN, current - amount);
  return { amount, after, empAfter: effectiveEmp(after) };
}

/** The roll-or-average choice for a dice-HL hl-roll answer, at the current Humanity. */
export function hlChoiceView(roll: Extract<HlRollResult, { needs_choice: true }>, current: number): HlChoiceView {
  const average = option(current, roll.average);
  if ('roll_blocked' in roll) {
    return { expr: roll.expr, blocked: true, rollText: null, empBefore: effectiveEmp(current), roll: null, average };
  }
  const divisor = parseHumanityLoss(roll.expr)?.dice?.divisor ?? 1;
  const sum = roll.dice.join(' + ');
  const shown = divisor > 1 ? `${roll.dice.length > 1 ? `(${sum})` : sum} / ${divisor} rounded up` : sum;
  return {
    expr: roll.expr,
    blocked: false,
    rollText: `Humanity Loss ${roll.expr}: ${shown} = ${roll.total} (average ${roll.average})`,
    empBefore: effectiveEmp(current),
    roll: option(current, roll.total),
    average,
  };
}

/** Whether a therapy can be bought; the reason is shown on the disabled button. */
export function therapyAvailability(
  kind: TherapyKind,
  balance: number | null,
  current: number,
  max: number,
): { cost: number; disabledReason: string | null } {
  const cost = THERAPY[kind].cost;
  if (balance === null) return { cost, disabledReason: 'Balance not loaded' };
  if (current >= max) return { cost, disabledReason: 'Humanity is already at its maximum' };
  if (balance < cost) return { cost, disabledReason: 'Insufficient funds' };
  return { cost, disabledReason: null };
}

export function installResultLine(h: HlInstallSummary): string {
  const how = h.choice === 'fixed' ? '' : ` (${h.choice})`;
  return `Humanity Loss ${h.total}${how}. Humanity ${h.humanity_before} -> ${h.humanity_after}, `
    + `EMP ${h.emp_before} -> ${h.emp_after}, maximum ${h.max_after}. ${TIER_LABEL[h.tier_after]}.`;
}

export function therapyResultLine(t: HumanityTherapyResult): string {
  const label = t.kind === 'standard' ? 'Standard' : 'Extreme';
  return `${label} therapy (${t.cost}eb): rolled ${t.dice.join(' + ')} = ${t.rolled}, restored ${t.restored}. `
    + `Humanity ${t.humanity_before} -> ${t.humanity_after} (maximum ${t.max}). Balance ${t.balance}eb.`;
}

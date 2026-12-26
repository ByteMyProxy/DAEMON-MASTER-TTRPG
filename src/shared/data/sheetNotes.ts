/**
 * The areas of the character sheet the player keeps (#487, Core Rulebook PDF p.121, p.451): addictions, housing,
 * Lifestyle and rent due, the structured lifepath (#490), plus the GM's maximum-HP override. Written only by `PATCH /api/characters/:id/sheet`.
 * Nothing is priced or charged here. Bounds are invented caps. Pure and Ajv-free, so the renderer can import it.
 */
import { HP_MAX_LIMIT } from '../rules/derived.js';
import { MAX_CHARACTER_MONEY } from '../schemas/moneyLimits.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { ownValue } from '../utils/rawObject.js';
import { readLifepath, type LifepathRecord } from './lifepath.js';

export const SHEET_LIMITS = Object.freeze({ addictions: 20, text: 100, rent: MAX_CHARACTER_MONEY, hpMax: HP_MAX_LIMIT });
export const SHEET_FIELDS = ['addictions', 'housing', 'lifestyle', 'rent_due_eb', 'hp_max_override', 'lifepath_record'] as const;
export const SHEET_ERRORS = Object.freeze({ INVALID: 'Invalid sheet fields', HP_MAX: 'Maximum HP does not match BODY and WILL' });

export interface SheetFields {
  addictions?: string[];
  housing?: string;
  lifestyle?: string;
  /** Rent due each month in eb, as the player noted it. */
  rent_due_eb?: number;
  hp_max_override?: number;
  lifepath_record?: LifepathRecord;
}
/** A change to the sheet: an absent key stays as stored, null (or empty text) clears it. */
export type SheetPatch = { [K in keyof SheetFields]?: SheetFields[K] | null };

const cleanText = (v: string): string => capCodePoints(stripInvisible(v.replace(/[\t\r\n]/g, ' ')).trim(), SHEET_LIMITS.text).trim();
const isWhole = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** One stored or patched value, cleaned; undefined when it is empty or not of the field's shape. */
function readField(field: typeof SHEET_FIELDS[number], v: unknown): SheetFields[keyof SheetFields] {
  switch (field) {
    case 'addictions': {
      if (!Array.isArray(v)) return undefined;
      const list = v.slice(0, SHEET_LIMITS.addictions).filter((s): s is string => typeof s === 'string').map(cleanText).filter(Boolean);
      return list.length > 0 ? list : undefined;
    }
    case 'housing':
    case 'lifestyle':
      return typeof v === 'string' ? cleanText(v) || undefined : undefined;
    case 'rent_due_eb':
      return isWhole(v, 0, SHEET_LIMITS.rent) ? v : undefined;
    case 'hp_max_override':
      return isWhole(v, 1, SHEET_LIMITS.hpMax) ? v : undefined;
    case 'lifepath_record':
      return readLifepath(v);
  }
}

/** The addictions a stored character has, cleaned. */
export const readAddictions = (data: object): string[] => (readField('addictions', ownValue(data, 'addictions')) as string[] | undefined) ?? [];

/** Sets or clears every sheet field `from` has (own keys only); `exact` also clears the fields it lacks. */
export function copySheetFields(from: object, to: object, exact: boolean): void {
  const target = to as Record<string, unknown>;
  for (const field of SHEET_FIELDS) {
    if (!Object.hasOwn(from, field)) {
      if (exact) delete target[field];
      continue;
    }
    const v = readField(field, ownValue(from, field));
    if (v === undefined) delete target[field];
    else target[field] = v;
  }
}

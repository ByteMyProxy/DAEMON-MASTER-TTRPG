/**
 * ModifierPicker form helpers (#468; pure). The picker holds catalog condition names plus one manual label/value
 * pair; these turn that state into the request list the server validates (the same `validateRequestModifiers`), and
 * resolve a client-side preview against the hydrated catalog rows. Error texts are the fixed MODIFIER_ERRORS only.
 */
import {
  MODIFIER_ERRORS,
  ModifierError,
  cleanModifierLabel,
  resolveSituational,
  validateRequestModifiers,
} from '@shared/dice/modifiers';
import type { RequestTerm, RollModifier } from '@shared/dice/modifiers';
import { dedupNameKey } from '@shared/types/gamedata';
import type { SituationalModifier } from '@shared/types/gamedata';

export interface ManualTermInput {
  label: string;
  value: string;
}

export interface ModifierPickerState {
  selected: string[];
  manual: ManualTermInput;
}

export const EMPTY_PICKER: ModifierPickerState = Object.freeze({ selected: [], manual: { label: '', value: '' } }) as ModifierPickerState;

/** Label used when the player types a manual value without a label (fixed text). */
export const MANUAL_DEFAULT_LABEL = 'Modifier';

export type TermsResult<T> = { ok: true; terms: T[] } | { ok: false; error: string };

const MANUAL_VALUE_RE = /^[+-]?\d{1,3}$/;

function errorText(err: unknown): string {
  return err instanceof ModifierError ? MODIFIER_ERRORS[err.code] : MODIFIER_ERRORS.INVALID;
}

/**
 * Selected condition names plus the manual pair -> the request list (validated). A blank manual pair is skipped; a
 * value without a label takes MANUAL_DEFAULT_LABEL; a label without a value, or a value that is not an integer, fails.
 */
export function buildRequestTerms(selectedNames: readonly string[], manual: ManualTermInput): TermsResult<RequestTerm> {
  const raw: unknown[] = selectedNames.map(name => ({ source: 'situational', name }));
  const label = manual.label.trim();
  const value = manual.value.trim();
  if (label !== '' || value !== '') {
    raw.push({
      source: 'manual',
      label: label === '' ? MANUAL_DEFAULT_LABEL : label,
      value: MANUAL_VALUE_RE.test(value) ? Number(value) : Number.NaN,
    });
  }
  try {
    return { ok: true, terms: validateRequestModifiers(raw) };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** Client-side preview (and the no-DV client roll): situational values from the hydrated catalog rows. */
export function previewTerms(terms: readonly RequestTerm[], rows: readonly SituationalModifier[]): TermsResult<RollModifier> {
  try {
    return { ok: true, terms: resolveSituational(terms, rows) };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** Picker options: catalog rows with a usable label, first per dedupNameKey (an empty list shows CatalogNotice). */
export function situationalOptions(rows: readonly SituationalModifier[]): { name: string; label: string; value: number }[] {
  const seen = new Set<string>();
  const out: { name: string; label: string; value: number }[] = [];
  for (const row of rows) {
    const label = cleanModifierLabel(row.name);
    if (label === null || typeof row.value !== 'number') continue;
    const key = dedupNameKey(row.name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: row.name, label, value: row.value });
  }
  return out;
}

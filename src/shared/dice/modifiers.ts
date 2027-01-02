/**
 * Roll modifiers (#468): every app-made roll takes named terms `{source, label, value}` instead of one summed number.
 * Pure and shared by the server routes, the renderer forms and the GM ROLL_REQUEST parser. The bounds below are
 * invented caps (not rules); fixed error texts only, the input is never echoed.
 */
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { dedupNameKey } from '../types/gamedata.js';
import type { SituationalModifier } from '../types/gamedata.js';
import { AIMED_SHOT_MODIFIER, EXCELLENT_QUALITY_MODIFIER, FEAR_PENALTY, INJURY_TERMS, WOUND_ACTION_PENALTY } from '../combat/rules.js';
import { GRAPPLE_PENALTY } from '../combat/grapple.js';

export type ModifierSource = 'situational' | 'manual' | 'gm' | 'aimed' | 'program' | 'wound' | 'quality' | 'luck' | 'cyberware' | 'gear' | 'grapple' | 'fear' | 'injury' | 'drug' | 'role';

export interface RollModifier {
  source: ModifierSource;
  label: string;
  value: number;
  /** Terms of one group do not stack: combineTerms keeps the lowest value (#470). */
  stack_group?: string;
}

/**
 * The fixed source set (also the chat.ts roll-context allowlist). `wound`, `quality` (#470), `luck` (#494), `cyberware` (#548), `gear` (#608), `grapple` (#526), `fear` (#626), `injury` (#532), `drug` (#612) and `role` (a Role Ability, #505) are server-derived:
 * `validateRequestModifiers` refuses them, and in a client-built chat roll context they are display-only claims.
 */
export const ROLL_MODIFIER_SOURCES: readonly ModifierSource[] = Object.freeze(['situational', 'manual', 'gm', 'aimed', 'program', 'wound', 'quality', 'luck', 'cyberware', 'gear', 'grapple', 'fear', 'injury', 'drug', 'role']);

const REQUEST_COUNT = 12;
const REQUEST_SUM = Object.freeze([-20, 20] as const);

/**
 * Server provider sources (#470): at most one term each per pool, added after the request terms are bounded, so a
 * server-built applied list (`applied_modifiers`, a PLAYER_ROLL fence, a chat roll context) is read under the applied
 * bounds below: the request bounds widened by these terms' extremes (aimed -8 + Mortally Wounded -4 + a Grapple -2, #526, + a lost Facedown -2, #626; Excellent +1,
 * a Booster stack of up to two `program` terms, #564, a Luck spend of up to two, #494,
 * up to six Critical Injuries, #532, up to three `drug` terms either way, #612, one `role` term, #505,
 * up to three `cyberware` terms and a Skill Chip on a skill check, #549, #550, or on an attack, #551; one on Initiative, #548).
 */
/** #612: what street drugs and addictions may add to one check. */
const DRUG_TERMS = 3;
const TERM_MAX = 10;
const PROVIDER_TERM_SOURCES: readonly ModifierSource[] = Object.freeze(['aimed', 'wound', 'quality', 'program', 'program', 'luck', 'luck', 'cyberware', 'cyberware', 'cyberware', 'cyberware', 'grapple', 'fear', 'role', ...Array<ModifierSource>(DRUG_TERMS).fill('drug'), ...Array<ModifierSource>(INJURY_TERMS).fill('injury')]);
const PROVIDER_MIN = AIMED_SHOT_MODIFIER + Math.min(WOUND_ACTION_PENALTY.serious, WOUND_ACTION_PENALTY.mortal) + GRAPPLE_PENALTY + FEAR_PENALTY - (INJURY_TERMS + DRUG_TERMS) * TERM_MAX;
const PROVIDER_MAX = EXCELLENT_QUALITY_MODIFIER + (9 + DRUG_TERMS) * TERM_MAX;

export const MODIFIER_LIMITS = Object.freeze({
  count: REQUEST_COUNT,
  value: Object.freeze([-TERM_MAX, TERM_MAX] as const),
  sum: REQUEST_SUM,
  label: 60,
  /** Applied (server-built) lists: request count + one term per provider source. */
  appliedCount: REQUEST_COUNT + PROVIDER_TERM_SOURCES.length,
  /** Applied (server-built) lists: request sum widened by the provider extremes. */
  appliedSum: Object.freeze([REQUEST_SUM[0] + PROVIDER_MIN, REQUEST_SUM[1] + PROVIDER_MAX] as const),
});

export const MODIFIER_ERRORS = Object.freeze({
  INVALID: 'Invalid modifiers',
  UNKNOWN_SITUATIONAL: 'Unknown situational modifier',
  LEGACY: 'modifier is replaced by modifiers',
} as const);

export type ModifierErrorCode = keyof typeof MODIFIER_ERRORS;

/** Fixed-text error; the server maps it to ValidationError(MODIFIER_ERRORS[code]). */
export class ModifierError extends Error {
  readonly code: ModifierErrorCode;
  constructor(code: ModifierErrorCode) {
    super(MODIFIER_ERRORS[code]);
    this.name = 'ModifierError';
    this.code = code;
  }
}

export type RequestTerm =
  | { source: 'manual'; label: string; value: number }
  | { source: 'gm'; label: string; value: number }
  | { source: 'situational'; name: string };

export interface ValidateRequestOptions {
  /** Accept `{source:'gm', label, value}` under the manual rules (#471: `POST /api/game/roll` only). */
  allowGm?: boolean;
}

/** Label input is bounded before NFKC (which can expand a code unit up to 18x). */
const LABEL_MAX_INPUT = 2000;
/** Catalog names are at most 200 characters (guard and schema). */
const NAME_MAX = 200;
const PROTO_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MANUAL_KEYS: ReadonlySet<string> = new Set(['source', 'label', 'value']);
/** `value`/`label` sent with a situational term are allowed and ignored (the catalog decides). */
const SITUATIONAL_KEYS: ReadonlySet<string> = new Set(['source', 'name', 'value', 'label']);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function ownKeysAllowed(o: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(o).every(k => allowed.has(k) && !PROTO_KEYS.has(k));
}

function inValueBounds(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= MODIFIER_LIMITS.value[0] && v <= MODIFIER_LIMITS.value[1];
}

function inSumBounds(n: number): boolean {
  return n >= MODIFIER_LIMITS.sum[0] && n <= MODIFIER_LIMITS.sum[1];
}

/** stripInvisible, trim, cap 60 code points, trim; '' or a non-string -> null. */
export function cleanModifierLabel(s: unknown): string | null {
  if (typeof s !== 'string') return null;
  const out = capCodePoints(stripInvisible(s.slice(0, LABEL_MAX_INPUT)).trim(), MODIFIER_LIMITS.label).trim();
  return out === '' ? null : out;
}

/**
 * Strict request validator (server routes, renderer forms). `undefined` -> []. Throws ModifierError('INVALID') on any
 * bad entry: non-array, more than 12 entries, unknown/derived source, extra or prototype-named own keys, a manual value
 * that is not an integer -10..10, a blank label, a blank or over-long situational name, the same situational name
 * twice, or a manual sum outside -20..20. With `allowGm` (#471, `/roll` only) a `gm` term follows the manual rules
 * (same keys, label cleaning, bounds, counted in the sum); without it a `gm` term is refused.
 */
export function validateRequestModifiers(
  input: unknown,
  { allowGm = false }: ValidateRequestOptions = {},
): RequestTerm[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > MODIFIER_LIMITS.count) throw new ModifierError('INVALID');
  const out: RequestTerm[] = [];
  const names = new Set<string>();
  let sum = 0;
  for (const entry of input) {
    if (!isRecord(entry)) throw new ModifierError('INVALID');
    const source = Object.hasOwn(entry, 'source') ? entry.source : undefined;
    if (source === 'manual' || (allowGm && source === 'gm')) {
      if (!ownKeysAllowed(entry, MANUAL_KEYS)) throw new ModifierError('INVALID');
      const label = cleanModifierLabel(entry.label);
      if (label === null || !inValueBounds(entry.value)) throw new ModifierError('INVALID');
      sum += entry.value;
      out.push({ source, label, value: entry.value });
    } else if (source === 'situational') {
      if (!ownKeysAllowed(entry, SITUATIONAL_KEYS)) throw new ModifierError('INVALID');
      const name = entry.name;
      if (typeof name !== 'string' || name.length > NAME_MAX || name.trim() === '') throw new ModifierError('INVALID');
      const key = dedupNameKey(name);
      if (names.has(key)) throw new ModifierError('INVALID');
      names.add(key);
      out.push({ source: 'situational', name });
    } else {
      throw new ModifierError('INVALID');
    }
  }
  if (!inSumBounds(sum)) throw new ModifierError('INVALID');
  return out;
}

/**
 * Lenient GM (LLM output) sanitizer: never throws. Non-array -> []. Only the first 12 entries are read; each is rebuilt
 * from exactly `{source:'gm', label, value}` (no spread of the input) and dropped when its label is blank or its value
 * is not an integer -10..10. When the kept sum is outside -20..20 every term is dropped.
 */
export function sanitizeGmModifiers(input: unknown): RollModifier[] {
  if (!Array.isArray(input)) return [];
  const out: RollModifier[] = [];
  for (const entry of input.slice(0, MODIFIER_LIMITS.count)) {
    if (!isRecord(entry)) continue;
    const label = Object.hasOwn(entry, 'label') ? cleanModifierLabel(entry.label) : null;
    const value = Object.hasOwn(entry, 'value') ? entry.value : undefined;
    if (label === null || !inValueBounds(value)) continue;
    out.push({ source: 'gm', label, value });
  }
  return inSumBounds(sumModifiers(out)) ? out : [];
}

/**
 * Resolve validated request terms against the catalog rows (Map by dedupNameKey, first row wins). A situational term
 * takes the row's value and cleaned name (S3: capped at 60 code points); a client value is never read. Unknown name ->
 * ModifierError('UNKNOWN_SITUATIONAL'); the same name twice or a resolved sum outside -20..20 -> ModifierError('INVALID').
 */
export function resolveSituational(terms: readonly RequestTerm[], rows: readonly SituationalModifier[]): RollModifier[] {
  const byKey = new Map<string, SituationalModifier>();
  for (const row of rows) {
    if (typeof row?.name !== 'string') continue;
    const key = dedupNameKey(row.name);
    if (!byKey.has(key)) byKey.set(key, row);
  }
  const out: RollModifier[] = [];
  const used = new Set<string>();
  for (const term of terms) {
    if (term.source !== 'situational') {
      out.push({ source: term.source, label: term.label, value: term.value });
      continue;
    }
    const key = dedupNameKey(term.name);
    if (used.has(key)) throw new ModifierError('INVALID');
    used.add(key);
    const row = byKey.get(key);
    const label = row ? cleanModifierLabel(row.name) : null;
    if (!row || label === null || !inValueBounds(row.value)) throw new ModifierError('UNKNOWN_SITUATIONAL');
    out.push({ source: 'situational', label, value: row.value });
  }
  if (!inSumBounds(sumModifiers(out))) throw new ModifierError('INVALID');
  return out;
}

/** Per stack_group keep only the lowest value (first on ties) at the group's first position; ungrouped terms pass. */
export function combineTerms(terms: readonly RollModifier[]): RollModifier[] {
  const lowest = new Map<string, RollModifier>();
  for (const t of terms) {
    if (t.stack_group === undefined) continue;
    const cur = lowest.get(t.stack_group);
    if (!cur || t.value < cur.value) lowest.set(t.stack_group, t);
  }
  if (lowest.size === 0) return [...terms];
  const out: RollModifier[] = [];
  const emitted = new Set<string>();
  for (const t of terms) {
    if (t.stack_group === undefined) { out.push(t); continue; }
    if (emitted.has(t.stack_group)) continue;
    emitted.add(t.stack_group);
    out.push(lowest.get(t.stack_group)!);
  }
  return out;
}

export function sumModifiers(terms: readonly RollModifier[]): number {
  let sum = 0;
  for (const t of terms) sum += t.value;
  return sum;
}

/** " (Aimed Shot -8)" behind a total, '' without terms. */
export const modifierNote = (terms: readonly RollModifier[] = []): string => (terms.length > 0 ? ` (${formatModifiers(terms)})` : '');

/** "Aimed Shot -8, Cover +2" (display text, React text only). */
export function formatModifiers(terms: readonly RollModifier[]): string {
  return terms.map(t => `${t.label} ${t.value > 0 ? `+${t.value}` : String(t.value)}`).join(', ');
}

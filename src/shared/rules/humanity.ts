/**
 * Humanity Loss rules (#292). Pure module: no I/O, RNG injected.
 *
 * - HL is preset at character creation; afterwards it is "determined by the dice in parentheses" (Core, cyberware
 *   intro). The preset equals the dice average (owner clarification); in play the player may take the average.
 * - EMP = tens digit of Humanity (Core PDF p.212); cyberpsychosis tiers on EMP (p.937).
 * - Therapy: standard 500eb 2d6, extreme 1000eb 4d6; maximum Humanity -2 per installed piece with HL > 0,
 *   -4 per borgware piece (p.920).
 */
import { defaultRng, rollDice, type RngFn } from '../dice/index.js';
import { canonicalCyberwareName } from '../utils/cyberware.js';
import { isMedicalGradeRow } from '../data/cyberwareCondition.js';

export const HUMANITY_MIN = -100;
export const HUMANITY_MAX = 100;
export const HL_PENDING_TTL_MS = 15 * 60_000;

const MAX_EXPR_LENGTH = 50;
const MAX_RECORD_DICE = 10;

export interface HlDice { count: number; sides: number; divisor: 1 | 2 | 3 | 4 }
export interface ParsedHl { expr: string; average: number; dice: HlDice | null }

// One anchored regex, no nested quantifiers. Groups:
//  1 leading N of "N (dice)" / "N (N/A)", 2-4 dice inside the parentheses (count, sides, divisor),
//  5-7 bare dice, 8 plain number.
const DICE = String.raw`(\d{1,2})d(\d{1,2})(?:\s*/\s*(\d))?(?:\s+round\s+up)?`;
const HL_RE = new RegExp(String.raw`^(?:(\d{1,3})\s*\(\s*(?:${DICE}|n/a)\s*\)|${DICE}|(\d{1,3}))$`, 'i');

function toDice(c: string, s: string, k: string | undefined): HlDice | null {
  const count = Number(c);
  const sides = Number(s);
  const divisor = k === undefined ? 1 : Number(k);
  if (count < 1 || count > 10 || sides < 2 || sides > 20) return null;
  if (divisor !== 1 && divisor !== 2 && divisor !== 3 && divisor !== 4) return null;
  // Stored rolls/averages are CHECKed to 0..HUMANITY_MAX (V34, readHlInstall): reject dice that could exceed it.
  if (Math.ceil((count * sides) / divisor) > HUMANITY_MAX) return null;
  return { count, sides, divisor };
}

/** Dice average: whole dice round down, divided dice round up (Assumption 8). */
function diceAverage(d: HlDice): number {
  const mean = (d.count * (d.sides + 1)) / 2;
  return d.divisor === 1 ? Math.floor(mean) : Math.ceil(mean / d.divisor);
}

/** Parse any catalog HL format; null for non-strings, garbage and out-of-range values. */
export function parseHumanityLoss(raw: unknown): ParsedHl | null {
  if (typeof raw !== 'string') return null;
  // SEC: length cap before the regex (no backtracking on long input).
  if (raw.length > MAX_EXPR_LENGTH * 2) return null;
  const expr = raw.trim();
  if (expr.length > MAX_EXPR_LENGTH) return null;
  if (expr === '') return { expr, average: 0, dice: null };
  const m = HL_RE.exec(expr);
  if (!m) return null;
  if (m[8] !== undefined) {
    const n = Number(m[8]);
    return n <= HUMANITY_MAX ? { expr, average: n, dice: null } : null;
  }
  if (m[5] !== undefined) {
    const dice = toDice(m[5], m[6], m[7]);
    return dice ? { expr, average: diceAverage(dice), dice } : null;
  }
  const lead = Number(m[1]);
  if (m[2] === undefined) {
    // "N (N/A)": no roll
    return lead <= HUMANITY_MAX ? { expr, average: lead, dice: null } : null;
  }
  const dice = toDice(m[2], m[3], m[4]);
  if (!dice) return null;
  // S5: the leading number counts only when the dice can produce it.
  const lo = Math.ceil(dice.count / dice.divisor);
  const hi = Math.ceil((dice.count * dice.sides) / dice.divisor);
  const average = lead >= lo && lead <= hi ? lead : diceAverage(dice);
  return { expr, average, dice };
}

export function humanityLossAverage(raw: unknown): number | null {
  return parseHumanityLoss(raw)?.average ?? null;
}

/** Same dice signature (count, sides, divisor); false when either side has no dice. */
export function sameHlDice(a: HlDice | null, b: HlDice | null): boolean {
  if (!a || !b) return false;
  return a.count === b.count && a.sides === b.sides && a.divisor === b.divisor;
}

export { canonicalCyberwareName };

/** Server roll. Divided dice round up. */
export function rollHumanityLoss(dice: HlDice, rng: RngFn = defaultRng): { dice: number[]; total: number } {
  const { rolls, total } = rollDice(dice.count, dice.sides, rng);
  return { dice: rolls, total: dice.divisor === 1 ? total : Math.ceil(total / dice.divisor) };
}

export type HlChoice = 'roll' | 'average' | 'fixed';
export interface HlInstallRecord { expr: string; choice: HlChoice; dice: number[]; rolled: number | null; total: number; at: string }

const HL_CHOICES: ReadonlySet<string> = new Set(['roll', 'average', 'fixed']);
const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function isHlTotal(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= HUMANITY_MAX;
}

/** item_data (object or JSON string) as a plain object, or null. */
function asObject(itemData: unknown): object | null {
  let v = itemData;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
}

function ownValue(o: object | null, key: string): unknown {
  return o && hasOwn(o, key) ? (o as { [k: string]: unknown })[key] : undefined;
}

/** `item_data.hl_install` when it is an own, well-formed record; null otherwise (untrusted input). */
export function readHlInstall(itemData: unknown): HlInstallRecord | null {
  const rec = asObject(ownValue(asObject(itemData), 'hl_install'));
  if (!rec) return null;
  const expr = ownValue(rec, 'expr');
  const choice = ownValue(rec, 'choice');
  const dice = ownValue(rec, 'dice');
  const rolled = ownValue(rec, 'rolled');
  const total = ownValue(rec, 'total');
  const at = ownValue(rec, 'at');
  if (typeof expr !== 'string' || expr.length > MAX_EXPR_LENGTH) return null;
  if (typeof choice !== 'string' || !HL_CHOICES.has(choice)) return null;
  if (!Array.isArray(dice) || dice.length > MAX_RECORD_DICE) return null;
  if (!dice.every(d => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 20)) return null;
  if (rolled !== null && !isHlTotal(rolled)) return null;
  if (!isHlTotal(total)) return null;
  if (typeof at !== 'string' || at.length > 64) return null;
  return { expr, choice: choice as HlChoice, dice: [...(dice as number[])], rolled, total, at };
}

/** A row `humanity_cost` usable as HL: finite 0-100, non-integers rounded up (A8). */
export function rowHumanityCost(itemData: unknown): number | null {
  const v = ownValue(asObject(itemData), 'humanity_cost');
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > HUMANITY_MAX) return null;
  return Math.ceil(v);
}

/** Display HL of one piece: hl_install.total, then humanity_cost, then the catalog average. */
export function pieceHl(itemData: unknown, catalogHl: unknown): number {
  return readHlInstall(itemData)?.total ?? rowHumanityCost(itemData) ?? humanityLossAverage(catalogHl) ?? 0;
}

export interface HlLookupEntry { humanity_loss: unknown; borgware: boolean }

/** Catalog lookup keyed by the canonical name (Map: prototype-safe). Duplicates: first HL wins, borgware if any. */
export function makeHumanityLossLookup(items: readonly unknown[]): (name: string) => HlLookupEntry | undefined {
  const map = new Map<string, HlLookupEntry>();
  let warned = false;
  for (const item of items) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const name = ownValue(item, 'name');
    if (typeof name !== 'string') continue;
    const key = canonicalCyberwareName(name);
    if (key === '') continue;
    const humanity_loss = ownValue(item, 'humanity_loss');
    const borgware = ownValue(item, 'type') === 'borgware';
    const prev = map.get(key);
    if (prev) {
      if (!warned && !sameHlDice(parseHumanityLoss(prev.humanity_loss)?.dice ?? null, parseHumanityLoss(humanity_loss)?.dice ?? null)) {
        console.warn('[humanity] duplicate catalog cyberware names with different Humanity Loss dice');
        warned = true;
      }
      map.set(key, { humanity_loss: prev.humanity_loss, borgware: prev.borgware || borgware });
    } else {
      map.set(key, { humanity_loss, borgware });
    }
  }
  return (name: string) => (typeof name === 'string' ? map.get(canonicalCyberwareName(name)) : undefined);
}

/**
 * HL and borgware class of installed rows (callers pass only `equipped = 1` rows). Catalog first when the canonical
 * name resolves (S3); otherwise hl_install.total, humanity_cost, the row's humanity_loss average, else 0.
 */
export function installedHlPieces(
  rows: readonly { item_name: unknown; item_data: unknown }[],
  lookup: (n: string) => HlLookupEntry | undefined,
): { hl: number; borgware: boolean }[] {
  return rows.map(row => {
    // Medical-grade replacement: no Humanity Loss (Core p.893), so not a piece for the maximum (#293).
    if (isMedicalGradeRow(row.item_name, row.item_data)) return { hl: 0, borgware: false };
    const entry = typeof row.item_name === 'string' ? lookup(row.item_name) : undefined;
    const catalogHl = entry ? humanityLossAverage(entry.humanity_loss) : null;
    if (entry && catalogHl !== null) return { hl: catalogHl, borgware: entry.borgware };
    // Catalog miss, or the catalog expression does not parse (install then charges the row's own HL, so use it here too).
    const data = asObject(row.item_data);
    const hl = readHlInstall(data)?.total ?? rowHumanityCost(data) ?? humanityLossAverage(ownValue(data, 'humanity_loss')) ?? 0;
    return { hl, borgware: entry ? entry.borgware || ownValue(data, 'type') === 'borgware' : ownValue(data, 'type') === 'borgware' };
  });
}

/** Base EMP x 10 minus 2 per installed piece with HL > 0 (4 for borgware). */
export function maxHumanity(baseEmp: number, pieces: readonly { hl: number; borgware: boolean }[]): number {
  let max = baseEmp * 10;
  for (const p of pieces) if (p.hl > 0) max -= p.borgware ? 4 : 2;
  return max;
}

export function effectiveEmp(humanity: number): number {
  return Math.max(0, Math.floor(humanity / 10));
}

export type CyberpsychosisTier = 'none' | 'borderline_dissociative' | 'borderline_cyberpsychosis' | 'cyberpsychosis' | 'extreme';

export function cyberpsychosisTier(humanity: number): CyberpsychosisTier {
  const emp = effectiveEmp(humanity);
  if (emp >= 3) return 'none';
  if (emp === 2) return 'borderline_dissociative';
  if (emp === 1) return 'borderline_cyberpsychosis';
  return humanity < 0 ? 'extreme' : 'cyberpsychosis';
}

export const THERAPY: { readonly standard: { cost: 500; dice: HlDice }; readonly extreme: { cost: 1000; dice: HlDice } } = {
  standard: { cost: 500, dice: { count: 2, sides: 6, divisor: 1 } },
  extreme: { cost: 1000, dice: { count: 4, sides: 6, divisor: 1 } },
};

/** Restore `rolled` Humanity, capped at the maximum; never lowers the current value. */
export function therapyResult(current: number, max: number, rolled: number): { after: number; restored: number } {
  const after = Math.max(current, Math.min(max, HUMANITY_MAX, current + rolled));
  return { after, restored: after - current };
}

/** The one Humanity validity rule (overlay, mirror, restore): finite number in [-100, 100]. */
export function isValidHumanity(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= HUMANITY_MIN && v <= HUMANITY_MAX;
}

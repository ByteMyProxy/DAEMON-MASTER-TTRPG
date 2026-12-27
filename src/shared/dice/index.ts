export type RngFn = (min: number, max: number) => number;

export interface DiceResult {
  rolls: number[];
  total: number;
}

export interface PoolResult {
  d10Roll: number;
  total: number;
  critical: boolean;     // renamed from isCriticalSuccess
  fumble: boolean;       // renamed from isCriticalFail
  explodingD10?: number; // renamed from explodingTotal — single extra d10 on crit (CPR: no chain)
  penaltyD10?: number;   // NEW — d10 subtracted on fumble (CPR: no narrative table)
}

export interface DamageResult {
  rolls: number[];
  total: number;
}

/** #789: where dice come from instead, given the bounds and a fresh roll; the server lets the dice of a Turn come back after an undo. */
export type DiceSource = (min: number, max: number, fresh: () => number) => number;
let source: DiceSource | null = null;
export function setDiceSource(next: DiceSource | null): void { source = next; }

/**
 * Default RNG: uniform integer in [min, max] from the platform CSPRNG (Node >= 19 and browsers expose
 * `globalThis.crypto`). Rejection sampling avoids modulo bias. Tests inject a seeded RngFn instead.
 */
export function defaultRng(min: number, max: number): number {
  const range = max - min + 1;
  if (!Number.isInteger(min) || !Number.isInteger(max) || range < 1 || range > 0x100000000) {
    throw new RangeError('defaultRng: min and max must be integers with 1 <= max - min + 1 <= 2^32');
  }
  return source ? source(min, max, () => fresh(min, range)) : fresh(min, range);
}

function fresh(min: number, range: number): number {
  const limit = Math.floor(0x100000000 / range) * range;
  const buf = new Uint32Array(1);
  let x: number;
  do {
    globalThis.crypto.getRandomValues(buf);
    x = buf[0];
  } while (x >= limit);
  return min + (x % range);
}

export function rollD10(rng: RngFn = defaultRng): number {
  return rng(1, 10);
}

export function rollD6(rng: RngFn = defaultRng): number {
  return rng(1, 6);
}

// B6: Defense-in-depth bounds — callers should apply tighter limits at call site.
// These caps prevent catastrophic array allocation from any future caller.
const ROLL_DICE_MAX_COUNT = 1000
const ROLL_DICE_MAX_SIDES = 10000

export function rollDice(count: number, sides: number, rng: RngFn = defaultRng): DiceResult {
  const safeCount = Math.min(Math.max(0, Math.floor(count)), ROLL_DICE_MAX_COUNT)
  const safeSides = Math.max(1, Math.min(Math.floor(sides), ROLL_DICE_MAX_SIDES))
  const rolls: number[] = [];
  for (let i = 0; i < safeCount; i++) {
    rolls.push(rng(1, safeSides));
  }
  return { rolls, total: rolls.reduce((sum, r) => sum + r, 0) };
}

/** What the die of a check counts (Core PDF p.130): a natural 10 adds one more d10, a natural 1 takes one away; `extra` is asked for then only. */
export function poolDie(d10: number, extra: () => number): number {
  if (d10 === 10) return d10 + extra();
  return d10 === 1 ? d10 - extra() : d10;
}

export function rollPool(stat: number, skill: number, modifier: number = 0, rng: RngFn = defaultRng): PoolResult {
  const d10Roll = rollD10(rng);
  let extra = 0;
  const die = poolDie(d10Roll, () => { extra = rollD10(rng); return extra; });
  const result: PoolResult = {
    d10Roll,
    total: stat + skill + die + modifier,
    critical: d10Roll === 10,
    fumble: d10Roll === 1,
  };
  if (result.critical) result.explodingD10 = extra;
  if (result.fumble) result.penaltyD10 = extra;
  return result;
}

export interface PercentileResult {
  tens: number;
  ones: number;
  /** 1-100; tens 0 and ones 0 read as 100. */
  total: number;
}

/**
 * Percentile roll (Core PDF p.23-24): two d10s read as tens and ones, each 0-9; 00 reads as 100.
 * Plain table roll: no critical or fumble.
 */
export function rollPercentile(rng: RngFn = defaultRng): PercentileResult {
  const tens = rng(0, 9);
  const ones = rng(0, 9);
  return { tens, ones, total: tens * 10 + ones || 100 };
}

/**
 * CPR: a Check succeeds only when it beats the DV ("If your Check is over that amount";
 * "If you beat the DV (Defender wins in a tie)"). A tie fails.
 */
export function checkAgainstDV(rollResult: number, dv: number): boolean {
  return rollResult > dv;
}

export function rollDamage(diceCount: number, sides: number = 6, rng: RngFn = defaultRng): DamageResult {
  const result = rollDice(diceCount, sides, rng);
  return { rolls: result.rolls, total: result.total };
}

// Standalone utility functions — operate on raw d10 values, NOT PoolResult fields.
// Kept unchanged; they do not use PoolResult.
export function isCriticalSuccess(d10Roll: number): boolean {
  return d10Roll === 10;
}

export function isCriticalFail(d10Roll: number): boolean {
  return d10Roll === 1;
}

// CPR: explodingRoll returns a single d10. One extra roll on natural 10, no further chaining.
// rollPool inlines this; explodingRoll is kept for external callers.
export function explodingRoll(rng: RngFn = defaultRng): number {
  return rollD10(rng);
}

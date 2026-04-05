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

function defaultRng(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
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

export function rollPool(stat: number, skill: number, modifier: number = 0, rng: RngFn = defaultRng): PoolResult {
  const d10Roll = rollD10(rng);
  const result: PoolResult = {
    d10Roll,
    total: stat + skill + d10Roll + modifier,
    critical: d10Roll === 10,
    fumble: d10Roll === 1,
  };

  // CPR: critical success = one extra d10 added, no flat bonus, no further chaining
  if (result.critical) {
    const extra = rollD10(rng);
    result.explodingD10 = extra;
    result.total += extra;
  }

  // CPR: critical failure = one extra d10 subtracted, no narrative fumble table
  if (result.fumble) {
    const penalty = rollD10(rng);
    result.penaltyD10 = penalty;
    result.total -= penalty;
  }

  return result;
}

export function checkAgainstDV(rollResult: number, dv: number): boolean {
  return rollResult >= dv;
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

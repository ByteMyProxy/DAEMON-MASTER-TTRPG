import { FUMBLE_TABLE, CRITICAL_SUCCESS_BONUS } from './tables.js';
import type { FumbleResult } from './tables.js';

export type RngFn = (min: number, max: number) => number;

export interface DiceResult {
  rolls: number[];
  total: number;
}

export interface PoolResult {
  d10Roll: number;
  total: number;
  isCriticalSuccess: boolean;
  isCriticalFail: boolean;
  explodingTotal?: number;
  fumbleResult?: FumbleResult;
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

export function rollDice(count: number, sides: number, rng: RngFn = defaultRng): DiceResult {
  const rolls: number[] = [];
  for (let i = 0; i < count; i++) {
    rolls.push(rng(1, sides));
  }
  return { rolls, total: rolls.reduce((sum, r) => sum + r, 0) };
}

export function rollPool(stat: number, skill: number, modifier: number = 0, rng: RngFn = defaultRng): PoolResult {
  const d10Roll = rollD10(rng);
  const result: PoolResult = {
    d10Roll,
    total: stat + skill + d10Roll + modifier,
    isCriticalSuccess: d10Roll === 10,
    isCriticalFail: d10Roll === 1
  };

  if (result.isCriticalSuccess) {
    const exploding = explodingRoll(rng);
    result.explodingTotal = exploding;
    result.total += exploding + CRITICAL_SUCCESS_BONUS;
  }

  if (result.isCriticalFail) {
    result.fumbleResult = applyFumble(d10Roll, rng);
    const fumblePenalty = rollD10(rng);
    result.total -= fumblePenalty;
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

export function isCriticalSuccess(d10Roll: number): boolean {
  return d10Roll === 10;
}

export function isCriticalFail(d10Roll: number): boolean {
  return d10Roll === 1;
}

export function explodingRoll(rng: RngFn = defaultRng, maxDepth: number = 100): number {
  let total = 0;
  let depth = 0;
  let roll: number;

  do {
    roll = rollD10(rng);
    total += roll;
    depth++;
  } while (roll === 10 && depth < maxDepth);

  return total;
}

export function applyFumble(d10Roll: number, rng: RngFn = defaultRng): FumbleResult {
  if (d10Roll !== 1) {
    return { description: 'No fumble', effect: 'Roll was not a 1' };
  }
  const fumbleRoll = rollD6(rng);
  return FUMBLE_TABLE[String(fumbleRoll)] ?? { description: 'Unknown fumble', effect: 'GM decides' };
}

export { FUMBLE_TABLE, CRITICAL_SUCCESS_BONUS } from './tables.js';
export type { FumbleResult } from './tables.js';

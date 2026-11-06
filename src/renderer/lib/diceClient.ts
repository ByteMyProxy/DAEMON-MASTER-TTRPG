import { rollPool, rollD10, rollDice, checkAgainstDV } from '@shared/dice/index.js';
import type { RngFn } from '@shared/dice/index.js';
import type { PlayerRollBlock } from '@shared/types/chat.js';

function cryptoRng(min: number, max: number): number {
  const range = max - min + 1;
  const limit = Math.floor(0x100000000 / range) * range;
  const buf = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value >= limit);
  return (value % range) + min;
}

export function rollSkillCheck(
  label: string,
  stat: number,
  skill: number,
  modifier: number,
  dv?: number,
): PlayerRollBlock {
  const result = rollPool(stat, skill, modifier, cryptoRng as RngFn);
  const extraPart = result.explodingD10 !== undefined
    ? `+crit(${result.explodingD10}) `
    : result.penaltyD10 !== undefined
    ? `-fumble(${result.penaltyD10}) `
    : '';
  return {
    label,
    expression: `1d10(${result.d10Roll}) ${extraPart}+ stat(${stat}) + skill(${skill}) + mod(${modifier})`,
    d10: result.d10Roll,
    stat,
    skill,
    modifier,
    total: result.total,
    dv,
    hit: dv !== undefined ? checkAgainstDV(result.total, dv) : undefined,
    crit: result.critical,
    fumble: result.fumble,
    explodingD10: result.explodingD10,
    penaltyD10: result.penaltyD10,
  };
}

export function rollFreeD10(): { value: number; crit: boolean; fumble: boolean } {
  const value = rollD10(cryptoRng as RngFn);
  return { value, crit: value === 10, fumble: value === 1 };
}

export function rollRawDice(label: string, count: number, sides: 6 | 10): PlayerRollBlock {
  const result = rollDice(count, sides, cryptoRng as RngFn);
  const isSingleD10 = count === 1 && sides === 10;
  const firstRoll = result.rolls[0] ?? 0;
  let total = result.total;
  let explodingD10: number | undefined;
  let penaltyD10: number | undefined;
  if (isSingleD10 && firstRoll === 10) {
    const extra = (cryptoRng as RngFn)(1, 10);
    explodingD10 = extra;
    total += extra;
  } else if (isSingleD10 && firstRoll === 1) {
    const penalty = (cryptoRng as RngFn)(1, 10);
    penaltyD10 = penalty;
    total -= penalty;
  }
  const suffix = explodingD10 !== undefined
    ? `+crit(${explodingD10})`
    : penaltyD10 !== undefined
    ? `-fumble(${penaltyD10})`
    : '';
  return {
    label,
    expression: `${count}d${sides}(${result.rolls.join('+')})${suffix} = ${total}`,
    d10: firstRoll,
    stat: 0,
    skill: 0,
    modifier: 0,
    total,
    crit: isSingleD10 ? firstRoll === 10 : false,
    fumble: isSingleD10 ? firstRoll === 1 : false,
    explodingD10,
    penaltyD10,
  };
}

export function serializePlayerRoll(block: PlayerRollBlock): string {
  return `<!--PLAYER_ROLL\n${JSON.stringify(block)}\nPLAYER_ROLL-->`;
}

import { rollPool, rollD10, rollDice, rollPercentile, checkAgainstDV } from '@shared/dice/index.js';
import type { RngFn } from '@shared/dice/index.js';
import type { PlayerRollBlock } from '@shared/types/chat.js';
import { cleanModifierLabel, sumModifiers } from '@shared/dice/modifiers.js';
import type { RollModifier } from '@shared/dice/modifiers.js';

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

/**
 * A skill check rolled in the client. `modifiers` are named terms (#468): their sum enters the pool and `modifier`;
 * the terms ride along for display. The expression stays numeric (labels never enter it, S1).
 */
export function rollSkillCheck(
  label: string,
  stat: number,
  skill: number,
  modifiers: readonly RollModifier[],
  dv?: number,
  rng: RngFn = cryptoRng,
): PlayerRollBlock {
  const modifier = sumModifiers(modifiers);
  const result = rollPool(stat, skill, modifier, rng);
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
    modifiers: modifiers.map(t => ({ source: t.source, label: t.label, value: t.value })),
    total: result.total,
    dv,
    hit: dv !== undefined ? checkAgainstDV(result.total, dv) : undefined,
    crit: result.critical,
    fumble: result.fumble,
    explodingD10: result.explodingD10,
    penaltyD10: result.penaltyD10,
  };
}

/**
 * A netrunning program or booster bonus as one named `program` term (#468; client-assigned, display only on the
 * server side). A zero or non-finite bonus gives no term. The number is never clamped (a bonus over 10 still counts
 * in the total; the chat roll-context sanitizer drops such a term from the GM context).
 */
export function programModifiers(name: unknown, value: number): RollModifier[] {
  if (!Number.isFinite(value) || value === 0) return [];
  return [{ source: 'program', label: cleanModifierLabel(name) ?? 'Program', value }];
}

export function rollFreeD10(): { value: number; crit: boolean; fumble: boolean } {
  const value = rollD10(cryptoRng as RngFn);
  return { value, crit: value === 10, fumble: value === 1 };
}

/** Raw dice count bounds (#471): netrunning damage passes an ICE-log count; 20 covers any CPR damage roll. */
const RAW_DICE_MAX_COUNT = 20;

/**
 * A raw roll of `count` d6 or d10 (table or damage roll). Raw dice never get check criticals (FAQ p.2: no criticals
 * for table rolls or Death Saves): the dice are summed, `crit`/`fumble` are false. `count` is clamped to 1-20.
 */
export function rollRawDice(label: string, count: number, sides: 6 | 10, rng: RngFn = cryptoRng): PlayerRollBlock {
  const n = Math.min(RAW_DICE_MAX_COUNT, Math.max(1, Number.isFinite(count) ? Math.floor(count) : 1));
  const result = rollDice(n, sides, rng);
  return {
    label,
    expression: `${n}d${sides}(${result.rolls.join('+')}) = ${result.total}`,
    d10: result.rolls[0] ?? 0,
    stat: 0,
    skill: 0,
    modifier: 0,
    total: result.total,
    crit: false,
    fumble: false,
  };
}

/**
 * A percentile roll (Core PDF p.23-24): tens and ones d10, 00 reads as 100. A table roll: `crit`/`fumble` are
 * explicitly false (the chat roll context requires both booleans).
 */
export function rollPercentileBlock(label: string, rng: RngFn = cryptoRng): PlayerRollBlock {
  const r = rollPercentile(rng);
  return {
    label,
    expression: `1d100(tens ${r.tens} ones ${r.ones}) = ${r.total}`,
    d10: r.ones,
    stat: 0,
    skill: 0,
    modifier: 0,
    total: r.total,
    crit: false,
    fumble: false,
    percentile: { tens: r.tens, ones: r.ones },
  };
}

export function serializePlayerRoll(block: PlayerRollBlock): string {
  return `<!--PLAYER_ROLL\n${JSON.stringify(block)}\nPLAYER_ROLL-->`;
}

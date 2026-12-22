import { rollD10, rollDice, rollPercentile } from '@shared/dice/index.js';
import type { RngFn } from '@shared/dice/index.js';
import type { PlayerRollBlock } from '@shared/types/chat.js';
import { MODIFIER_LIMITS, cleanModifierLabel } from '@shared/dice/modifiers.js';
import type { RequestTerm } from '@shared/dice/modifiers.js';

type ProgramTerm = Extract<RequestTerm, { source: 'program' }>;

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
 * A netrunning program or booster bonus as named `program` terms for a role-ability `/roll` (#468, #652). A zero or
 * non-finite bonus gives none; a bonus over 10 is split, since the server takes at most 10 per term.
 */
export function programModifiers(name: unknown, value: number): ProgramTerm[] {
  const label = cleanModifierLabel(name) ?? 'Program';
  const [min, max] = MODIFIER_LIMITS.value;
  const out: ProgramTerm[] = [];
  for (let left = Number.isFinite(value) ? value : 0; left !== 0 && out.length < MODIFIER_LIMITS.count;) {
    const part = Math.min(max, Math.max(min, left));
    out.push({ source: 'program', label, value: part });
    left -= part;
  }
  return out;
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

/** The chat fence of a roll. `<` and `>` are JSON-escaped, so no label can end the fence or open another one. */
export function serializePlayerRoll(block: PlayerRollBlock): string {
  const json = JSON.stringify(block).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `<!--PLAYER_ROLL\n${json}\nPLAYER_ROLL-->`;
}

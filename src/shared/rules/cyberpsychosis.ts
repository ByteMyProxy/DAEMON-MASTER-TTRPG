/**
 * Who plays a character with negative Humanity (#557, Core Rulebook PDF p.233): the GM, from below 0 until Humanity is a
 * positive number again. At exactly 0 the number does not say it, so a flag stands next to it; the two are always written and
 * copied together. Pure: server and renderer share it. Stored records are untrusted.
 */
import { cyberpsychosisTier, isValidHumanity, type CyberpsychosisTier } from './humanity.js';
import { asObject, ownValue } from '../utils/rawObject.js';

export const CONTROL_ERRORS = Object.freeze({ GM: 'The GM plays this character until their Humanity is above 0' });

/** Whether the GM plays this `characters.data` record. */
export function isGmControlled(raw: unknown): boolean {
  const record = asObject(raw);
  const humanity = ownValue(record, 'humanity');
  return isValidHumanity(humanity) && (humanity < 0 || (humanity === 0 && ownValue(record, 'gm_controlled') === true));
}

/** The record with its new Humanity: the one way to change it. */
export function withHumanity<T extends object>(record: T, humanity: number): T & { humanity: number; gm_controlled?: true } {
  const before = isGmControlled(record);
  const { gm_controlled: _old, ...rest } = record as T & { gm_controlled?: unknown };
  return { ...(rest as T), humanity, ...(humanity < 0 || (humanity === 0 && before) ? { gm_controlled: true as const } : {}) };
}

/** Humanity and flag of one record onto another (mutated). False when `from` has no valid Humanity; `to` is then left alone. */
export function copyHumanity(from: unknown, to: { humanity?: unknown; gm_controlled?: unknown }): boolean {
  const humanity = ownValue(asObject(from), 'humanity');
  if (!isValidHumanity(humanity)) return false;
  to.humanity = humanity;
  if (isGmControlled(from)) to.gm_controlled = true;
  else delete to.gm_controlled;
  return true;
}

export function clearHumanity(record: { humanity?: unknown; gm_controlled?: unknown }): void {
  delete record.humanity;
  delete record.gm_controlled;
}

/** What the GM reads; undefined while Empathy is 3 or more, or without a stored Humanity. `hasRow`: only a character with a row is handed over. */
export function cyberpsychosisForGM(record: unknown, hasRow: boolean): { tier: Exclude<CyberpsychosisTier, 'none'>; gm_controlled?: true } | undefined {
  const humanity = ownValue(asObject(record), 'humanity');
  if (!isValidHumanity(humanity)) return undefined;
  const tier = cyberpsychosisTier(humanity);
  if (tier === 'none') return undefined;
  return { tier, ...(hasRow && isGmControlled(record) ? { gm_controlled: true } : {}) };
}

/**
 * #593 (Core Rulebook PDF p.164): the windows of bulletproof glass of a vehicle. Pure, server and UI. A module of its own without the catalog:
 * the combat rules load it while the catalog's guards are still loading.
 */
import { asObject, ownValue } from '../utils/rawObject.js';

/** Server-only key on the Bulletproof Glass row: what each window has lost. */
export const WINDOWS_KEY = 'windows';
/** Every seat has a window of its own (the book counts neither): as many as a fight has places. */
export const WINDOWS_MAX = 30;
export const isWindow = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= WINDOWS_MAX;

/** What the windows have lost, by seat (untrusted): only whole numbers above 0, never more than there was. */
export type Lost = Readonly<Record<string, number>>;
export function readLost(value: unknown, max: number): Lost {
  const o = asObject(value);
  const out: Record<string, number> = {};
  for (let seat = 1; seat <= WINDOWS_MAX; seat++) {
    const lost = ownValue(o, String(seat));
    if (typeof lost === 'number' && Number.isInteger(lost) && lost > 0) out[String(seat)] = Math.min(max, lost);
  }
  return out;
}
export const windowLeft = ({ max, lost }: { max: number; lost?: Lost }, seat: number): number => Math.max(0, max - (ownValue(lost ?? null, String(seat)) as number | undefined ?? 0));
/** `window 2: 3/15`, only the damaged ones; null: all whole. */
export function windowsText({ max, lost }: { max: number; lost?: Lost }): string | null {
  const hit = Object.keys(lost ?? {}).filter((seat) => windowLeft({ max, lost }, Number(seat)) < max);
  return hit.length === 0 ? null : hit.map((seat) => `window ${seat}: ${windowLeft({ max, lost }, Number(seat))}/${max}`).join(', ');
}

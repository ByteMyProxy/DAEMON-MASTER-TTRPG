/**
 * The record of somebody's Critical Injuries (#530, Core PDF p.187-188): what they suffer now, and what of it is kept. Pure; shared by the
 * server and the UI.
 */
import type { ActiveCriticalInjury } from '../types/character.js';
import { injuryTitle } from './injuredParts.js';

/** Records kept for one combatant (an invented cap: as many as the two tables have rows). */
export const MAX_STORED_INJURIES = 22;

/** Suffered now, so never rolled again: also with a Quick Fix, or for a minute only. A healed one (Treatment) can come back. */
export const isSuffered = (injury: { treated?: unknown }): boolean => injury.treated !== true;

/** Whether one more fits; healed ones make room. */
export const canSuffer = (injuries: readonly { treated?: unknown }[]): boolean => injuries.filter(isSuffered).length < MAX_STORED_INJURIES;

/** The record with the new ones at its end; when it is full the oldest healed ones go, never one that is suffered. */
export function withInjuries(injuries: readonly ActiveCriticalInjury[], added: readonly ActiveCriticalInjury[]): ActiveCriticalInjury[] {
  const all = [...injuries, ...added];
  let over = all.length - MAX_STORED_INJURIES;
  return all.filter((i) => isSuffered(i) || over-- <= 0);
}

/** Their names with the side (#533) for a text, '' without any. */
export const injuryNames = (injuries: readonly { name: string; side?: unknown }[] | undefined): string => (injuries ?? []).map(injuryTitle).join(', ');

/** #533: what a hurt hand let go of, '' for nothing. */
export const fellText = (names: readonly string[] | undefined): string => (names && names.length > 0 ? `Drops: ${names.join(', ')}` : '');

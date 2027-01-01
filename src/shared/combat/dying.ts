/** #531 (Core Rulebook PDF p.187, p.189, p.223-224; FAQ p.3): Death Saves, death and being out for a minute. Pure, server and UI. */
import { asObject, ownValue } from '../utils/rawObject.js';
import { readLiving } from '../rules/living.js';

export const DEATH_CAUSES = ['death_save', 'silent_kill', 'vacuum', 'fall'] as const;
export type DeathCause = (typeof DEATH_CAUSES)[number];

/** Server-owned, on the world-state character: when they died and of what. A death of hunger is in the character's `living` (#618). */
export interface DeathRecord { at: string; cause: DeathCause }
/** Server-owned, on the world-state character: stabilized while nobody counted Rounds. In a fight the combatant's row has it (#526). */
export interface UnconsciousRecord { at: string; minutes: number }

/** How long somebody is out after a stabilization from Mortally Wounded (p.224). */
export const UNCONSCIOUS_MINUTES = 1;

export const DYING_ERRORS = {
  DEAD: 'The character is dead',
  THEY_ARE_DEAD: 'This combatant is dead',
  FINAL: 'The character is dead: only undoing the Turn it happened in or restoring a snapshot takes that back',
  DUE: 'A Death Save comes first: it is rolled at the start of the Turn',
  NOT_NOW: 'In a fight a Death Save is rolled once, at the start of the own Turn',
  HP: 'Death save requires 0 HP',
  DEFENSE: 'Neither a Defense nor a vehicle has a Death Save',
  NOT_OUT: 'The character is not Unconscious',
  IN_FIGHT: 'A fight counts the minute itself',
} as const;

/** What the character died of, or null. Untrusted input. */
export function deathOf(character: unknown): DeathCause | 'hunger' | null {
  const c = asObject(character);
  const dead = asObject(ownValue(c, 'dead'));
  if (dead) return DEATH_CAUSES.find((k) => k === ownValue(dead, 'cause')) ?? 'death_save';
  return readLiving(ownValue(c, 'living'))?.hunger?.failed ? 'hunger' : null;
}

export const DEATH_TEXT: Record<DeathCause | 'hunger', string> = {
  death_save: 'A Death Save failed.', silent_kill: 'Killed at once by a silent weapon.', hunger: 'Starved to death.', vacuum: 'Killed by the vacuum of space.', fall: 'Killed by a fall.',
};

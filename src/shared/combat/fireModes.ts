/**
 * Autofire and shotgun shells (#271), Suppressive Fire (#523), explosives (#524; Core Rulebook PDF p.174-175). Pure, server and UI. What a weapon can do is read from its live
 * catalog row (`alt_fire`); its Autofire DVs from the range table.
 */
import type { AttackArea } from './aimedShot.js';
import { isAimed } from './aimedShot.js';
import type { AttackKind } from './rules.js';
import { asObject, ownValue } from '../utils/rawObject.js';

/** What one burst takes out of the magazine. */
export const BURST_ROUNDS = 10;
export const AUTOFIRE_SKILL = 'Autofire';
/** Multiplied by how far the attack beat its DV, the weapon's Autofire number at most. */
export const AUTOFIRE_DICE = Object.freeze({ count: 2, sides: 6 } as const);
export const SHELL = Object.freeze({ dv: 13, dice: Object.freeze({ count: 3, sides: 6 } as const), range: 6 } as const);

/** #523, Suppressive Fire (p.175): as many rounds as a burst; no attack, but a roll against everybody it keeps down. */
export const SUPPRESSION = Object.freeze({ range: 25, skill: 'Concentration' } as const);

/** Attacks at everybody in an area: `POST /api/game/area-attack`. */
export const AREA_MODES = ['shell', 'suppressive', 'blast'] as const;
export type AreaMode = (typeof AREA_MODES)[number];

export const FIRE_ERRORS = {
  /** 400s */
  MODE: 'fire_mode must be autofire',
  RANGED: 'Only a ranged attack can use Autofire',
  AIMED: 'Autofire cannot be aimed',
  AREA_MODE: 'mode must be shell, suppressive or blast',
  TARGETS: 'targets must list 1 to 30 different combatants',
  BLAST_TARGETS: 'targets must list up to 30 different combatants, each with a cover_hp from 1 to 1000 when in cover',
  WEAPON: 'Say which weapon is fired',
  BLAST_KIND: 'attack_kind of a blast must be ranged or thrown',
  BLAST_ONLY: 'Grenades and rockets hit everybody in an area: attack with a blast',
  NO_BLAST: 'Only grenades and rockets explode',
  NO_DODGE: 'Nobody dodges Suppressive Fire',
  /** 409s */
  NO_AUTOFIRE: 'This weapon has no Autofire',
  NO_SUPPRESSIVE: 'This weapon has no Suppressive Fire',
  NOT_ON_FOOT: 'Neither a Defense nor a vehicle takes cover from Suppressive Fire',
  UNCONSCIOUS: 'Somebody Unconscious cannot get to cover from Suppressive Fire',
  NO_SHELLS: 'This weapon does not fire shotgun shells',
  SHELL_LOADED: 'A shotgun shell is loaded: it hits everybody in front, not one target',
  BLAST_WAITS: 'A blast that missed is waiting: say who it hits first',
  BLAST_GONE: 'That blast has already gone off',
  SLUG_LOADED: 'No shotgun shell is loaded: reload first',
} as const;

/** 409: a burst that takes more rounds than there are; an exotic may take its own number (#602). */
export const tooFewText = (rounds: number = BURST_ROUNDS): string => `This takes ${rounds} rounds in the magazine: reload first`;

/** `alt_fire` of a catalog row, for `weaponRowFacts`; anything unreadable is left out (#252). */
export function readAltFire(altFire: unknown): { autofire?: number; shells?: true; suppressive?: true } {
  const raw = asObject(altFire);
  const autofire = ownValue(raw, 'autofire');
  return {
    ...(typeof autofire === 'number' && Number.isInteger(autofire) && autofire >= 2 && autofire <= 10 ? { autofire } : {}),
    ...(ownValue(raw, 'shotgun_shell') === true ? { shells: true as const } : {}),
    ...(ownValue(raw, 'suppressive_fire') === true ? { suppressive: true as const } : {}),
  };
}

/** Why this attack cannot be a burst whatever the weapon is; null when it can. */
export function autofireProblem(kind: AttackKind, area: AttackArea): string | null {
  if (kind !== 'ranged') return FIRE_ERRORS.RANGED;
  return isAimed(area) ? FIRE_ERRORS.AIMED : null;
}

/** By how much the damage of a burst is multiplied. */
export const autofireTimes = (total: number, dv: number, max: number): number => Math.min(max, Math.max(1, total - dv));

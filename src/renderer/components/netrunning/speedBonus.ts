import type { ActiveProgram } from '@shared/types/netrun'

/** Speedy Gonzalvez raises the Netrunner's Speed by 2 while rezzed (Core Rulebook PDF p.204). */
export const SPEEDY_GONZALVEZ_SPEED_BONUS = 2

/**
 * Active SPEED bonus from rezzed Boosters (#411). It applies to the Black ICE encounter check, "Interface + any SPEED
 * bonus you have active + 1d10 vs. the Black ICE's SPEED + 1d10" (Core Rulebook PDF p.206), not to Slide.
 */
export function activeSpeedBonus(programs: readonly ActiveProgram[] | undefined): number {
  return (programs ?? []).some((p) => p.name === 'Speedy Gonzalvez' && p.status === 'rezzed')
    ? SPEEDY_GONZALVEZ_SPEED_BONUS
    : 0
}

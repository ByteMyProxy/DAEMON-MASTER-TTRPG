/**
 * Shields in an attack (#525, Core Rulebook PDF p.127, p.183, FAQ). Pure, shared by server and renderer. Whoever holds one with HP left is
 * behind cover, and may put it in the way of an attack they see coming instead of dodging: the shield takes all of it.
 */
import type { ShieldView } from '../types/combat.js';

export const SHIELD_ERRORS = {
  /** 400s */
  NOT_BOTH: 'Whoever puts a shield in the way neither dodges nor is behind other cover',
  /** 409s */
  NONE: 'The target has no shield in hand that can take a hit',
  BEHIND: 'Somebody behind a shield is in cover: Suppressive Fire does nothing to them',
  ONE: 'There is a shield in hand: drop it first',
  NO_HAND: 'The shield leaves no hand for this weapon: drop the shield first',
  NOT_CARRIED: 'That combatant has no shield',
  DEFENSE: 'Neither a Defense nor a vehicle holds a shield',
} as const;

/** The HP of an NPC's shield, as the GM enters them (invented bounds, those of the catalog's shields). */
export const NPC_SHIELD_HP = [1, 100] as const;

/** In hand and not broken: whoever holds it is in cover, and it can take a hit. */
export const shieldUp = (shield: ShieldView | null | undefined): shield is ShieldView => shield != null && shield.in_hand && (shield.kind === 'human' || shield.current > 0);

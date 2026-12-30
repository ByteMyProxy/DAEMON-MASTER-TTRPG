// #472: the fixed refusal texts of the player HP routes (`/damage`, `/heal`). The one copy: the
// routes throw them, and GM chat shows a route refusal only when its text is one of these values.
import { ENCOUNTER_ERRORS } from './combatants.js';
import { DYING_ERRORS } from './dying.js';

export const DAMAGE_ROUTE_ERRORS = {
  AMOUNT: 'amount must be an integer between 0 and 1000',
  HEAL_AMOUNT: 'amount must be an integer between 1 and 1000',
  LOCATION: 'location must be "head" or "body"',
  ATTACK_KIND: 'attack_kind must be one of: ranged, thrown, melee, martial_arts, brawling',
  NO_CHARACTER: ENCOUNTER_ERRORS.NO_CHARACTER,
  NO_SHIELD: 'No shield equipped',
  /** #526 */
  HUMAN_SHIELD: 'The hit is for the person held as a Human Shield: enter it on their row',
  /** #531 */
  DEAD: DYING_ERRORS.DEAD,
  /** #787 */
  ENEMY_TURN: 'The app rolls the attacks of this enemy itself, so this damage is not applied',
  SOURCE: 'source must be gm',
  /** A world-state write that fails the schema (the Ajv detail is logged server-side only). */
  WORLD_STATE: 'Invalid world state',
} as const;

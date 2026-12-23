import type { CyberpunkRole } from '../types/character.js';

/**
 * One line per role for the role picker (#479), in the app's own words: never book text (RTG Homebrew Content Policy).
 * `page` is the Core Rulebook PDF page of the role's description.
 */
export const ROLE_CONCEPTS: Record<CyberpunkRole, { concept: string; page: number }> = {
  Solo:      { concept: 'Combat professional, paid to win a fight or to keep a client alive.', page: 32 },
  Netrunner: { concept: 'Hacker who jacks in on site and turns the local systems against their owners.', page: 33 },
  Tech:      { concept: 'Hands-on builder who repairs, upgrades and invents gear.', page: 34 },
  Medtech:   { concept: 'Medic who keeps the crew breathing and their chrome working.', page: 35 },
  Media:     { concept: 'Investigator who digs up a story and gets the public to believe it.', page: 36 },
  Exec:      { concept: 'Company climber with a staff, a budget and a boss to please.', page: 37 },
  Lawman:    { concept: 'Badge carrier who keeps order and can radio for help.', page: 38 },
  Fixer:     { concept: 'Go-between who knows who has it, who wants it and what it costs.', page: 39 },
  Nomad:     { concept: 'Driver from a travelling family, with its vehicles to call on.', page: 40 },
  Rockerboy: { concept: 'Stage performer whose following can be turned into a movement.', page: 31 },
};

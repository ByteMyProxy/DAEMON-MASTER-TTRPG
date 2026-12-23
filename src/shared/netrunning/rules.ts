/** Interface rank, NET Action budget and jack-in kit (Core Rulebook PDF p.33, p.148, p.197-199). Pure; server and renderer. */
import { readCyberware, type CyberwareLookup, type CyberwareRowInput } from '../data/cyberwareInstall.js';
import { canonicalCyberwareName as canon } from '../utils/cyberware.js';

/** Every refusal here is a 409 with one of these fixed texts. */
export const NETRUN_ERRORS = {
  NOT_NETRUNNER: 'Only a Netrunner can jack in: Interface is their Role Ability.',
  RANK_MISSING: 'The character sheet has no Interface rank.',
  NO_NEURAL_LINK: 'Jacking in needs an installed, working Neural Link.',
  NO_PLUGS: 'Jacking in needs installed, working Interface Plugs.',
  NO_DECK: 'Jacking in needs a cyberdeck you own. With several, equip or pick one.',
  NO_NET_ACTIONS: 'No NET Actions left this Turn.',
  ALREADY_IN: 'You are already jacked in. Jack out first.',
} as const;

/** Shown when the kit has no viewer (`NetrunState.blind_in_meatspace`). */
export const BLIND_IN_MEATSPACE = 'No Virtuality Goggles: while jacked in you are as good as Unconscious in Meatspace.';

export const INTERFACE_RANK_MAX = 10;

/** The Interface rank of a character, or why there is none. Never a default (#252). */
export function interfaceRank(character: unknown): { rank: number } | { error: string } {
  const c = (typeof character === 'object' && character !== null ? character : {}) as { role?: unknown; role_ability_rank?: unknown };
  if (c.role !== 'Netrunner') return { error: NETRUN_ERRORS.NOT_NETRUNNER };
  const rank = c.role_ability_rank;
  return typeof rank === 'number' && Number.isInteger(rank) && rank >= 1 && rank <= INTERFACE_RANK_MAX
    ? { rank }
    : { error: NETRUN_ERRORS.RANK_MISSING };
}

/** NET Actions per Turn (Core PDF p.148, p.198): ranks 1-3, 4-6, 7-9 and 10. */
export function netActionsForRank(rank: number): number {
  if (rank <= 3) return 2;
  if (rank <= 6) return 3;
  if (rank <= 9) return 4;
  return 5;
}

/** The budget after `cost` NET Actions, or null when the Turn has not that many left. */
export function spendNetActions(remaining: number, cost = 1): number | null {
  return remaining >= cost ? remaining - cost : null;
}

export interface KitRow extends CyberwareRowInput {
  item_category: string;
}

const NEURAL_LINK = canon('Neural Link');
const PLUGS = canon('Interface Plugs');
/** Either one shows the NET over Meatspace. Without them the runner is as good as Unconscious there until they Jack Out (p.198). */
const VIEWERS = { gear: canon('Virtuality Goggles'), cyberware: canon('Virtuality') };

/**
 * The kit without the deck (deck ownership is `inventoryDeck` / `ownedDecks`): the first missing piece, and whether the
 * runner can see Meatspace while jacked in. A piece counts only while installed and working.
 */
export function netrunningKit(rows: readonly KitRow[], lookup: CyberwareLookup): { error: string | null; seesMeatspace: boolean } {
  const working = new Set(
    readCyberware(rows.filter((r) => r.item_category === 'cyberware'), lookup).filter((s) => s.working).map((s) => canon(s.name)),
  );
  const seesMeatspace = working.has(VIEWERS.cyberware)
    || rows.some((r) => r.item_category === 'gear' && canon(r.item_name) === VIEWERS.gear);
  const error = !working.has(NEURAL_LINK) ? NETRUN_ERRORS.NO_NEURAL_LINK : !working.has(PLUGS) ? NETRUN_ERRORS.NO_PLUGS : null;
  return { error, seesMeatspace };
}

/** #532: what a check involves, for the Critical Injuries that only count then. Pure. */
import { INVOLVES, isSense, openPenalties, type Involves } from '@shared/combat/injuryEffects';

export type OpenPenalty = ReturnType<typeof openPenalties>[number];

/** Ticked until the player says otherwise: what the GM said, else both senses, as the server takes it. */
export const involvedAtFirst = (said: readonly Involves[] | undefined): readonly Involves[] => said ?? INVOLVES.filter(isSense);

/** What the request says: of the penalties that were asked about what is ticked, of everything else what the GM said (it can matter to the opponent). */
export function involvesToSend(open: readonly OpenPenalty[], ticked: readonly Involves[] | null, said: readonly Involves[] | undefined): Involves[] | undefined {
  const asked = open.map((o) => o.involves);
  if (asked.length === 0) return said && [...said];
  const on = ticked ?? involvedAtFirst(said);
  return INVOLVES.filter((i) => (asked.includes(i) ? on.includes(i) : said?.includes(i)));
}

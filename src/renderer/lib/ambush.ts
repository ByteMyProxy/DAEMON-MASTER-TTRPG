/** #528: how the Combat window shows an ambush. Pure; the server rolls and decides. */
import { poolBreakdown } from '@/pages/combatHelpers';
import { AMBUSH_ERRORS, unseenOf } from '@shared/combat/ambush';
import type { AmbushResult, CombatantView, EncounterView } from '@shared/types/combat';

type Fight = Pick<EncounterView, 'ambush' | 'round' | 'combatants'>;

/** Whether this combatant senses nothing of an attack now. */
export const isUnseen = (encounter: Pick<EncounterView, 'ambush' | 'round'> | null, id: string | undefined): boolean =>
  id !== undefined && encounter !== null && unseenOf(encounter.ambush, encounter.round).includes(id);

/** Who can be on a side of an ambush: standing, on foot, and to hide also awake. */
export const canTakePart = (c: CombatantView, side: 'ambusher' | 'victim'): boolean => !c.defeated && c.defense_spot === null && !(side === 'ambusher' && c.unconscious);

const names = (ids: readonly string[], combatants: readonly CombatantView[]): string =>
  ids.flatMap((id) => combatants.find((c) => c.id === id)?.name.slice(0, 100) ?? []).join(', ');

/** What the ambush asks for now; '' once Initiative is rolled or without one. */
export function ambushLine({ ambush, round, combatants }: Fight): string {
  if (!ambush || round !== null) return '';
  if (ambush.alarm) return 'The ambush was noticed: roll Initiative.';
  if (ambush.held.length === 0) return 'Every attack from the ambush is made: roll Initiative.';
  return `Nobody noticed the ambush. One attack each before Initiative, which ${names(ambush.victims, combatants) || 'the victims'} cannot dodge or block: ${names(ambush.held, combatants)}. Roll Initiative when they are done.`;
}

/** Why this combatant cannot attack now, in the server's words; '' when nothing of an ambush is in the way. The server decides. */
export function ambushStops({ ambush, round }: Pick<EncounterView, 'ambush' | 'round'>, attacker: string | undefined, targets: readonly string[] | null): string {
  if (!ambush || round !== null || attacker === undefined) return '';
  if (!ambush.held.includes(attacker)) return ambush.held.length > 0 ? AMBUSH_ERRORS.NOT_YET : AMBUSH_ERRORS.ROLL_INITIATIVE;
  return targets && targets.length > 0 && !targets.some((id) => ambush.victims.includes(id)) ? AMBUSH_ERRORS.NOT_A_VICTIM : '';
}

export function ambushText({ alarm, rolls, noticed_by }: AmbushResult): string {
  const line = rolls.map((r) => `${r.name.slice(0, 100)} ${r.side === 'ambusher' ? 'Stealth' : 'Perception'} ${poolBreakdown(r, r.total)}`).join('; ');
  const who = rolls.filter((r) => noticed_by.includes(r.id)).map((r) => r.name.slice(0, 100)).join(', ');
  return `Ambush: ${alarm ? `noticed by ${who}` : 'nobody notices it'} (${line})`;
}

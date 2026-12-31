/** #540: what the player is asked before somebody goes into a Cryopump or a Cryotank. Pure; the server decides. */
import type { Chip } from '@/components/combat/board/Chips';
import { skillLookupFromMap, cleanCombatantSkills, cleanCombatantStats } from '@shared/combat/combatants';
import { STASIS_KINDS, STASIS_SKILL, type StasisKind } from '@shared/combat/stasis';
import type { StasisGearView } from '@shared/types/combat';

export interface DeviceChoice extends Chip<string> { kind: StasisKind }

/** The character's devices, then (`theirs`) one the NPC brings along, which the app does not count. */
export const deviceChoices = (gear: readonly StasisGearView[], theirs: boolean, brings: readonly StasisKind[] = STASIS_KINDS): DeviceChoice[] => [
  ...gear.map((g): DeviceChoice => ({
    value: g.item_id, kind: g.kind, label: g.name, sub: g.kind === 'pump' ? `${g.charges}/${g.max_charges} charges, no roll` : `${STASIS_SKILL} DV ${g.dv}`,
    off: g.broken ? 'Broken' : g.shorted ? 'Shorted out' : g.occupied ? 'In use' : g.kind === 'pump' && (g.charges ?? 0) < 1 ? 'No charge left' : undefined,
  })),
  ...(theirs ? brings.map((k): DeviceChoice => ({ value: k, kind: k, label: `Their own Cryo${k}`, sub: k === 'pump' ? 'no roll' : STASIS_SKILL })) : []),
];

export interface StasisAsk { tech: boolean; level: boolean }
/** Which numbers of an NPC are missing; a Cryopump has no roll. */
export const stasisAsk = (kind: StasisKind, npc: { stats: unknown; skills: unknown }): StasisAsk => ({
  tech: kind === 'tank' && cleanCombatantStats(npc.stats).TECH === undefined,
  level: kind === 'tank' && (skillLookupFromMap(cleanCombatantSkills(npc.skills))(STASIS_SKILL) ?? 0) < 1,
});

const whole = (text: string, lo: number, hi: number): number | undefined => (/^\d{1,2}$/.test(text.trim()) && Number(text) >= lo && Number(text) <= hi ? Number(text) : undefined);

/** Why it cannot be sent yet. `rank`: of their Medicine. */
export function stasisProblem(ask: StasisAsk, typed: { tech: string; level: string }, rank: number | null | undefined): string | null {
  const top = Math.min(10, rank ?? 10);
  if (ask.tech && whole(typed.tech, 1, 20) === undefined) return 'Their TECH is not known: type it, 1 to 20';
  return ask.level && whole(typed.level, 1, top) === undefined ? `The level of ${STASIS_SKILL} is not known: type it, 1 to ${top}` : null;
}

/** `device`: the row of one of the character's, or the kind of one the NPC brings. */
export const stasisBody = (device: string, operator: { combatant_id: string } | { treater_id: string }, ask: StasisAsk, typed: { tech: string; level: string }): Record<string, unknown> => ({
  ...(STASIS_KINDS.some((k) => k === device) ? { gear: device } : { item_id: device }), ...operator,
  ...(ask.tech ? { actor_tech: Number(typed.tech) } : {}), ...(ask.level ? { skill_level: Number(typed.level) } : {}),
});

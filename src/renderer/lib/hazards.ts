/** #537: how the Combat window names and offers the hazards that hurt every Turn. Pure; the server decides. */
import { deviceText } from '@shared/combat/stasis';
import { isVacuumLoss, type HazardName } from '@shared/combat/hazards';
import { STABILIZATION_LOST } from '@shared/combat/rules';
import type { CombatantView, HazardResult } from '@shared/types/combat';

type Exposed = Partial<Pick<CombatantView, 'burning' | 'hot_zone' | 'breath' | 'electric' | 'timed_penalties'>>;
export interface HazardChoice { key: string; label: string; body: { hazard: HazardName; level?: string; out_of_breath?: true } }

export const HAZARD_CHOICES: readonly HazardChoice[] = [
  { key: 'fire.mild', label: 'On fire: mild', body: { hazard: 'fire', level: 'mild' } },
  { key: 'fire.strong', label: 'On fire: strong', body: { hazard: 'fire', level: 'strong' } },
  { key: 'fire.deadly', label: 'On fire: deadly', body: { hazard: 'fire', level: 'deadly' } },
  { key: 'electrocution', label: 'Electrocuted (hits at once)', body: { hazard: 'electrocution' } },
  { key: 'drowning', label: 'Under water, holding their breath', body: { hazard: 'drowning' } },
  { key: 'drowning.now', label: 'Drowning: no breath left', body: { hazard: 'drowning', out_of_breath: true } },
  { key: 'vacuum', label: 'In space, holding their breath', body: { hazard: 'vacuum' } },
  { key: 'vacuum.now', label: 'In space: no breath left', body: { hazard: 'vacuum', out_of_breath: true } },
  { key: 'radiation.hot', label: 'In a radiation hot zone', body: { hazard: 'radiation', level: 'hot' } },
  { key: 'radiation.extreme', label: 'In an extremely hot zone', body: { hazard: 'radiation', level: 'extreme' } },
];

const ENDS: Readonly<Record<HazardName, string>> = { fire: 'Fire is out', electrocution: 'Away from the current', drowning: 'Has air again', vacuum: 'Has air again', radiation: 'Out of the hot zone' };

/** The hazards on somebody, each with what ends it. A fire is put out with an Action; the table can also say that it is out, but not inside a hot zone. */
export function activeHazards(c: Exposed): { hazard: HazardName; text: string; end: string | null }[] {
  const on = (hazard: HazardName, text: string, end: string | null = ENDS[hazard]) => ({ hazard, text, end });
  const taken = (c.timed_penalties ?? []).reduce((n, p) => (p.stat === 'INT' && isVacuumLoss(p) ? n + p.value : n), 0);
  const air = c.breath && (c.breath.rounds_left > 0 ? `${c.breath.vacuum ? 'In space' : 'Under water'}: ${c.breath.rounds_left} Rounds of breath left`
    : c.breath.vacuum ? `No air in space: BODY in HP at the start and ${c.breath.vacuum} off INT, REF and DEX at the end of each Turn${taken > 0 ? `, ${taken} so far` : ''}` : 'Drowning: BODY in HP at the start of each Turn');
  return [
    ...(c.burning ? [on('fire', `On fire (${c.burning} HP each Turn)`, c.hot_zone ? null : ENDS.fire)] : []),
    ...(c.hot_zone ? [on('radiation', `In a hot zone (${c.hot_zone} HP each Turn)`)] : []),
    ...(c.breath && air ? [on(c.breath.vacuum ? 'vacuum' : 'drowning', air)] : []),
    ...(c.electric ? [on('electrocution', `Electrocuted (${c.electric} each Turn)`)] : []),
  ];
}

const BEGINS: Readonly<Record<HazardName, string>> = { fire: 'is on fire', electrocution: 'is electrocuted', drowning: 'has no air', vacuum: 'is in space without air', radiation: 'is in a hot zone' };

export function hazardResultText({ name, hazard, hit }: HazardResult, ended: boolean): string {
  if (ended) return `${name}: ${ENDS[hazard].toLowerCase()}`;
  const did = hit?.device ? `: ${deviceText(hit.device)}` : hit?.damage && `: ${hit.damage.raw_damage} damage, ${hit.damage.penetrating_damage} through armor, HP ${hit.hp_after}${hit.stabilization_lost ? `, ${STABILIZATION_LOST}` : ''}`;
  return `${name} ${BEGINS[hazard]}${did ?? ''}`;
}

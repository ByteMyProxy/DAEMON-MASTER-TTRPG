/** #526: how the Combat window shows and offers a Grab, a Grapple and a Human Shield. Pure; the server decides. */
import { drivingText } from '@shared/combat/driving';
import { stasisLine } from '@shared/combat/stasis';
import { KNOCKED_OUT, loweredText, spText } from '@/lib/damageText';
import { STABILIZATION_LOST } from '@shared/combat/rules';
import { fireText, poolBreakdown, resistText } from '@/pages/combatHelpers';
import { activeHazards } from '@/lib/hazards';
import { druggedText } from '@shared/combat/doses';
import type { GrabGoal, GrappleAct } from '@shared/combat/grapple';
import { fellText, injuryNames } from '@shared/combat/injuries';
import type { CombatStatus, CombatantView, GrabResult, GrappleResult, HumanShieldHit } from '@shared/types/combat';
import { heldItems } from '@/pages/combatHelpers';

export const GOAL_LABELS: Readonly<Record<GrabGoal, string>> = { hold: 'Hold them (Grapple)', take: 'Take what they hold', break: 'Break the Grapple they hold' };
export const ACT_LABELS: Readonly<Record<GrappleAct, string>> = {
  choke: 'Choke (Action)', throw: 'Throw (Action)', human_shield: 'Human Shield (Action)', release: 'Let go (free)', drop_body: 'Drop the body (Action)',
};

/** #601: what failed checks against an EMP put out of order. */
export function outageText({ outage, kind }: Partial<Pick<CombatantView, 'outage' | 'kind'>>): string | false {
  if (!outage) return false;
  const [n, last] = [outage.reduce((sum, o) => sum + o.pieces, 0), Math.max(...outage.map((o) => o.last_round ?? 0))];
  return `EMP: ${n} ${n === 1 ? 'piece' : 'pieces'} ${kind === 'player' ? 'still to pick' : 'out of order'}${last > 0 ? ` (until the end of Round ${last})` : ''}`;
}

/** What is the matter with a combatant, as one line; '' for nothing. */
export function conditionLine(c: Pick<CombatantView, 'grapple' | 'prone' | 'unconscious' | 'can_move' | 'shield'> & Partial<Pick<CombatantView, 'asleep' | 'machine' | 'burning' | 'hot_zone' | 'breath' | 'electric' | 'drugged' | 'street_drugs' | 'stasis' | 'death_save_due' | 'no_action' | 'no_move' | 'outage' | 'kind' | 'driving'>>, nameOf: (id: string) => string): string {
  const g = c.grapple;
  const held = g && (g.role === 'attacker' ? `${g.human_shield ? 'Holds as a Human Shield:' : 'Holds'} ${nameOf(g.other)}` : `${g.human_shield ? 'Human Shield of' : 'Held by'} ${nameOf(g.other)}`);
  return [c.death_save_due && 'Death Save due', c.driving && drivingText(c.driving), held, c.shield?.kind === 'corpse' && `Behind a body (HP ${c.shield.current}/${c.shield.max})`, ...activeHazards(c).map((h) => h.text), druggedText(c.drugged), c.street_drugs?.length ? `On ${c.street_drugs.map((d) => d.name).join(', ')}` : '', c.prone && 'Prone', c.stasis ? stasisLine(c.stasis) : c.asleep ? 'Asleep' : c.unconscious && 'Unconscious', c.machine && 'Machine', outageText(c), c.no_action && 'Action lost to an injury', c.no_move ? 'no Move Action because of an injury' : c.can_move === false && !c.driving && 'cannot move'].filter(Boolean).join(' · ');
}

/** What the attacker can go for: what the target has in hand, then what the target took from them. */
export function grabItems(attacker: CombatantView, target: CombatantView, status: Pick<CombatStatus, 'weapons' | 'shields'> | null): { value: string; name: string }[] {
  const own = attacker.kind === 'player'
    ? [...(status?.weapons ?? []), ...(status?.shields ?? [])].filter((i) => i.taken_by === target.id).map((i) => ({ value: i.inventory_id, name: `${i.name} (your own)` }))
    : [
        ...(['ranged', 'melee'] as const).filter((k) => attacker.weapons?.[k].taken_by === target.id).map((k) => ({ value: `own:${k}`, name: `their own ${k} weapon` })),
        ...(attacker.shield?.taken_by === target.id ? [{ value: 'own:shield', name: 'their own shield' }] : []),
      ];
  return [...heldItems(target, status), ...own];
}

/** What a Grab between these two can be for. */
export function grabGoals(attacker: CombatantView, target: CombatantView | undefined, items: number): GrabGoal[] {
  if (!target) return [];
  return [
    ...(target.grapple?.role === 'attacker' ? ['break' as const] : []),
    ...(!attacker.grapple && !target.grapple ? ['hold' as const] : []),
    ...(items > 0 ? ['take' as const] : []),
  ];
}

/** What the attacker of a Grapple, or whoever holds a body, can do. */
export function grappleActs(c: Pick<CombatantView, 'grapple' | 'shield'>): GrappleAct[] {
  return [
    ...(c.grapple?.role === 'attacker' ? ['choke' as const, 'throw' as const, ...(c.grapple.human_shield || c.shield?.in_hand ? [] : ['human_shield' as const]), 'release' as const] : []),
    ...(c.shield?.kind === 'corpse' ? ['drop_body' as const] : []),
  ];
}

const cut = (name: string) => name.slice(0, 100);

export function grabText(r: GrabResult, attacker: string, target: string): string {
  const [a, t] = [cut(attacker), cut(target)];
  const done = !r.won ? `${t} gets away` : r.goal === 'hold' ? `${a} holds ${t}` : r.goal === 'break' ? 'the Grapple is broken' : `${a} takes: ${r.item ?? 'the item'}`;
  const against = r.opponent ? poolBreakdown(r.opponent, r.opponent.total) : 'no resistance';
  return `Grab, ${a} → ${t}: ${done} (${poolBreakdown(r.roll, r.roll.total)} vs ${against})`;
}

export function actText(r: GrappleResult, name: string, other: string): string {
  const [a, t] = [cut(name), cut(r.target?.name ?? other)];
  if (r.act === 'release') return `${a} lets go of ${t}`;
  if (r.act === 'drop_body') return `${a} drops the body`;
  if (r.act === 'human_shield') return `${a} holds ${t} in front as a Human Shield`;
  const hit = r.target ? `${r.target.damage} straight to HP (${r.target.hp_before} → ${r.target.hp_after})` : '';
  return [
    `${a} ${r.act === 'choke' ? 'chokes' : 'throws'} ${t}: ${hit}`,
    ...(r.act === 'throw' ? ['Prone, and out of the Grapple'] : []),
    ...(r.chokes ? [`Round ${r.chokes} of choking`] : []),
    ...(r.unconscious ? ['Unconscious'] : []),
    ...(r.target?.death_save_required ? ['Death Save required'] : []),
    ...(r.target?.stabilization_lost ? [STABILIZATION_LOST] : []),
  ].join('; ');
}

/** What the person in the way took; '' without one. */
export function humanShieldText(h: HumanShieldHit | undefined): string {
  if (!h) return '';
  const resisted = resistText(h);
  return [
    `${h.name} is in the way and takes the hit${h.damage?.armor_lowered ? `: ${loweredText(h.damage)}` : h.damage && !resisted ? `: ${h.damage.raw_damage} against ${spText(h.damage)}` : ''}`,
    ...(resisted ? [resisted] : []),
    `HP ${h.hp_before} → ${h.hp_after}`,
    ...(h.critical_injuries ? [`Critical Injury: ${injuryNames(h.critical_injuries)}`] : []),
    ...(h.dropped_by_injury ? [fellText(h.dropped_by_injury)] : []),
    ...(h.unconscious ? [KNOCKED_OUT] : []),
    ...(h.ignited ? [fireText(h.ignited)] : []),
    ...(h.death_save_required ? ['Death Save required'] : []),
    ...(h.stabilization_lost ? [STABILIZATION_LOST] : []),
  ].join('; ');
}

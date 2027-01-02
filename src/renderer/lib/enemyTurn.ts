/** #788: what the board shows of a Turn that the GM plays, in words and numbers. Pure. */
import { attackLogText, attackNumbers } from '@/lib/attackText';
import { attackOdds, oddsText, type Odds, type OwnFacts } from '@/lib/attackOdds';
import { hitDamageText, resultTag } from '@/lib/combatLog';
import { unitOf } from '@/lib/damageText';
import { grabText } from '@/lib/grapple';
import { aimText, ATTACK_KIND_LABELS, npcWeaponFor } from '@/pages/combatHelpers';
import { isAfraid } from '@shared/combat/facedown';
import { hitLocation } from '@shared/combat/aimedShot';
import { actionNow } from '@shared/combat/attackAction';
import { handsFree, isUnarmed, needsHurtHand, unarmedDice } from '@shared/combat/closeCombat';
import { attackSkillLevel, skillLookupFromMap } from '@shared/combat/combatants';
import { weaponRowFacts } from '@shared/combat/derivedStats';
import { actLine, type EnemyIntent, type EnemyReaction, type EnemyShot, type EnemyTurnView } from '@shared/combat/enemyTurn';
import { AUTOFIRE_DICE, AUTOFIRE_SKILL } from '@shared/combat/fireModes';
import { bandAt, rangeNamesOf, rangeRowFor } from '@shared/combat/rangeTable';
import { usesRange } from '@shared/combat/rules';
import type { CombatantView, EncounterView } from '@shared/types/combat';
import type { RangeTableRow, Weapon } from '@shared/types/gamedata';
import type { DefenseView } from '@shared/types/netrun';

/** One Turn of one combatant: a change of it is a new Turn. '' before Initiative and while nobody can act. */
export const turnKey = (view: EncounterView | null): string => (view && view.round !== null && view.active_combatant_id !== null ? `${view.id}/${view.round}/${view.active_combatant_id}` : '');

/** The NPC whose Turn it is, also when they died in it (#531). A Defense attacks by its own rules, so it is none. */
export function activeEnemy(view: EncounterView | null): CombatantView | undefined {
  if (!view || view.round === null) return undefined;
  return view.combatants.find((c) => c.id === view.active_combatant_id && c.kind === 'npc' && (!c.defeated || c.dead) && c.defense_spot == null);
}

/** Whether the GM can still play this Turn from its beginning. A Death Save that is due comes first (#531). */
export const canBegin = (view: EncounterView, enemy: CombatantView): boolean => (
  !view.enemy_turn && !view.blast && !enemy.dead && (enemy.death_save_due === true || (!enemy.unconscious && actionNow(enemy.turn_action, view.round) === null)));

/** An attack that waits for its target holds everything else back, whoever's Turn the window thinks it is. */
export const isWaiting = (view: EncounterView | null): boolean => view?.enemy_turn?.step === 'reaction';

const nameOf = (view: EncounterView, id: string | undefined): string => view.combatants.find((c) => c.id === id)?.name ?? '?';
/** The target as the player reads it. */
export function targetName(view: EncounterView, id: string | undefined): string {
  return view.combatants.find((c) => c.id === id)?.kind === 'player' ? 'you' : nameOf(view, id);
}

const weaponOf = (i: EnemyIntent): string => i.weapon ?? (i.kind ? ATTACK_KIND_LABELS[i.kind] : '');

export interface Catalog { weapons: readonly Weapon[]; ranges: readonly RangeTableRow[] }

function weaponFacts(intent: EnemyIntent, catalog: Catalog) {
  const row = intent.weapon === undefined ? undefined : catalog.weapons.find((w) => w.name === intent.weapon);
  return row && { row, facts: weaponRowFacts(null, row as unknown as Record<string, unknown>) };
}

/** What comes at the target: with what, from where, at what, how much it does and what stands against it. */
export function attackParts(view: EncounterView, turn: EnemyTurnView, catalog: Catalog): string[] {
  const { intent, shot } = turn;
  const [me, target] = [turn.by, intent.target].map((id) => view.combatants.find((c) => c.id === id));
  if (!intent.kind) return [];
  const dice = intent.burst ? `${AUTOFIRE_DICE.count}d${AUTOFIRE_DICE.sides} times the margin` : isUnarmed(intent.kind) ? unarmedDice(intent.kind, me?.stats.BODY, false) : weaponFacts(intent, catalog)?.facts.damage;
  const place = hitLocation(intent.area ?? 'body');
  const sp = target?.armor[place].current;
  const halved = intent.kind === 'melee' || intent.kind === 'martial_arts';
  return [
    `${weaponOf(intent)}${intent.burst ? ', a burst' : ''}`,
    intent.distance === undefined ? 'within reach' : `from ${intent.distance} m/yds`,
    ...(intent.area && intent.area !== 'body' ? [`aimed at the ${intent.area}`] : []),
    ...(intent.attacks === 2 ? [`attack ${shot} of 2`] : []),
    ...(dice ? [`${dice} damage${sp === undefined ? '' : ` against ${sp} SP${halved && sp > 0 ? ', halved' : ''}`}`] : []),
  ];
}

/** The chance that the attack hits when its target does this about it; the same plan as the server's. */
export function reactionOdds(view: EncounterView, turn: EnemyTurnView, reaction: EnemyReaction, catalog: Catalog, defenses: readonly DefenseView[], facts: OwnFacts): Odds | null {
  const { intent } = turn;
  const [me, target] = [turn.by, intent.target].map((id) => view.combatants.find((c) => c.id === id));
  if (!me || !target || !intent.kind) return null;
  const weapon = weaponFacts(intent, catalog);
  const skill = intent.burst ? AUTOFIRE_SKILL : intent.kind === 'ranged' ? weapon?.facts.skill : undefined;
  if (intent.kind === 'ranged' && skill === undefined) return { missing: 'The weapon is not in the catalog' };
  const row = weapon && usesRange(intent.kind) ? rangeRowFor(catalog.ranges, rangeNamesOf(weapon.row), intent.burst ? 'autofire' : 'single') : undefined;
  const dv = row && intent.distance !== undefined ? bandAt(row, intent.distance)?.dv ?? undefined : undefined;
  if (usesRange(intent.kind) && dv === undefined) return { missing: 'The range table does not say it' };
  return attackOdds(me, target, {
    attackKind: intent.kind, location: intent.area ?? 'body', dodge: reaction === 'dodge', interpose: reaction === 'shield', afraid: isAfraid(view.fears, me.id, [target.id]), modifiers: [], skill,
    level: attackSkillLevel(intent.kind, skill, skillLookupFromMap(me.skills)), quality: npcWeaponFor(me, intent.kind)?.quality,
    distance: intent.distance, mode: intent.burst ? 'autofire' : 'single', dv,
    hurtHand: weapon && needsHurtHand(weapon.facts, handsFree([], false, me.critical_injuries), me.stats.BODY ?? null, me.critical_injuries),
  }, view.combatants, defenses, facts);
}

export interface ReactionChoice { reaction: EnemyReaction; name: string; /** Why it is not possible; '' when it is. */ off: string; chance: string; note: string }

/** The choices of the target, with what each of them means. Against a Melee Attack somebody who can defends with a roll anyway: that is the first one. */
export function reactionChoices(view: EncounterView, turn: EnemyTurnView, catalog: Catalog, defenses: readonly DefenseView[], facts: OwnFacts): ReactionChoice[] {
  const { intent, reactions } = turn;
  const target = view.combatants.find((c) => c.id === intent.target);
  const shot = intent.kind !== undefined && usesRange(intent.kind);
  const roll = target?.kind === 'player' ? 'Their attack against your defense' : 'The attack against their defense';
  const choice = (reaction: EnemyReaction, name: string, possible: true | string | undefined): ReactionChoice => {
    if (possible !== true) return { reaction, name, off: possible ?? 'Not possible', chance: '', note: '' };
    const odds = reactionOdds(view, turn, reaction, catalog, defenses, facts);
    const text = odds && oddsText(odds);
    const chance = !text || text.chance === '—' ? '' : text.chance;
    const shield = target?.shield;
    const taken = shield?.kind ? `${shield.name} takes the hit instead` : `It takes the whole hit: ${shield?.current ?? '?'} HP left`;
    const numbers = !odds || !text ? '' : 'missing' in odds ? odds.missing
      : 'sure' in odds ? 'It lands' : 'bonus' in odds.against ? `${roll}: ${text.numbers}`
        : `${/^(\d|A natural)/.test(text.need) ? `The attacker needs ${text.need.replace(/^A/, 'a')}` : text.need}: ${text.numbers}`;
    return { reaction, name, off: '', chance, note: reaction === 'shield' ? [taken, ...(odds && 'against' in odds ? [numbers] : [])].join('. ') : numbers };
  };
  return [
    choice('none', shot ? 'Hold still' : 'Defend', true),
    ...(shot ? [choice('dodge', 'Dodge', reactions?.dodge)] : []),
    choice('shield', target?.shield?.kind ? 'Hold somebody in the way' : 'Take it on the shield', reactions?.shield),
  ];
}

/** What came of one attack, large: the player should see it without reading on. */
export function shotHeadline({ reaction, result: r }: EnemyShot, target: string): string {
  const you = target === 'you';
  const Name = you ? 'You' : target;
  if (!r.attack.hit) return reaction === 'dodge' ? `${Name} ${you ? 'dodge' : 'dodges'} it` : `Missed ${target}`;
  if (r.window) return `The bulletproof glass ${r.window.hp_after === 0 ? 'breaks' : 'holds'}`; // #593
  if (r.shield) return `${r.shield.name} ${r.shield.destroyed ? 'is destroyed' : 'took it'}`; // a stasis device too (#540)
  if (r.human_shield) return `${r.human_shield.name} took it`;
  const lost = r.hp_before - r.hp_after;
  if (r.vehicle?.destroyed) return `${Name} is Destroyed`; // #590
  if (lost > 0) return `${Name} ${you ? 'lose' : 'loses'} ${lost} ${unitOf(r)}`;
  return resultTag(r) === 'ARMOR HELD' ? 'The armor held' : `${Name} ${you ? 'are' : 'is'} hit`;
}

/** The numbers under the headline. */
export const shotNumbers = ({ result }: EnemyShot): string => [attackNumbers(result), hitDamageText(result)].filter(Boolean).join('. ');

export interface EnemyEntry { text: string; shot?: EnemyShot }

/** What the log gets of a Turn after the first `known` rolls of it: mechanics only, the words of the GM are in the chat. */
export function newEntries(view: EncounterView, turn: EnemyTurnView, known: { id: string; shots: number; grab: boolean } | null): EnemyEntry[] {
  const { intent } = turn;
  const seen = known?.id === turn.id ? known : null;
  const [me, target] = [nameOf(view, turn.by), nameOf(view, intent.target)];
  if (turn.grab) return seen?.grab ? [] : [{ text: grabText(turn.grab, me, target) }];
  if (intent.act !== 'attack' && intent.act !== 'grab') return seen ? [] : [{ text: actLine(intent, me, target) }];
  return turn.shots.slice(seen?.shots ?? 0).map((shot) => ({ shot, text: attackLogText(shot.result, me, target, weaponOf(intent), aimText(intent.area ?? 'body')) }));
}

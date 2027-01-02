/**
 * An enemy's Turn in steps (#787, epic #779). Pure, shared by server and renderer. The GM only says what an NPC tries; the app checks it, asks
 * whoever is attacked how they react, rolls, and lets the GM describe what came of it. `encounters.enemy_turn` holds the one Turn that is
 * going on; it counts only while that combatant is the active one of that Round, so nothing has to clear it.
 */
import type { CombatResult, CombatantView, GrabResult, NpcWeaponKind } from '../types/combat.js';
import type { RangeTableRow, Weapon } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue, parseJsonObject } from '../utils/rawObject.js';
import { areaProblem, hasWholeLeg, isAreaWeapon, isAimed } from './aimedShot.js';
import { isWreck, ridersOf, vehicleOf } from './vehicleTarget.js';
import { ATTACK_ERRORS, actionNow, attackRof, type Rof } from './attackAction.js';
import { wheelHands } from './driving.js';
import { canHold } from './closeCombat.js';
import { drugEffects } from './doses.js';
import { fellText, injuryNames } from './injuries.js';
import { attackSkillLevel, skillLookupFromMap } from './combatants.js';
import { weaponRowFacts } from './derivedStats.js';
import { limitProblem, type ShotLimits } from './exoticRules.js';
import { GRAPPLE_ERRORS } from './grapple.js';
import { bandAt, rangeNamesOf, rangeRowFor } from './rangeTable.js';
import { usesRange, woundState, type AttackKind } from './rules.js';

export const ENEMY_ACTS = ['attack', 'grab', 'get_up', 'clear_jam', 'pick_up', 'put_out', 'shield', 'other'] as const;
export type EnemyAct = (typeof ENEMY_ACTS)[number];
/** A throw, an area attack, a Special Move and what follows a Grab are set up by hand. */
export const ENEMY_KINDS = ['ranged', 'melee', 'brawling', 'martial_arts'] as const;
export type EnemyKind = (typeof ENEMY_KINDS)[number];
export const ENEMY_REACTIONS = ['none', 'dodge', 'shield'] as const;
export type EnemyReaction = (typeof ENEMY_REACTIONS)[number];
/** What an enemy may go for. */
const ENEMY_AREAS = ['body', 'head', 'leg', 'weak_point'] as const;
type EnemyArea = (typeof ENEMY_AREAS)[number];

export const ENEMY_LINE_MAX = 300;
export const ENEMY_STORY_MAX = 1500;
const DISTANCE_MAX = 10_000;

export const ENEMY_TURN_ERRORS = {
  /** 400s */
  REACTION: 'reaction must be none, dodge or shield',
  SHOT: 'shot must be 1 or 2',
  /** 409s: nothing happened, and the Turn can be played by hand */
  NOT_AN_ENEMY: 'It is not the Turn of an NPC',
  DEFENSE: 'A Defense attacks by its own rules: use its card',
  NETRUNNER: 'This Netrunner acts in the NET with their Turn',
  STARTED: 'This Turn has begun already',
  BUSY: 'The GM is already working on this Turn',
  USED: ATTACK_ERRORS.USED,
  OUT: GRAPPLE_ERRORS.UNCONSCIOUS,
  UNCLEAR: 'The GM did not give an action the app can use: try again or play this Turn by hand',
  NOT_POSSIBLE: 'The GM chose something this combatant cannot do now: try again or play this Turn by hand',
  OUT_OF_RANGE: 'The GM chose a target out of range of the weapon: try again or play this Turn by hand',
  /** The reaction */
  OPPOSED: 'Nobody dodges a Melee Attack: they defend against it with a roll anyway',
  NO_DODGE: 'A shot is dodged with REF 8 or more only',
  HURT: 'A Critical Injury keeps them from dodging',
  OPEN: 'Somebody is being attacked: say how they react first',
  STALE: 'This attack is over or was never made',
  NOT_ROLLED: 'There is nothing to tell yet',
  TOLD: 'The GM has told this already',
  TAKEN: 'This Turn is played by hand',
  /** 503 */
  GM_DOWN: 'The GM does not answer: try again or play this Turn by hand',
} as const;

export interface EnemyIntent {
  act: EnemyAct;
  /** Of an attack or a Grab. */
  target?: string;
  kind?: EnemyKind;
  weapon?: string;
  distance?: number;
  area?: EnemyArea;
  attacks?: 1 | 2;
  burst?: true;
  /** Which weapon is cleared or picked up. */
  which?: NpcWeaponKind;
  /** What the player reads before anything is rolled. */
  line: string;
}

export interface EnemyShot { reaction: EnemyReaction; result: CombatResult }

export interface EnemyTurn {
  id: string;
  by: string;
  round: number;
  /** `reaction`: attack number `shot` waits for the one it goes at; `story`: it is rolled and not yet told; `told`: only the end of the Turn is left. */
  step: 'reaction' | 'story' | 'told';
  intent: EnemyIntent;
  shot: 1 | 2;
  shots: EnemyShot[];
  grab?: GrabResult;
  story?: string;
  /** The chat message that tells this Turn. */
  message?: string;
}

/** What the target can do about the attack that waits: true, or why not. */
export interface EnemyReactions { dodge: true | string; shield: true | string }
export interface EnemyTurnView extends EnemyTurn { reactions?: EnemyReactions }

const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => list.find((x) => x === v);
const idOf = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' && v.length <= 100 ? v : undefined);
const wholeIn = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);

/** Of a name in the prompt. */
export const ENEMY_NAME_MAX = 100;

/** Text of the model as the player reads it: one paragraph of plain text, no tag and no fence. */
export function plainLine(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  // The brackets go last: NFKC in stripInvisible makes them from their full-width forms
  return capCodePoints(stripInvisible(raw.slice(0, max * 8).replace(/\s+/g, ' ')).replace(/[<>]/g, '').trim(), max).trim();
}

/** The stored Turn; null for none, or one that cannot be read. */
export function readEnemyTurn(json: unknown): EnemyTurn | null {
  const o = parseJsonObject(json);
  const i = asObject(ownValue(o, 'intent'));
  const [id, by, round, step] = [idOf(ownValue(o, 'id')), idOf(ownValue(o, 'by')), wholeIn(ownValue(o, 'round'), 1, Number.MAX_SAFE_INTEGER), oneOf(ownValue(o, 'step'), ['reaction', 'story', 'told'] as const)];
  const act = oneOf(ownValue(i, 'act'), ENEMY_ACTS);
  if (!id || !by || !round || !step || !act) return null;
  const [target, kind, weapon, area, which] = [idOf(ownValue(i, 'target')), oneOf(ownValue(i, 'kind'), ENEMY_KINDS), ownValue(i, 'weapon'), oneOf(ownValue(i, 'area'), ENEMY_AREAS), oneOf(ownValue(i, 'which'), ['ranged', 'melee'] as const)];
  const distance = wholeIn(ownValue(i, 'distance'), 0, DISTANCE_MAX);
  if ((act === 'attack' && (!target || !kind || (usesRange(kind) && distance === undefined))) || (act === 'grab' && !target)) return null;
  const raw = ownValue(o, 'shots');
  const shots = (Array.isArray(raw) ? raw.slice(0, 2) : []).flatMap((s): EnemyShot[] => {
    const e = asObject(s);
    const [reaction, result] = [oneOf(ownValue(e, 'reaction'), ENEMY_REACTIONS), asObject(ownValue(e, 'result'))];
    return reaction && result && asObject(ownValue(result, 'attack')) ? [{ reaction, result: result as unknown as CombatResult }] : [];
  });
  const [grab, story, message] = [asObject(ownValue(o, 'grab')), ownValue(o, 'story'), idOf(ownValue(o, 'message'))];
  return {
    id, by, round, step, shot: ownValue(o, 'shot') === 2 ? 2 : 1, shots,
    intent: {
      act, line: plainLine(ownValue(i, 'line'), ENEMY_LINE_MAX),
      ...(target ? { target } : {}), ...(kind ? { kind } : {}), ...(typeof weapon === 'string' && weapon ? { weapon: weapon.slice(0, 200) } : {}),
      ...(distance === undefined ? {} : { distance }), ...(area ? { area } : {}), ...(act === 'attack' ? { attacks: ownValue(i, 'attacks') === 2 ? 2 as const : 1 as const } : {}),
      ...(ownValue(i, 'burst') === true ? { burst: true as const } : {}), ...(which ? { which } : {}),
    },
    ...(grab ? { grab: grab as unknown as GrabResult } : {}), ...(typeof story === 'string' && story ? { story: capCodePoints(story, ENEMY_STORY_MAX) } : {}), ...(message ? { message } : {}),
  };
}

// ── What an NPC can do ─────────────────────────────────────────────────────

/** A weapon of the catalog an NPC can attack one target with. */
export interface EnemyWeapon { name: string; kind: NpcWeaponKind; rof: Rof; hands?: 1 | 2; range?: RangeTableRow; burst?: RangeTableRow; /** #602 */ limits?: ShotLimits }

/** The weapons of the catalog that need nothing the app would have to ask: dice, for a gun an entry of the range table, and no area. */
export function enemyWeapons(weapons: readonly Weapon[], ranges: readonly RangeTableRow[]): EnemyWeapon[] {
  const seen = new Set<string>();
  return weapons.flatMap((w): EnemyWeapon[] => {
    const facts = weaponRowFacts(null, w as unknown as Record<string, unknown>);
    if (seen.has(w.name) || facts.damage === undefined || (facts.kind !== 'ranged' && facts.kind !== 'melee') || facts.shell_only || facts.limits?.autofire_only) return []; // #598: shells hit an area; #602: played by hand
    const common = { name: w.name, kind: facts.kind, rof: attackRof(facts.kind, facts.rof), ...(facts.hands ? { hands: facts.hands } : {}) };
    if (facts.kind === 'melee') { seen.add(w.name); return [common]; }
    const range = rangeRowFor(ranges, rangeNamesOf(w));
    if (!range || facts.skill === undefined || isAreaWeapon('ranged', range.weapon)) return [];
    seen.add(w.name);
    const burst = facts.autofire === undefined ? undefined : rangeRowFor(ranges, rangeNamesOf(w), 'autofire');
    return [{ ...common, range, ...(burst ? { burst } : {}), ...(facts.limits ? { limits: facts.limits } : {}) }];
  });
}

export interface EnemyTarget { id: string; name: string; /** #590 */ vehicle?: true; legs: boolean; player: boolean; note: string }
export interface EnemyOptions {
  acts: EnemyAct[];
  /** The kinds of attack that are possible, and with what; a weapon the NPC was seen with is the only one of its kind. */
  kinds: Partial<Record<EnemyKind, EnemyWeapon[]>>;
  targets: EnemyTarget[];
  grabs: string[];
  jammed: NpcWeaponKind[];
  dropped: NpcWeaponKind[];
}

const WOUNDS = { full: 'unhurt', light: 'lightly wounded', serious: 'seriously wounded', mortal: 'mortally wounded' } as const;

function noteOf(c: CombatantView): string {
  const notes = [c.hp ? WOUNDS[woundState(c.hp.current, c.hp.max)] : '', c.prone ? 'prone' : '', c.stasis ? 'in a stasis device that takes the hits' : c.asleep ? 'asleep' : c.unconscious ? 'unconscious' : '', c.grapple ? (c.grapple.role === 'attacker' ? 'holds somebody' : 'is held') : '', ...drugEffects(c).map((e) => `drugged: ${e}`), c.burning !== null ? 'on fire' : '', c.hot_zone !== null ? 'in a radiation hot zone' : '', c.breath ? (c.breath.rounds_left > 0 ? 'holding their breath' : 'without air') : '', c.electric ? 'being electrocuted' : '', c.must_take_cover ? 'must take cover' : '', c.defense_spot !== null || c.machine ? 'a machine' : '', c.trauma_team ? 'of Trauma Team' : ''];
  return notes.filter((n) => n !== '').join(', ');
}

const named = (c: CombatantView): string => plainLine(c.name, ENEMY_NAME_MAX);
/** #590: of a vehicle: what is left of it, and who is in it. */
function vehicleNote(v: CombatantView, all: readonly CombatantView[]): string {
  const riders = ridersOf(v.id, all).slice(0, 10).map((r) => `${named(r)}${r.outside ? ' on top of it' : ''}`);
  return ['a vehicle', `${v.hp!.current} of ${v.hp!.max} SDP`, v.vehicle!.moving ? 'moving' : 'standing still', ...(v.vehicle!.cloaked ? ['hidden by its cloak'] : []), riders.length > 0 ? `with it: ${riders.join(' and ')}` : 'nobody in it'].join(', ');
}
const inside = (c: CombatantView, all: readonly CombatantView[]): string => {
  const v = vehicleOf(c, all);
  return v ? (c.outside ? `is on top of ${named(v)}` : `sits in ${named(v)}, ${c.glass ? `behind bulletproof glass with ${c.glass.left} HP` : 'which is no cover'}`) : '';
};

/** What the active NPC can do now. `handFree`, `taken`: what the server knows about their hands and about what somebody took from them. */
export function enemyOptions(me: CombatantView, others: readonly CombatantView[], weapons: readonly EnemyWeapon[], known: { handFree: boolean; /** #533: the ones there are, whatever they hold. */ arms: number; taken: (by: string | undefined) => boolean; /** Whether the catalog has a weapon of that name. */ inCatalog?: (name: string) => boolean }): EnemyOptions {
  const arms = me.weapons;
  // #542: Trauma Team goes for neither their client nor each other
  // #590: nobody spends a Turn on a wreck
  const listed = others.filter((c) => c.id !== me.id && !c.defeated && c.hp !== null && !isWreck(c) && !(me.trauma_team && (c.kind === 'player' || c.trauma_team)));
  const targets = listed.map((c): EnemyTarget => ({ id: c.id, name: c.name, legs: c.defense_spot === null && hasWholeLeg(c.critical_injuries), player: c.kind === 'player', ...(c.vehicle ? { vehicle: true as const } : {}), note: c.vehicle ? vehicleNote(c, [me, ...others]) : [noteOf(c), inside(c, others)].filter(Boolean).join(', ') }));
  const kinds: EnemyOptions['kinds'] = {};
  const armed = (kind: NpcWeaponKind): EnemyWeapon[] => {
    if (!arms || arms[kind].jammed || arms[kind].dropped || arms[kind].none) return [];
    const usable = weapons.filter((w) => w.kind === kind && canHold(w, Math.min(known.arms, me.grapple === null ? 2 : 1) - wheelHands(me.driving), me.stats.BODY ?? null)
      && limitProblem(w.limits, { mode: 'single', aimed: false, body: me.stats.BODY, mounted: me.mounted === true }) === null); // #602
    const own = arms[kind].name;
    if (me.trauma_team && own === undefined) return []; // what they carry is known
    if (own === undefined) return usable;
    // one of the catalog that is not offered (an area, no damage, #598) is played by hand; a name nobody knows says nothing
    return weapons.some((w) => w.kind === kind && w.name === own) || known.inCatalog?.(own) ? usable.filter((w) => w.name === own) : usable;
  };
  if (targets.length > 0) {
    if (me.stats.REF !== undefined && armed('ranged').length > 0) kinds.ranged = armed('ranged');
    if (me.stats.DEX !== undefined) {
      if (armed('melee').length > 0) kinds.melee = armed('melee');
      if (me.stats.BODY !== undefined) {
        kinds.brawling = [];
        if (attackSkillLevel('martial_arts', undefined, skillLookupFromMap(me.skills)) >= 1) kinds.martial_arts = [];
      }
    }
  }
  const grabs = me.stats.DEX !== undefined && known.handFree && me.grapple === null
    ? listed.filter((c) => c.grapple === null && c.defense_spot === null && !c.stasis && (c.stats.DEX !== undefined || c.unconscious)).map((c) => c.id) : [];
  const which = (test: (w: NonNullable<typeof arms>['ranged']) => boolean) => (['ranged', 'melee'] as const).filter((k) => arms !== null && test(arms[k]));
  const jammed = which((w) => w.jammed && !w.dropped);
  const dropped = which((w) => w.dropped === true && !known.taken(w.taken_by));
  const shield = me.shield && !me.shield.kind && !me.shield.in_hand && me.shield.current > 0 && !known.taken(me.shield.taken_by);
  return {
    acts: [
      ...(Object.keys(kinds).length > 0 ? ['attack' as const] : []), ...(grabs.length > 0 ? ['grab' as const] : []), ...(me.prone ? ['get_up' as const] : []),
      ...(jammed.length > 0 ? ['clear_jam' as const] : []), ...(dropped.length > 0 ? ['pick_up' as const] : []),
      ...(me.burning !== null && me.hot_zone === null && me.defense_spot === null ? ['put_out' as const] : []), ...(shield ? ['shield' as const] : []), 'other',
    ],
    kinds, targets, grabs, jammed, dropped,
  };
}

/** Whether the Turn still has its whole Action. */
export const actionLeft = (me: CombatantView, round: number | null): boolean => actionNow(me.turn_action, round) === null;

// ── What the GM answers ────────────────────────────────────────────────────

/** Targets as the GM knows them: A, B, ... Z, A2, ... A name in the prompt never decides who is hit. */
export const letterOf = (index: number): string => `${String.fromCharCode(65 + (index % 26))}${index < 26 ? '' : Math.floor(index / 26) + 1}`;

/**
 * The GM's answer (untrusted) as an intent, or a fixed text. `letters` are those of the question, `options` what is possible by now. What only
 * weakens the attack is left out silently (a burst or a second attack the weapon does not have); everything else wrong is refused.
 */
export function readIntent(raw: unknown, letters: ReadonlyMap<string, string>, options: EnemyOptions, me: string): EnemyIntent | string {
  const o = asObject(raw);
  const act = oneOf(ownValue(o, 'act'), ENEMY_ACTS);
  if (!act) return ENEMY_TURN_ERRORS.UNCLEAR;
  if (!options.acts.includes(act)) return ENEMY_TURN_ERRORS.NOT_POSSIBLE;
  const said = plainLine(ownValue(o, 'line'), ENEMY_LINE_MAX);
  const withLine = (intent: Omit<EnemyIntent, 'line'>): EnemyIntent => ({ ...intent, line: said || plainLine(actLine(intent, me, options.targets.find((t) => t.id === intent.target)?.name ?? ''), ENEMY_LINE_MAX) });
  if (act === 'clear_jam' || act === 'pick_up') {
    const list = act === 'clear_jam' ? options.jammed : options.dropped;
    return withLine({ act, which: oneOf(ownValue(o, 'which'), list) ?? list[0] });
  }
  if (act !== 'attack' && act !== 'grab') return withLine({ act });

  const letter = ownValue(o, 'target');
  const id = typeof letter === 'string' ? letters.get(letter.trim().toUpperCase()) : undefined;
  if (id === undefined) return ENEMY_TURN_ERRORS.UNCLEAR;
  const target = options.targets.find((t) => t.id === id);
  if (!target) return ENEMY_TURN_ERRORS.NOT_POSSIBLE;
  if (act === 'grab') return options.grabs.includes(id) ? withLine({ act, target: id }) : ENEMY_TURN_ERRORS.NOT_POSSIBLE;

  const kind = oneOf(ownValue(o, 'kind'), ENEMY_KINDS);
  if (!kind) return ENEMY_TURN_ERRORS.UNCLEAR;
  const list = options.kinds[kind];
  if (!list) return ENEMY_TURN_ERRORS.NOT_POSSIBLE;
  const area = oneOf(ownValue(o, 'area'), ENEMY_AREAS) ?? 'body';
  if (areaProblem(area, { vehicle: target.vehicle ? {} : undefined }) !== null) return ENEMY_TURN_ERRORS.NOT_POSSIBLE; // #590
  if (area === 'leg' && !target.legs) return ENEMY_TURN_ERRORS.NOT_POSSIBLE;
  const twice = ownValue(o, 'attacks') === 2 && !isAimed(area);
  if (kind === 'brawling' || kind === 'martial_arts') return withLine({ act, target: id, kind, area, attacks: twice ? 2 : 1 });

  const named = ownValue(o, 'weapon');
  const listed = (name: string): string => plainLine(name, ENEMY_NAME_MAX).toLowerCase(); // as the GM has read it
  const key = plainLine(named, ENEMY_NAME_MAX * 3).toLowerCase();
  // The name as listed, or with the note that stood behind it; left out, the only weapon there is. Another name would not fit the line.
  const weapon = list.find((w) => listed(w.name) === key) ?? list.find((w) => key.startsWith(`${listed(w.name)} (`)) ?? (list.length === 1 && key === '' ? list[0] : undefined);
  if (!weapon || (isAimed(area) && weapon.limits?.no_aimed)) return ENEMY_TURN_ERRORS.NOT_POSSIBLE;
  const burst = ownValue(o, 'burst') === true && weapon.burst !== undefined && !isAimed(area);
  const rest = { act, target: id, kind, weapon: weapon.name, area, attacks: twice && !burst && weapon.rof === 2 ? 2 as const : 1 as const, ...(burst ? { burst: true as const } : {}) };
  if (kind === 'melee') return withLine(rest);
  const distance = wholeIn(ownValue(o, 'distance'), 0, DISTANCE_MAX);
  if (distance === undefined) return ENEMY_TURN_ERRORS.UNCLEAR;
  const band = bandAt((burst ? weapon.burst : weapon.range)!, distance);
  return band && band.dv !== null ? withLine({ ...rest, distance }) : ENEMY_TURN_ERRORS.OUT_OF_RANGE;
}

/** What somebody does in the app's own words: read when the GM said nothing about it, and what the combat log says (#788). */
export function actLine(intent: Omit<EnemyIntent, 'line'>, me: string, target: string): string {
  const lines: Record<EnemyAct, string> = {
    attack: `${me} attacks ${target}${intent.weapon ? ` with ${intent.weapon}` : ''}${intent.distance === undefined ? '' : ` from ${intent.distance} m/yds`}.`,
    grab: `${me} grabs for ${target}.`, get_up: `${me} gets up.`, clear_jam: `${me} clears a jam.`, pick_up: `${me} picks up a weapon.`,
    put_out: `${me} puts out the fire.`, shield: `${me} takes a shield in hand.`, other: `${me} holds back.`,
  };
  return lines[intent.act];
}

// ── What came of it ────────────────────────────────────────────────────────

const KIND_WORDS: Record<AttackKind, string> = { ranged: 'a shot', thrown: 'a throw', melee: 'a melee attack', brawling: 'a Brawling attack', martial_arts: 'a Martial Arts attack' };

function shotFacts({ reaction, result: r }: EnemyShot, intent: EnemyIntent, target: string): string {
  const what = `${intent.burst ? 'a burst' : KIND_WORDS[intent.kind!]}${intent.area === 'head' ? ' at the head' : intent.area === 'leg' ? ' at the leg' : intent.area === 'weak_point' ? ' at a weak point' : ''}`;
  const unit = r.vehicle ? 'SDP' : 'HP';
  const tried = reaction === 'dodge' ? `, ${target} tried to dodge` : reaction === 'shield' ? `, ${target} held something in the way` : '';
  const out: string[] = [];
  if (!r.attack.hit) out.push(reaction === 'dodge' ? 'it missed: they got out of the way' : 'it missed');
  else if (r.window) out.push(`it hit the bulletproof glass${r.window.hp_after === 0 ? ', which breaks' : ', which holds'}, nobody was hurt`); // #593
  else if (r.shield) out.push(`it hit what was in the way (${plainLine(r.shield.name, 100)})${r.shield.destroyed ? ', which is destroyed' : ''}, nobody was hurt`);
  else if (r.human_shield) out.push('it hit the person held in the way');
  else if (r.resist?.disables && r.resist.passed === false) out.push(`it hit: an EMP puts ${r.resist.disables} of ${target}'s pieces out of order for a minute`);
  else if (r.resist && r.resist.passed) out.push(`it hit, and ${target} resisted what it does`);
  else if (r.gm_effect) out.push('it hit; this weapon deals no damage, so what it does is still to be said');
  else if (r.damage?.armor_lowered) out.push(`it hit: nobody is hurt, and the armor goes from SP ${r.damage.armor_sp} to SP ${r.damage.sp_after_ablation}`); // #603
  else if (r.damage && r.damage.penetrating_damage + (r.damage.bonus_damage ?? 0) > 0) out.push(`it hit and hurt${r.damage.armor_ignored ? ', straight through the armor' : ''}: ${r.hp_before} ${unit} to ${r.hp_after} ${unit}`);
  else out.push('it hit, and the armor stopped it');
  if (r.critical_injuries) out.push(`Critical Injury: ${injuryNames(r.critical_injuries)}`);
  if (r.aimed_injury) out.push(`Critical Injury: ${injuryNames([r.aimed_injury])}`);
  if (r.ignited) out.push(`${target} is on fire`);
  if (r.unconscious) out.push(`${target} is Unconscious at 1 HP`); // #603
  if (r.dropped_by_injury) out.push(fellText(r.dropped_by_injury));
  if (r.vehicle?.destroyed && r.hp_before > 0) out.push(`${target} is Destroyed: it cannot move`);
  else if (r.attack.hit && !r.vehicle && r.hp_before > 0 && r.hp_after <= 0) out.push(`${target} is Mortally Wounded at 0 HP, but not dead`);
  if (r.weapon_jammed) out.push('the weapon jammed');
  return `${what}${tried}: ${out.join('; ')}.`;
}

/** The finished rolls in words: what the GM tells, and what the player reads when the GM does not answer. */
export function turnFacts(turn: EnemyTurn, me: string, target: string): string {
  const { intent, shots, grab } = turn;
  if (grab) return `${me} grabbed for ${target}: ${grab.won ? `${target} is held now` : `${target} broke free`}.`;
  if (shots.length === 0) return intent.line;
  return `${me} attacked ${target}${intent.weapon ? ` with ${intent.weapon}` : ''}. ${shots.map((s, i) => `${shots.length > 1 ? `Attack ${i + 1}: ` : ''}${shotFacts(s, intent, target)}`).join(' ')}${intent.attacks === 2 && shots.length === 1 ? ' There was only this one attack: no second one was made.' : ''}`;
}

/** Whether a second attack of the same Action follows: at somebody still up, with an Action that has one left. */
export const goesOn = (turn: EnemyTurn, result: CombatResult, me: CombatantView): boolean =>
  turn.intent.attacks === 2 && turn.shot === 1 && result.hp_after > 0 && !result.unconscious && result.weapon_jammed !== true && actionNow(me.turn_action, turn.round)?.more === true;

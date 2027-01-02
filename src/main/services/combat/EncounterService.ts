/**
 * #272 (plan .omc/02_plans/resolved/issue-272.md Phase 2): the encounter entity (`encounters`, `encounter_combatants`,
 * schema v42). One active encounter per campaign; its player row holds no stats/HP/armor (it resolves live from the
 * world-state character), NPC rows hold their own.
 *
 * Every method is synchronous (better-sqlite3), so CombatService can call them from inside its atomic units and the
 * test-only `beforeUnit` hook can flip state through this service without an `await`. `withNpcTarget` runs one
 * `db.transaction`; a `db.transaction` opened inside it (e.g. by `patch` or `end` from that hook) becomes a savepoint
 * of the outer transaction (better-sqlite3 nesting), so it commits or rolls back with it.
 *
 * Every combatant query is scoped by campaign through `encounters.campaign_id` and the active status; NPC-column
 * writes carry `AND kind = 'npc'`. Errors are fixed text; Ajv text and row data are never echoed.
 *
 * #469 (plan .omc/02_plans/resolved/issue-469.md Phase 2, schema v43): Initiative and the turn state. Every turn method
 * runs in one `db.transaction` with no `await`; every turn UPDATE is scoped by the encounter id resolved from the
 * campaign inside that transaction and bumps `turn_version` in the same statement. `rng` is always a method parameter
 * (default CSPRNG), never request data or module state.
 */
import { readGroups, storedGroups, type StoredGroup } from '../../../shared/combat/encounterGroup.js';
import { callView, readCall, teamRole, type TraumaCall } from '../../../shared/combat/traumaCall.js';
import { policeView, readPolice, type PoliceCall } from '../../../shared/combat/corpPolice.js';
import { STASIS_ERRORS, type Stasis } from '../../../shared/combat/stasis.js';
import { DYING_ERRORS } from '../../../shared/combat/dying.js';
import { INJURY_ERRORS } from '../../../shared/combat/injuredParts.js';
import { cannotDodge } from '../../../shared/combat/injuryEffects.js';
import { spendLuck } from '../rolls/luckPool.js';
import { LUCK_ERRORS } from '../../../shared/rules/luck.js';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import type { DatabaseService } from '../database/sqlite.js';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import { parseJsonObject, ownValue } from '../../../shared/utils/rawObject.js';
import { stripInvisible, capCodePoints } from '../../../shared/utils/displayText.js';
import {
  COMBATANT_LIMITS, DODGE_MIN_REF, ENCOUNTER_ERRORS, INITIATIVE_LIMITS, TURN_ERRORS, cleanCombatantSkills, cleanCombatantStats,
} from '../../../shared/combat/combatants.js';
import { MAX_STORED_INJURIES } from '../../../shared/combat/injuries.js';
import { KIT_ERRORS } from '../../../shared/data/vehicleKit.js';
import { DRIVING_ERRORS, topIn, withTop, type Driving } from '../../../shared/combat/driving.js';
import { boardProblem, freeSeat, isBoosted, isWreck, type GlassView, markIn, VEHICLE_TARGET_ERRORS, vehicleKey, withRiders, type VehicleMark } from '../../../shared/combat/vehicleTarget.js';
import { windowLeft } from '../../../shared/data/vehicleWindows.js';
import type { Gauge, WindowHit } from '../../../shared/data/vehicleState.js';
import { VEHICLE_LIMITS } from '../../../shared/data/catalogGuards.js';
import { DEFENSE_ERRORS } from '../../../shared/netrunning/defenses.js';
import { AID_ERRORS, initiativeRef, nextInQueue, queueOrder, settleInitiativeTies } from '../../../shared/combat/rules.js';
import { ROUNDS_PER_MINUTE, type QueueEntry } from '../../../shared/combat/rules.js';
import { FIRE_ERRORS } from '../../../shared/combat/fireModes.js';
import { EXOTIC_ERRORS } from '../../../shared/combat/exoticRules.js';
import { MOVE_ERRORS, readTurnLog, turnOver, withFaced, withHit, withUsed, type SpecialMoveId, type TurnLog } from '../../../shared/combat/specialMoves.js';
import { FACEDOWN_LIMITS, fearPairs } from '../../../shared/combat/facedown.js';
import { FacedownStore } from './FacedownStore.js';
import { AMBUSH_ERRORS, notYet, readAmbush, unseenOf, without, withoutHeld, type AmbushState } from '../../../shared/combat/ambush.js';
import { ENEMY_TURN_ERRORS, readEnemyTurn, type EnemyTurn } from '../../../shared/combat/enemyTurn.js';
import { MAGAZINE_ERRORS } from '../../../shared/data/magazine.js';
import { blastView, readBlast, type WaitingBlast } from '../../../shared/combat/blast.js';
import { ATTACK_ERRORS, OTHER_ACTION, actionNow, nextAttack, readTurnAction, type Rof, type TurnAction } from '../../../shared/combat/attackAction.js';
import { TOP_SPOT } from '../../../shared/netrunning/defenses.js';
import { ARMOR_PENALTY_RANGE, WEAPON_QUALITIES, effectiveStat } from '../../../shared/combat/derivedStats.js';
import type { WeaponQuality } from '../../../shared/combat/derivedStats.js';
import type { Drugged } from '../../../shared/combat/doses.js';
import { FLASH_ERRORS } from '../../../shared/rules/drugEffects.js';
import type { ActiveDrug } from '../../../shared/rules/streetDrugs.js';
import { breathLeft, diceText, HAZARD_ERRORS, withoutVacuum, withVacuum } from '../../../shared/combat/hazards.js';
import { addTimedPenalties, readTimedPenalties, type TimedPenalty } from '../../../shared/combat/timedPenalties.js';
import { defaultRng, rollPool } from '../../../shared/dice/index.js';
import type { RngFn } from '../../../shared/dice/index.js';
import { sumModifiers } from '../../../shared/dice/modifiers.js';
import type { RollModifier } from '../../../shared/dice/modifiers.js';
import { MODIFIER_PROVIDERS, buildAppliedModifiers, checkedProviderTerm } from '../rolls/modifierPipeline.js';
import type { ModifierContext, ModifierRegistry } from '../rolls/modifierPipeline.js';
import { validateNewCombatant, validatePatchCombatant } from '../../../shared/schemas/encounter.js';
import type { CombatantInput } from '../../../shared/schemas/encounter.js';
import type { ArmorSpChange, CombatantArmor, CombatantView, EncounterView, InitiativeRoll, NpcWeaponKind, NpcWeapons, ShieldInterposeResult, ShieldView } from '../../../shared/types/combat.js';
import type { ActiveCriticalInjury } from '../../../shared/types/character.js';
import { NPC_SHIELD_HP, SHIELD_ERRORS, shieldUp } from '../../../shared/combat/shield.js';
import {
  GRAPPLE_ERRORS, grappleOf, heldBody, isOut, losesAction, nextChoke, readConditions, readGrapples, type StoredConditions, type StoredGrapple,
  OUTAGES_MAX, openOutages, type Outage,
} from '../../../shared/combat/grapple.js';

/** Ended encounters kept per campaign; older ones are deleted (cascade) when a new encounter starts. */
const ENDED_KEEP = 20;
const MAX_RUNNING_PENALTY = 50;
const INVALID = 'Invalid combatant';

interface CombatantRow {
  id: string;
  encounter_id: string;
  kind: string;
  name: string;
  npc_id: string | null;
  stats: string | null;
  skills: string | null;
  hp_current: unknown;
  hp_max: unknown;
  armor: string | null;
  critical_injuries: string | null;
  death_save_penalty: unknown;
  defeated: unknown;
  sort: number;
  initiative: unknown;
  initiative_roll: unknown;
  weapons: unknown;
  armor_penalty: unknown;
  timed_penalties: unknown;
  defense_spot: unknown;
  turn_action: unknown;
  take_cover: unknown;
  shield: unknown;
  conditions: unknown;
  turn_log: unknown;
  reputation: unknown;
  /** Of the encounter. */
  grapples: unknown;
  round: unknown;
  trauma_team: unknown;
}

/** The active encounter's turn state as stored (`active` raw, possibly naming no row). */
interface TurnState {
  id: string;
  campaign_id: string;
  round: number | null;
  active: string | null;
  version: number;
}

/** `turn_version` refuses to grow past this (409 TURN_LIMIT; S7). */
const TURN_VERSION_MAX = 2147483647;
const RECORD_INVALID_LOG = '[encounter] initiative record invalid';
const TIE_FAIL_SAFE = '[encounter] initiative tie fail-safe';
const INITIATIVE_OUT_OF_RANGE = '[encounter] initiative out of range';
const RECORD_KEYS: ReadonlySet<string> = new Set(['ref', 'd10', 'exploding_d10', 'penalty_d10', 'applied_modifiers', 'tie_breaks', 'armor_penalty']);

/** The hit columns `withNpcTarget`'s callback may write (values clamped again on write). */
export interface NpcHitUpdate {
  hp_current: number;
  armor: CombatantArmor;
  critical_injuries: ActiveCriticalInjury[];
  death_save_penalty: number;
  /** #600: they took damage, which wakes who sleeps. */
  damaged: boolean;
}

/** #787: which attack of the enemy Turn that is going on this is. */
export interface TurnKey { id: string; shot: 1 | 2 }

const isIntIn = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

const isInitiativeValue = (v: unknown): v is number => isIntIn(v, INITIATIVE_LIMITS.value[0], INITIATIVE_LIMITS.value[1]);

const clampInt = (v: unknown, lo: number, hi: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.floor(v))) : lo;

const now = (): string => new Date().toISOString();

/** Cleaned display name: NFKC, invisible characters removed, trimmed, capped at 100 code points. '' when nothing is left. */
function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return capCodePoints(stripInvisible(raw).trim(), COMBATANT_LIMITS.name).trim();
}

const ZERO_SP = () => ({ current: 0, max: 0 });

function readSp(raw: unknown): { current: number; max: number } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return ZERO_SP();
  const current = ownValue(raw, 'current');
  const max = ownValue(raw, 'max');
  const [lo, hi] = COMBATANT_LIMITS.sp;
  return isIntIn(max, lo, hi) && isIntIn(current, lo, max) ? { current, max } : ZERO_SP();
}

/** Stored armor re-checked per location: integers 0-50 with current <= max, anything else 0/0. */
function readArmor(json: unknown): CombatantArmor {
  const o = parseJsonObject(json);
  return { head: readSp(ownValue(o, 'head')), body: readSp(ownValue(o, 'body')) };
}

/** #526: who took an item out of a hand; only one that is out of it can be taken. */
const takenBy = (o: object | null): { taken_by?: string } => {
  const id = ownValue(o, 'taken_by');
  return typeof id === 'string' && id !== '' && id.length <= 100 ? { taken_by: id } : {};
};

/** #787: the name of the catalog weapon somebody was seen with. */
const weaponNameOf = (o: object | null): { name?: string } => {
  const name = ownValue(o, 'name');
  return typeof name === 'string' && name !== '' && name.length <= 200 ? { name } : {};
};

const WEAPON_KINDS: readonly NpcWeaponKind[] = ['ranged', 'melee'];

/** #649: stored weapons re-checked per kind: an unknown quality reads as standard; only a Poor weapon can be jammed. */
function readWeapons(json: unknown): NpcWeapons {
  const o = parseJsonObject(json);
  const read = (kind: NpcWeaponKind): NpcWeapons[NpcWeaponKind] => {
    const raw = ownValue(o, kind);
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { quality: 'standard', jammed: false };
    const stored = ownValue(raw, 'quality');
    const quality = WEAPON_QUALITIES.find((q) => q === stored) ?? 'standard';
    return { quality, jammed: quality === 'poor' && ownValue(raw, 'jammed') === true, ...(ownValue(raw, 'dropped') === true ? { dropped: true as const, ...takenBy(raw) } : {}), ...(ownValue(raw, 'none') === true ? { none: true as const } : {}), ...weaponNameOf(raw) };
  };
  return { ranged: read('ranged'), melee: read('melee') };
}

/** Weapons after an input: a given kind takes its quality, and a changed quality (another weapon) clears that jam. Named for one on the ground (#521), it is another weapon too, and so it is for somebody who had none (#634). */
function mergeWeapons(stored: NpcWeapons, input: Partial<Record<NpcWeaponKind, WeaponQuality>> | undefined): NpcWeapons {
  const out: NpcWeapons = { ranged: { ...stored.ranged }, melee: { ...stored.melee } };
  for (const kind of WEAPON_KINDS) {
    const quality = input?.[kind];
    if (quality !== undefined && (quality !== out[kind].quality || out[kind].dropped || out[kind].none)) out[kind] = { quality, jammed: false };
  }
  return out;
}

/** #649: stored penalty, an integer -10..0; anything else reads as 0. */
const readArmorPenalty = (v: unknown): number => isIntIn(v, ARMOR_PENALTY_RANGE[0], ARMOR_PENALTY_RANGE[1]) ? v : 0;

/** #525: what is stored of a shield; null for none, or one that cannot be read. */
function readShield(json: unknown): ShieldView | null {
  const o = parseJsonObject(json);
  const [current, max] = [ownValue(o, 'current'), ownValue(o, 'max')];
  const in_hand = ownValue(o, 'in_hand') === true;
  return isIntIn(max, ...NPC_SHIELD_HP) && isIntIn(current, 0, max) ? { name: 'Shield', current, max, in_hand, ...(in_hand ? {} : takenBy(o)) } : null;
}

/** A shield as the GM enters it, for the column; one that was there stays where it was, a new one is in hand unless a body takes it (#526). */
function shieldJson(stored: ShieldView | null, input: { current: number; max: number } | null, free = true): string | null {
  if (input === null) return null;
  if (input.current > input.max) throw new ValidationError(INVALID);
  return JSON.stringify({ current: input.current, max: input.max, in_hand: stored?.in_hand ?? free, ...takenBy(stored) });
}

/** #580: STATs lowered for an hour, NULL for none. */
function readTimed(json: unknown): TimedPenalty[] {
  if (typeof json !== 'string') return [];
  try { return readTimedPenalties(JSON.parse(json)); } catch { return []; }
}

/** #649: an NPC's Initiative REF after what lowers it, or null without a usable REF (never a default). */
function npcRef(view: Pick<CombatantView, 'stats' | 'armor_penalty' | 'timed_penalties'>): number | null {
  const ref = initiativeRef(view.stats);
  return ref === null ? null : effectiveStat('REF', ref, { armorPenalty: view.armor_penalty, timed: view.timed_penalties });
}

/** Stored injuries: objects only (as CombatService.getInjuries), at most 22. */
function readInjuries(json: unknown): ActiveCriticalInjury[] {
  if (typeof json !== 'string') return [];
  let v: unknown;
  try { v = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(v)) return [];
  return v.filter((i) => i !== null && typeof i === 'object' && !Array.isArray(i)).slice(0, MAX_STORED_INJURIES) as ActiveCriticalInjury[];
}

/** HP re-checked on read: `hp_max` must be an integer 1-200 and `hp_current` an integer, clamped to 0..max; else null. */
function readHp(row: CombatantRow, vehicle = false): { current: number; max: number } | null {
  const [lo, hi] = [COMBATANT_LIMITS.hpMax[0], vehicle ? VEHICLE_LIMITS.sdp.max : COMBATANT_LIMITS.hpMax[1]];
  if (!isIntIn(row.hp_max, lo, hi)) return null;
  if (typeof row.hp_current !== 'number' || !Number.isInteger(row.hp_current)) return null;
  return { current: Math.min(row.hp_max, Math.max(0, row.hp_current)), max: row.hp_max };
}

/**
 * A stored Initiative record, or null. One read rule (S2): a non-string, a string over 16 KiB (checked before
 * `JSON.parse`), unparsable JSON, a non-object, a key outside the record's, or any value outside its bounds reads as
 * null; a non-null invalid record logs one fixed line (no row data).
 */
function readInitiativeRoll(json: unknown): InitiativeRoll | null {
  if (json === null || json === undefined) return null;
  const record = parseRecord(json);
  if (record === null) console.warn(RECORD_INVALID_LOG);
  return record;
}

function parseRecord(json: unknown): InitiativeRoll | null {
  if (typeof json !== 'string' || json.length > INITIATIVE_LIMITS.recordBytes
    || Buffer.byteLength(json, 'utf8') > INITIATIVE_LIMITS.recordBytes) return null;
  const o = parseJsonObject(json);
  if (o === null || Object.keys(o).some((k) => !RECORD_KEYS.has(k))) return null;
  const ref = ownValue(o, 'ref');
  const d10 = ownValue(o, 'd10');
  const exploding = ownValue(o, 'exploding_d10');
  const penalty = ownValue(o, 'penalty_d10');
  const applied = ownValue(o, 'applied_modifiers');
  const ties = ownValue(o, 'tie_breaks');
  const armorPenalty = ownValue(o, 'armor_penalty');
  // #470: `ref` is the effective REF (armor penalty applied, floor 0)
  if (!isIntIn(ref, 0, 20) || !isIntIn(d10, 1, 10)) return null;
  if (armorPenalty !== undefined && !isIntIn(armorPenalty, -10, -1)) return null;
  if (exploding !== undefined && !isIntIn(exploding, 1, 10)) return null;
  if (penalty !== undefined && !isIntIn(penalty, 1, 10)) return null;
  if (!Array.isArray(applied) || applied.length > INITIATIVE_LIMITS.terms) return null;
  if (!Array.isArray(ties) || ties.length > INITIATIVE_LIMITS.tieBreaks || !ties.every(isInitiativeValue)) return null;
  const terms: RollModifier[] = [];
  for (const t of applied) {
    const term = checkedProviderTerm(t as RollModifier);
    if (term === null) return null;
    terms.push(term);
  }
  const out: InitiativeRoll = { ref, d10, applied_modifiers: terms, tie_breaks: [...ties] };
  if (exploding !== undefined) out.exploding_d10 = exploding;
  if (penalty !== undefined) out.penalty_d10 = penalty;
  if (armorPenalty !== undefined) out.armor_penalty = armorPenalty;
  return out;
}

/** The record as written: write caps checked first (so every written record reads back valid), else a plain Error. */
function recordJson(record: InitiativeRoll): string {
  if (record.applied_modifiers.length > INITIATIVE_LIMITS.terms) throw new Error(INITIATIVE_OUT_OF_RANGE);
  if (record.tie_breaks.length > INITIATIVE_LIMITS.tieBreaks) throw new Error(TIE_FAIL_SAFE);
  const json = JSON.stringify(record);
  if (Buffer.byteLength(json, 'utf8') > INITIATIVE_LIMITS.recordBytes) throw new Error(INITIATIVE_OUT_OF_RANGE);
  return json;
}

function toView(row: CombatantRow): CombatantView {
  const stats = cleanCombatantStats(parseJsonObject(row.stats));
  const ref = stats.REF;
  const armorPenalty = readArmorPenalty(row.armor_penalty);
  const timed = row.kind === 'player' ? [] : readTimed(row.timed_penalties);
  const [grapples, conditions] = [readGrapples(row.grapples), readConditions(row.conditions)];
  const grapple = grappleOf(grapples, row.id);
  const round = isIntIn(row.round, 1, Number.MAX_SAFE_INTEGER) ? row.round : null;
  const stasis = conditions.stasis ?? null;
  const unconscious = stasis !== null || isOut(conditions, round);
  const outages = openOutages(conditions, round);
  const vehicle = row.kind === 'npc' && row.defense_spot === '' ? markIn(conditions.vehicle, round) : undefined; // #590, #591
  const hp = readHp(row, vehicle !== undefined);
  // #531: the player's HP and BODY are in the world state, which clears the flag (`CombatService.settleDying`)
  const dying = row.kind === 'player' || (hp?.current === 0 && stats.BODY !== undefined);
  const [prone, held] = [conditions.prone === true, grapple?.role === 'defender'];
  const injuries = readInjuries(row.critical_injuries);
  const team = row.kind === 'npc' && row.trauma_team !== null ? teamRole(readCall(row.trauma_team), row.id) : undefined; // #542
  const [noAction, noMove] = [losesAction(conditions, round), round !== null && conditions.no_move === round]; // #533
  return {
    id: row.id,
    kind: row.kind === 'player' ? 'player' : 'npc',
    name: row.name,
    npc_id: typeof row.npc_id === 'string' ? row.npc_id : null,
    sort: row.sort,
    hp,
    armor: readArmor(row.armor),
    stats,
    skills: cleanCombatantSkills(parseJsonObject(row.skills)),
    critical_injuries: injuries,
    death_save_penalty: clampInt(row.death_save_penalty, 0, MAX_RUNNING_PENALTY),
    defeated: row.defeated === 1,
    armor_penalty: armorPenalty,
    timed_penalties: timed,
    weapons: row.kind === 'player' ? null : readWeapons(row.weapons),
    shield: typeof row.defense_spot === 'string' ? null : heldBody(grapples, conditions, row.id) ?? readShield(row.shield),
    can_dodge: !unconscious && !cannotDodge(injuries) && !(held && grapple?.human_shield) && ref !== undefined && effectiveStat('REF', ref, { armorPenalty, timed }) >= DODGE_MIN_REF,
    initiative: isInitiativeValue(row.initiative) ? row.initiative : null,
    defense_spot: row.kind === 'npc' && typeof row.defense_spot === 'string' ? row.defense_spot : null,
    initiative_roll: readInitiativeRoll(row.initiative_roll),
    turn_action: noAction ? actionNow(readTurnAction(row.turn_action), round) ?? OTHER_ACTION(round!) : readTurnAction(row.turn_action),
    must_take_cover: isIntIn(row.take_cover, 1, 2),
    turn_log: round === null ? null : readTurnLog(row.turn_log, round),
    reputation: row.kind === 'npc' && isIntIn(row.reputation, ...FACEDOWN_LIMITS.reputation) ? row.reputation : null,
    grapple,
    prone,
    burning: conditions.burning ?? null,
    hot_zone: conditions.hot_zone ?? null,
    breath: conditions.breath ? { rounds_left: breathLeft(conditions.breath.until, round), vacuum: conditions.breath.vacuum ? diceText(conditions.breath.vacuum) : null } : null,
    electric: conditions.electric ? diceText(conditions.electric) : null,
    drugged: conditions.drugged ?? [], // #539: the character's are not kept here
    street_drugs: conditions.street_drugs ?? [], // #611: likewise
    stasis,
    ...(team ? { trauma_team: team } : {}),
    unconscious,
    ...(stasis === null && unconscious && conditions.asleep !== undefined ? { asleep: true as const } : {}),
    ...(row.kind === 'npc' && conditions.machine ? { machine: true as const } : {}),
    ...(conditions.mounted ? { mounted: true as const } : {}),
    ...(outages.length > 0 ? { outage: outages.map(({ pieces, until }) => ({ pieces, ...(until === 0 ? {} : { last_round: until }) })) } : {}), // #601
    dead: conditions.dead === true,
    death_save_due: dying && stasis === null && round !== null && row.defeated !== 1 && conditions.save_due === round,
    can_move: !held && !prone && !unconscious && !noMove,
    no_action: noAction,
    no_move: noMove,
    moved: round !== null && conditions.moved?.round === round ? conditions.moved.m : 0,
    ...(vehicle ? { vehicle } : {}), ...(conditions.aboard ? { aboard: conditions.aboard, ...(conditions.outside ? { outside: true as const } : {}), ...(conditions.seat === undefined ? {} : { seat: conditions.seat }) } : {}),
    ...(conditions.driving && !unconscious && row.defeated !== 1 ? { driving: conditions.driving } : {}), // #589
    ...(conditions.on_top ? { on_top: conditions.on_top } : {}),
  };
}

/** Queue entries of the rolled views (an invalid record orders with no tie-breaks). */
function queueEntries(views: readonly CombatantView[]): QueueEntry[] {
  const out: QueueEntry[] = [];
  for (const v of views) {
    if (v.initiative !== null && v.defense_spot === null) out.push({ id: v.id, initiative: v.initiative, tie_breaks: v.initiative_roll?.tie_breaks ?? [], sort: v.sort });
  }
  return out;
}

/** The rolled rows of a Round, whoever was placed on top first (#589). */
const rolledOrder = (views: readonly CombatantView[], round: number | null): string[] =>
  withTop(queueOrder(queueEntries(views)), new Map(views.map((v) => [v.id, v.on_top])), round ?? 0);

/** The Initiative queue: the rolled rows, and every Defense with a Turn of its own on top or right after its row (FAQ p.4). */
function orderOf(views: readonly CombatantView[], round: number | null): string[] {
  const rolled = rolledOrder(views, round);
  const defenses = views.filter((v) => v.defense_spot);
  const at = (spot: string) => defenses.filter((v) => v.defense_spot === spot).map((v) => v.id);
  const lost = defenses.filter((v) => !rolled.includes(v.defense_spot as string)).map((v) => v.id);
  return [...lost, ...rolled.flatMap((id) => [id, ...at(id)])];
}

/**
 * Ids that can take a turn: rolled and not defeated (HP 0 is not defeated, Core PDF p.187), minus `except`. A Defense has one while
 * it has a spot and HP left: it has no Death Saves.
 */
function eligibleIds(views: readonly CombatantView[], except?: string): Set<string> {
  const acts = (v: CombatantView) => (v.defense_spot === null ? v.initiative !== null : v.defense_spot !== '' && v.hp?.current !== 0);
  return new Set(views.filter((v) => acts(v) && !v.defeated && v.id !== except).map((v) => v.id));
}

/** The stored active id when it names a row of `views`, else null (A11). */
function liveActive(state: TurnState, views: readonly CombatantView[]): string | null {
  return state.active !== null && views.some((v) => v.id === state.active) ? state.active : null;
}

/** #589: the number of whoever was placed on top of the queue last; 0: nobody was. */
const lastPlaced = (views: readonly CombatantView[]): number => Math.max(0, ...views.map((v) => v.on_top?.seq ?? 0));

/** A plain JSON copy of a validated map (own keys only, through an `Object.create(null)` map). */
function mapJson(map: Record<string, number> | undefined): string {
  const out = Object.create(null) as Record<string, number>;
  if (map) for (const k of Object.keys(map)) out[k] = map[k];
  return JSON.stringify(out);
}

/** Armor of a row after an input: input locations replace stored ones; each current <= max, else 400. */
function mergeArmor(stored: CombatantArmor, input: CombatantInput['armor']): CombatantArmor {
  const merged: CombatantArmor = { head: input?.head ?? stored.head, body: input?.body ?? stored.body };
  for (const loc of ['head', 'body'] as const) {
    if (merged[loc].current > merged[loc].max) throw new ValidationError(INVALID);
  }
  return { head: { current: merged.head.current, max: merged.head.max }, body: { current: merged.body.current, max: merged.body.max } };
}

const COMBATANT_COLUMNS = `c.id, c.encounter_id, c.kind, c.name, c.npc_id, c.stats, c.skills, c.hp_current, c.hp_max, c.armor,
  c.critical_injuries, c.death_save_penalty, c.defeated, c.sort, c.initiative, c.initiative_roll, c.weapons, c.armor_penalty, c.timed_penalties,
  c.defense_spot, c.turn_action, c.take_cover, c.shield, c.conditions, c.turn_log, c.reputation, e.grapples, e.round, e.trauma_team`;

/** Player Initiative input for `rollInitiative`: REF read before the transaction (null = read and absent; S3). */
export interface InitiativeInput {
  /** The player's effective REF (#470: armor penalty applied, 0-20). */
  playerRef: number | null;
  playerTerms: readonly RollModifier[];
  /** #470: the worst worn-armor penalty already in `playerRef` (stored in the record when non-zero). */
  playerArmorPenalty?: number;
  /** #494: points of Luck the player spends; refused unless their row is rolled now. */
  playerLuck?: number;
  /** #548: what the character's Speedware adds now. */
  playerSpeedware?: RollModifier;
  /** #505: likewise their Combat Awareness. */
  playerRole?: RollModifier;
}

/** #590: what the tracker can change of a vehicle. */
const VEHICLE_FIELDS: ReadonlySet<string> = new Set(['name', 'defeated', 'hp_current', 'hp_max', 'armor']);
const hpGone = (input: CombatantInput): boolean => input.hp_current === 0;

export class EncounterService {
  private readonly db: Database.Database;
  /** #626 */
  readonly facedowns: FacedownStore;
  /** #590: an owned vehicle of the fight loses SDP: the one writer of it (`CombatService.hitVehicle`, #588). Synchronous, in the transaction of the hit. */
  onVehicleHit?: (campaignId: string, item: string, loss: number, sp?: number) => void;
  /** #593: the same for a window of its bulletproof glass, and for a cloak that ends because it moves. Neither ever refuses. */
  onWindowHit?: (campaignId: string, item: string, window: number, loss: number) => void;
  onVehicleMoves?: (campaignId: string, item: string) => void;

  constructor(db: DatabaseService) {
    this.db = db.getDatabase();
    this.facedowns = new FacedownStore(this.db);
  }

  private activeEncounterId(campaignId: string): string | null {
    const row = this.db.prepare("SELECT id FROM encounters WHERE campaign_id = ? AND status = 'active'").get(campaignId) as
      { id: string } | undefined;
    return row ? row.id : null;
  }

  requireActiveEncounterId(campaignId: string): string {
    const id = this.activeEncounterId(campaignId);
    if (id === null) throw new NotFoundError('Encounter');
    return id;
  }

  /** A combatant of the campaign's active encounter (any id: the join on campaign and status scopes it). */
  private combatantRow(campaignId: string, encounterId: string, id: string): CombatantRow | undefined {
    return this.db.prepare(`SELECT ${COMBATANT_COLUMNS} FROM encounter_combatants c
      JOIN encounters e ON e.id = c.encounter_id AND e.campaign_id = ? AND e.status = 'active'
      WHERE c.id = ? AND c.encounter_id = ?`).get(campaignId, id, encounterId) as CombatantRow | undefined;
  }

  /** #626: a restored snapshot brings the fears of another fight, or of none: whoever stands in this one is found again. */
  findFears(campaignId: string): void {
    const view = this.getActive(campaignId);
    if (!view) return;
    const rows = new Set(view.combatants.map((c) => c.id));
    this.db.transaction(() => {
      for (const c of view.combatants) if (c.kind === 'npc' && !c.defeated && c.defense_spot === null) this.facedowns.comesIn(campaignId, { row: c.id, npc_id: c.npc_id, name: c.name }, rows);
    })();
  }

  private rowIds(encounterId: string): ReadonlySet<string> {
    return new Set(this.db.prepare('SELECT id FROM encounter_combatants WHERE encounter_id = ?').pluck().all(encounterId) as string[]);
  }

  private requireCombatantRow(campaignId: string, id: string): CombatantRow {
    const encounterId = this.activeEncounterId(campaignId);
    const row = encounterId === null ? undefined : this.combatantRow(campaignId, encounterId, id);
    if (!row) throw new NotFoundError('Combatant');
    return row;
  }

  /** The active encounter's turn state (scoped by campaign and status), or null. */
  private turnState(campaignId: string): TurnState | null {
    const row = this.db.prepare(`SELECT id, campaign_id, round, active_combatant_id, turn_version FROM encounters
      WHERE campaign_id = ? AND status = 'active'`).get(campaignId) as
      { id: string; campaign_id: string; round: unknown; active_combatant_id: unknown; turn_version: unknown } | undefined;
    if (!row) return null;
    return {
      id: row.id,
      campaign_id: row.campaign_id,
      round: isIntIn(row.round, 1, Number.MAX_SAFE_INTEGER) ? row.round : null,
      active: typeof row.active_combatant_id === 'string' ? row.active_combatant_id : null,
      version: isIntIn(row.turn_version, 0, TURN_VERSION_MAX) ? row.turn_version : TURN_VERSION_MAX,
    };
  }

  private requireTurnState(campaignId: string): TurnState {
    const state = this.turnState(campaignId);
    if (state === null) throw new NotFoundError('Encounter');
    return state;
  }

  /** Combatant views of the encounter of `state` (insertion order). */
  private views(state: TurnState): CombatantView[] {
    const rows = this.db.prepare(`SELECT ${COMBATANT_COLUMNS} FROM encounter_combatants c
      JOIN encounters e ON e.id = c.encounter_id AND e.campaign_id = ? AND e.status = 'active'
      WHERE c.encounter_id = ? ORDER BY c.sort, c.id`).all(state.campaign_id, state.id) as CombatantRow[];
    return withRiders(rows.map(toView));
  }

  /** The campaign's active encounter with its combatants (insertion order) and turn state, or null. */
  getActive(campaignId: string): EncounterView | null {
    const state = this.turnState(campaignId);
    if (state === null) return null;
    const combatants = this.views(state);
    const blast = this.waitingBlast(campaignId);
    const police = policeView(this.corpPolice(campaignId));
    return {
      id: state.id,
      campaign_id: campaignId,
      combatants,
      round: state.round,
      active_combatant_id: liveActive(state, combatants),
      turn_version: state.version,
      order: orderOf(combatants, state.round),
      blast: blast && blastView(blast),
      ambush: this.ambushOf(state.id),
      fears: fearPairs(this.facedowns.read(campaignId).fears, combatants.find((c) => c.kind === 'player')?.id, new Set(combatants.map((c) => c.id))),
      enemy_turn: this.enemyTurnOf(state),
      trauma_team: callView(this.traumaCall(campaignId), state.round, combatants),
      ...(police ? { corp_police: police } : {}), // #640: nothing before they are here
      undo: state.active !== null && this.db.prepare('SELECT 1 FROM turn_undo WHERE campaign_id = ? AND turn = ? AND restoring = 0').get(campaignId, `${state.id}/${state.round}/${state.active}`) !== undefined,
    };
  }

  /** #635: the groups of the running fight that came from an encounter entry, those without a row on the board left out. */
  npcGroups(campaignId: string): StoredGroup[] {
    const row = this.db.prepare("SELECT id, npc_groups FROM encounters WHERE campaign_id = ? AND status = 'active'").get(campaignId) as { id: string; npc_groups: unknown } | undefined;
    if (!row?.npc_groups) return [];
    const here = this.rowIds(row.id);
    return readGroups(row.npc_groups).filter((g) => g.members.some((id) => here.has(id)));
  }

  /** Inside the caller's transaction. As many groups are kept as there can be rows, so none that is still there is lost. */
  rememberGroups(campaignId: string, groups: readonly StoredGroup[]): void {
    this.db.prepare("UPDATE encounters SET npc_groups = ? WHERE campaign_id = ? AND status = 'active'").run(storedGroups([...this.npcGroups(campaignId), ...groups]), campaignId);
  }

  /** #524: a blast that missed and goes off where the GM says, or null. */
  waitingBlast(campaignId: string): WaitingBlast | null {
    const row = this.db.prepare("SELECT blast FROM encounters WHERE campaign_id = ? AND status = 'active'").get(campaignId) as { blast: unknown } | undefined;
    return readBlast(row?.blast);
  }

  /** Inside the caller's transaction; null: it has landed. */
  setWaitingBlast(campaignId: string, blast: WaitingBlast | null): void {
    this.db.prepare("UPDATE encounters SET blast = ? WHERE campaign_id = ? AND status = 'active'").run(blast && JSON.stringify(blast), campaignId);
  }

  // ── #787 Enemy Turns ─────────────────────────────────────────────────────

  /** The Turn the GM plays for the active NPC; one of another Round or of somebody whose Turn it no longer is counts as none. */
  private enemyTurnOf(state: TurnState): EnemyTurn | null {
    const turn = readEnemyTurn((this.db.prepare('SELECT enemy_turn FROM encounters WHERE id = ?').get(state.id) as { enemy_turn: unknown } | undefined)?.enemy_turn);
    return turn && turn.by === state.active && turn.round === state.round ? turn : null;
  }

  enemyTurn(campaignId: string): EnemyTurn | null {
    const state = this.turnState(campaignId);
    return state && this.enemyTurnOf(state);
  }

  /** Inside the caller's transaction, or as its only write. */
  setEnemyTurn(campaignId: string, turn: EnemyTurn | null): void {
    this.db.prepare("UPDATE encounters SET enemy_turn = ? WHERE campaign_id = ? AND status = 'active'").run(turn && JSON.stringify(turn), campaignId);
  }

  /** 409 while the attack of an enemy waits for the reaction to it: nobody does anything else. That attack itself has the `key`, which works once. */
  assertNoReaction(campaignId: string, key?: TurnKey): void {
    const turn = this.enemyTurn(campaignId);
    const waits = turn?.step === 'reaction' ? turn : null;
    if (key ? waits?.id !== key.id || waits.shot !== key.shot : waits) throw new ConflictError(key ? ENEMY_TURN_ERRORS.STALE : ENEMY_TURN_ERRORS.OPEN);
  }

  /** The catalog weapon this NPC was seen with: the one they go on with. Synchronous, inside the attack's atomic unit. */
  rememberWeapon(campaignId: string, id: string, kind: NpcWeaponKind, name: string): void {
    const row = this.requireCombatantRow(campaignId, id);
    if (row.kind === 'npc') this.writeWeapon(row, kind, { name });
  }

  // ── #528 Ambush ──────────────────────────────────────────────────────────

  private ambushOf(encounterId: string): AmbushState | null {
    return readAmbush((this.db.prepare('SELECT ambush FROM encounters WHERE id = ?').get(encounterId) as { ambush: unknown } | undefined)?.ambush);
  }

  /** Inside the caller's transaction. */
  private writeAmbush(encounterId: string, ambush: AmbushState): void {
    this.db.prepare('UPDATE encounters SET ambush = ? WHERE id = ?').run(JSON.stringify(ambush), encounterId);
  }

  setAmbush(campaignId: string, ambush: AmbushState): void {
    this.writeAmbush(this.requireActiveEncounterId(campaignId), ambush);
  }

  /** The ambush that still binds: Initiative is not rolled yet. */
  openAmbush(campaignId: string): AmbushState | null {
    const state = this.turnState(campaignId);
    return state === null || state.round !== null ? null : this.ambushOf(state.id);
  }

  /** Who senses nothing of an attack now. Read before the attack counts, which can use up the last one held. */
  unseen(campaignId: string): readonly string[] {
    return unseenOf(this.openAmbush(campaignId), null);
  }

  /**
   * Uses the attack somebody holds from the ambush, when there is one and nobody has rolled Initiative: 409 for everybody else, and for one
   * that goes at none of the victims. `at`: whom it goes at; absent = nobody in particular (a blast, an Action that hurts nobody).
   */
  /** #591: a vehicle somebody drives into a victim is the attack they hold. */
  ramHeld(campaignId: string, driverId: string, at?: readonly string[]): void {
    this.useHeld(campaignId, this.requireCombatantRow(campaignId, driverId), at);
  }

  private useHeld(campaignId: string, row: CombatantRow, at?: readonly string[]): void {
    const ambush = this.openAmbush(campaignId);
    if (!ambush) return;
    if (!ambush.held.includes(row.id)) throw new ConflictError(notYet(ambush));
    if (at && !at.some((id) => ambush.victims.includes(id))) throw new ConflictError(AMBUSH_ERRORS.NOT_A_VICTIM);
    this.writeAmbush(row.encounter_id, withoutHeld(ambush, row.id));
  }

  /** A silent weapon took an unseen victim to 0 HP: the Death Save fails at once, and the tracker says defeated. Synchronous, inside the attack's atomic unit. */
  killUnseen(campaignId: string, id: string): void {
    const row = this.requireCombatantRow(campaignId, id);
    const ambush = this.ambushOf(row.encounter_id);
    if (ambush) this.writeAmbush(row.encounter_id, { ...ambush, killed: [...ambush.killed, id] });
    this.writeConditions(row, { dead: true }); // #531
    this.db.prepare('UPDATE encounter_combatants SET defeated = 1 WHERE id = ? AND encounter_id = ?').run(row.id, row.encounter_id);
    this.afterDefeatChange(campaignId, row, true);
  }

  private leaveAmbush(encounterId: string, id: string): void {
    const ambush = this.ambushOf(encounterId);
    if (ambush) this.writeAmbush(encounterId, without(ambush, id));
  }

  /** #579: an NPC row by its encounter, ended ones included. Null: that encounter is gone; `npc` null: the row is. */
  npcOf(campaignId: string, encounterId: string, id: string): { active: boolean; npc: CombatantView | null } | null {
    const encounter = this.db.prepare('SELECT status FROM encounters WHERE id = ? AND campaign_id = ?').get(encounterId, campaignId) as { status: string } | undefined;
    if (!encounter) return null;
    const row = this.db.prepare(`SELECT ${COMBATANT_COLUMNS} FROM encounter_combatants c
      JOIN encounters e ON e.id = c.encounter_id WHERE c.id = ? AND c.encounter_id = ? AND c.kind = 'npc'`)
      .get(id, encounterId) as CombatantRow | undefined;
    return { active: encounter.status === 'active', npc: row ? toView(row) : null };
  }

  /** #580: lowers STATs of an NPC for an hour. A rolled Initiative stays as it is. Synchronous, inside the caller's transaction. */
  lowerNpc(campaignId: string, encounterId: string, id: string, added: readonly TimedPenalty[]): void {
    this.requireActive(campaignId, encounterId);
    const row = this.combatantRow(campaignId, encounterId, id);
    if (!row || row.kind !== 'npc') throw new NotFoundError('Combatant');
    this.db.prepare("UPDATE encounter_combatants SET timed_penalties = ? WHERE id = ? AND encounter_id = ? AND kind = 'npc'")
      .run(JSON.stringify(addTimedPenalties(readTimed(row.timed_penalties), added)), row.id, row.encounter_id);
  }

  // ── #537 Hazards ─────────────────────────────────────────────────────────

  /** The hazards on a combatant as stored. */
  hazardsOf(campaignId: string, id: string): Pick<StoredConditions, 'burning' | 'hot_zone' | 'breath' | 'electric'> {
    const { burning, hot_zone, breath, electric } = readConditions(this.requireCombatantRow(campaignId, id).conditions);
    return { burning, hot_zone, breath, electric };
  }

  /** Writes one; `undefined` ends it. Without air, the STATs an NPC lost in the vacuum come back with the end of it. Inside the caller's transaction. */
  setHazard(campaignId: string, id: string, change: { [K in 'hot_zone' | 'breath' | 'electric']?: StoredConditions[K] | undefined }): void {
    const row = this.requireCombatantRow(campaignId, id);
    this.writeConditions(row, change);
    if ('breath' in change && !change.breath?.vacuum && row.kind === 'npc') this.writeTimed(row, withoutVacuum(readTimed(row.timed_penalties)));
  }

  /** #539: the drugs in an NPC. Inside the caller's transaction. */
  setDrugs(campaignId: string, id: string, drugged: Drugged[]): void {
    this.writeConditions(this.requireCombatantRow(campaignId, id), { drugged: drugged.length > 0 ? drugged : undefined });
  }

  /** #611: the street drugs in an NPC. */
  setStreetDrugs(campaignId: string, id: string, drugs: ActiveDrug[]): void {
    this.writeConditions(this.requireCombatantRow(campaignId, id), { street_drugs: drugs.length > 0 ? drugs : undefined });
  }

  /** #540: into a device or out of it. Whoever goes in lets go and is let go of, and has no Death Save to roll. */
  setStasis(campaignId: string, id: string, stasis: Stasis | null, starts = false): void {
    const row = this.requireCombatantRow(campaignId, id);
    this.writeConditions(row, stasis === null ? { stasis: undefined } : { stasis, save_due: undefined, ...(starts ? { corpse: undefined } : {}) });
    if (starts) this.endGrapplesOf({ id: row.encounter_id }, id);
  }

  /** Whether somebody is out for a minute, with or without the stasis they are in. */
  isOutForAMinute(campaignId: string, id: string): boolean {
    const row = this.requireCombatantRow(campaignId, id);
    return isOut(readConditions(row.conditions), this.requireTurnState(campaignId).round);
  }

  /** One more Turn in the vacuum; answers everything that lowers this NPC's STATs now. */
  loseToVacuum(campaignId: string, id: string, loss: number): TimedPenalty[] {
    const row = this.requireCombatantRow(campaignId, id);
    const timed = withVacuum(readTimed(row.timed_penalties), loss);
    this.writeTimed(row, timed);
    return timed;
  }

  private writeTimed(row: Pick<CombatantRow, 'id' | 'encounter_id'>, timed: readonly TimedPenalty[]): void {
    this.db.prepare("UPDATE encounter_combatants SET timed_penalties = ? WHERE id = ? AND encounter_id = ? AND kind = 'npc'")
      .run(timed.length > 0 ? JSON.stringify(timed) : null, row.id, row.encounter_id);
  }

  /** #584: the Critical Injuries of an NPC, and nothing else of the row. Synchronous, inside the caller's transaction. */
  setInjuries(campaignId: string, id: string, injuries: readonly ActiveCriticalInjury[]): void {
    const row = this.requireCombatantRow(campaignId, id);
    if (row.kind !== 'npc') throw new ConflictError(ENCOUNTER_ERRORS.PLAYER_LOCKED);
    this.db.prepare("UPDATE encounter_combatants SET critical_injuries = ? WHERE id = ? AND encounter_id = ? AND kind = 'npc'")
      .run(JSON.stringify(injuries.slice(0, MAX_STORED_INJURIES)), row.id, row.encounter_id);
  }

  /**
   * #581: makes an NPC row the row of a Defense at this place in the queue, or an ordinary one again (null). It has no Initiative
   * of its own; when it has the Turn and gives up its place, the Turn moves on. Synchronous, inside the caller's transaction.
   */
  setDefenseSpot(campaignId: string, id: string, spot: string | null): void {
    this.db.transaction(() => {
      const row = this.requireCombatantRow(campaignId, id);
      if (row.kind !== 'npc') throw new ConflictError(ENCOUNTER_ERRORS.PLAYER_LOCKED);
      if (toView(row).vehicle) throw new ConflictError(DEFENSE_ERRORS.ROW); // #590
      const state = this.requireTurnState(campaignId);
      if (!spot || row.defense_spot === null) this.moveActiveFrom(state, row.id);
      if (row.defense_spot === null) {
        this.anchorBefore(state, row.id);
        this.endGrapplesOf(state, row.id); // #526: a Defense holds nobody
        this.leaveAmbush(state.id, row.id);
      }
      this.db.prepare(`UPDATE encounter_combatants SET defense_spot = ?, initiative = NULL, initiative_roll = NULL, take_cover = CASE WHEN ? THEN take_cover ELSE 0 END,
        conditions = CASE WHEN ? THEN conditions END WHERE id = ? AND encounter_id = ? AND kind = 'npc'`)
        .run(spot, spot === null ? 1 : 0, spot === null ? 1 : 0, row.id, row.encounter_id); // #523, #526: a Defense takes no cover, and is neither Prone nor Unconscious
      const { burning } = readConditions(row.conditions);
      if (spot !== null && burning !== undefined) this.writeConditions(row, { burning }); // but it burns like anybody (#773)
      if (spot !== null) this.writeTimed(row, withoutVacuum(readTimed(row.timed_penalties))); // #537
      this.ensureActive(state);
    })();
  }

  /** The Defenses that come after a row that leaves the queue come after the one before it from now on. */
  private anchorBefore(state: TurnState, leavingId: string): void {
    const rolled = rolledOrder(this.views(state), state.round);
    this.db.prepare('UPDATE encounter_combatants SET defense_spot = ? WHERE defense_spot = ? AND encounter_id = ?')
      .run(rolled[rolled.indexOf(leavingId) - 1] ?? TOP_SPOT, leavingId, state.id);
  }

  /** 404 `Encounter` unless `encounterId` is this campaign's active encounter (an ended or foreign one included). */
  requireActive(campaignId: string, encounterId: string): void {
    if (!this.db.prepare("SELECT 1 FROM encounters WHERE id = ? AND campaign_id = ? AND status = 'active'").get(encounterId, campaignId)) {
      throw new NotFoundError('Encounter');
    }
  }

  getCombatant(campaignId: string, encounterId: string, id: string): CombatantView {
    const row = this.combatantRow(campaignId, encounterId, id);
    if (!row) throw new NotFoundError('Combatant');
    return toView(row);
  }

  /**
   * The campaign's active encounter, or a new one with one player row. In the same transaction, this campaign's ended
   * encounters beyond the newest 20 (`updated_at DESC, id DESC`) are deleted (their combatants cascade).
   */
  start(campaignId: string, playerName: unknown): { created: boolean; encounter: EncounterView } {
    const created = this.db.transaction((): boolean => {
      if (!this.db.prepare('SELECT 1 FROM campaigns WHERE id = ?').get(campaignId)) throw new NotFoundError('Campaign');
      if (this.activeEncounterId(campaignId) !== null) return false;
      this.db.prepare(`DELETE FROM encounters WHERE campaign_id = ? AND status = 'ended' AND id NOT IN (
        SELECT id FROM encounters WHERE campaign_id = ? AND status = 'ended' ORDER BY updated_at DESC, id DESC LIMIT ?)`)
        .run(campaignId, campaignId, ENDED_KEEP);
      const encounterId = randomUUID();
      const at = now();
      this.db.prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)")
        .run(encounterId, campaignId, at, at);
      this.db.prepare(`INSERT INTO encounter_combatants (id, encounter_id, kind, name, sort, created_at)
        VALUES (?, ?, 'player', ?, 0, ?)`).run(randomUUID(), encounterId, cleanName(playerName) || 'Player', at);
      return true;
    })();
    return { created, encounter: this.getActive(campaignId) as EncounterView };
  }

  end(campaignId: string): void {
    const result = this.db.prepare("UPDATE encounters SET status = 'ended', updated_at = ? WHERE campaign_id = ? AND status = 'active'")
      .run(now(), campaignId);
    if (result.changes === 0) throw new NotFoundError('Encounter');
    this.facedowns.fightOver(campaignId);
  }

  /**
   * Add an NPC. Once Initiative has been rolled (`round` set), an NPC with REF rolls in the same transaction (provider
   * terms only) and slots by value: after the active row it acts this round, else next round; the active row is
   * unchanged. Tie re-rolls of other rows use their stored record; the player's REF is not read here, so a tie that
   * needs a re-roll of an invalid player record refuses 409 INITIATIVE_REF_MISSING (rolled back). Then `ensureActive`.
   */
  addNpc(campaignId: string, input: unknown, rng: RngFn = defaultRng, registry: ModifierRegistry = MODIFIER_PROVIDERS, weapons?: NpcWeapons): CombatantView {
    const [encounterId, id] = this.db.transaction((): [string, string] => {
      const encId = this.requireActiveEncounterId(campaignId);
      const id = this.insertNpc(campaignId, encId, input, weapons);
      const state = this.requireTurnState(campaignId);
      if (state.round !== null) {
        const row = this.combatantRow(campaignId, encId, id) as CombatantRow;
        const ref = npcRef(toView(row));
        if (ref !== null) {
          this.rollOne(state, row, ref, [], rng, registry, readArmorPenalty(row.armor_penalty));
          this.settleAndWrite(state, (cid) => {
            const v = this.views(state).find((x) => x.id === cid);
            return v !== undefined && v.kind === 'npc' ? npcRef(v) : null;
          }, rng);
        }
        this.ensureActive(state);
      }
      return [encId, id];
    })();
    return this.getCombatant(campaignId, encounterId, id);
  }

  /** #590: only a vehicle has more. */
  private static assertHpMax(max: number | null): void {
    if (max !== null && max > COMBATANT_LIMITS.hpMax[1]) throw new ValidationError(INVALID);
  }

  /** #590: a vehicle comes onto the board: no Initiative, no Turn, and nobody in it yet. Inside the caller's transaction. */
  addVehicle(campaignId: string, { name, sdp, sp, mark }: { name: string; sdp: { current: number; max: number }; sp: { current: number; max: number }; mark: VehicleMark }): CombatantView {
    const encId = this.requireActiveEncounterId(campaignId);
    if (mark.item !== undefined && this.vehicleRow(campaignId, mark.item)) throw new ConflictError(VEHICLE_TARGET_ERRORS.HERE);
    const { n, top } = this.db.prepare('SELECT COUNT(*) AS n, MAX(sort) AS top FROM encounter_combatants WHERE encounter_id = ?').get(encId) as { n: number; top: number | null };
    if (n >= COMBATANT_LIMITS.combatants) throw new ConflictError(ENCOUNTER_ERRORS.ENCOUNTER_FULL);
    const id = randomUUID();
    this.db.prepare(`INSERT INTO encounter_combatants (id, encounter_id, kind, name, stats, skills, hp_current, hp_max, armor, critical_injuries, death_save_penalty, defeated, sort, created_at, defense_spot, conditions)
      VALUES (?, ?, 'npc', ?, '{}', '{}', ?, ?, ?, '[]', 0, 0, ?, ?, '', ?)`).run(
      id, encId, cleanName(name) || 'Vehicle', sdp.current, sdp.max, JSON.stringify({ head: sp, body: sp }), (top ?? 0) + 1, now(), JSON.stringify({ vehicle: mark }));
    // #591: somebody started it while the board was full
    const driver = mark.item === undefined ? null : this.driverOf(campaignId, mark.item);
    if (driver) {
      this.writeConditions(this.requireCombatantRow(campaignId, driver.id), { aboard: id });
      this.setMoving(campaignId, id, true);
    }
    return this.getCombatant(campaignId, encId, id);
  }

  /** #590: the row of a vehicle of the fight, by what `Driving.item` names. */
  vehicleRow(campaignId: string, key: string): CombatantView | null {
    return this.getActive(campaignId)?.combatants.find((c) => c.vehicle && vehicleKey(c) === key) ?? null;
  }

  /** #590: a vehicle moves or stands. `said`: by the table, so what it crashed into is over (#591); starting it again is not. */
  setMoving(campaignId: string, id: string, moving: boolean, said = false): void {
    const row = this.requireCombatantRow(campaignId, id);
    const { vehicle, hp, defeated } = toView(row);
    if (!vehicle) throw new ConflictError(VEHICLE_TARGET_ERRORS.NOT_A_VEHICLE);
    if (moving && (isWreck({ vehicle, hp }) || defeated)) throw new ConflictError(VEHICLE_TARGET_ERRORS.STANDS);
    const { moving: _was, crash, cloaked, ...mark } = readConditions(row.conditions).vehicle!;
    if (moving && mark.item !== undefined) this.onVehicleMoves?.(campaignId, mark.item);
    this.writeConditions(row, { vehicle: { ...mark, ...(moving ? { moving: true as const } : cloaked ? { cloaked } : {}), ...(crash && !(moving && said) ? { crash } : {}) } });
  }

  /** #591: it hit `target` (null: cover) in this Round, which stopped it or not. Inside the caller's transaction. */
  setCrash(campaignId: string, id: string, target: string | null, stopped: boolean): void {
    const row = this.requireCombatantRow(campaignId, id);
    const mark = readConditions(row.conditions).vehicle;
    if (!mark) return;
    const round = this.requireTurnState(campaignId).round ?? 0;
    const ids = mark.crash?.round === round ? mark.crash.ids : [];
    this.writeConditions(row, { vehicle: { ...mark, crash: { round, ids: target === null ? ids : [...ids, target], ...(stopped ? { stopped: true as const } : {}) } } });
  }

  /** #590, #593: what is left of an owned vehicle, as its inventory rows say. Nothing else writes the SDP of its row. */
  syncVehicle(campaignId: string, item: string, { sdp, sp, glass, cloaked, kit }: { sdp: Gauge; sp: Gauge } & Pick<VehicleMark, 'glass' | 'cloaked' | 'kit'>): void {
    const view = this.vehicleRow(campaignId, item);
    if (!view) return;
    this.db.prepare("UPDATE encounter_combatants SET hp_current = ?, hp_max = ?, armor = ? WHERE id = ? AND encounter_id = ? AND kind = 'npc'").run(sdp.current, sdp.max, JSON.stringify({ head: sp, body: sp }), view.id, this.requireActiveEncounterId(campaignId));
    const row = this.requireCombatantRow(campaignId, view.id);
    const { glass: _glass, cloaked: _cloaked, kit: _kit, ...mark } = readConditions(row.conditions).vehicle!;
    this.writeConditions(row, { vehicle: { ...mark, ...(glass ? { glass } : {}), ...(cloaked ? { cloaked } : {}), ...(kit ? { kit } : {}) } });
  }

  /** #593: false once the upgrade went out of the catalog and a hit on the vehicle copied it again. */
  hasGlass(campaignId: string, vehicleId: string): boolean {
    return readConditions(this.requireCombatantRow(campaignId, vehicleId).conditions).vehicle?.glass !== undefined;
  }

  /** #593: the bulletproof window next to somebody takes the whole hit. An owned vehicle's keeps it on its inventory row too. Inside the transaction of the hit. */
  hitWindow(campaignId: string, { vehicle_id: id, vehicle: name, window }: GlassView, loss: number): WindowHit {
    const row = this.requireCombatantRow(campaignId, id);
    const mark = readConditions(row.conditions).vehicle;
    if (!mark?.glass) throw new ConflictError(VEHICLE_TARGET_ERRORS.NO_WINDOW);
    const { max, lost } = mark.glass;
    const before = windowLeft(mark.glass, window);
    const after = Math.max(0, before - Math.max(0, Math.floor(loss)));
    if (after !== before) {
      this.writeConditions(row, { vehicle: { ...mark, glass: { max, lost: { ...lost, [String(window)]: max - after } } } });
      if (mark.item !== undefined) this.onWindowHit?.(campaignId, mark.item, window, loss);
    }
    return { vehicle: name, window, hp_before: before, hp_after: after, max };
  }

  /** #593: out of their seat, also out of the one of the driver; the vehicle goes on as it was. No Action. */
  leaveSeat(campaignId: string, id: string): void {
    this.writeConditions(this.requireCombatantRow(campaignId, id), { aboard: undefined, driving: undefined });
  }

  /** #593: who sits in this vehicle has a seat of their own, somebody on top of it none; whoever is in it already keeps theirs. */
  private seatFor(row: Pick<CombatantRow, 'id' | 'encounter_id'>, before: StoredConditions, aboard: string | undefined): number | undefined {
    if (aboard === undefined || (before.aboard === aboard && before.seat !== undefined)) return aboard === undefined ? undefined : before.seat;
    const others = this.db.prepare('SELECT conditions FROM encounter_combatants WHERE encounter_id = ? AND id != ? AND conditions IS NOT NULL').pluck().all(row.encounter_id, row.id).map(readConditions);
    return freeSeat(others.filter((c) => c.aboard === aboard && !c.outside).map((c) => c.seat ?? 1));
  }

  /** #590: on the table's word: who is in which vehicle, or on top of it (#591); null: in none. Nobody while they drive. */
  setAboard(campaignId: string, id: string, vehicleId: string | null, outside = false): void {
    const row = this.requireCombatantRow(campaignId, id);
    if (typeof row.defense_spot === 'string') throw new ConflictError(VEHICLE_TARGET_ERRORS.NO_RIDER);
    if (toView(row).driving) throw new ConflictError(VEHICLE_TARGET_ERRORS.DRIVES);
    if (vehicleId !== null) {
      const vehicle = toView(this.requireCombatantRow(campaignId, vehicleId));
      if (!vehicle.vehicle || vehicle.defeated) throw new ConflictError(VEHICLE_TARGET_ERRORS.NOT_A_VEHICLE);
    }
    this.writeConditions(row, { aboard: vehicleId ?? undefined, ...(outside ? { outside: true as const } : {}) });
  }

  /** #590 (Core PDF p.192): getting into a vehicle is an Action. Inside the caller's transaction. */
  board(campaignId: string, id: string, vehicleId: string): CombatantView {
    const row = this.onTheirFeet(this.requireCombatantRow(campaignId, id));
    const views = this.views(this.requireTurnState(campaignId));
    const [who, vehicle] = [views.find((v) => v.id === id), views.find((v) => v.id === vehicleId)];
    if (!who || !vehicle) throw new NotFoundError('Combatant');
    this.assertAwake(row);
    const problem = boardProblem(who, vehicle);
    if (problem) throw new ConflictError(problem);
    this.useAction(campaignId, row);
    this.writeConditions(row, { aboard: vehicleId });
    return this.getCombatant(campaignId, row.encounter_id, id);
  }

  /** #590: nobody is in this vehicle any more, and nobody drives it. */
  private emptyVehicle(campaignId: string, view: CombatantView): void {
    this.vehicleStopped(campaignId, vehicleKey(view));
    // The stored word, not the view: nobody counts as inside one that is out of the fight already
    const ids = this.db.prepare('SELECT id FROM encounter_combatants WHERE encounter_id = ? AND conditions IS NOT NULL').pluck().all(this.requireActiveEncounterId(campaignId)) as string[];
    for (const id of ids) {
      const row = this.requireCombatantRow(campaignId, id);
      if (readConditions(row.conditions).aboard === view.id) this.writeConditions(row, { aboard: undefined });
    }
  }

  /** The row of a new NPC, checked; no Initiative. Inside the caller's transaction. */
  private insertNpc(campaignId: string, encId: string, input: unknown, weapons = readWeapons(null)): string {
    if (!validateNewCombatant(input)) throw new ValidationError(INVALID);
    const name = cleanName(input.name);
    if (!name) throw new ValidationError(INVALID);
    let hpCurrent: number | null = null;
    let hpMax: number | null = null;
    if (input.hp_max !== undefined) {
      hpMax = input.hp_max;
      hpCurrent = input.hp_current ?? hpMax;
      if (hpCurrent > hpMax) throw new ValidationError(INVALID);
    } else if (input.hp_current !== undefined) {
      throw new ValidationError(INVALID);
    }
    EncounterService.assertHpMax(hpMax);
    const armor = mergeArmor({ head: ZERO_SP(), body: ZERO_SP() }, input.armor);

    const id = randomUUID();
    if (input.npc_id !== undefined
      && !this.db.prepare('SELECT 1 FROM npcs WHERE id = ? AND campaign_id = ?').get(input.npc_id, campaignId)) {
      throw new NotFoundError('NPC');
    }
    const { n, top } = this.db.prepare('SELECT COUNT(*) AS n, MAX(sort) AS top FROM encounter_combatants WHERE encounter_id = ?')
      .get(encId) as { n: number; top: number | null };
    if (n >= COMBATANT_LIMITS.combatants) throw new ConflictError(ENCOUNTER_ERRORS.ENCOUNTER_FULL);
    this.db.prepare(`INSERT INTO encounter_combatants (id, encounter_id, kind, name, npc_id, stats, skills, hp_current, hp_max,
      armor, critical_injuries, death_save_penalty, defeated, sort, created_at, weapons, armor_penalty, shield, reputation)
      VALUES (?, ?, 'npc', ?, ?, ?, ?, ?, ?, ?, '[]', 0, 0, ?, ?, ?, ?, ?, ?)`).run(
      id, encId, name, input.npc_id ?? null, mapJson(input.stats), mapJson(input.skills), hpCurrent, hpMax,
      JSON.stringify(armor), (top ?? 0) + 1, now(), JSON.stringify(mergeWeapons(weapons, input.weapon_quality)),
      input.armor_penalty ?? 0, shieldJson(null, input.shield ?? null), input.reputation ?? null);
    this.facedowns.comesIn(campaignId, { row: id, npc_id: input.npc_id, name }, this.rowIds(encId));
    return id;
  }

  /**
   * Edit a combatant of the active encounter. The player row accepts only `defeated` (409 PLAYER_LOCKED otherwise).
   * NPC cross-checks (hp_current <= hp_max, armor current <= max) run on the merged row, in the UPDATE's transaction.
   */
  patch(campaignId: string, id: string, input: unknown): CombatantView {
    if (!validatePatchCombatant(input)) throw new ValidationError(INVALID);
    const encounterId = this.db.transaction((): string => {
      const row = this.requireCombatantRow(campaignId, id);
      if (row.kind === 'player') {
        if (Object.keys(input).some((k) => k !== 'defeated')) throw new ConflictError(ENCOUNTER_ERRORS.PLAYER_LOCKED);
        if (input.defeated === false && readConditions(row.conditions).dead) throw new ConflictError(DYING_ERRORS.FINAL); // #531
        this.db.prepare("UPDATE encounter_combatants SET defeated = ? WHERE id = ? AND encounter_id = ? AND kind = 'player'")
          .run(input.defeated ? 1 : 0, row.id, row.encounter_id);
        this.afterDefeatChange(campaignId, row, input.defeated);
        return row.encounter_id;
      }

      const { vehicle } = toView(row);
      if (vehicle) { // #590
        if (Object.keys(input).some((k) => !VEHICLE_FIELDS.has(k))) throw new ConflictError(VEHICLE_TARGET_ERRORS.FIELDS);
        if (vehicle.item !== undefined && (input.hp_current ?? input.hp_max ?? input.armor) !== undefined) throw new ConflictError(VEHICLE_TARGET_ERRORS.OWN_SDP);
      }

      // Fixed column names only; values are bound.
      const set: string[] = [];
      const values: unknown[] = [];
      if (input.name !== undefined) {
        const name = cleanName(input.name);
        if (!name) throw new ValidationError(INVALID);
        set.push('name = ?'); values.push(name);
        if (!vehicle) this.facedowns.renamed(campaignId, id, name);
      }
      if (input.stats !== undefined) { set.push('stats = ?'); values.push(mapJson(input.stats)); }
      if (input.skills !== undefined) { set.push('skills = ?'); values.push(mapJson(input.skills)); }
      if (input.hp_current !== undefined || input.hp_max !== undefined) {
        const stored = readHp(row, vehicle !== undefined);
        const hpMax = input.hp_max ?? stored?.max;
        if (hpMax === undefined) throw new ValidationError(INVALID);
        if (!vehicle) EncounterService.assertHpMax(hpMax);
        const hpCurrent = input.hp_current ?? stored?.current ?? hpMax;
        if (hpCurrent > hpMax) throw new ValidationError(INVALID);
        set.push('hp_current = ?', 'hp_max = ?'); values.push(hpCurrent, hpMax);
      }
      if (input.armor !== undefined) {
        set.push('armor = ?'); values.push(JSON.stringify(mergeArmor(readArmor(row.armor), input.armor)));
      }
      if (input.weapon_quality !== undefined) {
        set.push('weapons = ?'); values.push(JSON.stringify(mergeWeapons(readWeapons(row.weapons), input.weapon_quality)));
      }
      if (input.armor_penalty !== undefined) { set.push('armor_penalty = ?'); values.push(input.armor_penalty); }
      if (input.reputation !== undefined) { set.push('reputation = ?'); values.push(input.reputation); }
      if (input.shield !== undefined) {
        if (typeof row.defense_spot === 'string') throw new ConflictError(SHIELD_ERRORS.DEFENSE);
        set.push('shield = ?'); values.push(shieldJson(readShield(row.shield), input.shield, heldBody(readGrapples(row.grapples), readConditions(row.conditions), row.id) === null));
      }
      if (input.defeated !== undefined) { set.push('defeated = ?'); values.push(input.defeated ? 1 : 0); }
      this.db.prepare(`UPDATE encounter_combatants SET ${set.join(', ')} WHERE id = ? AND encounter_id = ? AND kind = 'npc'`)
        .run(...values, row.id, row.encounter_id);
      if (vehicle && hpGone(input)) this.vehicleStopped(campaignId, vehicleKey({ id, vehicle }));
      if (input.defeated === false) this.writeConditions(row, { dead: undefined }); // #531: the tracker's word
      this.afterDefeatChange(campaignId, row, input.defeated);
      return row.encounter_id;
    })();
    return this.getCombatant(campaignId, encounterId, id);
  }

  /**
   * #649: store a jam of the NPC's weapon of this kind (Poor weapon, natural 1; Core PDF p.343). Synchronous: called
   * inside the attack's atomic unit, on a row that unit has just re-read.
   */
  markNpcJammed(campaignId: string, encounterId: string, id: string, kind: NpcWeaponKind): void {
    const row = this.combatantRow(campaignId, encounterId, id);
    if (!row) throw new NotFoundError('Combatant');
    this.writeWeapon(row, kind, { jammed: true });
  }

  /** #521: the weapon of this kind is shot out of the NPC's hand. Synchronous, inside the attack's atomic unit. */
  markNpcDropped(campaignId: string, encounterId: string, id: string, kind: NpcWeaponKind): void {
    const row = this.combatantRow(campaignId, encounterId, id);
    if (!row) throw new NotFoundError('Combatant');
    this.writeWeapon(row, kind, { dropped: true });
  }

  /**
   * #519: one attack of a combatant's Attack Action, inside the caller's transaction: 409 when this Round has no room for it.
   * Before Initiative nobody counts Rounds, but an ambush leaves each ambusher one attack `at` a victim (#528).
   */
  takeAttack(campaignId: string, encounterId: string, id: string, attack: { rof: Rof; aimed: boolean; alone?: string; at?: readonly string[]; turn?: TurnKey }): void {
    this.assertNoReaction(campaignId, attack.turn);
    const round = this.requireTurnState(campaignId).round;
    const row = this.combatantRow(campaignId, encounterId, id);
    if (!row) throw new NotFoundError('Combatant');
    this.assertAwake(row);
    this.useHeld(campaignId, row, attack.at);
    if (round === null) return;
    EncounterService.assertAction(row, round);
    const next = nextAttack(actionNow(readTurnAction(row.turn_action), round), round, attack);
    if ('refused' in next) throw new ConflictError(next.refused);
    this.writeAction(row, next);
  }

  /**
   * #523: this combatant has to get to cover with the next Move Action, or no longer has to. Nobody counts Move Actions, so it ends with
   * the end of their next Turn; somebody shot at in their own Turn may have moved already and keeps it through the one after. The row of
   * a Defense: 409. Costs no Action and never moves the Turn.
   */
  setCover(campaignId: string, id: string, must: boolean): CombatantView {
    return this.db.transaction(() => {
      const row = this.requireCombatantRow(campaignId, id);
      if (must && typeof row.defense_spot === 'string') throw new ConflictError(FIRE_ERRORS.NOT_ON_FOOT);
      const turns = must ? (this.requireTurnState(campaignId).active === row.id ? 2 : 1) : 0;
      this.db.prepare('UPDATE encounter_combatants SET take_cover = CASE WHEN ? = 0 THEN 0 ELSE MAX(take_cover, ?) END WHERE id = ? AND encounter_id = ?')
        .run(turns, turns, row.id, row.encounter_id);
      return this.getCombatant(campaignId, row.encounter_id, row.id);
    })();
  }

  /** The Turn of the active row is over: its Move Action too (#523). Before the write that moves the Turn on. */
  private turnEnded(state: TurnState): void {
    this.db.prepare('UPDATE encounter_combatants SET take_cover = take_cover - 1 WHERE id = ? AND encounter_id = ? AND take_cover > 0').run(state.active, state.id);
    const row = state.active === null || state.round === null ? undefined : this.combatantRow(state.campaign_id, state.id, state.active);
    if (row && row.turn_log !== null) this.writeLog(row, turnOver(readTurnLog(row.turn_log, state.round!)));
  }

  private writeLog(row: Pick<CombatantRow, 'id' | 'encounter_id'>, log: TurnLog): void {
    this.db.prepare('UPDATE encounter_combatants SET turn_log = ? WHERE id = ? AND encounter_id = ?').run(JSON.stringify(log), row.id, row.encounter_id);
  }

  /**
   * #527: remembers a Melee Attack for the Special Moves that ask about it. `landed`: it hit the target and nothing in the way of it; a hit
   * something else took is not dodged either. Before Initiative nobody counts Turns. Synchronous, inside the attack's atomic unit.
   */
  logMelee(campaignId: string, attackerId: string, targetId: string, kind: TurnLog['hits'][number]['kind'], { hit, landed }: { hit: boolean; landed: boolean }): void {
    const { round } = this.requireTurnState(campaignId);
    if (round === null) return;
    const target = this.requireCombatantRow(campaignId, targetId);
    this.writeLog(target, withFaced(readTurnLog(target.turn_log, round), attackerId, !hit));
    const attacker = this.requireCombatantRow(campaignId, attackerId);
    if (landed) this.writeLog(attacker, withHit(readTurnLog(attacker.turn_log, round), targetId, kind));
  }

  /** #527: a Special Move that works once per Turn is tried now, whatever comes of it. Synchronous, inside the caller's transaction. */
  useMove(campaignId: string, id: string, move: SpecialMoveId): void {
    this.assertNoReaction(campaignId);
    const { round } = this.requireTurnState(campaignId);
    const row = this.requireCombatantRow(campaignId, id);
    this.assertAwake(row);
    if (round === null) throw new ConflictError(MOVE_ERRORS.NO_TURNS);
    const log = readTurnLog(row.turn_log, round);
    if (log.used.includes(move)) throw new ConflictError(MOVE_ERRORS.USED);
    this.writeLog(row, withUsed(log, move));
  }

  /** #527: every piece of worn armor of an NPC loses SP. Synchronous, inside the caller's transaction. */
  ablateWorn(campaignId: string, id: string, by: number): ArmorSpChange[] {
    const row = this.requireCombatantRow(campaignId, id);
    if (row.kind !== 'npc') throw new ConflictError(ENCOUNTER_ERRORS.PLAYER_LOCKED);
    const armor = readArmor(row.armor);
    const changes = (['head', 'body'] as const).flatMap((loc): ArmorSpChange[] => {
      const before = armor[loc].current;
      armor[loc].current = Math.max(0, before - by);
      return before > 0 ? [{ inventory_id: null, name: `Armor (${loc})`, sp_before: before, sp_after: armor[loc].current }] : [];
    });
    this.db.prepare("UPDATE encounter_combatants SET armor = ? WHERE id = ? AND encounter_id = ? AND kind = 'npc'").run(JSON.stringify(armor), row.id, row.encounter_id);
    return changes;
  }

  /** Whether the player's row has a second attack of its Attack Action open. */
  attackGoesOn(campaignId: string): boolean {
    const view = this.getActive(campaignId);
    return actionNow(view?.combatants.find((c) => c.kind === 'player')?.turn_action ?? null, view?.round ?? null)?.more === true;
  }

  private writeAction(row: CombatantRow, action: TurnAction): void {
    this.db.prepare('UPDATE encounter_combatants SET turn_action = ? WHERE id = ? AND encounter_id = ?').run(JSON.stringify(action), row.id, row.encounter_id);
  }

  /** #649: clear the jam of an NPC's weapon (their Action, no check; the turn is not advanced). Player row -> 409. */
  clearNpcJam(campaignId: string, id: string, kind: NpcWeaponKind): { combatant: CombatantView; was_jammed: boolean } {
    const { combatant, was } = this.restoreNpcWeapon(campaignId, id, kind, 'jammed');
    return { combatant, was_jammed: was };
  }

  /** #521: the NPC picks its weapon up, their Action (Core PDF p.127). Player row -> 409. */
  pickUpNpcWeapon(campaignId: string, id: string, kind: NpcWeaponKind): { combatant: CombatantView; was_dropped: boolean } {
    const { combatant, was } = this.restoreNpcWeapon(campaignId, id, kind, 'dropped');
    return { combatant, was_dropped: was };
  }

  private restoreNpcWeapon(campaignId: string, id: string, kind: NpcWeaponKind, what: 'jammed' | 'dropped'): { combatant: CombatantView; was: boolean } {
    return this.db.transaction(() => {
      const row = this.requireCombatantRow(campaignId, id);
      if (row.kind === 'player') throw new ConflictError(ENCOUNTER_ERRORS.PLAYER_LOCKED);
      const was = readWeapons(row.weapons)[kind][what] === true;
      if (was) {
        if (what === 'jammed' && readWeapons(row.weapons)[kind].dropped) throw new ConflictError(MAGAZINE_ERRORS.ON_THE_GROUND);
        if (what === 'dropped' && this.holds(campaignId, readWeapons(row.weapons)[kind].taken_by)) throw new ConflictError(GRAPPLE_ERRORS.HELD);
        this.useAction(campaignId, row);
        this.writeWeapon(row, kind, { [what]: false });
      }
      return { combatant: this.getCombatant(campaignId, row.encounter_id, row.id), was };
    })();
  }

  /** #525: an NPC takes their shield in hand or drops it, their Action (Core PDF p.127). Player row -> 409. */
  setShield(campaignId: string, id: string, inHand: boolean): CombatantView {
    return this.db.transaction(() => {
      const row = this.requireCombatantRow(campaignId, id);
      if (row.kind === 'player') throw new ConflictError(ENCOUNTER_ERRORS.PLAYER_LOCKED);
      const shield = readShield(row.shield);
      if (!shield) throw new ConflictError(SHIELD_ERRORS.NOT_CARRIED);
      if (shield.in_hand !== inHand) {
        if (inHand && heldBody(readGrapples(row.grapples), readConditions(row.conditions), row.id)) throw new ConflictError(GRAPPLE_ERRORS.SHIELD);
        if (inHand && this.holds(campaignId, shield.taken_by)) throw new ConflictError(GRAPPLE_ERRORS.HELD);
        this.useAction(campaignId, row);
        this.writeShield(row, { ...shield, in_hand: inHand });
      }
      return this.getCombatant(campaignId, row.encounter_id, row.id);
    })();
  }

  /** #521: the shield is shot out of the NPC's hand. Synchronous, inside the attack's atomic unit. */
  dropShield(campaignId: string, id: string, takenBy?: string): void {
    const row = this.requireCombatantRow(campaignId, id);
    const shield = readShield(row.shield);
    if (shield) this.writeShield(row, { ...shield, in_hand: false, ...(takenBy ? { taken_by: takenBy } : {}) });
  }

  /** #525: the NPC's shield, or the body somebody holds (#526, the player too), takes this damage; what it cannot take is lost. Synchronous, inside the attack's atomic unit. */
  damageShield(campaignId: string, id: string, amount: number): ShieldInterposeResult {
    const row = this.requireCombatantRow(campaignId, id);
    const shield = toView(row).shield;
    if (!shieldUp(shield) || shield.kind === 'human') throw new ConflictError(SHIELD_ERRORS.NONE);
    const after = Math.max(0, shield.current - amount);
    if (shield.kind === 'corpse') this.writeConditions(row, after === 0 ? { corpse: undefined } : { corpse: { of: shield.of!, current: after, max: shield.max } });
    else this.writeShield(row, { ...shield, current: after });
    return {
      name: shield.name, hp_before: shield.current, hp_after: after, hp_max: shield.max,
      absorbed: shield.current - after, excess_lost: Math.max(0, amount - shield.current), destroyed: after === 0,
    };
  }

  private writeShield(row: CombatantRow, { current, max, in_hand, taken_by }: ShieldView): void {
    this.db.prepare('UPDATE encounter_combatants SET shield = ? WHERE id = ? AND encounter_id = ?')
      .run(JSON.stringify({ current, max, in_hand, ...(in_hand || !taken_by ? {} : { taken_by }) }), row.id, row.encounter_id);
  }

  // ── #526 Grapples, Prone, Unconscious ────────────────────────────────────

  private assertAwake(row: CombatantRow): void {
    const { unconscious, death_save_due: due, vehicle } = toView(row);
    if (vehicle) throw new ConflictError(VEHICLE_TARGET_ERRORS.NO_ACTION); // #590
    if (due) throw new ConflictError(DYING_ERRORS.DUE); // #531
    if (unconscious) throw new ConflictError(GRAPPLE_ERRORS.UNCONSCIOUS);
  }

  // ── #533 What a Critical Injury costs ────────────────────────────────────

  /** 409 in the Round whose Action an injury costs. */
  private static assertAction(row: CombatantRow, round: number | null): void {
    if (losesAction(readConditions(row.conditions), round)) throw new ConflictError(INJURY_ERRORS.NO_ACTION);
  }

  /** The same for the player's row, for what takes an Action without going through `useAction`. */
  assertPlayerAction(campaignId: string): void {
    const view = this.getActive(campaignId);
    if (view?.combatants.some((c) => c.kind === 'player' && c.no_action)) throw new ConflictError(INJURY_ERRORS.NO_ACTION);
  }

  /** The Action of the next Turn is lost: the one of this Round while it is still to come, before Initiative the first. Inside the caller's transaction. */
  loseAction(campaignId: string, id: string): void {
    const row = this.requireCombatantRow(campaignId, id);
    const state = this.requireTurnState(campaignId);
    const order = orderOf(this.views(state), state.round);
    const toCome = state.round === null || (state.active !== null && order.indexOf(id) > order.indexOf(state.active));
    this.markLost(row, (state.round ?? 1) + (toCome ? 0 : 1));
  }

  /** The Action of this Round is lost; one that is lost already in the Round before or after stays so. */
  private markLost(row: CombatantRow, round: number): void {
    const before = readConditions(row.conditions);
    if (losesAction(before, round - 1)) this.writeConditions(row, { no_action: round - 1, no_action_next: true });
    else this.writeConditions(row, { no_action: round, no_action_next: losesAction(before, round + 1) ? true : undefined });
  }

  /**
   * #612: whoever flashes out loses the Action of their running Turn while it is free, else that of their next Turn. `used`: the character spent it
   * in a way their row does not show. True: this Turn's. 409 when that Action is lost already. Inside the caller's transaction.
   */
  flashOut(campaignId: string, id: string, used: boolean): boolean {
    const row = this.requireCombatantRow(campaignId, id);
    const { round, active } = this.requireTurnState(campaignId);
    const before = readConditions(row.conditions);
    const now = round !== null && active === row.id && !used && actionNow(readTurnAction(row.turn_action), round) === null;
    if (now && losesAction(before, round)) throw new ConflictError(FLASH_ERRORS.LOST);
    if (now) this.markLost(row, round);
    else this.loseAction(campaignId, id);
    if (!now && JSON.stringify(readConditions(this.requireCombatantRow(campaignId, id).conditions)) === JSON.stringify(before)) throw new ConflictError(FLASH_ERRORS.LOST);
    return now;
  }

  /** How far somebody went on foot in the Turn that is going on, all of it. Takes no Action and never moves the Turn. */
  setMoved(campaignId: string, id: string, distance: number): CombatantView {
    return this.db.transaction(() => {
      const row = this.requireCombatantRow(campaignId, id);
      if (typeof row.defense_spot === 'string') throw new ConflictError(FIRE_ERRORS.NOT_ON_FOOT);
      const { round, active } = this.requireTurnState(campaignId);
      if (round === null || active !== row.id) throw new ConflictError(INJURY_ERRORS.NOT_THEIR_TURN);
      if (distance > 0 && toView(row).driving) throw new ConflictError(DRIVING_ERRORS.ON_FOOT); // #589
      if (distance > 0 && readConditions(row.conditions).no_move === round) throw new ConflictError(INJURY_ERRORS.NO_MOVE);
      this.writeConditions(row, { moved: distance > 0 ? { m: distance, round } : undefined });
      return this.getCombatant(campaignId, row.encounter_id, row.id);
    })();
  }

  /** The distance of the Turn that has ended, which is used up by asking; null: none, or they are gone. Inside the caller's transaction. */
  takeMoved(campaignId: string, id: string): { m: number; round: number } | null {
    const encounterId = this.activeEncounterId(campaignId);
    const row = encounterId === null ? undefined : this.combatantRow(campaignId, encounterId, id);
    const moved = row && readConditions(row.conditions).moved;
    if (!row || !moved) return null;
    this.writeConditions(row, { moved: undefined });
    return moved;
  }

  /** No Move Action in this Round. */
  loseMove(campaignId: string, id: string, round: number): void {
    this.writeConditions(this.requireCombatantRow(campaignId, id), { no_move: round });
  }

  // ── #531 Death Saves and death ───────────────────────────────────────────

  /**
   * This Turn begins at 0 HP: a Death Save comes first. `due: false` takes that back. False when none is due: one a Round, also when a Turn
   * comes back in the same Round. Synchronous, inside the caller's transaction.
   */
  setSaveDue(campaignId: string, id: string, due: boolean): boolean {
    const row = this.requireCombatantRow(campaignId, id);
    const round = this.requireTurnState(campaignId).round ?? undefined;
    const isDue = due && round !== undefined && readConditions(row.conditions).saved_in !== round;
    this.writeConditions(row, { save_due: isDue ? round : undefined });
    return isDue;
  }

  /**
   * Whether the Turn of this combatant passes over them: Unconscious, without a Death Save to roll, while somebody else in the queue can
   * act. With nobody awake the Turns go on as they are, so that the minute can end.
   */
  passesOver(campaignId: string, id: string): boolean {
    const state = this.turnState(campaignId);
    if (state === null || state.active !== id) return false;
    const views = this.views(state);
    const me = views.find((v) => v.id === id);
    if (!me?.unconscious || me.death_save_due) return false;
    const others = eligibleIds(views, id);
    return views.some((v) => others.has(v.id) && !v.unconscious);
  }

  /**
   * Dead: a Death Save failed. They are defeated for everybody, but a Turn that is going on ends with End Turn, so that it can still be
   * undone (#789). Synchronous, inside the caller's transaction.
   */
  die(campaignId: string, id: string): void {
    const row = this.requireCombatantRow(campaignId, id);
    this.writeConditions(row, { dead: true, save_due: undefined, stasis: undefined });
    this.db.prepare('UPDATE encounter_combatants SET defeated = 1 WHERE id = ? AND encounter_id = ?').run(row.id, row.encounter_id);
    this.afterDefeatChange(campaignId, row, true, true);
  }

  /** #531: a Death Save was rolled; an NPC's running penalty is on the row. */
  saved(campaignId: string, id: string, penalty: number | null): void {
    const row = this.requireCombatantRow(campaignId, id);
    this.writeConditions(row, { save_due: undefined, saved_in: this.turnState(campaignId)?.round ?? undefined });
    if (penalty !== null) this.db.prepare("UPDATE encounter_combatants SET death_save_penalty = ? WHERE id = ? AND encounter_id = ? AND kind = 'npc'").run(penalty, row.id, row.encounter_id);
  }

  /** The player's row of somebody who is not dead after all (a restored snapshot). */
  comeBack(campaignId: string, id: string): void {
    const row = this.requireCombatantRow(campaignId, id);
    this.writeConditions(row, { dead: undefined });
    this.db.prepare('UPDATE encounter_combatants SET defeated = 0 WHERE id = ? AND encounter_id = ?').run(row.id, row.encounter_id);
    this.afterDefeatChange(campaignId, row, false);
  }

  /** Uses the whole Action of the row in this Round; before Initiative nobody counts. Inside the caller's transaction, before what it is used for. */
  private useAction(campaignId: string, row: CombatantRow, turn?: TurnKey): void {
    this.assertNoReaction(campaignId, turn);
    this.assertAwake(row);
    const round = this.requireTurnState(campaignId).round;
    EncounterService.assertAction(row, round);
    if (actionNow(readTurnAction(row.turn_action), round) !== null) throw new ConflictError(ATTACK_ERRORS.USED);
    if (round !== null) this.writeAction(row, OTHER_ACTION(round));
  }

  /** `useAction` by id, for a Grab and what comes of it: held back by an ambush like an attack (#528). Synchronous, inside the caller's transaction. */
  takeAction(campaignId: string, id: string, at?: readonly string[], turn?: TurnKey): void {
    const row = this.requireCombatantRow(campaignId, id);
    this.assertAwake(row);
    this.useHeld(campaignId, row, at);
    this.useAction(campaignId, row, turn);
  }

  /** #786: first aid by somebody in the fight is their Action (Core PDF p.127). Synchronous, inside the caller's transaction. */
  takeAidAction(campaignId: string, id: string): CombatantView {
    const row = this.requireCombatantRow(campaignId, id);
    if (typeof row.defense_spot === 'string') throw new ConflictError(AID_ERRORS.DEFENSE);
    if (row.defeated === 1) throw new ConflictError(AID_ERRORS.DEFEATED);
    this.useAction(campaignId, row);
    return this.getCombatant(campaignId, row.encounter_id, id);
  }

  /** Whether whoever took something still has it: standing, awake and in this fight. */
  holds(campaignId: string, takerId: string | undefined): boolean {
    const encounterId = takerId === undefined ? null : this.activeEncounterId(campaignId);
    const row = encounterId === null ? undefined : this.combatantRow(campaignId, encounterId, takerId!);
    return row !== undefined && row.defeated !== 1 && !toView(row).unconscious;
  }

  private grapples(encounterId: string): StoredGrapple[] {
    return readGrapples((this.db.prepare('SELECT grapples FROM encounters WHERE id = ?').get(encounterId) as { grapples: unknown } | undefined)?.grapples);
  }

  private writeGrapples(encounterId: string, grapples: readonly StoredGrapple[]): void {
    this.db.prepare('UPDATE encounters SET grapples = ? WHERE id = ?').run(grapples.length ? JSON.stringify(grapples) : null, encounterId);
  }

  /** `undefined` takes a condition away. */
  private writeConditions(row: Pick<CombatantRow, 'id' | 'encounter_id'>, change: { [K in keyof StoredConditions]: StoredConditions[K] | undefined }): void {
    const stored = this.db.prepare('SELECT conditions FROM encounter_combatants WHERE id = ? AND encounter_id = ?').get(row.id, row.encounter_id) as { conditions: unknown } | undefined;
    // #589: whoever is out drives no more, also when they wake
    const out = change.unconscious !== undefined || change.stasis !== undefined || change.dead !== undefined;
    // #591: on top of one vehicle is not on top of the next
    const before = readConditions(stored?.conditions);
    const next = JSON.stringify({ ...before, ...('aboard' in change ? { outside: undefined, seat: change.outside ? undefined : this.seatFor(row, before, change.aboard) } : {}), ...change, ...(out ? { driving: undefined } : {}) });
    this.db.prepare('UPDATE encounter_combatants SET conditions = ? WHERE id = ? AND encounter_id = ?').run(next === '{}' ? null : next, row.id, row.encounter_id);
  }

  /** Takes somebody out of every Grapple. `dead`: a Human Shield stays in the hands of whoever holds it, as a body (p.185). */
  private endGrapplesOf(state: Pick<TurnState, 'id'>, id: string, dead = false): void {
    const grapples = this.grapples(state.id);
    const left = grapples.filter((g) => g.attacker !== id && g.defender !== id);
    if (left.length === grapples.length) return;
    const shield = dead ? grapples.find((g) => g.defender === id && g.human_shield !== undefined) : undefined;
    if (shield) this.writeConditions({ id: shield.attacker, encounter_id: state.id }, { corpse: { of: id, current: shield.human_shield!, max: shield.human_shield! } });
    this.writeGrapples(state.id, left);
  }

  private dropCorpseOf(state: Pick<TurnState, 'id'>, id: string): void {
    const rows = this.db.prepare('SELECT id, encounter_id, conditions FROM encounter_combatants WHERE encounter_id = ? AND conditions IS NOT NULL').all(state.id) as CombatantRow[];
    for (const row of rows) if (readConditions(row.conditions).corpse?.of === id) this.writeConditions(row, { corpse: undefined });
  }

  /** A won Grab holds. Synchronous like all of these, inside the caller's transaction, which has checked both. */
  startGrapple(campaignId: string, attacker: string, defender: string): void {
    const encounterId = this.requireCombatantRow(campaignId, attacker).encounter_id;
    this.requireCombatantRow(campaignId, defender);
    const grapples = this.grapples(encounterId);
    if ([attacker, defender].some((id) => grappleOf(grapples, id))) throw new ConflictError(GRAPPLE_ERRORS.BUSY);
    this.writeGrapples(encounterId, [...grapples, { attacker, defender }]);
  }

  /** Let go, thrown or broken. */
  endGrapple(campaignId: string, id: string): void {
    this.endGrapplesOf({ id: this.requireActiveEncounterId(campaignId) }, id);
  }

  /** The attacker takes the defender in front of them; `body` is the HP of the corpse they would leave. */
  equipHumanShield(campaignId: string, attacker: string, body: number): void {
    const encounterId = this.requireActiveEncounterId(campaignId);
    this.writeGrapples(encounterId, this.grapples(encounterId).map((g) => (g.attacker === attacker ? { ...g, human_shield: body } : g)));
  }

  dropCorpse(campaignId: string, id: string): void {
    this.writeConditions(this.requireCombatantRow(campaignId, id), { corpse: undefined });
  }

  /** One more Choke: the successive Rounds it makes. Before Initiative nobody counts Rounds: 0. */
  countChoke(campaignId: string, attacker: string): number {
    const state = this.requireTurnState(campaignId);
    if (state.round === null) return 0;
    let count = 0;
    this.writeGrapples(state.id, this.grapples(state.id).map((g) => {
      if (g.attacker !== attacker) return g;
      const chokes = nextChoke(g.chokes, state.round!);
      count = chokes.count;
      return { ...g, chokes };
    }));
    return count;
  }

  /** Out for a minute (`asleep`: for so many, until something wakes them, #600), or awake again. Whoever goes out lets go of what they hold, and of a body. */
  setUnconscious(campaignId: string, id: string, out: boolean, asleep?: number): void {
    const row = this.requireCombatantRow(campaignId, id);
    if (out && typeof row.defense_spot === 'string') throw new ConflictError(FIRE_ERRORS.NOT_ON_FOOT);
    const { id: encounterId, round } = this.requireTurnState(campaignId);
    this.writeConditions(row, out ? { unconscious: round === null ? 0 : round + (asleep ?? 1) * ROUNDS_PER_MINUTE, asleep, corpse: undefined } : { unconscious: undefined, asleep: undefined });
    if (out && grappleOf(this.grapples(encounterId), id)?.role === 'attacker') this.endGrapplesOf({ id: encounterId }, id);
  }

  /**
   * #600 (Core PDF p.347): Prone and asleep. False for somebody who is out for another reason: they are only Prone, and nothing wakes them early.
   * Inside the caller's transaction.
   */
  fallAsleep(campaignId: string, id: string, minutes: number): boolean {
    const row = this.requireCombatantRow(campaignId, id);
    this.setProne(campaignId, id, true);
    const { stasis, asleep, ...conditions } = readConditions(row.conditions);
    if (stasis || (isOut(conditions, this.requireTurnState(campaignId).round) && asleep === undefined)) return false;
    this.setUnconscious(campaignId, id, true, minutes);
    return true;
  }

  /** #600: damage or a touch wakes who sleeps, and nobody else. They stay Prone. Inside the caller's transaction. */
  wakeSleeper(campaignId: string, id: string): void {
    const row = this.requireCombatantRow(campaignId, id);
    if (readConditions(row.conditions).asleep !== undefined) this.writeConditions(row, { unconscious: undefined, asleep: undefined });
  }

  /** #601 (Core PDF p.346): a failed check: so many pieces, for a minute. Inside the caller's transaction. */
  addOutage(campaignId: string, id: string, pieces: number): void {
    const row = this.requireCombatantRow(campaignId, id);
    const { round } = this.requireTurnState(campaignId);
    const open = openOutages(readConditions(row.conditions), round);
    this.writeConditions(row, { outage: [...open, { pieces, until: round === null ? 0 : round + ROUNDS_PER_MINUTE - 1 }].slice(-OUTAGES_MAX) });
  }

  /** #601: the oldest failed check with a piece left to pick; `take` picks it. Null without one. */
  nextOutage(campaignId: string, id: string, take = false): Outage | null {
    const row = this.requireCombatantRow(campaignId, id);
    const [first, ...rest] = openOutages(readConditions(row.conditions), this.requireTurnState(campaignId).round);
    if (!first) return null;
    if (take) this.setOutages(row, first.pieces > 1 ? [{ ...first, pieces: first.pieces - 1 }, ...rest] : rest);
    return first;
  }

  private setOutages(row: Pick<CombatantRow, 'id' | 'encounter_id'>, outage: Outage[]): void {
    this.writeConditions(row, { outage: outage.length > 0 ? outage : undefined });
  }

  /** #600: the Action that wakes somebody; the player's is taken by the caller too. No roll. */
  wakeUp(campaignId: string, id: string, targetId: string): void {
    this.db.transaction(() => {
      const [row, target] = [this.requireCombatantRow(campaignId, id), this.requireCombatantRow(campaignId, targetId)];
      if (row.id === target.id) throw new ConflictError(GRAPPLE_ERRORS.WAKE_SELF);
      if ([row, target].some((c) => c.defeated === 1 || typeof c.defense_spot === 'string')) throw new ConflictError(GRAPPLE_ERRORS.NO_WAKE);
      const view = toView(target);
      if (view.stasis) throw new ConflictError(STASIS_ERRORS.INSIDE);
      if (!view.asleep) throw new ConflictError(GRAPPLE_ERRORS.NOT_ASLEEP);
      this.useAction(campaignId, row);
      this.wakeSleeper(campaignId, targetId);
    })();
  }

  setProne(campaignId: string, id: string, prone: boolean): void {
    const row = this.requireCombatantRow(campaignId, id);
    if (prone && typeof row.defense_spot === 'string') throw new ConflictError(FIRE_ERRORS.NOT_ON_FOOT);
    this.writeConditions(row, { prone: prone || undefined });
  }

  /** #773 (Core PDF p.347, p.349): on fire. A second fire counts only when it is worse. */
  ignite(campaignId: string, id: string, damage: number): void {
    const row = this.requireCombatantRow(campaignId, id);
    this.writeConditions(row, { burning: Math.max(damage, readConditions(row.conditions).burning ?? 0) });
  }

  /** The fire is out. */
  smother(campaignId: string, id: string): void {
    this.writeConditions(this.requireCombatantRow(campaignId, id), { burning: undefined });
  }

  /** An NPC puts out the fire on themselves: their Action; nobody is on board of a Defense to do it. The player's goes through `NetrunningService.extinguishFire`. */
  putOut(campaignId: string, id: string): CombatantView {
    return this.db.transaction(() => {
      const row = this.requireCombatantRow(campaignId, id);
      const { burning, hot_zone: zone } = readConditions(row.conditions);
      if (zone !== undefined) throw new ConflictError(HAZARD_ERRORS.HOT_ZONE); // #537
      if (burning === undefined) throw new ConflictError(GRAPPLE_ERRORS.NOT_BURNING);
      if (typeof row.defense_spot === 'string') throw new ConflictError(GRAPPLE_ERRORS.NO_CREW);
      this.useAction(campaignId, row);
      this.smother(campaignId, id);
      return this.getCombatant(campaignId, row.encounter_id, id);
    })();
  }

  /** What the table says about somebody (sleeping gas, a kick, a slap in the face): no Action, never the Turn. */
  setCondition(campaignId: string, id: string, change: { prone?: boolean; unconscious?: boolean; asleep?: boolean; machine?: boolean; mounted?: boolean; outage?: false; aboard?: string | null; outside?: boolean; moving?: boolean }): CombatantView {
    return this.db.transaction(() => {
      const row = this.requireCombatantRow(campaignId, id);
      if (change.aboard !== undefined) this.setAboard(campaignId, id, change.aboard, change.outside === true); // #590
      if (change.moving !== undefined) this.setMoving(campaignId, id, change.moving, true);
      if (change.prone !== undefined) this.setProne(campaignId, id, change.prone);
      if (change.unconscious !== undefined) this.setUnconscious(campaignId, id, change.unconscious);
      // #600: what the app does not roll itself (an NPC's sleep arrow, sleeping gas)
      if (change.asleep === false) this.wakeSleeper(campaignId, id);
      else if (change.asleep) {
        const now = toView(row);
        if (now.stasis) throw new ConflictError(STASIS_ERRORS.INSIDE);
        if (now.unconscious && !now.asleep) throw new ConflictError(GRAPPLE_ERRORS.UNCONSCIOUS);
        this.fallAsleep(campaignId, id, 1);
      }
      if (change.machine !== undefined) {
        if (row.kind !== 'npc' || typeof row.defense_spot === 'string') throw new ConflictError(GRAPPLE_ERRORS.MACHINE);
        this.writeConditions(row, { machine: change.machine || undefined });
      }
      if (change.mounted !== undefined) { // #602
        if (typeof row.defense_spot === 'string') throw new ConflictError(EXOTIC_ERRORS.DEFENSE_MOUNT);
        this.writeConditions(row, { mounted: change.mounted || undefined });
      }
      if (change.outage === false) this.setOutages(row, []); // #601
      return this.getCombatant(campaignId, row.encounter_id, id);
    })();
  }

  /** Get Up (p.128): the Action of an NPC here; the player's is taken by the caller too. */
  getUp(campaignId: string, id: string): CombatantView {
    return this.db.transaction(() => {
      const row = this.requireCombatantRow(campaignId, id);
      if (!readConditions(row.conditions).prone) throw new ConflictError(GRAPPLE_ERRORS.NOT_PRONE);
      this.useAction(campaignId, row);
      this.writeConditions(row, { prone: undefined });
      return this.getCombatant(campaignId, row.encounter_id, id);
    })();
  }

  // ── #589 Starting, stopping and driving a vehicle (Core PDF p.128-129, p.192-193) ──

  private onTheirFeet(row: CombatantRow): CombatantRow {
    if (typeof row.defense_spot === 'string') throw new ConflictError(DRIVING_ERRORS.DEFENSE);
    if (row.defeated === 1) throw new ConflictError(DRIVING_ERRORS.DOWN);
    return row;
  }

  /** Their Action; from the next Round on they are on top of the queue. Before Initiative there is no queue and no Action. Inside the caller's transaction, which has checked the vehicle. */
  startVehicle(campaignId: string, id: string, driving: Driving, entered = false): CombatantView {
    const row = this.onTheirFeet(this.requireCombatantRow(campaignId, id));
    const state = this.requireTurnState(campaignId);
    const views = this.views(state);
    if (views.some((v) => v.id === id && v.driving)) throw new ConflictError(DRIVING_ERRORS.ALREADY);
    if (views.some((v) => v.driving?.item === driving.item)) throw new ConflictError(DRIVING_ERRORS.TAKEN);
    // #590: getting in is an Action of its own, which a vehicle that is not on the board yet cannot tell
    const vehicle = views.find((v) => v.vehicle && vehicleKey(v) === driving.item);
    const me = views.find((v) => v.id === id);
    if (vehicle && state.round !== null && !entered && (me?.aboard !== vehicle.id || me.outside)) throw new ConflictError(VEHICLE_TARGET_ERRORS.GET_IN);
    this.useAction(campaignId, row);
    if (vehicle) this.setMoving(campaignId, vehicle.id, true);
    const was = topIn(readConditions(row.conditions).on_top, state.round ?? 0);
    this.writeConditions(row, { driving, aboard: vehicle?.id, ...(state.round === null ? {} : { on_top: { seq: lastPlaced(views) + 1, from: state.round + 1, ...(was === undefined ? {} : { was }) } }) });
    return this.getCombatant(campaignId, row.encounter_id, id);
  }

  /** Their Action. The place in the queue stays. */
  stopVehicle(campaignId: string, id: string): CombatantView {
    return this.db.transaction(() => {
      const row = this.onTheirFeet(this.requireCombatantRow(campaignId, id));
      const { driving } = toView(row);
      if (!driving) throw new ConflictError(DRIVING_ERRORS.NOT_DRIVING);
      this.useAction(campaignId, row);
      this.vehicleStopped(campaignId, driving.item);
      return this.getCombatant(campaignId, row.encounter_id, id);
    })();
  }

  /** Who drives this vehicle in the fight that is on. */
  driverOf(campaignId: string, item: string): CombatantView | null {
    return this.getActive(campaignId)?.combatants.find((c) => c.driving?.item === item) ?? null;
  }

  /** It stands still, and nobody drives it: no Action. */
  vehicleStopped(campaignId: string, item: string): void {
    const driver = this.driverOf(campaignId, item);
    if (driver) this.writeConditions(this.requireCombatantRow(campaignId, driver.id), { driving: undefined });
    const row = this.vehicleRow(campaignId, item);
    if (row) this.setMoving(campaignId, row.id, false);
  }

  /** Run (Core PDF p.128): an Action for one more Move Action, which the app does not count. Not for a driver, nor for somebody who cannot move. */
  run(campaignId: string, id: string): CombatantView {
    return this.db.transaction(() => {
      const row = this.onTheirFeet(this.requireCombatantRow(campaignId, id));
      const view = toView(row);
      if (view.driving) throw new ConflictError(DRIVING_ERRORS.RUN_DRIVER);
      this.assertAwake(row);
      if (!view.can_move) throw new ConflictError(DRIVING_ERRORS.RUN_STUCK);
      this.useAction(campaignId, row);
      return this.getCombatant(campaignId, row.encounter_id, id);
    })();
  }

  /** #595: NOS, the Action of whoever drives (Core PDF p.165). `spend` uses a tank up. Inside the caller's transaction; every refusal comes before the Action. */
  boost(campaignId: string, id: string, spend: (item: string) => void): CombatantView {
    const row = this.onTheirFeet(this.requireCombatantRow(campaignId, id));
    const { combatants, round, active_combatant_id: active } = this.getActive(campaignId)!;
    const view = combatants.find((c) => c.id === id)!;
    if (!view.driving) throw new ConflictError(DRIVING_ERRORS.NOT_DRIVING);
    const ride = this.vehicleRow(campaignId, view.driving.item);
    if (!ride?.vehicle?.item) throw new ConflictError(KIT_ERRORS.NO_NOS);
    if (round !== null && active !== id) throw new ConflictError(KIT_ERRORS.NOT_THEIR_TURN);
    if (!ride.vehicle.moving) throw new ConflictError(KIT_ERRORS.STANDS);
    if (!view.can_move) throw new ConflictError(KIT_ERRORS.NO_MOVE);
    if (isBoosted(ride.vehicle, round, active)) throw new ConflictError(KIT_ERRORS.BOOSTED);
    spend(ride.vehicle.item);
    this.useAction(campaignId, row);
    const of = this.requireCombatantRow(campaignId, ride.id);
    this.writeConditions(of, { vehicle: { ...readConditions(of.conditions).vehicle!, boosted: { round: round ?? 0, by: id } } });
    return this.getCombatant(campaignId, row.encounter_id, id);
  }

  /** An NPC's weapon or shield goes into somebody else's hands, or back into their own. */
  moveNpcItem(campaignId: string, id: string, item: NpcWeaponKind | 'shield', takenBy: string | null): void {
    const row = this.requireCombatantRow(campaignId, id);
    if (item !== 'shield') this.writeWeapon(row, item, takenBy === null ? { dropped: false } : { dropped: true, taken_by: takenBy });
    else if (takenBy !== null) this.dropShield(campaignId, id, takenBy);
    else {
      const shield = readShield(row.shield);
      if (shield) this.writeShield(row, { ...shield, in_hand: true });
    }
  }

  /** `row` must come from a campaign-scoped read in the caller's transaction (`combatantRow`, `requireCombatantRow`). */
  private writeWeapon(row: CombatantRow, kind: NpcWeaponKind, change: { jammed?: boolean; dropped?: boolean; taken_by?: string; name?: string }): void {
    const weapons = readWeapons(row.weapons);
    if (change.name !== undefined) {
      weapons[kind].name = change.name;
      delete weapons[kind].none; // #634
    }
    if (change.jammed !== undefined) weapons[kind].jammed = change.jammed;
    if (change.dropped !== undefined) {
      delete weapons[kind].dropped;
      delete weapons[kind].taken_by;
      if (change.dropped) Object.assign(weapons[kind], { dropped: true, ...takenBy(change) });
    }
    this.db.prepare("UPDATE encounter_combatants SET weapons = ? WHERE id = ? AND encounter_id = ? AND kind = 'npc'")
      .run(JSON.stringify(weapons), row.id, row.encounter_id);
  }

  /** Remove an NPC combatant of the active encounter; the player row cannot be removed (409 PLAYER_LOCKED). */
  remove(campaignId: string, id: string): void {
    this.db.transaction(() => {
      const row = this.requireCombatantRow(campaignId, id);
      if (row.kind === 'player') throw new ConflictError(ENCOUNTER_ERRORS.PLAYER_LOCKED);
      const state = this.requireTurnState(campaignId);
      if (toView(row).vehicle) this.emptyVehicle(campaignId, toView(row)); // #590
      this.endGrapplesOf(state, row.id);
      this.moveActiveFrom(state, row.id);
      this.anchorBefore(state, row.id);
      this.leaveAmbush(state.id, row.id);
      this.db.prepare("DELETE FROM encounter_combatants WHERE id = ? AND encounter_id = ? AND kind = 'npc'").run(row.id, row.encounter_id);
    })();
  }

  // ── #469 Initiative and turns ────────────────────────────────────────────

  /**
   * Roll Initiative for every row not yet rolled (REF + 1d10 + the `initiative` terms, Core PDF p.127-128; criticals
   * per FAQ p.2 through `rollPool`). The player rolls with `input.playerRef` and the request terms; NPCs with their row
   * REF (after the row's armor penalty, #649) and provider terms only. Any row to roll without REF -> 409 INITIATIVE_REF_MISSING before any write (never a
   * default). Ties are settled (`settleAndWrite`); the first roll sets round 1; then `ensureActive`.
   */
  rollInitiative(
    campaignId: string, input: InitiativeInput, rng: RngFn = defaultRng, registry: ModifierRegistry = MODIFIER_PROVIDERS,
  ): EncounterView {
    this.db.transaction(() => {
      const state = this.requireTurnState(campaignId);
      this.checkVersionRoom(state);
      const rows = this.db.prepare(`SELECT ${COMBATANT_COLUMNS} FROM encounter_combatants c
        JOIN encounters e ON e.id = c.encounter_id AND e.campaign_id = ? AND e.status = 'active'
        WHERE c.encounter_id = ? AND c.initiative IS NULL AND c.defense_spot IS NULL ORDER BY c.sort, c.id`).all(campaignId, state.id) as CombatantRow[];
      const refs = rows.map((row) => row.kind === 'player' ? input.playerRef : npcRef(toView(row)));
      if (refs.some((r) => r === null)) throw new ConflictError(TURN_ERRORS.INITIATIVE_REF_MISSING);
      if (input.playerLuck && !rows.some((row) => row.kind === 'player')) throw new ValidationError(LUCK_ERRORS.ROLL_TYPE);
      const playerTerms = [...input.playerTerms, ...spendLuck(this.db, campaignId, input.playerLuck ?? 0, 'initiative')];
      rows.forEach((row, i) => this.rollOne(
        state, row, refs[i] as number, row.kind === 'player' ? playerTerms : [], rng, registry,
        row.kind === 'player' ? input.playerArmorPenalty : readArmorPenalty(row.armor_penalty),
        row.kind === 'player' ? { speedware: input.playerSpeedware, role: input.playerRole } : {},
      ));
      this.settleAndWrite(state, (id) => {
        const v = this.views(state).find((x) => x.id === id);
        if (v === undefined) return null;
        return v.kind === 'player' ? input.playerRef : npcRef(v);
      }, rng);
      if (state.round === null) {
        this.writeTurn(state, state.active, 1);
        const ambush = this.ambushOf(state.id);
        if (ambush) this.writeAmbush(state.id, { ...ambush, held: [] }); // #528: whoever has not attacked by now acts in the queue
        // #526: whoever is out already is out for a minute from now
        for (const v of this.views(state)) if (v.unconscious && this.isOutForAMinute(campaignId, v.id)) {
          const { asleep = 1 } = readConditions(this.requireCombatantRow(campaignId, v.id).conditions); // #600
          this.writeConditions({ id: v.id, encounter_id: state.id }, { unconscious: 1 + asleep * ROUNDS_PER_MINUTE });
        }
        for (const v of this.views(state)) if (v.outage) { // #601
          const { outage = [] } = readConditions(this.requireCombatantRow(campaignId, v.id).conditions);
          this.writeConditions({ id: v.id, encounter_id: state.id }, { outage: outage.map((o) => ({ ...o, until: o.until || ROUNDS_PER_MINUTE })) });
        }
      }
      this.ensureActive(state);
    })();
    return this.getActive(campaignId) as EncounterView;
  }

  /**
   * End the active turn: compare-and-swap on the expected active id and version (`null` matches only no active row),
   * then the next rolled, not defeated combatant in queue order; past the end it wraps to round + 1.
   * 409: INITIATIVE_NOT_ROLLED, TURN_CHANGED, NO_ELIGIBLE_COMBATANT, TURN_LIMIT.
   */
  nextTurn(campaignId: string, expected: { activeId: string | null; version: number }): EncounterView {
    this.db.transaction(() => {
      this.assertNoReaction(campaignId);
      const state = this.requireTurnState(campaignId);
      if (state.round === null) throw new ConflictError(TURN_ERRORS.INITIATIVE_NOT_ROLLED);
      const views = this.views(state);
      if (liveActive(state, views) !== expected.activeId || state.version !== expected.version) {
        throw new ConflictError(TURN_ERRORS.TURN_CHANGED);
      }
      this.assertSaved(views, expected.activeId);
      if (!this.advance(state, views)) throw new ConflictError(TURN_ERRORS.NO_ELIGIBLE_COMBATANT);
    })();
    return this.getActive(campaignId) as EncounterView;
  }

  /** The combatant whose turn it is in the campaign's active encounter, or null. For the Netrunning epic's NET turns. */
  activeCombatant(campaignId: string): CombatantView | null {
    const state = this.turnState(campaignId);
    if (state === null || state.active === null) return null;
    const row = this.combatantRow(campaignId, state.id, state.active);
    return row ? toView(row) : null;
  }

  /** True only when `combatantId` is the active combatant of the campaign's active encounter (Netrunning epic hook). */
  isActiveCombatant(campaignId: string, combatantId: string): boolean {
    return this.activeCombatant(campaignId)?.id === combatantId;
  }

  /**
   * Netrunning epic hook (A4): when a NET turn ends, the netrunner's queue turn ends too. In one transaction, if the
   * stored active id equals `combatantId`, advance exactly like next-turn (same rules, version bump) and return the
   * view; else null and nothing written.
   */
  endTurnIfActive(campaignId: string, combatantId: string): EncounterView | null {
    const advanced = this.db.transaction((): boolean => {
      const state = this.turnState(campaignId);
      if (state === null || state.round === null) return false;
      const views = this.views(state);
      if (liveActive(state, views) !== combatantId) return false;
      this.assertSaved(views, combatantId);
      return this.advance(state, views);
    })();
    return advanced ? this.getActive(campaignId) : null;
  }

  /** #531: a Turn does not end before the Death Save it began with. */
  private assertSaved(views: readonly CombatantView[], id: string | null): void {
    if (views.some((v) => v.id === id && v.death_save_due)) throw new ConflictError(DYING_ERRORS.DUE);
  }

  /** 409 TURN_LIMIT when `turn_version` cannot grow (S7). */
  private checkVersionRoom(state: TurnState): void {
    if (state.version >= TURN_VERSION_MAX) throw new ConflictError(TURN_ERRORS.TURN_LIMIT);
  }

  /**
   * Write `active_combatant_id` and `round`, bumping `turn_version`; compare-and-swap on the version this transaction
   * read (0 changes -> 409 TURN_CHANGED). `state` is updated in place.
   */
  private writeTurn(state: TurnState, active: string | null, round: number | null): void {
    this.checkVersionRoom(state);
    const result = this.db.prepare(`UPDATE encounters SET active_combatant_id = ?, round = ?, turn_version = turn_version + 1,
      updated_at = ? WHERE id = ? AND campaign_id = ? AND status = 'active' AND turn_version = ?`)
      .run(active, round, now(), state.id, state.campaign_id, state.version);
    if (result.changes === 0) throw new ConflictError(TURN_ERRORS.TURN_CHANGED);
    // A Death Save belongs to the Turn that began with it: one that was never rolled (healed first) does not come back later
    for (const { id, save_due } of this.saveMarks(state.id)) if (save_due !== undefined) this.writeConditions({ id, encounter_id: state.id }, { save_due: undefined });
    state.active = active;
    state.round = round;
    state.version += 1;
  }

  /** Move to the next eligible combatant after the live active one (wrap -> round + 1); false when none is eligible. */
  private advance(state: TurnState, views: readonly CombatantView[]): boolean {
    const next = nextInQueue(orderOf(views, state.round), eligibleIds(views), liveActive(state, views));
    if (next.id === null) return false;
    this.turnEnded(state);
    this.passTo(state, next);
    return true;
  }

  /**
   * A1: when `leavingId` (removed or defeated) is the active row, the turn passes to its successor among rolled, not
   * defeated rows other than it (wrap -> round + 1); with none, active NULL and the round unchanged.
   */
  private moveActiveFrom(state: TurnState, leavingId: string): void {
    if (state.active !== leavingId) return;
    const views = this.views(state);
    const next = nextInQueue(orderOf(views, state.round), eligibleIds(views, leavingId), leavingId);
    this.turnEnded(state);
    if (next.id === null) this.writeTurn(state, null, state.round);
    else this.passTo(state, next, leavingId);
  }

  /** The Turn goes to `next`, in a new Round when the queue is through. Whoever comes with that Round (#542), or gets their place on top with it (#589), may be first. */
  private passTo(state: TurnState, next: { id: string | null; wrapped: boolean }, leavingId?: string): void {
    const round = (state.round ?? 1) + (next.wrapped ? 1 : 0);
    let first = next.id;
    if (next.wrapped) {
      this.traumaArrives(state, round);
      const views = this.views(state);
      first = nextInQueue(orderOf(views, round), eligibleIds(views, leavingId), null).id;
    }
    this.writeTurn(state, first, round);
  }

  private saveMarks(encounterId: string): { id: string; save_due?: number }[] {
    const rows = this.db.prepare('SELECT id, conditions FROM encounter_combatants WHERE encounter_id = ? AND conditions IS NOT NULL').all(encounterId) as { id: string; conditions: unknown }[];
    return rows.map(({ id, conditions }) => ({ id, save_due: readConditions(conditions).save_due }));
  }

  // ── #542 Trauma Team ─────────────────────────────────────────────────────

  traumaCall(campaignId: string): TraumaCall | null {
    return readCall(this.db.prepare("SELECT trauma_team FROM encounters WHERE campaign_id = ? AND status = 'active'").pluck().get(campaignId));
  }

  /** Inside the caller's transaction. */
  setTraumaCall(campaignId: string, call: TraumaCall): void {
    this.db.prepare("UPDATE encounters SET trauma_team = ? WHERE campaign_id = ? AND status = 'active'").run(JSON.stringify(call), campaignId);
  }

  // ── #640 Corporate police ────────────────────────────────────────────────

  corpPolice(campaignId: string): PoliceCall | null {
    return readPolice(this.db.prepare("SELECT corp_police FROM encounters WHERE campaign_id = ? AND status = 'active'").pluck().get(campaignId));
  }

  /** Inside the caller's transaction. */
  setCorpPolice(campaignId: string, call: PoliceCall): void {
    this.db.prepare("UPDATE encounters SET corp_police = ? WHERE campaign_id = ? AND status = 'active'").run(JSON.stringify(call), campaignId);
  }

  /** The team comes with this Round, on top of the Initiative queue (Core PDF p.225), as many as the tracker has room for. No dice. A stored row that cannot be used stays away: it must never stop the queue. */
  private traumaArrives(state: TurnState, round: number): void {
    const call = this.traumaCall(state.campaign_id);
    if (!call || call.here || round < call.round) return;
    const views = this.views(state);
    const team = call.team.slice(0, Math.max(0, COMBATANT_LIMITS.combatants - views.length));
    if (team.length === 0 && call.team.length > 0) return; // no room: they come with the first Round that has some
    const top = Math.max(0, ...views.flatMap((v) => v.initiative ?? []));
    const raised = lastPlaced(views);
    const here = team.flatMap(({ medic, weapon, row }, i) => {
      const weapons = readWeapons(null);
      if (weapon) weapons[weapon.kind].name = weapon.name;
      let id: string;
      try {
        id = this.insertNpc(state.campaign_id, state.id, row, weapons);
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        console.warn('[encounter] a stored Trauma Team member cannot be used');
        return [];
      }
      this.db.prepare('UPDATE encounter_combatants SET initiative = ? WHERE id = ? AND encounter_id = ?')
        .run(Math.min(INITIATIVE_LIMITS.value[1], top + team.length - i), id, state.id);
      if (raised > 0) this.writeConditions({ id, encounter_id: state.id }, { on_top: { seq: raised + team.length - i, from: round } }); // #589: also above whoever was placed there before
      return [{ id, medic }];
    });
    this.setTraumaCall(state.campaign_id, { tier: call.tier, round: call.round, team: [], here });
  }

  /** A8: with Initiative rolled and no live active row, the first eligible row in queue order becomes active (round unchanged). */
  private ensureActive(state: TurnState): void {
    if (state.round === null) return;
    const views = this.views(state);
    if (liveActive(state, views) !== null) return;
    const next = nextInQueue(orderOf(views, state.round), eligibleIds(views), null);
    if (next.id !== null) this.writeTurn(state, next.id, state.round);
  }

  /** After a `defeated` PATCH: 0 -> 1 on the active row moves the turn on, unless the row `stays` active (#531); 1 -> 0 (revive) runs `ensureActive`. */
  private afterDefeatChange(campaignId: string, row: CombatantRow, defeated: boolean | undefined, stays = false): void {
    if (defeated === undefined || defeated === (row.defeated === 1)) return;
    const state = this.requireTurnState(campaignId);
    const view = toView(row);
    if (view.vehicle) { // #590: a vehicle has no Turn, no Grapple and nobody to fear
      if (defeated) this.emptyVehicle(campaignId, view);
      return;
    }
    if (defeated) {
      this.facedowns.defeated(campaignId, row.kind === 'player' ? { player: this.rowIds(state.id) } : { npc: row.id });
      this.endGrapplesOf(state, row.id, true);
      this.writeConditions(row, { driving: undefined }); // #589
      const ambush = this.ambushOf(state.id);
      if (ambush?.held.includes(row.id)) this.writeAmbush(state.id, withoutHeld(ambush, row.id));
      if (!stays) this.moveActiveFrom(state, row.id);
    } else {
      this.dropCorpseOf(state, row.id); // #526: whoever is back is nobody's corpse
      const ambush = this.ambushOf(state.id);
      if (ambush?.killed.includes(row.id)) this.writeAmbush(state.id, { ...ambush, killed: ambush.killed.filter((id) => id !== row.id) }); // #528: nor killed at once
      this.ensureActive(state);
    }
  }

  /** Roll one row's Initiative and write it (scoped by encounter id). Bounds are checked before the UPDATE. */
  private rollOne(
    state: TurnState, row: CombatantRow, ref: number, terms: readonly RollModifier[], rng: RngFn, registry: ModifierRegistry,
    armorPenalty?: number, own: Pick<ModifierContext, 'speedware' | 'role'> = {},
  ): void {
    const applied = buildAppliedModifiers('initiative', { combatant: toView(row), ...own }, terms, registry);
    const pool = rollPool(ref, 0, sumModifiers(applied), rng);
    if (!isInitiativeValue(pool.total)) throw new Error(INITIATIVE_OUT_OF_RANGE);
    const record: InitiativeRoll = { ref, d10: pool.d10Roll, applied_modifiers: applied, tie_breaks: [] };
    if (armorPenalty !== undefined && Number.isInteger(armorPenalty) && armorPenalty >= -10 && armorPenalty <= -1) {
      record.armor_penalty = armorPenalty;
    }
    if (pool.explodingD10 !== undefined) record.exploding_d10 = pool.explodingD10;
    if (pool.penaltyD10 !== undefined) record.penalty_d10 = pool.penaltyD10;
    this.db.prepare('UPDATE encounter_combatants SET initiative = ?, initiative_roll = ? WHERE id = ? AND encounter_id = ?')
      .run(pool.total, recordJson(record), row.id, state.id);
  }

  /**
   * Settle every Initiative tie of the encounter (owner ruling F-S06-001, `settleInitiativeTies`) and write the new
   * tie-breaks. A re-roll is a full Initiative from the stored record (its REF and its term sum, A2); a row whose
   * record is invalid re-rolls with `currentRefOf(id)` and sum 0 (null -> 409 INITIATIVE_REF_MISSING) and keeps its
   * stored record (it orders by `sort, id` among equals). Fail-safe (Assumption 10): a 257th tie-break for any row
   * throws a plain Error (500, one fixed log line); the transaction rolls back, there is no id fallback.
   */
  private settleAndWrite(state: TurnState, currentRefOf: (id: string) => number | null, rng: RngFn): void {
    const views = this.views(state);
    const byId = new Map(views.map((v) => [v.id, v]));
    const entries = queueEntries(views);
    const counts = new Map(entries.map((e) => [e.id, e.tie_breaks.length]));
    const seqs = settleInitiativeTies(entries, (id) => {
      const n = counts.get(id) as number;
      if (n >= INITIATIVE_LIMITS.tieBreaks) {
        console.error(TIE_FAIL_SAFE);
        throw new Error(TIE_FAIL_SAFE);
      }
      counts.set(id, n + 1);
      const record = byId.get(id)?.initiative_roll ?? null;
      const ref = record !== null ? record.ref : currentRefOf(id);
      if (ref === null) throw new ConflictError(TURN_ERRORS.INITIATIVE_REF_MISSING);
      const total = rollPool(ref, 0, record !== null ? sumModifiers(record.applied_modifiers) : 0, rng).total;
      if (!isInitiativeValue(total)) throw new Error(INITIATIVE_OUT_OF_RANGE);
      return total;
    });
    const write = this.db.prepare('UPDATE encounter_combatants SET initiative_roll = ? WHERE id = ? AND encounter_id = ?');
    for (const e of entries) {
      const record = byId.get(e.id)?.initiative_roll ?? null;
      const seq = seqs.get(e.id) as number[];
      if (record === null || seq.length === record.tie_breaks.length) continue;
      write.run(recordJson({ ...record, tie_breaks: seq }), e.id, state.id);
    }
  }

  /**
   * One synchronous transaction for a hit on an NPC: re-read the encounter (active, this campaign; else 404 Encounter)
   * and the NPC row (else 404 Combatant), call `fn` (synchronous) with the fresh view, write `update` when given.
   * A throw inside `fn` rolls the transaction back. Defeated checks are the caller's (CombatService), inside `fn`.
   * `before` (CombatService's test-only `beforeUnit` hook) runs as the first statement inside the transaction, before
   * the re-read; a `db.transaction` it opens through this service is a savepoint of this one.
   */
  withNpcTarget<T>(
    campaignId: string, encounterId: string, combatantId: string,
    fn: (target: CombatantView) => { result: T; update?: NpcHitUpdate },
    before?: () => void,
  ): T {
    return this.db.transaction((): T => {
      before?.();
      this.requireActive(campaignId, encounterId);
      const row = this.combatantRow(campaignId, encounterId, combatantId);
      if (!row || row.kind !== 'npc') throw new NotFoundError('Combatant');
      const target = toView(row);
      const { result, update } = fn(target);
      if (update) {
        const max = target.hp?.max ?? 0;
        const armor = { head: readSp(update.armor.head), body: readSp(update.armor.body) };
        this.db.prepare(`UPDATE encounter_combatants SET hp_current = ?, armor = ?, critical_injuries = ?, death_save_penalty = ?
          WHERE id = ? AND encounter_id = ? AND kind = 'npc'`).run(
          clampInt(update.hp_current, 0, max), JSON.stringify(armor),
          JSON.stringify(update.critical_injuries.slice(0, MAX_STORED_INJURIES)),
          clampInt(update.death_save_penalty, 0, MAX_RUNNING_PENALTY), row.id, row.encounter_id);
        if (update.damaged) this.wakeSleeper(campaignId, row.id);
        const loss = (target.hp?.current ?? 0) - clampInt(update.hp_current, 0, max);
        const worn = armor.body !== null && armor.body.current !== target.armor.body?.current; // #593: what wears down its armor only, too
        if (target.vehicle && (loss > 0 || worn)) this.vehicleHit(campaignId, target, loss, armor.body?.current);
      }
      return result;
    })();
  }

  /** #590: an owned vehicle loses its SDP where it is kept; one at 0 stands still. */
  private vehicleHit(campaignId: string, view: CombatantView, loss: number, sp?: number): void {
    if (view.vehicle?.item !== undefined) {
      if (!this.onVehicleHit) throw new Error('[encounter] nobody writes the SDP of an owned vehicle'); // never a silent second count
      this.onVehicleHit(campaignId, view.vehicle.item, loss, sp);
    }
    if (this.vehicleRow(campaignId, vehicleKey(view))?.hp?.current === 0) this.vehicleStopped(campaignId, vehicleKey(view));
  }

  /**
   * `withNpcTarget` for an NPC of the campaign's active encounter named by its id alone (#655). One transaction: no
   * active encounter or a foreign id -> 404 Combatant, the player row -> 409 PLAYER_LOCKED.
   */
  withActiveNpc<T>(
    campaignId: string, combatantId: string, fn: (target: CombatantView) => { result: T; update?: NpcHitUpdate },
  ): T {
    return this.db.transaction((): T => {
      const row = this.requireCombatantRow(campaignId, combatantId);
      if (row.kind === 'player') throw new ConflictError(ENCOUNTER_ERRORS.PLAYER_LOCKED);
      return this.withNpcTarget(campaignId, row.encounter_id, row.id, fn);
    })();
  }
}

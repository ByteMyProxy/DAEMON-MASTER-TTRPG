/** Interface rank, NET Action budget and jack-in kit (Core Rulebook PDF p.33, p.148, p.197-199). Pure; server and renderer. */
import { programNameKey, type NetArchitectureRow } from '../types/gamedata.js';
import { DEFAULT_NET_RATING, type ActiveProgram, type DemonNode, type EnemyRunner, type ICENode, type NetFloor, type NetRating, type NetrunState } from '../types/netrun.js';
import { isPursuer } from '../data/pursuit.js';
import { readCyberware, type CyberwareLookup, type CyberwareRowInput } from '../data/cyberwareInstall.js';
import { readShorted } from '../data/cyberwareCondition.js';
import { parseJsonObject } from '../utils/rawObject.js';
import { canonicalCyberwareName as canon } from '../utils/cyberware.js';

/** Every refusal here is a 409 with one of these fixed texts. */
export const NETRUN_ERRORS = {
  NOT_NETRUNNER: 'Only a Netrunner can jack in: Interface is their Role Ability.',
  RANK_MISSING: 'The character sheet has no Interface rank.',
  NO_NEURAL_LINK: 'Jacking in needs an installed, working Neural Link.',
  NO_PLUGS: 'Jacking in needs installed, working Interface Plugs.',
  PLUGS_IN_USE: 'Your Interface Plugs are in the Linear Frame you wear or the vehicle you drive: free them first.',
  NO_DECK: 'Jacking in needs a cyberdeck you own. With several, equip or pick one.',
  NO_NET_ACTIONS: 'No NET Actions left this Turn.',
  NOT_YOUR_TURN: 'It is not your Turn in the Initiative queue.',
  MEAT_TAKEN: 'You took a Meat Action this Turn, so your NET Actions are gone.',
  NET_TAKEN: 'You used NET Actions this Turn, so you have no Meat Action.',
  BLIND_MEAT: 'Without goggles you are Unconscious in Meatspace until you Jack Out.',
  ALREADY_IN: 'You are already jacked in. Jack out first.',
  DELETE_IN_RUN: 'You are jacked in to this Architecture. Jack out before you delete it.',
  DECK_SWITCH: 'Switching cyberdecks is a Meat Action, and this Turn went to NET Actions.',
  PROGRAM_KIND: 'Only Boosters, Defenders and your own Black ICE are activated by hand. An Attacker runs when you attack with it.',
  PROGRAM_DESTROYED: 'That program is Destroyed.',
  PROGRAM_RUNNING: 'That program is already running. Deactivate it first.',
  PROGRAM_NOT_RUNNING: 'That program is not running.',
  PROGRAM_USED: 'That copy was already activated this Round.',
  PROGRAM_RUN_USED: 'That copy was already used in this Netrun.',
  DEFENDER_RUNNING: 'Another copy of that Defender is already running.',
  NO_ATTACKER: 'No copy of that program can attack this Round.',
  NOT_ATTACKER: 'That program is not an Attacker.',
  ANTI_PERSONNEL: 'That Attacker works only on a Netrunner, not on Black ICE.',
  RUNNER_NO_WIPE: 'That Netrunner has no program left that this Attacker could destroy.',
  RUNNER_NO_PROGRAM: 'That Netrunner has no program running that this Attacker could hit.',
  RUNNER_SLIDE: 'You can only Slide away from Black ICE, not from a Netrunner.',
  RUNNER_HERE: 'That Netrunner is already in this Architecture.',
  RUNNER_MANY: 'There are already three enemy Netrunners in this Architecture.',
  RUNNER_ROW: 'That combatant cannot be the enemy Netrunner: it is the player, defeated, or has no HP.',
  RUNNER_NAMES: 'Several combatants have that name. Pick one of them.',
  RUNNER_TRACKER: 'Initiative is rolled: first give this Netrunner a place in the combat tracker, with an Initiative.',
  RUNNER_PROGRAM: 'An enemy Netrunner can only be given Attackers, Defenders and Boosters.',
  RUNNER_HARDWARE: 'That is not a piece of cyberdeck hardware.',
  ATTACK_UNKNOWN: 'The imported rulebook data does not say what that attack does.',
  NO_ICE: 'There is no active Black ICE here to act against.',
  ICE_NEEDS_TARGET: 'In combat your Black ICE cannot lie in wait, and there is no enemy in reach to send it at.',
  ICE_PERSONNEL: 'That Black ICE hunts only Netrunners, so it needs one as its target.',
  DEMON_SLIDE: 'Nobody slides away from a Demon: it always knows where you are.',
  SLIDE_USED: 'You can only try to Slide once per Turn.',
  SLIDE_FLOOR: 'A Slide takes you to a floor next to this one.',
  SLIDE_NOWHERE: 'There is no floor you could Slide to.',
  LOCKED_DOWN: 'You are held: no deeper floor for now. The way back up is open.',
  LOCKED_IN: 'You are held: no safe Jack Out for now. An unsafe exit still works.',
  NOT_ADJACENT: 'You move one floor at a time, along your branch.',
  PASSWORD_CLOSED: 'A closed Password bars the way down. Use Backdoor, or find out the Password.',
  NO_PASSWORD: 'There is no closed Password on this floor.',
  NOTHING_BELOW: 'There is nothing further down from here.',
  NO_FILE: 'There is no File on this floor.',
  FILE_KNOWN: 'You already know what this File is.',
  NO_NODE: 'There is no Control Node on this floor.',
  NODE_HELD: 'You already hold this Control Node.',
  NODE_NOT_HELD: 'You do not hold that Control Node.',
  NODE_USED: 'That Control Node was already used this Turn.',
  NODE_BROKEN: 'A Virus keeps this Control Node from working.',
  NO_VIRUS: 'Tell the GM what the Virus should do. The GM sets its DV and what it costs.',
  NOT_LOWEST: 'A Virus can only be left on the lowest floor.',
  VIRUS_IN_WORK: 'You are still working on another Virus. Finish it or drop it.',
  DV_UNKNOWN: 'The DV of this floor is unknown: import the Core Rulebook, or extract it again.',
  NO_FIRE: 'Your cyberdeck is not on fire.',
  MEAT_USED: 'You already took your Meat Action this Turn.',
  NOTHING_SAVED: 'There is nothing in the Backup Drive.',
} as const;

/** Shown when the kit has no viewer (`NetrunState.blind_in_meatspace`). */
export const BLIND_IN_MEATSPACE = 'No Virtuality Goggles: while jacked in you are as good as Unconscious in Meatspace.';

export const INTERFACE_RANK_MAX = 10;
/** The world-state schema's maximum for a list of programs. */
export const MAX_PROGRAMS = 20;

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

/**
 * What this Turn went to, jacked in or not (Core PDF p.198). `key` is the combat Round (`<encounter>:<round>`), absent without
 * Initiative: only an active run counts its own Turns then.
 */
export function actionTaken(state: { netrun_state?: NetrunState; meat_turn_key?: string }, key: string | undefined): 'net' | 'meat' | undefined {
  const run = state.netrun_state;
  if (run?.turn_action && (run.active || (key !== undefined && run.turn_key === key))) return run.turn_action;
  return key !== undefined && state.meat_turn_key === key ? 'meat' : undefined;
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
 * runner can see Meatspace while jacked in. A piece counts only while installed and working. `frameSets`: the sets of Interface Plugs
 * that a worn Linear Frame takes (#610); each set is in one thing at a time.
 */
export function netrunningKit(rows: readonly KitRow[], lookup: CyberwareLookup, frameSets = 0): { error: string | null; seesMeatspace: boolean } {
  const names = readCyberware(rows, lookup).filter((s) => s.working).map((s) => canon(s.name));
  const working = new Set(names);
  const seesMeatspace = working.has(VIEWERS.cyberware)
    || rows.some((r) => r.item_category === 'gear' && canon(r.item_name) === VIEWERS.gear && readShorted(parseJsonObject(r.item_data)) === null);
  const error = !working.has(NEURAL_LINK) ? NETRUN_ERRORS.NO_NEURAL_LINK : !working.has(PLUGS) ? NETRUN_ERRORS.NO_PLUGS
    : frameSets > 0 && names.filter((n) => n === PLUGS).length <= frameSets ? NETRUN_ERRORS.PLUGS_IN_USE : null;
  return { error, seesMeatspace };
}

/** Black ICE that can be fought from a floor: the active nodes on it, then the ones pursuing. The first is the default target. */
export function iceInReach(floors: readonly NetFloor[], current: number): ICENode[] {
  const here = floors[current]?.ice ?? [];
  return [
    ...here.filter((i) => i.status === 'active'),
    ...floors.flatMap((f) => f.ice).filter((i) => !here.includes(i) && isPursuer(i)),
  ];
}

/** What the runner can fight: Black ICE, a Demon or an enemy Netrunner. */
export type Foe = ICENode | DemonNode | EnemyRunner;
export const isDemon = (foe: Foe): foe is DemonNode => 'net_actions' in foe;
export const isRunner = (foe: Foe): foe is EnemyRunner => 'hp' in foe;
/** What a hit takes away: HP of a Netrunner, REZ of anything else. */
export const foeHealth = (foe: Foe): { current: number; max: number } => (isRunner(foe) ? foe.hp : foe.rez);

/** At most this many enemy Netrunners act at once; the run remembers more that are out. Invented limits. */
export const MAX_RUNNERS = 3;
export const MAX_STORED_RUNNERS = 10;
export const MAX_RUNNER_HARDWARE = 10;
export const activeRunners = (netrunners: readonly EnemyRunner[] = []): EnemyRunner[] => netrunners.filter((r) => r.status === 'active');

/**
 * Every Demon that acts against the runner. It knows its whole Architecture and no Password stops it (Core PDF p.213), so the
 * floor does not matter. One that still waits (#577, p.433) is not here, though it runs its Control Nodes.
 */
export const activeDemons = (floors: readonly NetFloor[]): DemonNode[] =>
  floors.flatMap(({ demon }) => (demon?.status === 'active' && demon.waits_for === undefined ? [demon] : []));

/**
 * Everything the runner can fight from a floor. The first is the default target: a Demon only when no Black ICE is there.
 * Enemy Netrunners move as freely as the runner (Core PDF p.199), so they are in reach from any floor; a caller that cannot
 * act against them leaves them out.
 */
export const foesInReach = (floors: readonly NetFloor[], current: number, netrunners: readonly EnemyRunner[] = []): Foe[] =>
  [...iceInReach(floors, current), ...activeDemons(floors), ...activeRunners(netrunners)];

/**
 * Black ICE met in this run that still runs, the last one met first: each applies its effect when the runner leaves
 * unsafely (Core PDF p.199). Sliding past one does not Derez it.
 */
export function encounteredIce(floors: readonly NetFloor[]): ICENode[] {
  return floors.flatMap((f) => f.ice)
    .filter((i) => isPursuer(i) || (i.met !== undefined && (i.status === 'active' || i.status === 'bypassed')))
    .sort((a, b) => (b.met ?? 0) - (a.met ?? 0));
}

type Place = { depth: number; branch: string };

/**
 * Where each label lies: "3a" is depth 3 on branch "a". A label without a number lies one below the entry before it, on no
 * branch of its own.
 */
function places(floors: readonly NetFloor[]): Place[] {
  const out: Place[] = [];
  for (const { level } of floors) {
    const [, digits, rest] = /^(\d+)(.*)$/s.exec(String(level ?? '').trim()) ?? [];
    out.push(digits === undefined
      ? { depth: (out.at(-1)?.depth ?? -1) + 1, branch: '' }
      : { depth: Number(digits), branch: rest.toLowerCase().replace(/[^a-z0-9]/g, '') });
  }
  return out;
}

/** How many levels floor `to` lies below floor `from` (negative: above). */
export function depthDelta(floors: readonly NetFloor[], to: number, from: number): number {
  const all = places(floors);
  return (all[to]?.depth ?? 0) - (all[from]?.depth ?? 0);
}

/**
 * The floors each floor hangs from: the nearest depth above it on its own branch ("3a" from "2", never "4a" from "3b"), or
 * above it at all when no branch fits. Where branches meet again a floor hangs from each of them. A floor with nothing
 * above it hangs from the entry, so every floor can be reached.
 */
export function floorLinks(floors: readonly NetFloor[]): number[][] {
  const all = places(floors);
  return all.map(({ depth, branch }, i) => {
    const above = all.map((p, at) => ({ ...p, at })).filter((p) => p.depth < depth);
    const fitting = above.filter((p) => branch.startsWith(p.branch) || p.branch.startsWith(branch));
    const reach = fitting.length > 0 ? fitting : above;
    const next = Math.max(...reach.map((p) => p.depth));
    const near = reach.filter((p) => p.depth === next);
    const own = near.filter((p) => branch.startsWith(p.branch));
    const longest = Math.max(...own.map((p) => p.branch.length));
    const links = own.length > 0 ? own.filter((p) => p.branch.length === longest) : near;
    return links.length > 0 ? links.map((p) => p.at) : i === 0 ? [] : [0];
  });
}

/** The floors one step away, in list order. */
function floorsNextTo(floors: readonly NetFloor[], from: number): number[] {
  const links = floorLinks(floors);
  return floors.map((_, i) => i).filter((i) => i !== from && (links[i].includes(from) || links[from]?.includes(i)));
}

export type RunPlace = Pick<NetrunState, 'floors' | 'current_floor' | 'status_effects' | 'turn_number'>;

/** A Password the runner has neither opened nor known bars every floor that is not above it (Core PDF p.199, p.210). */
export function passwordCloses(floor: Pick<NetFloor, 'floor_type' | 'opened'> | undefined): boolean {
  return floor?.floor_type === 'password' && floor.opened !== true;
}

/** Why the runner cannot move to floor `to`, or null. One floor at a time (Core PDF p.210). */
export function moveProblem(run: RunPlace, to: number): string | null {
  const down = depthDelta(run.floors, to, run.current_floor) >= 0; // a side branch is reached by going down
  if (down && isLocked(run)) return NETRUN_ERRORS.LOCKED_DOWN;
  if (!floorsNextTo(run.floors, run.current_floor).includes(to)) return NETRUN_ERRORS.NOT_ADJACENT;
  return down && passwordCloses(run.floors[run.current_floor]) ? NETRUN_ERRORS.PASSWORD_CLOSED : null;
}

/** The first floor next door that lies above, or below. */
export function stepFloor({ floors, current_floor }: Pick<RunPlace, 'floors' | 'current_floor'>, below: boolean): number | undefined {
  return floorsNextTo(floors, current_floor).find((i) => (depthDelta(floors, i, current_floor) >= 0) === below);
}

/**
 * The DV of a Password, File or Control Node (Core PDF p.211): its own, else the one its Architecture's rating gives in the
 * imported rulebook. Undefined: not such a floor, or the book's table is not in the catalog (never a made-up number, #252).
 */
export function floorDv(floor: NetFloor, rating: NetRating | undefined, rows: readonly NetArchitectureRow[]): number | undefined {
  if (floor.floor_type !== 'password' && floor.floor_type !== 'file' && floor.floor_type !== 'control_node') return undefined;
  if (floor.dv !== undefined) return floor.dv;
  for (const r of rows) if (r.kind === 'difficulty' && r.rating === (rating ?? DEFAULT_NET_RATING)) return r.dv;
  return undefined;
}

/** A Kraken's hit still holds the runner: no deeper floor and no safe Jack Out (Core PDF p.208). */
export function isLocked({ status_effects, turn_number }: Pick<NetrunState, 'status_effects' | 'turn_number'>): boolean {
  return status_effects.some((e) => e.type === 'movement_locked' && (e.expires_turn === undefined || e.expires_turn > turn_number));
}

/**
 * The floors a Slide can end on (Core PDF p.201): the ones the runner could move to. The first one is the default: back the
 * way the runner came, else up, else down.
 */
export function slideFloors(run: RunPlace & Pick<NetrunState, 'visited_floors'>): number[] {
  const open = floorsNextTo(run.floors, run.current_floor).filter((i) => moveProblem(run, i) === null);
  const up = open.filter((i) => depthDelta(run.floors, i, run.current_floor) < 0);
  const seen = (i: number) => (run.visited_floors.includes(i) ? 0 : 1);
  return [...up.sort((a, b) => seen(a) - seen(b)), ...open.filter((i) => !up.includes(i))];
}

/**
 * The cyberdeck of this character is on fire (Core PDF p.207), during the run or after it. `run` is as stored, so older
 * ones may lack the list; a run of another character does not count.
 */
export function isBurning(run: Partial<Pick<NetrunState, 'status_effects' | 'runner_id'>> | null | undefined, characterId: string | null): boolean {
  return run?.status_effects?.some((e) => e.type === 'cyberdeck_fire') === true
    && (run.runner_id === undefined || run.runner_id === characterId);
}

/** Everybody of a run who can have a place in the Initiative Queue. */
export type RunCast = Pick<NetrunState, 'floors' | 'programs' | 'netrunners'>;

/** The enemy with this id while it still runs, wherever it is: one the runner slid past is hunted all the same (#578). */
export function standingFoe({ floors, netrunners }: Omit<RunCast, 'programs'>, id: string): Foe | undefined {
  return [...floors.flatMap((f): Foe[] => (f.demon ? [...f.ice, f.demon] : f.ice)), ...(netrunners ?? [])]
    .find((i) => i.id === id && (i.status === 'active' || i.status === 'bypassed'));
}

/** The runner's own Black ICE that hunts an enemy and so takes Turns (#578, Core PDF p.206). */
export function huntingIce(run: RunCast): (ActiveProgram & Required<Pick<ActiveProgram, 'sent'>>)[] {
  return run.programs.filter((p): p is ActiveProgram & Required<Pick<ActiveProgram, 'sent'>> =>
    p.status === 'rezzed' && p.sent !== undefined && standingFoe(run, p.sent.target) !== undefined);
}

/** The place of the last one that entered the queue in this run, the runner's own Black ICE included; 0: none yet. */
export function topMet({ floors, programs, netrunners = [] }: RunCast): number {
  return Math.max(0, ...floors.flatMap((f): (ICENode | DemonNode)[] => (f.demon ? [...f.ice, f.demon] : f.ice)).map((i) => i.met ?? 0),
    ...programs.map((p) => p.sent?.met ?? 0), ...netrunners.map((r) => r.met));
}

/** Enemy Netrunners without an Initiative of their own: they act at the top of the Round, as Black ICE does (#579). */
export function unrolledRunners(netrunners: readonly EnemyRunner[] | undefined, combatants: readonly { id: string; initiative: number | null }[]): EnemyRunner[] {
  return activeRunners(netrunners).filter((r) => !combatants.some((c) => c.id === r.combatant?.id && c.initiative !== null));
}

/** One Black ICE or Demon row of the Initiative Queue; `own`: the runner's. */
export interface IceQueueRow { id: string; name: string; initiative: number | null; own?: true }

/**
 * Black ICE enters the queue above everybody when it is met, so the last one met is on top (Core PDF p.206). A Demon does
 * when the runner enters its Architecture (p.213), unless it waits for them (#577), and the runner's own Black ICE when it
 * is sent at an enemy (#578).
 * `highest` is the highest rolled Initiative (null: not rolled, only the order is known). `runners`: `unrolledRunners`.
 */
export function iceQueue(run: RunCast, highest: number | null, runners: readonly EnemyRunner[] = []): IceQueueRow[] {
  const met = [
    ...[...run.floors.flatMap((f): Foe[] => f.ice), ...activeDemons(run.floors), ...runners]
      .filter((i) => i.status === 'active' && i.met !== undefined).map((i) => ({ id: i.id, name: i.name, met: i.met ?? 0 })),
    ...huntingIce(run).map((p) => ({ id: p.id, name: p.name, met: p.sent.met, own: true as const })),
  ].sort((a, b) => b.met - a.met);
  return met.map(({ met: _met, ...i }, at) => ({ ...i, id: i.id ?? `${i.name}-${at}`, initiative: highest === null ? null : highest + met.length - at }));
}

/** One copy by its id, any copy of a name, or the id checked against the name (GM fence). */
export type ProgramTarget = { id: string; name?: string } | { id?: undefined; name: string };

/** Spelling the catalog treats as one program: case, spaces and trademark signs do not matter. */
export const sameProgram = (a: string, b: string): boolean => programNameKey(a) === programNameKey(b);

/** The copy a request means: the first match the change is possible for, else the first match (its problem is the answer). */
export function pickCopy(programs: readonly ActiveProgram[], target: ProgramTarget, problem: (p: ActiveProgram) => string | null): ActiveProgram | undefined {
  const copies = programs.filter((p) => (target.id === undefined || p.id === target.id) && (target.name === undefined || sameProgram(p.name, target.name)));
  return copies.find((p) => problem(p) === null) ?? copies[0];
}

/** Every copy with an id of its own. Missing or repeated ids (runs from before #563): all by place, the same on every read. */
export function withProgramIds(programs: readonly ActiveProgram[]): ActiveProgram[] {
  const ids = new Set(programs.map((p) => p.id).filter(Boolean));
  return ids.size === programs.length ? [...programs] : programs.map((p, i) => ({ ...p, id: `p${i + 1}` }));
}

/** A Derezzed program is useless but still running until it is deactivated (Core PDF p.202). */
const running = (p: ActiveProgram): boolean => p.status === 'rezzed' || p.status === 'derezzed';

/**
 * Why a copy cannot be activated now, or null: not while it runs, once per Round (Core PDF p.202), a once-per-Netrun
 * program once, and one running copy of a Defender (p.204). `all` is the whole deck.
 */
export function activationProblem(p: ActiveProgram, all: readonly ActiveProgram[]): string | null {
  if (p.type !== 'booster' && p.type !== 'defender' && p.type !== 'black_ice') return NETRUN_ERRORS.PROGRAM_KIND;
  if (p.status === 'destroyed') return NETRUN_ERRORS.PROGRAM_DESTROYED;
  if (running(p)) return NETRUN_ERRORS.PROGRAM_RUNNING;
  if (p.used_this_run) return NETRUN_ERRORS.PROGRAM_RUN_USED;
  if (p.type === 'defender' && all.some((o) => o !== p && running(o) && sameProgram(o.name, p.name))) return NETRUN_ERRORS.DEFENDER_RUNNING;
  return p.used_this_round ? NETRUN_ERRORS.PROGRAM_USED : null;
}

/** A copy that no longer runs: Black ICE lies nowhere and hunts nobody (#578). */
export function atRest(p: ActiveProgram): ActiveProgram {
  const { lies_on: _on, sent: _sent, ...rest } = p;
  return rest;
}

/** Why a copy cannot be deactivated, or null. */
export function deactivationProblem(p: ActiveProgram): string | null {
  if (p.status === 'destroyed') return NETRUN_ERRORS.PROGRAM_DESTROYED;
  return running(p) ? null : NETRUN_ERRORS.PROGRAM_NOT_RUNNING;
}

/** An Attacker that has not been used this Round, nor this Netrun when it works only once. */
export function attackerReady(p: ActiveProgram): boolean {
  return p.type === 'attacker' && !p.used_this_run && !['spent', 'derezzed', 'destroyed'].includes(p.status ?? 'ready');
}

/**
 * Programs put back from the Backup Drive, each as it was saved (Core PDF p.209). A Defender whose twin runs by now comes
 * back not running: only one copy of it can (p.204).
 */
export function withRestored(programs: readonly ActiveProgram[], back: readonly ActiveProgram[]): ActiveProgram[] {
  const all = [...programs];
  for (const p of back) {
    const twin = p.type === 'defender' && running(p) && all.some((o) => running(o) && sameProgram(o.name, p.name));
    all.push(twin ? { ...p, status: 'ready' } : p);
  }
  return all.length > MAX_PROGRAMS ? all.filter((p) => p.status !== 'destroyed') : all;
}

/** A new Round: every copy may be activated once again. */
export function freshForRound(p: ActiveProgram): ActiveProgram {
  const { used_this_round: _used, ...rest } = p;
  return p.type === 'attacker' && p.status === 'spent' ? { ...rest, status: 'ready' } : rest;
}

/** Programs loaded again in the Round they were used in: as many copies of a name stay used as `before` had used. */
export function usedCopies(programs: readonly ActiveProgram[], before: readonly ActiveProgram[]): ActiveProgram[] {
  const used = new Map<string, number>();
  for (const p of before) if (p.used_this_round) used.set(p.name, (used.get(p.name) ?? 0) + 1);
  return programs.map((p) => {
    const left = used.get(p.name) ?? 0;
    if (left === 0) return p;
    used.set(p.name, left - 1);
    return p.type === 'attacker' ? { ...p, status: 'spent', used_this_round: true } : { ...p, used_this_round: true };
  });
}

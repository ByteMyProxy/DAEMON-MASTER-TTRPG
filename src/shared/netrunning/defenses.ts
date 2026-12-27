/**
 * Defenses an Architecture runs through its Control Nodes (Core PDF p.213-217, FAQ p.4): who controls one, whether it works and
 * when it acts. Pure, server and UI. Their stats and attacks come from the catalog (#582-#584).
 */
import { DEFENSE_KINDS, type Defense, type DefenseKind, type DefenseState, type DemonNode, type NetFloor, type NetrunState } from '../types/netrun.js';
import type { EncounterView } from '../types/combat.js';
import { RUNNER, plainText } from './abilities.js';

export const MAX_DEFENSES_PER_NODE = 5;
export const MAX_DEFENSE_WEAPONS = 5;
/** Long enough for an attack on everybody in an area. */
export const DEFENSE_SAID_MAX = 3000;
/** The world-state schema's maximum of Defenses in play (invented). */
export const MAX_DEFENSES = 40;
export const DEFENSE_ID_RE = /^def-\d{1,3}-\d$/;
export const DEFENSE_ORDERS = ['on', 'off', 'use'] as const;
export type DefenseOrder = typeof DEFENSE_ORDERS[number];
export const isDefenseOrder = (v: unknown): v is DefenseOrder => (DEFENSE_ORDERS as readonly unknown[]).includes(v);
export const isDefenseKind = (v: unknown): v is DefenseKind => (DEFENSE_KINDS as readonly unknown[]).includes(v);

export const DEFENSE_ERRORS = {
  NOT_IN_PLAY: 'The GM has not brought that Defense into play.',
  NAMES: 'Several Defenses there have that name. Use the id.',
  FULL: 'Too many Defenses are in play.',
  OFF: 'That Defense is switched off.',
  ALREADY_ON: 'That Defense is already on.',
  ALREADY_OFF: 'That Defense is already off.',
  DESTROYED: 'That Defense is destroyed.',
  IDLE: 'That Defense does nothing: neither a Demon nor a Netrunner controls it.',
  TRAP: 'That Defense works by itself. It can only be switched on or off.',
  HELD: 'Somebody controls that Defense, so it cannot be countered.',
  COUNTERED: 'That Defense is already countered. Control it with your Agent.',
  TAKEN: 'Somebody else controls that Defense now.',
  NOT_COUNTERED: 'You do not control that Defense. Counter it first.',
  NO_DV: 'The DV to counter that Defense is unknown.',
  NOT_READY: 'No attack of that Defense is due: whoever controls it has to use it first.',
  NO_WEAPON: 'That Defense has no such weapon that can still attack.',
  NO_AREA: 'That Defense attacks one target at a time. Give its target, not targets.',
  AREA_TARGETS: 'That weapon hits everybody in an area: say who is in it, not one target.',
  NO_EFFECT: 'The rulebook data no longer says what it does: yours to settle.',
  ROW: 'That combatant cannot be the Defense: it is the player, a Netrunner, another Defense, or has no HP.',
} as const;

export type DefenseController = 'runner' | 'demon' | 'agent' | 'nobody';

/** The Demon that holds a Control Node. One that is down holds nothing (Core PDF p.214). */
export function holdingDemon(floors: readonly NetFloor[], floor: NetFloor | undefined): DemonNode | undefined {
  const id = floor?.control?.demon;
  return id === undefined ? undefined : floors.find((f) => f.demon?.id === id && f.demon.status === 'active')?.demon;
}

/** The Demon that runs a node before anybody comes: the first one whose Control check can beat its DV. */
export function demonFor(floors: readonly NetFloor[], floor: NetFloor, dv: number | undefined): DemonNode | undefined {
  if (floor.floor_type !== 'control_node' || floor.broken || dv === undefined) return undefined;
  return floors.find((f) => f.demon?.status === 'active' && f.demon.interface + 10 > dv)?.demon;
}

/** Nodes of a Demon that went down belong to nobody: their own DV counts again. */
export function releaseNodes(floors: readonly NetFloor[]): NetFloor[] {
  return floors.map((f) => {
    if (f.control?.demon === undefined || holdingDemon(floors, f)) return f;
    const { control: _control, ...free } = f;
    return free;
  });
}

type RunView = Pick<NetrunState, 'active' | 'architecture_name' | 'floors'>;

/** Who controls a Defense. In a run its node says so; outside one `run_by` holds the Demon of the Architecture. */
export function controllerOf(d: Pick<DefenseState, 'architecture' | 'level' | 'run_by' | 'countered'>, run: RunView | null | undefined): DefenseController {
  if (run?.active && run.architecture_name === d.architecture) {
    const floor = run.floors.find((f) => f.level === d.level);
    if (floor && !floor.broken) {
      if (floor.control?.by === RUNNER) return 'runner';
      if (holdingDemon(run.floors, floor)) return 'demon';
    }
  } else if (d.run_by !== undefined) return 'demon';
  return d.countered ? 'agent' : 'nobody';
}

/** The Combat Number of the Demon that runs a Defense, in a run or outside one. */
export function combatNumberOf(d: Pick<DefenseState, 'architecture' | 'level' | 'run_cn'>, run: RunView | null | undefined): number | undefined {
  if (!run?.active || run.architecture_name !== d.architecture) return d.run_cn;
  return holdingDemon(run.floors, run.floors.find((f) => f.level === d.level))?.combat_number;
}

/** With what a drone defends itself (#582, Core PDF p.213-214): the Demon's Combat Number, the Skills of the character who runs it, or nothing. */
export type DefensePool = { by: 'demon'; combat_number?: number } | { by: 'character' } | { by: 'nobody'; still?: true };

/** That of a combatant, or null when it is no Defense that fights. An emplaced one is `still`: it never dodges, whoever runs it (p.215). */
export function defensePool(world: { defenses?: readonly DefenseState[]; netrun_state?: RunView | null }, combatantId: string): DefensePool | null {
  const d = world.defenses?.find((e) => e.kind !== 'environmental' && e.combatant?.id === combatantId);
  if (!d) return null;
  if (d.kind === 'emplaced') return { by: 'nobody', still: true };
  const controller = controllerOf(d, world.netrun_state);
  if (defenseProblem(d, controller) !== null) return { by: 'nobody' };
  return controller === 'demon' ? { by: 'demon', combat_number: combatNumberOf(d, world.netrun_state) } : { by: 'character' };
}

/** Whether a drone can dodge a shot: with a Combat Number, or as well as the character who runs it (`own`). */
export const droneDodges = (controller: DefenseController, own: boolean): boolean => controller === 'demon' || (controller !== 'nobody' && own);

/** Why it does nothing, or null. Only an Active Defense needs somebody to run it (Core PDF p.214-216). */
export function defenseProblem(d: Pick<DefenseState, 'kind' | 'off' | 'destroyed'>, controller: DefenseController): string | null {
  if (d.destroyed) return DEFENSE_ERRORS.DESTROYED;
  if (d.off) return DEFENSE_ERRORS.OFF;
  return d.kind === 'active' && controller === 'nobody' ? DEFENSE_ERRORS.IDLE : null;
}

/** Why its controller cannot give it this order, or null. */
export function orderProblem(d: Pick<DefenseState, 'kind' | 'off' | 'destroyed'>, order: DefenseOrder): string | null {
  if (d.destroyed) return DEFENSE_ERRORS.DESTROYED;
  if (order === 'on') return d.off ? null : DEFENSE_ERRORS.ALREADY_ON;
  if (d.off) return order === 'off' ? DEFENSE_ERRORS.ALREADY_OFF : DEFENSE_ERRORS.OFF;
  return order === 'use' && d.kind === 'environmental' ? DEFENSE_ERRORS.TRAP : null;
}

/** Why a character cannot counter it with Electronics/Security Tech, or null (Core PDF p.214-216). */
export function counterProblem(d: DefenseState, controller: DefenseController): string | null {
  if (d.destroyed) return DEFENSE_ERRORS.DESTROYED;
  if (d.countered) return DEFENSE_ERRORS.COUNTERED;
  if (controller !== 'nobody') return DEFENSE_ERRORS.HELD;
  return d.counter_dv === undefined ? DEFENSE_ERRORS.NO_DV : null;
}

/** On top of the Initiative queue. */
export const TOP_SPOT = 'top';

/**
 * The place of a Defense in the Initiative queue (FAQ p.4): '' is none of its own, because it acts on the Turn of whoever controls
 * it; else `TOP_SPOT` or the combatant it comes after. `stored`: the place it has; `now`: the one a trigger gives at this moment.
 */
export function spotFor(d: DefenseState, controller: DefenseController, inRun: boolean, stored: string | null, now: string): string {
  if (d.kind === 'environmental') return ''; // a trap has no Turn (#584), also with a row to be shot at
  if (!d.triggered || defenseProblem(d, controller) !== null) return '';
  if (controller === 'demon') return inRun ? '' : TOP_SPOT; // in a run it is the Demon that has a Turn
  return controller === 'nobody' ? stored || now : '';
}

/** The spot a trigger gives at this moment: right after whoever has the Turn; on top when nobody has one yet. */
export function spotNow(encounter: Pick<EncounterView, 'round' | 'active_combatant_id' | 'combatants'>): string {
  const active = encounter.round === null ? undefined : encounter.combatants.find((c) => c.id === encounter.active_combatant_id);
  return active ? active.defense_spot || active.id : TOP_SPOT;
}

const defenseId = (floor: number, n: number): string => `def-${floor}-${n}`;

/** The Defenses of floor `at` from a file or a run; anything unusable is left out. Only a Control Node has any. */
export function readDefenses(raw: unknown, at: number, floorType: unknown): Defense[] {
  if (floorType !== 'control_node' || !Array.isArray(raw)) return [];
  return (raw as unknown[]).slice(0, MAX_DEFENSES_PER_NODE).flatMap((d, n) => {
    if (typeof d !== 'object' || d === null) return [];
    const { name, kind, counter_dv: dv, weapons: listed } = d as Record<string, unknown>;
    const weapons = (Array.isArray(listed) ? (listed as unknown[]) : []).slice(0, MAX_DEFENSE_WEAPONS).flatMap((w) => (typeof w === 'string' && plainText(w, 100)) || []);
    const clean = typeof name === 'string' ? plainText(name, 100) : '';
    if (!clean || !isDefenseKind(kind)) return [];
    return [{ id: defenseId(at, n), name: clean, kind, ...(Number.isInteger(dv) && (dv as number) >= 1 && (dv as number) <= 30 ? { counter_dv: dv as number } : {}), ...(weapons.length > 0 ? { weapons } : {}) }];
  });
}

export const CONTROLLER_LABEL: Record<DefenseController, string> = { runner: 'yours', demon: 'somebody else controls it', agent: 'yours by Agent', nobody: 'nobody controls it' };

/** What the player sees of a Defense, never its DV. */
export function defenseLine(d: Pick<DefenseState, 'off' | 'destroyed' | 'triggered'>, controller: DefenseController): string {
  return [CONTROLLER_LABEL[controller], d.destroyed ? 'destroyed' : d.off ? 'off' : d.triggered ? 'triggered' : 'on'].join(', ');
}

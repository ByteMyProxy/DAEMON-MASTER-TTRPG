import type { FileValue, ICENode, NetFloor, NetrunState, PlantedVirus, VirusChange, VirusOffer } from '../types/netrun.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import type { InterfaceAbility } from './programEffects.js';
import { NETRUN_ERRORS, depthDelta, floorLinks, foesInReach, passwordCloses } from './rules.js';

/** The abilities that act on the Architecture with one roll each (Core PDF p.200-201). A Virus has its own steps. */
export const FLOOR_ABILITIES = ['backdoor', 'cloak', 'control', 'eye-dee', 'pathfinder'] as const;
export type FloorAbility = (typeof FLOOR_ABILITIES)[number];
export const isFloorAbility = (v: unknown): v is FloorAbility => (FLOOR_ABILITIES as readonly unknown[]).includes(v);

/** Who holds a Control Node when it is the character. */
export const RUNNER = 'runner';

/** What the GM may ask for a Virus. The book gives no maximum: these only keep a stored run sane. */
export const VIRUS_LIMITS = { changes: 2, text: 200, floors: 20, dv: 30, cost: 20 } as const;
export const FILE_DATA_MAX = 300;
export const FILE_VALUES: readonly FileValue[] = ['none', 'street', 'fixer', 'corpo', 'critical'];
export const isFileValue = (v: unknown): v is FileValue => (FILE_VALUES as readonly unknown[]).includes(v);
export const MAX_VIRUSES = 20;

/** One line of text from the GM or the model: no control or invisible characters, no markup. */
export function plainText(value: string, max: number): string {
  // stripInvisible normalises (NFKC), which can make plain angle brackets out of wide ones: they go last
  return capCodePoints(stripInvisible(value.slice(0, max * 8).replace(/\s+/g, ' ')).replace(/[<>]/g, '').trim(), max).trim();
}

/** The one or two changes of a Virus from a request or a stored file; null when anything about them is wrong. */
export function readVirusChanges(raw: unknown): VirusChange[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > VIRUS_LIMITS.changes) return null;
  const changes: VirusChange[] = [];
  for (const entry of raw as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return null;
    const { text, off } = entry as Record<string, unknown>;
    const clean = typeof text === 'string' ? plainText(text, VIRUS_LIMITS.text) : '';
    if (clean === '') return null;
    if (off === undefined) { changes.push({ text: clean }); continue; }
    if (!Array.isArray(off) || off.length > VIRUS_LIMITS.floors || !off.every((l) => typeof l === 'string' && l.length <= 10)) return null;
    changes.push({ text: clean, ...(off.length > 0 ? { off: [...new Set(off as string[])] } : {}) });
  }
  return changes;
}

const wholeIn = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
/** A stored check total. Dice, Boosters and wounds never get near it. */
export const isStoredTotal = (v: unknown): v is number => wholeIn(v, -100, 100);

/** What the GM asks for a Virus (`virus_offer`); null when it is not one. */
export function readVirusOffer(raw: Record<string, unknown>): Omit<VirusOffer, 'spent'> | null {
  const changes = readVirusChanges(raw.changes);
  const { dv, net_actions: cost } = raw;
  return changes && wholeIn(dv, 1, VIRUS_LIMITS.dv) && wholeIn(cost, 1, VIRUS_LIMITS.cost) ? { changes, dv, cost } : null;
}

/** The Viruses of an Architecture file, rebuilt field by field. */
export function readViruses(raw: unknown): PlantedVirus[] {
  if (!Array.isArray(raw)) return [];
  return (raw as unknown[]).flatMap((entry): PlantedVirus[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { id, changes: stored, dv, date, cloak } = entry as Record<string, unknown>;
    const changes = readVirusChanges(stored);
    return changes && typeof id === 'string' && id.length > 0 && id.length <= 60 && isStoredTotal(dv) && typeof date === 'string'
      ? [{ id, changes, dv, date: date.slice(0, 40), ...(isStoredTotal(cloak) ? { cloak } : {}) }] : [];
  }).slice(-MAX_VIRUSES);
}

/** `add` after `old`, each Virus once, the oldest dropped over the maximum. */
export function mergeViruses(old: readonly PlantedVirus[] = [], add: readonly PlantedVirus[] = []): PlantedVirus[] {
  return [...old, ...add.filter((v) => !old.some((o) => o.id === v.id))].slice(-MAX_VIRUSES);
}

type DvOf = (floor: NetFloor) => number | undefined;
type RunView = Pick<NetrunState, 'floors' | 'current_floor' | 'virus' | 'netrunners'>;

/** The floors at the greatest depth: only there can a Virus be left (Core PDF p.201). */
export function lowestFloors(floors: readonly NetFloor[]): number[] {
  const depths = floors.map((_, i) => depthDelta(floors, i, 0));
  const most = Math.max(...depths);
  return floors.map((_, i) => i).filter((i) => depths[i] === most);
}

/** Why the runner cannot use this ability here, or null. NET Actions and the Turn are checked elsewhere. */
export function abilityProblem(run: RunView, ability: InterfaceAbility, dvOf: DvOf): string | null {
  const floor = run.floors[run.current_floor];
  const known = (dv: number | undefined) => (dv === undefined ? NETRUN_ERRORS.DV_UNKNOWN : null);
  switch (ability) {
    case 'cloak': return null;
    case 'zap': return foesInReach(run.floors, run.current_floor, run.netrunners).length > 0 ? null : NETRUN_ERRORS.NO_ICE;
    case 'backdoor': return passwordCloses(floor) ? known(dvOf(floor)) : NETRUN_ERRORS.NO_PASSWORD;
    case 'pathfinder': return below(run.floors, run.current_floor).length > 0 ? null : NETRUN_ERRORS.NOTHING_BELOW;
    case 'eye-dee':
      if (floor?.floor_type !== 'file') return NETRUN_ERRORS.NO_FILE;
      return floor.identified ? NETRUN_ERRORS.FILE_KNOWN : known(dvOf(floor));
    case 'control':
      if (floor?.floor_type !== 'control_node') return NETRUN_ERRORS.NO_NODE;
      if (floor.broken) return NETRUN_ERRORS.NODE_BROKEN;
      return floor.control?.by === RUNNER ? NETRUN_ERRORS.NODE_HELD : known(controlDv(floor, dvOf));
    case 'virus':
      if (!run.virus) return NETRUN_ERRORS.NO_VIRUS;
      return lowestFloors(run.floors).includes(run.current_floor) ? null : NETRUN_ERRORS.NOT_LOWEST;
  }
}

/** Taking a Control Node from somebody means beating the check they took it with (Core PDF p.200). */
export function controlDv(floor: NetFloor, dvOf: DvOf): number | undefined {
  return floor.control?.check ?? dvOf(floor);
}

/** Why the things attached to a node cannot be operated, or null. It works from any floor (Core PDF p.200). */
export function operateProblem(floor: NetFloor | undefined): string | null {
  if (floor?.floor_type !== 'control_node') return NETRUN_ERRORS.NO_NODE;
  if (floor.broken) return NETRUN_ERRORS.NODE_BROKEN;
  if (floor.control?.by !== RUNNER) return NETRUN_ERRORS.NODE_NOT_HELD;
  return floor.operated ? NETRUN_ERRORS.NODE_USED : null;
}

/** The floors that hang directly from `at`. */
function below(floors: readonly NetFloor[], at: number, links = floorLinks(floors)): number[] {
  return floors.map((_, i) => i).filter((i) => i !== at && links[i].includes(at));
}

/**
 * What a Pathfinder check shows (Core PDF p.200): from where the runner stands down, as many floors as the check, nearest
 * first, on each branch up to and including the first closed Password with a DV higher than it (or a DV nobody knows).
 */
export function pathfinderSees({ floors, current_floor }: Pick<NetrunState, 'floors' | 'current_floor'>, total: number, dvOf: DvOf): number[] {
  const links = floorLinks(floors);
  const hides = (i: number) => passwordCloses(floors[i]) && (dvOf(floors[i]) ?? Infinity) > total;
  const seen: number[] = [];
  let next = hides(current_floor) ? [] : below(floors, current_floor, links);
  while (next.length > 0 && seen.length < total) {
    // Branches differ in length and labels may have gaps, so the nearest one of all
    const at = next.reduce((a, b) => (depthDelta(floors, b, a) < 0 ? b : a));
    seen.push(at);
    next = next.filter((i) => i !== at);
    if (!hides(at)) next.push(...below(floors, at, links).filter((i) => !seen.includes(i) && !next.includes(i)));
  }
  return seen;
}

/** The floor Black ICE belongs to: its id says so, also after it was slid past on another one. */
function homeOf(floors: readonly NetFloor[], ice: ICENode, now: NetFloor): string {
  const at = /^ice-(\d{1,3})-/.exec(ice.id ?? '');
  return (at && floors[Number(at[1])]?.level) ?? now.level;
}

/** What the Viruses in an Architecture switch off (Core PDF p.201): Black ICE and a Demon lie Derezzed, a Control Node malfunctions. */
export function withViruses(floors: readonly NetFloor[], viruses: readonly { changes: readonly VirusChange[] }[]): NetFloor[] {
  const off = new Set(viruses.flatMap((v) => v.changes.flatMap((c) => c.off ?? [])));
  return floors.map((floor) => {
    const sleeps = (i: ICENode) => i.status !== 'destroyed' && off.has(homeOf(floors, i, floor));
    const ice = !floor.ice.some(sleeps) ? floor.ice : floor.ice.map((i) => {
      if (!sleeps(i)) return i;
      const { pursuing: _pursuing, ...quiet } = i;
      return { ...quiet, status: 'derezzed' as const, ...(i.rez ? { rez: { ...i.rez, current: 0 } } : {}) };
    });
    if (!off.has(floor.level) || (floor.floor_type !== 'control_node' && !floor.demon)) return ice === floor.ice ? floor : { ...floor, ice };
    const { control, demon, ...rest } = floor;
    return {
      ...rest, ice,
      ...(demon ? { demon: { ...demon, status: 'derezzed' as const, rez: { ...demon.rez, current: 0 } } } : {}),
      ...(floor.floor_type === 'control_node' ? { broken: true as const } : control && { control }),
    };
  });
}

/**
 * #637: the rows of the street encounter tables (Core Rulebook PDF p.418-426) as the app uses them: whether a table is whole, whom a printed name
 * means, and which of an entry's people can be put into a fight. Pure, server and UI. A row keeps the names as printed: the stat blocks come from
 * another reading of the book and can be corrected, so a name is looked up when it is needed. One nobody has stays what it is, never a guess (#252).
 */
import { ENCOUNTER_TABLES, dedupNameKey, meaningNameKey, type EncounterGroup, type EncounterRow, type EncounterTable, type NetArchitectureRow } from '../types/gamedata.js';
import { DEFENSE_KINDS } from '../types/netrun.js';
import type { GroupSize, GroupSpec } from './encounterGroup.js';
import { byName, teamCrew, type BlockCatalog } from './statBlocks.js';

export interface EncounterCatalog extends BlockCatalog { defenses: readonly NetArchitectureRow[] }

/** The tables that have an entry for every number from 1 to 100, and never two. */
export function completeTables(rows: readonly Pick<EncounterRow, 'table' | 'from' | 'to'>[]): EncounterTable[] {
  return ENCOUNTER_TABLES.filter((table) => {
    let next = 1;
    for (const r of rows.filter((x) => x.table === table).sort((a, b) => a.from - b.from)) {
      if (r.from !== next) return false;
      next = r.to + 1;
    }
    return next === 101;
  });
}

const TRAUMA_TEAM = 'Trauma Team';
/** An entry shortens a block's name to its beginning, never to less than this. */
const SHORT_NAME_MIN = 4;

/** `block`: a stat block, by the name of its row; `team`: Trauma Team, who come as a team (#542); `defense`: a Defense of the NET tables (#582). */
export interface EncounterTarget { kind: 'block' | 'team' | 'defense'; name: string }

/** Whom a printed name means: a stat block, also in the plural or by the beginning of its name when only one has it; null when nobody has it. */
export function encounterTarget(printed: string, c: Pick<EncounterCatalog, 'blocks' | 'medical' | 'defenses'>): EncounterTarget | null {
  const key = meaningNameKey(printed);
  const block = byName(c.blocks).get(key);
  if (block) return { kind: 'block', name: block.name };
  if (key === meaningNameKey(TRAUMA_TEAM)) return c.medical.some((r) => r.kind === 'team' && r.source !== 'template') ? { kind: 'team', name: TRAUMA_TEAM } : null;
  const start = dedupNameKey(printed).replace(/(?<!s)s$/, '');
  const longer = start.length < SHORT_NAME_MIN ? [] : [...byName(c.blocks).values()].filter((b) => dedupNameKey(b.name).startsWith(start));
  if (longer.length === 1) return { kind: 'block', name: longer[0].name };
  const defense = c.defenses.find((r) => DEFENSE_KINDS.some((k) => k === r.kind) && r.source !== 'template' && meaningNameKey(r.name) === key);
  return defense ? { kind: 'defense', name: defense.name } : null;
}

export interface ReadyGroup {
  group: EncounterGroup;
  target: EncounterTarget | null;
  /** For `buildGroup` and `CombatService.addGroups`; absent for everybody the app cannot put on the board by itself: the GM's. */
  spec?: GroupSpec;
}

/** The crew as it is (#639): each member as often as the crew has them, by the name `buildGroup` finds them under. Nobody when that name is a stat block's. */
function crewOf(group: EncounterGroup, target: EncounterTarget, c: EncounterCatalog): ReadyGroup[] {
  const crew = teamCrew(c);
  if (crew.some(({ template }) => byName(c.blocks).has(meaningNameKey(template.name)))) return [];
  // What is different about them is said once
  return crew.map(({ template, count }, i) => ({ group, target, spec: { block: template.name, size: { count }, ...(i === 0 && group.changes ? { changes: group.changes } : {}) } }));
}

/** The people of an entry with this outcome of its roll (its first number; null: no roll). Those of the other outcomes are not there. */
export function readyGroups(row: Pick<EncounterRow, 'groups'>, outcome: number | null, c: EncounterCatalog): ReadyGroup[] {
  return (row.groups ?? []).filter((g) => g.on === undefined || g.on === outcome).flatMap((group): ReadyGroup[] => {
    const target = group.block === undefined ? null : encounterTarget(group.block, c);
    const crew = target?.kind === 'team' ? crewOf(group, target, c) : [];
    if (crew.length > 0) return crew;
    if (target?.kind !== 'block' || !group.size) return [{ group, target }];
    return [{ group, target, spec: { block: target.name, size: group.size, ...(group.name ? { name: group.name } : {}), ...(group.changes ? { changes: group.changes } : {}) } }];
  });
}

export const rangeText = (r: { from: number; to: number }): string => (r.from === r.to ? `${r.from}` : `${r.from}-${r.to}`);

/** How many they are, as the entry says it. */
export function sizeText(size: GroupSize | undefined): string {
  if (!size) return 'the GM says how many';
  if ('count' in size) return String(size.count);
  return `${size.per_player === 1 ? '' : 'half '}the Players${size.plus ? ` ${size.plus > 0 ? '+' : ''}${size.plus}` : ''}${size.at_least ? `, at least ${size.at_least}` : ''}`;
}

/** One group in a line; `known`: whether anybody of that printed name is in the catalog (without it nothing is said about that). */
export function groupText(g: EncounterGroup, known?: (printed: string) => boolean): string {
  if (g.block === undefined) return `${g.name ? `${g.name}: ` : ''}roll again`;
  const block = known?.(g.block) === false ? `${g.block} (not in the catalog)` : g.block;
  return `${g.name ? `${g.name} (${block})` : block}: ${sizeText(g.size)}`;
}

/**
 * #567: what is installed on which cyberdeck (Core PDF p.197, p.202, p.205, p.209, p.354, p.365). Pure, shared by the server
 * and the renderer. The inventory row is the only record: a program, Black ICE or hardware row that is on a deck has
 * `equipped = 1` and `item_data.installed_on` (the deck's row id), and `item_data.deck_job` while its hour has not passed.
 * One such row is one copy. A deck built into a cyberarm has `item_data.in_cyberarm` (the side).
 */
import type { NetrunnerProgram } from '../types/gamedata.js';
import { isUnpricedKey } from '../data/unpricedKey.js';
import { readCyberware, type CyberwareLookup, type CyberwareRowInput, type Side } from '../data/cyberwareInstall.js';
import { canonicalCyberwareName } from '../utils/cyberware.js';
import { ownValue, parseJsonObject } from '../utils/rawObject.js';

export const DECK_ERRORS = {
  NO_SLOT_DATA: 'The catalog has no slot data for this cyberdeck',
  NO_ROOM: 'Not enough free slots on this cyberdeck',
  DEMON: 'A Demon does not fit on a cyberdeck',
  NOT_IN_CATALOG: 'This item is not in the current catalog',
  ON_A_DECK: 'Uninstall it from its cyberdeck first',
  NOT_INSTALLED: 'It is not installed on a cyberdeck',
  DECK_UNUSABLE: 'This cyberdeck cannot be used: its Cyberarm option is not working',
  USE_THE_TAB: 'Install programs from the CyberDeck tab',
  ARM_NEEDS_DECK: 'A cyberdeck is needed to install this',
  ARM_WHICH_DECK: 'Equip the cyberdeck that goes into the Cyberarm first',
  ARM_SALE: 'A cyberdeck built into a Cyberarm cannot be sold',
  SALE_IN_RUN: 'It is in use: jack out before you sell it',
  TIME_IN_RUN: 'Jack out before time can pass',
  TIME_IN_COMBAT: 'End the combat before time can pass',
  TIME_ON_FIRE: 'Put out the fire before time can pass',
} as const;

/** A Cyberarm gives the deck in it one more slot, for a program or for hardware (p.365). */
const CYBERARM_EXTRA_SLOTS = 1;
const ARM_OPTION = canonicalCyberwareName('Cyberdeck');
const MAX_ORDER = 1e9;
/** A run stores at most this many programs (`world-state.ts`). */
const MAX_LOADED = 20;
/** The item_data keys only the server writes. */
export const DECK_KEYS = ['installed_on', 'deck_job', 'in_cyberarm'] as const;

export interface DeckRow extends CyberwareRowInput {
  item_key: string;
  item_category: string;
  item_data: string;
  acquired_at: string;
}
export type ProgramOf = (row: DeckRow) => NetrunnerProgram | undefined;
export interface DeckJob { kind: 'install' | 'uninstall'; order: number }
export interface OwnedDeck<R extends DeckRow = DeckRow> {
  row: R;
  /** Null: the catalog row has no slot count, so nothing can be installed or loaded (#252). */
  slots: number | null;
  side: Side | null;
  /** A loose deck always; one in a cyberarm while its option is installed and works. */
  usable: boolean;
}

const slotCount = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 20 ? v : null);

/** Slots a program or piece of hardware takes: as printed, else 2 for Black ICE (p.205), else 1 (p.209). */
export function slotCostOf(program: { type?: unknown; slot_cost?: unknown }): number {
  return slotCount(program.slot_cost) ?? (program.type === 'black_ice' ? 2 : 1);
}

export const isArmDeckOption = (name: string): boolean => canonicalCyberwareName(name) === ARM_OPTION;

export function deckSide(row: Pick<DeckRow, 'item_data'>): Side | null {
  const side = ownValue(parseJsonObject(row.item_data), 'in_cyberarm');
  return side === 'left' || side === 'right' ? side : null;
}

/** Slots of a deck by its catalog row, one more in a cyberarm; null without a readable count. */
export function deckSlots(program: NetrunnerProgram | undefined, inArm: boolean): number | null {
  const slots = slotCount(program?.slots);
  return slots === null || slots === 0 ? null : slots + (inArm ? CYBERARM_EXTRA_SLOTS : 0);
}

const byAge = (a: DeckRow, b: DeckRow): number =>
  a.acquired_at !== b.acquired_at ? (a.acquired_at < b.acquired_at ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** The decks among a character's rows, oldest first: `programs` rows the catalog knows as a cyberdeck. `rows` includes the cyberware. */
export function ownedDecks<R extends DeckRow>(rows: readonly R[], programOf: ProgramOf, lookup: CyberwareLookup): OwnedDeck<R>[] {
  const decks = rows.filter((r) => r.item_category === 'programs' && !isUnpricedKey(r.item_key) && programOf(r)?.type === 'cyberdeck').sort(byAge);
  const arms = decks.some((d) => deckSide(d) !== null)
    ? new Set(readCyberware(rows.filter((r) => r.item_category === 'cyberware'), lookup)
      .filter((s) => s.installed && s.working && isArmDeckOption(s.name)).map((s) => s.side))
    : new Set<Side | null>();
  return decks.map((row) => {
    const side = deckSide(row);
    return { row, side, slots: deckSlots(programOf(row), side !== null), usable: side === null || arms.has(side) };
  });
}

/** The usable deck meant by a row id or a name; without one the single equipped deck, else the only deck. */
export function pickDeck<R extends DeckRow>(decks: readonly OwnedDeck<R>[], wanted?: string): OwnedDeck<R> | undefined {
  const usable = decks.filter((d) => d.usable);
  const equipped = usable.filter((d) => d.row.equipped === 1);
  if (wanted === undefined) return equipped.length === 1 ? equipped[0] : usable.length === 1 ? usable[0] : undefined;
  return usable.find((d) => d.row.id === wanted)
    ?? equipped.find((d) => d.row.item_name === wanted) ?? usable.find((d) => d.row.item_name === wanted);
}

/** The loose deck that goes into a Cyberarm: the only one, else the equipped one. */
export function pickDeckForArm<R extends DeckRow>(decks: readonly OwnedDeck<R>[]): { row: R } | { error: string } {
  const loose = decks.filter((d) => d.side === null);
  const deck = pickDeck(loose);
  return deck ? { row: deck.row } : { error: loose.length === 0 ? DECK_ERRORS.ARM_NEEDS_DECK : DECK_ERRORS.ARM_WHICH_DECK };
}

export const deckLabel = (deck: Pick<OwnedDeck, 'row' | 'side'>): string =>
  deck.side === null ? deck.row.item_name : `${deck.row.item_name} (${deck.side} Cyberarm)`;

/** Where a row is installed and its open job; null when it is on no deck. */
export function installOf(row: Pick<DeckRow, 'item_data' | 'equipped'>): { deck: string; job: DeckJob | null } | null {
  if (row.equipped !== 1) return null;
  const data = parseJsonObject(row.item_data);
  const deck = ownValue(data, 'installed_on');
  if (typeof deck !== 'string') return null;
  const job = ownValue(data, 'deck_job') as Partial<DeckJob> | null | undefined;
  if (job === undefined) return { deck, job: null };
  const order = typeof job?.order === 'number' && Number.isInteger(job.order) && job.order > 0 && job.order < MAX_ORDER ? job.order : 0;
  return { deck, job: { kind: job?.kind === 'uninstall' ? 'uninstall' : 'install', order } }; // an unreadable job is not done
}

/** What is on a deck, oldest first; a copy being uninstalled is on it until its hour is over. */
export function installedOn<R extends DeckRow>(rows: readonly R[], deckId: string): { row: R; job: DeckJob | null }[] {
  return rows.filter((r) => r.item_category === 'programs').sort(byAge).flatMap((row) => {
    const at = installOf(row);
    return at?.deck === deckId ? [{ row, job: at.job }] : [];
  });
}

/** The slot cost of a row: from the catalog, else from what the row stores (an item whose book was turned off keeps its place). */
export const rowSlotCost = (row: DeckRow, programOf: ProgramOf): number => slotCostOf(programOf(row) ?? parseJsonObject(row.item_data) ?? {});

export function slotsUsed(rows: readonly DeckRow[], deckId: string, programOf: ProgramOf): number {
  return installedOn(rows, deckId).reduce((sum, { row }) => sum + rowSlotCost(row, programOf), 0);
}

/** Why a row cannot be installed on a deck now, or null. */
export function installProblem(row: DeckRow, deck: OwnedDeck, rows: readonly DeckRow[], programOf: ProgramOf): string | null {
  const program = programOf(row);
  if (!program || program.type === 'cyberdeck') return DECK_ERRORS.NOT_IN_CATALOG;
  if (program.type === 'demon') return DECK_ERRORS.DEMON;
  if (!deck.usable) return DECK_ERRORS.DECK_UNUSABLE;
  if (installOf(row)) return DECK_ERRORS.ON_A_DECK;
  if (deck.slots === null) return DECK_ERRORS.NO_SLOT_DATA;
  return slotsUsed(rows, deck.row.id, programOf) + slotCostOf(program) > deck.slots ? DECK_ERRORS.NO_ROOM : null;
}

/** In order, each one that still fits (a deck filled before #567 can hold more than its slots). */
export function whileTheyFit<T>(items: readonly T[], slots: number, costOf: (item: T) => number): T[] {
  let used = 0;
  return items.filter((item) => {
    const cost = costOf(item);
    if (used + cost > slots) return false;
    used += cost;
    return true;
  });
}

/** The rows a jack-in with this deck loads: installed, no open job, known to the catalog, within the slots. */
export function loadedRows<R extends DeckRow>(rows: readonly R[], deck: OwnedDeck<R>, programOf: ProgramOf): R[] {
  if (deck.slots === null) return [];
  return whileTheyFit(installedOn(rows, deck.row.id), deck.slots, ({ row }) => rowSlotCost(row, programOf))
    .filter(({ row, job }) => {
      const program = programOf(row);
      return job === null && program !== undefined && program.type !== 'cyberdeck' && program.type !== 'demon' && program.source !== 'template';
    })
    .slice(0, MAX_LOADED).map(({ row }) => row);
}

/** Open jobs of a character, in the order they get done: one piece takes one hour (p.202, p.205, p.209). */
export function deckJobs<R extends DeckRow>(rows: readonly R[]): { row: R; job: DeckJob }[] {
  return rows.flatMap((row) => {
    const job = installOf(row)?.job;
    return job ? [{ row, job }] : [];
  }).sort((a, b) => a.job.order - b.job.order || byAge(a.row, b.row));
}

/** item_data without the deck keys, or with new ones. */
export function deckData(itemData: string, set: { installed_on?: string; deck_job?: DeckJob } = {}): string {
  const { installed_on: _on, deck_job: _job, ...rest } = parseJsonObject(itemData) ?? {};
  return JSON.stringify({ ...rest, ...set });
}

export interface LinkRow { id: string; item_category: string; item_data: string; equipped: number; quantity: number; acquired_at: string }

/**
 * Rows from before #567 (migration v47, any snapshot): an equipped program goes on the equipped deck, else the oldest one;
 * a stack splits into the installed copy and the rest. A Demon, and a link to a deck that is not there, come off. Stored data only,
 * safe to repeat. Returns the changed rows and the new ones.
 */
export function legacyDeckLinks<R extends LinkRow>(rows: readonly R[], newId: () => string): { changed: R[]; added: R[] } {
  const programs = rows.filter((r) => r.item_category === 'programs').map((row) => ({ row, data: parseJsonObject(row.item_data) }));
  const decks = programs.filter(({ data }) => ownValue(data, 'type') === 'cyberdeck').map(({ row }) => row)
    .sort((a, b) => b.equipped - a.equipped || (a.acquired_at < b.acquired_at ? -1 : a.acquired_at > b.acquired_at ? 1 : 0));
  const changed: R[] = [];
  const added: R[] = [];
  for (const { row, data } of programs) {
    if (!data || decks.includes(row)) continue;
    const on = ownValue(data, 'installed_on');
    const fits = row.equipped === 1 && ownValue(data, 'type') !== 'demon'; // the old tab took Demons (p.205)
    const linked = fits && decks.some((d) => d.id === on);
    if (linked && row.quantity === 1) continue;
    if (row.equipped !== 1 && on === undefined) continue;
    if (linked || (fits && on === undefined && decks.length > 0)) {
      changed.push({ ...row, quantity: 1, item_data: linked ? row.item_data : deckData(row.item_data, { installed_on: decks[0].id }) });
      if (row.quantity > 1) added.push({ ...row, id: newId(), quantity: row.quantity - 1, equipped: 0, item_data: deckData(row.item_data) });
    } else {
      changed.push({ ...row, equipped: 0, item_data: deckData(row.item_data) });
    }
  }
  return { changed, added };
}

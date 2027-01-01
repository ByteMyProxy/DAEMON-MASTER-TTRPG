/**
 * #567: what is installed on which cyberdeck (Core PDF p.197, p.202, p.205, p.209, p.354, p.365). Pure, shared by the server
 * and the renderer. The inventory row is the only record: a program, Black ICE or hardware row that is on a deck has
 * `equipped = 1` and `item_data.installed_on` (the deck's row id), and `item_data.deck_job` while its hour has not passed.
 * One such row is one copy. A deck built into a cyberarm has `item_data.in_cyberarm` (the side), one in
 * the Cyberdeck option of a glove (#865) `item_data.in_option` (the option's row id). A program a Backup Drive holds (#571) is on no deck and has `item_data.saved_on` (the drive's row id); a DNA Lock has `item_data.locked_to` (its owner).
 */
import { readShorted } from '../data/cyberwareCondition.js';
import { readLooseArm } from '../data/quickChange.js';
import type { NetrunnerProgram } from '../types/gamedata.js';
import { isUnpricedKey } from '../data/unpricedKey.js';
import { isBodyweightSuit } from '../data/bodyweightSuit.js';
import { isSide, sideText } from '../data/cyberwareMounts.js';
import { readCyberware, readWornIn, type CyberwareLookup, type CyberwareRowInput, type Side } from '../data/cyberwareInstall.js';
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
  GLOVE_UNUSABLE: 'This cyberdeck can only be used while the item it is in is worn and its option works',
  USE_THE_TAB: 'Install programs from the CyberDeck tab',
  ARM_NEEDS_DECK: 'A cyberdeck is needed to install this',
  ARM_WHICH_DECK: 'Equip the cyberdeck that goes into it first',
  IN_BACKUP: 'It is in the Backup Drive: put it back on the cyberdeck first',
  DECK_LOCKED: 'The DNA Lock on this cyberdeck does not know you',
  NOT_LOCKED: 'No DNA Lock keeps you out of this cyberdeck',
  UNLOCK_IN_RUN: 'Jack out before you work on a lock',
  ARM_SALE: 'A cyberdeck that is built in cannot be sold',
  SUIT_IN_RUN: 'The suit holds hardware of the cyberdeck in use: jack out before you take it off',
  SALE_IN_RUN: 'It is in use: jack out before you sell it',
  SURGERY_IN_RUN: 'Jack out before anyone works on your cyberware',
  TIME_IN_RUN: 'Jack out before time can pass',
  TIME_IN_COMBAT: 'End the combat before time can pass',
  TIME_ON_FIRE: 'Put out the fire before time can pass',
} as const;

/** The Cyberdeck option of a Cyberarm gives the deck in it one more slot, for a program or for hardware (p.365), also in a glove (#865). */
const CYBERARM_EXTRA_SLOTS = 1;
const ARM_OPTION = canonicalCyberwareName('Cyberdeck');
const MAX_ORDER = 1e9;
/** A run stores at most this many programs (`world-state.ts`). */
const MAX_LOADED = 20;
/** #865: the row id of the Cyberdeck option, in something worn, a deck is built into. */
export const IN_OPTION_KEY = 'in_option';
/** The item_data keys only the server writes. */
export const DECK_KEYS = ['installed_on', 'deck_job', 'in_cyberarm', IN_OPTION_KEY, 'saved_on', 'locked_to'] as const;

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
  /** #865: the name of the worn thing it is built into (`deckPlace`). */
  glove?: string;
  /** Not while an EMP keeps it out (#601). A loose deck always; a built-in one while its option is in an arm or a worn glove and works (never while the arm is off, #546). */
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
  return isSide(side) ? side : null;
}

type PlaceRow = Pick<DeckRow, 'id' | 'item_name' | 'item_category' | 'item_data' | 'equipped'>;
/**
 * #865: the Cyberdeck option a deck is built into and the worn thing that holds it; null for any other deck. Stored data only: a book that is
 * turned off changes nothing about it. A link to something that is not there, or is no such option, counts as none.
 */
export function deckPlace<R extends PlaceRow>(row: Pick<DeckRow, 'item_category' | 'item_data'>, rows: readonly R[]): { option: R; host: R } | null {
  const id = row.item_category === 'programs' && deckSide(row) === null ? ownValue(parseJsonObject(row.item_data), IN_OPTION_KEY) : undefined;
  const option = typeof id === 'string' ? rows.find((r) => r.id === id && r.item_category === 'cyberware' && r.equipped !== 1 && isArmDeckOption(r.item_name)) : undefined;
  const worn = option && readWornIn(parseJsonObject(option.item_data));
  const host = typeof worn === 'string' ? rows.find((r) => r.id === worn) : undefined;
  return option && host ? { option, host } : null;
}

/** item_data of a deck that is built in: in one place only. */
export function builtInDeck(itemData: string, place: { in_cyberarm: Side } | { in_option: string }): string {
  const { in_cyberarm: _side, [IN_OPTION_KEY]: _option, ...rest } = parseJsonObject(itemData) ?? {};
  return JSON.stringify({ ...rest, ...place });
}

/** Slots of a deck by its catalog row, one more when it is built in; null without a readable count. */
export function deckSlots(program: NetrunnerProgram | undefined, inArm: boolean): number | null {
  const slots = slotCount(program?.slots);
  return slots === null || slots === 0 ? null : slots + (inArm ? CYBERARM_EXTRA_SLOTS : 0);
}

const byAge = (a: DeckRow, b: DeckRow): number =>
  a.acquired_at !== b.acquired_at ? (a.acquired_at < b.acquired_at ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** The decks among a character's rows, oldest first: `programs` rows the catalog knows as a cyberdeck. `rows` includes the cyberware. */
export function ownedDecks<R extends DeckRow>(rows: readonly R[], programOf: ProgramOf, lookup: CyberwareLookup): OwnedDeck<R>[] {
  const decks = rows.filter((r) => r.item_category === 'programs' && !isUnpricedKey(r.item_key) && programOf(r)?.type === 'cyberdeck').sort(byAge);
  const places = decks.map((d) => deckPlace(d, rows));
  const options = decks.some((d, i) => deckSide(d) !== null || places[i])
    ? readCyberware(rows, lookup).filter((s) => s.working && isArmDeckOption(s.name)) : [];
  return decks.map((row, i) => {
    const side = deckSide(row);
    const place = places[i];
    const loose = side === null && !place;
    const works = loose ? readLooseArm(row.item_data) === null : options.some((s) => (place ? s.id === place.option.id : s.installed && s.side === side));
    return {
      row, side, slots: deckSlots(programOf(row), !loose || readLooseArm(row.item_data) !== null),
      ...(place ? { glove: place.host.item_name } : {}), usable: readShorted(parseJsonObject(row.item_data)) === null && works,
    };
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

/** The loose deck that goes into a Cyberdeck option: the only one, else the equipped one. */
export function pickDeckForArm<R extends DeckRow>(decks: readonly OwnedDeck<R>[]): { row: R } | { error: string } {
  const loose = decks.filter((d) => d.side === null && d.glove === undefined && d.usable);
  const deck = pickDeck(loose);
  return deck ? { row: deck.row } : { error: loose.length === 0 ? DECK_ERRORS.ARM_NEEDS_DECK : DECK_ERRORS.ARM_WHICH_DECK };
}

export const deckLabel = (deck: Pick<OwnedDeck, 'row' | 'side' | 'glove'>): string =>
  deck.glove !== undefined ? `${deck.row.item_name} (${deck.glove})` : deck.side === null ? deck.row.item_name : `${deck.row.item_name} (${sideText(deck.side)} Cyberarm)`;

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

/** What a Backup Drive holds, oldest first (#571). */
export const savedIn = <R extends DeckRow>(rows: readonly R[], driveId: string): R[] =>
  rows.filter((r) => r.item_category === 'programs' && isSaved(r) && ownValue(parseJsonObject(r.item_data), 'saved_on') === driveId).sort(byAge);

export const isSaved = (row: Pick<DeckRow, 'item_data' | 'equipped'>): boolean =>
  row.equipped !== 1 && typeof ownValue(parseJsonObject(row.item_data), 'saved_on') === 'string';

/** A worn Bodyweight Suit has room for one 1-slot piece of hardware (Core PDF p.350), whichever deck is used. */
export const wearsSuit = (rows: readonly Pick<DeckRow, 'item_category' | 'item_key' | 'item_name' | 'item_data' | 'equipped'>[]): boolean =>
  rows.some((r) => r.item_category === 'armor' && r.equipped === 1 && !isUnpricedKey(r.item_key)
    && isBodyweightSuit({ ...parseJsonObject(r.item_data), name: r.item_name }));

/** What a run that is going on uses of the things the character wears and carries. */
export interface EquipRun { deck?: string; hardware?: readonly { in_suit?: boolean }[] }

/** #613: the worn suit holds hardware of this run, so it stays on (off, nobody could access that piece, Core PDF p.350). */
export const suitInUse = (run: EquipRun | undefined): boolean => run?.hardware?.some((h) => h.in_suit === true) === true;

/** A piece a Bodyweight Suit can hold. */
export const fitsSuit = (piece: { type?: unknown; slot_cost?: unknown }): boolean => piece.type === 'hardware' && slotCostOf(piece) === 1;

/** The slot cost of a row: from the catalog, else from what the row stores (an item whose book was turned off keeps its place). */
export const rowSlotCost = (row: DeckRow, programOf: ProgramOf): number => slotCostOf(pieceOf(row, programOf));

const pieceOf = (row: DeckRow, programOf: ProgramOf): { type?: unknown; slot_cost?: unknown } => programOf(row) ?? parseJsonObject(row.item_data) ?? {};

/** Slots taken on a deck, less the piece of hardware a worn Bodyweight Suit holds. `extra` is one more row, about to be installed. */
export function slotsUsed(rows: readonly DeckRow[], deckId: string, programOf: ProgramOf, extra?: DeckRow): number {
  const pieces = [...installedOn(rows, deckId).map(({ row }) => row), ...(extra ? [extra] : [])].map((row) => pieceOf(row, programOf));
  return pieces.reduce((sum, piece) => sum + slotCostOf(piece), 0) - (wearsSuit(rows) && pieces.some(fitsSuit) ? 1 : 0);
}

export const deckUnusable = (deck: Pick<OwnedDeck, 'glove'>): string => (deck.glove === undefined ? DECK_ERRORS.DECK_UNUSABLE : DECK_ERRORS.GLOVE_UNUSABLE);

/** Why a row cannot be installed on a deck now, or null. */
export function installProblem(row: DeckRow, deck: OwnedDeck, rows: readonly DeckRow[], programOf: ProgramOf): string | null {
  const program = programOf(row);
  if (!program || program.type === 'cyberdeck') return DECK_ERRORS.NOT_IN_CATALOG;
  if (program.type === 'demon') return DECK_ERRORS.DEMON;
  if (!deck.usable) return deckUnusable(deck);
  if (installOf(row)) return DECK_ERRORS.ON_A_DECK;
  if (isSaved(row)) return DECK_ERRORS.IN_BACKUP;
  if (deck.slots === null) return DECK_ERRORS.NO_SLOT_DATA;
  return slotsUsed(rows, deck.row.id, programOf, row) > deck.slots ? DECK_ERRORS.NO_ROOM : null;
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

/**
 * The rows a jack-in with this deck loads: installed, no open job, known to the catalog, within the slots. Without the suit
 * its piece of hardware is over the count, so 1-slot hardware is what stays out first.
 */
export function loadedRows<R extends DeckRow>(rows: readonly R[], deck: OwnedDeck<R>, programOf: ProgramOf): R[] {
  if (deck.slots === null) return [];
  const all = installedOn(rows, deck.row.id);
  const small = all.filter(({ row }) => fitsSuit(pieceOf(row, programOf)));
  const held = wearsSuit(rows) ? small[0] : undefined;
  const fit = new Set(whileTheyFit([...all.filter((e) => !small.includes(e)), ...small], deck.slots, (e) => (e === held ? 0 : rowSlotCost(e.row, programOf))));
  return all.filter((e) => fit.has(e))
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

/** item_data without the place it was in, or with a new one. The owner of a lock stays. */
export function deckData(itemData: string, set: { installed_on?: string; deck_job?: DeckJob; saved_on?: string; locked_to?: string } = {}): string {
  const { installed_on: _on, deck_job: _job, saved_on: _saved, ...rest } = parseJsonObject(itemData) ?? {};
  return JSON.stringify({ ...rest, ...set });
}

type PlacedRow = Pick<DeckRow, 'item_data' | 'equipped'>;

/**
 * A program row copied to another character: the copy's programs are on the copy's deck, open installs are done, open
 * uninstalls too, a lock its owner put in answers to the copy (#571). Null: a Backup Drive holds it that does not come along.
 */
export function clonedProgram(
  row: PlacedRow, rows: readonly { id: string; item_data: string | null; equipped: number }[], idOf: ReadonlyMap<string, string>, fromId: string, toId: string,
): PlacedRow | null {
  const deckOf = (r: PlacedRow): string | undefined => {
    const at = installOf(r);
    return at && at.job?.kind !== 'uninstall' ? idOf.get(at.deck) : undefined;
  };
  const data = parseJsonObject(row.item_data);
  const deck = deckOf(row);
  const drive = isSaved(row) ? rows.find((r) => r.id === ownValue(data, 'saved_on')) : undefined;
  if (isSaved(row) && (!drive || deckOf({ ...drive, item_data: drive.item_data ?? '' }) === undefined)) return null;
  const place = { ...(deck ? { installed_on: deck } : {}), ...(drive ? { saved_on: idOf.get(drive.id) } : {}), ...(ownValue(data, 'locked_to') === fromId ? { locked_to: toId } : {}) };
  if (!installOf(row) && Object.keys(place).length === 0) return row;
  return { equipped: deck ? 1 : 0, item_data: deckData(row.item_data, place) };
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

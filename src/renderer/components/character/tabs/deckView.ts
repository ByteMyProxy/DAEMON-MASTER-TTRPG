/**
 * Pure CyberDeck tab helpers (#252): classify decks and programs from the catalog, else from the row's stored
 * `item_data`, so owned items the catalog lacks stay visible.
 */
import { ownedLoadout } from '@shared/data/deckLoadout';
import { PROGRAM_TYPES } from '@shared/data/catalogGuards';
import type { NetrunnerProgram } from '@shared/types/gamedata';
import type { CyberpunkCharacter, GearItem } from '@shared/types/character';
import { isUnpricedKey } from '@shared/data/unpricedKey';
import { safeParseItemData } from './gearDetail';

export type ProgramLookup = (name: string) => NetrunnerProgram | undefined;
export type ProgramType = NetrunnerProgram['type'];

/** Existing defaults (pre-#252): a deck without slot data has 7 slots, a program costs 1 slot. */
const DEFAULT_DECK_SLOTS = 7;
const DEFAULT_PROGRAM_SLOT_COST = 1;

const intIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/**
 * A CyberDeck tab row. `item_category` is `''` for rows built from `character.gear` (no characterId, no inventory),
 * else the inventory row's category; `item_key` is set for inventory rows only.
 */
export interface DeckSourceRow { item_name: string; item_category: string; item_data: string; item_key?: string }

/**
 * #473: the catalog program of a row. Gear-built rows (`item_category ''`) by catalog name, as before. Inventory rows
 * only when they are `programs` rows whose key is not `unpriced:` (S2/S3: a gear or weapon row named like a program,
 * or an unpriced creation row, never gets catalog program stats).
 */
export function catalogProgramFor(row: DeckSourceRow, lookup: ProgramLookup): NetrunnerProgram | undefined {
  if (row.item_category === '') return lookup(row.item_name);
  if (row.item_category !== 'programs' || isUnpricedKey(row.item_key)) return undefined;
  return lookup(row.item_name);
}

/**
 * Deck, program, or neither. Gear-built rows are classified by catalog name only. Inventory rows count only in the
 * `programs` category (#473; cyberware never counted, #288): from the catalog, else from the stored item_data.
 */
export function classifyDeckRow(row: DeckSourceRow, lookup: ProgramLookup): 'cyberdeck' | 'program' | null {
  if (row.item_category === '') {
    const entry = lookup(row.item_name);
    if (!entry) return null;
    return entry.type === 'cyberdeck' ? 'cyberdeck' : 'program';
  }
  if (row.item_category !== 'programs') return null;
  const entry = catalogProgramFor(row, lookup);
  if (entry) return entry.type === 'cyberdeck' ? 'cyberdeck' : 'program';
  return safeParseItemData(row.item_data).type === 'cyberdeck' ? 'cyberdeck' : 'program';
}

/**
 * #473: the programs slotted in a deck, mirroring jack-in. The world-state loadout entry for the deck when there is one (owned copies only);
 * else, when the deck is equipped or is the only deck owned, the equipped program rows whose catalog program resolves
 * (not a deck, not a template row), in row order; else nothing. Nothing is written until the player toggles a slot.
 */
export function effectiveDeckLoadout(
  loadout: readonly { deck: string; programs: string[] }[],
  deckName: string,
  deckEquipped: boolean,
  deckCount: number,
  rows: readonly (DeckSourceRow & { equipped?: number })[],
  lookup: ProgramLookup,
): string[] {
  const entry = loadout.find(d => d.deck === deckName);
  if (entry) return ownedLoadout(entry.programs, rows.map((r) => r.item_name));
  if (!deckEquipped && deckCount !== 1) return [];
  const names: string[] = [];
  for (const row of rows) {
    if (row.equipped !== 1) continue;
    const program = catalogProgramFor(row, lookup);
    if (program && program.type !== 'cyberdeck' && program.source !== 'template') names.push(row.item_name);
  }
  return names;
}

/** Deck option slots: catalog -> item_data (integer 0-20) -> 7. */
export function deckSlots(entry: NetrunnerProgram | undefined | null, parsed: Record<string, unknown>): number {
  if (entry && intIn(entry.slots, 0, 20)) return entry.slots;
  return intIn(parsed.slots, 0, 20) ? parsed.slots : DEFAULT_DECK_SLOTS;
}

/** Program type (only a known PROGRAM_TYPES value, else null) and slot cost: catalog -> item_data -> 1. */
export function programView(
  entry: NetrunnerProgram | undefined | null,
  parsed: Record<string, unknown>,
): { type: ProgramType | null; slotCost: number } {
  if (entry) {
    return { type: entry.type, slotCost: intIn(entry.slot_cost, 0, 20) ? entry.slot_cost : DEFAULT_PROGRAM_SLOT_COST };
  }
  const t = parsed.type;
  const type = typeof t === 'string' && PROGRAM_TYPES.includes(t) ? (t as ProgramType) : null;
  return { type, slotCost: intIn(parsed.slot_cost, 0, 20) ? parsed.slot_cost : DEFAULT_PROGRAM_SLOT_COST };
}

/** Program-category gear rows (wizard path) the catalog lacks: deck or program cannot be told apart, so counted only. */
export function unknownProgramGearCount(gear: CyberpunkCharacter['gear'], lookup: ProgramLookup): number {
  return (gear ?? []).filter(
    (g): g is GearItem => typeof g === 'object' && g !== null && g.category === 'Program' && lookup(g.name) === undefined,
  ).length;
}

/**
 * Netrunners always. Others by the decks they own now (#658): `rows` are the character's inventory rows. Without rows
 * (no character id, or not loaded) the creation gear decides: a catalog cyberdeck, or Program gear the catalog lacks.
 */
export function showCyberdeckTab(
  character: CyberpunkCharacter,
  lookup: ProgramLookup,
  rows?: readonly DeckSourceRow[],
): boolean {
  if (character.role === 'Netrunner') return true;
  if (rows) return rows.some((r) => classifyDeckRow(r, lookup) === 'cyberdeck');
  const gear = character.gear ?? [];
  if (gear.some((g) => lookup(typeof g === 'string' ? g : g.name)?.type === 'cyberdeck')) return true;
  return unknownProgramGearCount(gear, lookup) > 0;
}

/**
 * #658: deck names offered at jack-in, each once. From the inventory rows, equipped decks first; from the creation
 * gear only when the character has no inventory (`rows` undefined). Catalog decks only: jack-in loads no other.
 */
export function ownedDecks(
  rows: readonly (DeckSourceRow & { equipped?: number })[] | undefined,
  gear: CyberpunkCharacter['gear'],
  lookup: ProgramLookup,
): string[] {
  if (!rows) {
    const names = (gear ?? []).map((g) => (typeof g === 'string' ? g : g.name));
    return [...new Set(names.filter((n) => lookup(n)?.type === 'cyberdeck'))];
  }
  const decks = rows.filter((r) => catalogProgramFor(r, lookup)?.type === 'cyberdeck');
  const equippedFirst = [...decks.filter((r) => r.equipped === 1), ...decks.filter((r) => r.equipped !== 1)];
  return [...new Set(equippedFirst.map((r) => r.item_name))];
}

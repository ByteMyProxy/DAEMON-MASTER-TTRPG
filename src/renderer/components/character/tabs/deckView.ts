/**
 * Pure CyberDeck tab helpers (#252): classify decks and programs from the catalog, else from the row's stored
 * `item_data`, so owned items the catalog lacks stay visible.
 */
import { PROGRAM_TYPES } from '@shared/data/catalogGuards';
import type { NetrunnerProgram } from '@shared/types/gamedata';
import type { CyberpunkCharacter, GearItem } from '@shared/types/character';
import { safeParseItemData } from './gearDetail';

export type ProgramLookup = (name: string) => NetrunnerProgram | undefined;
export type ProgramType = NetrunnerProgram['type'];

/** Existing defaults (pre-#252): a deck without slot data has 7 slots, a program costs 1 slot. */
const DEFAULT_DECK_SLOTS = 7;
const DEFAULT_PROGRAM_SLOT_COST = 1;

const intIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Deck, program, or neither. Cyberware rows never count (#288); a row the catalog lacks is classified from item_data. */
export function classifyDeckRow(
  row: { item_name: string; item_category: string; item_data: string },
  lookup: ProgramLookup,
): 'cyberdeck' | 'program' | null {
  if (row.item_category === 'cyberware') return null;
  const entry = lookup(row.item_name);
  if (entry) return entry.type === 'cyberdeck' ? 'cyberdeck' : 'program';
  if (row.item_category !== 'programs') return null;
  return safeParseItemData(row.item_data).type === 'cyberdeck' ? 'cyberdeck' : 'program';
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

/** Netrunners, characters with a catalog cyberdeck in gear, or with Program gear the catalog lacks. */
export function showCyberdeckTab(character: CyberpunkCharacter, lookup: ProgramLookup): boolean {
  if (character.role === 'Netrunner') return true;
  const gear = character.gear ?? [];
  if (gear.some((g) => lookup(typeof g === 'string' ? g : g.name)?.type === 'cyberdeck')) return true;
  return unknownProgramGearCount(gear, lookup) > 0;
}

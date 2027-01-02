/**
 * Pure CyberDeck tab helpers (#252): classify decks and programs from the catalog, else from the row's stored
 * `item_data`, so owned items the catalog lacks stay visible.
 */
import { hasRole } from '@shared/rules/roleRanks';
import { deckLabel, ownedDecks, slotCostOf, type DeckRow, type OwnedDeck, type ProgramOf } from '@shared/netrunning/deck';
import type { CyberwareLookup } from '@shared/data/cyberwareInstall';
import type { InventoryRow } from '@/lib/useInventoryRows';
import { PROGRAM_TYPES } from '@shared/data/catalogGuards';
import type { NetrunnerProgram } from '@shared/types/gamedata';
import type { CyberpunkCharacter, GearItem } from '@shared/types/character';
import { isUnpricedKey } from '@shared/data/unpricedKey';
import { safeParseItemData } from './gearDetail';

export type ProgramLookup = (name: string) => NetrunnerProgram | undefined;
export type ProgramType = NetrunnerProgram['type'];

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

/** The catalog program of an inventory row, for the shared deck rules. */
export const programOfRow = (lookup: ProgramLookup): ProgramOf => (row) => catalogProgramFor(row, lookup);

/** Inventory rows as the shared deck rules read them. */
export const toDeckRows = (rows: readonly (Omit<InventoryRow, 'quantity' | 'slot'> & { slot?: string | null })[]): DeckRow[] =>
  rows.map((r) => ({ ...r, slot: r.slot ?? null, acquired_at: r.acquired_at ?? '' }));

/** Deck labels, in the given order: the arm or glove it is in, and `#N` when two would read the same. */
export function deckLabels(decks: readonly Pick<OwnedDeck, 'row' | 'side' | 'glove'>[]): string[] {
  const labels = decks.map(deckLabel);
  return labels.map((label, i) => (labels.indexOf(label) === labels.lastIndexOf(label)
    ? label : `${label} #${labels.slice(0, i + 1).filter((l) => l === label).length}`));
}

/** Program type (only a known PROGRAM_TYPES value, else null) and slot cost: catalog, else item_data. */
export function programView(
  entry: NetrunnerProgram | undefined | null,
  parsed: Record<string, unknown>,
): { type: ProgramType | null; slotCost: number } {
  if (entry) {
    return { type: entry.type, slotCost: slotCostOf(entry) };
  }
  const t = parsed.type;
  const type = typeof t === 'string' && PROGRAM_TYPES.includes(t) ? (t as ProgramType) : null;
  return { type, slotCost: slotCostOf(parsed) };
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
  if (hasRole(character, 'Netrunner')) return true;
  if (rows) return rows.some((r) => classifyDeckRow(r, lookup) === 'cyberdeck');
  const gear = character.gear ?? [];
  if (gear.some((g) => lookup(typeof g === 'string' ? g : g.name)?.type === 'cyberdeck')) return true;
  return unknownProgramGearCount(gear, lookup) > 0;
}

/**
 * The decks offered at jack-in (#658, #567), equipped ones first. From the inventory rows: `id` is the row id. From the
 * creation gear only when the character has no inventory (`rows` undefined): `id` is the name, each once.
 */
export function jackInDecks(
  rows: readonly InventoryRow[] | undefined,
  gear: CyberpunkCharacter['gear'],
  lookup: ProgramLookup,
  cyberware: CyberwareLookup,
): { id: string; label: string }[] {
  if (!rows) {
    const names = (gear ?? []).map((g) => (typeof g === 'string' ? g : g.name));
    return [...new Set(names.filter((n) => lookup(n)?.type === 'cyberdeck'))].map((name) => ({ id: name, label: name }));
  }
  const decks = ownedDecks(toDeckRows(rows), programOfRow(lookup), cyberware)
    .filter((d) => d.usable).sort((a, b) => b.row.equipped - a.row.equipped);
  const labels = deckLabels(decks);
  return decks.map((d, i) => ({ id: d.row.id, label: labels[i] }));
}

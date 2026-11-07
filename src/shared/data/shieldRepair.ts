/**
 * Item repair hint shared by server and renderer (issue #295).
 * Core Rulebook PDF p.480 "Item Repair" (printed CP:R p.140 sidebar): "The DV and amount of time it takes you
 * to repair a damaged/destroyed item with a TECH Skill to perfect condition is based on the Price Category of
 * the item". The app does not roll the check or track time; it only shows these values.
 */
import type { ItemRepairHint } from '../types/combat.js';

type RepairRow = Readonly<{ dv: number; time: string }>;

/** Keyed by the catalog `availability` values. Core Rulebook PDF p.480 "Item Repair". */
export const ITEM_REPAIR_TABLE: Readonly<Record<string, RepairRow>> = Object.freeze({
  cheap: Object.freeze({ dv: 9, time: '1 Hour' }),
  everyday: Object.freeze({ dv: 9, time: '1 Hour' }),
  costly: Object.freeze({ dv: 13, time: '6 Hours' }),
  premium: Object.freeze({ dv: 17, time: '1 Day' }),
  expensive: Object.freeze({ dv: 21, time: '1 Week' }),
  very_expensive: Object.freeze({ dv: 24, time: '2 Weeks' }),
  luxury: Object.freeze({ dv: 29, time: '1 Month' }),
  super_luxury: Object.freeze({ dv: 29, time: '1 Month per 10,000eb of Item Price' }),
});

function parseItemData(itemData: string | object | null): unknown {
  if (typeof itemData !== 'string') return itemData;
  try {
    return JSON.parse(itemData);
  } catch {
    return null;
  }
}

/**
 * Repair DV/time from the item's `availability`. `item_data` is untrusted (snapshot restore writes it
 * unvalidated), so only a string that is an own key of the table is accepted; anything else returns null.
 */
export function itemRepairHint(itemData: string | object | null): ItemRepairHint | null {
  const parsed = parseItemData(itemData);
  if (typeof parsed !== 'object' || parsed === null) return null;
  const availability = (parsed as Record<string, unknown>).availability;
  if (typeof availability !== 'string' || !Object.hasOwn(ITEM_REPAIR_TABLE, availability)) return null;
  const row = ITEM_REPAIR_TABLE[availability];
  return { category: availability, dv: row.dv, time: row.time };
}

/** Fixed text for the UI; built from the table's `dv`/`time` only, never from the category or raw input. */
export function formatRepairHint(hint: ItemRepairHint | null): string {
  if (!hint) return 'DV and time by price category (Core Rulebook p.480)';
  return `TECH skill check DV${hint.dv}, ${hint.time} (Core Rulebook p.480)`;
}

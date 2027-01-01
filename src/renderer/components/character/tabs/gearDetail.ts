/**
 * Pure Gear tab helpers (#252): stat rows and description for an inventory row, from the catalog entry when the
 * catalog has it, else from the row's stored `item_data`. Named fields with type guards only; a row is emitted
 * only for a defined, correctly-typed field.
 */
import { exoticRuleLines, exoticRulesOf } from '@shared/combat/exoticRules';
import { allowedArmorSlots } from '@shared/combat/armorSources';

export const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function safeParseItemData(raw: string): Record<string, unknown> {
  try {
    const result = JSON.parse(raw);
    if (typeof result !== 'object' || result === null) return {};
    // Strip prototype-pollution keys (A03 mitigation, consistent with CyberwareTab PROTO_KEYS)
    for (const key of PROTO_KEYS) delete result[key];
    return result as Record<string, unknown>;
  } catch { return {}; }
}

export interface DetailStatRow { key: string; label: string; value: string }

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const str = (v: unknown): v is string => typeof v === 'string';
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Stat rows for an expanded Gear row. `cat` is the normalised category ('weapon', 'armor', 'cyberware',
 * 'programs'); the catalog `entry` wins as a whole, else `parsed` item_data is read. `fitted` (#604): what the attachments of a weapon change.
 */
export function detailStatRows(cat: string, entry: unknown, parsed: Rec, fitted: { magazine?: number | null; notConcealable?: boolean } = {}): DetailStatRow[] {
  const src: Rec = isRec(entry) ? entry : parsed;
  const rows: DetailStatRow[] = [];
  const add = (key: string, label: string, value: string) => rows.push({ key, label, value });

  if (cat === 'weapon') {
    if (str(src.damage)) add('dmg', 'Damage', src.damage);
    if (fin(src.rof)) add('rof', 'ROF', String(src.rof));
    const magazine = fitted.magazine ?? src.magazine;
    if (fin(magazine)) add('mag', 'Magazine', String(magazine));
    if (str(src.skill)) add('sk', 'Skill', src.skill);
    if (exoticRulesOf(src)?.option_slots !== undefined) add('con', 'Conceal', 'No'); // #609: a glove
    else if (typeof src.concealable === 'boolean') add('con', 'Conceal', !src.concealable ? 'No' : fitted.notConcealable ? 'No, with what is on it' : 'Yes');
  } else if (cat === 'armor') {
    if (fin(src.sp)) add('sp', 'SP', String(src.sp));
    if (Array.isArray(src.covers) && src.covers.every(str)) add('cov', 'Covers', src.covers.join(' / '));
    if (fin(src.penalty) && src.penalty !== 0) add('pen', 'Penalty', `${src.penalty < 0 ? src.penalty : -src.penalty} REF/DEX/MOVE`);
  } else if (cat === 'cyberware') {
    if (str(src.humanity_loss)) add('hl', 'Hum. Loss', src.humanity_loss === '0' ? 'None' : src.humanity_loss);
    if (str(src.install)) add('inst', 'Install', src.install);
    if (str(src.type)) add('typ', 'Type', src.type);
  } else if (cat === 'programs') {
    if (fin(src.slot_cost)) add('sl', 'Slots', String(src.slot_cost));
    const stats = src.stats;
    if (isRec(stats)) {
      if (fin(stats.atk) && stats.atk !== 0) add('atk', 'ATK', String(stats.atk));
      if (fin(stats.def) && stats.def !== 0) add('def', 'DEF', String(stats.def));
      if (fin(stats.rez) && stats.rez !== 0) add('rez', 'REZ', String(stats.rez));
    }
  }
  return rows;
}

/** Catalog entry description, else the stored item_data description (any category, programs included). */
export function detailDescription(entry: unknown, parsed: Rec): string | null {
  if (isRec(entry) && str(entry.description)) return entry.description;
  return str(parsed.description) ? parsed.description : null;
}

/** #598: what is special about an exotic, from the live catalog row only. */
export const detailRules = (entry: unknown): string[] => exoticRuleLines(entry);

/**
 * Equip control for a worn armor row (#270): 'either' (H/B picker, forced slot) only when the row may be worn on head
 * or body; else 'fixed' (generic Equip, the server resolves the slot). Same rule as the server's `allowedArmorSlots`:
 * the live catalog entry alone decides when present (`is_set` -> set; valid `covers`), `item_data` only without one.
 */
export function armorSlotChoice(itemData: unknown, catalogEntry: unknown): 'either' | 'fixed' {
  const allowed = allowedArmorSlots({ itemData, slot: null, catalogItem: isRec(catalogEntry) ? catalogEntry : null });
  return allowed.length === 2 && allowed.includes('head') && allowed.includes('body') ? 'either' : 'fixed';
}

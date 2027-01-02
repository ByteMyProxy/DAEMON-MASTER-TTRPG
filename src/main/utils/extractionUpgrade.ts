import { CATALOG_CATEGORIES, CORE_SLUG, PRECEDENCE_CATEGORIES, meaningNameKey, type CatalogCategory } from '../../shared/types/gamedata.js';
import { lacksChipTier } from '../../shared/data/chipRows.js';
import { namesNoSkills } from '../../shared/data/skillBonus.js';
import { isBodyweightSuit } from '../../shared/data/bodyweightSuit.js';
import { BULLET_CALIBRES, COMBAT_PROGRAM_TYPES } from '../../shared/data/catalogGuards.js';
import { canonicaliseRoleTables } from '../../shared/data/lifepathCanon.js';
import { SUSPICIOUS_REASON_STAT_BLOCKS_UNREAD } from './expansionMetadata.js';
import { hasBaseGuidance } from '../services/skillText.js';
import { CORE_FASHION_STYLES, COSTED_CATEGORIES, canonicalCyberarmDeckName } from '../services/extractorRules.js';

/** #475: a stored weapon `damage` that is not plain dice (bounded, anchored). */
const WEAPON_DICE_RE = /^\d{1,2}d\d{1,2}$/i;
/** #475: table-column fields a file written before UPGRADE_VERSION 7 never holds. */
const WEAPON_TABLE_FIELDS = ['hands', 'melee_class', 'ammo_type', 'alt_fire'] as const;

/** #358: rows read per category when looking for a signal; bounds startup work on a hand-edited file. */
export const UPGRADE_SCAN_MAX_ROWS = 2000;
/** Epic #361 (C3): failed automatic upgrade runs allowed per UPGRADE_VERSION (`extraction_metadata.upgrade_attempts`). */
export const UPGRADE_MAX_ATTEMPTS = 3;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

const isCountInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** `extraction_metadata.upgrade_attempts` when it is `{ version, count }` with non-negative safe integers, else undefined (#395). */
export function readUpgradeAttempts(meta: unknown): { version: number; count: number } | undefined {
  const a = isRecord(meta) ? own(meta, 'upgrade_attempts') : undefined;
  if (!isRecord(a)) return undefined;
  const version = own(a, 'version');
  const count = own(a, 'count');
  return isCountInt(version) && isCountInt(count) ? { version, count } : undefined;
}

/**
 * #358: categories an expansion file current by `normalization_version` still needs re-extracted, from its data:
 * - `lifepath` when the metadata has no own `lifepath` entry (files written before #260; evidence-gated, so a book
 *   without a Lifepath heading costs no LLM call);
 * - `programs` (Core Rulebook only, `CORE_SLUG`) when a combat program has no `stats` object (#261);
 * - every costed category when a non-precedence costed category holds two rows with the same `meaningNameKey` (#357:
 *   the gear cross-category claims need every costed category in the run); for cyberware the cyberarm Cyberdeck's
 *   spellings count as one name (#311, UPGRADE_VERSION 4);
 * - `armor` when a Bodyweight Suit row is not `is_set: true` (#379, UPGRADE_VERSION 2);
 * - `fashion` (Core Rulebook only) when a row's `style` is not one of the 10 CORE_FASHION_STYLES (#362, UPGRADE_VERSION 3:
 *   an LLM run read a descriptor-only row as an 11th style; the table pass costs no LLM call);
 * - `lifepath` when `canonicaliseRoleTables` would change its rows (#419, UPGRADE_VERSION 5: one printed role table
 *   under two slugs, or two printed tables under one slug);
 * - `situational-modifiers` (Core Rulebook only) when the metadata has no own entry for it (#468, UPGRADE_VERSION 6;
 *   evidence-gated, and a complete table parse costs no LLM call). A supplement gets the entry on its next natural run
 *   (`success`/0 without the heading).
 * - `weapons` when a row's own `damage` is a string that is not plain `NdM` dice (e.g. `special`), or when a row is
 *   typed melee/ranged and no row has an own `hands`, `melee_class`, `ammo_type` or `alt_fire` (#475, UPGRADE_VERSION 7:
 *   the table pass now keeps every printed column and exotics take their counterpart's stats), or when a ranged row fires
 *   plain bullets and no row names a calibre (#597, UPGRADE_VERSION 33). A weapons-only run has
 *   no gear, so the #357 claims are unaffected.
 * - (Core Rulebook only, #476, UPGRADE_VERSION 8) `fashion` when it has rows and none has an own `style_descriptors`
 *   (the trend table pass; no LLM call when the price matrix is complete); `vehicles` when it has rows and none has an
 *   own `sdp`; `programs` when a `demon` row exists and no row has an own `demon_stats`. No gear signal.
 * - `role-templates` (Core Rulebook only) when the metadata has no own entry for it (#484, UPGRADE_VERSION 9), or
 *   when it has rows and none has the kind `skills` (#485, UPGRADE_VERSION 10) or `kit-weapons` (#486, UPGRADE_VERSION
 *   11). No LLM call.
 * - `net-architecture` (Core Rulebook only) when the metadata has no own entry for it (#573, UPGRADE_VERSION 12), or
 *   when it has rows and none has the kind `active` (#582, UPGRADE_VERSION 13) or `price-floors` (#585, UPGRADE_VERSION
 *   14). No LLM call.
 * - `item-repair` (Core Rulebook only) when the metadata has no own entry for it (#495, UPGRADE_VERSION 15), or when it has rows but
 *   none of a vehicle (#588, 39). No LLM call.
 * - `medical-services` (Core Rulebook only) when the metadata has no own entry for it (#556, UPGRADE_VERSION 19), or when it has
 *   rows but none of kind `team` (#542, 30). No LLM call.
 * - `range-table` (Core Rulebook only) when the metadata has no own entry for it (#519, UPGRADE_VERSION 20). No LLM call.
 * - `special-moves` (Core Rulebook only) when the metadata has no own entry for it (#527, UPGRADE_VERSION 21). No LLM call.
 * - `economy` (Core Rulebook only) when the metadata has no own entry for it (#616, UPGRADE_VERSION 23), or when it has rows but
 *   none of kind `corporate-home` (#617, 24) `operator` (#619, 25), `market-stock` (#620, 26), `job-pay` or `hustle` (#622, 27), `service` (#623, 28), `weapon-quality` (#607, 36), `motorpool` or `vehicle-upgrade` (#592, 41). No LLM call.
 * - `hazards` (Core Rulebook only) when the metadata has no own entry for it (#537, UPGRADE_VERSION 29), or when it has rows but none of
 *   kind `ram` (#591, 40). No LLM call.
 * - `npc-stat-blocks` (Core Rulebook only) when the metadata has no own entry for it (#634, UPGRADE_VERSION 31), or when its pages
 *   could not be read and there are no rows. No LLM call.
 * - `encounters` (Core Rulebook only) when the metadata has no own entry for it (#637, UPGRADE_VERSION 32). No LLM call.
 * - `role-abilities` (Core Rulebook only) when the metadata has no own entry for it (#502, UPGRADE_VERSION 42), or when it has rows but none of
 *   kind `impact` (#504, 43) or none of kind `awareness` (#505, 44). No LLM call.
 * - `skills` (Core Rulebook only) when fewer than half of its rows say what each Base level can do (#499, UPGRADE_VERSION
 *   16: descriptions came from the book's short list).
 * - `cyberware` (Core Rulebook only) when it has a Skill Chip row and neither a second one for (x2) Skills nor a text to
 *   read its price from (#547, UPGRADE_VERSION 17).
 * - `weapons` (Core Rulebook only) when it has exotic rows and none has the rules of its own text (#598, UPGRADE_VERSION 34;
 *   what its damage does was #773, UPGRADE_VERSION 22).
 * - `weapon-attachments` (Core Rulebook only) when no row has the sizes of the Clip Chart (#604, UPGRADE_VERSION 35).
 * - `gear` (Core Rulebook only) when a row gives a bonus to Skills its text does not name (#608, UPGRADE_VERSION 37). No LLM call
 *   (`gearNeedsTextsOnly`).
 * - `vehicles` (Core Rulebook only) when a craft priced per room has no smallest number of rooms (#587, UPGRADE_VERSION 38).
 * `[]` when the file's own `upgrade_version` is at least `currentUpgrade`, when `upgrade_attempts` records
 * UPGRADE_MAX_ATTEMPTS failed runs at `currentUpgrade` (an upgrade that keeps failing is not retried every boot), and
 * for any shape `readExpansionSnapshot` would reject (so a hand-edited file never ends a book `error` at boot). Own
 * properties only; at most UPGRADE_SCAN_MAX_ROWS rows per category; keys only in a Set. Result in `CATALOG_CATEGORIES` order.
 * #376: the attempt cap governs automatic selection only (startup Phase C, `claimForRenorm`). `ignoreAttemptCap` is for
 * the stamp decision (`readExpansionSnapshot`): a capped file still needs its categories, so a run after the cap stamps
 * it only when it covers them. The stamp check and the shape rejections apply either way.
 */
export function upgradeCategories(
  parsed: unknown, currentUpgrade: number, sourceName: string,
  options?: { ignoreAttemptCap?: boolean },
): CatalogCategory[] {
  if (!isRecord(parsed)) return [];
  const meta = own(parsed, 'extraction_metadata');
  if (meta !== undefined && !isRecord(meta)) return [];
  for (const c of CATALOG_CATEGORIES) {
    const arr = own(parsed, c);
    if (arr !== undefined && !Array.isArray(arr)) return [];
  }
  const m: Record<string, unknown> = meta ?? {};
  const stamp = own(m, 'upgrade_version');
  if (typeof stamp === 'number' && stamp >= currentUpgrade) return [];
  const attempts = readUpgradeAttempts(m);
  if (!options?.ignoreAttemptCap && attempts && attempts.version === currentUpgrade
      && attempts.count >= UPGRADE_MAX_ATTEMPTS) return [];

  const rows = (c: CatalogCategory): unknown[] => {
    const arr = own(parsed, c);
    return Array.isArray(arr) ? arr.slice(0, UPGRADE_SCAN_MAX_ROWS) : [];
  };
  const needs = new Set<CatalogCategory>();

  if (!Object.hasOwn(m, 'lifepath')) needs.add('lifepath');
  const lifepath = rows('lifepath');
  const canonical = canonicaliseRoleTables(lifepath);
  if (canonical.length !== lifepath.length || canonical.some((r, i) => r !== lifepath[i])) needs.add('lifepath');

  if (sourceName === CORE_SLUG && !Object.hasOwn(m, 'situational-modifiers')) needs.add('situational-modifiers');
  const templates = rows('role-templates');
  if (sourceName === CORE_SLUG && (!Object.hasOwn(m, 'role-templates')
    || (templates.length > 0
      && !['skills', 'kit-weapons'].every(kind => templates.some(r => isRecord(r) && own(r, 'kind') === kind))))) {
    needs.add('role-templates');
  }
  const repairs = rows('item-repair');
  if (sourceName === CORE_SLUG && (!Object.hasOwn(m, 'item-repair') || (repairs.length > 0 && !repairs.some(r => isRecord(r) && Object.hasOwn(r, 'damage'))))) needs.add('item-repair'); // #588
  const medical = rows('medical-services');
  if (sourceName === CORE_SLUG && (!Object.hasOwn(m, 'medical-services') || (medical.length > 0 && !medical.some(r => isRecord(r) && own(r, 'kind') === 'team')))) needs.add('medical-services');
  if (sourceName === CORE_SLUG && !Object.hasOwn(m, 'range-table')) needs.add('range-table');
  if (sourceName === CORE_SLUG && !Object.hasOwn(m, 'special-moves')) needs.add('special-moves');
  const hazards = rows('hazards');
  if (sourceName === CORE_SLUG && (!Object.hasOwn(m, 'hazards') || (hazards.length > 0 && !hazards.some(r => isRecord(r) && own(r, 'kind') === 'ram')))) needs.add('hazards');
  if (sourceName === CORE_SLUG && !Object.hasOwn(m, 'encounters')) needs.add('encounters');
  const abilities = rows('role-abilities');
  if (sourceName === CORE_SLUG && (!Object.hasOwn(m, 'role-abilities') || (abilities.length > 0 && ['impact', 'awareness'].some(kind => !abilities.some(r => isRecord(r) && own(r, 'kind') === kind))))) needs.add('role-abilities');
  const blocks = own(m, 'npc-stat-blocks');
  if (sourceName === CORE_SLUG && (blocks === undefined
    || (isRecord(blocks) && own(blocks, 'suspicious_reason') === SUSPICIOUS_REASON_STAT_BLOCKS_UNREAD))) needs.add('npc-stat-blocks');
  const economy = rows('economy');
  if (sourceName === CORE_SLUG && (!Object.hasOwn(m, 'economy')
    || (economy.length > 0 && !['corporate-home', 'operator', 'market-stock', 'job-pay', 'hustle', 'service', 'weapon-quality', 'motorpool', 'vehicle-upgrade'].every(kind => economy.some(r => isRecord(r) && own(r, 'kind') === kind))))) {
    needs.add('economy');
  }
  const skills = rows('skills').filter(isRecord);
  const complete = skills.filter(r => { const d = own(r, 'description'); return typeof d === 'string' && hasBaseGuidance(d); });
  if (sourceName === CORE_SLUG && skills.length > 0 && complete.length * 2 < skills.length) needs.add('skills');
  const cyberware = rows('cyberware');
  if (sourceName === CORE_SLUG && (lacksChipTier(cyberware) || cyberware.some(r => isRecord(r) && namesNoSkills(own(r, 'description'))))) needs.add('cyberware');
  const net = rows('net-architecture');
  if (sourceName === CORE_SLUG && (!Object.hasOwn(m, 'net-architecture')
    || (net.length > 0 && !['active', 'price-floors'].every(kind => net.some(r => isRecord(r) && own(r, 'kind') === kind))))) needs.add('net-architecture');

  if (sourceName === CORE_SLUG && rows('programs').some(r =>
    isRecord(r) && typeof own(r, 'type') === 'string' && COMBAT_PROGRAM_TYPES.includes(own(r, 'type') as string)
    && !isRecord(own(r, 'stats')))) {
    needs.add('programs');
  }

  const coreStyles: ReadonlySet<string> = new Set(CORE_FASHION_STYLES);
  if (sourceName === CORE_SLUG && rows('fashion').some(r => isRecord(r) && !coreStyles.has(String(own(r, 'style'))))) {
    needs.add('fashion');
  }

  if (sourceName === CORE_SLUG) {
    const lacks = (c: CatalogCategory, field: string): boolean => {
      const list = rows(c).filter(isRecord);
      return list.length > 0 && !list.some(r => Object.hasOwn(r, field));
    };
    if (lacks('fashion', 'style_descriptors')) needs.add('fashion');
    if (lacks('vehicles', 'sdp') || rows('vehicles').some(r => isRecord(r) && own(r, 'per_room') === true && !Object.hasOwn(r, 'min_rooms'))) needs.add('vehicles'); // #587
    if (lacks('weapon-attachments', 'clip_sizes')) needs.add('weapon-attachments'); // #604
    const programs = rows('programs').filter(isRecord);
    if (programs.some(r => own(r, 'type') === 'demon') && !programs.some(r => Object.hasOwn(r, 'demon_stats'))) {
      needs.add('programs');
    }
  }

  if (rows('armor').some(r => isRecord(r) && isBodyweightSuit(r) && own(r, 'is_set') !== true)) needs.add('armor');

  const weapons = rows('weapons').filter(isRecord);
  const nonDiceDamage = weapons.some(r => {
    const d = own(r, 'damage');
    return typeof d === 'string' && !WEAPON_DICE_RE.test(d);
  });
  const typed = weapons.some(r => own(r, 'type') === 'melee' || own(r, 'type') === 'ranged');
  const hasNewField = weapons.some(r => WEAPON_TABLE_FIELDS.some(k => Object.hasOwn(r, k)));
  const exotics = weapons.filter(r => own(r, 'type') === 'exotic');
  const mute = sourceName === CORE_SLUG && exotics.length > 0 && !exotics.some(r => Object.hasOwn(r, 'exotic_rules'));
  const calibres: readonly unknown[] = BULLET_CALIBRES;
  const plainBullets = weapons.some(r => own(r, 'type') === 'ranged' && own(r, 'ammo_type') === 'bullet')
    && !weapons.some(r => calibres.includes(own(r, 'ammo_type')));
  if (nonDiceDamage || (typed && !hasNewField) || mute || plainBullets) needs.add('weapons');

  if (sourceName === CORE_SLUG && rows('gear').some(saysNoSkills)) needs.add('gear'); // #608

  const dedupCategories = COSTED_CATEGORIES.filter(c => !(PRECEDENCE_CATEGORIES as readonly string[]).includes(c));
  const hasDuplicate = dedupCategories.some(c => {
    const seen = new Set<string>();
    for (const r of rows(c)) {
      const name = isRecord(r) ? own(r, 'name') : undefined;
      if (typeof name !== 'string' || name.trim() === '') continue;
      // #311: the cyberarm Cyberdeck has spellings the meaning key does not fold ("Cyberdeck Cyberarm Option").
      const key = meaningNameKey(c === 'cyberware' ? canonicalCyberarmDeckName(name) ?? name : name);
      if (seen.has(key)) return true;
      seen.add(key);
    }
    return false;
  });
  if (hasDuplicate) for (const c of COSTED_CATEGORIES) needs.add(c);

  return CATALOG_CATEGORIES.filter(c => needs.has(c));
}

const saysNoSkills = (row: unknown): boolean => isRecord(row) && namesNoSkills(own(row, 'description'));

/** #608: whether an upgrade needs `gear` only for the book's own texts, which are read without the LLM: duplicates need every costed category. */
export const gearNeedsTextsOnly = (categories: readonly CatalogCategory[]): boolean =>
  categories.includes('gear') && !COSTED_CATEGORIES.every(c => categories.includes(c));

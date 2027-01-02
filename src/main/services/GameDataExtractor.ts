import fs from 'fs/promises';
import { chipPriceTiers, requireSockets, splitChipTiers } from '../../shared/data/chipRows.js';
import { isBodyweightSuit } from '../../shared/data/bodyweightSuit.js';
import { randomUUID } from 'crypto';
import path from 'path';
import Ajv from 'ajv';
import type { DatabaseService } from './database/sqlite.js';
import type { LLMClient } from './llm/LLMClient.js';
import type { VectorizationService } from './rag/VectorizationService.js';
import type { GameDataService } from './GameDataService.js';
import type {
  ExtractionCategoryMetadata,
  ExtractionCategoryStatus,
  ExtractionMetadata,
  NormalizationWarning,
  ValidationWarning,
} from '../../shared/types/rag.js';
import { MAX_EXPANSION_FILE_BYTES } from '../../shared/data/expansionLimits.js';
import { MAX_SHIELD_HP } from '../../shared/data/shields.js';
import { canonicaliseRoleTables } from '../../shared/data/lifepathCanon.js';
import { AUDIENCES, AWARENESS_ABILITIES, CORE_SLUG, ENCOUNTER_TABLES, TEAM_MEMBER_STATS, tableOf, NPC_BLOCK_STATS, NPC_TIERS, HAZARD_INTENSITIES, HAZARD_KINDS, RADIATION_ZONES, DANGER_TIERS, SERVICE_UNITS, INSTALL_VENUES, ECONOMY_KINDS, UPGRADE_CLASSES, MEDICAL_SERVICE_KINDS, SCULPT_TYPES, THERAPY_KINDS, RANGE_MODES, LIFEPATH_GENERIC_TABLES, NET_ARCHITECTURE_KINDS, NET_BODY_ROLL, NET_LOBBY_ROLLS, PRECEDENCE_CATEGORIES, PRICE_CATEGORIES, VEHICLE_DAMAGE, ROLE_SKILL_COUNT, ROLE_STAT_ROLLS, ROLE_TEMPLATE_KINDS, catalogItemKey, countCompleteLifepathTables, incompleteLifepathTables, mergeLifepathPasses, precedenceKey } from '../../shared/types/gamedata.js';
import type { LifepathEntry, NpcStatBlockRow, EncounterRow } from '../../shared/types/gamedata.js';
import { CYBERPUNK_ROLES } from '../../shared/types/character.js';
import { NET_RATINGS } from '../../shared/types/netrun.js';
import type { CatalogCategory } from '../../shared/types/gamedata.js';
import {
  AMMO_COST_UNITS, AMMO_TYPES, WEAPON_AMMO_TYPES, CATALOG_VALIDATORS, ROLE_ABILITY_LIMITS, ENCOUNTER_CHANGES, ENCOUNTER_LIMITS, ECONOMY_LIMITS, HAZARD_DICE_RE, HAZARD_LIMITS, ITEM_REPAIR_LIMITS, MEDICAL_LIMITS, RANGE_LIMITS, SPECIAL_MOVE_LIMITS, NET_ARCHITECTURE_LIMITS, CHARACTER_STATS, COMBAT_PROGRAM_TYPES, KEY_DENY, MELEE_CLASSES, PROGRAM_TYPES, ROLE_TEMPLATE_KIT, ROLE_TEMPLATE_SKILL, ROLE_TEMPLATE_STAT,
  SKILL_CATEGORIES, NPC_BLOCK_DICE_RE, NPC_BLOCK_LIMITS, stripProtoKeys, DEMON_STAT_LIMITS, VEHICLE_LIMITS,
  CLIP_SIZE_LIMITS,
} from '../../shared/data/catalogGuards.js';
import { getDataDir } from '../utils/dataDir.js';
import {
  reconcileExpansionMetadata, isSnapshotShaped, CATEGORY_EXTRACTION_FAILED, SUSPICIOUS_REASON_EVIDENCE, SUSPICIOUS_REASON_PRICED,
  SUSPICIOUS_REASON_LIFEPATH, SUSPICIOUS_REASON_ECONOMY, INCOMPLETE_ECONOMY, SUSPICIOUS_REASON_HAZARDS, INCOMPLETE_HAZARDS, SUSPICIOUS_REASON_ENCOUNTERS, INCOMPLETE_ENCOUNTERS, SUSPICIOUS_REASON_ROLE_ABILITIES, INCOMPLETE_ROLE_ABILITIES, SUSPICIOUS_REASON_STAT_BLOCKS, SUSPICIOUS_REASON_STAT_BLOCKS_UNREAD, INCOMPLETE_STAT_BLOCKS, INCOMPLETE_INJURY_ROWS, INCOMPLETE_CORE_SKILLS, INCOMPLETE_LIFEPATH_TABLES, INCOMPLETE_ROLE_TEMPLATES, SUSPICIOUS_REASON_ROLE_TEMPLATES, INCOMPLETE_NET_TABLES, SUSPICIOUS_REASON_NET_TABLES, SUSPICIOUS_REASON_MEDICAL, SUSPICIOUS_REASON_RANGES, INCOMPLETE_MOVES, SUSPICIOUS_REASON_MOVES, INCOMPLETE_RANGES, INCOMPLETE_MEDICAL, SUSPICIOUS_REASON_ITEM_REPAIR, INCOMPLETE_ITEM_REPAIR, incompleteReason,
  SUSPICIOUS_REASON_LLM_FAILED, SUSPICIOUS_REASON_SITUATIONAL, OUTAGE_ERROR, OUTAGE_KEPT_MESSAGE, gameDataMessageUpdate,
} from '../utils/expansionMetadata.js';
import { normalizeRoutedArmor } from '../utils/routedArmor.js';
import { BLOCK_CLOSE_RE, BLOCK_OPEN_RE } from './recovery/types.js';
import { readUpgradeAttempts, upgradeCategories } from '../utils/extractionUpgrade.js';
import { markdownFileHash } from './markdown/MarkdownExtractor.js';
import { isHex64 } from '../../shared/utils/uuid.js';
import {
  COSTED_CATEGORIES,
  CORE_SKILL_COUNT,
  FULL_INJURY_COUNT,
  INJURY_ROWS_PER_LOCATION,
  chunkHasEvidence,
  collapseX2Names,
  canonicalCyberdeckName,
  canonicalCyberarmDeckName,
  parseFashionMatrix,
  parseFashionTrendTable,
  applyFashionTrend,
  dedupKey,
  meaningItemKey,
  dedupNameKey,
  meaningNameKey,
  deriveFields,
  evidenceLineIndices,
  hasEvidence,
  isEvidenceCategory,
  isPlainObject,
  hasServicesWord,
  isSectionHeading,
  parseCriticalInjuryTables,
  parseSituationalModifierTable,
  ALT_FIRE_LABEL_RE,
  ammoTypeFromKind,
  mergeRepeatedWeaponRows,
  parseAltFire,
  parseConcealCell,
  parseHandsCell,
  parseMagazineCell,
  parseMeleeClassCell,
  parseWeaponSkillCell,
  repairLigatures,
  finishWeaponRows,
  stripLlmWeaponFacts,
  stripLlmTableFacts,
  tierFromCostCell,
  parseSdpCell,
  parseCombatMoveCell,
  parseNarrativeSpeedCell,
  parseSeatsCell,
  costCellPerRoom, parseMinRooms,
  vehicleTierCell,
  MAX_METADATA_NAMES,
  MAX_METADATA_NAME_CHARS,
  NO_ROUTING_TARGET,
} from './extractorRules.js';
import { parseRoleTemplates } from './roleTemplates.js';
import { parseNetArchitectureTables } from './netTables.js';
import { parseItemRepair, parseVehicleRepair } from './repairTable.js';
import { CORE_MEDICAL_ROW_COUNT, parseMedicalTables } from './medicalTables.js';
import { CORE_RANGE_ROW_COUNT, parseRangeTables } from './rangeTables.js';
import { CORE_SPECIAL_MOVE_COUNT, parseSpecialMoves } from './martialArts.js';
import { CORE_HAZARD_ROW_COUNT, parseHazards } from './hazardTables.js';
import { CORE_STAT_BLOCK_COUNT, parseStatBlocks } from './statBlocks.js';
import { parseEncounterTables } from './encounterTables.js';
import { CORE_ROLE_ABILITY_ROW_COUNT, parseRoleAbilities } from './roleAbilityTables.js';
import { completeTables } from '../../shared/combat/encounters.js';
import { CORE_ECONOMY_ROW_COUNT, parseEconomyTables } from './economyTables.js';
import { SKILL_TEXT_MAX_CHARS, parseSkillTexts, skillTextKey } from './skillText.js';
import { parseCyberwareTexts } from './cyberwareText.js';
import { withGearTexts } from './gearText.js';
import { parseClipChart, withClipSizes, type ClipChart } from './clipChart.js';
import { EXOTIC_AMMO, EXOTIC_FLAGS, EXOTIC_LIMITS, EXOTIC_NAME, EXOTIC_NUMBERS, LOADS_ONLY } from '../../shared/combat/exoticRules.js';
import { parseWeaponFacts, withWeaponFacts, type WeaponFacts } from './weaponText.js';
import { FIRE_MAX } from '../../shared/combat/ammoEffects.js';
import { SPECIAL_MOVE_IDS } from '../../shared/combat/specialMoves.js';
import { isWeaponDamageDice } from '../../shared/combat/derivedStats.js';

export type ValidCategory = CatalogCategory;

/**
 * Extraction order: the original 7, then the #259 categories (hyphenated catalog keys), then lifepath (#260), then
 * situational-modifiers (#468), then role-templates (#484), then net-architecture (#573), then item-repair (#495), then medical-services (#556), then range-table (#519), then special-moves (#527), then economy (#616).
 */
export const VALID_CATEGORIES: ValidCategory[] = [
  'weapons', 'cyberware', 'gear', 'armor', 'fashion', 'programs', 'vehicles',
  'skills', 'critical-injuries', 'ammunition', 'weapon-attachments', 'lifepath', 'situational-modifiers', 'role-templates',
  'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities',
];

/**
 * Categories added after books were already extracted, whose entry a file may legitimately lack (#260 lifepath, #468
 * situational-modifiers, #484 role-templates, #573 net-architecture, #495 item-repair, #556 medical-services, #519 range-table, #527 special-moves, #616 economy): a missing entry is not partial (outageKeptStatus), and the final merge gives a book without
 * the category's evidence `success`/0 instead of `failed` (T1-A1).
 */
export const LATE_EVIDENCE_CATEGORIES: ReadonlySet<ValidCategory> = new Set<ValidCategory>(['lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities']);

/** Printed tables read by a parser only: a table it cannot read is left out, never asked from the LLM (#484, #573, #495, #556, #519, #527, #616). */
const PARSED_ONLY: ReadonlySet<ValidCategory> = new Set<ValidCategory>(['role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities']);

// 25KB per chunk: validated against core rulebook (1.6MB, 415 pages) where game data
// concentrates in ~4 consecutive chunks (229–314KB). At 200KB the filter produced 9→9
// (sections blur across chunk boundaries); at 25KB the filter reduces 72→3–8 per category.
// Each call is ~6K tokens vs ~51K, roughly 10× less LLM work on large sourcebooks.
const MAX_CHUNK_BYTES = 25 * 1024;

const EXPANSIONS_DIR = `${getDataDir()}/expansions`;
const EXPANSIONS_DIR_RESOLVED = path.resolve(EXPANSIONS_DIR);
const STAGING_DIR_RESOLVED = path.resolve(`${getDataDir()}/expansions/staging`);

// Maximum items per category — prevents resource exhaustion from crafted sourcebooks (A08 mitigation).
const MAX_ITEMS_PER_CATEGORY = 500;
// #260: the Core Rulebook prints about 500 lifepath rows, so lifepath uses Math.max(cap, 1500). This overrides a lower
// admin max_items_per_category for lifepath only (A12); 1500 short rows stay far below MAX_EXPANSION_FILE_BYTES.
const LIFEPATH_MIN_ITEM_CAP = 1500;

/** Strip control characters from log values to prevent log injection (A09 mitigation) */
function sanitizeLog(value: string): string {
  return value.replace(/[\r\n\x00-\x1f\x7f]/g, '_');
}

// Width of Cost: context window for suspicious-category retry narrowing.
const SUSPICIOUS_RETRY_CONTEXT_LINES = 25;

// CPR domain-knowledge query strings used to seed RAG search per category.
// These are intentionally independent of catalog contents so they work for
// categories with empty base catalogs (programs.json, vehicles.json).
const CATEGORY_RAG_QUERIES: Record<ValidCategory, string> = {
  weapons:   'weapon firearm pistol rifle melee damage ROF concealable',
  armor:     'armor SP stopping power penalty coverage bodyweight suit',
  cyberware: 'cyberware implant neural interface chrome installation humanity',
  gear:      'gear equipment electronics agent medscanner tool survival',
  fashion:   'fashion clothing style jacket boots hat legwear',
  programs:  'program software ICE black ice booster defender attacker netrunning cyberspace cyberdeck hardware deck slots',
  vehicles:  'vehicle car motorcycle AV aerodyne truck van nomad transport',
  skills:    'skill list STAT awareness body control education fighting performance ranged weapon social technique',
  'critical-injuries': 'critical injury table body head roll 2d6 injury effect quick fix treatment death save penalty',
  ammunition: 'ammunition ammo types available bullet slug shell arrow grenade rocket',
  'weapon-attachments': 'weapon attachment eligible scope bayonet magazine slot',
  lifepath: 'lifepath cultural origins personality family background friends enemies tragic love affairs life goals roll 1d10',
  'situational-modifiers': 'negative modifier examples situational modifiers skill check conditions table',
  'role-templates': 'role STAT template table roll 1d10 streetrat edgerunner',
  'net-architecture': 'NET Architecture difficulty rating password file control node DV lobby floor table',
  'item-repair': 'item repair DV time price category TECH skill',
  'medical-services': 'therapy bodysculpting cyberware installation surgery DV materials trauma humanity loss table',
  'range-table': 'single shot autofire DV based on range weapon type m/yds table',
  'special-moves': 'Martial Arts forms special moves requirement resolution DV',
  encounters: 'street encounter tables daytime evening midnight',
  'role-abilities': 'Teamwork team members Backup Operator role ability ranks',
  'npc-stat-blocks': 'stock opponents mooks lieutenants mini bosses Skill Bases',
  hazards: 'being on fire drowning asphyxiation electrocution radiation poisons drugs falling',
  economy: 'Lifestyle monthly cost housing real estate rent buy',
};

// Map per category -- only categories with rule-critical text fields
const VERBATIM_FIELDS: Partial<Record<ValidCategory, string[]>> = {
  programs:  ['effect'],
  cyberware: ['description'],
  weapons:   ['description', 'notes'],
  armor:     ['description', 'notes'],
  gear:      ['description'],
  skills:    ['description'],
  'critical-injuries': ['effect', 'quick_fix', 'treatment'],
  ammunition: ['effect'],
  'weapon-attachments': ['effect'],
  lifepath: ['result', 'detail'],
};

// Fields to validate per category -- must have rule-critical text
const VALIDATION_FIELDS: Partial<Record<ValidCategory, string[]>> = {
  programs:  ['effect'],
  cyberware: ['description'],
  weapons:   ['description', 'notes'],
  armor:     ['description', 'notes'],
  gear:      ['description'],
};

const VALIDATION_SYSTEM_PROMPT =
  `You are a Cyberpunk Red rules accuracy reviewer. Compare STORED text against the SOURCEBOOK EXCERPT. ` +
  `Identify mechanical discrepancies only: wrong game terms (e.g. "damage" vs "REZ"), missing conditions, ` +
  `missing limits, missing qualifiers. Ignore formatting differences. ` +
  `If no mechanical discrepancies: respond exactly with NO_ISSUES. ` +
  `Otherwise: respond with a brief comma-separated list (<=200 chars).`;

/** Minimum similarity score for a RAG chunk to be used in validation.
 *  Chunks below this threshold indicate the search returned an irrelevant
 *  document, producing false-positive discrepancy warnings. */
const VALIDATION_MIN_SCORE = 0.02;

// Max RAG chunks prepended to the narrowed context per retry call.
const RAG_RETRY_MAX_CHUNKS = 5;

// Items below this threshold are included but counted in low_confidence_count.
// Validated against core-rulebook.md cache (Feb 2026):
//   - Melee/Ranged: avg 0.94–0.95, nothing flagged (clean format)
//   - Exotic weapons: avg 0.59, 11/14 flagged — complex multi-column table causes
//     lower LLM confidence even when extraction is correct. This is expected noise.
// Do NOT lower below 0.7: the 0.5–0.7 range also covers genuinely malformed data
// that the LLM partially guessed. Lowering creates blind spots for real errors.
const CONFIDENCE_THRESHOLD = 0.7;

// Debris signatures are sourcebook-specific. Add new entries when a new sourcebook
// is audited via /audit-sourcebook.
//   core-rulebook: '687345', '37527年5号'
const PRIMARY_ANCHORS: readonly string[] = ['687345', '37527年5号'];

// Pass 5 helpers — defined at module scope so they are available to normalizeDoclingMarkdown
const SEPARATOR_RE = /^\|(?:\s*[-:]+\s*\|)+$/;
const ANGD_RE = /^\|(?:\s*AnGeD\s*\|)+$/;
const LABEL_PREFIXES = [
  'Alt. Fire Modes &Special Features :',
  'Alt. Fire Modes & Special Features :',
  'Icon :',
];

function stripLabelPrefix(value: string): string {
  for (const prefix of LABEL_PREFIXES) {
    if (value.startsWith(prefix)) {
      return value.slice(prefix.length).trim();
    }
  }
  return value;
}

/** #362: a programs row naming a cyberarm ("Cyberdeck Cyberarm Option") is cyberware, never a program. */
const CYBERARM_RE = /\bcyber[- ]?arms?\b/i;

/** Parse "500eb (Expensive)" -> 500. Returns null if no numeric cost found. */
function parseCostEb(raw: string): number | null {
  const m = raw.slice(0, 50).replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*eb/i);
  return m ? parseFloat(m[1]) : null;
}

/** Infer availability tier from numeric cost. Mirrors CPR pricing tiers. */
function costToAvailability(cost: number): string {
  if (cost <= 10)    return 'cheap';
  if (cost <= 20)    return 'everyday';
  if (cost <= 50)    return 'costly';
  if (cost <= 100)   return 'premium';
  if (cost <= 500)   return 'expensive';
  if (cost <= 1000)  return 'very_expensive';
  if (cost <= 5000)  return 'luxury';
  return 'super_luxury';
}

/** #261: "Icon:" label inside a recovered program Class cell. No leading/trailing whitespace run (slices are trimmed),
 *  so a failed match never rescans a whitespace run: one bounded `\s*` per "Icon" occurrence. */
const PROGRAM_ICON_RE = /\bIcon\s*:/i;
/** #261: a program Class cell is read up to this many chars (a real one, Icon text included, is a few hundred). */
const MAX_PROGRAM_CLASS_CELL = 4000;
/** #261: fixed routing drop reason for a gear row whose name a programs table row owns. */
/** #257: categories whose items are named stat blocks under headings (the out-of-place block prompt rule). */
const NAMED_BLOCK_CATEGORIES: readonly ValidCategory[] = ['weapons', 'armor', 'cyberware', 'gear', 'programs', 'vehicles'];
const PROGRAM_OWNED_BY_TABLE = 'program owned by its table row';
/** #257: a complete fashion price table (#362) is the whole fashion category; gear-routed fashion rows are dropped. */
const FASHION_OWNED_BY_TABLE = 'fashion owned by its price table';
/** #665: fixed drop reason of a priced row in a services or entertainment list: listed, never gear. */
const SERVICES_NOT_GEAR = 'services and entertainment price list, not gear';
/** A table header with more cells than this is not a price table: it is skipped (the widest book table has under 20). */
const MAX_TABLE_HEADER_CELLS = 100;
/** Characters of a table header's trimmed cells together (converters pad cells); the longest real header has 667. */
const MAX_TABLE_HEADER_CHARS = 2000;
// #261: MAX_METADATA_NAMES / MAX_METADATA_NAME_CHARS (cap and per-name length of the metadata name lists,
// sourcebooks.ts EXTRACTION_CATEGORY_SCHEMA) live in extractorRules.ts (#475: finishWeaponRows lists names too).

/** #261: split a program Class cell into the class and the "Icon:" text of a recovered row (both trimmed). */
export function splitProgramClassCell(cell: string): { cls: string; icon: string } {
  const capped = cell.slice(0, MAX_PROGRAM_CLASS_CELL);
  const m = PROGRAM_ICON_RE.exec(capped);
  if (!m) return { cls: capped.trim(), icon: '' };
  return { cls: capped.slice(0, m.index).trim(), icon: capped.slice(m.index + m[0].length).trim() };
}

/** PROGRAMS_SCHEMA name maxLength (netrun state schema cap, world-state.ts); longer table rows are skipped before keying. */
export const PROGRAM_TABLE_NAME_MAX = 100;
/**
 * Upper bound on program table rows read from one book (security run-4). The Core Rulebook prints about 60 program
 * rows (two copies plus recovered blocks); the cap only bounds a hostile import's memory for name keys.
 */
export const MAX_PROGRAM_TABLE_ROWS = 2000;
/** #357 security: the same bound for every category's table pass (each row now gets an NFKC meaning key too). */
export const MAX_TABLE_ROWS_PER_CATEGORY = MAX_PROGRAM_TABLE_ROWS;
/** Programs key = precedenceKey (programNameKey: whitespace ignored since #257, so "DNALock" = "DNA Lock"). */
const programKey = (item: unknown): string | undefined => precedenceKey('programs', item) || undefined;
const hasStats = (item: unknown): boolean => isPlainObject(item) && isPlainObject(item.stats);
const statsSignature = (stats: Record<string, unknown>): string =>
  ['per', 'spd', 'atk', 'def', 'rez'].map(k => String(stats[k] ?? '')).join('|');
/** #476 R-A11: a Demon table row's printed stat block, compared like `stats`. */
const hasDemonStats = (item: unknown): boolean => isPlainObject(item) && isPlainObject(item.demon_stats);
const demonSignature = (d: Record<string, unknown>): string =>
  ['rez', 'interface', 'net_actions', 'combat_number'].map(k => String(d[k] ?? '')).join('|');
/** #476 R-A1 (Core PDF p.373): the Demon table header cells, matched exactly (a near-miss cell is not read). */
const DEMON_HEADER = ['rez', 'interface', 'net actions', 'combat number'] as const;
type ProgramHeaderKind = 'combat' | 'demon';

/**
 * #261 T1 #4: the Core Rulebook prints each program table twice, plus #273 recovered copies. Keep one table row per
 * dedupNameKey: prefer a row outside a `dm:block` span, then a row with stats; ties keep the first row. A name whose
 * copies disagree on stats (or whose winner has none while another copy has stats) is listed in conflictNames
 * (capped). `inBlock[i]` is true when rows[i] was read inside a recovered block.
 */
function collapseProgramTableRows(rows: unknown[], inBlock: readonly boolean[]): { rows: unknown[]; conflictNames: string[] } {
  const groups = new Map<string, number[]>();
  rows.forEach((row, i) => {
    const key = programKey(row);
    if (key === undefined) return;
    const g = groups.get(key);
    if (g) g.push(i); else groups.set(key, [i]);
  });
  const out: unknown[] = [];
  const conflictNames: string[] = [];
  const rank = (i: number) => (inBlock[i] ? 0 : 2) + (hasStats(rows[i]) || hasDemonStats(rows[i]) ? 1 : 0);
  for (const idx of groups.values()) {
    let best = idx[0];
    for (const i of idx) if (rank(i) > rank(best)) best = i;
    const winner = rows[best] as Record<string, unknown>;
    out.push(winner);
    const sigs = new Set(idx.filter(i => hasStats(rows[i]))
      .map(i => statsSignature((rows[i] as Record<string, Record<string, unknown>>).stats)));
    // #476 R-A11: Demon copies whose demon_stats disagree (or a winner without them) are conflicts the same way
    const demonSigs = new Set(idx.filter(i => hasDemonStats(rows[i]))
      .map(i => demonSignature((rows[i] as Record<string, Record<string, unknown>>).demon_stats)));
    const statsConflict = sigs.size > 1 || (sigs.size > 0 && !hasStats(winner));
    const demonConflict = demonSigs.size > 1 || (demonSigs.size > 0 && !hasDemonStats(winner));
    if ((statsConflict || demonConflict) && conflictNames.length < MAX_METADATA_NAMES) {
      conflictNames.push(String(winner.name).slice(0, MAX_METADATA_NAME_CHARS));
    }
  }
  return { rows: out, conflictNames };
}

/**
 * #261: field-level table authority for programs, applied after the LLM-wins merge of a matched row. The table
 * row's `stats` replace the LLM's (a table row whose stat cells did not parse removes them, so the row is dropped
 * and counted rather than kept with unverified numbers); its `class` replaces the LLM's; its `type` replaces the
 * LLM's only when it is a combat type, so an LLM `demon`/`hardware` is never overwritten by the table's 'utility'.
 */
/**
 * #475 A1: field-level table authority for weapons, applied to a matched row after the LLM-wins merge. The printed
 * columns the table row parsed (rof, skill, magazine, ammo_type, hands, concealable, melee_class, alt_fire) replace the
 * LLM's; `damage` only when the table cell is dice (a "see text" cell keeps the LLM's); `type` only with evidence: a
 * parsed skill makes it ranged, a parsed melee class melee (otherwise an LLM `exotic` stays). The LLM keeps its prose.
 */
function weaponTableWins(merged: Record<string, unknown>, table: Record<string, unknown>): void {
  for (const k of ['rof', 'skill', 'magazine', 'ammo_type', 'hands', 'concealable', 'melee_class', 'alt_fire']) {
    if (Object.hasOwn(table, k)) merged[k] = table[k];
  }
  if (isWeaponDamageDice(table.damage)) merged.damage = table.damage;
  if (Object.hasOwn(table, 'skill')) merged.type = 'ranged';
  else if (Object.hasOwn(table, 'melee_class')) merged.type = 'melee';
}

function programTableWins(merged: Record<string, unknown>, table: Record<string, unknown>): void {
  // #257: a name that matched only once spaces were ignored keeps the table's spelling (the book's); other matches keep
  // the LLM name as before.
  if (typeof table.name === 'string' && typeof merged.name === 'string'
    && dedupNameKey(merged.name) !== dedupNameKey(table.name)) merged.name = table.name;
  if (isPlainObject(table.stats)) merged.stats = { ...table.stats };
  else delete merged.stats;
  if (typeof table.class === 'string') merged.class = table.class;
  // #476: a Demon table row's printed stat block and type win (the LLM's demon_stats were stripped before the merge)
  if (isPlainObject(table.demon_stats)) merged.demon_stats = { ...table.demon_stats };
  if (typeof table.type === 'string'
    && (COMBAT_PROGRAM_TYPES.includes(table.type) || (table.type === 'demon' && isPlainObject(table.demon_stats)))) {
    merged.type = table.type;
  }
  if (typeof table.icon === 'string' && typeof merged.icon !== 'string') merged.icon = table.icon;
}

/** #476 (Core PDF p.191-192): the printed vehicle columns a table row parsed replace the LLM's; the LLM keeps prose. */
const VEHICLE_TABLE_WIN_FIELDS = ['seats', 'per_room', 'min_rooms', 'sdp', 'combat_move', 'narrative_mph', 'narrative_kph'] as const;
function vehicleTableWins(merged: Record<string, unknown>, table: Record<string, unknown>): void {
  for (const k of VEHICLE_TABLE_WIN_FIELDS) if (Object.hasOwn(table, k)) merged[k] = table[k];
}

/** Build a category-typed item from parsed table row cells. Returns null if required fields missing. */
function buildTableItem(
  category: ValidCategory,
  name: string,
  cost: number,
  get: (keyword: string) => string,
  cols: string[],
  cells: string[],
  // #476 R-A1: which programs header set matched; a 'demon' header goes only to the Demon builder
  headerKind?: ProgramHeaderKind,
): unknown | null {
  /** The cell under an exact header name (never a substring match). */
  const exact = (header: string): string => {
    const idx = cols.indexOf(header);
    return idx >= 0 && idx < cells.length ? cells[idx] : '';
  };
  switch (category) {
    case 'cyberware': {
      const rawInstall = get('install').toLowerCase();
      const install = rawInstall.includes('hospital') ? 'hospital'
        : rawInstall.includes('clinic') ? 'clinic'
        : rawInstall.includes('mall') ? 'mall'
        : null;
      if (!install) return null;
      const rawType = get('type').toLowerCase();
      const type = rawType.includes('neural') ? 'neuralware'
        : rawType.includes('optic') ? 'cyberoptics'
        : rawType.includes('audio') ? 'cyberaudio'
        : rawType.includes('fashion') ? 'fashionware'
        : rawType.includes('borg') ? 'borgware'
        : rawType.includes('limb') || rawType.includes('arm') || rawType.includes('leg') ? 'cyberlimbs'
        : rawType.includes('external') ? 'external'
        : 'internal';
      const hlRaw = get('humanity loss') || get('hl');
      return { name, type, cost, install, humanity_loss: hlRaw || '0', description: '' };
    }
    case 'armor': {
      const spRaw = get('sp') || get('stopping power') || get('damage stopping');
      const value = parseFloat(spRaw);
      if (isNaN(value)) return null;
      const penRaw = get('penalty');
      const penParsed = parseFloat(penRaw.replace(/[^0-9.-]/g, '')) || 0;
      const penalty = penRaw.toLowerCase().includes('none') || penRaw === '0' ? 0
        : -Math.abs(penParsed);
      // Shields list Hit Points in the SP column ("10 HP, which is reduced by damage"): emit hp, not sp (#266).
      const base = { name, penalty, covers: ['body'], cost, availability: costToAvailability(cost) };
      return /\bhp\b/i.test(spRaw) ? { ...base, hp: value } : { ...base, sp: value };
    }
    case 'weapons': {
      const headerStr = cols.join(' ');
      const isMelee = headerStr.includes('melee');
      const dmg = get('damage') || get('single shot');
      if (!dmg) return null;
      // #475 (AS11, #252): ROF only from a printed 1-2 digit cell, never a default; a row without one is dropped and
      // counted unless its LLM twin supplies it. Every other column is kept only when its cell parses.
      const rofCell = (get('rof') || get('rate of fire')).trim();
      // `get` takes the first header containing the keyword: "damage" contains "mag", so the magazine column is
      // found by "magazine" or an exact "mag" header (critic C6).
      const magIdx = cols.findIndex(c => c.includes('magazine') || c === 'mag');
      const mag = parseMagazineCell(magIdx >= 0 && magIdx < cells.length ? cells[magIdx] : '');
      const ammoType = mag.kind !== undefined ? ammoTypeFromKind(mag.kind) : undefined;
      const skill = parseWeaponSkillCell(get('skill'));
      const hands = isMelee ? undefined : parseHandsCell(get('hands'));
      const concealable = parseConcealCell(get('conceal'));
      const meleeClass = isMelee ? parseMeleeClassCell(name) : undefined;
      // Pass 5 (normalizeDoclingMarkdown) appends the alt-fire line as an un-headed cell past the header width.
      const altFire = cells.length > cols.length ? parseAltFire(cells[cols.length - 1] ?? '') : undefined;
      return {
        name,
        type: isMelee ? 'melee' : 'ranged',
        damage: dmg,
        ...(/^\d{1,2}$/.test(rofCell) ? { rof: Number(rofCell) } : {}),
        ...(skill !== undefined ? { skill } : {}),
        ...(mag.magazine !== undefined ? { magazine: mag.magazine } : {}),
        ...(ammoType !== undefined ? { ammo_type: ammoType } : {}),
        ...(hands !== undefined ? { hands } : {}),
        ...(concealable !== undefined ? { concealable } : {}),
        ...(meleeClass !== undefined ? { melee_class: meleeClass } : {}),
        ...(altFire !== undefined ? { alt_fire: altFire } : {}),
        cost,
        availability: costToAvailability(cost),
      };
    }
    case 'gear': {
      const desc = get('description');
      // #476 AS2/AS3: a description over the GEAR_SCHEMA cap is left out (never truncated); the printed tier wins.
      return {
        name, category: 'Gear', cost, availability: tierFromCostCell(get('cost')) ?? costToAvailability(cost),
        ...(desc && desc.length <= 2000 ? { description: desc } : {}),
      };
    }
    case 'programs': {
      // #261 security run-3: a name over the schema's 100-char cap can never be valid; skip it before it is keyed
      // (dedupNameKey/NFKC), so a hostile table cannot hold many large keys in the collapse and merge maps.
      if (name.length > PROGRAM_TABLE_NAME_MAX) return null;
      if (headerKind === 'demon') {
        // #476 (Core PDF p.373, AS10/AS13): all four printed stats within their invented caps, else no row (#252);
        // the icon is the trailing cell Pass 5 merged from the repeated `Icon:` row (label stripped).
        const demonStat = (header: string, l: { min: number; max: number }): number | undefined => {
          const cell = exact(header);
          if (!/^\d{1,3}$/.test(cell)) return undefined;
          const n = Number(cell);
          return n >= l.min && n <= l.max ? n : undefined;
        };
        const rez = demonStat('rez', DEMON_STAT_LIMITS.rez);
        const iface = demonStat('interface', DEMON_STAT_LIMITS.interface);
        const netActions = demonStat('net actions', DEMON_STAT_LIMITS.net_actions);
        const combatNumber = demonStat('combat number', DEMON_STAT_LIMITS.combat_number);
        if (rez === undefined || iface === undefined || netActions === undefined || combatNumber === undefined) return null;
        const icon = cells.length > cols.length ? (cells[cols.length - 1] ?? '').trim() : '';
        return {
          name, type: 'demon', cost, availability: tierFromCostCell(get('cost')) ?? costToAvailability(cost),
          demon_stats: { rez, interface: iface, net_actions: netActions, combat_number: combatNumber },
          ...(icon && icon.length <= 1000 ? { icon } : {}),
        };
      }
      // #261: a recovered row (#273) carries "Icon: ..." inside the Class cell; split it off. A plain row's icon is a
      // trailing merged cell beyond the header width, which is never read.
      const { cls, icon } = splitProgramClassCell(get('class'));
      const classRaw = cls.toLowerCase();
      const type = classRaw.includes('black ice') || classRaw.includes('black_ice') ? 'black_ice'
        : classRaw.includes('attacker') ? 'attacker'
        : classRaw.includes('defender') ? 'defender'
        : classRaw.includes('booster') ? 'booster'
        : 'utility';
      // Stat columns by exact header name only ("Default" never feeds DEF); a cell parses only as 1-3 digits.
      const stat = (key: string): number | undefined => {
        const idx = cols.indexOf(key);
        const cell = idx >= 0 ? (cells[idx] ?? '') : '';
        return /^\d{1,3}$/.test(cell) ? Number(cell) : undefined;
      };
      const [atk, def, rez, per, spd] = [stat('atk'), stat('def'), stat('rez'), stat('per'), stat('spd')];
      const stats = atk === undefined || def === undefined || rez === undefined ? undefined
        : per !== undefined && spd !== undefined ? { per, spd, atk, def, rez } : { atk, def, rez };
      const effect = get('effect');
      return {
        name, type, cost, availability: costToAvailability(cost),
        ...(cls && cls.length <= 100 ? { class: cls } : {}),
        ...(icon && icon.length <= 1000 ? { icon } : {}),
        ...(stats ? { stats } : {}),
        ...(effect ? { effect } : {}),
      };
    }
    case 'vehicles': {
      // #476 (Core PDF p.191-192): printed columns by exact header; an unparsable cell leaves its field out (#252).
      // C1: a per-room cost cell's printed tier is read before its `per room` suffix.
      const costCell = get('cost');
      const desc = exact('description');
      const seats = parseSeatsCell(exact('seats'));
      const sdp = parseSdpCell(exact('sdp'));
      const move = parseCombatMoveCell(exact('speed (combat)'));
      const speed = parseNarrativeSpeedCell(exact('speed (narrative)'));
      const min = parseMinRooms(costCell);
      return {
        name, cost, availability: tierFromCostCell(vehicleTierCell(costCell)) ?? costToAvailability(cost),
        ...(desc && desc.length <= 2000 ? { description: desc } : {}),
        ...(seats.seats !== undefined ? { seats: seats.seats } : {}),
        ...(sdp !== undefined ? { sdp } : {}),
        ...(move !== undefined ? { combat_move: move } : {}),
        ...(speed ? { narrative_mph: speed.mph, narrative_kph: speed.kph } : {}),
        ...(seats.per_room || costCellPerRoom(costCell) ? { per_room: true } : {}),
        ...(min !== undefined ? { min_rooms: min } : {}),
      };
    }
    default: return null;
  }
}

/** #475: the alt-fire text of a pipe row under a weapon row, else undefined. The row's first cell is empty or its
 *  non-empty cells all hold one text, and that text (ligatures repaired) starts with the alt-fire label. */
function altFireRowText(line: string): string | undefined {
  if (!line.startsWith('|') || SEPARATOR_RE.test(line.trim())) return undefined;
  const cells = line.slice(1, line.endsWith('|') ? -1 : undefined).split('|').map(c => c.trim());
  const nonEmpty = cells.filter(c => c !== '');
  if (nonEmpty.length === 0) return undefined;
  if (cells[0] !== '' && nonEmpty.some(c => c !== nonEmpty[0])) return undefined;
  const text = repairLigatures(nonEmpty[0]);
  return ALT_FIRE_LABEL_RE.test(text) ? text : undefined;
}

function isRepeatedCellRow(line: string): { repeated: boolean; value: string } {
  if (!line.startsWith('|') || !line.endsWith('|')) return { repeated: false, value: '' };
  const cells = line.slice(1, -1).split('|').map((c) => c.trim());
  if (cells.length < 4) return { repeated: false, value: '' };
  const first = cells[0];
  if (first === undefined || !cells.every((c) => c === first)) return { repeated: false, value: '' };
  return { repeated: true, value: first };
}

function isDataRow(line: string): boolean {
  return (
    line.startsWith('|') &&
    line.endsWith('|') &&
    !SEPARATOR_RE.test(line) &&
    !isRepeatedCellRow(line).repeated &&
    !ANGD_RE.test(line)
  );
}

/** Repeated-cell rows merged into one data row at most; further ones are dropped (a weapon has one alt-fire row). */
const MAX_MERGES_PER_DATA_ROW = 32;

/** Increment when normalization logic changes. server.ts startup scans
 *  expansion JSONs and re-extracts any with normalization_version < this value. */
export const NORMALIZATION_VERSION = 2;

/**
 * #358: bumped when an extractor change needs existing files re-extracted for the categories their data shows are
 * affected (startup Phase C, `upgradeCategories`). Written by a full run, or by a targeted run that covers every category
 * the file still needs; any other run keeps the file's old value. Never written into checkpoints.
 */
export const UPGRADE_VERSION = 44;  // 44: #505 what Combat Awareness costs; 43: #504 the DVs of Charismatic Impact; 42: #502 Role Ability tables; 41: #592 the Family Motorpool and the vehicle upgrades; 40: #591 what ramming does; 39: #588 what repairing a vehicle takes; 38: #587 the smallest number of rooms of a craft; 37: #608 what gear adds to Skills; 36: #607 prices of weapon quality; 35: #604 the Clip Chart; 34: #598 the rules of exotic weapons; 33: #597 bullets by calibre; 32: #637 encounter tables; 31: #634 stat blocks; 30: #542 Trauma Team rows; 2: #379 Bodyweight Suit set armor; 3: #362 Core fashion styles; 4: #311 cyberarm Cyberdeck; 5: #419 lifepath role tables; 6: #468 situational modifiers; 7: #475 weapon fields; 8: #476 fashion descriptors, vehicle stats, Demon stats; 9: #484 role templates; 10: #485 role skill lists; 11: #486 role starting kits; 12: #573 NET Architecture tables; 13: #582 Defenses; 14: #585 NET Architecture prices; 15: #495 Item Repair; 16: #499 skill descriptions; 17: #547 the second Skill Chip price; 18: #549 the full cyberware texts; 19: #556 medical procedures; 20: #519 range table; 21: #527 Special Moves; 22: #773 what an exotic weapon's damage does; 23: #616 Lifestyles and housing; 24: #617 an Exec's corporate homes; 25: #619 what a Fixer can source; 26: #620 the Night Market generator; 27: #622 job pay and hustle tables; 29: #537 hazards

/** #484, #485: a STAT table and a skill list per role in the Core Rulebook. */
const CORE_ROLE_TEMPLATE_COUNT = CYBERPUNK_ROLES.length * ROLE_TEMPLATE_KINDS.length;
/** #582: the drones, fixed weapons and traps of the Core Rulebook (PDF p.214-217). */
const CORE_DEFENSE_COUNT = 18;
/** #585: three bands of floor counts, four DVs of a Password, File or Control Node, four of a Defense (PDF p.218-219). */
const CORE_NET_PRICE_COUNT = 11;
/** #573: the difficulty, Lobby and Body rows of the Core Rulebook, its Defenses and its prices. */
const CORE_NET_ROW_COUNT = NET_RATINGS.length * (1 + NET_BODY_ROLL.max - NET_BODY_ROLL.min + 1) + NET_LOBBY_ROLLS + CORE_DEFENSE_COUNT + CORE_NET_PRICE_COUNT;

// Section-heading keywords per category for chunk pre-filtering (issue #86).
// A chunk is included if ANY signal fires. Zero-evidence chunks (no tables, no cost signal)
// are excluded by default — they are pure rules/lore prose with no extractable game data.
// Cross-ref: parseTableItems DISCRIMINATORS at line ~1500 (same categories, different purpose).
const CATEGORY_SECTION_KEYWORDS: Record<ValidCategory, string[]> = {
  weapons:  ['weapon', 'firearm', 'melee', 'ranged', 'exotic', 'ammo', 'ammunition'],
  armor:    ['armor', 'armour', 'protective'],
  cyberware:['cyberware', 'cyber', 'implant', 'neuralware', 'bodyware', 'fashionware',
             'cyberoptics', 'cyberaudio', 'cyberleg', 'cyberarm'],
  gear:     ['gear', 'equipment', 'tool', 'survival', 'drug', 'medical', 'tech'],
  fashion:  ['fashion', 'clothing', 'style', 'wardrobe', 'dress', 'apparel',
             'jacket', 'top', 'bottom', 'footwear', 'bodysuit'],
  programs: ['program', 'netrunning', 'ice', 'daemon', 'virus', 'anti-program', 'interface'],
  vehicles: ['vehicle', 'ground', 'aircraft', 'boat', 'av', 'transport', 'bike'],
  // skills / critical-injuries are evidence categories: filterChunksForCategory uses hasEvidence + Signal 1,
  // never these keywords (kept for the Record type).
  skills:   ['skill'],
  'critical-injuries': ['critical injur'],
  ammunition: ['ammunition', 'ammo'],
  'weapon-attachments': ['attachment', 'scope', 'eligible'],
  lifepath: ['lifepath'], // evidence category: chunks are filtered by chunkHasEvidence, never these keywords
  'situational-modifiers': ['modifier'], // evidence category (#468): chunkHasEvidence, never these keywords
  'role-templates': ['roll'], // evidence category (#484), never sent to the LLM
  'net-architecture': ['architecture'], // evidence category (#573), never sent to the LLM
  'item-repair': ['repair'], // evidence category (#495), never sent to the LLM
  'medical-services': ['therapy'], // evidence category (#556), never sent to the LLM
  'range-table': ['range'], // evidence category (#519), never sent to the LLM
  'special-moves': ['martial'], // evidence category (#527), never sent to the LLM
  encounters: ['encounters'], // evidence category (#637), never sent to the LLM
  'role-abilities': ['role ability'], // evidence category (#502), never sent to the LLM
  'npc-stat-blocks': ['mooks'], // evidence category (#634), never sent to the LLM
  hazards: ['electrocution'], // evidence category (#537), never sent to the LLM
  economy: ['lifestyle'], // evidence category (#616), never sent to the LLM
};

/**
 * Multi-pass normalization of Docling PDF-to-markdown output.
 * Removes known OCR/PDF-conversion artifacts before LLM extraction.
 *
 * Pass order (ordering is significant — see ordering dependency comment below):
 *   0. Section boundary stripping (T2.9 ToC, T2.10 Index, T2.11 CharSheet)
 *   1. Remove <!-- image --> placeholders
 *   2. Remove page boundary debris blocks (fixed-signature detection)
 *   3. Remove standalone T2AT, ag, CJK character debris
 *   4. Global string replacements: &amp;→&, \uF6DC→1, name spacing fixes
 *  4a. Heading normalization: drop-cap repair (T2.2 Patterns A/B, Sub-B) + trailing noise
 *  4b. Line debris: ## DATA blocks (T2.6), bare page refs (T2.7), standalone punctuation (T2.8)
 *  4c. Single-char / short debris (T2.3) — MUST follow 4a (Sub-B needs orphaned capital)
 *  4d. Page-to-table buffer (T2.13)
 * 2.5. Duplicate header de-dup (T2.1) — applied after Pass 2
 *   5. Table reconstruction: merge alt-fire/icon repeated-cell rows; T2.4 fashion rows; T2.5 merged-row warnings
 *
 * ORDERING DEPENDENCY: Pass 4a (heading repair / Sub-B) MUST run before Pass 4c
 * (T2.3 single-char removal). Sub-B prepends an orphaned capital letter back onto
 * a heading; if T2.3 runs first it strips that capital and Sub-B can't recover it.
 *
 * SEC (CWE-407, CWE-1333): the text comes from a third-party file and has no line or table limit (only the whole-file
 * cap), and this runs on the main thread, so every pass must stay linear in the text: a quantified run is anchored on its
 * left or bounded, a table row takes a bounded number of merges, and the last data row is tracked, never searched for.
 * Pinned by GameDataExtractor.normalizeCost.test.ts.
 */
export function normalizeDoclingMarkdown(markdown: string): { markdown: string; warnings: NormalizationWarning[] } {
  const warnings: NormalizationWarning[] = [];

  // ── Pass 0: section boundary stripping ────────────────────────────────────
  // Removes non-game-data sections that inflate document size and confuse LLM extraction.
  // Must run first — no point normalizing content we'll discard.
  //
  // T2.9: Table of Contents — anchor: trimmed line === '## contents'
  //   Strip from anchor through the next ## heading that is NOT a sub-heading.
  //
  // T2.10: Index — anchor: trimmed line === '## index'
  //   Strip from anchor through EOF (index is always at the end).
  //
  // T2.11: Character Sheet OCR cluster — mixed-caps form-label lines (≥3 within 10-line window)
  //   Signals: /^[A-Z][a-zA-Z]*[A-Z][a-zA-Z]*$/ (e.g. GeaR, alIases, WounDeD)
  //   Guard: skip table rows (line.startsWith('|')) to avoid false-positives on
  //          camelCase cyberware names like CyberArm, CyberLeg, CyberEye (B2 fix).
  //   Strip from cluster start through the next ## heading or EOF.
  {
    const raw = markdown.split('\n');
    const kept: string[] = [];
    // SEC: the second capital is the first one after the lowercase run, so a run of capitals has one split (CWE-1333).
    const CHARSHEET_RE = /^[A-Z][a-z]*[A-Z][a-zA-Z]*$/;
    const CHARSHEET_WINDOW = 10;
    const CHARSHEET_THRESHOLD = 3;

    let i = 0;
    while (i < raw.length) {
      const trimmed = raw[i].trim().toLowerCase();

      // T2.9 — ToC anchor
      if (trimmed === '## contents') {
        i++;
        while (i < raw.length) {
          const t = raw[i].trim();
          if (t.startsWith('##') && !t.startsWith('### ')) break; // next section heading
          i++;
        }
        continue; // resume at the next ## heading (kept below)
      }

      // T2.10 — Index anchor
      if (trimmed === '## index') {
        break; // strip to EOF
      }

      // T2.11 — CharSheet cluster (look-ahead scan within CHARSHEET_WINDOW)
      // Only trigger when the CURRENT line is a CharSheet-signal line (not a heading or table).
      // This prevents false detection at game-data headings that merely precede a CharSheet section.
      if (!raw[i].trim().startsWith('#') && !raw[i].trim().startsWith('|') && CHARSHEET_RE.test(raw[i].trim())) {
        let clusterCount = 0;
        const windowEnd = Math.min(i + CHARSHEET_WINDOW, raw.length);
        for (let j = i; j < windowEnd; j++) {
          const ln = raw[j].trim();
          if (!ln.startsWith('|') && CHARSHEET_RE.test(ln)) clusterCount++;
        }
        if (clusterCount >= CHARSHEET_THRESHOLD) {
          // Strip from here through next ## heading or EOF
          i++;
          while (i < raw.length) {
            if (raw[i].trim().startsWith('##')) break;
            i++;
          }
          continue;
        }
      }

      kept.push(raw[i]);
      i++;
    }

    // Pass 2.5: duplicate header de-dup (T2.1) — applied immediately after boundary stripping.
    // Keep first occurrence of each all-caps ## heading (e.g. ## THE NEW STREET ECONOMY).
    // SEC: Regex is anchored and bounded — no ReDoS risk.
    const seenHeadings = new Set<string>();
    const deduped: string[] = [];
    const CAPS_HEADING_RE = /^## [A-Z ]{10,}$/;
    for (const line of kept) {
      if (CAPS_HEADING_RE.test(line.trim())) {
        if (seenHeadings.has(line.trim())) continue; // drop duplicate
        seenHeadings.add(line.trim());
      }
      deduped.push(line);
    }

    markdown = deduped.join('\n');
  }

  // ── Pass 1: remove image placeholders ─────────────────────────────────────
  // Replace with empty string to preserve surrounding blank lines (line count stays constant).
  let lines = markdown.split('\n').map((line) => (line === '<!-- image -->' ? '' : line));

  // ── Pass 2: remove page boundary debris blocks ────────────────────────────
  // Fixed-signature detection — NOT a probabilistic heuristic.
  // Entry: line is exactly a known primary anchor (trimmed match).
  // Exit: table row, heading, or prose sentence (>=20 chars, not digit-starting).
  // The exit line itself is kept; only anchor + interior debris are dropped.
  {
    const cleaned: string[] = [];
    let inDebris = false;
    for (const line of lines) {
      if (!inDebris) {
        if (PRIMARY_ANCHORS.some((anchor) => line.trim() === anchor)) {
          inDebris = true;
          continue; // drop anchor line
        }
        cleaned.push(line);
      } else {
        if (
          line.startsWith('|') ||
          line.startsWith('#') ||
          (line.length >= 20 && !/^\d/.test(line))
        ) {
          inDebris = false;
          cleaned.push(line); // keep exit line
        }
        // else: still in debris, drop line
      }
    }
    lines = cleaned;
  }

  // ── Pass 3: remove standalone debris lines ────────────────────────────────
  // T1.8: T2AT, ag page header sequences
  // T1.9: standalone CJK characters (1–4 chars), 电## artifact
  // SEC: CJK_RE is anchored with bounded quantifier {1,4} — no ReDoS risk.
  const CJK_RE = /^[\u4E00-\u9FFF\u3000-\u303F]{1,4}$/;
  lines = lines.filter(
    (line) =>
      line !== 'T2AT' &&
      line !== 'ag' &&
      line !== '电##' &&
      line.trim() !== '## Page {page_no}' &&
      !CJK_RE.test(line),
  );

  // ── Pass 4: global string replacements ────────────────────────────────────
  let text = lines.join('\n');

  // T1.5: HTML entity ampersand (~80 occurrences in prose and table cells)
  // SEC: &amp; → & is safe; output feeds LLM plain text and Ajv-validated JSON — no HTML render path.
  text = text.replace(/&amp;/g, '&');

  // T1.3: custom font glyph encoding '1' (2 occurrences in SMG "Hands Required" column)
  text = text.replace(/\uF6DC/g, '1');

  // T1.4: name spacing — targeted replacements for known malformed strings.
  // SEC: All regexes are anchored or literal; no backreferences inside quantified groups.
  text = text
    .replace(/HeavySMG/g, 'Heavy SMG')
    .replace(/Bows& Crossbows/g, 'Bows & Crossbows')
    .replace(/Inflatable Bed& Sleep-bag/g, 'Inflatable Bed & Sleep-bag')
    .replace(/Tent& Camping Equipment/g, 'Tent & Camping Equipment')
    .replace(/Radio Scanner\/ Music Player/g, 'Radio Scanner / Music Player')
    .replace(/Scrambler\/ Descrambler/g, 'Scrambler / Descrambler')
    .replace(/(\deb)\(/g, '$1 ('); // one digit is enough: a leading \d+ restarts at every digit of a run

  lines = text.split('\n');

  // ── Pass 4a: heading normalization (T2.2 drop-cap repair + trailing noise) ─
  // ORDERING DEPENDENCY: Must run before Pass 4c (T2.3 single-char removal).
  // Sub-B scans ahead for an orphaned capital letter and prepends it to the heading.
  // If T2.3 ran first it would strip that capital and Sub-B could not recover it.
  //
  // Pattern A: split-cap all-caps heading — ## V EHICLE COMBAT → ## VEHICLE COMBAT
  //   Guard: continuation must start with ≥2 uppercase chars (not ## A Rockerboy).
  //   SEC: Regex is anchored, no nested quantifiers — no ReDoS risk.
  //
  // Pattern B: split-cap title-case heading — ## W eapons → ## Weapons
  //   Also handles ## he Three Methods + orphaned T on next line (Sub-B stateful).
  //
  // Trailing noise: spaced chars on ## lines only — ## Weapons w e a p o n s → ## Weapons
  {
    // SEC: exactly two capitals, then `.*`: with `{2,}` a line holding \r or U+2028 rescanned its capitals (CWE-1333).
    const DROP_CAP_A = /^(## )([A-Z]) ([A-Z]{2}.*)$/;       // ## V EHICLE COMBAT
    const DROP_CAP_B = /^(## )([A-Z]) ([a-z].*)$/;           // ## W eapons
    const HEADING_LOWER_START = /^(## )([a-z].*)$/;           // ## he Three Methods (Sub-B target)
    // SEC: matches only from the start of a spaced run; without the lookbehind every space of the run restarts it.
    const TRAILING_SPACED = /(?<! [a-z]) ([a-z] ){2,}[a-z]?\s*$/;       // trailing "w e a p o n s"

    const fixed: string[] = [];
    for (let idx = 0; idx < lines.length; idx++) {
      let line = lines[idx];

      // Pattern A
      const mA = DROP_CAP_A.exec(line);
      if (mA) {
        line = mA[1] + mA[2] + mA[3];
      } else {
        // Pattern B (and Sub-B)
        const mB = DROP_CAP_B.exec(line);
        if (mB) {
          line = mB[1] + mB[2] + mB[3];
        } else {
          // Sub-B stateful: heading starts with lowercase — look ahead ≤2 lines for any
          // standalone uppercase letter (the orphaned first char). Prepend it to the heading.
          // e.g. "## he Three Methods\n\nT" → "## The Three Methods"
          const mLower = HEADING_LOWER_START.exec(line);
          if (mLower) {
            for (let lookahead = 1; lookahead <= 2 && idx + lookahead < lines.length; lookahead++) {
              const candidate = lines[idx + lookahead].trim();
              if (/^[A-Z]$/.test(candidate)) {
                line = mLower[1] + candidate + mLower[2]; // prepend orphaned capital
                lines[idx + lookahead] = ''; // consume the orphaned capital
                break;
              } else if (candidate !== '') {
                break; // non-empty non-matching line — stop looking
              }
            }
          }
        }
      }

      // Trailing noise: on ## lines only, strip " a b c " suffix
      if (line.startsWith('## ')) {
        line = line.replace(TRAILING_SPACED, '');
      }

      fixed.push(line);
    }
    lines = fixed;
  }

  // ── Pass 4b: line-level debris ────────────────────────────────────────────
  // T2.6: ## DATA blocks — stateful; enter on trimmed line === '## DATA', drop until next blank or ##
  // T2.7: bare page refs — /^Page \d+$/ drop (real markers are ## Page N)
  // T2.8: standalone punctuation — ': ' or '▶'
  {
    const debris4b: string[] = [];
    let inDataBlock = false;
    for (const line of lines) {
      const trimmed = line.trim();

      if (trimmed === '## DATA') {
        inDataBlock = true;
        continue; // drop the ## DATA line itself
      }
      if (inDataBlock) {
        if (trimmed === '' || trimmed.startsWith('#')) {
          inDataBlock = false;
          // Don't skip — fall through to push the exit line
        } else {
          continue; // still in DATA block, drop
        }
      }

      // T2.7: bare page refs (NOT ## Page N markers)
      if (/^Page \d+$/.test(trimmed)) continue;

      // T2.8: standalone punctuation
      if (trimmed === ':' || trimmed === '▶') continue;

      debris4b.push(line);
    }
    lines = debris4b;
  }

  // ── Pass 4c: single-char / short debris (T2.3) ────────────────────────────
  // MUST follow Pass 4a — Sub-B needs orphaned capitals to still be present.
  // Only removes non-table lines to avoid stripping single-letter table cells.
  // SEC: Regexes are anchored with bounded quantifiers — no ReDoS risk.
  {
    const SINGLE_CHAR_RE = /^[a-zA-Z]$/;
    const SHORT_DEBRIS_RE = /^[a-zA-Z0-9\/-]{2,4}$/;
    const cleaned4c: string[] = [];
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (line.startsWith('|')) {
        cleaned4c.push(line);
        continue;
      }
      const trimmed = line.trim();
      if (SINGLE_CHAR_RE.test(trimmed)) continue; // drop standalone letter
      if (SHORT_DEBRIS_RE.test(trimmed)) {
        // Adjacent-context guard: only drop if surrounded by empty/debris lines
        const prevEmpty = idx === 0 || lines[idx - 1].trim() === '' || SINGLE_CHAR_RE.test(lines[idx - 1].trim()) || SHORT_DEBRIS_RE.test(lines[idx - 1].trim());
        const nextEmpty = idx === lines.length - 1 || lines[idx + 1].trim() === '' || SINGLE_CHAR_RE.test(lines[idx + 1].trim()) || SHORT_DEBRIS_RE.test(lines[idx + 1].trim());
        if (prevEmpty || nextEmpty) continue;
      }
      cleaned4c.push(line);
    }
    lines = cleaned4c;
  }

  // ── Pass 4d: page-to-table buffer (T2.13) ────────────────────────────────
  // Insert blank line between ## Page N marker and immediately following table row.
  // Prevents the chunker from treating the page marker as a table header row.
  {
    const PAGE_MARKER_RE = /^## Page \d+$/;
    const buffered: string[] = [];
    for (let idx = 0; idx < lines.length; idx++) {
      buffered.push(lines[idx]);
      if (PAGE_MARKER_RE.test(lines[idx].trim())) {
        const next = lines[idx + 1];
        if (next !== undefined && next.startsWith('|')) {
          buffered.push(''); // insert blank line
        }
      }
    }
    lines = buffered;
  }

  // ── Pass 5: table reconstruction ──────────────────────────────────────────
  // Merges alt-fire / icon repeated-cell rows into the preceding data row as
  // the 9th column. Each ranged weapon occupies exactly 2 rows in the Docling
  // output (data row + alt-fire row); this pass collapses them into one record.
  //
  // Also handles:
  //   T2.4: fashion grouping rows — strip rows with non-empty col[0] and all other cols empty
  //          when context heading contains fashion/style/outfit keywords.
  //   T2.5: merged gear rows — detect two eb amounts in cost cell with no comma between;
  //          emit NormalizationWarning and leave row intact (feeds #146 audit).
  //
  // Orphaned alt-fire rows (no preceding data row — e.g. chunk boundary split)
  // are silently dropped rather than appended to the wrong weapon.
  //
  // SEC: the T2.5 regex starts at one digit (never an unanchored \d+), and its gap ends in a non-space (or is one
  // space), so each whitespace run is entered only at its start (CWE-1333).
  const FASHION_HEADING_RE = /fashion|style|outfit/i;
  const MERGED_COST_RE = /\deb(?:[^\S\n]|[^,\n]{0,199}[^,\s])\s+\d+eb/;
  // Control char sanitizer for NormalizationWarning (S2 fix)
  // Strip all control chars < 0x20 except \n (0x0A) and \t (0x09); also strip \r (0x0D) and DEL (0x7F).
  function sanitizeWarningStr(s: string): string {
    return s.replace(/[\x00-\x08\x0B\x0C\x0D\x0E-\x1F\x7F]/g, '').slice(0, 500);
  }

  const result: string[] = [];
  /** Indices in `result` of the data rows, last one on top, and the merges each has taken. */
  const dataRows: number[] = [];
  const merges = new Map<number, number>();
  let inFashionTable = false;
  let lastFashionHeadingLine = -1;
  const FASHION_HEADING_WINDOW = 50;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];

    // Track fashion table context (T2.4)
    if (line.startsWith('#')) {
      if (FASHION_HEADING_RE.test(line)) {
        inFashionTable = true;
        lastFashionHeadingLine = lineIdx;
      } else {
        inFashionTable = false;
      }
    }
    // Expire fashion context after FASHION_HEADING_WINDOW lines
    if (inFashionTable && lineIdx - lastFashionHeadingLine > FASHION_HEADING_WINDOW) {
      inFashionTable = false;
    }

    // AnGeD rows: drop entirely (T1.2 — OCR page header artifact)
    if (ANGD_RE.test(line)) continue;

    // Table separator rows (|---|---|) are structural markers — preserve them unchanged.
    // Without this guard, isRepeatedCellRow incorrectly treats |---|---|...| as a
    // meaningful repeated-cell row (all cells equal '---') and merges it into the
    // previous header row, destroying the table structure that parseTableItems relies on.
    if (SEPARATOR_RE.test(line.trim())) {
      result.push(line);
      continue;
    }

    const { repeated, value } = isRepeatedCellRow(line);
    if (repeated) {
      if (!value || value === 'None') {
        // Empty or None repeated rows: drop (carry no data worth preserving)
        continue;
      }
      // Meaningful repeated-cell row: strip label prefix and merge into previous data row
      const lastDataIdx = dataRows[dataRows.length - 1];
      const merged = lastDataIdx === undefined ? 0 : merges.get(lastDataIdx) ?? 0;
      if (lastDataIdx !== undefined && merged < MAX_MERGES_PER_DATA_ROW) {
        merges.set(lastDataIdx, merged + 1);
        // A data row always ends with '|'
        result[lastDataIdx] = `${result[lastDataIdx].slice(0, -1).trimEnd()} | ${stripLabelPrefix(value)} |`;
        // A short row can become a repeated-cell row itself; then the next merge goes to the data row before it
        if (!isDataRow(result[lastDataIdx])) dataRows.pop();
      }
      // If no preceding data row found (orphaned row), drop silently
      continue;
    }

    // T2.4: fashion grouping rows — col[0] non-empty, all remaining cols empty
    if (inFashionTable && line.startsWith('|') && line.endsWith('|') && !SEPARATOR_RE.test(line)) {
      const cells = line.slice(1, -1).split('|').map((c) => c.trim());
      if (cells.length >= 2 && cells[0] !== '' && cells.slice(1).every((c) => c === '')) {
        continue; // drop grouping row
      }
    }

    // T2.5: merged gear row detection — two eb amounts in cost cell, no comma between
    if (line.startsWith('|') && line.endsWith('|') && !SEPARATOR_RE.test(line)) {
      const cells = line.slice(1, -1).split('|').map((c) => c.trim());
      const costCell = cells.slice(1).find((c) => MERGED_COST_RE.test(c)) ?? '';
      if (costCell) {
        // Extract candidate item names from the first pipe-delimited cell of rawLine.
        // Heuristic: split on '|', strip whitespace, take the first non-empty cell.
        // Used by the admin Merged Rows tab to correlate warnings to catalog items.
        const rawCells = line.slice(1, -1).split('|').map((c) => c.trim()).filter(Boolean);
        const candidateNames: string[] = rawCells.length > 0 ? [sanitizeWarningStr(rawCells[0])] : [];
        warnings.push({
          type: 'merged_row',
          rawLine: sanitizeWarningStr(line),
          costCell: sanitizeWarningStr(costCell),
          ...(candidateNames.length > 0 ? { candidate_names: candidateNames } : {}),
        });
        // Leave row intact — downstream #146 will handle remediation
      }
    }

    result.push(line);
    if (isDataRow(line)) dataRows.push(result.length - 1);
  }

  return { markdown: result.join('\n'), warnings };
}

// ── Availability enum shared across all gamedata types ───────────────────────
const AVAILABILITY_ENUM = [
  'cheap', 'everyday', 'costly', 'premium', 'expensive',
  'very_expensive', 'luxury', 'super_luxury',
];

// ── Ajv schemas derived from src/shared/types/gamedata.ts interfaces ─────────
// SEC: additionalProperties: false is the primary defense against LLM prompt
// injection — any extra fields hallucinated or injected by crafted PDF content
// are silently dropped rather than written to the expansion JSON catalog.

const between = (key: keyof typeof EXOTIC_LIMITS) => ({ type: 'integer', minimum: EXOTIC_LIMITS[key][0], maximum: EXOTIC_LIMITS[key][1] });
const EXOTIC_NAME_SCHEMA = { type: 'string', pattern: EXOTIC_NAME, maxLength: 60 };
const closedObject = (properties: Record<string, object>, required: readonly string[] = []) => ({ type: 'object', additionalProperties: false, required, properties });
/** #598: the same as the guard `isExoticRules`. */
const EXOTIC_RULES_SCHEMA = closedObject({
  ...Object.fromEntries(EXOTIC_FLAGS.map(k => [k, { const: true }])),
  ...Object.fromEntries(EXOTIC_NUMBERS.map(k => [k, between(k)])),
  battery: closedObject({ shots: between('shots'), hours: between('hours'), cost: between('cost') }, ['shots']),
  loads: closedObject({ type: { enum: [...EXOTIC_AMMO] }, only: { enum: [...LOADS_ONLY] }, named: EXOTIC_NAME_SCHEMA }, ['type', 'only']),
  check: closedObject({ dv: between('dv'), skill: EXOTIC_NAME_SCHEMA, injury: EXOTIC_NAME_SCHEMA, disables: between('disables') }, ['dv', 'skill']),
  lowers_sp: closedObject({ by: between('by'), with: EXOTIC_NAME_SCHEMA }, ['by']),
  shooter: closedObject({ without: { enum: ['ear', 'eye'] }, injury: EXOTIC_NAME_SCHEMA }, ['without', 'injury']),
  built_in: EXOTIC_NAME_SCHEMA,
});

/** Exported for the schema/guard parity test (#475). */
export const WEAPON_SCHEMA = {
  type: 'object',
  required: ['name', 'type', 'cost', 'availability'],
  // #475: damage/rof are required for melee/ranged rows only; an exotic with no printed or inherited value keeps none
  // (#252, never an invented number). CATALOG_VALIDATORS.weapons mirrors this exactly.
  if: { properties: { type: { const: 'exotic' } } },
  then: {},
  else: { required: ['damage', 'rof'] },
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    category: { type: 'string', maxLength: 100 },  // optional: retained when gear item is routed here
    type: { type: 'string', enum: ['melee', 'ranged', 'exotic'] },
    damage: { type: 'string', minLength: 1, maxLength: 50 },
    rof: { type: 'number', minimum: 0 },
    magazine: { type: 'number', minimum: 0 },
    cost: { type: 'number', minimum: 0 },
    // skill and concealable are optional: exotic/improvised/modified weapons in
    // supplements often omit these fields (e.g. Molotov Cocktail, WW1 conversions).
    skill: { type: 'string', maxLength: 100 },
    concealable: { type: 'boolean' },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    quality: { type: 'string', enum: ['poor', 'average', 'excellent'] },
    // #475 (Core PDF p.92-95, p.173, p.342-347): printed table columns, set by code only
    hands: { type: 'integer', enum: [1, 2] },
    melee_class: { type: 'string', enum: [...MELEE_CLASSES] },
    ammo_type: { type: 'string', enum: [...WEAPON_AMMO_TYPES] },
    alt_fire: {
      type: 'object',
      additionalProperties: false,
      minProperties: 1,
      properties: {
        autofire: { type: 'integer', minimum: 2, maximum: 10 },
        suppressive_fire: { const: true },
        shotgun_shell: { const: true },
        explosive: { const: true },
      },
    },
    counterpart: { type: 'string', minLength: 1, maxLength: 200 },
    // #773 (Core PDF p.348-350): exotics only, read from the weapon's own text by code
    burns: { type: 'integer', minimum: 1, maximum: FIRE_MAX },
    no_critical_injury: { const: true },
    exotic_rules: EXOTIC_RULES_SCHEMA, // #598, same
    notes: { type: 'string', maxLength: 1000 },
    description: { type: 'string', maxLength: 2000 },
    flavorText: { type: 'string', maxLength: 2000 },
  },
  additionalProperties: false,
};

const ARMOR_SCHEMA = {
  type: 'object',
  // SEC: sp removed from required — shields (CPR p.195) use hp instead of sp.
  // Either sp or hp must be present; both are optional at schema level because
  // AJV doesn't support "one of X/Y required" without oneOf which increases error noise.
  // EXPANSION_VALIDATORS.armor enforces (sp || hp) at load time.
  required: ['name', 'penalty', 'covers', 'cost', 'availability'],
  // An item is either standard armor (sp) or a shield (hp), never both (#266).
  not: { required: ['sp', 'hp'] },
  properties: {
    name: { type: 'string', maxLength: 200 },
    category: { type: 'string', maxLength: 100 },  // optional: retained when gear item is routed here
    sp: { type: 'number', minimum: 0, maximum: 50 },   // Stopping Power (standard armor)
    hp: { type: 'integer', minimum: 0, maximum: MAX_SHIELD_HP },  // Hit Points (shields only); the isShield bound
    penalty: { type: 'number', minimum: -10, maximum: 0 },
    // minItems 1: the catalog guard (isArmor) rejects covers: [], so the extractor must not write it (#266).
    covers: { type: 'array', items: { type: 'string', enum: ['head', 'body'] }, minItems: 1, maxItems: 2 },
    is_set: { type: 'boolean' },  // #379: set only by deriveFields (Bodyweight Suits)
    cost: { type: 'number', minimum: 0 },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    notes: { type: 'string', maxLength: 1000 },
    description: { type: 'string', maxLength: 2000 },
    flavorText: { type: 'string', maxLength: 2000 },
  },
  additionalProperties: false,
};

const CYBERWARE_SCHEMA = {
  type: 'object',
  required: ['name', 'type', 'humanity_loss', 'cost', 'description', 'install'],
  properties: {
    name: { type: 'string', maxLength: 200 },
    category: { type: 'string', maxLength: 100 },  // optional: retained when gear item is routed here
    type: {
      type: 'string',
      enum: ['neuralware', 'cyberoptics', 'cyberaudio', 'internal', 'external', 'fashionware', 'borgware', 'cyberlimbs'],
    },
    humanity_loss: { type: 'string', maxLength: 50 },
    cost: { type: 'number', minimum: 0 },
    description: { type: 'string', maxLength: 2000 },
    install: { type: 'string', enum: ['mall', 'clinic', 'hospital'] },
    foundational: { type: 'boolean' },
    slots_provided: { type: 'number', minimum: 0 },
    requires: { type: 'string', maxLength: 200 },
    slot_cost: { type: 'number', minimum: 0 },
    paired: { type: 'boolean' },
    meat_limb: { type: 'boolean' },
    cross_slots: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 10 },
    max_per_character: { type: 'number', minimum: 0 },
    limb_type: { type: 'string', enum: ['arm', 'leg', 'both', 'covering'] },
    chipware: { type: 'boolean' },
    chipware_socket: { type: 'boolean' },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    notes: { type: 'string', maxLength: 1000 },
  },
  additionalProperties: false,
};

// #261: PER/SPD/ATK/DEF 0-20, REZ 0-100 (non-ICE REZ is 0 or 7; Black ICE 1-100 via PROGRAMS_SCHEMA): the iceStats.ts ranges.
const PROGRAM_STAT = { type: 'integer', minimum: 0, maximum: 20 };
const PROGRAM_STATS_SCHEMA = {
  type: 'object',
  required: ['atk', 'def', 'rez'],
  properties: {
    per: PROGRAM_STAT,
    spd: PROGRAM_STAT,
    atk: PROGRAM_STAT,
    def: PROGRAM_STAT,
    rez: { type: 'integer', minimum: 0, maximum: 100 },
  },
  additionalProperties: false,
};

const GEAR_SCHEMA = {
  type: 'object',
  required: ['name', 'category', 'cost', 'availability'],
  properties: {
    name: { type: 'string', maxLength: 200 },
    category: { type: 'string', maxLength: 100 },
    cost: { type: 'number', minimum: 0 },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    description: { type: 'string', maxLength: 2000 },
    special_requirements: { type: 'string', maxLength: 1000 },
    skill_bonus: {
      type: 'object',
      required: ['skills', 'bonus'],
      properties: {
        skills: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 50 },
        bonus: { type: 'number' },
        notes: { type: 'string', maxLength: 500 },
      },
      additionalProperties: false,
    },
    quality: { type: 'string', enum: ['poor', 'standard', 'excellent'] },
    notes: { type: 'string', maxLength: 1000 },
    // Cross-category optional fields — retained when gear items are routed to other buckets.
    // Armor
    sp:      { type: 'number', minimum: 0 },
    hp:      { type: 'integer', minimum: 0, maximum: MAX_SHIELD_HP },  // shields only (#282); same bound as ARMOR_SCHEMA.hp
    penalty: { type: 'number', minimum: -10, maximum: 0 },
    covers:  { type: 'array', items: { type: 'string', enum: ['head', 'body'] }, maxItems: 2 },
    // Weapons
    damage:      { type: 'string', maxLength: 50 },
    rof:         { type: 'number', minimum: 0 },
    magazine:    { type: 'number', minimum: 0 },
    skill:       { type: 'string', maxLength: 100 },
    concealable: { type: 'boolean' },
    type:        { type: 'string', maxLength: 100 },  // weapon/cyberware/program sub-type as applicable
    // Programs (#261): kept so a routed combat program passes the programs schema
    stats:       PROGRAM_STATS_SCHEMA,
    // Cyberware
    humanity_loss: { type: 'string', maxLength: 50 },
    install:       { type: 'string', enum: ['mall', 'clinic', 'hospital'] },
    // Fashion
    style:             { type: 'string', maxLength: 100 },
    style_descriptors: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 20 },
    // Programs
    slot_cost: { type: 'number', minimum: 0 },
    effect:    { type: 'string', maxLength: 2000 },
    // Vehicles
    seats: { type: 'number', minimum: 0 },
  },
  additionalProperties: false,
};

const FASHION_SCHEMA = {
  type: 'object',
  required: ['name', 'category', 'style', 'cost', 'availability'],
  properties: {
    name: { type: 'string', maxLength: 200 },
    category: { type: 'string', maxLength: 100 },
    style: { type: 'string', maxLength: 100 },
    cost: { type: 'number', minimum: 0 },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    style_descriptors: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 20 },
    description: { type: 'string', maxLength: 2000 },
  },
  additionalProperties: false,
};

// #261: as strict as the shared isProgram guard (catalogGuards.ts): `type` is required and combat programs need
// `stats` + `slot_cost` (slot_cost is derived in extractorRules.deriveFields before validation).
// Slot counts 0-20 and name <= 100 chars: the netrun state schema caps (world-state.ts programs[].slots, .name),
// which catalog rows reach through deriveActivePrograms. Same bounds as isProgram (catalogGuards.ts).
const PROGRAM_SLOTS = { type: 'integer', minimum: 0, maximum: 20 };
const limit = (l: { min: number; max: number }) => ({ type: 'integer', minimum: l.min, maximum: l.max });
/** #476 (Core PDF p.373): the Demon stat block, all four or none; invented caps shared with isProgram (parity). */
const DEMON_STATS_SCHEMA = {
  type: 'object',
  required: ['rez', 'interface', 'net_actions', 'combat_number'],
  properties: {
    rez: limit(DEMON_STAT_LIMITS.rez),
    interface: limit(DEMON_STAT_LIMITS.interface),
    net_actions: limit(DEMON_STAT_LIMITS.net_actions),
    combat_number: limit(DEMON_STAT_LIMITS.combat_number),
  },
  additionalProperties: false,
};
export const PROGRAMS_SCHEMA = {
  type: 'object',
  required: ['name', 'type', 'cost', 'availability'],
  properties: {
    name: { type: 'string', maxLength: PROGRAM_TABLE_NAME_MAX },
    category: { type: 'string', maxLength: 100 },  // optional: retained when gear item is routed here
    type: { type: 'string', enum: [...PROGRAM_TYPES], maxLength: 100 },
    class: { type: 'string', maxLength: 100 },
    cost: { type: 'number', minimum: 0 },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    slot_cost: PROGRAM_SLOTS,
    slots: PROGRAM_SLOTS,
    stats: PROGRAM_STATS_SCHEMA,
    effect: { type: 'string', maxLength: 2000 },
    description: { type: 'string', maxLength: 2000 },
    icon: { type: 'string', maxLength: 1000 },
    notes: { type: 'string', maxLength: 1000 },
    demon_stats: DEMON_STATS_SCHEMA,  // #476: printed table only (stripLlmTableFacts), Demon rows only
  },
  additionalProperties: false,
  allOf: [
    // #476 R-A7: demon_stats only on a Demon row (isProgram parity).
    { if: { type: 'object', required: ['demon_stats'] }, then: { type: 'object', properties: { type: { const: 'demon' } } } },
    {
      if: { type: 'object', required: ['type'], properties: { type: { enum: [...COMBAT_PROGRAM_TYPES] } } },
      then: { type: 'object', required: ['stats', 'slot_cost'] },
    },
    {
      if: { type: 'object', required: ['type'], properties: { type: { const: 'black_ice' } } },
      then: {
        type: 'object',
        required: ['stats'],
        properties: {
          stats: { type: 'object', required: ['per', 'spd'], properties: { rez: { type: 'integer', minimum: 1 } } },
        },
      },
    },
  ],
};

export const VEHICLES_SCHEMA = {
  type: 'object',
  required: ['name', 'cost', 'availability'],
  properties: {
    name: { type: 'string', maxLength: 200 },
    category: { type: 'string', maxLength: 100 },  // e.g., 'Ground Vehicle', 'AV', 'Motorcycle'
    cost: { type: 'number', minimum: 0 },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    seats: { type: 'number', minimum: 0 },
    description: { type: 'string', maxLength: 2000 },
    notes: { type: 'string', maxLength: 1000 },
    // #476 (Core PDF p.191-192): printed table numbers only (stripLlmTableFacts); invented caps, isVehicle parity.
    sdp: limit(VEHICLE_LIMITS.sdp),
    combat_move: limit(VEHICLE_LIMITS.combat_move),
    narrative_mph: limit(VEHICLE_LIMITS.narrative_mph),
    narrative_kph: limit(VEHICLE_LIMITS.narrative_kph),
    per_room: { const: true },
    min_rooms: limit(VEHICLE_LIMITS.rooms),
  },
  additionalProperties: false,
};

// #259 schemas. `required` arrays are never looser than CATALOG_VALIDATORS (catalogGuards.ts); enums are
// the guards' own exported arrays. cost_unit, cost_multiplier and death_save_penalty are derived in code
// (extractorRules.deriveFields) before validation, never requested from the LLM.
const SKILL_SCHEMA = {
  type: 'object',
  required: ['name', 'stat', 'category', 'description'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    stat: { type: 'string', enum: [...CHARACTER_STATS] },
    category: { type: 'string', enum: [...SKILL_CATEGORIES] },
    description: { type: 'string', minLength: 1, maxLength: SKILL_TEXT_MAX_CHARS },
    cost_multiplier: { type: 'integer', enum: [1, 2] },
  },
  additionalProperties: false,
};

const CRITICAL_INJURY_SCHEMA = {
  type: 'object',
  required: ['name', 'location', 'roll', 'effect', 'quick_fix', 'treatment', 'death_save_penalty'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    location: { type: 'string', enum: ['body', 'head'] },
    roll: { type: 'integer', minimum: 2, maximum: 12 },
    effect: { type: 'string', minLength: 1, maxLength: 2000 },
    quick_fix: { type: 'string', minLength: 1, maxLength: 500 },
    treatment: { type: 'string', minLength: 1, maxLength: 500 },
    death_save_penalty: { type: 'integer', minimum: 0, maximum: 10 },
  },
  additionalProperties: false,
};

const AMMUNITION_SCHEMA = {
  type: 'object',
  required: ['name', 'cost', 'cost_unit', 'availability', 'compatible_ammo_types', 'effect'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    cost: { type: 'number', minimum: 0 },
    cost_unit: { type: 'string', enum: [...AMMO_COST_UNITS] },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    compatible_ammo_types: { type: 'array', items: { type: 'string', enum: [...AMMO_TYPES] }, maxItems: 6 },
    effect: { type: 'string', minLength: 1, maxLength: 2000 },
    requirements: { type: 'string', maxLength: 1000 },
    restrictions: { type: 'string', maxLength: 1000 },
    description: { type: 'string', maxLength: 2000 },
  },
  additionalProperties: false,
};

const WEAPON_ATTACHMENT_SCHEMA = {
  type: 'object',
  required: ['name', 'cost', 'availability', 'slot_cost', 'eligible_weapons', 'prevents_concealment', 'effect'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    cost: { type: 'number', minimum: 0 },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    slot_cost: { type: 'number', minimum: 0 },
    eligible_weapons: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, maxItems: 50 },
    prevents_concealment: { type: 'boolean' },
    effect: { type: 'string', minLength: 1, maxLength: 2000 },
    special_requirements: { type: 'string', maxLength: 1000 },
    restrictions: { type: 'string', maxLength: 1000 },
    does_not_stack_with: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 50 },
    // #604: code only (withClipSizes), never the LLM
    clip_sizes: {
      type: 'array', minItems: 1, maxItems: CLIP_SIZE_LIMITS.entries,
      items: {
        type: 'object', required: ['weapon', 'size'], additionalProperties: false,
        properties: { weapon: { type: 'string', minLength: 1, maxLength: CLIP_SIZE_LIMITS.name }, size: { type: 'integer', minimum: 1, maximum: CLIP_SIZE_LIMITS.size } },
      },
    },
    description: { type: 'string', maxLength: 2000 },
  },
  additionalProperties: false,
};

// #260: Ajv cannot express roll_min <= roll_max <= die; validateItems/validateItem add CATALOG_VALIDATORS.lifepath.
const LIFEPATH_SCHEMA = {
  type: 'object',
  required: ['table', 'table_label', 'die', 'roll_min', 'roll_max', 'result'],
  properties: {
    table: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,63}$', not: { enum: [...KEY_DENY] } },
    table_label: { type: 'string', minLength: 1, maxLength: 120 },
    role: { type: 'string', enum: [...CYBERPUNK_ROLES] },
    die: { type: 'integer', enum: [6, 10] },
    roll_min: { type: 'integer', minimum: 1, maximum: 10 },
    roll_max: { type: 'integer', minimum: 1, maximum: 10 },
    result: { type: 'string', minLength: 1, maxLength: 500 },
    detail: { type: 'string', maxLength: 500 },
  },
  additionalProperties: false,
};

// #468: situational roll-modifier rows (Core Rulebook PDF p.131). Same bounds as CATALOG_VALIDATORS
// ['situational-modifiers'], which passesSchema also runs (non-blank name after stripInvisible).
const SITUATIONAL_MODIFIER_SCHEMA = {
  type: 'object',
  required: ['name', 'value'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200, not: { enum: [...KEY_DENY] } },
    value: { type: 'integer', minimum: -10, maximum: 10 },
    description: { type: 'string', maxLength: 2000 },
  },
  additionalProperties: false,
};

// #484-#486: role templates (Core Rulebook PDF p.74-78, p.87-90, p.99, p.104, p.118). Same bounds as CATALOG_VALIDATORS['role-templates'], which
// `passesSchema` also runs (one kind's fields only, no skill twice).
const ROLE_TEMPLATE_SCHEMA = {
  type: 'object',
  required: ['name', 'role', 'kind'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    role: { type: 'string', enum: [...CYBERPUNK_ROLES] },
    kind: { type: 'string', enum: [...ROLE_TEMPLATE_KINDS] },
    rows: {
      type: 'array', minItems: ROLE_STAT_ROLLS, maxItems: ROLE_STAT_ROLLS,
      items: {
        type: 'object',
        required: [...CHARACTER_STATS],
        properties: Object.fromEntries(CHARACTER_STATS.map(s => [s, { type: 'integer', minimum: ROLE_TEMPLATE_STAT.min, maximum: ROLE_TEMPLATE_STAT.max }])),
        additionalProperties: false,
      },
    },
    skills: {
      type: 'array', minItems: ROLE_SKILL_COUNT, maxItems: ROLE_SKILL_COUNT,
      items: {
        type: 'object',
        required: ['name', 'level'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: ROLE_TEMPLATE_SKILL.nameMax },
          level: { type: 'integer', minimum: ROLE_TEMPLATE_SKILL.min, maximum: ROLE_TEMPLATE_SKILL.max },
        },
        additionalProperties: false,
      },
    },
    text: { type: 'string', minLength: 1, maxLength: ROLE_TEMPLATE_KIT.textMax },
    humanity_loss: { type: 'integer', minimum: 0, maximum: ROLE_TEMPLATE_KIT.lossMax },
  },
  additionalProperties: false,
};

// #495: Item Repair (Core Rulebook PDF p.141). Same bounds as CATALOG_VALIDATORS['item-repair'].
const ITEM_REPAIR_SCHEMA = {
  type: 'object',
  required: ['name', 'dv', 'hours'],
  oneOf: [{ required: ['category'] }, { required: ['damage'], not: { required: ['per_eb'] } }], // #588: an item or a vehicle
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    category: { type: 'string', enum: [...PRICE_CATEGORIES] },
    damage: { type: 'string', enum: [...VEHICLE_DAMAGE] },
    dv: { type: 'integer', minimum: 1, maximum: ITEM_REPAIR_LIMITS.dvMax },
    hours: { type: 'integer', minimum: 1, maximum: ITEM_REPAIR_LIMITS.hoursMax },
    per_eb: { type: 'integer', minimum: 1, maximum: ITEM_REPAIR_LIMITS.perEbMax },
  },
  additionalProperties: false,
};

// #556: medical procedures (Core Rulebook PDF p.227-232). Same bounds as CATALOG_VALIDATORS['medical-services'], which
// `passesSchema` also runs (one kind's fields only).
const MEDICAL_SERVICE_SCHEMA = {
  type: 'object',
  required: ['name', 'kind'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    kind: { type: 'string', enum: [...MEDICAL_SERVICE_KINDS] },
    therapy: { type: 'string', enum: [...THERAPY_KINDS] },
    venue: { type: 'string', enum: [...INSTALL_VENUES] },
    sculpt: { type: 'string', enum: [...SCULPT_TYPES] },
    description: { type: 'string', minLength: 1, maxLength: MEDICAL_LIMITS.textMax },
    cost: { type: 'integer', minimum: 1, maximum: MEDICAL_LIMITS.costMax },
    materials: { type: 'integer', minimum: 1, maximum: MEDICAL_LIMITS.costMax },
    dv: { type: 'integer', minimum: 1, maximum: MEDICAL_LIMITS.dvMax },
    dice: { type: 'string', pattern: '^(?:[1-9]|1[0-9]|20)d6$' },
    humanity_loss: { type: 'string', pattern: '^(?:[1-9]|1[0-9]|20)d6$' },
    // #542
    ...Object.fromEntries(Object.entries(MEDICAL_LIMITS.team).map(([k, maximum]) => [k, { type: 'integer', minimum: k === 'sp' ? 0 : 1, maximum }])),
    medtech: { type: 'boolean', enum: [true] },
    ...Object.fromEntries(['carries', 'skills'].map((k) => [k, { type: 'array', maxItems: MEDICAL_LIMITS.listMax, items: { type: 'string', minLength: 1, maxLength: MEDICAL_LIMITS.wordMax } }])),
    sides: { type: 'integer', minimum: 2, maximum: MEDICAL_LIMITS.sidesMax },
  },
  additionalProperties: false,
};

// #519: DV by range of a weapon type (Core Rulebook PDF p.173-174). Same bounds as CATALOG_VALIDATORS['range-table'], which
// `passesSchema` also runs (the bands join up).
const RANGE_TABLE_SCHEMA = {
  type: 'object',
  required: ['name', 'mode', 'weapon', 'bands'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    mode: { type: 'string', enum: [...RANGE_MODES] },
    weapon: { type: 'string', minLength: 1, maxLength: RANGE_LIMITS.weaponMax },
    bands: {
      type: 'array', minItems: 1, maxItems: RANGE_LIMITS.bandsMax,
      items: {
        type: 'object', required: ['from', 'to', 'dv'], additionalProperties: false,
        properties: {
          from: { type: 'integer', minimum: 0, maximum: RANGE_LIMITS.distanceMax },
          to: { type: 'integer', minimum: 0, maximum: RANGE_LIMITS.distanceMax },
          dv: { type: ['integer', 'null'], minimum: 1, maximum: RANGE_LIMITS.dvMax },
        },
      },
    },
  },
  additionalProperties: false,
};

// #527: Martial Arts Special Moves (Core Rulebook PDF p.179-181). Same bounds as CATALOG_VALIDATORS['special-moves'], which
// `passesSchema` also runs (each move has exactly the fields its rule needs).
const SPECIAL_MOVE_SCHEMA = {
  type: 'object',
  required: ['name', 'move', 'form'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    move: { type: 'string', enum: [...SPECIAL_MOVE_IDS] },
    form: { type: 'string', minLength: 1, maxLength: 60 },
    dv: { type: 'integer', minimum: 1, maximum: SPECIAL_MOVE_LIMITS.dvMax },
    requires: {
      type: 'object', required: ['stat', 'min'], additionalProperties: false,
      properties: { stat: { type: 'string', enum: ['WILL', 'MOVE'] }, min: { type: 'integer', minimum: 1, maximum: SPECIAL_MOVE_LIMITS.statMax } },
    },
    injury: { type: 'string', minLength: 1, maxLength: SPECIAL_MOVE_LIMITS.injuryMax },
    head_injury: { type: 'string', minLength: 1, maxLength: SPECIAL_MOVE_LIMITS.injuryMax },
    ablate: { type: 'integer', minimum: 1, maximum: SPECIAL_MOVE_LIMITS.ablateMax },
    moved: { type: 'integer', minimum: 1, maximum: SPECIAL_MOVE_LIMITS.distanceMax },
    reach: { type: 'integer', minimum: 1, maximum: SPECIAL_MOVE_LIMITS.distanceMax },
  },
  additionalProperties: false,
};

// #537: hazards (Core Rulebook PDF p.181-182). Same bounds as CATALOG_VALIDATORS.hazards, which `passesSchema` also runs (one kind's fields only).
const HAZARD_DISTANCE = { type: 'integer', minimum: 1, maximum: HAZARD_LIMITS.distanceMax };
const HAZARD_DV = { type: 'integer', minimum: 1, maximum: HAZARD_LIMITS.dvMax };
const HAZARD_SCHEMA = {
  type: 'object',
  required: ['name', 'kind'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    kind: { type: 'string', enum: [...HAZARD_KINDS] },
    intensity: { type: 'string', enum: [...HAZARD_INTENSITIES] },
    as: { type: 'string', enum: [...HAZARD_INTENSITIES] },
    zone: { type: 'string', enum: [...RADIATION_ZONES] },
    damage: { type: 'integer', minimum: 1, maximum: HAZARD_LIMITS.damageMax },
    dice: { type: 'string', pattern: HAZARD_DICE_RE.source },
    dv: HAZARD_DV, edge_dv: HAZARD_DV, landing_dv: HAZARD_DV, dodge_dv: HAZARD_DV,
    from: HAZARD_DISTANCE, per: HAZARD_DISTANCE, cyberleg_limit: HAZARD_DISTANCE,
    effect: { type: 'string', minLength: 1, maxLength: HAZARD_LIMITS.textMax },
    injury: { type: 'string', minLength: 1, maxLength: HAZARD_LIMITS.textMax },
  },
  additionalProperties: false,
};

// #634: stock opponents (Core Rulebook PDF p.413-417). Same bounds as CATALOG_VALIDATORS['npc-stat-blocks'], which `passesSchema` also runs.
const blockText = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const blockInt = (minimum: number, maximum: number) => ({ type: 'integer', minimum, maximum });
const NPC_STAT_BLOCK_SCHEMA = {
  type: 'object',
  required: ['name', 'stats', 'skill_bases', 'hp', 'armor', 'weapons'],
  properties: {
    name: blockText(NPC_BLOCK_LIMITS.name),
    tier: { type: 'string', enum: [...NPC_TIERS] },
    stats: { type: 'object', required: [...NPC_BLOCK_STATS], properties: Object.fromEntries(NPC_BLOCK_STATS.map((s) => [s, blockInt(0, NPC_BLOCK_LIMITS.stat)])), additionalProperties: false },
    armor_penalty: blockInt(NPC_BLOCK_LIMITS.penalty, -1),
    skill_bases: {
      type: 'array', minItems: 1, maxItems: NPC_BLOCK_LIMITS.skillBases,
      items: { type: 'object', required: ['name', 'base'], properties: { name: blockText(NPC_BLOCK_LIMITS.skillName), base: blockInt(0, NPC_BLOCK_LIMITS.base) }, additionalProperties: false },
    },
    hp: blockInt(1, NPC_BLOCK_LIMITS.hp),
    armor: {
      type: 'object', required: ['name', 'head', 'body'], additionalProperties: false,
      properties: { name: blockText(NPC_BLOCK_LIMITS.armorName), head: blockInt(0, NPC_BLOCK_LIMITS.sp), body: blockInt(0, NPC_BLOCK_LIMITS.sp) },
    },
    weapons: {
      type: 'array', minItems: 1, maxItems: NPC_BLOCK_LIMITS.weapons,
      items: { type: 'object', required: ['name', 'damage'], properties: { name: blockText(NPC_BLOCK_LIMITS.weaponName), damage: { type: 'string', pattern: NPC_BLOCK_DICE_RE.source } }, additionalProperties: false },
    },
    shield_hp: blockInt(1, NPC_BLOCK_LIMITS.shield),
    gear: blockText(NPC_BLOCK_LIMITS.gear),
    programs: { type: 'array', minItems: 1, maxItems: NPC_BLOCK_LIMITS.programs, items: blockText(NPC_BLOCK_LIMITS.programName) },
    role: { type: 'string', enum: [...CYBERPUNK_ROLES] },
    role_ability_rank: blockInt(1, NPC_BLOCK_LIMITS.rank),
  },
  additionalProperties: false,
};

// #502: Role Ability tables (Core Rulebook PDF p.145, p.147, p.156-162). Same bounds as CATALOG_VALIDATORS['role-abilities'], which `passesSchema` also runs
// (ranks in order, a Role's rank only with the Role).
const abilityNames = { type: 'array', minItems: 1, maxItems: ROLE_ABILITY_LIMITS.list, items: blockText(ROLE_ABILITY_LIMITS.entry) };
const abilityRanks = { from: blockInt(1, ROLE_ABILITY_LIMITS.rank), to: blockInt(1, ROLE_ABILITY_LIMITS.rank) };
const dealSchema = (type: string, properties: Record<string, unknown>, optional: Record<string, unknown> = {}) => (
  { type: 'object', required: ['type', ...Object.keys(properties)], properties: { type: { const: type }, ...properties, ...optional }, additionalProperties: false });
const abilitySchema = (kind: string, properties: Record<string, unknown>, optional: Record<string, unknown>) => (
  { type: 'object', required: ['name', 'kind', ...Object.keys(properties)], properties: { name: blockText(ROLE_ABILITY_LIMITS.name), kind: { const: kind }, source: { type: 'string' }, ...properties, ...optional }, additionalProperties: false });
const ROLE_ABILITY_SCHEMA = {
  oneOf: [
    abilitySchema('team-member', {
      job: blockText(ROLE_ABILITY_LIMITS.line),
      stats: {
        type: 'array', minItems: ROLE_ABILITY_LIMITS.rolls, maxItems: ROLE_ABILITY_LIMITS.rolls,
        items: { type: 'object', required: [...TEAM_MEMBER_STATS], properties: Object.fromEntries(TEAM_MEMBER_STATS.map((s) => [s, blockInt(1, ROLE_ABILITY_LIMITS.stat)])), additionalProperties: false },
      },
      skills: {
        type: 'array', minItems: 1, maxItems: ROLE_ABILITY_LIMITS.list,
        items: { type: 'object', required: ['name', 'level'], properties: { name: blockText(ROLE_ABILITY_LIMITS.entry), level: blockInt(1, ROLE_ABILITY_LIMITS.level) }, additionalProperties: false },
      },
      cyberware: abilityNames, gear: abilityNames,
    }, { cover: blockText(ROLE_ABILITY_LIMITS.line), role: { type: 'string', enum: [...CYBERPUNK_ROLES] }, role_ability_rank: blockInt(1, ROLE_ABILITY_LIMITS.rank) }),
    abilitySchema('backup', {
      ...abilityRanks, count: blockInt(1, ROLE_ABILITY_LIMITS.count), combat_number: blockInt(1, ROLE_ABILITY_LIMITS.combatNumber), sp: blockInt(0, ROLE_ABILITY_LIMITS.sp),
      hp: blockInt(1, ROLE_ABILITY_LIMITS.hp), move: blockInt(1, ROLE_ABILITY_LIMITS.body), body: blockInt(1, ROLE_ABILITY_LIMITS.body), text: blockText(ROLE_ABILITY_LIMITS.text),
    }, { skills: abilityNames }),
    abilitySchema('operator', {
      ...abilityRanks, contacts: blockText(ROLE_ABILITY_LIMITS.line), haggle: blockText(ROLE_ABILITY_LIMITS.line), grease: blockText(ROLE_ABILITY_LIMITS.line),
      deal: {
        oneOf: [
          dealSchema('percent', { percent: blockInt(1, ROLE_ABILITY_LIMITS.percent) }),
          dealSchema('extra_item', { per: blockInt(1, ROLE_ABILITY_LIMITS.per) }),
          dealSchema('job_pay', { percent: blockInt(1, ROLE_ABILITY_LIMITS.percent) }, { dangerous: { const: true } }),
          dealSchema('half_later', { categories: { type: 'array', minItems: 1, maxItems: PRICE_CATEGORIES.length, items: { type: 'string', enum: [...PRICE_CATEGORIES] } }, months: blockInt(1, ROLE_ABILITY_LIMITS.months) }),
        ],
      },
    }, {
      grease_gain: { type: 'object', required: ['cultures', 'language_level'], properties: { cultures: blockInt(1, ROLE_ABILITY_LIMITS.count), language_level: blockInt(1, ROLE_ABILITY_LIMITS.level) }, additionalProperties: false },
    }),
    abilitySchema('impact', { audience: { type: 'string', enum: AUDIENCES.filter((a) => a !== 'small') }, dv: blockInt(1, ROLE_ABILITY_LIMITS.dv) }, {}),
    abilitySchema('impact', { audience: { const: 'small' }, dv: blockInt(1, ROLE_ABILITY_LIMITS.dv), up_to: blockInt(1, ROLE_ABILITY_LIMITS.people) }, {}),
    // the guard also says that all steps together fit the highest rank
    abilitySchema('awareness', { ability: { type: 'string', enum: [...AWARENESS_ABILITIES] }, cost: blockInt(1, ROLE_ABILITY_LIMITS.rank) }, { max: blockInt(1, ROLE_ABILITY_LIMITS.rank) }),
  ],
};

// #637: street encounter tables (Core Rulebook PDF p.418-426). Same bounds as CATALOG_VALIDATORS.encounters, which `passesSchema` also runs
// (ranges in order, an outcome for every `on`, never both kinds of sides).
const ENCOUNTER_SCHEMA = {
  type: 'object',
  required: ['name', 'table', 'from', 'to', 'title', 'text'],
  properties: {
    name: blockText(200),
    table: { type: 'string', enum: [...ENCOUNTER_TABLES] },
    from: blockInt(1, 100),
    to: blockInt(1, 100),
    title: blockText(ENCOUNTER_LIMITS.title),
    text: blockText(ENCOUNTER_LIMITS.text),
    sides: { type: 'integer', enum: [2] },
    groups: {
      type: 'array', minItems: 1, maxItems: ENCOUNTER_LIMITS.groups,
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          block: blockText(ENCOUNTER_LIMITS.title), reroll: { type: 'boolean', enum: [true] }, name: blockText(ENCOUNTER_LIMITS.title), on: blockInt(1, ENCOUNTER_LIMITS.die),
          changes: {
            type: 'array', minItems: 1, maxItems: ENCOUNTER_LIMITS.changes,
            items: {
              type: 'object', required: ['kind'], additionalProperties: false,
              properties: { kind: { type: 'string', enum: Object.keys(ENCOUNTER_CHANGES) }, base: blockInt(0, ENCOUNTER_LIMITS.base), ...Object.fromEntries(['item', 'with', 'skill', 'text'].map((f) => [f, blockText(ENCOUNTER_LIMITS.item)])) },
            },
          },
          size: {
            type: 'object', additionalProperties: false,
            properties: { count: blockInt(1, ENCOUNTER_LIMITS.count), per_player: { type: 'number', enum: [1, 0.5] }, plus: blockInt(-ENCOUNTER_LIMITS.plus, ENCOUNTER_LIMITS.plus), at_least: blockInt(1, ENCOUNTER_LIMITS.count) },
          },
        },
      },
    },
    follow_up: {
      type: 'object', required: ['outcomes'], additionalProperties: false,
      properties: {
        each_side: { type: 'boolean', enum: [true] },
        outcomes: {
          type: 'array', minItems: 1, maxItems: ENCOUNTER_LIMITS.outcomes,
          items: { type: 'object', required: ['from', 'to', 'text'], additionalProperties: false, properties: { from: blockInt(1, ENCOUNTER_LIMITS.die), to: blockInt(1, ENCOUNTER_LIMITS.die), text: blockText(ENCOUNTER_LIMITS.outcomeText) } },
        },
      },
    },
  },
  additionalProperties: false,
};

// #616: Lifestyles, housing and starting situation (Core Rulebook PDF p.106, p.378-379). Same bounds as CATALOG_VALIDATORS.economy,
// which `passesSchema` also runs (one kind's fields only).
const VEHICLE_NAMES = { type: 'array', minItems: 1, maxItems: ECONOMY_LIMITS.vehiclesMax, items: { type: 'string', minLength: 1, maxLength: ECONOMY_LIMITS.nameMax } };
const VEHICLE_CLASSES = { type: 'array', minItems: 1, maxItems: ECONOMY_LIMITS.vehiclesMax, items: { type: 'string', enum: [...UPGRADE_CLASSES] } };
const ECONOMY_SCHEMA = {
  type: 'object',
  required: ['name', 'kind'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    kind: { type: 'string', enum: [...ECONOMY_KINDS] },
    description: { type: 'string', minLength: 1, maxLength: ECONOMY_LIMITS.textMax },
    cost: { type: 'integer', minimum: 1, maximum: ECONOMY_LIMITS.costMax },
    rent: { type: ['integer', 'null'], minimum: 1, maximum: ECONOMY_LIMITS.costMax },
    price: { type: ['integer', 'null'], minimum: 1, maximum: ECONOMY_LIMITS.costMax },
    corporate: { type: 'boolean', enum: [true] },
    who: { type: 'string', enum: ['exec', 'everyone'] },
    housing: { type: 'string', minLength: 1, maxLength: 200 },
    homes: { type: 'array', minItems: 1, maxItems: ECONOMY_LIMITS.homesMax, items: { type: 'string', minLength: 1, maxLength: 200 } },
    rank: { type: 'integer', minimum: 1, maximum: 10 },
    from: { type: 'integer', minimum: 1, maximum: 10 },
    to: { type: 'integer', minimum: 1, maximum: 10 },
    reach: { type: 'string', enum: [...PRICE_CATEGORIES] },
    night_market: { type: 'boolean', enum: [true] },
    haggle_percent: { type: 'integer', minimum: 1, maximum: ECONOMY_LIMITS.percentMax },
    roll: { type: 'integer', minimum: 1, maximum: 6 },
    goods: { type: 'string', minLength: 1, maxLength: 200 },
    entries: {
      type: 'array', minItems: 1, maxItems: ECONOMY_LIMITS.entriesMax,
      items: {
        type: 'object', required: ['from', 'to', 'text'], additionalProperties: false,
        properties: {
          from: { type: 'integer', minimum: 1, maximum: 100 }, to: { type: 'integer', minimum: 1, maximum: 100 },
          text: { type: 'string', minLength: 1, maxLength: ECONOMY_LIMITS.entryMax },
        },
      },
    },
    lifestyle: { type: 'string', minLength: 1, maxLength: 200 },
    vehicles: VEHICLE_NAMES,
    fits: VEHICLE_CLASSES,
    except: VEHICLE_CLASSES,
    requires: {
      type: 'object', required: ['upgrade'], additionalProperties: false,
      properties: { upgrade: VEHICLE_NAMES.items, on: VEHICLE_NAMES },
    },
    repeat: {
      type: 'object', maxProperties: 1, additionalProperties: false,
      properties: {
        max: { type: 'integer', minimum: 2, maximum: 10 }, except: VEHICLE_CLASSES,
        only: {
          type: 'array', minItems: 1, maxItems: ECONOMY_LIMITS.vehiclesMax,
          items: { type: 'object', required: ['class'], additionalProperties: false, properties: { class: VEHICLE_CLASSES.items, with: VEHICLE_NAMES.items } },
        },
      },
    },
    availability: { type: 'string', enum: [...PRICE_CATEGORIES] },
    danger: { type: 'string', enum: [...DANGER_TIERS] },
    pay: { type: 'integer', minimum: 1, maximum: ECONOMY_LIMITS.costMax },
    per: { type: 'string', enum: [...SERVICE_UNITS] },
    treatment_dv: { type: 'integer', minimum: 1, maximum: 30 },
    bed: { type: 'boolean', enum: [true] },
    poor: { type: 'integer', minimum: 1, maximum: ECONOMY_LIMITS.costMax },
    excellent: { type: 'integer', minimum: 1, maximum: ECONOMY_LIMITS.costMax },
    role: { type: 'string', enum: [...CYBERPUNK_ROLES] },
    bands: {
      type: 'array', minItems: 1, maxItems: 10,
      items: { type: 'object', required: ['from', 'to'], additionalProperties: false, properties: { from: { type: 'integer', minimum: 1, maximum: 10 }, to: { type: 'integer', minimum: 1, maximum: 10 } } },
    },
    results: {
      type: 'array', minItems: 6, maxItems: 6,
      items: {
        type: 'object', required: ['text', 'pay'], additionalProperties: false,
        properties: {
          text: { type: 'string', minLength: 1, maxLength: ECONOMY_LIMITS.entryMax },
          pay: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'integer', minimum: 0, maximum: ECONOMY_LIMITS.costMax } },
        },
      },
    },
  },
  additionalProperties: false,
};

// #573: NET Architecture tables (Core Rulebook PDF p.211-212). Same bounds as CATALOG_VALIDATORS['net-architecture'], which
// `passesSchema` also runs (one kind's fields only).
const NET_ARCHITECTURE_SCHEMA = {
  type: 'object',
  required: ['name', 'kind'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    kind: { type: 'string', enum: [...NET_ARCHITECTURE_KINDS] },
    rating: { type: 'string', enum: [...NET_RATINGS] },
    dv: { type: 'integer', minimum: NET_ARCHITECTURE_LIMITS.dvMin, maximum: NET_ARCHITECTURE_LIMITS.dvMax },
    rank: { type: 'integer', minimum: 1, maximum: NET_ARCHITECTURE_LIMITS.rankMax },
    risky_rank: { type: 'integer', minimum: 1, maximum: NET_ARCHITECTURE_LIMITS.rankMax },
    roll: { type: 'integer', minimum: 1, maximum: NET_BODY_ROLL.max },
    text: { type: 'string', minLength: 1, maxLength: NET_ARCHITECTURE_LIMITS.textMax },
    description: { type: 'string', minLength: 1, maxLength: NET_ARCHITECTURE_LIMITS.descriptionMax },
    trigger: { type: 'string', minLength: 1, maxLength: NET_ARCHITECTURE_LIMITS.cellMax },
    data: { type: 'string', minLength: 1, maxLength: NET_ARCHITECTURE_LIMITS.cellMax },
    min_floors: { type: 'integer', minimum: 1, maximum: NET_ARCHITECTURE_LIMITS.floorsMax },
    max_floors: { type: 'integer', minimum: 1, maximum: NET_ARCHITECTURE_LIMITS.floorsMax },
    max_control_nodes: { type: 'integer', minimum: 0, maximum: NET_ARCHITECTURE_LIMITS.floorsMax },
    portable: { type: 'boolean' },
    cost: { type: 'integer', minimum: 1, maximum: NET_ARCHITECTURE_LIMITS.costMax },
  },
  additionalProperties: false,
};

// ── Type interfaces ──────────────────────────────────────────────────────────
type ExpansionJson = {
  sourcebook: string;
  version: string;
  extraction_metadata: ExtractionMetadata;
} & Record<ValidCategory, unknown[]>;

function emptyExpansion(sourcebook: string): ExpansionJson {
  const expansion = { sourcebook, version: '1.0', extraction_metadata: {} as ExtractionMetadata } as ExpansionJson;
  for (const c of VALID_CATEGORIES) expansion[c] = [];
  return expansion;
}

/** Shape-validated, frozen copy of the existing expansion file read once before a targeted run. */
interface ExpansionSnapshot {
  sourcebook?: string;
  version?: string;
  metadata: Readonly<Partial<Record<ValidCategory, ExtractionCategoryMetadata>>>;
  items: Readonly<Partial<Record<ValidCategory, readonly unknown[]>>>;
  /** #358: the file's own top-level stamps (numbers only) and the categories it still needs (`upgradeCategories`
   *  without the attempt cap, #376: the cap stops automatic runs; it never makes a file count as upgraded). */
  normalizationVersion?: number;
  upgradeVersion?: number;
  /** Epic #361 (C3): failed automatic upgrade runs recorded in the file (`upgrade_attempts`), when well-formed. */
  upgradeAttempts?: Readonly<{ version: number; count: number }>;
  needs: readonly ValidCategory[];
  /** #415: the file has an `extraction_metadata` object (a legacy file without one counts as clean). */
  hasMetadata: boolean;
  /** #464: the md this catalog was extracted from (`source_md_hash`, 64 lowercase hex only; else absent = legacy). */
  sourceMdHash?: string;
}

/**
 * Read the existing expansion JSON for a targeted re-extract. Only ENOENT yields `null` (fresh file);
 * any other failure (unreadable, > MAX_EXPANSION_FILE_BYTES, invalid JSON, wrong shape) throws so the run
 * fails before any write and the existing file is never overwritten from a corrupt snapshot.
 */
async function readExpansionSnapshot(outputPath: string, sourceName: string): Promise<ExpansionSnapshot | null> {
  let raw: string;
  try {
    raw = await fs.readFile(outputPath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw new Error('[GameDataExtractor] Existing expansion file is unreadable; targeted re-extract aborted');
  }
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_EXPANSION_FILE_BYTES) {
    throw new Error('[GameDataExtractor] Existing expansion file exceeds the size limit; targeted re-extract aborted');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('[GameDataExtractor] Existing expansion file is not valid JSON; targeted re-extract aborted');
  }
  const bad = () => new Error('[GameDataExtractor] Existing expansion file has an invalid shape; targeted re-extract aborted');
  if (!isSnapshotShaped(parsed)) throw bad(); // the same rule as startup Phase B (phaseBResumeTargets)
  const rawMeta = parsed.extraction_metadata as Record<string, unknown> | undefined;
  const metadata: Partial<Record<ValidCategory, ExtractionCategoryMetadata>> = {};
  const items: Partial<Record<ValidCategory, readonly unknown[]>> = {};
  for (const c of VALID_CATEGORIES) {
    const arr = parsed[c];
    if (Array.isArray(arr)) items[c] = Object.freeze([...arr]);
    const m = rawMeta?.[c];
    if (isPlainObject(m)) {
      const drops = Object.hasOwn(m, 'dropped_routing_items') ? m.dropped_routing_items : undefined;
      // #395: prior routing drops are projected once here, so every carried/kept/merged path writes the projection
      const copy = Array.isArray(drops) ? { ...m, dropped_routing_items: projectRoutingDrops(drops) } : { ...m };
      metadata[c] = Object.freeze(copy) as unknown as ExtractionCategoryMetadata;
    }
  }
  const stampOf = (k: string): number | undefined => {
    const v = rawMeta && Object.hasOwn(rawMeta, k) ? rawMeta[k] : undefined;
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };
  return Object.freeze({
    sourcebook: typeof parsed.sourcebook === 'string' ? parsed.sourcebook : undefined,
    version: typeof parsed.version === 'string' ? parsed.version : undefined,
    metadata: Object.freeze(metadata),
    items: Object.freeze(items),
    normalizationVersion: stampOf('normalization_version'),
    upgradeVersion: stampOf('upgrade_version'),
    upgradeAttempts: (() => { const a = readUpgradeAttempts(rawMeta); return a ? Object.freeze(a) : undefined; })(),
    // Computed on the raw parsed object with the same signals as startup Phase C (claimForRenorm), without the attempt
    // cap (#376): the cap only stops automatic runs; it never makes a file count as upgraded.
    needs: Object.freeze(upgradeCategories(parsed, UPGRADE_VERSION, sourceName, { ignoreAttemptCap: true })),
    hasMetadata: rawMeta !== undefined,
    sourceMdHash: (() => {
      const v = rawMeta && Object.hasOwn(rawMeta, 'source_md_hash') ? rawMeta.source_md_hash : undefined;
      return isHex64(v) ? (v as string) : undefined;
    })(),
  });
}

/**
 * #415: book status after an LLM outage over a readable previous file (kept byte-identical).
 * - no category holds an item -> `extraction_failed`;
 * - otherwise read the metadata after reconcileExpansionMetadata (as strandedDoneStatus does): a `failed` (or unknown
 *   status) entry, or a MISSING entry, means the file is partial (e.g. the checkpoint of a crash-interrupted import:
 *   unfinished categories have no entry, the phaseBSplit rule) -> `extraction_failed`. Missing-entry rule: a missing
 *   LATE_EVIDENCE_CATEGORIES entry does not count (T1-A1: a file may legitimately
 *   hold none, and a v5 file predates #468), and a file with no metadata object at
 *   all is a legacy file and counts as clean;
 * - `suspicious` entries count as done (critic note on the plan: a working book with a suspicious category must not
 *   flip to `extraction_failed` because a re-extract hit an outage) -> `extraction_complete`.
 */
export function outageKeptStatus(snapshot: Pick<ExpansionSnapshot, 'items' | 'metadata' | 'hasMetadata'>): 'extraction_complete' | 'extraction_failed' {
  if (!VALID_CATEGORIES.some(c => (snapshot.items[c]?.length ?? 0) > 0)) return 'extraction_failed';
  if (!snapshot.hasMetadata) return 'extraction_complete';
  const file: Record<string, unknown> = { extraction_metadata: { ...snapshot.metadata } };
  for (const c of VALID_CATEGORIES) if (snapshot.items[c]) file[c] = snapshot.items[c];
  reconcileExpansionMetadata(file);
  const meta = file.extraction_metadata as Record<string, unknown>;
  const partial = VALID_CATEGORIES.some(c => {
    const entry = Object.hasOwn(meta, c) ? meta[c] : undefined;
    if (!isPlainObject(entry)) return !LATE_EVIDENCE_CATEGORIES.has(c);
    return entry.status !== 'success' && entry.status !== 'suspicious';
  });
  return partial ? 'extraction_failed' : 'extraction_complete';
}

/**
 * #499: the book lists a skill twice, briefly and in full. The first row stays; a later one gives only its description,
 * when that is longer and still fits the schema.
 */
function withLongerDescription(kept: Record<string, unknown>, later: Record<string, unknown>): Record<string, unknown> {
  const usable = (v: unknown): number => (typeof v === 'string' && v.length <= SKILL_TEXT_MAX_CHARS ? v.trim().length : 0);
  return usable(later.description) > usable(kept.description) ? { ...kept, description: later.description } : kept;
}

interface CategoryResult {
  metadata: ExtractionCategoryMetadata;
  items: unknown[];
  /** #257: in memory only (never written): fashion came from a complete price table, so gear routing adds no rows. */
  tableOwned?: true;
  /** #476 R-A6: in memory only (never written): the run's Fashion Trend map, reused by gear routing and the retry. */
  fashionTrend?: ReadonlyMap<string, readonly string[]>;
  /** #499: in memory only: the skill texts read from the whole book, reused by the retry. */
  skillTexts?: ReadonlyMap<string, string>;
  /** #547: in memory only: the chips the book prices twice, reused by the retry. */
  chipTiers?: ReadonlyMap<string, number>;
  /** #549: cyberware only: each piece's own text, handed to the retry. */
  cyberwareTexts?: ReadonlyMap<string, string>;
  /** #773: weapons only: what each exotic's own text says of its damage, handed to the retry. */
  weaponFacts?: ReadonlyMap<string, WeaponFacts>;
  /** #604: weapon attachments only: the Clip Chart, handed to the retry. */
  clipChart?: ClipChart;
  /** #665: in memory only: the services and entertainment rows the gear table pass skipped, shared with the retry. */
  servicesDrops?: ServicesDrops;
}

/**
 * #376/#415: LLM extraction calls of one extract() run, shared live by every extractCategory call (both workers and the
 * suspicious retry). In memory only: never written to a file, checkpoint or metadata. `attempted` counts calls made,
 * `responded` calls whose `complete()` resolved with non-empty text (prose included, accepted residual L1), `rejected`
 * calls whose `complete()` itself rejected or resolved with empty text (settled failures only: a call still in flight
 * is neither), `skipped` chunks the breaker did not send, and `tripped` latches once the breaker fires.
 */
export interface LlmRunCalls {
  attempted: number;
  responded: number;
  rejected: number;
  skipped: number;
  tripped: boolean;
}

/** #415: the run had no usable LLM response (CLI logged out or down). Chunk-less runs (attempted 0) never are. Once
 *  `responded > 0 && skipped === 0` the breaker can no longer fire, so "not an outage" is stable from then on. */
export function isLlmOutage(r: Pick<LlmRunCalls, 'attempted' | 'responded' | 'skipped'>): boolean {
  return r.attempted > 0 && (r.responded === 0 || r.skipped > 0);
}

/** #415: what extract() did. `wrote` false: no catalog file was written (an outage); callers skip the catalog reload. */
export interface ExtractOutcome { wrote: boolean; outage: boolean }

/** #376/#415: every run stops calling the LLM after this many settled rejections with no response (latched). An outage
 *  run writes nothing, so stopping loses no rows. With CATEGORY_CONCURRENCY 2, at most this many + 1 extraction calls
 *  are started in an outage (one may be in flight when the last rejection settles). */
const LLM_OUTAGE_BREAKER_CALLS = 3;

/**
 * Core lifepath completeness (T1-A2, #311): all 19 generic tables complete and no present table (role tables too) with a
 * gap or overlap. Returns the fixed incomplete_reason, or undefined when complete.
 */
function coreLifepathIncompleteReason(rows: LifepathEntry[]): string | undefined {
  const complete = countCompleteLifepathTables(rows);
  if (complete < LIFEPATH_GENERIC_TABLES.length) {
    return incompleteReason(complete, LIFEPATH_GENERIC_TABLES.length, INCOMPLETE_LIFEPATH_TABLES);
  }
  const tables = new Set(rows.map(r => r.table)).size;
  const gaps = incompleteLifepathTables(rows).length;
  return gaps > 0 ? incompleteReason(tables - gaps, tables, INCOMPLETE_LIFEPATH_TABLES) : undefined;
}

/**
 * #311: the Core lifepath retry is merged per table with the first pass (mergeLifepathPasses), so a retry that fixes one
 * table but drops a row elsewhere cannot lose either pass's complete tables. Count, status and reasons are recomputed;
 * other metadata (low_confidence_count, failed_chunks, ...) is the first pass's.
 */
function mergeCoreLifepathRetry(first: CategoryResult, retry: CategoryResult): CategoryResult {
  // #419: a retry group under the first pass's slug (other label) becomes `<slug>__2`; a renamed duplicate collapses.
  const items = canonicaliseRoleTables(mergeLifepathPasses(first.items as LifepathEntry[], retry.items as LifepathEntry[]));
  const reason = coreLifepathIncompleteReason(items);
  const { suspicious_reason: _s, incomplete_reason: _i, error, failed_chunks, ...rest } = first.metadata;
  // An empty merge keeps the first pass's failure text; a complete merge drops failed_chunks (every printed table is
  // covered, so a failed chunk no longer means missing rows and keepSnapshotOnFailure must not discard the merge).
  const failure = {
    ...(items.length === 0 && error ? { error } : {}),
    ...(reason && failed_chunks !== undefined ? { failed_chunks } : {}),
  };
  const metadata: ExtractionCategoryMetadata = reason
    ? { ...rest, ...failure, status: 'suspicious', count: items.length, suspicious_reason: SUSPICIOUS_REASON_LIFEPATH, incomplete_reason: reason }
    : { ...rest, ...failure, status: 'success', count: items.length };
  return { metadata, items };
}

/**
 * Auto-retry replacement rule: a retry replaces the first pass only when it is better. Lifepath (T1-A5): more complete
 * generic tables, or as many with more rows. Other categories: more rows (identical to the old `> 0` rule, since a
 * suspicious non-lifepath category always has 0 rows).
 */
function retryWins(category: ValidCategory, retry: CategoryResult, first: CategoryResult): boolean {
  if (category !== 'lifepath') return retry.metadata.count > first.metadata.count;
  const r = countCompleteLifepathTables(retry.items as LifepathEntry[]);
  const f = countCompleteLifepathTables(first.items as LifepathEntry[]);
  return r > f || (r === f && retry.metadata.count > first.metadata.count);
}

// ── Compile Ajv validators once at module load ────────────────────────────────
const ajv = new Ajv({ allErrors: false });
const VALIDATORS: Record<ValidCategory, ReturnType<typeof ajv.compile>> = {
  weapons: ajv.compile(WEAPON_SCHEMA),
  armor: ajv.compile(ARMOR_SCHEMA),
  cyberware: ajv.compile(CYBERWARE_SCHEMA),
  gear: ajv.compile(GEAR_SCHEMA),
  fashion: ajv.compile(FASHION_SCHEMA),
  programs: ajv.compile(PROGRAMS_SCHEMA),
  vehicles: ajv.compile(VEHICLES_SCHEMA),
  skills: ajv.compile(SKILL_SCHEMA),
  'critical-injuries': ajv.compile(CRITICAL_INJURY_SCHEMA),
  ammunition: ajv.compile(AMMUNITION_SCHEMA),
  'weapon-attachments': ajv.compile(WEAPON_ATTACHMENT_SCHEMA),
  lifepath: ajv.compile(LIFEPATH_SCHEMA),
  'situational-modifiers': ajv.compile(SITUATIONAL_MODIFIER_SCHEMA),
  'role-templates': ajv.compile(ROLE_TEMPLATE_SCHEMA),
  'net-architecture': ajv.compile(NET_ARCHITECTURE_SCHEMA),
  'item-repair': ajv.compile(ITEM_REPAIR_SCHEMA),
  'medical-services': ajv.compile(MEDICAL_SERVICE_SCHEMA),
  'range-table': ajv.compile(RANGE_TABLE_SCHEMA),
  'special-moves': ajv.compile(SPECIAL_MOVE_SCHEMA),
  hazards: ajv.compile(HAZARD_SCHEMA),
  'npc-stat-blocks': ajv.compile(NPC_STAT_BLOCK_SCHEMA),
  encounters: ajv.compile(ENCOUNTER_SCHEMA),
  'role-abilities': ajv.compile(ROLE_ABILITY_SCHEMA),
  economy: ajv.compile(ECONOMY_SCHEMA),
};

/** Fixed validateItem error for a lifepath row that passes Ajv but fails the shared guard (T1-S1). */
const LIFEPATH_GUARD_ERROR = '/ roll range or field out of bounds';
/** Fixed validateItem error for a programs row that passes Ajv but fails the shared guard (#261 T1 #1). */
const PROGRAMS_GUARD_ERROR = '/ program fields out of bounds';
/** Fixed validateItem error for a weapons row that passes Ajv but fails the shared guard (#475). */
export const WEAPONS_GUARD_ERROR = '/ weapon fields out of bounds';

/** Fixed validateItem error for a role template that passes Ajv but fails the shared guard (#486). */
export const ROLE_TEMPLATES_GUARD_ERROR = '/ role template fields do not match its kind';

/** Fixed validateItem error for a NET Architecture row that passes Ajv but fails the shared guard (#573). */
export const NET_ARCHITECTURE_GUARD_ERROR = '/ NET Architecture fields do not match its kind';

/** Fixed validateItem error for an Item Repair row the shared guard refuses (#495). */
export const ITEM_REPAIR_GUARD_ERROR = '/ item repair fields are not usable';

/** Fixed validateItem error for a medical procedure row the shared guard refuses (#556). */
export const MEDICAL_GUARD_ERROR = '/ medical procedure fields do not match its kind';

/** Fixed validateItem error for a range table row the shared guard refuses (#519). */
export const RANGE_TABLE_GUARD_ERROR = '/ range bands do not join up';

/** Fixed validateItem error for a Special Move row the shared guard refuses (#527). */
export const SPECIAL_MOVE_GUARD_ERROR = '/ special move fields do not match its move';

/** Fixed validateItem error for a hazard row the shared guard refuses (#537). */
export const HAZARD_GUARD_ERROR = '/ hazard fields do not match its kind';

/** Fixed validateItem error for a stat block the shared guard refuses (#634). */
export const NPC_BLOCK_GUARD_ERROR = '/ stat block fields are not usable';

/** Fixed validateItem error for an encounter row the shared guard refuses (#637). */
export const ENCOUNTER_GUARD_ERROR = '/ encounter fields are not usable';
/** Fixed validateItem error for a Role Ability row the shared guard refuses (#502). */
export const ROLE_ABILITY_GUARD_ERROR = '/ role ability fields do not match its kind';

/** Fixed validateItem error for an economy row the shared guard refuses (#616). */
export const ECONOMY_GUARD_ERROR = '/ economy fields do not match its kind';

/** Ajv schema plus, for weapons, lifepath, programs, situational-modifiers, role-templates, net-architecture, item-repair, medical-services, range-table, special-moves, economy and hazards, the shared catalog guard, so every written row also loads. */
function passesSchema(category: ValidCategory, item: unknown): boolean {
  if (!VALIDATORS[category](item)) return false;
  if (category === 'weapons') return CATALOG_VALIDATORS.weapons(item);
  if (category === 'lifepath') return CATALOG_VALIDATORS.lifepath(item);
  if (category === 'situational-modifiers') return CATALOG_VALIDATORS['situational-modifiers'](item);
  if (category === 'programs') return CATALOG_VALIDATORS.programs(item);
  if (category === 'role-templates') return CATALOG_VALIDATORS['role-templates'](item);
  if (category === 'net-architecture') return CATALOG_VALIDATORS['net-architecture'](item);
  if (category === 'item-repair') return CATALOG_VALIDATORS['item-repair'](item);
  if (category === 'medical-services') return CATALOG_VALIDATORS['medical-services'](item);
  if (category === 'range-table') return CATALOG_VALIDATORS['range-table'](item);
  if (category === 'special-moves') return CATALOG_VALIDATORS['special-moves'](item);
  if (category === 'economy') return CATALOG_VALIDATORS.economy(item);
  if (category === 'hazards') return CATALOG_VALIDATORS.hazards(item);
  if (category === 'encounters') return CATALOG_VALIDATORS.encounters(item);
  if (category === 'role-abilities') return CATALOG_VALIDATORS['role-abilities'](item);
  if (category === 'npc-stat-blocks') return CATALOG_VALIDATORS['npc-stat-blocks'](item);
  return true;
}

// ── System prompt templates per category ─────────────────────────────────────
const CATEGORY_INTERFACES: Record<ValidCategory, string> = {
  weapons: `interface Weapon {
  name: string;
  type: 'melee' | 'ranged' | 'exotic';
  damage?: string;       // Damage dice exactly as printed (e.g., "3d6"); never a word. For an exotic, omit unless its own text prints dice
  rof?: number;          // Rate of fire. For an exotic, omit unless its own text states it; 1 only for a non-exotic improvised weapon with no listed ROF
  magazine?: number;     // Ammo capacity (omit for melee/improvised)
  cost: number;          // Numeric Eurodollars (e.g., 100 from "100eb")
  skill?: string;        // Governing skill — only when the item's own text states it
  concealable?: boolean; // Only when the item's own text states it
  hands?: 1 | 2;         // Hands required — only when the item's own text states it
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  quality?: 'poor' | 'average' | 'excellent'; // Only when the item's own text states it
  counterpart_hint?: string; // Exotic only: the ordinary weapon type its text says it works like, copied from the text
  deals_no_damage?: true;    // Exotic only: its text says it deals no damage
  notes?: string;
  description?: string;
}`,
  armor: `interface Armor {
  name: string;
  sp?: number;           // Stopping Power (standard armor — omit for shields)
  hp?: number;           // Hit Points (shields only — use hp instead of sp for shields)
  penalty: number;       // EV penalty as a negative integer (e.g., -2); use 0 if none
  covers: ('head' | 'body')[];
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  notes?: string;
  description?: string;
}`,
  cyberware: `interface Cyberware {
  name: string;
  type: 'neuralware' | 'cyberoptics' | 'cyberaudio' | 'internal' | 'external' | 'fashionware' | 'borgware' | 'cyberlimbs';
  humanity_loss: string; // e.g., "2d6" or "0"
  cost: number;
  description: string;
  install: 'mall' | 'clinic' | 'hospital';
  foundational?: boolean;
  slots_provided?: number;
  requires?: string;     // Prerequisite text as printed (foundation, "A or B", STAT minimums, other cyberware); parsed at read time
  slot_cost?: number;
  paired?: boolean;
  meat_limb?: boolean;
  cross_slots?: string[];
  max_per_character?: number;
  limb_type?: 'arm' | 'leg' | 'both' | 'covering';
  chipware?: boolean;
  chipware_socket?: boolean;
  notes?: string;
}`,
  gear: `interface Gear {
  name: string;
  // Primary gear categories: Electronics, Medical, Tools, Netrunning, Survival, Entertainment
  // Routing categories (use when item clearly belongs there): Armor, Weapons, Cyberware, Fashion, Programs, Vehicle
  category: string;
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  description?: string;
  special_requirements?: string;
  skill_bonus?: { skills: string[]; bonus: number; notes?: string };
  quality?: 'poor' | 'standard' | 'excellent';
  notes?: string;
  // Armor fields — populate if this item is protective armor:
  sp?: number;           // Stopping Power
  hp?: number;           // Hit Points (shields only; use hp instead of sp)
  penalty?: number;      // EV penalty as a negative integer (e.g., -2); use 0 if none
  covers?: ('head' | 'body')[];
  // Weapon fields — populate if this item is a weapon:
  damage?: string;       // e.g., "3d6"
  rof?: number;          // Rate of fire
  magazine?: number;     // Ammo capacity
  skill?: string;        // Governing skill
  concealable?: boolean;
  type?: string;         // 'melee' | 'ranged' | 'exotic' for weapons; cyberware/program sub-type otherwise
  // Cyberware fields — populate if this item is cyberware:
  humanity_loss?: string; // e.g., "2d6"
  install?: 'mall' | 'clinic' | 'hospital';
  // Fashion fields — populate if this item is clothing or fashion:
  style?: string;         // Style name, e.g., "Bag Lady Chic"
  style_descriptors?: string[];
  // Program fields — populate if this item is a netrunner program:
  slot_cost?: number;    // MU cost to run
  effect?: string;       // What the program does
  stats?: { atk: number; def: number; rez: number; per?: number; spd?: number }; // booster/defender/attacker/black_ice only, copied exactly from the table
  // Vehicle fields — populate if this item is a vehicle:
  seats?: number;
}`,
  fashion: `interface Fashion {
  name: string;
  category: string;      // Slot: e.g., "Hats", "Top", "Jacket", "Bottoms"
  style: string;         // Style: e.g., "Bag Lady Chic", "Urbanflash"
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  style_descriptors?: string[];
  description?: string;
}`,
  programs: `interface Program {
  name: string;
  type?: 'booster' | 'defender' | 'attacker' | 'black_ice' | 'cyberdeck' | 'hardware' | 'demon' | 'utility';
  // Use 'cyberdeck' for Cyberdeck items, 'hardware' for Cyberdeck Hardware option items, 'demon' for Demon programs
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  class?: string;        // The Class cell as printed, e.g. "Anti-Program Attacker" (without any "Icon:" text)
  slot_cost?: number;    // Set in code for booster/defender/attacker/black_ice; report it only for Hardware ("1 unless otherwise noted")
  slots?: number;        // Total option slots provided (Cyberdecks only)
  // Only for booster/defender/attacker/black_ice: copy ATK/DEF/REZ (and PER/SPD for Black ICE) exactly from the
  // table row; never estimate; omit stats if the row is not visible
  stats?: { atk: number; def: number; rez: number; per?: number; spd?: number };
  effect?: string;       // What the program or hardware does
  description?: string;
  icon?: string;         // The program's Icon description, if printed
  notes?: string;
}`,
  vehicles: `interface Vehicle {
  name: string;
  category?: string;     // e.g., "Ground Vehicle", "AV", "Motorcycle", "Boat"
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  seats?: number;
  description?: string;
  notes?: string;
}`,
  skills: `interface Skill {
  name: string;          // Skill name as printed; keep a trailing "(x2)" marker if the book prints one
  stat: 'INT' | 'REF' | 'DEX' | 'TECH' | 'COOL' | 'WILL' | 'LUCK' | 'MOVE' | 'BODY' | 'EMP'; // STAT after the dot leader
  category: 'awareness' | 'body' | 'control' | 'education' | 'fighting' | 'performance' | 'ranged_weapon' | 'social' | 'technique';
  // category = the "<Category> Skills" heading the entry is listed under (e.g. "Ranged Weapon Skills" -> ranged_weapon)
  description: string;   // What the skill covers and, where the entry prints it, what each Base level can do (at most 2000 characters)
}`,
  'critical-injuries': `interface CriticalInjury {
  name: string;          // "Injury" column
  location: 'body' | 'head'; // From the table heading: "Critical Injuries to the Body" or "... to the Head"
  roll: number;          // "Roll (2d6)" column, an integer 2-12
  effect: string;        // "Injury Effect" column
  quick_fix: string;     // "Quick Fix" column (e.g. "Paramedic DV13", "N/A")
  treatment: string;     // "Treatment" column (e.g. "Surgery DV17")
}`,
  ammunition: `interface Ammunition {
  name: string;
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  compatible_ammo_types: ('bullet' | 'slug' | 'shell' | 'arrow' | 'grenade' | 'rocket')[]; // From "Ammo Types Available"
  effect: string;        // What the ammunition does
  requirements?: string;
  restrictions?: string;
  description?: string;  // Include any packaging text such as "for 10" verbatim
}`,
  'weapon-attachments': `interface WeaponAttachment {
  name: string;
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  slot_cost: number;     // Weapon Attachment Slots used (1 unless stated)
  eligible_weapons: string[]; // From "Eligible", e.g. ["All Non-Exotic Ranged Weapons"]
  prevents_concealment: boolean; // true if the attached weapon can no longer be concealed
  effect: string;
  special_requirements?: string;
  restrictions?: string;
  does_not_stack_with?: string[];
  description?: string;
}`,
  lifepath: `interface LifepathEntry {
  table: string;         // table slug (see the rule above)
  table_label: string;   // the table heading or column header as printed
  role?: 'Solo' | 'Netrunner' | 'Tech' | 'Medtech' | 'Media' | 'Exec' | 'Lawman' | 'Fixer' | 'Nomad' | 'Rockerboy'; // role-based tables only
  die: 6 | 10;           // from "Roll 1d6" / "Roll 1d10"
  roll_min: number;      // the Roll cell; "1-2" gives roll_min 1, roll_max 2
  roll_max: number;      // equal to roll_min for a single number
  result: string;        // the cell text of this table's column
  detail?: string;       // a second column that describes the result (e.g. languages, a description)
}`,
  'situational-modifiers': `interface SituationalModifier {
  name: string;          // the condition as printed (the table's first column)
  value: number;         // the printed modifier: an integer from -10 to 10 (e.g. -2)
  description?: string;  // only when the book prints an explanation for this row
}`,
  'role-templates': '', // #484: read by parseRoleTemplates only, never sent to the LLM
  'net-architecture': '', // #573: read by parseNetArchitectureTables only, never sent to the LLM
  'item-repair': '', // #495: read by parseItemRepair only, never sent to the LLM
  'medical-services': '', // #556: read by parseMedicalTables only, never sent to the LLM
  'range-table': '', // #519: read by parseRangeTables only, never sent to the LLM
  'special-moves': '', // #527: read by parseSpecialMoves only, never sent to the LLM
  hazards: '', // #537: read by parseHazards only, never sent to the LLM
  encounters: '', // #637: read by parseEncounterTables only, never sent to the LLM
  'role-abilities': '', // #502: read by parseRoleAbilities only, never sent to the LLM
  'npc-stat-blocks': '', // #634: read by parseStatBlocks only, never sent to the LLM
  economy: '', // #616: read by parseEconomyTables only, never sent to the LLM
};

/**
 * Secondary category classifier: infer the target category from field presence alone.
 * Used as a fallback in the gear routing block when an item has no recognisable category
 * label but carries fields exclusive to another category (e.g., sp+covers → armor).
 *
 * Signal priority (most-exclusive to least):
 *   humanity_loss        → cyberware (unique across all categories)
 *   sp + covers          → armor
 *   damage + rof         → weapons
 *   style                → fashion  (gear never uses this field)
 *   slot_cost + effect + a PROGRAMS_SCHEMA `type` → programs (GEAR_SCHEMA allows a free-form
 *                          `type`, so e.g. weapon attachments with slot_cost/effect stay in gear)
 *   seats                → vehicles
 *
 * Note: cyberware with melee damage (e.g., grafted blades) still carries humanity_loss,
 * which takes precedence over damage+rof to avoid false weapon classification.
 */
function inferCategoryFromFields(item: Record<string, unknown>): ValidCategory | null {
  if (typeof item.humanity_loss === 'string')                                return 'cyberware';
  if (typeof item.sp === 'number' && Array.isArray(item.covers))            return 'armor';
  if (typeof item.damage === 'string' && typeof item.rof === 'number')      return 'weapons';
  if (typeof item.style === 'string')                                        return 'fashion';
  if (typeof item.slot_cost === 'number' && typeof item.effect === 'string'
      && typeof item.type === 'string'
      && PROGRAMS_SCHEMA.properties.type.enum.includes(item.type))          return 'programs';
  if (typeof item.seats === 'number' && (item.seats as number) > 0)          return 'vehicles';
  return null;
}

const COST_RULE = `CRITICAL RULE: Each item must have a "Cost:" line (e.g., "Cost: 100eb (Everyday)") to qualify as an item.
Ignore rules text, section headers, mechanics blocks, flavor text, and any content that does not describe a purchasable item.`;

/** #357 (owner decision): the Services & Entertainment price list is not gear. */
const GEAR_SERVICES_RULE = 'SERVICES RULE: Do not extract services or entertainment that is paid for but not owned (for example ' +
  'renting or viewing a braindance, a movie, a live concert or sporting event, a videogame session, lodging, food ' +
  'service, fares). A device such as a Braindance Viewer is gear. Cyberware and cyberware options (for example a ' +
  'Cyberdeck installed in a Cyberarm, a Cyberarm or Cyberleg option) are not gear: do not extract them.';

/** Extraction rule for the categories without the "Cost:" rule (they are not purchasable items). */
const NON_COSTED_RULES: Partial<Record<ValidCategory, string>> = {
  skills: `CRITICAL RULE: Extract each entry of a skill list. An entry is a skill name followed by a dot leader and a STAT ` +
    `(e.g., "Concentration ..... WILL"). Take the category from the nearest preceding "<Category> Skills" heading ` +
    `(Awareness, Body, Control, Education, Fighting, Performance, Ranged Weapon, Social, Technique).
Ignore rules text, examples, character sheets, and anything that is not a skill list entry.`,
  'critical-injuries': `CRITICAL RULE: Extract each row of a Critical Injury table ("Critical Injuries to the Body" or ` +
    `"Critical Injuries to the Head"; columns Roll (2d6), Injury, Injury Effect, Quick Fix, Treatment).
Ignore rules text, examples, and any table that is not a Critical Injury table.`,
  lifepath: `CRITICAL RULE: Extract each roll row of a Lifepath table (a table with a "Roll" column under a "Roll 1d6" or ` +
    `"Roll 1d10" instruction). One record per printed row and column; never invent rows or values that are not printed.
- A table with several result columns is split into one table per column (one record per row per column); a column ` +
    `that only describes the previous column's result (e.g. languages for a region, a description) goes into detail.
- Use these exact table slugs for the generic Lifepath tables: ${LIFEPATH_GENERIC_TABLES.join(', ')}. ` +
    `The Enemies table splits into enemies_who, enemies_cause and enemies_power.
- Role-based Lifepath tables get role set to the role and table "<role>_<heading slug>" (lowercase, underscores), ` +
    `e.g. solo_type.
- table_label is the printed heading or column header; die comes from the "Roll 1dX" instruction.
Ignore rules text, examples, character sheets, and any table that is not a Lifepath table.`,
  'situational-modifiers': `CRITICAL RULE: Extract each row of a situational modifier table (a two-column table of conditions and the ` +
    `modifier each applies to a check, under a "Modifier Examples" heading). One record per printed row; the value is the ` +
    `printed number as an integer. Never invent rows or values that are not printed.
Ignore rules text, examples, and any table that is not a situational modifier table.`,
  'role-templates': '', // #484: read by parseRoleTemplates only, never sent to the LLM
  'net-architecture': '', // #573: read by parseNetArchitectureTables only, never sent to the LLM
  'item-repair': '', // #495: read by parseItemRepair only, never sent to the LLM
  'medical-services': '', // #556: read by parseMedicalTables only, never sent to the LLM
  'range-table': '', // #519: read by parseRangeTables only, never sent to the LLM
  'special-moves': '', // #527: read by parseSpecialMoves only, never sent to the LLM
  hazards: '', // #537: read by parseHazards only, never sent to the LLM
  encounters: '', // #637: read by parseEncounterTables only, never sent to the LLM
  'role-abilities': '', // #502: read by parseRoleAbilities only, never sent to the LLM
  'npc-stat-blocks': '', // #634: read by parseStatBlocks only, never sent to the LLM
  economy: '', // #616: read by parseEconomyTables only, never sent to the LLM
};

/** Max catalog names seeded into one RAG retry query, per category (#250: names now come from the runtime catalog). */
const MAX_SEED_NAMES_PER_CATEGORY = 200;

// ── GameDataExtractor ────────────────────────────────────────────────────────

/**
 * Write via a temp file in the same directory, then rename (atomic on POSIX): a crash, OOM or concurrent
 * reloadGameData() never sees a truncated expansion file (#259 security review). The temp name does not end
 * in .json, so GameDataService never loads it.
 */
async function writeFileAtomic(target: string, data: string): Promise<void> {
  const tmp = `${target}.tmp.${process.pid}.${randomUUID()}`;
  try {
    await fs.writeFile(tmp, data, 'utf-8');
    await fs.rename(tmp, target);
  } catch (err) {
    try { await fs.unlink(tmp); } catch { /* best effort: the temp file may not exist */ }
    throw err;
  }
}

/** True when a line starts with `## Page <digit>` (Docling page marker). Plain scan: no document-sized regex. */
function hasPageMarkerLine(md: string): boolean {
  const needle = '## Page ';
  let i = md.indexOf(needle);
  while (i !== -1) {
    const atLineStart = i === 0 || md.charCodeAt(i - 1) === 10;
    const next = md.charCodeAt(i + needle.length);
    if (atLineStart && next >= 48 && next <= 57) return true;
    i = md.indexOf(needle, i + needle.length);
  }
  return false;
}

/** Gear-row category labels that route the row to another category (lowercased label, or its first segment). */
const GEAR_ROUTING_MAP: Readonly<Record<string, ValidCategory>> = Object.freeze(Object.assign(Object.create(null), {
  // Cyberware — top-level and all CPR subtype labels
  'cyberware':   'cyberware',
  'cyber ware':  'cyberware',
  'cybernetics': 'cyberware',
  'implant':     'cyberware',
  'implants':    'cyberware',
  'neuralware':  'cyberware',
  'chipware':    'cyberware',
  'cyberoptics': 'cyberware',
  'cybereye':    'cyberware',
  'cyberaudio':  'cyberware',
  'cyberarm':    'cyberware',
  'cyberleg':    'cyberware',
  'cyberlimbs':  'cyberware',
  'borgware':    'cyberware',
  'fashionware': 'cyberware',
  // Armor
  'armor':       'armor',
  'body armor':  'armor',
  'armour':      'armor',
  // Weapons
  'weapon':      'weapons',
  'weapons':     'weapons',
  // Fashion
  'fashion':     'fashion',
  'clothing':    'fashion',
  'apparel':     'fashion',
  // Programs — includes software, ICE, and Cyberdeck Hardware/Deck items
  'program':          'programs',
  'programs':         'programs',
  'software':         'programs',
  'ice':              'programs',
  'black ice':        'programs',
  'cyberdeck':          'programs',
  'cyberdeck hardware': 'programs',
  'demon':              'programs',
  // Vehicles
  'vehicle':     'vehicles',
  'vehicles':    'vehicles',
  'ground vehicle': 'vehicles',
  'av':          'vehicles',
  'motorcycle':  'vehicles',
  'boat':        'vehicles',
  'aircraft':    'vehicles',
  'nomad vehicle': 'vehicles',
}));

const GEAR_LABEL_PROTO_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Category a gear row's own LLM label routes it to: the exact lowercased label, else its first segment before `-`/`/`
 * (e.g. "Cyberware - Cyberaudio" -> cyberware). `proto` marks a prototype-pollution label (never looked up).
 */
function gearLabelTarget(item: unknown): { proto: boolean; target: ValidCategory | undefined } {
  const raw = isPlainObject(item) && typeof item.category === 'string' ? item.category : '';
  const key = raw.trim().toLowerCase();
  const fallbackKey = key.split(/[-\/]/)[0].trim();
  if (GEAR_LABEL_PROTO_KEYS.has(key) || GEAR_LABEL_PROTO_KEYS.has(fallbackKey)) return { proto: true, target: undefined };
  return { proto: false, target: GEAR_ROUTING_MAP[key] ?? GEAR_ROUTING_MAP[fallbackKey] };
}

/** Cyberware words in a gear row's label (#357), word-bounded so "Climbing Gear" or "Audio" do not match. */
const CYBERWARE_LABEL_RE = /\b(cyber\w*|neural\w*|chip\w*|implants?|fashionware|borgware|options?|internal|external|speedware|limbs?)\b/i;
const CYBERWARE_TYPES: readonly unknown[] = CYBERWARE_SCHEMA.properties.type.enum;

/**
 * #357 (owner decision): a gear row that shares its name only with cyberware rows is a different item (the Master Gear
 * List sells a 500eb Bug Detector, cyberaudio a 100eb one) when its own label and fields say gear: a non-empty,
 * non-prototype label that routes nowhere and has no cyberware word, and no cyberware fields. Any cyberware signal ->
 * false (the row is the cyberware item read from a cyberware section and is dropped).
 */
function isGearSideOfCyberwareName(item: unknown): boolean {
  if (!isPlainObject(item) || typeof item.category !== 'string' || item.category.trim() === '') return false;
  const label = gearLabelTarget(item);
  if (label.proto || label.target !== undefined) return false;
  if (CYBERWARE_LABEL_RE.test(item.category)) return false;
  if ('install' in item || typeof item.humanity_loss === 'string' || CYBERWARE_TYPES.includes(item.type)) return false;
  return inferCategoryFromFields(item) !== 'cyberware';
}

/** #357 claims: gearClaimKey (and a programs row's canonical deck key) -> claimant categories, COSTED_CATEGORIES order. */
type GearClaims = Map<string, ValidCategory[]>;

/**
 * #311: the claim key is meaningNameKey without its word breaks, so a gear "DNA Lock" (read from prose) meets the programs
 * "DNALock" (the Core table prints it run together, p.369; gate run 6 kept both). Used for claims and lookups alike.
 */
function gearClaimKey(name: string): string {
  return meaningNameKey(name).replace(/\s+/g, '');
}

/**
 * Claims of every other costed (purchasable) category on gear rows, incl. ammunition and weapon-attachments. #357:
 * keyed by meaningNameKey (so a gear "Speedboats" is still the vehicles "Speedboat"); every claimant is kept, in
 * COSTED_CATEGORIES order, so "claimed only by cyberware" can be told apart. `rowsOf` gives the rows a category writes.
 */
function buildGearClaims(rowsOf: (cat: ValidCategory) => readonly unknown[] | undefined): GearClaims {
  const claimedNames: GearClaims = new Map();
  const claim = (key: string, cat: ValidCategory): void => {
    const cats = claimedNames.get(key);
    if (!cats) claimedNames.set(key, [cat]);
    else if (!cats.includes(cat)) cats.push(cat);
  };
  for (const cat of COSTED_CATEGORIES.filter(c => c !== 'gear')) {
    for (const item of rowsOf(cat) ?? []) {
      const name = (item as { name?: string }).name;
      if (typeof name !== 'string' || !name) continue;
      claim(gearClaimKey(name), cat);
      // Programs decks were renamed to their canonical name; claim that key too (it is the same string here).
      const deck = cat === 'programs' ? canonicalCyberdeckName(name) : undefined;
      if (deck) claim(gearClaimKey(deck), cat);
    }
  }
  return claimedNames;
}

/** Keeps unclaimed gear rows and gear-side rows claimed only by cyberware; drops the rest (winner = last claimant). */
function filterGearByClaims(
  rows: readonly unknown[],
  claimedNames: GearClaims,
): { kept: unknown[]; dropped: Array<{ name: string; winning_category: string }> } {
  const dropped: Array<{ name: string; winning_category: string }> = [];
  const kept = rows.filter(item => {
    const name = (item as { name?: string }).name;
    if (typeof name !== 'string' || !name) return true;
    // Claimants of the row's own key and of its canonical deck name (a gear "Cyberdeck" is the programs
    // "Cyberdeck (Standard Quality)", not only the cyberarm Cyberdeck in cyberware), in COSTED_CATEGORIES order.
    const deck = canonicalCyberdeckName(name);
    const claimants = new Set([
      ...(claimedNames.get(gearClaimKey(name)) ?? []),
      ...(deck ? claimedNames.get(gearClaimKey(deck)) ?? [] : []),
    ]);
    if (claimants.size === 0) return true;
    if ([...claimants].every(c => c === 'cyberware') && isGearSideOfCyberwareName(item)) return true;
    const winner = COSTED_CATEGORIES.filter(c => claimants.has(c)).pop()!;
    dropped.push({ name, winning_category: winner });
    return false;
  });
  return { kept, dropped };
}

/**
 * Checkpoint rows of a finished run category (epic #382 audit): this run's own answer is written before gear routing and
 * the suspicious retry, so it can lack a row the previous file held only because routing put it there. A reload over the
 * checkpoint (or a boot after a crash, then a targeted Phase B resume that drops out-of-run routes) would stale a
 * field_patch on that row for good. The checkpoint therefore also keeps every previous row whose catalog key and dedup
 * key are both absent from this run's answer. Checkpoints only; the final write is this run's merge.
 */
export function withPreviousRows(category: ValidCategory, own: unknown[], previous: readonly unknown[] | undefined): unknown[] {
  if (!previous?.length) return own;
  const keys = new Set<string>();
  const keysOf = (row: unknown): string[] => {
    const out: string[] = [];
    const item = catalogItemKey(category, row);
    if (item !== undefined) out.push(`k:${item.toLowerCase()}`);
    const dedup = dedupKey(category, row);
    if (dedup !== undefined) out.push(`d:${dedup}`);
    // #311: a previous "Cyberdeck Cyberarm Option" is the answer's renamed "Cyberdeck" (same rule as the upgrade signal)
    const name = isPlainObject(row) ? row.name : undefined;
    const deck = category === 'cyberware' && typeof name === 'string' ? canonicalCyberarmDeckName(name) : undefined;
    if (deck !== undefined) out.push(`c:${meaningNameKey(deck)}`, `c:${meaningNameKey(name as string)}`);
    else if (category === 'cyberware' && typeof name === 'string') out.push(`c:${meaningNameKey(name)}`);
    return out;
  };
  for (const row of own) for (const k of keysOf(row)) keys.add(k);
  // The first source owns a whole table (`tableOf`), so a previous table is kept only when this answer has none of it.
  const ownTables = new Set(own.map(r => tableOf(category, r)));
  const extra = previous.filter(row => {
    const table = tableOf(category, row);
    return table === undefined ? !keysOf(row).some(k => keys.has(k)) : !ownTables.has(table);
  });
  const merged = extra.length ? [...own, ...extra] : own;
  // #419: a previous role table under another slug is the same printed table when its rows say so; the collapse keeps the complete version, else the one with more rows, else the own one (own rows come first).
  return category === 'lifepath' ? canonicaliseRoleTables(merged) : merged;
}

/** One entry of a gear `dropped_routing_items` list. */
type RoutingDrop = { name: string; target: string; ajv_errors: string; original_item?: Record<string, unknown> };

/** #665: skipped services rows by `meaningNameKey`, at most MAX_MERGED_DROPS. */
type ServicesDrops = Map<string, RoutingDrop>;

/** Entries kept in a merged dropped list (#377); the public projection lists at most this many too. */
const MAX_MERGED_DROPS = 1000;

/** #395: per-entry bounds of a prior `original_item` (the admin re-extract hint reads string/number fields only). */
const ORIGINAL_ITEM_MAX_KEYS = 20;
const ORIGINAL_ITEM_MAX_BYTES = 1024;
const ORIGINAL_ITEM_KEY_RE = /^[A-Za-z0-9_]{1,50}$/;

/** #395: a prior routing drop read from the file, reduced to the RoutingDrop shape (undefined when a key field is not a string). */
export function projectRoutingDrop(e: unknown): RoutingDrop | undefined {
  if (!isPlainObject(e)) return undefined;
  const field = (k: string): unknown => (Object.hasOwn(e, k) ? e[k] : undefined);
  const name = field('name');
  const target = field('target');
  const ajvErrors = field('ajv_errors');
  if (typeof name !== 'string' || typeof target !== 'string' || typeof ajvErrors !== 'string') return undefined;
  const out: RoutingDrop = { name: name.slice(0, 200), target: target.slice(0, 50), ajv_errors: ajvErrors.slice(0, 500) };
  const orig = field('original_item');
  if (isPlainObject(orig)) {
    const item: Record<string, unknown> = Object.create(null);
    let kept = 0;
    let bytes = 0;
    for (const k of Object.keys(orig)) {
      if (kept >= ORIGINAL_ITEM_MAX_KEYS) break;
      if (KEY_DENY.has(k) || !ORIGINAL_ITEM_KEY_RE.test(k)) continue;
      const raw = orig[k];
      const v = typeof raw === 'string' ? raw.slice(0, 200) : typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
      if (v === undefined) continue;
      bytes += JSON.stringify(k).length + JSON.stringify(v).length + 2;
      if (bytes > ORIGINAL_ITEM_MAX_BYTES) break;
      item[k] = v;
      kept++;
    }
    if (kept > 0) out.original_item = item;
  }
  return out;
}

/** #395: `projectRoutingDrop` over a prior list, invalid entries dropped, at most MAX_MERGED_DROPS kept. */
export function projectRoutingDrops(drops: readonly unknown[]): RoutingDrop[] {
  const out: RoutingDrop[] = [];
  for (const e of drops) {
    const p = projectRoutingDrop(e);
    if (p) out.push(p);
    if (out.length >= MAX_MERGED_DROPS) break;
  }
  return out;
}

/**
 * #377: `{ [key]: previous entries then `added`, de-duplicated (first wins), capped }`, or `{}` when nothing is added.
 * The previous list comes from the file (snapshot entries are frozen top-level only): a non-array is treated as empty,
 * and only plain-object entries whose `keyFields` are all strings are kept. Never mutates `base` or its arrays.
 */
function mergeDrops<T extends object>(
  key: 'dropped_dedup_items' | 'dropped_routing_items',
  base: ExtractionCategoryMetadata,
  added: readonly T[],
  keyFields: readonly string[],
): Record<string, unknown[]> {
  if (added.length === 0) return {};
  const prev: unknown = (base as unknown as Record<string, unknown>)[key];
  const prior = Array.isArray(prev)
    ? prev.filter((e): e is Record<string, unknown> => isPlainObject(e) && keyFields.every(f => typeof e[f] === 'string'))
    : [];
  const seen = new Set<string>();
  const merged: unknown[] = [];
  for (const entry of [...prior, ...added] as Array<Record<string, unknown>>) {
    const k = JSON.stringify(keyFields.map(f => entry[f]));
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(entry);
    if (merged.length >= MAX_MERGED_DROPS) break;
  }
  return { [key]: merged };
}

export class GameDataExtractor {
  constructor(
    private db: DatabaseService,
    private llmClient: LLMClient,
    private vectorService?: VectorizationService,
    private gameDataService?: GameDataService,
    /** #634: the pages with stat blocks of a document's kept PDF; null without one, null for a page and a throw for all when they could not be read this time. */
    private readers: { statBlockPages?: (documentId: string) => Promise<(string | null)[] | null> } = {},
  ) {}

  /** #634: the stat blocks of the Core Rulebook's PDF; the pages are opened only for a book with their heading. */
  private async readStatBlocks(documentId: string, sourceName: string, markdown: string): Promise<{ rows: NpcStatBlockRow[]; unread: boolean }> {
    if (sourceName !== CORE_SLUG || !hasEvidence('npc-stat-blocks', markdown)) return { rows: [], unread: false };
    let pages: (string | null)[] | null;
    try {
      pages = await this.readers.statBlockPages?.(documentId) ?? null;
    } catch {
      console.warn('[GameDataExtractor] The stat block pages could not be read this time');
      return { rows: [], unread: true };
    }
    const rows = parseStatBlocks((pages ?? []).filter((p) => p !== null));
    // An unread page matters only while a block is missing: it may be on it
    return { rows, unread: pages !== null && pages.includes(null) && rows.length < CORE_STAT_BLOCK_COUNT };
  }

  /** Returns known core-rulebook item names for a category from the injected runtime catalog.
   *  Used to seed the RAG query with concrete names so semantic search is more precise.
   *  Only items with no `source` or `source === 'cyberpunk-red'` are used, capped at
   *  MAX_SEED_NAMES_PER_CATEGORY. Returns [] for vehicles (domain query alone anchors search)
   *  and when no GameDataService was injected.
   */
  private getCatalogNamesForCategory(category: ValidCategory): string[] {
    if (!this.gameDataService || category === 'vehicles') return [];
    const items = this.gameDataService.getAll()[category] as Array<Record<string, unknown>>;
    const names: string[] = [];
    for (const item of items) {
      if (names.length >= MAX_SEED_NAMES_PER_CATEGORY) break;
      if (item.source !== undefined && item.source !== 'cyberpunk-red') continue;
      if (typeof item.name === 'string' && item.name.length > 0) names.push(item.name);
    }
    return names;
  }

  /** #475 AS5: loaded catalog weapons that may be an exotic's counterpart: the same source's rows first, then Core's;
   *  never a third source. [] without an injected GameDataService. finishWeaponRows filters and caps them. */
  private weaponCandidates(sourceName: string): unknown[] {
    if (!this.gameDataService) return [];
    const all = this.gameDataService.getAll().weapons as unknown[];
    const from = (src: string) => all.filter(w => isPlainObject(w) && w.source === src);
    return sourceName === CORE_SLUG ? from(CORE_SLUG) : [...from(sourceName), ...from(CORE_SLUG)];
  }

  /**
   * Extract game data items from a staged markdown sourcebook.
   *
   * Sets game_data_status='extracting' at entry. The try/finally block guarantees
   * a terminal status on any exit path, preventing the document from getting stuck in 'extracting' state:
   * 'extraction_complete' (items found), 'no_game_data' (every category ran clean and found nothing),
   * 'extraction_failed' (nothing found and a category failed or looked suspicious), or 'error'.
   *
   * #415 LLM outage (isLlmOutage: no usable response, or the breaker skipped chunks): nothing is written (no checkpoint,
   * no final file, no stamp, no attempt count); a previous file stays byte-identical. Status: no readable previous file
   * -> 'extraction_failed' + OUTAGE_ERROR (startup Phase C retries it); a readable one -> outageKeptStatus +
   * OUTAGE_KEPT_MESSAGE. Returns `{ wrote: false, outage: true }`, otherwise `{ wrote: true, outage: false }`.
   * `error_message` is only ever replaced or cleared when it holds a game-data owned text (GD_OWNED_MESSAGES).
   *
   * @param sourcebookId - Document UUID in the documents table
   * @param stagingPath - Absolute path to the staged markdown file
   * @param targetCategories - If provided, re-extract only these categories and merge with existing JSON
   */
  async extract(
    sourcebookId: string,
    stagingPath: string,
    targetCategories?: ValidCategory[],
    expectedCategories?: Set<string>,   // stub; wired in Step 3C
    options?: {
      maxItemsPerCategory?: number;
      /** #358 startup upgrade runs and #364 startup Phase B resumes: a run category that ends `failed`, or with 0 items,
       *  keeps the snapshot's items and metadata instead of writing [] over them (an LLM outage at boot must not wipe a
       *  book). Needs a snapshot, so a full run (targetCategories undefined) ignores it. API runs leave it unset. */
      keepSnapshotOnFailure?: boolean;
      /** #608, startup upgrade runs only: `gear` is in the run for its texts alone, which need no LLM. Its rows and metadata are carried as
       *  they are, and the final merge gives them the book's own texts. */
      gearTextsOnly?: boolean;
    },
  ): Promise<ExtractOutcome> {
    const database = this.db.getDatabase();
    let finalStatus: 'extraction_complete' | 'extraction_failed' | 'no_game_data' | 'error' = 'error';
    // #415: the fixed error_message an outage records (null: a game-data owned text is cleared).
    let outageNote: string | null = null;
    // #464: the staging md hash, whether an outage over a kept file owes an md-change retry, whether such an outage
    // found the kept file already extracted from this md (no retry owed), and whether a covering run wrote the hash.
    let mdHash: string | undefined;
    let mdChanged = false;
    let mdCurrent = false;
    let wroteCurrentHash = false;

    // #464: an md-change site (rebuild commit, import, swap, enable, stale path) leaves the row 'staged'. Read through
    // a conditional UPDATE (no await before the unconditional write below, #289).
    const enteredStaged = (database
      .prepare("UPDATE documents SET game_data_status = 'extracting' WHERE id = ? AND game_data_status = 'staged'")
      .run(sourcebookId)?.changes ?? 0) === 1;
    // Mark as extracting at entry. The re-extract route also sets this atomically
    // before calling extract(), but the main pipeline relies on this write.
    database
      .prepare("UPDATE documents SET game_data_status = 'extracting' WHERE id = ?")
      .run(sourcebookId);

    try {
      // SEC: Path confinement — validate stagingPath is within the staging directory before
      // reading (A01 mitigation). Prevents arbitrary file read if caller passes unvalidated input.
      const resolvedStagingPath = path.resolve(stagingPath); // nosemgrep: path-join-resolve-traversal
      if (!resolvedStagingPath.startsWith(STAGING_DIR_RESOLVED + path.sep)) {
        throw new Error(`[GameDataExtractor] stagingPath escapes staging directory`);
      }
      const markdown = await fs.readFile(resolvedStagingPath, 'utf-8');
      mdHash = markdownFileHash(markdown);
      const sourceName = path.basename(resolvedStagingPath, '.md');
      // SEC: path.basename() strips path segments; confinement check below adds defense-in-depth (A01).
      const outputPath = path.resolve(EXPANSIONS_DIR_RESOLVED, `${sourceName}.json`); // nosemgrep: path-join-resolve-traversal
      if (!outputPath.startsWith(EXPANSIONS_DIR_RESOLVED + path.sep)) {
        throw new Error(`[GameDataExtractor] outputPath escapes expansions directory`);
      }

      // Normalize once here — all categories share the same input document.
      // Warnings are document-level artifacts collected once, not per-category.
      const { markdown: normalized, warnings: normWarnings } = normalizeDoclingMarkdown(markdown);

      const gearTextsOnly = options?.gearTextsOnly === true && targetCategories?.includes('gear') === true;
      const categories = (targetCategories ?? VALID_CATEGORIES).filter(c => !(gearTextsOnly && c === 'gear'));
      const runCategories = new Set<ValidCategory>(categories);
      const itemCap = Math.max(1, Math.floor(options?.maxItemsPerCategory ?? MAX_ITEMS_PER_CATEGORY));
      const capFor = (cat: ValidCategory) => (cat === 'lifepath' ? Math.max(itemCap, LIFEPATH_MIN_ITEM_CAP) : itemCap);

      // Targeted re-extract: read + shape-validate the existing file ONCE, before any worker or write.
      // Untouched categories (items and metadata) come only from this frozen snapshot, in checkpoints
      // and in the final merge. Only ENOENT means "no file yet"; any other failure throws here.
      const snapshot = targetCategories ? await readExpansionSnapshot(outputPath, sourceName) : null;
      if (gearTextsOnly && !snapshot) throw new Error('[GameDataExtractor] no previous file for a run that only reads texts');
      const prevMeta = snapshot?.metadata ?? {};
      // Categories this run does not extract but keeps from the snapshot. Their metadata is flagged
      // carried_from_snapshot and count-checked against the carried items at every write (#281).
      const carriedCategories: ReadonlySet<string> = new Set(
        snapshot ? VALID_CATEGORIES.filter(c => !runCategories.has(c) && (prevMeta[c] || snapshot.items[c])) : [],
      );
      // Checkpoints only: rows of the previous file for categories not finished yet. A full run reads the file too (same
      // limits; unreadable means no rows, as before), because a reload during the run overlays the checkpoint and marks
      // a field_patch whose row is missing stale for good. Nothing else in a full run reads it.
      const checkpointBase = snapshot ?? (targetCategories ? null : await readExpansionSnapshot(outputPath, sourceName).catch(() => null));
      // #358: a run category that failed (whole or some chunks), or came back empty, over a non-empty snapshot keeps the
      // snapshot's items and metadata in upgrade runs; the same rule in every checkpoint and the final merge.
      const isUnread = (r: CategoryResult | undefined): boolean => r?.metadata.suspicious_reason === SUSPICIOUS_REASON_STAT_BLOCKS_UNREAD;
      const failedResult = (r: CategoryResult): boolean => r.metadata.status === 'failed' || (r.metadata.failed_chunks ?? 0) > 0;
      // Epic #361 (C1/C2): the decision is taken from the category's OWN answer when the worker (or the auto-retry)
      // records it, i.e. before gear dedup and routing touch catResults, so a row routed in from gear never makes a
      // failed or empty category count as answered. Checkpoints, gear claims, routing and the final merge all read it.
      const ownOutcome = new Map<ValidCategory, { keep: boolean; failed: boolean }>();
      const recordOutcome = (cat: ValidCategory, r: CategoryResult): void => {
        const failed = failedResult(r);
        ownOutcome.set(cat, {
          // #634: pages that could not be read this time never cost the rows of an earlier run. A full run has no snapshot: it starts from
          // nothing, since the earlier rows can be of another edition, and the next starts read the pages again.
          keep: (isUnread(r) || (!!options?.keepSnapshotOnFailure && (failed || r.items.length === 0))) && (snapshot?.items[cat]?.length ?? 0) > 0,
          failed,
        });
      };
      const keepsSnapshot = (cat: ValidCategory): boolean => runCategories.has(cat) && ownOutcome.get(cat)?.keep === true;

      // Initialise category progress counters so the frontend can show N/total in real time.
      const total = categories.length;
      let done = 0;
      database
        .prepare('UPDATE documents SET extraction_categories_done = 0, extraction_categories_total = ? WHERE id = ?')
        .run(total, sourcebookId);

      // Sliding-window pool: cap concurrent category LLM calls to CATEGORY_CONCURRENCY.
      // All categories firing simultaneously causes CLI subprocesses to be SIGTERMed
      // (exit 143) under resource pressure. Two concurrent workers keep throughput high
      // while staying within the per-process budget.
      // Partial failures remain first-class: each category increments the done counter
      // immediately on completion (success or fail) so the progress bar reflects real work.
      const CATEGORY_CONCURRENCY = 2;
      const catResults: Partial<Record<ValidCategory, CategoryResult>> = {};
      // #415: the breaker is on for every run; an outage run writes nothing (supersedes the #376 rule).
      const llmRun: LlmRunCalls = { attempted: 0, responded: 0, rejected: 0, skipped: 0, tripped: false };
      const catIter = categories[Symbol.iterator]();

      // Per-category checkpoint writes for crash recovery (Phase B in server.ts).
      // Serialised via promise chain to prevent concurrent read-merge-write races
      // when CATEGORY_CONCURRENCY > 1. Each completed category is flushed to the
      // expansion JSON immediately so Phase B can resume from the last checkpoint
      // rather than starting over. The final authoritative write (below) still
      // overwrites checkpoints with dedup/routing applied.
      //
      // NOTE: Checkpoints written here are pre-dedup and pre-routing. A crash after gear completes but before the
      // final write leaves gear unrouted, and Phase B keeps it so (a manual re-extract routes it). A finished category
      // also keeps the previous file's rows its own answer lacks (withPreviousRows), so a row only routing adds is
      // never missing from a checkpoint; a crash-resumed run can therefore keep previous rows the new run dropped.
      // #377: gear kept from the snapshot is deduped (and this run's routing drops listed on its metadata) in the
      // final merge only, never here: a checkpoint cannot know the claims and must not show gear emptier than the file.
      // The snapshot freeze is top-level only, so the previous drop lists are validated before they are merged.
      let checkpointChain: Promise<void> = Promise.resolve();

      const writeCheckpoint = (cat: ValidCategory): void => {
        // Build a fresh checkpoint object from the frozen snapshot + this run's catResults (no disk
        // read: writes are serialised via checkpointChain). Categories outside this run keep their
        // snapshot items and metadata; this run's categories carry metadata only once completed, so
        // Phase B (status !== 'success') re-extracts the unfinished ones after a crash.
        checkpointChain = checkpointChain.then(async () => {
          // #415 (B1): evaluated when the write runs. Before the first answer a checkpoint would hold table rows only
          // (the half catalog of #415); an outage run writes nothing at all.
          if (isLlmOutage(llmRun) || llmRun.responded === 0) return;
          try {
            const ckpt = emptyExpansion(snapshot?.sourcebook ?? sourceName);
            const meta: Record<string, unknown> = {};
            const carried = new Set(carriedCategories);
            for (const c of VALID_CATEGORIES) {
              const done = runCategories.has(c) ? catResults[c] : undefined;
              if (done && keepsSnapshot(c)) {
                ckpt[c] = [...(snapshot?.items[c] ?? [])];
                if (prevMeta[c]) meta[c] = prevMeta[c];
                carried.add(c);
              } else if (done) {
                ckpt[c] = withPreviousRows(c, this.stripConfidence(done.items), checkpointBase?.items[c]);
                meta[c] = done.metadata;
              } else {
                ckpt[c] = [...(checkpointBase?.items[c] ?? [])];
                if (!runCategories.has(c) && prevMeta[c]) meta[c] = prevMeta[c];
              }
            }
            meta.extracted_at = new Date().toISOString();
            // #358: a checkpoint keeps the file's OLD stamps (never the new UPGRADE_VERSION), so a crash before the final
            // write neither marks the upgrade done nor turns it into a full re-normalization at the next boot.
            if (snapshot?.normalizationVersion !== undefined) meta.normalization_version = snapshot.normalizationVersion;
            if (snapshot?.upgradeVersion !== undefined) meta.upgrade_version = snapshot.upgradeVersion;
            if (snapshot?.upgradeAttempts) meta.upgrade_attempts = { ...snapshot.upgradeAttempts };
            // #464: a checkpoint is never a covering run: it carries the previous file's md hash (absent stays absent).
            if (checkpointBase?.sourceMdHash) meta.source_md_hash = checkpointBase.sourceMdHash;
            ckpt.extraction_metadata = meta as unknown as ExtractionMetadata;
            reconcileExpansionMetadata(ckpt, { carried });
            const json = JSON.stringify(ckpt);
            const bytes = Buffer.byteLength(json, 'utf8');
            if (bytes > MAX_EXPANSION_FILE_BYTES) { // never write an oversized file; #395: never trimmed either (#359 rule)
              console.warn('[GameDataExtractor] Checkpoint for %s not written: %d bytes, over the %d-byte cap; previous file kept', // nosemgrep: unsafe-formatstring
                cat, bytes, MAX_EXPANSION_FILE_BYTES);
              return;
            }
            await fs.mkdir(path.dirname(outputPath), { recursive: true });
            await writeFileAtomic(outputPath, json);
          } catch { /* non-fatal — final write at end of extract() is authoritative */ }
        });
      };

      const categoryWorker = async () => {
        for (const cat of catIter) {
          try {
            const statBlocks = cat === 'npc-stat-blocks' ? await this.readStatBlocks(sourcebookId, sourceName, normalized) : undefined;
            const result = await this.extractCategory(cat, normalized, sourceName, capFor(cat), markdown, llmRun,
              undefined, undefined, undefined, undefined, undefined, undefined, statBlocks);
            try {
              // #415 (B2): validation calls are not counted by llmRun, so they run only once the run is stably not an
              // outage (an outage would spend one CLI spawn per checked field). A category finishing before the run's
              // first answer gets no validation_warnings (best-effort data).
              if (llmRun.responded > 0 && llmRun.skipped === 0) {
                const warnings = await this.validateExtractedItems(cat, result.items, sourcebookId, sourceName);
                if (warnings.length > 0) result.metadata.validation_warnings = warnings;
              }
            } catch (err) {
              console.warn(`[GameDataExtractor] validateExtractedItems failed for ${sanitizeLog(cat)}, continuing without validation:`, // nosemgrep: unsafe-formatstring
                err instanceof Error ? sanitizeLog(err.message.slice(0, 200)) : sanitizeLog(String(err).slice(0, 200)));
            }
            catResults[cat] = result;
          } catch (err: unknown) {
            // The detail (it can carry CLI output) goes to the server log only; the persisted metadata is served
            // unauthenticated by /status and /extraction-summary, so it holds fixed text (#285).
            console.warn('[GameDataExtractor] Category extraction failed for %s:', sanitizeLog(cat), // nosemgrep: unsafe-formatstring
              err instanceof Error ? sanitizeLog(err.message.slice(0, 200)) : sanitizeLog(String(err).slice(0, 200)));
            catResults[cat] = { metadata: { status: 'failed', count: 0, error: CATEGORY_EXTRACTION_FAILED }, items: [] };
          }
          recordOutcome(cat, catResults[cat]!);
          done++;
          database
            .prepare('UPDATE documents SET extraction_categories_done = ? WHERE id = ?')
            .run(done, sourcebookId);
          writeCheckpoint(cat);  // fire-and-forget checkpoint; drained before final write
        }
      };

      await Promise.all(Array.from({ length: CATEGORY_CONCURRENCY }, () => categoryWorker()));

      // #415: an LLM outage writes nothing: no merge, no file, no stamp, no attempt count. The previous file (if any)
      // stays byte-identical; the finally block writes the status and the fixed note.
      if (isLlmOutage(llmRun)) {
        console.warn('[GameDataExtractor] LLM unavailable for %s: %d attempted, %d responded, %d rejected, %d skipped; nothing written', // nosemgrep: unsafe-formatstring
          sanitizeLog(sourceName), llmRun.attempted, llmRun.responded, llmRun.rejected, llmRun.skipped);
        await checkpointChain;
        // checkpointBase: the readable previous file (a present but unusable file counts as none; it stays untouched).
        if (checkpointBase) {
          finalStatus = outageKeptStatus(checkpointBase);
          outageNote = OUTAGE_KEPT_MESSAGE;
          // #464 (A4): the kept catalog is from another md (its recorded hash differs), or from an unknown md (legacy
          // file) and this entry is an md-change site. A staged entry over a file already from this md owes nothing.
          const keptHash = checkpointBase.sourceMdHash;
          mdChanged = keptHash !== undefined ? keptHash !== mdHash : enteredStaged;
          mdCurrent = enteredStaged && keptHash === mdHash;
        } else {
          finalStatus = 'extraction_failed';
          outageNote = OUTAGE_ERROR;
        }
        return { wrote: false, outage: true };
      }

      // Auto-retry suspicious categories with Cost:/evidence-narrowed markdown (one pass, no recursion).
      const suspiciousCategories = (Object.entries(catResults) as [ValidCategory, CategoryResult][])
        // #634: stat blocks come from the PDF, so another look at the markdown finds nothing. #637: the encounter tables were read from the
        // whole text, and pieces of it would only give broken tables with more rows.
        .filter(([cat, r]) => r.metadata.status === 'suspicious' && cat !== 'npc-stat-blocks' && cat !== 'encounters' && cat !== 'role-abilities')
        .map(([cat]) => cat);

      if (suspiciousCategories.length > 0) {
        // B1: use normalized (pre-processed) markdown, not raw — retries must operate on clean text.
        const retryLines = normalized.split('\n');
        // Anchor lines = Cost: lines ∪ evidence lines of suspicious evidence categories (skills, injuries),
        // computed before the gate so evidence categories retry even in documents without Cost: lines.
        const anchorIndices = new Set<number>();
        retryLines.forEach((line, i) => { if (line.includes('Cost:')) anchorIndices.add(i); });
        for (const cat of suspiciousCategories) {
          for (const i of evidenceLineIndices(cat, retryLines)) anchorIndices.add(i);
        }

        if (anchorIndices.size > 0) {
          const included = new Set<number>();
          for (const idx of anchorIndices) {
            for (
              let i = Math.max(0, idx - SUSPICIOUS_RETRY_CONTEXT_LINES);
              i <= Math.min(retryLines.length - 1, idx + SUSPICIOUS_RETRY_CONTEXT_LINES);
              i++
            ) {
              included.add(i);
            }
          }
          const narrowed = [...included].sort((a, b) => a - b).map((i) => retryLines[i]).join('\n');

          for (const cat of suspiciousCategories) {
            // A throwing retry must never abort extract(): keep the first pass, flag it, continue.
            try {
              const context = await this.buildRagAugmentedContext(cat, narrowed, sourcebookId, sourceName);
              const retry = await this.extractCategory(cat, context, sourceName, capFor(cat), undefined, llmRun,
                cat === 'fashion' ? (catResults.fashion?.fashionTrend ?? new Map()) : undefined,
                cat === 'gear' ? catResults.gear?.servicesDrops : undefined,
                cat === 'skills' ? catResults.skills?.skillTexts : undefined,
                cat === 'cyberware' ? catResults.cyberware?.chipTiers : undefined,
                cat === 'cyberware' ? catResults.cyberware?.cyberwareTexts : undefined,
                cat === 'weapons' ? catResults.weapons?.weaponFacts : undefined,
                undefined,
                cat === 'weapon-attachments' ? catResults['weapon-attachments']?.clipChart : undefined);
              if (cat === 'lifepath' && sourceName === CORE_SLUG) {
                catResults[cat] = mergeCoreLifepathRetry(catResults[cat]!, retry);
                catResults[cat]!.metadata.auto_retried = true;
              } else if (retryWins(cat, retry, catResults[cat]!)) {
                retry.metadata.auto_retried = true; // flag retry even on success
                catResults[cat] = retry;            // retry succeeded — replace result
              } else {
                catResults[cat]!.metadata.auto_retried = true; // retry failed — flag it
              }
            } catch (err) {
              catResults[cat]!.metadata.auto_retried = true;
              console.warn(`[GameDataExtractor] Retry failed for ${sanitizeLog(cat)}, keeping first pass:`, // nosemgrep: unsafe-formatstring
                err instanceof Error ? sanitizeLog(err.message.slice(0, 200)) : 'unknown');
            }
            recordOutcome(cat, catResults[cat]!); // still the category's own answer (gear dedup/routing run below)
          }
        }
      }

      // Cross-category deduplication: remove items from 'gear' that were already
      // captured by a more specific category. Supplements often have broad gear
      // tables that include weapons/armor/programs — both extractors pick them up.
      // The specific extractor wins; gear keeps the rest.
      // #665: names of the rows this run took out of gear (claimed or routed); they are listed or kept elsewhere.
      const leftGear: unknown[] = [];
      if (catResults.gear && catResults.gear.items.length > 0) {
        // Epic #361 (C2): a category kept from the snapshot writes the snapshot rows, so those are what it claims.
        const claimedNames = buildGearClaims(c => (keepsSnapshot(c) ? snapshot?.items[c] : catResults[c]?.items));
        if (claimedNames.size > 0) {
          const before = catResults.gear.items.length;
          const { kept, dropped: dedupDropped } = filterGearByClaims(catResults.gear.items, claimedNames);
          catResults.gear.items = kept;
          leftGear.push(...dedupDropped);
          const removed = before - catResults.gear.items.length;
          if (removed > 0) {
            catResults.gear.metadata = {
              ...catResults.gear.metadata,
              count: catResults.gear.items.length,
              ...(dedupDropped.length > 0 ? { dropped_dedup_items: dedupDropped } : {}),
            };
            console.log(`[GameDataExtractor] Cross-category dedup: removed ${removed} item(s) from gear for ${sanitizeLog(sourceName)}`);
          }
        }
      }

      // Category-label routing: move gear items to their correct bucket based on
      // the LLM's own 'category' field. This handles items that appear in gear
      // tables of supplements but belong to a dedicated category (e.g. Cyberware,
      // Armor, Program, Vehicle). Name-dedup above is a secondary filter; routing
      // is the primary mechanism for correctly categorized LLM output.
      // #377: this run's routing drops, kept for the gear metadata copy when gear itself is kept from the snapshot.
      let gearRoutingDrops: RoutingDrop[] = [];
      if (catResults.gear && catResults.gear.items.length > 0) {
        const routingDrops: RoutingDrop[] = [];
        const remainingGear: unknown[] = [];
        let armorCoversInferred = false;
        let routedSetArmor = false;
        let routedFashionTrend = false;
        // #261: names of every parsed programs table row (valid or dropped). The table owns a program's stats, so a
        // gear row of that name is never routed in; computed once, on the first row routed to programs.
        let programTableKeys: Set<string> | undefined;
        let routedCatalogCandidates: unknown[] | undefined; // #475: loaded catalog candidates, read once per routing pass
        const routedUnverified: string[] = [];
        // #475 (A3, S4, C4): derived fields and unresolved counterpart names of the routed weapon rows that were kept
        const routedWeaponFields: string[] = [];
        const routedUnresolved: string[] = [];
        for (const item of catResults.gear.items) {
          // Exact label first, then its first segment (gearLabelTarget); a prototype-pollution label keeps the row in
          // gear. If no label match, field-presence inference acts as a second layer.
          const label = gearLabelTarget(item);
          if (label.proto) {
            remainingGear.push(item);
            continue;
          }
          const labelTarget = label.target;
          const fieldTarget = inferCategoryFromFields(item as Record<string, unknown>);
          // labelTarget wins when defined (including explicit 'gear' as a stay-in-gear signal).
          // fieldTarget only fires when labelTarget is absent (no recognisable category label).
          const target = (labelTarget !== undefined ? labelTarget : fieldTarget) ?? null;
          if (target && target !== 'gear') {
            leftGear.push(item);
            const itemName = typeof (item as Record<string, unknown>).name === 'string'
              ? (item as Record<string, unknown>).name as string
              : 'unknown';
            // Preserve sanitized original item so the re-extract LLM has context (e.g. original category label).
            // Built from the row as the gear pass produced it, never from the normalised copy (#282).
            const buildOriginalItem = (): Record<string, unknown> => {
              const originalItem: Record<string, unknown> = {};
              for (const k of Object.keys(item as Record<string, unknown>)) {
                if (!GEAR_LABEL_PROTO_KEYS.has(k)) originalItem[k] = (item as Record<string, unknown>)[k];
              }
              return originalItem;
            };

            // A targeted run discards a bucket for a category it does not extract (final merge), so a row routed
            // there would vanish. List it with a reason instead (#282). Full runs hold every category: no effect.
            if (!runCategories.has(target)) {
              routingDrops.push({ name: itemName, target, ajv_errors: 'target category not in this run', original_item: buildOriginalItem() });
              console.log(`[GameDataExtractor] Gear-routed item '${sanitizeLog(itemName)}' not kept: ${target} is not part of this run`);
              continue;
            }
            // Epic #361 (C1): a category kept from the snapshot (its own answer failed or was empty) writes the snapshot
            // rows only. A row routed into it is dropped and listed, never added: adding it would either replace the
            // good rows or mix one fresh row into the previous answer; the next successful run routes it again.
            if (keepsSnapshot(target)) {
              routingDrops.push({ name: itemName, target, ajv_errors: 'target category kept from the previous file', original_item: buildOriginalItem() });
              console.log(`[GameDataExtractor] Gear-routed item '${sanitizeLog(itemName)}' not kept: ${target} keeps its previous items`);
              continue;
            }

            // Armor needs `covers`, which the gear schema leaves optional: infer it from the row's name (#282).
            let candidate: unknown = item;
            let coversInferred = false;
            let fashionTrendPending = false;
            let weaponFinish: ReturnType<typeof finishWeaponRows> | undefined;
            if (target === 'armor') {
              const normalized = normalizeRoutedArmor(item as Record<string, unknown>);
              if (normalized.dropReason) {
                routingDrops.push({ name: itemName, target, ajv_errors: normalized.dropReason, original_item: buildOriginalItem() });
                console.log(`[GameDataExtractor] Gear-routed item '${sanitizeLog(itemName)}' dropped: shield row without hp`);
                continue;
              }
              // #379: the same Bodyweight Suit set rule as an extracted armor row
              const setRule = deriveFields('armor', [normalized.item]);
              candidate = setRule.items[0];
              coversInferred = normalized.coversInferred;
              routedSetArmor ||= setRule.derivedFields.length > 0;
            } else if (target === 'fashion' && catResults.fashion?.tableOwned) {
              // #257: the gear pass can read the fashion price table too and name a style from a descriptor word;
              // the table already holds every style x slot row.
              routingDrops.push({ name: itemName, target, ajv_errors: FASHION_OWNED_BY_TABLE, original_item: buildOriginalItem() });
              console.log(`[GameDataExtractor] Gear-routed item '${sanitizeLog(itemName)}' dropped: ${FASHION_OWNED_BY_TABLE}`);
              continue;
            } else if (target === 'fashion') {
              // #476 R-A6: the run's Fashion Trend map (parsed once by the fashion pass), never a reparse
              const trend = catResults.fashion?.fashionTrend;
              if (trend && trend.size > 0) {
                const applied = applyFashionTrend([item], trend);
                candidate = applied.rows[0];
                fashionTrendPending = applied.applied;
              }
            } else if (target === 'programs') {
              programTableKeys ??= new Set(this.parseTableItems(normalized, 'programs')
                .map(programKey).filter((k): k is string => k !== undefined));
              const routedKey = programKey(item);
              if (routedKey !== undefined && programTableKeys.has(routedKey)) {
                routingDrops.push({ name: itemName, target, ajv_errors: PROGRAM_OWNED_BY_TABLE, original_item: buildOriginalItem() });
                console.log(`[GameDataExtractor] Gear-routed item '${sanitizeLog(itemName)}' dropped: ${PROGRAM_OWNED_BY_TABLE}`);
                continue;
              }
              // #261: a routed combat program gets the same rule-derived slot_cost (PDF p.371) as an extracted one
              candidate = deriveFields('programs', [item]).items[0];
            } else if (target === 'weapons') {
              // #475 (A3): the same LLM fact strip and exotic resolution as an extracted weapon row; this run's
              // weapons first, then the loaded catalog (same source, then Core).
              routedCatalogCandidates ??= this.weaponCandidates(sourceName);
              weaponFinish = finishWeaponRows([stripLlmWeaponFacts(item)],
                [...(catResults.weapons?.items ?? []), ...routedCatalogCandidates]);
              candidate = withWeaponFacts(weaponFinish.rows, catResults.weapons?.weaponFacts ?? new Map(),
                [...(catResults.weapons?.items ?? []), ...routedCatalogCandidates])[0];
            }

            // Ensure target bucket exists in catResults
            if (!catResults[target]) {
              catResults[target] = { metadata: { status: 'success', count: 0 }, items: [] };
            }
            // SEC: Re-validate against destination schema before accepting the routed item.
            // Resolves security findings #1 and #3 from issue-94 review. Category field
            // is now declared as optional on all destination schemas so it does not cause
            // false rejections. Items failing destination validation are dropped — #146
            // provides the remediation path for recovering these items via audit.
            const destValidate = VALIDATORS[target];
            if (passesSchema(target, candidate)) {
              catResults[target]!.items.push(candidate);
              if (coversInferred) armorCoversInferred = true;
              if (fashionTrendPending) routedFashionTrend = true;
              // #261 LOW (A08): a routed program never matches a table row (dropped above), so its stats are LLM-only
              if (target === 'programs' && hasStats(candidate)) routedUnverified.push(itemName.slice(0, MAX_METADATA_NAME_CHARS));
              if (weaponFinish) {
                routedWeaponFields.push(...weaponFinish.derivedFields);
                routedUnresolved.push(...weaponFinish.unresolvedNames);
              }
            } else {
              // Ajv errors, or the fixed guard text when only the shared guard failed (#261, #475)
              // (routing never targets lifepath, so programs and weapons are the targets with a guard)
              const ajvErrors = destValidate(candidate)
                ? (target === 'weapons' ? WEAPONS_GUARD_ERROR : PROGRAMS_GUARD_ERROR)
                : (destValidate.errors ?? []).map(e => `${e.instancePath || '(root)'} ${e.message}`).join('; ');
              routingDrops.push({ name: itemName, target, ajv_errors: ajvErrors.slice(0, 500), original_item: buildOriginalItem() });
              console.log(`[GameDataExtractor] Gear-routed item '${sanitizeLog(itemName)}' dropped: failed ${target} schema`);
            }
          } else {
            remainingGear.push(item);
          }
        }

        gearRoutingDrops = routingDrops;
        const routedCount = catResults.gear.items.length - remainingGear.length;
        // Always update gear items + metadata (routing loop always produces remainingGear)
        catResults.gear.items = remainingGear;
        catResults.gear.metadata = {
          ...catResults.gear.metadata,
          count: remainingGear.length,
          ...(routingDrops.length > 0 ? { dropped_routing_items: routingDrops.slice(0, MAX_MERGED_DROPS) } : {}),
        };
        if (routedUnverified.length > 0 && catResults.programs) {
          const listed = catResults.programs.metadata.unverified_stats_names ?? [];
          const merged = [...listed, ...routedUnverified].slice(0, MAX_METADATA_NAMES);
          catResults.programs.metadata = { ...catResults.programs.metadata, unverified_stats_names: merged };
        }
        // #475 (C4, S4): routed weapon derived fields are merged (deduped); unresolved names merged, then capped.
        if ((routedWeaponFields.length > 0 || routedUnresolved.length > 0) && catResults.weapons) {
          const meta = catResults.weapons.metadata;
          const existing = meta.derived_fields ?? [];
          const fields = [...existing, ...[...new Set(routedWeaponFields)].filter(f => !existing.includes(f))];
          const names = [...(meta.unresolved_counterpart_names ?? []), ...routedUnresolved].slice(0, MAX_METADATA_NAMES);
          catResults.weapons.metadata = {
            ...meta,
            ...(fields.length > 0 ? { derived_fields: fields } : {}),
            ...(names.length > 0 ? { unresolved_counterpart_names: names } : {}),
          };
        }
        // #476: trend words set on a routed fashion row are announced like the fashion pass's own.
        if (routedFashionTrend && catResults.fashion) {
          const existing = catResults.fashion.metadata.derived_fields ?? [];
          if (!existing.includes('style_descriptors')) {
            catResults.fashion.metadata = { ...catResults.fashion.metadata, derived_fields: [...existing, 'style_descriptors'] };
          }
        }
        // Zones set in code (not read from the source) are announced like the other derived fields (#282).
        if ((armorCoversInferred || routedSetArmor) && catResults.armor) {
          const existing = catResults.armor.metadata.derived_fields ?? [];
          const added = routedSetArmor ? ['covers', 'is_set'] : ['covers'];
          catResults.armor.metadata = {
            ...catResults.armor.metadata,
            derived_fields: [...existing, ...added.filter(f => !existing.includes(f))],
          };
        }
        if (routedCount > 0) {
          // Update routed-to buckets' metadata counts. Routing (GEAR_ROUTING_MAP, inferCategoryFromFields)
          // never targets skills, critical-injuries, ammunition or weapon-attachments, so this list
          // intentionally stays at the 6 possible destinations.
          for (const cat of ['cyberware', 'armor', 'weapons', 'fashion', 'programs', 'vehicles'] as ValidCategory[]) {
            if (catResults[cat]) {
              catResults[cat]!.metadata = {
                ...catResults[cat]!.metadata,
                count: catResults[cat]!.items.length,
              };
            }
          }
          console.log(`[GameDataExtractor] Category-label routing: moved ${routedCount} item(s) from gear for ${sanitizeLog(sourceName)}`);
        }
      }

      // #665: the skipped services rows, without a name the catalog or another list of this run already holds.
      const servicesDrops = catResults.gear?.servicesDrops;
      const servicesFor = (gearRows: readonly unknown[]): RoutingDrop[] => {
        if (!servicesDrops) return [];
        const held = new Set<string>();
        for (const row of [...gearRows, ...leftGear]) {
          if (isPlainObject(row) && typeof row.name === 'string') held.add(meaningNameKey(row.name));
        }
        return [...servicesDrops].filter(([key]) => !held.has(key)).map(([, drop]) => drop);
      };
      if (catResults.gear && servicesDrops && !keepsSnapshot('gear')) {
        const drops = [...gearRoutingDrops, ...servicesFor(catResults.gear.items)].slice(0, MAX_MERGED_DROPS);
        if (drops.length > 0) catResults.gear.metadata = { ...catResults.gear.metadata, dropped_routing_items: drops };
      }

      // #377: gear kept from the snapshot (final merge only; checkpoints keep the snapshot rows as they are). Its rows
      // are deduped against the rows this run's FRESH costed categories write (after routing); kept categories do not
      // claim, since both are the previous file's rows (an outage leaves gear identical). This run's routing drops and
      // the dedup drops are listed on a NEW metadata object (prevMeta entries are frozen top-level only, never mutated).
      let keptGear: { items: unknown[]; metadata: ExtractionCategoryMetadata } | undefined;
      if (keepsSnapshot('gear')) {
        const claims = buildGearClaims(c => (runCategories.has(c) && !keepsSnapshot(c) ? catResults[c]?.items : undefined));
        const { kept, dropped } = filterGearByClaims(snapshot?.items.gear ?? [], claims);
        const listed = [...gearRoutingDrops, ...servicesFor(kept)];
        if (dropped.length > 0 || listed.length > 0) {
          const base: ExtractionCategoryMetadata = prevMeta.gear ?? { status: 'failed', count: 0 };
          keptGear = {
            items: kept,
            metadata: {
              ...base,
              // Only when kept rows were removed; otherwise base.count stays, so the reconcile below still records a
              // stale count in count_corrected_from.
              ...(dropped.length > 0 ? { count: kept.length } : {}),
              ...mergeDrops('dropped_dedup_items', base, dropped, ['name', 'winning_category']),
              ...mergeDrops('dropped_routing_items', base, listed, ['name', 'target', 'ajv_errors']),
            } as ExtractionCategoryMetadata,
          };
          console.log(`[GameDataExtractor] Kept gear for ${sanitizeLog(sourceName)}: removed ${dropped.length} row(s) by dedup, listed ${listed.length} routing drop(s)`);
        }
      }

      // Final merge. Targeted runs seed untouched categories from the frozen snapshot (never re-read).
      // Only this run's categories take catResults; a bucket created by gear routing for a category
      // outside this run is ignored, and that category keeps its snapshot items and prevMeta.
      // IMPORTANT: Output uses flat top-level keys — GameDataService.loadAll() checks
      // `if (key in parsed)` at the top level. A nested "categories" wrapper silently
      // produces zero items.
      const expansion = emptyExpansion(snapshot?.sourcebook ?? sourceName);
      if (snapshot?.version) expansion.version = snapshot.version;
      const metaByCategory: Record<string, ExtractionCategoryMetadata> = {};
      const finalCarried = new Set<string>(carriedCategories);
      // Needed upgrade categories kept from the snapshot because the run failed them: the stamp is withheld for these.
      let upgradeCarriedForFailure = false;
      for (const cat of VALID_CATEGORIES) {
        let result = runCategories.has(cat) ? catResults[cat] : undefined;
        // #358: an upgrade run never writes [] or a partial answer over a category's good items; it keeps the snapshot
        // copy. A category that failed (whole or some chunks), or came back empty over a non-empty snapshot, keeps it
        // (decided from its own answer, before gear routing: epic #361 C1).
        if (result && keepsSnapshot(cat)) {
          console.warn('[GameDataExtractor] Upgrade run: %s failed or found no items; keeping the previous items', cat);
          if (ownOutcome.get(cat)?.failed && snapshot?.needs.includes(cat)) upgradeCarriedForFailure = true;
          result = undefined;
          finalCarried.add(cat);
        }
        const keptGearHere = cat === 'gear' && !result ? keptGear : undefined;
        expansion[cat] = result ? this.stripConfidence(result.items) : keptGearHere ? keptGearHere.items : [...(snapshot?.items[cat] ?? [])];
        if (cat === 'gear' && (!targetCategories || targetCategories.includes('gear'))) expansion.gear = withGearTexts(expansion.gear as unknown[], normalized); // #608
        const meta = result?.metadata ?? keptGearHere?.metadata ?? prevMeta[cat];
        if (meta) {
          metaByCategory[cat] = meta;
        } else if (!LATE_EVIDENCE_CATEGORIES.has(cat)) {
          metaByCategory[cat] = { status: 'failed', count: 0 };
        } else if (!hasEvidence(cat, normalized)) {
          // T1-A1: a file from before a late category existed (lifepath #260, situational-modifiers #468), outside this
          // run: a book without its evidence has none (success/0); one with evidence gets no entry until a run extracts
          // it (never a made-up `failed`).
          metaByCategory[cat] = { status: 'success', count: 0 };
        }
      }

      // #358: stamp only when this run covers what the file still needed (snapshot.needs, without the attempt cap, #376)
      // and none of it was kept because it failed (the next boot retries that); otherwise keep the file's own value.
      // #634: neither is a file stamped whose stat block pages could not be read and that has none from before.
      const unread = isUnread(catResults['npc-stat-blocks']) && !keepsSnapshot('npc-stat-blocks');
      const stamped = !unread && (!targetCategories || (!upgradeCarriedForFailure && (snapshot?.needs ?? []).every(c => runCategories.has(c) || (gearTextsOnly && c === 'gear'))));
      const coversAll = !targetCategories || VALID_CATEGORIES.every(c => runCategories.has(c));
      // Epic #361 (C3): a run whose stamp is withheld for a failure counts one attempt at this UPGRADE_VERSION (an
      // older version's count restarts at 1); upgradeCategories stops automatic runs at UPGRADE_MAX_ATTEMPTS.
      // #376: a run in which no LLM extraction call returned a response (CLI outage: every complete() rejected) still
      // withholds the stamp but counts no attempt, so the next boot retries.
      // #415: an outage run returned above, so this is false here; kept as the one shared rule.
      const llmOutage = isLlmOutage(llmRun);
      if (upgradeCarriedForFailure && llmOutage) {
        console.warn('[GameDataExtractor] Upgrade run for %s: no LLM response (%d calls); attempt not counted', // nosemgrep: unsafe-formatstring
          sanitizeLog(sourceName), llmRun.attempted);
      }
      const prevAttempts = snapshot?.upgradeAttempts;
      const upgradeAttempts = stamped ? undefined
        : (upgradeCarriedForFailure || unread) && !llmOutage
          ? { version: UPGRADE_VERSION, count: (prevAttempts?.version === UPGRADE_VERSION ? prevAttempts.count : 0) + 1 }
          : prevAttempts && { ...prevAttempts };
      // normalization_version and normalization_warnings are written unconditionally here,
      // intentionally overwriting any stale values from the existing JSON (targetCategories path).
      expansion.extraction_metadata = {
        ...metaByCategory,
        extracted_at: new Date().toISOString(),
        normalization_version: NORMALIZATION_VERSION,
        ...(stamped
          ? { upgrade_version: UPGRADE_VERSION }
          : snapshot?.upgradeVersion !== undefined && !(unread && snapshot.upgradeVersion >= UPGRADE_VERSION) ? { upgrade_version: snapshot.upgradeVersion } : {}),
        ...(upgradeAttempts ? { upgrade_attempts: upgradeAttempts } : {}),
        // #464 (A2): a run covering every category (kept-for-failure ones included) records this md; a subset run
        // carries the previous file's value.
        ...(coversAll ? { source_md_hash: mdHash } : snapshot?.sourceMdHash ? { source_md_hash: snapshot.sourceMdHash } : {}),
        normalization_warnings: normWarnings,
        // Set before the final write so it is persisted (it used to be assigned after the write and lost).
        ...(expectedCategories?.size ? { expected_categories: [...expectedCategories] } : {}),
      } as ExtractionMetadata;

      // Invariant: every metadata count equals the written array length, and carried categories are
      // flagged. Fresh categories are already consistent, so this repairs what a snapshot carried (#281).
      for (const fix of reconcileExpansionMetadata(expansion, { carried: finalCarried })) {
        console.warn('[GameDataExtractor] extraction_metadata.%s.count %d did not match %d items; corrected', fix.category, fix.recorded, fix.actual);
      }

      // Drain all pending checkpoint writes before the final authoritative write.
      // Prevents a late-arriving checkpoint from clobbering the fully-processed output.
      await checkpointChain;

      // Compact JSON; an oversized result is never written (the existing file stays as it was).
      const outputJson = JSON.stringify(expansion);
      if (Buffer.byteLength(outputJson, 'utf8') > MAX_EXPANSION_FILE_BYTES) {
        throw new Error(`[GameDataExtractor] Expansion output exceeds ${MAX_EXPANSION_FILE_BYTES} bytes; not written`);
      }
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await writeFileAtomic(outputPath, outputJson);
      wroteCurrentHash = coversAll; // #464 (A5): set only once the file holds this md's hash

      // allEmpty is judged on the merged expansion: a targeted run that found nothing new still
      // completes when untouched categories hold items.
      const allEmpty = VALID_CATEGORIES.every(cat => expansion[cat].length === 0);
      // A clean zero (no_game_data) needs every WRITTEN entry to be `success`: read the metadata after
      // reconcileExpansionMetadata, not metaByCategory, so a carried entry that lost its data (success with a
      // count but an empty array, downgraded to suspicious by the reconcile) is a failure, not "no data" (#285).
      const writtenMeta = expansion.extraction_metadata as unknown as Record<string, ExtractionCategoryMetadata | undefined>;
      const allClean = VALID_CATEGORIES.every(cat => writtenMeta[cat]?.status === 'success');
      finalStatus = !allEmpty ? 'extraction_complete' : allClean ? 'no_game_data' : 'extraction_failed';

      if (allEmpty && allClean) {
        console.log(`[GameDataExtractor] No game data in ${sanitizeLog(sourceName)}: all categories ran clean with 0 items`);
      } else if (allEmpty) {
        const expectedButEmpty = [...(expectedCategories ?? [])].filter(
          cat => (catResults[cat as ValidCategory]?.metadata.count ?? 0) === 0
        );
        console.warn(
          `[GameDataExtractor] All categories returned 0 items for ${sanitizeLog(sourceName)}. ` +
          (expectedButEmpty.length > 0
            ? `RAG expected [${expectedButEmpty.join(', ')}] but got nothing. `
            : '') +
          `Setting extraction_failed. Check CLI timeout or sourcebook content.`
        );
      }
      return { wrote: true, outage: false };
    } finally {
      // Guaranteed to run on ALL exit paths — success, throw, or unhandled rejection.
      // Ordering (#250): 'extraction_complete' is written here, BEFORE callers run
      // gameDataService.reloadGameData(). That is safe only because nothing is awaited between this
      // synchronous write and the caller's reload, so no request can observe the new status while
      // the catalog (and its catalogVersion) is still stale. Do not add an await in between.
      // #415: one write for status and note; finalStatus stays bound parameter 0. Only game-data owned texts are
      // replaced (outage) or cleared (any other end); every text is a bound parameter.
      const message = gameDataMessageUpdate(outageNote);
      // #464 (A4/A5): the md-change retry debt goes into the same statement (fixed SQL, positional bound values). A
      // staged entry starts or replaces the debt (a new md resets the count); any other entry only creates one when
      // none exists. A covering run, or a staged outage over a catalog already from this md, clears it.
      let retry: { sql: string; params: Array<string | number> } = { sql: '', params: [] };
      if (wroteCurrentHash || mdCurrent) {
        retry = { sql: ', gd_retry_md_hash = NULL, gd_retry_count = 0', params: [] };
      } else if (mdChanged && mdHash) {
        const staged = enteredStaged ? 1 : 0;
        retry = {
          sql: ', gd_retry_count = CASE WHEN gd_retry_md_hash IS NULL OR (? = 1 AND gd_retry_md_hash IS NOT ?) THEN 0 ELSE gd_retry_count END'
            + ', gd_retry_md_hash = CASE WHEN gd_retry_md_hash IS NULL OR ? = 1 THEN ? ELSE gd_retry_md_hash END',
          params: [staged, mdHash, staged, mdHash],
        };
      }
      database
        .prepare(`UPDATE documents SET game_data_status = ?, ${message.sql}${retry.sql} WHERE id = ?`)
        .run(finalStatus, ...message.params, ...retry.params, sourcebookId);
    }
  }

  /**
   * Split a markdown document into chunks that each fit within maxBytes.
   *
   * Strategy (in order):
   * 1. `## Page N` markers — produced by Docling when PDF is pre-chunked (issue #102).
   *    These are the most semantically clean split points.
   * 2. Any `## ` heading — fallback for Docling output that lacks page markers
   *    (current production state before #102 ships).
   * 3. Paragraph boundaries — last resort when a single heading section still
   *    exceeds maxBytes (e.g. a very long table under one heading).
   *
   * If the full document already fits, returns a single-element array (no splitting).
   */
  private chunkDocument(markdown: string, maxBytes: number): string[] {
    if (Buffer.byteLength(markdown, 'utf8') <= maxBytes) {
      return [markdown];
    }

    // Choose split pattern: prefer ## Page N (Docling with pre-chunking), fall back to any ## heading.
    const hasPageMarkers = hasPageMarkerLine(markdown);
    if (!hasPageMarkers) {
      console.warn(
        '[GameDataExtractor] No ## Page N markers found in staging markdown — ' +
        'falling back to heading-based chunking. Import PDF in page-chunked mode (issue #102) for best results.',
      );
    }
    const splitPattern = hasPageMarkers ? /(?=^## Page \d+)/m : /(?=^## )/m;

    const sections = markdown.split(splitPattern);
    const chunks: string[] = [];
    let currentChunk = '';

    for (const section of sections) {
      const combined = currentChunk + section;
      if (Buffer.byteLength(combined, 'utf8') <= maxBytes) {
        currentChunk = combined;
      } else {
        if (currentChunk) {
          chunks.push(currentChunk);
        }
        if (Buffer.byteLength(section, 'utf8') <= maxBytes) {
          currentChunk = section;
        } else {
          // Section exceeds limit — split at paragraph boundaries.
          const paragraphs = section.split(/\n{2,}/);
          let paraChunk = '';
          for (const para of paragraphs) {
            const combinedPara = paraChunk ? paraChunk + '\n\n' + para : para;
            if (Buffer.byteLength(combinedPara, 'utf8') <= maxBytes) {
              paraChunk = combinedPara;
            } else {
              if (paraChunk) chunks.push(paraChunk);
              if (Buffer.byteLength(para, 'utf8') > maxBytes) {
                // Individual paragraph still too large — hard-truncate at byte boundary.
                console.warn(
                  `[GameDataExtractor] Single paragraph exceeds maxBytes ` +
                  `(${Buffer.byteLength(para, 'utf8')} > ${maxBytes}), truncating`,
                );
                const buf = Buffer.from(para, 'utf8');
                chunks.push(buf.subarray(0, maxBytes).toString('utf8'));
              } else {
                paraChunk = para;
              }
            }
          }
          if (paraChunk) chunks.push(paraChunk);
          currentChunk = '';
        }
      }
    }

    if (currentChunk) {
      chunks.push(currentChunk);
    }

    return chunks.length > 0 ? chunks : [markdown];
  }

  /**
   * Pass 1: Deterministic price table parser.
   *
   * Scans normalized markdown for known table header signatures per category,
   * parses each data row into the minimal field set required by the category
   * schema, and fills un-parseable required fields with safe defaults.
   *
   * Returns unknown[] using the same item shape as the LLM pass, ready for
   * merge via mergeTableAndLlmItems().
   *
   * Fashion is excluded: its style x slot matrix structure is handled by the
   * existing LLM matrix pass.
   *
   * #665 (gear): a table under a services or entertainment heading (the nearest one above it), or with such a word in
   * its header row, gives no gear rows; its priced rows go to `services`. A name `services` already holds on entry (the
   * auto-retry runs on text that can lack the heading) is skipped too.
   */
  private parseTableItems(markdown: string, category: ValidCategory, inBlock?: boolean[], services?: ServicesDrops): unknown[] {
    if (category === 'fashion') return [];

    const lines = markdown.split('\n');
    const results: unknown[] = [];
    // #261: per line, inside a #273 recovered block (`<!-- dm:block ... -->` .. `<!-- /dm:block ... -->`)
    let blockLines: boolean[] | undefined;
    if (inBlock) {
      blockLines = new Array<boolean>(lines.length);
      let open = false;
      for (let k = 0; k < lines.length; k++) {
        const t = lines[k].trim();
        if (BLOCK_OPEN_RE.test(t)) open = true;
        else if (BLOCK_CLOSE_RE.test(t)) open = false;
        blockLines[k] = open;
      }
    }

    // Header discriminators per category. A header line must contain ALL strings
    // in the discriminator set (case-insensitive) to be recognized as this category's table.
    const DISCRIMINATORS: Partial<Record<ValidCategory, string[]>> = {
      cyberware: ['install'],                      // HL | Humanity Loss also present
      armor:     ['armor', 'penalty'],             // "Armor Type"/"Armor Penalty" or "SP"+"Armor Penalty"
      weapons:   ['damage', 'rof'],                // ranged: "Single Shot Damage"+"Rate of Fire"; melee: "Damage"+"ROF"
      gear:      ['description'],                  // "Description &Data" -- guarded by negative checks below
      programs:  ['atk', 'def', 'rez'],
      vehicles:  ['sdp', 'seats'],
    };

    const discriminators = DISCRIMINATORS[category];
    if (!discriminators) return [];

    // The header kind of a table line, or undefined when the line is not a header of this category.
    const matchHeader = (line: string): ProgramHeaderKind | 'table' | undefined => {
      const headerLower = line.toLowerCase();

      // Negative guards for gear: exclude tables that contain 'description' but
      // belong to other categories (cyberware, vehicles, programs, weapons, armor).
      if (category === 'gear' && (
        headerLower.includes('install') || headerLower.includes('hl') || headerLower.includes('humanity') ||
        headerLower.includes('sdp') || headerLower.includes('seats') ||
        headerLower.includes('atk') || headerLower.includes('def') || headerLower.includes('rez') ||
        headerLower.includes('damage') || headerLower.includes('rof') ||
        headerLower.includes('stopping power') || headerLower.includes('armor penalty')
      )) return undefined;

      // Check all discriminators are present in this header. #476 R-A1: programs also accept the Demon header set
      // (every DEMON_HEADER cell exact) when the ATK/DEF/REZ set does not match; the ATK/DEF/REZ set wins when both do.
      if (discriminators.every(d => headerLower.includes(d))) return category === 'programs' ? 'combat' : 'table';
      if (category !== 'programs') return undefined;
      const headerCells = line.split('|').map(c => c.trim().toLowerCase());
      return DEMON_HEADER.every(h => headerCells.includes(h)) ? 'demon' : undefined;
    };

    // A header row of this category with its separator below it: that row opens a table of its own.
    const startsTable = (k: number): boolean =>
      k + 1 < lines.length && SEPARATOR_RE.test(lines[k + 1].trim()) && matchHeader(lines[k]) !== undefined;

    const knownServices: ReadonlySet<string> = new Set(services?.keys());
    let underServices = false;
    for (let i = 0; i < lines.length; i++) {
      const headerLine = lines[i];
      if (!headerLine.startsWith('|')) {
        if (services && isSectionHeading(headerLine)) underServices = hasServicesWord(headerLine);
        continue;
      }
      const header = matchHeader(headerLine);
      if (header === undefined) continue;
      const headerKind = header === 'table' ? undefined : header;

      // Found a matching header. Skip the separator row (|---|...).
      const sepIndex = i + 1;
      if (sepIndex >= lines.length || !SEPARATOR_RE.test(lines[sepIndex].trim())) continue;

      // Parse column indices from header.
      const cols = headerLine.split('|').map(c => c.trim().toLowerCase());
      // Every row searches the text of `cols`: bound both the number of cells and their length (CWE-407).
      if (cols.length > MAX_TABLE_HEADER_CELLS || cols.reduce((n, c) => n + c.length, 0) > MAX_TABLE_HEADER_CHARS) continue;
      const servicesTable = services !== undefined && (underServices || cols.some(hasServicesWord));
      const colIndex = new Map<string, number>(); // keyword -> column, looked up once per table

      // Parse data rows until blank line, non-table line or the next matching header.
      let j = sepIndex + 1;
      for (; j < lines.length; j++) {
        const row = lines[j];
        if (!row.startsWith('|')) break;
        if (SEPARATOR_RE.test(row.trim())) continue;
        if (startsTable(j)) break;

        const cells = row.split('|').map(c => c.trim());
        const get = (keyword: string): string => {
          let idx = colIndex.get(keyword);
          if (idx === undefined) {
            idx = cols.findIndex(c => c.includes(keyword));
            colIndex.set(keyword, idx);
          }
          return idx >= 0 && idx < cells.length ? cells[idx] : '';
        };

        let rawName = get('name') || get('vehicle') || get('weapon type') || get('melee weapon type') || get('armor type');
        // #476 AS1: the Core gear tables head their name column `Item`; exact header only (never a substring), gear only.
        if (!rawName && category === 'gear') {
          const itemIdx = cols.indexOf('item');
          rawName = itemIdx >= 0 && itemIdx < cells.length ? cells[itemIdx] : '';
        }
        // #475: re-join a Docling-split fi/fl ligature before the cost check, so the name meets its LLM twin.
        if (category === 'weapons') rawName = repairLigatures(rawName);
        if (!rawName) continue;

        const parsedCost = parseCostEb(get('cost'));
        if (parsedCost === null) continue; // no cost = not a priced item row

        if (servicesTable && services.size >= MAX_MERGED_DROPS) continue; // full: read on for a later gear table only
        if (services && (servicesTable || knownServices.size > 0)) {
          const name = rawName.slice(0, 200);
          const key = meaningNameKey(name);
          if (servicesTable || knownServices.has(key)) {
            if (services.size < MAX_MERGED_DROPS && !services.has(key)) {
              const drop = projectRoutingDrop({
                name, target: NO_ROUTING_TARGET, ajv_errors: SERVICES_NOT_GEAR, original_item: { name, cost: parsedCost },
              });
              if (drop) services.set(key, drop);
            }
            continue;
          }
        }

        const item = buildTableItem(category, rawName, parsedCost, get, cols, cells, headerKind);
        if (item) {
          // #475: an "Alt. Fire Modes" row under a weapon row (text in the first cell, or every non-empty cell the same
          // text) belongs to it: parse it when the row has no alt_fire yet, and consume it. Never a row that opens a table.
          if (category === 'weapons' && isPlainObject(item) && j + 1 < lines.length && !startsTable(j + 1)) {
            const altText = altFireRowText(lines[j + 1]);
            if (altText !== undefined) {
              if (item.alt_fire === undefined) {
                const altFire = parseAltFire(altText);
                if (altFire !== undefined) item.alt_fire = altFire;
              }
              j++;
            }
          }
          results.push(item);
          if (inBlock && blockLines) inBlock.push(blockLines[j]);
          // #261 security run-4, #357: bound how many table rows (and so NFKC name keys) one book can hold, per category.
          if (results.length >= MAX_TABLE_ROWS_PER_CATEGORY) return results;
        }
      }
      // Go on at the line that ended this table: every line is read for one header only (linear, CWE-407).
      i = j - 1;
    }

    return results;
  }

  /**
   * True when the markdown holds a table header for `category` followed by a separator row, whether or not any of its
   * rows parse (rows without a cost cell are skipped by parseTableItems). Used for the armor silent-zero signal (#266).
   * Armor only: same discriminators as parseTableItems.
   */
  private hasTableHeader(markdown: string, category: ValidCategory): boolean {
    if (category !== 'armor') return false;
    const lines = markdown.split('\n');
    for (let i = 0; i + 1 < lines.length; i++) {
      if (!lines[i].startsWith('|')) continue;
      const header = lines[i].toLowerCase();
      if (header.includes('armor') && header.includes('penalty') && SEPARATOR_RE.test(lines[i + 1].trim())) return true;
    }
    return false;
  }

  /**
   * Merges table-parsed items (Pass 1) with LLM-extracted items (Pass 2).
   *
   * - Match by `options.keyFn` (default: name, case-insensitive). Items whose key is undefined are skipped.
   * - `prefer: 'llm'` (default): LLM item wins on all fields when both passes found the item:
   *     { ...tableItem, ...llmItem } -- table fills required fields the LLM might omit.
   * - `prefer: 'table'`: the table row is kept as-is (critical injuries: the deterministic parse wins).
   * - `tableWins` (programs, #261): after the LLM-wins merge, the table overrides selected fields (stats, class,
   *   combat type); the LLM keeps its prose fields (effect, description, notes).
   * - Table-only items (no LLM match) enter the pipeline as-is.
   * - Merged output is capped (positional) at maxItemsPerCategory to prevent memory exhaustion.
   * - Returns merged array and the count of table-only items for metadata.
   */
  private mergeTableAndLlmItems(
    tableItems: unknown[],
    llmItems: unknown[],
    maxItemsPerCategory: number = MAX_ITEMS_PER_CATEGORY,
    options: {
      keyFn?: (item: unknown) => string | undefined;
      prefer?: 'llm' | 'table';
      /** Keep the first table row per key: the Core book repeats its tables (chargen and Night Market pages, a #273
       *  recovered block next to a Docling table), #266 armor, #357 all non-precedence categories. */
      dedupeTableRows?: boolean;
      /** Armor only (#266): never let an LLM-reported `sp` override a table-read shield `hp` (or `hp` a body armor's
       *  `sp`), and keep the table's covers when the LLM reports an empty array. */
      armorTableRules?: boolean;
      /** #357: on a matched row the table's finite `cost` (and its `availability`, when present) wins over the LLM's,
       *  so a prose mention at another price (e.g. an invented "Sky Skiffs" at 50,000eb) never replaces the printed price list. */
      tableCost?: boolean;
      /** Programs (#261): field-level table authority applied to a matched row after the LLM-wins merge
       *  (programTableWins: stats, class, combat type). */
      tableWins?: (merged: Record<string, unknown>, tableItem: Record<string, unknown>) => void;
    } = {},
  ): { merged: unknown[]; tableOnlyCount: number; truncatedCount: number } {
    if (tableItems.length === 0) return { merged: llmItems, tableOnlyCount: 0, truncatedCount: 0 };
    const keyFn = options.keyFn ?? ((item: unknown) => {
      const name = isPlainObject(item) ? item.name : undefined;
      return typeof name === 'string' && name ? name.toLowerCase() : undefined;
    });
    const preferTable = options.prefer === 'table';

    // Build key index over LLM items.
    const llmByKey = new Map<string, unknown>();
    for (const item of llmItems) {
      const key = keyFn(item);
      if (key) llmByKey.set(key, item);
    }

    const merged: unknown[] = [];
    let tableOnlyCount = 0;
    const seenTableKeys = new Set<string>();

    for (const tableItem of tableItems) {
      const key = keyFn(tableItem);
      if (!key) continue;
      if (options.dedupeTableRows) {
        // Before the LLM lookup, so a repeated row is skipped in both branches and not counted as table-only.
        if (seenTableKeys.has(key)) continue;
        seenTableKeys.add(key);
      }
      const llmMatch = llmByKey.get(key);
      if (llmMatch) {
        if (preferTable) {
          merged.push(tableItem);
        } else {
          // Both passes found it: LLM wins on rich fields, table fills required gaps.
          // SEC: Use Object.entries-based merge to avoid prototype pollution risk from
          // JSON.parse'd LLM output that could contain a '__proto__' key (A03).
          const safeItem: Record<string, unknown> = {};
          const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
          for (const [k, v] of Object.entries(tableItem as object)) {
            if (!UNSAFE_KEYS.has(k)) safeItem[k] = v;
          }
          for (const [k, v] of Object.entries(llmMatch as object)) {
            if (!UNSAFE_KEYS.has(k)) safeItem[k] = v;
          }
          // The table is the authority for which stat applies: shields read hit points (hp, no sp), body armor reads
          // stopping power (sp, no hp). An LLM-reported other stat must not bring it back.
          if (options.armorTableRules && isPlainObject(tableItem)) {
            if ('hp' in tableItem && !('sp' in tableItem)) delete safeItem.sp;
            else if ('sp' in tableItem && !('hp' in tableItem)) delete safeItem.hp;
          }
          // An LLM-reported empty covers must not override the table's zones: the catalog guard (isArmor) needs 1-2 zones.
          if (options.armorTableRules && Array.isArray(safeItem.covers) && safeItem.covers.length === 0
            && isPlainObject(tableItem)) {
            safeItem.covers = tableItem.covers;
          }
          if (options.tableCost && isPlainObject(tableItem)
            && typeof tableItem.cost === 'number' && Number.isFinite(tableItem.cost)) {
            safeItem.cost = tableItem.cost;
            if (typeof tableItem.availability === 'string') safeItem.availability = tableItem.availability;
          }
          if (options.tableWins && isPlainObject(tableItem)) options.tableWins(safeItem, tableItem);
          merged.push(safeItem);
        }
        llmByKey.delete(key); // prevent duplicate from llmItems sweep below
      } else {
        // Table-only: LLM missed this item.
        merged.push(tableItem);
        tableOnlyCount++;
      }
    }

    // Add remaining LLM items not matched by any table item.
    for (const item of llmByKey.values()) {
      merged.push(item);
    }

    // SEC: Cap merged output at maxItemsPerCategory (A08 mitigation).
    // The LLM loop already caps allRaw, but table items could push total over the limit.
    const beforeCap = merged.length;
    if (merged.length > maxItemsPerCategory) {
      merged.length = maxItemsPerCategory;
    }
    const truncatedCount = beforeCap - merged.length;

    return { merged, tableOnlyCount, truncatedCount };
  }

  /**
   * Augments the narrowed retry context with relevant RAG chunks from ChromaDB.
   *
   * Prepends up to RAG_RETRY_MAX_CHUNKS additional sourcebook excerpts, deduplicating
   * chunks whose leading 100 chars already appear in the narrowed context. Chunks are
   * fenced with delimiters to isolate LLM-injected content from Cost:-narrowed data
   * (S1 mitigation). Gracefully falls back to the unmodified narrowed context if
   * VectorizationService is unavailable or the search fails (S2: logs warning).
   *
   * @param category    - Category being retried (used for domain-knowledge query seeding)
   * @param narrowed    - Cost:-anchored narrowed markdown from the retry pre-filter
   * @param sourcebookId - Document UUID used as the ChromaDB document filter
   * @param sourceName  - Collection name (basename of staging file without .md extension)
   */
  private async buildRagAugmentedContext(
    category: ValidCategory,
    narrowed: string,
    sourcebookId: string,
    sourceName: string,
  ): Promise<string> {
    if (!this.vectorService) return narrowed;
    try {
      const catalogNames = this.getCatalogNamesForCategory(category);
      const query = catalogNames.length > 0
        ? `${CATEGORY_RAG_QUERIES[category]} ${catalogNames.join(' ')}`
        : CATEGORY_RAG_QUERIES[category];
      const chunks = await this.vectorService.search(
        { scope: 'global', sourceName: sourceName.toLowerCase() },
        query,
        RAG_RETRY_MAX_CHUNKS,
        sourcebookId,
      );
      if (chunks.length === 0) return narrowed;
      const newChunks = chunks.filter(c => !narrowed.includes(c.content.trim().substring(0, 100)));
      if (newChunks.length === 0) return narrowed;
      // SEC: strip fence delimiters from chunk content to prevent prompt-injection breakout
      // if a crafted PDF embeds the delimiter strings in its text.
      const fenced = newChunks
        .map(c => {
          const sanitized = c.content
            .replace(/---RAG-CONTEXT-START---/g, '')
            .replace(/---RAG-CONTEXT-END---/g, '');
          return `---RAG-CONTEXT-START---\n${sanitized}\n---RAG-CONTEXT-END---`;
        })
        .join('\n\n');
      return fenced + '\n\n' + narrowed;
    } catch (err) {
      console.warn(
        `[GameDataExtractor] RAG augmentation failed for ${sanitizeLog(category)} in ${sanitizeLog(sourceName)}: ` +
        `${err instanceof Error ? sanitizeLog(err.message) : 'unknown'}`,
      );
      return narrowed;
    }
  }

  /**
   * Post-extraction LLM validation: compare stored rule-critical fields against
   * the sourcebook RAG to detect paraphrasing or condensation.
   * Returns an array of ValidationWarning for any discrepancies found.
   * Always returns [] on error — validation is best-effort; extracted items are never lost.
   */
  private async validateExtractedItems(
    category: ValidCategory,
    items: unknown[],
    sourcebookId: string,
    sourceName: string,
  ): Promise<ValidationWarning[]> {
    if (!this.vectorService) return [];
    const fields = VALIDATION_FIELDS[category];
    if (!fields) return [];

    const warnings: ValidationWarning[] = [];
    for (const item of items) {
      const obj = item as Record<string, unknown>;
      const itemName = typeof obj.name === 'string' ? obj.name : null;
      if (!itemName) continue;

      for (const field of fields) {
        const stored = typeof obj[field] === 'string' ? (obj[field] as string) : null;
        if (!stored || stored.length < 10) continue; // skip empty/trivial fields

        try {
          const rawChunks = await this.vectorService.search(
            { scope: 'global', sourceName: sourceName.toLowerCase() },
            `${itemName} ${field}: ${stored.slice(0, 60)}`,
            5,
            sourcebookId,
          );
          // Exclude game-data JSON chunks (no .pdf/.md extension) and low-relevance results.
          // Game-data filenames are "Sourcebook — {category}" (no extension); sourcebook PDF/markdown
          // chunks end in .pdf or .md. Low scores indicate an irrelevant chunk was returned.
          const chunks = rawChunks.filter(c => {
            const fn = (c.metadata.filename ?? '').toLowerCase();
            return (fn.endsWith('.pdf') || fn.endsWith('.md')) && c.score >= VALIDATION_MIN_SCORE;
          });
          if (chunks.length === 0) continue;

          // Fence-strip RAG chunk content before embedding in LLM prompt
          const safeChunk = chunks[0].content
            .replace(/---RAG-CONTEXT-(?:START|END)---/g, '')
            .replace(/```[\s\S]*?```/g, '[code block]')
            .trim()
            .slice(0, 1500);

          const userMsg = `STORED:\n${stored}\n\nSOURCEBOOK EXCERPT:\n${safeChunk}`;
          const response = await this.llmClient.complete(VALIDATION_SYSTEM_PROMPT, userMsg);
          const verdict = response.text.trim();
          if (verdict !== 'NO_ISSUES' && verdict.length > 0) {
            // Strip any HTML tags the LLM may include before storing
            warnings.push({ item_name: itemName, field, discrepancies: verdict.replace(/<[^>]*>/g, '').slice(0, 200) });
          }
        } catch {
          // Fallback: flag if source chunk is substantially longer than stored field
          try {
            const rawFallback = await this.vectorService.search(
              { scope: 'global', sourceName: sourceName.toLowerCase() },
              itemName, 1, sourcebookId,
            );
            const chunks = rawFallback.filter(c => {
              const fn = (c.metadata.filename ?? '').toLowerCase();
              return (fn.endsWith('.pdf') || fn.endsWith('.md')) && c.score >= VALIDATION_MIN_SCORE;
            });
            if (chunks.length > 0 && chunks[0].content.length / stored.length > 1.5) {
              warnings.push({ item_name: itemName, field, discrepancies: 'source chunk substantially longer than stored value', fallback: true });
            }
          } catch { /* silent */ }
        }
      }
    }
    return warnings;
  }

  /**
   * Pre-filter document chunks to only those likely relevant for the given category.
   * Runs AFTER chunkDocument() and BEFORE the LLM loop in extractCategory().
   * parseTableItems() is unaffected — it runs on full markdown (issue #86).
   *
   * Signals (any match → include):
   *   1. Confirmed table header (header row + separator row) contains category discriminators
   *   2. A section heading contains a category keyword
   *   3. Cost signal (eb/€$) + category keyword present anywhere in chunk
   *   4. Has pipe table OR cost signal, and not dominated by another category's exclusive header
   *
   * B1 fix: separator-row validation prevents data rows from being treated as headers.
   * B2 fix: `gear` excluded from TABLE_DISCRIMINATORS (no negative guards here).
   */
  private filterChunksForCategory(chunks: string[], category: ValidCategory): string[] {
    // Discriminators for table-header detection.
    // NOTE: `gear` intentionally omitted — 'description' discriminator lacks the negative
    // guards from parseTableItems:1517-1525 and would misclassify chunks as gear-dominated.
    // Cross-ref: parseTableItems DISCRIMINATORS (~line 1515).
    const TABLE_DISCRIMINATORS: Partial<Record<ValidCategory, string[]>> = {
      cyberware: ['install'],
      armor:     ['armor', 'penalty'],
      weapons:   ['damage', 'rof'],
      programs:  ['atk', 'def', 'rez'],
      vehicles:  ['sdp', 'seats'],
      'critical-injuries': ['roll', 'injury', 'quick fix'],
    };

    const discriminators = TABLE_DISCRIMINATORS[category] ?? [];
    const evidenceCategory = isEvidenceCategory(category);
    const headingKeywords = CATEGORY_SECTION_KEYWORDS[category];
    const COST_RE = /\beb\b|€\$|cost:/i;

    // B1: Find the first confirmed table header in a chunk (header row immediately followed
    // by a separator row). Returns empty string if no confirmed header found.
    const getConfirmedHeaderLine = (chunk: string): string => {
      const lines = chunk.split('\n');
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\|.+\|/.test(lines[i]) && SEPARATOR_RE.test(lines[i + 1].trim())) {
          return lines[i].toLowerCase();
        }
      }
      return '';
    };

    const filtered = chunks.filter(chunk => {
      const lower = chunk.toLowerCase();
      const confirmedHeader = getConfirmedHeaderLine(chunk);

      // Signal 1: category discriminators found in a confirmed table header row.
      if (discriminators.length > 0 && confirmedHeader) {
        if (discriminators.every(d => confirmedHeader.includes(d))) return true;
      }

      // Evidence categories (skills, critical-injuries): bounded evidence regex or Signal 1 only;
      // signals 2-4 would pull in every priced/table chunk.
      if (evidenceCategory) return chunkHasEvidence(category, chunk);

      // Signal 2: a section heading contains a category keyword.
      const headingLines = chunk.match(/^#{1,4} .+$/gm) ?? [];
      for (const heading of headingLines) {
        if (headingKeywords.some(kw => heading.toLowerCase().includes(kw))) return true;
      }

      // Signal 3: cost signal + category keyword anywhere in the chunk.
      if (COST_RE.test(chunk) && headingKeywords.some(kw => lower.includes(kw))) return true;

      // Signal 4: positive game-data evidence gate.
      // CPR items always appear in pipe tables or carry a cost signal (eb/€$).
      // Chunks with neither are pure rules/lore prose — no extractable game data.
      // This inverts the prior conservative default (include-unless-dominated) to
      // exclude-unless-evidence, eliminating ~39 zero-signal chunks per sourcebook
      // from the LLM loop without risking false negatives on real items.
      const hasAnyTable = /^\|.+\|/m.test(chunk);
      const hasCostSignal = COST_RE.test(chunk);
      if (!hasAnyTable && !hasCostSignal) return false;

      // Has positive evidence. Exclude if a confirmed table header is dominated by another
      // category's exclusive discriminators (e.g. a weapons table in a programs pass).
      if (confirmedHeader) {
        const dominatedByOther = (Object.keys(TABLE_DISCRIMINATORS) as ValidCategory[])
          .filter(cat => cat !== category)
          .some(cat => {
            const otherDisc = TABLE_DISCRIMINATORS[cat] ?? [];
            return otherDisc.length > 0 && otherDisc.every(d => confirmedHeader.includes(d));
          });
        if (dominatedByOther) return false;
      }

      // Positive evidence with no strong exclusion → include.
      return true;
    });

    // Safety net: never filter to zero — if all chunks were excluded, return full set.
    // Not for evidence categories: no evidence means no LLM call.
    if (evidenceCategory) return filtered;
    return filtered.length > 0 ? filtered : chunks;
  }

  /**
   * Extract items of one category from the full document text.
   * Full-document-per-category approach: the LLM simultaneously classifies and extracts.
   * No detectSections() — the ▶/> marker is semantically ambiguous in staged markdown.
   */
  private async extractCategory(
    category: ValidCategory,
    markdown: string,  // pre-normalized by caller (extract() hoists normalizeDoclingMarkdown)
    sourceName: string,
    maxItemsPerCategory: number = MAX_ITEMS_PER_CATEGORY,
    // #362: the fashion price table is read from the document before normalization: T2.4 drops its style-only rows
    // (a style-name row above a descriptor-only priced row), which name the style of the priced row below them.
    // #502: so are the Role Ability tables; the normalizer takes a label that stands alone ("Gear") for debris of a page break.
    rawMarkdown: string = markdown,
    // #376: the run's shared LLM call counters (and outage breaker); absent outside extract().
    llmRun?: LlmRunCalls,
    // #476 R-A6/R-S1: the Fashion Trend map parsed by this run's first fashion pass (the retry reuses it).
    fashionTrendIn?: ReadonlyMap<string, readonly string[]>,
    // #665: gear only: the first pass's skipped services rows; the retry skips the same names and adds to the map.
    servicesIn?: ServicesDrops,
    // #499: the skill texts of this run's first skills pass (the retry sees only parts of the book).
    skillTextsIn?: ReadonlyMap<string, string>,
    // #547: the chip prices of this run's first cyberware pass (the retry sees only parts of the book).
    chipTiersIn?: ReadonlyMap<string, number>,
    // #549: the cyberware texts of this run's first pass, for the same reason.
    cyberwareTextsIn?: ReadonlyMap<string, string>,
    // #773: and what the exotic weapons' texts say.
    weaponFactsIn?: ReadonlyMap<string, WeaponFacts>,
    // #634: the stat blocks of the PDF's pages, read by extract(); `unread` when the pages could not be read this time.
    statBlocks?: { rows: NpcStatBlockRow[]; unread: boolean },
    // #604: the Clip Chart of this run's first pass.
    clipChartIn?: ClipChart,
  ): Promise<CategoryResult> {
    // Evidence categories (skills, critical-injuries) never call the LLM without bounded-regex evidence.
    const evidenceCategory = isEvidenceCategory(category);
    const evidence = evidenceCategory && hasEvidence(category, markdown);

    // Pass 1: deterministic table parse (synchronous, no LLM). Critical injuries use the heading-anchored
    // Critical Injury table parser; the other new categories have no table pass.
    // #362: fashion reads its style x slot price table in code; a complete parse needs no LLM pass.
    const fashionMatrix = category === 'fashion' ? parseFashionMatrix(rawMarkdown) : undefined;
    // #476 R-A6/R-S1: the Fashion Trend table is parsed once per run (the retry passes the first pass's map in).
    const fashionTrend = category === 'fashion' ? (fashionTrendIn ?? parseFashionTrendTable(rawMarkdown)) : undefined;
    // #468: situational modifiers read their two-column table in code (never parseTableItems); a complete parse needs
    // no LLM pass, an incomplete one sends the evidence chunks to the LLM.
    const situationalTable = category === 'situational-modifiers' && evidence ? parseSituationalModifierTable(markdown) : undefined;
    // #499: each skill's own text from the book's full skill list; it wins over the LLM's description below.
    const skillTexts = category === 'skills' ? (skillTextsIn ?? (evidence ? parseSkillTexts(markdown) : new Map<string, string>())) : undefined;
    const chipTiers = category === 'cyberware' ? (chipTiersIn ?? chipPriceTiers(markdown)) : undefined;
    // #549: each piece's own text from the book's item tables; it wins over the LLM's shorter one below.
    const cyberwareTexts = category === 'cyberware' ? (cyberwareTextsIn ?? parseCyberwareTexts(markdown)) : undefined;
    const weaponFacts = category === 'weapons' ? (weaponFactsIn ?? parseWeaponFacts(markdown)) : undefined;
    const clipChart = category === 'weapon-attachments' ? (clipChartIn ?? parseClipChart(markdown)) : undefined;
    const servicesDrops: ServicesDrops | undefined = category === 'gear' ? (servicesIn ?? new Map()) : undefined;
    let tableItems: unknown[] = category === 'critical-injuries'
      ? (evidence ? parseCriticalInjuryTables(markdown) : [])
      : category === 'situational-modifiers' ? (situationalTable?.rows ?? [])
      : category === 'role-templates' ? (evidence ? parseRoleTemplates(markdown) : [])
      : category === 'net-architecture' ? (evidence ? parseNetArchitectureTables(markdown) : [])
      : category === 'item-repair' ? (evidence ? [...parseItemRepair(markdown), ...parseVehicleRepair(markdown)] : [])
      : category === 'medical-services' ? (evidence ? parseMedicalTables(markdown) : [])
      : category === 'range-table' ? (evidence ? parseRangeTables(markdown) : [])
      : category === 'special-moves' ? (evidence ? parseSpecialMoves(markdown) : [])
      : category === 'economy' ? (evidence ? parseEconomyTables(markdown) : [])
      : category === 'hazards' ? (evidence ? parseHazards(markdown) : [])
      : category === 'encounters' ? (evidence ? parseEncounterTables(markdown) : [])
      : category === 'role-abilities' ? (evidence ? parseRoleAbilities(rawMarkdown) : [])
      : category === 'npc-stat-blocks' ? (statBlocks?.rows ?? [])
      : fashionMatrix ? (fashionMatrix.complete ? fashionMatrix.rows : [])
      : category === 'lifepath' || category === 'programs' ? [] : this.parseTableItems(markdown, category, undefined, servicesDrops);
    // #261: programs keep one table row per name (the book prints its program tables twice, plus recovered copies)
    let tableConflictNames: string[] = [];
    if (category === 'programs') {
      const inBlock: boolean[] = [];
      const collapsed = collapseProgramTableRows(this.parseTableItems(markdown, category, inBlock), inBlock);
      tableItems = collapsed.rows;
      tableConflictNames = collapsed.conflictNames;
    }

    // A complete injury parse (11 rows per location) needs no LLM pass.
    const injuryTableComplete = category === 'critical-injuries'
      && (['body', 'head'] as const).every(loc =>
        tableItems.filter(r => (r as { location?: unknown }).location === loc).length >= INJURY_ROWS_PER_LOCATION);
    const skipLlm = PARSED_ONLY.has(category) || (evidenceCategory && (!evidence || injuryTableComplete || situationalTable?.complete === true))
      || fashionMatrix?.complete === true;

    const systemPrompt = this.buildSystemPrompt(category);
    const allChunks = skipLlm ? [] : this.chunkDocument(markdown, MAX_CHUNK_BYTES);
    const chunks = skipLlm ? [] : this.filterChunksForCategory(allChunks, category);
    if (!skipLlm) console.log(`[GameDataExtractor] [${category}] Pre-filter: ${allChunks.length} -> ${chunks.length} chunks`);

    // Pass 2: LLM extraction (pre-filtered chunks only).
    const allRaw: Record<string, unknown>[] = [];
    // Chunks whose call threw, whose output could not be parsed, or whose answer was not an array. A category with
    // no items and failed chunks is "could not read", not "found nothing" (#285).
    let failedChunks = 0;
    for (const chunk of chunks) {
      // #376/#415: in every run, after LLM_OUTAGE_BREAKER_CALLS settled rejections with no response, the remaining
      // chunks are not sent (failed, not attempted); the breaker is latched, so a late answer never re-opens calls.
      // Calls still in flight do not count. The check and the increment below have no await between them.
      if (llmRun && (llmRun.tripped || (llmRun.rejected >= LLM_OUTAGE_BREAKER_CALLS && llmRun.responded === 0))) {
        if (!llmRun.tripped) {
          console.warn('[GameDataExtractor] No LLM response after %d failed calls for %s; skipping the remaining chunks of this run', // nosemgrep: unsafe-formatstring
            llmRun.rejected, sanitizeLog(sourceName));
        }
        llmRun.tripped = true;
        llmRun.skipped++;
        failedChunks++;
        continue;
      }
      if (llmRun) llmRun.attempted++;
      let resolved = false;
      try {
        const response = await this.llmClient.complete(systemPrompt, chunk);
        // #415: an empty answer (a CLI exiting 0 with no text) is no response: a rejection that feeds the breaker.
        if (response.text.trim() === '') {
          failedChunks++;
          if (llmRun) llmRun.rejected++;
          console.warn('[GameDataExtractor] Empty answer for %s in %s', category, sanitizeLog(sourceName));
          continue;
        }
        // #376: a resolved call with text is a response, even prose (real outages reject inside LLMClient.complete).
        resolved = true;
        if (llmRun) llmRun.responded++;
        const parsed = this.llmClient.parseJSON(response.text);
        if (Array.isArray(parsed)) {
          // SEC: Cap per category to prevent memory exhaustion from crafted sourcebooks (A08 mitigation).
          const remaining = maxItemsPerCategory - allRaw.length;
          if (remaining <= 0) { break; }
          // SEC: keep only plain objects; malformed entries (null, numbers, strings, arrays) never reach the pipeline.
          allRaw.push(...parsed.filter(isPlainObject).slice(0, remaining));
          if (allRaw.length >= maxItemsPerCategory) { break; }
        } else {
          failedChunks++;
          console.warn('[GameDataExtractor] Non-array answer for %s in %s', category, sanitizeLog(sourceName));
        }
      } catch (err) {
        // Chunk-level failure: log and continue with remaining chunks.
        failedChunks++;
        if (llmRun && !resolved) llmRun.rejected++; // #376: only complete() itself rejecting, never a parse error
        console.warn(
          `[GameDataExtractor] Chunk extraction failed for ${category} in ${sanitizeLog(sourceName)}:`, // nosemgrep: unsafe-formatstring
          err instanceof Error ? sanitizeLog(err.message.slice(0, 200)) : sanitizeLog(String(err).slice(0, 200)),
        );
      }
    }

    // Skills: strip "(x2)" before the dedup and remember which names carried it (cost_multiplier below).
    let x2Names: ReadonlySet<string> = new Set<string>();
    let rawItems = allRaw;
    if (category === 'skills') {
      const collapsed = collapseX2Names(allRaw);
      rawItems = collapsed.items;
      x2Names = collapsed.x2Names;
    }
    // Programs (#357 owner decision): one row per standalone cyberdeck, under its canonical name, so
    // "Poor Quality Cyberdeck" and "Cyberdeck (Poor Quality)" collapse in the dedup below (first occurrence wins).
    if (category === 'programs') {
      // #362: armor (Bodyweight Suit) and cyberarm options (cyberware, #357 owner decision) are never programs
      rawItems = rawItems.filter(item => !isBodyweightSuit(item) && !(typeof item.name === 'string' && CYBERARM_RE.test(item.name)));
      rawItems = rawItems.map(item => {
        if (item.type !== 'cyberdeck' || typeof item.name !== 'string') return item;
        const canonical = canonicalCyberdeckName(item.name);
        return canonical && canonical !== item.name ? { ...item, name: canonical } : item;
      });
    }
    // Cyberware (#311): the cyberarm Cyberdeck under any of its spellings is one row (first occurrence wins below). Table
    // rows get the same name, so a table row printed "Cyberdeck Cyberarm Option" joins the LLM row (epic #249 audit).
    if (category === 'cyberware') {
      const rename = <T,>(item: T): T => {
        if (typeof item !== 'object' || item === null || Array.isArray(item)) return item;
        const name = (item as Record<string, unknown>).name;
        if (typeof name !== 'string') return item;
        const canonical = canonicalCyberarmDeckName(name);
        return canonical && canonical !== name ? { ...item, name: canonical } : item;
      };
      rawItems = rawItems.map(rename);
      tableItems = tableItems.map(rename);
    }

    // #419: lifepath role-table identity comes from the rows (split/rejoin/collapse), before the table|roll_min dedup.
    if (category === 'lifepath') rawItems = canonicaliseRoleTables(rawItems);

    // Deduplicate LLM results by dedupKey (precedence key for skills/injuries/lifepath/programs, else the #357 meaning key);
    // items without a usable key (object-valued key parts, missing name) are dropped.
    const seen = new Map<string, number>();
    const llmDeduplicated: Record<string, unknown>[] = [];
    for (const item of rawItems) {
      const key = dedupKey(category, item);
      if (!key) continue;
      const at = seen.get(key);
      if (at === undefined) {
        seen.set(key, llmDeduplicated.push(item) - 1);
      } else if (category === 'skills') {
        llmDeduplicated[at] = withLongerDescription(llmDeduplicated[at], item);
      }
    }

    // Merge Pass 1 + Pass 2: case-insensitive name join, LLM wins on rich fields; for injuries the
    // location|roll key joins and the table row wins.
    // #357: non-precedence categories merge on the same meaning key as the LLM dedup above (llmByKey is last-wins, so a
    // coarser merge key would silently keep the later of two LLM rows), skip repeated table rows and keep the table price.
    const mergeOptions = category === 'critical-injuries'
      ? { keyFn: (item: unknown) => precedenceKey('critical-injuries', item), prefer: 'table' as const }
      : category === 'programs'
        ? { keyFn: programKey, tableWins: programTableWins }
        : (PRECEDENCE_CATEGORIES as readonly string[]).includes(category)
          ? undefined
          : {
            keyFn: meaningItemKey, dedupeTableRows: true, tableCost: true, armorTableRules: category === 'armor',
            ...(category === 'weapons' ? { tableWins: weaponTableWins } : {}),
            ...(category === 'vehicles' ? { tableWins: vehicleTableWins } : {}),
          };
    // #475 A7: a repeated weapon row's later copy (e.g. the one carrying the alt-fire line) fills the first copy.
    if (category === 'weapons') tableItems = mergeRepeatedWeaponRows(tableItems);
    // #475 A8/S1: alt_fire/ammo_type/melee_class/counterpart come only from the table (or an exotic's counterpart).
    // #476 AS9: vehicle numbers and demon_stats come only from printed tables (gear: a row can route to either).
    const llmRows = category === 'weapons' ? llmDeduplicated.map(stripLlmWeaponFacts)
      : category === 'vehicles' || category === 'programs' || category === 'gear'
        ? llmDeduplicated.map(r => stripLlmTableFacts(category, r))
        : skillTexts ? llmDeduplicated.map(r => {
          const text = typeof r.name === 'string' ? skillTexts.get(skillTextKey(r.name)) : undefined;
          return text === undefined ? r : { ...r, description: text };
        })
        : llmDeduplicated;
    const { merged: deduplicated, tableOnlyCount, truncatedCount } =
      this.mergeTableAndLlmItems(tableItems, llmRows, maxItemsPerCategory, mergeOptions);

    // Count items the LLM flagged as low-confidence before stripping the field.
    const lowConfidenceCount = deduplicated.filter(
      (item) => typeof (item as { confidence?: number }).confidence === 'number'
        && (item as { confidence: number }).confidence < CONFIDENCE_THRESHOLD,
    ).length;

    // Every path (table and LLM rows): stripProtoKeys -> stripConfidence -> deriveFields -> validateItems.
    const protoSafe = deduplicated.map(item => {
      if (!isPlainObject(item)) return item;
      const safe = stripProtoKeys(item);
      const text = typeof safe.name === 'string' ? cyberwareTexts?.get(meaningNameKey(safe.name)) : undefined;
      return text === undefined ? safe : { ...safe, description: text };
    });
    const confidenceFree = this.stripConfidence(protoSafe);
    // #476 AS6: the printed Fashion Trend words win over the LLM's for every row of a style the table lists.
    const trend = fashionTrend && fashionTrend.size > 0 ? applyFashionTrend(confidenceFree, fashionTrend) : undefined;
    const stripped = trend?.rows ?? confidenceFree;
    const { items: derivedRows, derivedFields: rule } = deriveFields(category, stripped, x2Names);
    const ruleFields = trend?.applied ? [...rule, 'style_descriptors'] : rule;
    // #475: exotics take their counterpart's missing stats and their printed quality; the LLM hints are removed.
    const weaponsKnown = category === 'weapons' ? this.weaponCandidates(sourceName) : [];
    const weaponsFinish = category === 'weapons' ? finishWeaponRows(derivedRows, weaponsKnown) : undefined;
    // #547: chips need a Chipware Socket, and a chip with two printed prices is two rows.
    const derived = chipTiers ? splitChipTiers(requireSockets(derivedRows), chipTiers) : weaponsFinish ? withWeaponFacts(weaponsFinish.rows, weaponFacts!, weaponsKnown) : clipChart ? withClipSizes(derivedRows, clipChart) : derivedRows;
    const derivedFields = [...ruleFields, ...(weaponsFinish?.derivedFields ?? []).filter(f => !ruleFields.includes(f))];
    const unresolvedCounterpartNames = weaponsFinish?.unresolvedNames ?? [];

    // Validate against category Ajv schema (additionalProperties: false).
    const { valid, dropped } = this.validateItems(category, derived);

    // #261 LOW (A08): a matched table row always decides `stats` (programTableWins), so stats on a row with no table
    // row came only from the LLM. Listed (names only, capped) for the PDF check.
    const unverifiedStatsNames: string[] = [];
    if (category === 'programs') {
      const tableKeys = new Set(tableItems.map(programKey).filter((k): k is string => k !== undefined));
      for (const item of valid) {
        if (unverifiedStatsNames.length >= MAX_METADATA_NAMES) break;
        const key = programKey(item);
        if (hasStats(item) && key !== undefined && !tableKeys.has(key)) {
          unverifiedStatsNames.push(String((item as Record<string, unknown>).name).slice(0, MAX_METADATA_NAME_CHARS));
        }
      }
    }

    // Suspicious detection: 0 items although the document carries the category's signal:
    // Cost: lines for costed categories, bounded-regex evidence for skills/critical-injuries.
    // Armor also counts a matching table header: the Core/NC2045/FAQ markdown has a "Cost" column, never "Cost:",
    // so a zero there was reported as success (#266). Armor only: other categories keep their statuses.
    // #484, #573: only the Core Rulebook is known to print these tables; a like header in another book is no signal.
    const suspiciousSignal = PARSED_ONLY.has(category) ? evidence && sourceName === CORE_SLUG : evidenceCategory
      ? evidence
      : (markdown.includes('Cost:') || (category === 'armor' && this.hasTableHeader(markdown, category)));
    let status: ExtractionCategoryStatus = 'success';
    let suspicious_reason: string | undefined;
    let error: string | undefined;

    if (valid.length === 0 && suspiciousSignal) {
      status = 'suspicious';
      suspicious_reason = evidenceCategory ? SUSPICIOUS_REASON_EVIDENCE : SUSPICIOUS_REASON_PRICED;
      console.warn('[GameDataExtractor] %s: 0 valid items for %s (suspicious)', category, sanitizeLog(sourceName));
    }

    // Nothing usable and at least one chunk failed: record it. A suspicious category stays suspicious (the
    // auto-retry only looks at suspicious ones); otherwise it is failed. Fixed text, numbers only (#285).
    if (failedChunks > 0 && valid.length === 0) {
      error = `LLM extraction failed for ${failedChunks} of ${chunks.length} chunks`;
      if (status === 'success') status = 'failed';
    } else if (status === 'success' && chunks.length > 0 && failedChunks === chunks.length && valid.length > 0) {
      // #415: every LLM chunk failed but table rows survived: not a clean answer. Suspicious (auto-retry, Phase B
      // pending, kept snapshots), with no `error` (the release gate's outage signature (b) keys on that).
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_LLM_FAILED;
    }

    let incomplete_reason: string | undefined;
    if (category === 'critical-injuries' && evidence && valid.length < FULL_INJURY_COUNT) {
      incomplete_reason = incompleteReason(valid.length, FULL_INJURY_COUNT, INCOMPLETE_INJURY_ROWS);
    } else if (category === 'skills' && sourceName === CORE_SLUG && valid.length < CORE_SKILL_COUNT) {
      incomplete_reason = incompleteReason(valid.length, CORE_SKILL_COUNT, INCOMPLETE_CORE_SKILLS);
    } else if (category === 'lifepath' && sourceName === CORE_SLUG && evidence) {
      // T1-A2: complete generic tables are counted, not slugs. Unlike skills/injuries a shortfall is not `success`:
      // the release gate counts lifepath success, so missing tables must not pass it.
      const reason = coreLifepathIncompleteReason(valid as LifepathEntry[]);
      if (reason) {
        incomplete_reason = reason;
        if (status === 'success' || status === 'failed') {
          status = 'suspicious';
          suspicious_reason = SUSPICIOUS_REASON_LIFEPATH;
        }
      }
    } else if (category === 'situational-modifiers' && situationalTable && !situationalTable.complete
      && valid.length > 0 && valid.length < situationalTable.bodyRows && (status === 'success' || status === 'failed')) {
      // #468: the table parse missed rows and the LLM fallback did not make up for them: fewer rows than printed.
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_SITUATIONAL;
    } else if (category === 'role-templates' && sourceName === CORE_SLUG && valid.length < CORE_ROLE_TEMPLATE_COUNT) {
      incomplete_reason = incompleteReason(valid.length, CORE_ROLE_TEMPLATE_COUNT, INCOMPLETE_ROLE_TEMPLATES);
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_ROLE_TEMPLATES;
    } else if (category === 'net-architecture' && sourceName === CORE_SLUG && valid.length < CORE_NET_ROW_COUNT) {
      incomplete_reason = incompleteReason(valid.length, CORE_NET_ROW_COUNT, INCOMPLETE_NET_TABLES);
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_NET_TABLES;
    } else if (category === 'item-repair' && sourceName === CORE_SLUG && valid.length < PRICE_CATEGORIES.length + VEHICLE_DAMAGE.length) {
      incomplete_reason = incompleteReason(valid.length, PRICE_CATEGORIES.length + VEHICLE_DAMAGE.length, INCOMPLETE_ITEM_REPAIR);
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_ITEM_REPAIR;
    } else if (category === 'medical-services' && sourceName === CORE_SLUG && valid.length < CORE_MEDICAL_ROW_COUNT) {
      incomplete_reason = incompleteReason(valid.length, CORE_MEDICAL_ROW_COUNT, INCOMPLETE_MEDICAL);
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_MEDICAL;
    } else if (category === 'range-table' && sourceName === CORE_SLUG && valid.length < CORE_RANGE_ROW_COUNT) {
      incomplete_reason = incompleteReason(valid.length, CORE_RANGE_ROW_COUNT, INCOMPLETE_RANGES);
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_RANGES;
    } else if (category === 'special-moves' && sourceName === CORE_SLUG && valid.length < CORE_SPECIAL_MOVE_COUNT) {
      incomplete_reason = incompleteReason(valid.length, CORE_SPECIAL_MOVE_COUNT, INCOMPLETE_MOVES);
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_MOVES;
    } else if (category === 'economy' && sourceName === CORE_SLUG && valid.length < CORE_ECONOMY_ROW_COUNT) {
      incomplete_reason = incompleteReason(valid.length, CORE_ECONOMY_ROW_COUNT, INCOMPLETE_ECONOMY);
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_ECONOMY;
    } else if (category === 'hazards' && sourceName === CORE_SLUG && valid.length < CORE_HAZARD_ROW_COUNT) {
      incomplete_reason = incompleteReason(valid.length, CORE_HAZARD_ROW_COUNT, INCOMPLETE_HAZARDS);
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_HAZARDS;
    } else if (category === 'encounters' && sourceName === CORE_SLUG && completeTables(valid as EncounterRow[]).length < ENCOUNTER_TABLES.length) {
      incomplete_reason = incompleteReason(completeTables(valid as EncounterRow[]).length, ENCOUNTER_TABLES.length, INCOMPLETE_ENCOUNTERS);
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_ENCOUNTERS;
    } else if (category === 'role-abilities' && sourceName === CORE_SLUG && valid.length < CORE_ROLE_ABILITY_ROW_COUNT) {
      incomplete_reason = incompleteReason(valid.length, CORE_ROLE_ABILITY_ROW_COUNT, INCOMPLETE_ROLE_ABILITIES);
      status = 'suspicious';
      suspicious_reason = SUSPICIOUS_REASON_ROLE_ABILITIES;
    } else if (category === 'npc-stat-blocks' && sourceName === CORE_SLUG && valid.length < CORE_STAT_BLOCK_COUNT) {
      incomplete_reason = incompleteReason(valid.length, CORE_STAT_BLOCK_COUNT, INCOMPLETE_STAT_BLOCKS);
      status = 'suspicious';
      suspicious_reason = statBlocks?.unread ? SUSPICIOUS_REASON_STAT_BLOCKS_UNREAD : SUSPICIOUS_REASON_STAT_BLOCKS;
    }

    const metadata: ExtractionCategoryMetadata = {
      status,
      count: valid.length,
      ...(dropped > 0 ? { dropped_count: dropped } : {}),
      ...(lowConfidenceCount > 0 ? { low_confidence_count: lowConfidenceCount } : {}),
      ...(tableOnlyCount > 0 ? { table_only_count: tableOnlyCount } : {}),
      ...(truncatedCount > 0 ? { truncated_count: truncatedCount } : {}),
      ...(failedChunks > 0 ? { failed_chunks: failedChunks } : {}),
      ...(error ? { error } : {}),
      ...(suspicious_reason ? { suspicious_reason } : {}),
      ...(incomplete_reason ? { incomplete_reason } : {}),
      ...(derivedFields.length > 0 ? { derived_fields: derivedFields } : {}),
      ...(tableConflictNames.length > 0 ? { table_conflict_names: tableConflictNames } : {}),
      ...(unverifiedStatsNames.length > 0 ? { unverified_stats_names: unverifiedStatsNames } : {}),
      ...(unresolvedCounterpartNames.length > 0 ? { unresolved_counterpart_names: unresolvedCounterpartNames } : {}),
    };

    return {
      metadata, items: valid,
      ...(fashionMatrix?.complete === true ? { tableOwned: true as const } : {}),
      ...(fashionTrend && fashionTrend.size > 0 ? { fashionTrend } : {}),
      ...(servicesDrops ? { servicesDrops } : {}),
      ...(skillTexts ? { skillTexts } : {}),
      ...(chipTiers ? { chipTiers } : {}),
      ...(cyberwareTexts ? { cyberwareTexts } : {}),
      ...(weaponFacts ? { weaponFacts } : {}),
      ...(clipChart ? { clipChart } : {}),
    };
  }

  /**
   * Validate items against the Ajv schema for the given category.
   * Items failing validation are dropped (not written to expansion JSON).
   * SEC: Primary defense against prompt injection from user-uploaded PDFs —
   * extra/malformed fields are rejected even if the LLM was tricked into including them.
   */
  private validateItems(
    category: ValidCategory,
    items: unknown[],
  ): { valid: unknown[]; dropped: number } {
    const validate = VALIDATORS[category];
    const valid: unknown[] = [];
    let warnCount = 0;

    for (const item of items) {
      if (passesSchema(category, item)) {
        valid.push(item);
      } else {
        if (warnCount < 3 && validate.errors) {
          console.warn(
            `[GameDataExtractor] Ajv validation failed for ${category}:`, // nosemgrep: unsafe-formatstring
            validate.errors
              .slice(0, 3)
              .map((e) => `${e.instancePath || '/'} ${e.message}`)
              .join('; '),
          );
          warnCount++;
        }
      }
    }

    return { valid, dropped: items.length - valid.length };
  }

  /**
   * Build a category-specific system prompt returning a JSON array matching the interface.
   * Costed categories (COSTED_CATEGORIES) get the "Cost:" rule and the cost/availability bullets;
   * skills and critical-injuries get a list/table rule instead. Derived fields (cost_unit,
   * cost_multiplier, death_save_penalty) are never requested.
   */
  private buildSystemPrompt(category: ValidCategory): string {
    const costed = COSTED_CATEGORIES.includes(category);
    const verbatimFields = VERBATIM_FIELDS[category];
    const verbatimBlock = verbatimFields
      ? `\n\nVERBATIM RULE: Copy the ${verbatimFields.join(', ')} field(s) EXACTLY as written in the sourcebook. ` +
        `Do not paraphrase, summarise, or substitute game terms. Every condition, duration, and limit clause ` +
        `("as long as", "once per", "only if", "each copy", specific stat names like REZ/ATK/DEF) ` +
        `must appear verbatim in the output.`
      : '';

    return `You are a game data extractor for Cyberpunk Red TTRPG sourcebooks.

Extract only ${category} items from the following text.

${costed ? COST_RULE : NON_COSTED_RULES[category] ?? ''}${category === 'fashion' ? `

FASHION EXCEPTION: Fashion items appear in a style × clothing-slot price matrix, NOT as individual rows with "Cost:" labels. The CRITICAL RULE above does NOT apply to fashion — use the table cell prices directly.
- Each row header is a style name (e.g. "Bag Lady Chic", "Gang Colors", "Urban Flash").
- Each column header is a clothing slot (Bottoms, Top, Jacket, Footwear, Jewelry, Mirrorshades, Glasses, Contact Lenses, Hats).
- For EVERY non-empty row × column cell, extract one item:
    name         = "{Style} {Slot}"  e.g. "Bag Lady Chic Jacket"
    style        = row style name    e.g. "Bag Lady Chic"
    category     = column header     e.g. "Jacket"
    cost         = numeric value from the cell  e.g. 20  (from "20eb (Everyday)")
    availability = tier from the cell parenthetical  e.g. "everyday"  (from "(Everyday)")
- Skip cells that are empty or contain only dashes.
- Extract ALL styles and ALL non-empty slots — do not stop after the first style.` : ''}${category === 'gear' ? `

${GEAR_SERVICES_RULE}` : ''}${verbatimBlock}

Return a JSON array of objects matching this TypeScript interface:
\`\`\`typescript
${CATEGORY_INTERFACES[category]}
\`\`\`

Rules:
- Return ONLY a valid JSON array, no other text or explanation
- Omit optional fields if not present in the source text${costed ? `
- cost must be a number (extract the numeric value, e.g., 100 from "100eb" or "100 Eurodollars")
- availability must be one of the enum values; map text like "Cheap" → "cheap", "Everyday" → "everyday", "Very Expensive" → "very_expensive"` : ''}
- Include a "confidence" field (0.0–1.0) on each item indicating your extraction confidence
- Return [] if no ${category} items are found in this text${NAMED_BLOCK_CATEGORIES.includes(category) ? `
- Headings and stat blocks can be out of place in this text. If the text of a stat block itself names a different item than the heading above it (for example the block describes the AV-4 under another heading), do not output a row for that heading. Items that merely share numbers or prices are separate items: output each.` : ''}${category === 'weapons' ? `
- Ranged weapon table rows can carry an extra column with the alt-fire modes and special features. Keep that text
  in notes only; alt fire, ammunition type, melee class and counterpart are set in code, never output them.
- Melee and exotic weapons appear in separate tables.
- Include ALL weapon types: standard, exotic, improvised, modified, and unique named weapons.
  Improvised weapons and modified firearms count as weapons even if they lack a full stat block.
  Use type: "exotic" for anything that does not fit "melee" or "ranged".
- An exotic with no stated ROF omits rof; rof: 1 is only for a non-exotic improvised weapon with no listed ROF.
- An exotic omits damage unless its own text prints dice; never write a word as damage.
- For an exotic whose text says it works like an ordinary weapon type, copy that type's name into counterpart_hint.
  If its text says it deals no damage, set deals_no_damage: true.
- Omit skill, hands, concealable and quality unless the item's own text states them.` : ''}`;
  }

  /**
   * Remove the "confidence" field added by the LLM from each item before writing
   * to the expansion JSON. Confidence is used only for extraction metadata; it is
   * not part of any gamedata TypeScript interface.
   */
  private stripConfidence(items: unknown[]): unknown[] {
    return items.map((item) => {
      if (item !== null && typeof item === 'object') {
        const { confidence: _, ...rest } = item as Record<string, unknown>;
        return rest;
      }
      return item;
    });
  }

  /**
   * Validate a single item against the Ajv schema for the given category.
   * Used by the approve-reextracted-item admin endpoint before writing to disk.
   * Returns { valid, errors } where errors is a list of human-readable AJV messages.
   */
  validateItem(category: ValidCategory, item: Record<string, unknown>): { valid: boolean; errors: string[] } {
    const valid = VALIDATORS[category](item) as boolean;
    if (!valid) {
      return { valid, errors: (VALIDATORS[category].errors ?? []).map(e => `${e.instancePath || '/'} ${e.message}`) };
    }
    // T1-S1 / #261 T1 #1: the admin replace/approve paths must never write a row the loader would drop
    if (!passesSchema(category, item)) {
      const guardError = category === 'weapons' ? WEAPONS_GUARD_ERROR
        : category === 'programs' ? PROGRAMS_GUARD_ERROR
        : category === 'role-templates' ? ROLE_TEMPLATES_GUARD_ERROR
        : category === 'net-architecture' ? NET_ARCHITECTURE_GUARD_ERROR
        : category === 'item-repair' ? ITEM_REPAIR_GUARD_ERROR
        : category === 'medical-services' ? MEDICAL_GUARD_ERROR
        : category === 'range-table' ? RANGE_TABLE_GUARD_ERROR
        : category === 'special-moves' ? SPECIAL_MOVE_GUARD_ERROR
        : category === 'hazards' ? HAZARD_GUARD_ERROR
        : category === 'encounters' ? ENCOUNTER_GUARD_ERROR
        : category === 'role-abilities' ? ROLE_ABILITY_GUARD_ERROR
        : category === 'npc-stat-blocks' ? NPC_BLOCK_GUARD_ERROR
        : category === 'economy' ? ECONOMY_GUARD_ERROR : LIFEPATH_GUARD_ERROR;
      return { valid: false, errors: [guardError] };
    }
    return { valid: true, errors: [] };
  }
}

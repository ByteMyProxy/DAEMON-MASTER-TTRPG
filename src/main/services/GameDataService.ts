import { ownValue } from '../../shared/utils/rawObject.js';
import fs from 'fs';
import path from 'path';
import type { CorrectionStoreService } from './CorrectionStoreService.js';
import type { CoreRulebookStatus, GameDataCorrection } from '../../shared/types/rag.js';
import { CATALOG_CATEGORIES, CORE_SLUG, PRECEDENCE_CATEGORIES, WHOLE_TABLE_CATEGORIES, catalogItemKey, parseInjuryKey, precedenceKey, programNameKey, tableOf } from '../../shared/types/gamedata.js';
import type { CatalogCategory, EconomyRow, EncounterRow, RoleAbilityRow, HazardRow, NpcStatBlockRow, CriticalInjuryRecord, NetrunnerProgram, ItemRepairRow, VehicleRepairRow, MedicalServiceRow, NetArchitectureRow, RangeTableRow, SpecialMoveRow, RoleTemplate, SituationalModifier } from '../../shared/types/gamedata.js';
import { batteryPackRows } from '../../shared/data/battery.js';
import { oneNomadBook, soldUpgrades, withVehicleUpgrades } from '../../shared/data/vehicleUpgrades.js';
import { spareStripRows } from '../../shared/data/vehicleEffects.js';
import { requireSockets, splitChipTiers } from '../../shared/data/chipRows.js';
import { CATALOG_VALIDATORS, KEY_DENY, stripProtoKeys } from '../../shared/data/catalogGuards.js';
import { normalizeCriticalInjuries } from '../../shared/data/criticalInjuries.js';
import { RESERVED_SOURCE_NAMES } from '../../shared/data/reservedSourceNames.js';
import { MAX_EXPANSION_FILE_BYTES } from '../../shared/data/expansionLimits.js';
import { canonicalCyberwareName } from '../../shared/utils/cyberware.js';
import { getDataDir } from '../utils/dataDir.js';

type GameDataCache = Record<CatalogCategory, unknown[]>;

/** #359: what the overlay needs from loadAll: the slugs whose file loaded, and every raw (pre-guard) item key per slug. */
interface OverlayScope {
  loadedSources: Set<string>;
  /** slug -> category -> lowercase catalogItemKey of the raw rows (after the name gate, before validation/dedup). */
  rawKeys: Map<string, Map<CatalogCategory, Set<string>>>;
  /** Lifepath table -> the source that owns it (dedupByPrecedence: the first source holding the table). */
  tableOwner: Map<string, unknown>;
  /** #261 S1b: programNameKey (#257) of every raw core-file program row; a supplement program never takes one of these names. */
  coreRawProgramKeys: ReadonlySet<string>;
}

/** #374: the row that won one precedenceKey in dedupByPrecedence (its source tag and lowercase catalogItemKey). */
interface PrecedenceWinner {
  source: unknown;
  itemKey: string | undefined;
}

/** #374: precedence facts of the last successful load, taken after dedupByPrecedence and before the overlay. */
interface PrecedenceSnapshot {
  tableOwner: ReadonlyMap<string, unknown>;
  coreRawProgramKeys: ReadonlySet<string>;
  winners: ReadonlyMap<CatalogCategory, ReadonlyMap<string, PrecedenceWinner>>;
  /** Load order of each loaded slug (core first, then readdir order of the files that passed the shape check). */
  sourceOrder: ReadonlyMap<string, number>;
}

/**
 * Type-preserving coercion of one correction value (overlay field_patch and the apply-gamedata-correction route):
 * numeric field (also a housing `rent`/`price` that is absent or null) -> Number, boolean field or 'true'/'false' -> boolean, else string. Returns a patched copy.
 */
export function applyFieldPatch(item: Record<string, unknown>, field: string, newValue: string): Record<string, unknown> {
  const patched = { ...item };
  const existingType = typeof item[field];
  const emptyAmount = (field === 'rent' || field === 'price') && (item[field] === undefined || item[field] === null) && /^\d{1,9}$/.test(newValue);
  if (existingType === 'number' || emptyAmount) {
    patched[field] = Number(newValue);
  } else if (existingType === 'boolean' || newValue === 'true' || newValue === 'false') {
    patched[field] = newValue === 'true';
  } else {
    patched[field] = newValue;
  }
  return patched;
}

export interface GameDataServiceOptions {
  baseDataDir?: string;
  expansionsDir?: string;
}

const DEFAULT_EXPANSIONS_DIR = `${getDataDir()}/expansions`;

// SEC: Explicit allowlist of valid category keys — prevents prototype pollution
// and injection of unexpected keys from expansion files (A08 mitigation)
const VALID_CATEGORIES = new Set<CatalogCategory>(CATALOG_CATEGORIES);

// 9 purchasable categories, the only ones getItemByKey resolves; #474 adds ammunition and weapon-attachments
// (#260 lifepath, #468 situational-modifiers, #484 role-templates, skills and critical-injuries are never purchasable).
const PURCHASABLE_CATEGORIES = new Set<CatalogCategory>([
  'weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles', 'ammunition', 'weapon-attachments',
]);

// SEC: Per-category validators for expansion items and correction upserts/patches.
// Shared with the renderer-side loader (src/shared/data/catalogGuards.ts) so both agree.
// Enum allowlists, length caps, validCost and Number.isFinite checks apply (A08, S1, F1).
const EXPANSION_VALIDATORS = CATALOG_VALIDATORS;

/** The table a row belongs to, as a key of `tableOwner`; two categories can have tables of the same name. */
function ownedTable(category: CatalogCategory, item: unknown): string | undefined {
  const table = tableOf(category, item);
  return table === undefined ? undefined : `${category}|${table}`;
}

export class GameDataService {
  private cache: GameDataCache | null = null;
  private precedence: PrecedenceSnapshot | null = null;
  private readonly baseDir: string | null;
  private readonly expansionsDir: string;
  private readonly stagingDir: string;
  private readonly baseCatalogs: Record<CatalogCategory, string> | null;
  private readonly bootEpoch = Date.now();
  private reloadCount = 0;
  private coreStatus: CoreRulebookStatus = 'not_imported';
  private readonly loggedMissing = new Set<string>();
  // S3/SEC-1: per-instance memo of JSON.stringify(cache[key]); keyed by CatalogCategory only, so it
  // holds at most CATALOG_CATEGORIES.length entries. Cleared on every successful loadAll(). Never module-level: two
  // instances built in the same ms share a catalogVersion.
  private readonly categoryJsonCache = new Map<CatalogCategory, string>();

  // SEC: `opts` is a developer/test-supplied constructor option (injectable dirs for tests: baseDataDir,
  // expansionsDir), never request input: server.ts passes no options and uses the fixed DEFAULT_EXPANSIONS_DIR.
  // The join suffixes below are constants ('staging', CATALOG_CATEGORIES keys), so there is no
  // user-controlled path segment.
  // SEC (#255): there is no production base catalog dir. `baseDataDir` exists for test injection only; without it
  // no base file is ever read, and the catalog is empty until a sourcebook is imported (#353).
  constructor(private correctionStore?: CorrectionStoreService, opts: GameDataServiceOptions = {}) {
    this.expansionsDir = path.resolve(opts.expansionsDir ?? DEFAULT_EXPANSIONS_DIR); // nosemgrep: path-join-resolve-traversal -- constructor option set by code/tests only, not request input
    this.stagingDir = path.join(this.expansionsDir, 'staging'); // nosemgrep: path-join-resolve-traversal -- expansionsDir is code-supplied; 'staging' is a constant segment
    if (opts.baseDataDir !== undefined) {
      const baseDir = path.resolve(opts.baseDataDir); // nosemgrep: path-join-resolve-traversal -- test-injected constructor option, not request input
      const catalogs = {} as Record<CatalogCategory, string>;
      for (const key of CATALOG_CATEGORIES) catalogs[key] = path.join(baseDir, `${key}.json`); // nosemgrep: path-join-resolve-traversal -- key comes from the CATALOG_CATEGORIES constant tuple, baseDir is code-supplied
      this.baseDir = baseDir;
      this.baseCatalogs = catalogs;
    } else {
      this.baseDir = null;
      this.baseCatalogs = null;
    }
  }

  init(): void {
    // Create directories if needed
    fs.mkdirSync(this.expansionsDir, { recursive: true });
    fs.mkdirSync(this.stagingDir, { recursive: true });
    this.loadAll();
  }

  private emptyCache(): GameDataCache {
    const cache = {} as GameDataCache;
    for (const key of CATALOG_CATEGORIES) cache[key] = [];
    return cache;
  }

  private loadAll(): void {
    // Scan expansions dir for *.json (exclude staging subdirectory).
    // Done first so we know which slugs have expansion files before loading base catalogs.
    const expansionFiles = fs.existsSync(this.expansionsDir)
      ? fs.readdirSync(this.expansionsDir)
          .filter(f => f.endsWith('.json'))
          // SEC (#258 S2): reserved names can never be an expansion slug, and source 'template' is never produced at runtime (#353).
          .filter(f => {
            const reserved = RESERVED_SOURCE_NAMES.has(path.basename(f, '.json'));
            if (reserved) console.warn(`[GameDataService] Skipping expansion ${path.basename(f)}: reserved source name`);
            return !reserved;
          })
          // SEC: path.basename() strips any traversal sequences from filesystem entries (A03)
          .map(f => path.join(this.expansionsDir, path.basename(f))) // nosemgrep: path-join-resolve-traversal
      : [];

    // If an expansion file exists for the core rulebook slug, skip the static base catalogs for every
    // categories — the expansion file is the authoritative version (it has extraction_metadata and
    // source tags). Loading both would merge the same items twice. A category the core file yields
    // 0 valid items for falls back to the base catalog below.
    const isCore = (f: string) => path.basename(f, '.json') === CORE_SLUG;
    const skipBase = expansionFiles.some(isCore);
    // Core file first (stable sort), so core rows come before supplement rows for dedupByPrecedence.
    expansionFiles.sort((a, b) => Number(isCore(b)) - Number(isCore(a)));
    const coreValidCount = {} as Record<CatalogCategory, number>;
    for (const key of CATALOG_CATEGORIES) coreValidCount[key] = 0;
    // #261 S1b: folded names of every raw core-file program row (before validation), so a core row the guard drops
    // (e.g. Black ICE without stats) still blocks a supplement row with the same name.
    const coreRawProgramKeys = new Set<string>();
    const scope: OverlayScope = { loadedSources: new Set(), rawKeys: new Map(), tableOwner: new Map(), coreRawProgramKeys };

    const base = this.emptyCache();
    if (!skipBase) {
      for (const key of CATALOG_CATEGORIES) base[key] = this.readCategory(key);
    } else {
      console.log('[GameDataService] Core rulebook expansion file found — skipping static base catalogs to prevent duplication.');
    }

    for (const filePath of expansionFiles) {
      try {
        // SEC: Check file size before parsing to prevent DoS via huge JSON
        const stat = fs.statSync(filePath);
        if (stat.size > MAX_EXPANSION_FILE_BYTES) {
          console.warn(`[GameDataService] Skipping oversized expansion ${path.basename(filePath)}: ${stat.size} bytes (max ${MAX_EXPANSION_FILE_BYTES})`);
          continue;
        }

        const raw = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(raw);

        // SEC: Expansion files must be objects with category keys, not bare arrays
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          console.warn(`[GameDataService] Skipping expansion ${filePath}: expected object with category keys`);
          continue;
        }
        const sourceName = path.basename(filePath, '.json');
        // #359 (A3): a slug is "loaded" only once its file passed the object-shape check.
        scope.loadedSources.add(sourceName);
        const slugKeys = new Map<CatalogCategory, Set<string>>();
        scope.rawKeys.set(sourceName, slugKeys);

        // SEC: Only iterate over VALID_CATEGORIES — prevents prototype pollution
        // and ignores unexpected keys (e.g., __proto__, constructor)
        for (const key of VALID_CATEGORIES) {
          if (!(key in parsed)) continue;
          // Legacy {body,head} injury tables are normalized BEFORE the array gate, else they'd be dropped
          const entries: unknown = key === 'critical-injuries' ? normalizeCriticalInjuries(parsed[key]) : parsed[key];
          if (!Array.isArray(entries)) continue;

          // SEC: Validate each item is a non-null object with a 'name' field (minimum schema). Lifepath rows have no
          // name (#260): their category validator below is the gate.
          const validItems = entries.filter(item => {
            if (typeof item !== 'object' || item === null) return false;
            if (key === 'lifepath') return true;
            const obj = item as Record<string, unknown>;
            return typeof obj.name === 'string' && obj.name.length > 0 && obj.name.length <= 200;
          });

          const skipped = entries.length - validItems.length;
          if (skipped > 0) {
            console.warn(`[GameDataService] Skipped ${skipped} invalid items in ${key} from ${path.basename(filePath)}`);
          }

          const rawSet = new Set<string>();
          for (const item of validItems) {
            const k = catalogItemKey(key, item);
            if (k !== undefined) rawSet.add(k.toLowerCase());
          }
          slugKeys.set(key, rawSet);
          if (key === 'programs' && sourceName === CORE_SLUG) {
            for (const item of validItems) coreRawProgramKeys.add(programNameKey((item as { name: string }).name));
          }
          // Filter __proto__/constructor/prototype keys before spreading to prevent prototype pollution
          const taggedItems = validItems.map(item => ({ ...stripProtoKeys(item as Record<string, unknown>), source: sourceName }));
          const categoryValidator = EXPANSION_VALIDATORS[key];
          const catValid = taggedItems.filter(item => categoryValidator(item));
          const catSkipped = taggedItems.length - catValid.length;
          if (catSkipped > 0) {
            console.warn(`[GameDataService] Skipped ${catSkipped} invalid ${key} items from ${sourceName} (failed category validation)`);
          }
          if (sourceName === CORE_SLUG) coreValidCount[key] += catValid.length;
          // #547: files written before it have chips without a socket rule and one price for the Skill Chip.
          base[key].push(...(key === 'cyberware' ? splitChipTiers(requireSockets(catValid)) : catValid));
        }
      } catch (err) {
        console.warn(`[GameDataService] Failed to load expansion ${path.basename(filePath)}:`, err); // nosemgrep: unsafe-formatstring
      }
    }

    if (skipBase) {
      // Per-category fallback: if the core expansion produced 0 valid items for a category (not yet
      // extracted, or extraction errors), use the static base catalog. Only core items count: a
      // supplement's rows never suppress the fallback. Base rows are prepended so they keep core
      // precedence over supplement rows. Programs follow the same rule since #261 (no per-item fallback).
      for (const key of CATALOG_CATEGORIES) {
        if (coreValidCount[key] > 0) continue;
        try {
          const fallback = this.readCategory(key);
          if (fallback.length > 0) {
            base[key] = [...fallback, ...base[key]];
            console.log(`[GameDataService] ${key}: core expansion returned 0 valid items — fell back to static base catalog (${fallback.length} items)`);
          }
        } catch { /* unreadable base catalog: keep the category without base rows */ }
      }
    }

    // #261 S1b: a supplement program never takes the name of a core-file program row, valid or not. Counts only.
    if (coreRawProgramKeys.size > 0) {
      const before = base.programs.length;
      base.programs = base.programs.filter(item => {
        const { source, name } = item as Record<string, unknown>;
        return typeof source !== 'string' || source === CORE_SLUG || typeof name !== 'string'
          || !coreRawProgramKeys.has(programNameKey(name));
      });
      const dropped = before - base.programs.length;
      if (dropped > 0) {
        console.warn(`[GameDataService] programs: dropped ${dropped} supplement item(s) whose name matches a core program row`);
      }
    }

    // One precedence pass in both modes, after the fallback and before the overlay: core/base rows come
    // first, so a supplement can never shadow a core/base injury (location|roll), skill (name) or program (#261).
    const { tableOwner, winners } = this.dedupByPrecedence(base);
    scope.tableOwner = tableOwner;
    // #374: snapshot before the overlay (upserts add table owners, patches may rename rows). tableOwner is copied
    // because applyOverlay mutates the scope's map.
    const sourceOrder = new Map<string, number>();
    for (const slug of scope.loadedSources) sourceOrder.set(slug, sourceOrder.size);
    const snapshot: PrecedenceSnapshot = { tableOwner: new Map(tableOwner), coreRawProgramKeys, winners, sourceOrder };

    // Apply correction overlay: re-apply active admin corrections.
    if (this.correctionStore) {
      this.applyOverlay(base, scope);
      base.cyberware = requireSockets(base.cyberware); // #547: an upsert replaces the whole row
    }
    base.economy = oneNomadBook(base.economy); // #592
    base.gear = withVehicleUpgrades(base.gear, base.economy);
    base.economy = soldUpgrades(base.economy, base.gear);
    base.gear.push(...batteryPackRows(base.weapons, base.gear)); // #603: from the weapons as they are now
    base.gear.push(...spareStripRows(base.economy, base.gear)); // #595

    this.cache = base;
    this.precedence = snapshot;
    // Assigned with the cache, so a failed load never changes it (#254). Only core-file items count.
    this.coreStatus = !skipBase
      ? 'not_imported'
      : CATALOG_CATEGORIES.some(k => coreValidCount[k] > 0) ? 'loaded' : 'no_items';
    this.categoryJsonCache.clear();
    this.reloadCount++;
    console.log(`[GameDataService] Loaded: ${CATALOG_CATEGORIES.map(k => `${k}=${base[k].length}`).join(', ')}`);
  }

  /**
   * Keep the first item per precedenceKey in each PRECEDENCE_CATEGORIES category; drop later duplicates.
   * Logs dropped counts per category and source only (never item text). Items without a key are kept.
   * Returns the table owners (`ownedTable`), so the overlay applies the same rule, and the winner of each precedenceKey (#374).
   */
  private dedupByPrecedence(data: GameDataCache): { tableOwner: Map<string, unknown>; winners: Map<CatalogCategory, Map<string, PrecedenceWinner>> } {
    // Lifepath (#260 A7) and encounters (#637): the first source holding a table owns the whole table, so a supplement can never fill a
    // gap in (or extend) a core table with its own rows.
    const tableOwner = new Map<string, unknown>();
    const winners = new Map<CatalogCategory, Map<string, PrecedenceWinner>>();
    for (const key of PRECEDENCE_CATEGORIES) {
      const seen = new Map<string, PrecedenceWinner>();
      winners.set(key, seen);
      const dropped = new Map<string, number>();
      data[key] = data[key].filter(item => {
        const k = precedenceKey(key, item);
        if (k === undefined) return true;
        const table = ownedTable(key, item);
        if (table !== undefined) {
          const { source } = item as Record<string, unknown>;
          if (!tableOwner.has(table)) tableOwner.set(table, source);
          else if (tableOwner.get(table) !== source) {
            const label = typeof source === 'string' ? source : 'base catalog';
            dropped.set(label, (dropped.get(label) ?? 0) + 1);
            return false;
          }
        }
        if (!seen.has(k)) {
          seen.set(k, { source: (item as Record<string, unknown>).source, itemKey: catalogItemKey(key, item)?.toLowerCase() });
          return true;
        }
        const src = (item as Record<string, unknown>).source;
        const label = typeof src === 'string' ? src : 'base catalog';
        dropped.set(label, (dropped.get(label) ?? 0) + 1);
        return false;
      });
      for (const [label, n] of dropped) {
        console.warn(`[GameDataService] ${key}: dropped ${n} item(s) from ${label} that duplicate an earlier core/base entry`);
      }
    }
    return { tableOwner, winners };
  }

  /**
   * Fix D (epic #361 audit): the loadAll precedence rules collides() does not cover. A lifepath row may only go into a
   * table its own slug owns (or a table nobody holds yet), and a non-core program may not take the name of a raw
   * core-file program row (S1b), even one the guard dropped.
   */
  private breaksPrecedence(category: CatalogCategory, candidate: Record<string, unknown>, slug: string, scope: Pick<OverlayScope, 'tableOwner' | 'coreRawProgramKeys'>): boolean {
    if (WHOLE_TABLE_CATEGORIES.has(category)) {
      const table = ownedTable(category, candidate);
      return table !== undefined && scope.tableOwner.has(table) && scope.tableOwner.get(table) !== slug;
    }
    return category === 'programs' && slug !== CORE_SLUG && typeof candidate.name === 'string'
      && scope.coreRawProgramKeys.has(programNameKey(candidate.name));
  }

  /**
   * #374: true when the LAST SUCCESSFUL LOAD dropped `row` (the stored form: proto keys stripped, `source: slug`) by
   * precedence, so a correction on it would never apply (the overlay skips it: own row missing, raw key held).
   * A file edited since that load can answer a false `false` (today's behaviour) or a false `true` (safe; clears on the
   * next reload). Unknown slugs and keys fail open. Load-order aware: a source loading after `slug` never shadows it.
   */
  precedenceShadowed(category: CatalogCategory, slug: string, row: Record<string, unknown>): boolean {
    const snap = this.precedence;
    if (!snap) return false;
    const slugOrder = snap.sourceOrder.get(slug);
    if (slugOrder === undefined) return false;
    // Untagged (base catalog) rows load before every expansion file.
    const earlier = (owner: unknown) =>
      (typeof owner === 'string' ? snap.sourceOrder.get(owner) ?? Number.POSITIVE_INFINITY : -1) < slugOrder;
    if (WHOLE_TABLE_CATEGORIES.has(category)) {
      const table = ownedTable(category, row);
      if (table !== undefined && snap.tableOwner.has(table)) {
        const owner = snap.tableOwner.get(table);
        const coreOverBase = slug === CORE_SLUG && typeof owner !== 'string';
        if (owner !== slug && !coreOverBase && earlier(owner)) return true;
      }
    }
    if (category === 'programs' && slug !== CORE_SLUG && typeof row.name === 'string'
      && snap.coreRawProgramKeys.has(programNameKey(row.name))) return true;
    if (!(PRECEDENCE_CATEGORIES as readonly CatalogCategory[]).includes(category)) return false;
    const pk = precedenceKey(category, row);
    const winner = pk === undefined ? undefined : snap.winners.get(category)?.get(pk);
    if (!winner) return false;
    if (winner.source === slug) return winner.itemKey !== catalogItemKey(category, row)?.toLowerCase();
    // Approving the first valid core row turns the base fallback off, so the core row then wins.
    if (slug === CORE_SLUG && typeof winner.source !== 'string') return false;
    return earlier(winner.source);
  }

  /**
   * True when `candidate` would share a key with an item other than items[skip]: the precedenceKey
   * (injuries `location|roll`, skills lowercase name, programs programNameKey) or, for injuries, the `location:name` key
   * (case-insensitive). Keeps the overlay from re-introducing what dedupByPrecedence removes.
   */
  private collides(category: CatalogCategory, items: Array<Record<string, unknown>>, candidate: Record<string, unknown>, skip: number): boolean {
    if (!(PRECEDENCE_CATEGORIES as readonly CatalogCategory[]).includes(category)) return false;
    const pk = precedenceKey(category, candidate);
    const ik = category === 'critical-injuries' ? catalogItemKey(category, candidate)?.toLowerCase() : undefined;
    return items.some((it, j) => j !== skip && (
      (pk !== undefined && precedenceKey(category, it) === pk) ||
      (ik !== undefined && catalogItemKey(category, it)?.toLowerCase() === ik)
    ));
  }

  /**
   * Locate the target item for a correction. For critical-injuries, `location:name` keys match on
   * location AND name (first match); plain names must match exactly one record.
   * Returns -1 when not found, 'ambiguous' when a plain injury name matches several records.
   */
  private findTarget(category: CatalogCategory, items: Array<Record<string, unknown>>, itemName: string): number | 'ambiguous' {
    const sameName = (i: Record<string, unknown>, n: string) => typeof i.name === 'string' && i.name.toLowerCase() === n.toLowerCase();
    // Lifepath rows have no name (#260): the correction item_name is the `table:roll_min` key, compared, never parsed.
    if (category === 'lifepath') return items.findIndex(i => catalogItemKey(category, i)?.toLowerCase() === itemName.toLowerCase());
    if (category !== 'critical-injuries') return items.findIndex(i => sameName(i, itemName));
    const key = parseInjuryKey(itemName);
    if (key.location) return items.findIndex(i => i.location === key.location && sameName(i, key.name));
    const matches: number[] = [];
    items.forEach((i, idx) => { if (sameName(i, key.name)) matches.push(idx); });
    if (matches.length > 1) return 'ambiguous';
    return matches.length === 1 ? matches[0] : -1;
  }

  /** Validate an upsert payload (S4). Returns the cleaned item to apply, or null when invalid. */
  private validateUpsert(category: CatalogCategory, c: GameDataCorrection, parsed: unknown): Record<string, unknown> | null {
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    let item: Record<string, unknown> = stripProtoKeys(parsed as Record<string, unknown>);
    // SEC (#258): 'template' is a reserved sentinel that several consumers trust (catalog filter, RAG/audit exclusion,
    // first-run banner). Nothing produces it at runtime (#353), so a correction payload can never carry it.
    if (item.source === 'template') return null;
    // #359: an upsert row always belongs to its correction's sourcebook (optStr(source, 200) below still bounds it).
    item = { ...item, source: c.sourcebook_slug };
    let expectedName = c.item_name;
    if (category === 'critical-injuries') {
      const normalized = normalizeCriticalInjuries([item]);
      if (normalized.length !== 1) return null;
      item = { ...normalized[0] };
      const key = parseInjuryKey(c.item_name);
      if (key.location && item.location !== key.location) return null;
      expectedName = key.name;
    }
    if (!EXPANSION_VALIDATORS[category](item)) return null;
    if (category === 'lifepath') {
      return catalogItemKey(category, item)?.toLowerCase() === c.item_name.toLowerCase() ? item : null;
    }
    if ((item.name as string).toLowerCase() !== expectedName.toLowerCase()) return null;
    return item;
  }

  /**
   * #359 (A2): true when the slug's raw file held the correction's key in this category, i.e. its row was dropped by
   * the guard, the S1b program filter or dedupByPrecedence. A plain injury name matches the name part of a stored
   * `location:name` key.
   */
  private rawHeld(scope: OverlayScope, c: GameDataCorrection, category: CatalogCategory): boolean {
    const keys = scope.rawKeys.get(c.sourcebook_slug)?.get(category);
    if (!keys) return false;
    const wanted = c.item_name.toLowerCase();
    if (keys.has(wanted)) return true;
    if (category !== 'critical-injuries' || parseInjuryKey(c.item_name).location) return false;
    for (const k of keys) {
      if (k.slice(k.indexOf(':') + 1) === wanted) return true;
    }
    return false;
  }

  private applyOverlay(data: GameDataCache, scope: OverlayScope): void {
    const store = this.correctionStore!;
    // #359: corrections whose sourcebook has no loaded file are skipped untouched (neither applied nor staled), so a
    // disabled or not-yet-imported book gets them back once its file loads.
    const corrections = store.listActive().filter(c => scope.loadedSources.has(c.sourcebook_slug));
    // SEC (#259, #359): every phase only touches rows of the correction's own source, so untagged base fallback rows
    // and other sourcebooks' same-named rows are never targets. Returns the matching index into the full array.
    const findOwn = (category: CatalogCategory, items: Array<Record<string, unknown>>, c: GameDataCorrection): number | 'ambiguous' => {
      const own: number[] = [];
      items.forEach((it, k) => { if (it.source === c.sourcebook_slug) own.push(k); });
      const found = this.findTarget(category, own.map(k => items[k]), c.item_name);
      return found === 'ambiguous' || found === -1 ? found : own[found];
    };

    // Phase 1: item_remove — process before upserts/patches so removed items don't get patched
    for (const c of corrections.filter(x => x.correction_type === 'item_remove')) {
      if (!VALID_CATEGORIES.has(c.category as CatalogCategory)) {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      const category = c.category as CatalogCategory;
      const items = data[category] as Array<Record<string, unknown>>;
      const idx = findOwn(category, items, c);
      if (idx === 'ambiguous') {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      if (idx === -1) {
        // Already gone — idempotent
        store.markApplied(c.id);
        continue;
      }
      items.splice(idx, 1);
      store.markApplied(c.id);
    }

    // Phase 2: item_upsert — replace or append by name (S4: validated before applying)
    for (const c of corrections.filter(x => x.correction_type === 'item_upsert')) {
      if (!VALID_CATEGORIES.has(c.category as CatalogCategory)) {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      if (!c.item_json) {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(c.item_json);
      } catch {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      const category = c.category as CatalogCategory;
      const upsertItem = this.validateUpsert(category, c, parsed);
      if (!upsertItem) {
        store.markStale(c.id, 'invalid_item');
        continue;
      }
      const items = data[category] as Array<Record<string, unknown>>;
      const idx = findOwn(category, items, c);
      if (idx === 'ambiguous') {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      // #359 (A2): the own row was dropped before the overlay; re-adding it would undo the guard/dedup. Skip.
      if (idx === -1 && this.rawHeld(scope, c, category)) continue;
      // An injury may not take another injury's location|roll; a skill may not duplicate another name.
      // Collisions are checked against ALL rows, any source.
      if (this.collides(category, items, upsertItem, idx) || this.breaksPrecedence(category, upsertItem, c.sourcebook_slug, scope)) {
        store.markStale(c.id, 'invalid_item');
        continue;
      }
      if (idx >= 0) {
        items[idx] = upsertItem;
      } else {
        items.push(upsertItem);
      }
      // A table this upsert starts is now owned by its slug, as it would be had the row been in the file.
      const started = ownedTable(category, upsertItem);
      if (started !== undefined && !scope.tableOwner.has(started)) {
        scope.tableOwner.set(started, c.sourcebook_slug);
      }
      store.markApplied(c.id);
    }

    // Phase 3: field_patch — apply per-field corrections to existing items
    for (const c of corrections.filter(x => x.correction_type === 'field_patch' || !x.correction_type)) {
      if (!VALID_CATEGORIES.has(c.category as CatalogCategory)) {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      // SEC: never patch prototype-named fields, nor the source tag (it scopes every correction, #359)
      if (KEY_DENY.has(c.field) || c.field === 'source') {
        store.markStale(c.id, 'invalid_item');
        continue;
      }
      const category = c.category as CatalogCategory;
      const items = data[category] as Array<Record<string, unknown>>;
      const idx = findOwn(category, items, c);
      if (idx === -1 && this.rawHeld(scope, c, category)) continue; // #359 (A2): dropped own row, skipped
      if (idx === 'ambiguous' || idx === -1) {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      const item = items[idx];
      // Allow adding new optional fields (old_value = '' signals "field did not exist")
      if (!(c.field in item) && c.old_value !== '') {
        store.markStale(c.id, 'field_not_found');
        continue;
      }
      const currentVal = String(item[c.field] ?? '');
      // Skip if value already matches new_value (idempotent), but don't mark stale.
      // Mark stale only when source value changed to something unexpected.
      if (currentVal !== c.old_value && currentVal !== c.new_value) {
        store.markStale(c.id, 'value_changed');
        continue;
      }
      // S1: patch a copy and re-validate; Number() can produce NaN/negatives that bypass validCost.
      const patched = applyFieldPatch(item, c.field, c.new_value);
      if (!EXPANSION_VALIDATORS[category](patched) || this.collides(category, items, patched, idx)
        || this.breaksPrecedence(category, patched, c.sourcebook_slug, scope)) {
        store.markStale(c.id, 'invalid_item');
        continue;
      }
      items[idx] = patched;
      store.markApplied(c.id);
    }
  }

  /**
   * Read a JSON file. ENOENT -> null with one log line per path; any other read error or invalid JSON throws an
   * Error that names the file (the underlying error is the `cause`, never part of the message: it can quote file text).
   */
  private readJson(filePath: string, label: 'base catalog'): unknown {
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf-8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        if (!this.loggedMissing.has(filePath)) {
          this.loggedMissing.add(filePath);
          console.log(`[GameDataService] ${label} file not found, using []: ${filePath}`);
        }
        return null;
      }
      throw new Error(`[GameDataService] Cannot read ${label} file: ${filePath}`, { cause: err });
    }
    try {
      return JSON.parse(raw);
    } catch (err) {
      throw new Error(`[GameDataService] Invalid JSON in ${label} file: ${filePath}`, { cause: err });
    }
  }

  /** Read one category file as an array ('critical-injuries' is normalized to flat records). */
  private readCategoryFile(filePath: string, key: CatalogCategory, label: 'base catalog'): unknown[] {
    const parsed = this.readJson(filePath, label);
    if (parsed === null) return [];
    if (key === 'critical-injuries') return normalizeCriticalInjuries(parsed);
    // All catalog JSONs are top-level arrays (verified: weapons.json, armor.json, fashion.json, etc.)
    // Defensive fallback for files that might use object wrappers
    if (Array.isArray(parsed)) return parsed;
    const wrapped = parsed as Record<string, unknown>;
    const inner = wrapped.items ?? wrapped.data;
    return Array.isArray(inner) ? inner : [];
  }

  /**
   * Read a base category file as an array. Lifepath has no base file and no fallback (#260 owner decision, T1-A6).
   * Without an injected baseDataDir (production, #255) this is [] with no filesystem access.
   */
  private readCategory(key: CatalogCategory): unknown[] {
    if (key === 'lifepath' || this.baseCatalogs === null) return [];
    return this.readCategoryFile(this.baseCatalogs[key], key, 'base catalog');
  }

  /** Raw base catalog for one category (no expansions or overlay). ENOENT -> []. Throws on malformed JSON. */
  getBaseCatalog(key: CatalogCategory): unknown[] {
    return this.readCategory(key);
  }

  reloadGameData(): GameDataCache {
    this.loadAll();
    return this.getAll();
  }

  getAll(): GameDataCache {
    if (!this.cache) throw new Error('GameDataService not initialized');
    return this.cache;
  }

  /** Core-rulebook catalog state from the last successful load (#254). */
  getCoreStatus(): CoreRulebookStatus {
    return this.coreStatus;
  }

  /** Opaque catalog version; changes after every successful load. Compare with !== only. */
  getCatalogVersion(): string {
    return `${this.bootEpoch}-${this.reloadCount}`;
  }

  /** Serialized JSON array for one category, memoized until the next successful load. */
  getCategoryJson(key: CatalogCategory): string {
    let json = this.categoryJsonCache.get(key);
    if (json === undefined) {
      json = JSON.stringify(this.getAll()[key]);
      this.categoryJsonCache.set(key, json);
    }
    return json;
  }

  getWeapons():   unknown[] { return this.getAll().weapons; }
  getArmor():     unknown[] { return this.getAll().armor; }
  getCyberware(): unknown[] { return this.getAll().cyberware; }
  getGear():      unknown[] { return this.getAll().gear; }
  getFashion():   unknown[] { return this.getAll().fashion; }
  getPrograms():  unknown[] { return this.getAll().programs; }
  getVehicles():  unknown[] { return this.getAll().vehicles; }

  /** Critical injury for a location and 2d6 roll (clamped 2-12). Never throws; undefined when absent. */
  getCriticalInjury(location: 'body' | 'head', roll: number): CriticalInjuryRecord | undefined {
    const clamped = Math.max(2, Math.min(12, roll));
    return (this.getAll()['critical-injuries'] as CriticalInjuryRecord[])
      .find(i => i.location === location && i.roll === clamped);
  }

  /**
   * #468: situational roll-modifier rows (validated, after precedence and the overlay). Hand-made template rows
   * (`source === 'template'`, #258) never drive mechanics, as for critical injuries.
   */
  getSituationalModifiers(): SituationalModifier[] {
    return (this.getAll()['situational-modifiers'] as SituationalModifier[]).filter(r => r.source !== 'template');
  }

  /** #484: role templates of the guided creation methods; hand-made template rows never count. */
  getRoleTemplates(): RoleTemplate[] {
    return (this.getAll()['role-templates'] as RoleTemplate[]).filter(r => r.source !== 'template');
  }

  /** #573: difficulty, Lobby and Body rows of NET Architectures; hand-made template rows never count. */
  getNetArchitecture(): NetArchitectureRow[] {
    return (this.getAll()['net-architecture'] as NetArchitectureRow[]).filter(r => r.source !== 'template');
  }

  /** #495: DV and time of an Item Repair per Price Category; hand-made template rows never count. */
  getItemRepair(): ItemRepairRow[] {
    return (this.getAll()['item-repair'] as (ItemRepairRow | VehicleRepairRow)[]).filter((r): r is ItemRepairRow => r.source !== 'template' && 'category' in r);
  }

  /** #588: DV and time of repairing a vehicle by how badly it is damaged. */
  getVehicleRepair(): VehicleRepairRow[] {
    return (this.getAll()['item-repair'] as (ItemRepairRow | VehicleRepairRow)[]).filter((r): r is VehicleRepairRow => r.source !== 'template' && 'damage' in r);
  }

  /** #556: therapy, install surgery, bodysculpting and mental trauma (Core PDF p.227-232). */
  getMedicalServices(): MedicalServiceRow[] {
    return (this.getAll()['medical-services'] as MedicalServiceRow[]).filter(r => r.source !== 'template');
  }

  /** #519: DV by weapon type and range (Core PDF p.173-174). */
  getRangeTables(): RangeTableRow[] {
    return (this.getAll()['range-table'] as RangeTableRow[]).filter(r => r.source !== 'template');
  }

  /** #634: the stock opponents (Core Rulebook PDF p.413-417); [] until it is imported. */
  getNpcStatBlocks(): NpcStatBlockRow[] {
    return (this.getAll()['npc-stat-blocks'] as NpcStatBlockRow[]).filter(r => r.source !== 'template');
  }

  /** #537: what fire, vacuum, electricity, radiation and the like do (Core Rulebook PDF p.181-182); [] until it is imported. */
  getHazards(): HazardRow[] {
    return (this.getAll().hazards as HazardRow[]).filter(r => r.source !== 'template');
  }

  /** The street encounter tables (#637), each of them from one book. */
  getEncounters(): EncounterRow[] {
    return (this.getAll().encounters as EncounterRow[]).filter(r => r.source !== 'template');
  }

  /** Team Members, Backup and the Operator ranks (#502); each of the last two from one book. */
  getRoleAbilities(): RoleAbilityRow[] {
    return (this.getAll()['role-abilities'] as RoleAbilityRow[]).filter(r => r.source !== 'template');
  }

  /** #527: the Martial Arts Special Moves (Core PDF p.179-181). */
  getSpecialMoves(): SpecialMoveRow[] {
    return (this.getAll()['special-moves'] as SpecialMoveRow[]).filter(r => r.source !== 'template');
  }

  /** #616: Lifestyles, housing and what a new character starts with (Core Rulebook PDF p.106, p.378-379). */
  getEconomy(): EconomyRow[] {
    return (this.getAll().economy as EconomyRow[]).filter(r => r.source !== 'template');
  }

  getProgramByName(name: string): NetrunnerProgram | undefined {
    return (this.getAll().programs as NetrunnerProgram[]).find(p => p.name === name);
  }

  /** Look up Black ICE by ICE type name (case-insensitive). */
  getBlackICEByType(type: string): NetrunnerProgram | undefined {
    const wanted = type.toLowerCase();
    return (this.getAll().programs as NetrunnerProgram[])
      .find(p => p.type === 'black_ice' && typeof p.name === 'string' && p.name.toLowerCase() === wanted);
  }

  getCounts(): Record<CatalogCategory, number> {
    const all = this.getAll();
    const counts = {} as Record<CatalogCategory, number>;
    for (const key of CATALOG_CATEGORIES) counts[key] = all[key].length;
    return counts;
  }

  /** The live catalog text of a gear row (#610); undefined when its key names no gear. */
  gearText(itemKey: string | null | undefined): unknown {
    const hit = itemKey ? this.getItemByKey(itemKey) : undefined;
    return hit?.catalogCategory === 'gear' ? ownValue(hit.item, 'description') : undefined;
  }

  /**
   * Look up an item by composite key (e.g. "weapons:knife").
   * Searches the merged catalog (base + expansions) so expansion items are found.
   * Returns the full item object and the catalog category key.
   * Used by InventoryService to derive server-side prices (never trust client prices).
   * Only the 9 purchasable categories resolve (#474 adds ammunition and weapon-attachments; skills, injuries,
   * lifepath, situational modifiers and role templates are not items).
   * Names match in canonical form (`canonicalCyberwareName`: NFKC, trim, lowercase); first row wins.
   */
  getItemByKey(itemKey: string): { item: Record<string, unknown>; catalogCategory: string } | undefined {
    const colonIdx = itemKey.indexOf(':');
    if (colonIdx === -1) return undefined;
    const catalogCategory = itemKey.slice(0, colonIdx);
    const name = itemKey.slice(colonIdx + 1);
    // SEC: Validate against the purchasable allowlist to prevent prototype pollution (A08)
    if (!PURCHASABLE_CATEGORIES.has(catalogCategory as CatalogCategory)) return undefined;
    const all = this.getAll();
    const catalog = all[catalogCategory as CatalogCategory] as Array<Record<string, unknown>>;
    // #473: names match in canonical form (NFKC, trim, lowercase), the same form as the cyberware install lookup.
    const wanted = canonicalCyberwareName(name);
    const item = catalog.find(i => typeof i.name === 'string' && canonicalCyberwareName(i.name) === wanted);
    if (!item) return undefined;
    return { item, catalogCategory };
  }
}

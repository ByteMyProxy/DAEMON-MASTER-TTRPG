import fs from 'fs';
import path from 'path';
import type { CorrectionStoreService } from './CorrectionStoreService.js';
import type { CoreRulebookStatus, GameDataCorrection } from '../../shared/types/rag.js';
import { CATALOG_CATEGORIES, CORE_SLUG, PRECEDENCE_CATEGORIES, catalogItemKey, parseInjuryKey, precedenceKey } from '../../shared/types/gamedata.js';
import type { CatalogCategory, CriticalInjuryRecord, NetrunnerProgram } from '../../shared/types/gamedata.js';
import { CATALOG_VALIDATORS, KEY_DENY, stripProtoKeys } from '../../shared/data/catalogGuards.js';
import { normalizeCriticalInjuries } from '../../shared/data/criticalInjuries.js';
import { RESERVED_SOURCE_NAMES } from '../../shared/data/reservedSourceNames.js';
import { MAX_EXPANSION_FILE_BYTES } from '../../shared/data/expansionLimits.js';
import { getDataDir } from '../utils/dataDir.js';

type GameDataCache = Record<CatalogCategory, unknown[]>;

export interface GameDataServiceOptions {
  baseDataDir?: string;
  expansionsDir?: string;
  templatesDir?: string;
}

const DEFAULT_BASE_DATA_DIR = './src/shared/data/cyberpunk-red';
const DEFAULT_EXPANSIONS_DIR = `${getDataDir()}/expansions`;
const DEFAULT_TEMPLATES_DIR = './src/shared/data/templates';

// SEC: Explicit allowlist of valid category keys — prevents prototype pollution
// and injection of unexpected keys from expansion files (A08 mitigation)
const VALID_CATEGORIES = new Set<CatalogCategory>(CATALOG_CATEGORIES);

// The original 7 categories: the only ones purchasable via getItemByKey.
const PURCHASABLE_CATEGORIES = new Set<CatalogCategory>(['weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles']);

// SEC: Per-category validators for expansion items and correction upserts/patches.
// Shared with the renderer-side loader (src/shared/data/catalogGuards.ts) so both agree.
// Enum allowlists, length caps, validCost and Number.isFinite checks apply (A08, S1, F1).
const EXPANSION_VALIDATORS = CATALOG_VALIDATORS;

export class GameDataService {
  private cache: GameDataCache | null = null;
  private readonly baseDir: string;
  private readonly expansionsDir: string;
  private readonly stagingDir: string;
  private readonly baseCatalogs: Record<CatalogCategory, string>;
  private readonly templatesDir: string;
  private readonly templateCatalogs: Record<CatalogCategory, string>;
  private templatesDirMissingLogged = false;
  private readonly bootEpoch = Date.now();
  private reloadCount = 0;
  private coreStatus: CoreRulebookStatus = 'not_imported';
  private readonly loggedMissing = new Set<string>();
  // S3/SEC-1: per-instance memo of JSON.stringify(cache[key]); keyed by CatalogCategory only, so it
  // holds at most 11 entries. Cleared on every successful loadAll(). Never module-level: two
  // instances built in the same ms share a catalogVersion.
  private readonly categoryJsonCache = new Map<CatalogCategory, string>();

  // SEC: `opts` is a developer/test-supplied constructor option (injectable dirs for tests: baseDataDir,
  // expansionsDir, templatesDir), never request input: server.ts passes no options and uses the fixed DEFAULT_*
  // dirs. The join suffixes below are constants ('staging', CATALOG_CATEGORIES keys), so there is no
  // user-controlled path segment.
  constructor(private correctionStore?: CorrectionStoreService, opts: GameDataServiceOptions = {}) {
    this.baseDir = path.resolve(opts.baseDataDir ?? DEFAULT_BASE_DATA_DIR); // nosemgrep: path-join-resolve-traversal -- constructor option set by code/tests only, not request input
    this.expansionsDir = path.resolve(opts.expansionsDir ?? DEFAULT_EXPANSIONS_DIR); // nosemgrep: path-join-resolve-traversal -- constructor option set by code/tests only, not request input
    this.stagingDir = path.join(this.expansionsDir, 'staging'); // nosemgrep: path-join-resolve-traversal -- expansionsDir is code-supplied; 'staging' is a constant segment
    const catalogs = {} as Record<CatalogCategory, string>;
    for (const key of CATALOG_CATEGORIES) catalogs[key] = path.join(this.baseDir, `${key}.json`); // nosemgrep: path-join-resolve-traversal -- key comes from the CATALOG_CATEGORIES constant tuple, baseDir is code-supplied
    this.baseCatalogs = catalogs;
    this.templatesDir = path.resolve(opts.templatesDir ?? DEFAULT_TEMPLATES_DIR); // nosemgrep: path-join-resolve-traversal -- constructor option set by code/tests only, not request input
    const templates = {} as Record<CatalogCategory, string>;
    for (const key of CATALOG_CATEGORIES) templates[key] = path.join(this.templatesDir, `${key}.json`); // nosemgrep: path-join-resolve-traversal -- key comes from the CATALOG_CATEGORIES constant tuple, templatesDir is code-supplied
    this.templateCatalogs = templates;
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
          // SEC (#258 S2): reserved names can never be an expansion slug, so source 'template' only ever comes from templatesDir.
          .filter(f => {
            const reserved = RESERVED_SOURCE_NAMES.has(path.basename(f, '.json'));
            if (reserved) console.warn(`[GameDataService] Skipping expansion ${path.basename(f)}: reserved source name`);
            return !reserved;
          })
          // SEC: path.basename() strips any traversal sequences from filesystem entries (A03)
          .map(f => path.join(this.expansionsDir, path.basename(f))) // nosemgrep: path-join-resolve-traversal
      : [];

    // If an expansion file exists for the core rulebook slug, skip the static base catalogs for all 11
    // categories — the expansion file is the authoritative version (it has extraction_metadata and
    // source tags). Loading both would merge the same items twice. A category the core file yields
    // 0 valid items for falls back to the base catalog below.
    const isCore = (f: string) => path.basename(f, '.json') === CORE_SLUG;
    const skipBase = expansionFiles.some(isCore);
    // Core file first (stable sort), so core rows come before supplement rows for dedupByPrecedence.
    expansionFiles.sort((a, b) => Number(isCore(b)) - Number(isCore(a)));
    const coreValidCount = {} as Record<CatalogCategory, number>;
    for (const key of CATALOG_CATEGORIES) coreValidCount[key] = 0;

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

        // SEC: Only iterate over VALID_CATEGORIES — prevents prototype pollution
        // and ignores unexpected keys (e.g., __proto__, constructor)
        for (const key of VALID_CATEGORIES) {
          if (!(key in parsed)) continue;
          // Legacy {body,head} injury tables are normalized BEFORE the array gate, else they'd be dropped
          const entries: unknown = key === 'critical-injuries' ? normalizeCriticalInjuries(parsed[key]) : parsed[key];
          if (!Array.isArray(entries)) continue;

          // SEC: Validate each item is a non-null object with a 'name' field (minimum schema)
          const validItems = entries.filter(item => {
            if (typeof item !== 'object' || item === null) return false;
            const obj = item as Record<string, unknown>;
            return typeof obj.name === 'string' && obj.name.length > 0 && obj.name.length <= 200;
          });

          const skipped = entries.length - validItems.length;
          if (skipped > 0) {
            console.warn(`[GameDataService] Skipped ${skipped} invalid items in ${key} from ${path.basename(filePath)}`);
          }

          const sourceName = path.basename(filePath, '.json');
          // Filter __proto__/constructor/prototype keys before spreading to prevent prototype pollution
          const taggedItems = validItems.map(item => ({ ...stripProtoKeys(item as Record<string, unknown>), source: sourceName }));
          const categoryValidator = EXPANSION_VALIDATORS[key];
          const catValid = taggedItems.filter(item => categoryValidator(item));
          const catSkipped = taggedItems.length - catValid.length;
          if (catSkipped > 0) {
            console.warn(`[GameDataService] Skipped ${catSkipped} invalid ${key} items from ${sourceName} (failed category validation)`);
          }
          if (sourceName === CORE_SLUG) coreValidCount[key] += catValid.length;
          base[key].push(...catValid);
        }
      } catch (err) {
        console.warn(`[GameDataService] Failed to load expansion ${path.basename(filePath)}:`, err); // nosemgrep: unsafe-formatstring
      }
    }

    if (skipBase) {
      // Per-category fallback: if the core expansion produced 0 valid items for a category (not yet
      // extracted, or extraction errors), use the static base catalog. Only core items count: a
      // supplement's rows never suppress the fallback. Base rows are prepended so they keep core
      // precedence over supplement rows. `programs` is handled by the per-item fallback below
      // instead, so base programs are never appended twice (T1-A2).
      for (const key of CATALOG_CATEGORIES) {
        if (key === 'programs' || coreValidCount[key] > 0) continue;
        try {
          const fallback = this.readCategory(key);
          if (fallback.length > 0) {
            base[key] = [...fallback, ...base[key]];
            console.log(`[GameDataService] ${key}: core expansion returned 0 valid items — fell back to static base catalog (${fallback.length} items)`);
          }
        } catch { /* unreadable base catalog: keep the category without base rows */ }
      }
    }

    // One precedence pass in both modes, after the fallback and before the overlay: core/base rows come
    // first, so a supplement can never shadow a core/base injury (location|roll) or skill (name).
    this.dedupByPrecedence(base);

    // Read + validate every template file now, BEFORE the overlay: a malformed template then throws before
    // the overlay writes markApplied/markStale to the DB for a load that would be discarded (#258).
    const templates = this.readTemplates();

    // Apply correction overlay: re-apply active admin corrections.
    if (this.correctionStore) {
      this.applyOverlay(base);
    }

    // Programs per-item base fallback (#261 scaffolding — remove in #261). Extracted programs have no
    // `stats`, so combat programs/Black ICE fail validation. It runs AFTER the overlay on purpose: the
    // overlay holds name-based item_remove corrections that were created to delete the stat-less
    // extracted entries (24 on the live catalog); applied before this step they would also delete the
    // base records appended here. Consequence: corrections cannot patch or remove fallback programs
    // until #261 removes this block.
    if (skipBase) this.appendBaseProgramFallback(base);

    // Example templates fill a category only while it has no real data. Attached AFTER the overlay and the
    // programs fallback on purpose (#258 decision 4): corrections never see template items.
    const filled: CatalogCategory[] = [];
    for (const key of CATALOG_CATEGORIES) {
      if (base[key].length === 0 && templates[key].length > 0) {
        base[key].push(...templates[key]);
        filled.push(key);
      }
    }

    this.cache = base;
    // Assigned with the cache, so a failed load never changes it (#254). Only core-file items count.
    this.coreStatus = !skipBase
      ? 'not_imported'
      : CATALOG_CATEGORIES.some(k => coreValidCount[k] > 0) ? 'loaded' : 'no_items';
    this.categoryJsonCache.clear();
    this.reloadCount++;
    console.log(`[GameDataService] Loaded: ${CATALOG_CATEGORIES.map(k => `${k}=${base[k].length}`).join(', ')}` +
      (filled.length > 0 ? ` (example templates: ${filled.join(', ')})` : ''));
  }

  /**
   * Keep the first item per precedenceKey in each PRECEDENCE_CATEGORIES category; drop later duplicates.
   * Logs dropped counts per category and source only (never item text). Items without a key are kept.
   */
  private dedupByPrecedence(data: GameDataCache): void {
    for (const key of PRECEDENCE_CATEGORIES) {
      const seen = new Set<string>();
      const dropped = new Map<string, number>();
      data[key] = data[key].filter(item => {
        const k = precedenceKey(key, item);
        if (k === undefined) return true;
        if (!seen.has(k)) {
          seen.add(k);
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
  }

  /**
   * True when `candidate` would share a key with an item other than items[skip]: the precedenceKey
   * (injuries `location|roll`, skills lowercase name) or, for injuries, the `location:name` key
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
   * Read and validate all template files (#258). ENOENT -> [] (one log line when the whole directory is missing);
   * malformed JSON throws (decision 1). Items are tagged source 'template', run through the same validators as
   * expansion items, and are fresh objects on every call, so a mutation never survives a reload.
   */
  private readTemplates(): Record<CatalogCategory, Array<Record<string, unknown>>> {
    const out = {} as Record<CatalogCategory, Array<Record<string, unknown>>>;
    if (!fs.existsSync(this.templatesDir)) {
      if (!this.templatesDirMissingLogged) {
        console.log(`[GameDataService] template dir not found, skipping templates: ${this.templatesDir}`);
        this.templatesDirMissingLogged = true;
      }
      for (const key of CATALOG_CATEGORIES) out[key] = [];
      return out;
    }
    for (const key of CATALOG_CATEGORIES) {
      const raw = this.readCategoryFile(this.templateCatalogs[key], key, 'template');
      const tagged = raw
        .filter(i => typeof i === 'object' && i !== null && !Array.isArray(i))
        .map(i => ({ ...stripProtoKeys(i as Record<string, unknown>), source: 'template' }));
      const isValid = EXPANSION_VALIDATORS[key] as (i: unknown) => boolean; // plain predicate: no type-guard narrowing of the tagged records
      out[key] = tagged.filter(i => isValid(i));
      if (out[key].length < tagged.length) {
        console.warn(`[GameDataService] Skipped ${tagged.length - out[key].length} invalid ${key} template items`);
      }
    }
    return out;
  }

  /**
   * #261 scaffolding: under skipBase, append base programs whose name is not already present in the
   * (post-overlay) merged list. Valid extracted items therefore win by name; appended items are tagged
   * with the core slug and counted in the log. Called after applyOverlay (see loadAll) and never
   * appends a name twice (T1-A2).
   */
  private appendBaseProgramFallback(base: GameDataCache): void {
    const have = new Set(
      (base.programs as Array<Record<string, unknown>>)
        .map(p => (typeof p.name === 'string' ? p.name.toLowerCase() : ''))
    );
    let basePrograms: Array<Record<string, unknown>> = [];
    try {
      basePrograms = this.readCategory('programs') as Array<Record<string, unknown>>;
    } catch { /* unreadable base catalog: nothing to append */ }
    const missing = basePrograms
      .filter(p => typeof p.name === 'string' && !have.has(p.name.toLowerCase()))
      .map(p => ({ ...p, source: CORE_SLUG }));
    if (missing.length > 0) {
      base.programs.push(...missing);
      console.log(`[GameDataService] programs: per-item base fallback appended ${missing.length} base programs missing from the core expansion (#261)`);
    }
  }

  /**
   * Locate the target item for a correction. For critical-injuries, `location:name` keys match on
   * location AND name (first match); plain names must match exactly one record.
   * Returns -1 when not found, 'ambiguous' when a plain injury name matches several records.
   */
  private findTarget(category: CatalogCategory, items: Array<Record<string, unknown>>, itemName: string): number | 'ambiguous' {
    const sameName = (i: Record<string, unknown>, n: string) => typeof i.name === 'string' && i.name.toLowerCase() === n.toLowerCase();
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
    // first-run banner). Only readTemplates() may produce it, so a correction payload can never carry it.
    if (item.source === 'template') return null;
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
    if ((item.name as string).toLowerCase() !== expectedName.toLowerCase()) return null;
    return item;
  }

  private applyOverlay(data: GameDataCache): void {
    const store = this.correctionStore!;
    const corrections = store.listActive();

    // Phase 1: item_remove — process before upserts/patches so removed items don't get patched
    for (const c of corrections.filter(x => x.correction_type === 'item_remove')) {
      if (!VALID_CATEGORIES.has(c.category as CatalogCategory)) {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      const category = c.category as CatalogCategory;
      const items = data[category] as Array<Record<string, unknown>>;
      // SEC (#259): a removal only touches rows of its own source. Removals come from remove-duplicates, which only edits
      // <slug>.json rows, so untagged base fallback rows and other sourcebooks' same-named rows are never targets
      const owns = (i: Record<string, unknown>): boolean => i.source === c.sourcebook_slug;
      const ownIdx: number[] = [];
      items.forEach((it, k) => { if (owns(it)) ownIdx.push(k); });
      const found = this.findTarget(category, ownIdx.map(k => items[k]), c.item_name);
      if (found === 'ambiguous') {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      if (found === -1) {
        // Already gone — idempotent
        store.markApplied(c.id);
        continue;
      }
      items.splice(ownIdx[found], 1);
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
      const idx = this.findTarget(category, items, c.item_name);
      if (idx === 'ambiguous') {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      // An injury may not take another injury's location|roll; a skill may not duplicate another name.
      if (this.collides(category, items, upsertItem, idx)) {
        store.markStale(c.id, 'invalid_item');
        continue;
      }
      if (idx >= 0) {
        items[idx] = upsertItem;
      } else {
        items.push(upsertItem);
      }
      store.markApplied(c.id);
    }

    // Phase 3: field_patch — apply per-field corrections to existing items
    for (const c of corrections.filter(x => x.correction_type === 'field_patch' || !x.correction_type)) {
      if (!VALID_CATEGORIES.has(c.category as CatalogCategory)) {
        store.markStale(c.id, 'item_not_found');
        continue;
      }
      // SEC: never patch prototype-named fields
      if (KEY_DENY.has(c.field)) {
        store.markStale(c.id, 'invalid_item');
        continue;
      }
      const category = c.category as CatalogCategory;
      const items = data[category] as Array<Record<string, unknown>>;
      const idx = this.findTarget(category, items, c.item_name);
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
      // Type-preserving coercion: numeric → Number, boolean string → boolean, else string.
      // S1: patch a copy and re-validate; Number() can produce NaN/negatives that bypass validCost.
      const patched = { ...item };
      const existingType = typeof item[c.field];
      if (existingType === 'number') {
        patched[c.field] = Number(c.new_value);
      } else if (existingType === 'boolean' || c.new_value === 'true' || c.new_value === 'false') {
        patched[c.field] = c.new_value === 'true';
      } else {
        patched[c.field] = c.new_value;
      }
      if (!EXPANSION_VALIDATORS[category](patched) || this.collides(category, items, patched, idx)) {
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
  private readJson(filePath: string, label: 'base catalog' | 'template'): unknown {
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
  private readCategoryFile(filePath: string, key: CatalogCategory, label: 'base catalog' | 'template'): unknown[] {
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

  /** Read a base category file as an array. */
  private readCategory(key: CatalogCategory): unknown[] {
    return this.readCategoryFile(this.baseCatalogs[key], key, 'base catalog');
  }

  /** Raw base catalog for one category (no templates, expansions or overlay). ENOENT -> []. Throws on malformed JSON. */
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

  /**
   * Look up an item by composite key (e.g. "weapons:knife").
   * Searches the merged catalog (base + expansions) so expansion items are found.
   * Returns the full item object and the catalog category key.
   * Used by InventoryService to derive server-side prices (never trust client prices).
   * Only the original 7 purchasable categories resolve (skills/injuries are not items).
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
    const item = catalog.find(i => typeof i.name === 'string' && i.name.toLowerCase() === name.toLowerCase());
    if (!item) return undefined;
    return { item, catalogCategory };
  }
}

import fs from 'fs';
import path from 'path';
import type { CorrectionStoreService } from './CorrectionStoreService.js';

interface GameDataCache {
  weapons: unknown[];
  armor: unknown[];
  cyberware: unknown[];
  gear: unknown[];
  fashion: unknown[];
  programs: unknown[];
  vehicles: unknown[];
}

const BASE_DATA_DIR = path.resolve('./src/shared/data/cyberpunk-red');
const EXPANSIONS_DIR = path.resolve('./data/expansions');
const STAGING_DIR = path.join(EXPANSIONS_DIR, 'staging');
const MAX_EXPANSION_FILE_BYTES = 5 * 1024 * 1024;  // 5MB per expansion file

// SEC: Explicit allowlist of valid category keys — prevents prototype pollution
// and injection of unexpected keys from expansion files (A08 mitigation)
const VALID_CATEGORIES = new Set<keyof GameDataCache>([
  'weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles'
]);

// SEC: Per-category validators for expansion items. Check crash-critical required fields.
// More lenient than GameDataLoader validators (which throw) since LLM extraction may have gaps.
// Allowlists for enum fields prevent injection of unexpected values (A08).
const EXPANSION_VALIDATORS: Partial<Record<keyof GameDataCache, (item: Record<string, unknown>) => boolean>> = {
  weapons: (item) =>
    (item.type === 'melee' || item.type === 'ranged' || item.type === 'exotic') &&
    typeof item.damage === 'string' && item.damage.length > 0 &&
    typeof item.rof === 'number' &&
    typeof item.cost === 'number',

  armor: (item) =>
    // SEC: covers is crash-critical — StepArmor.tsx calls covers.includes() without null guard.
    // Allowlist: 'head' and 'body' are the only cover zones in CPR core rules.
    // Update if future sourcebooks introduce new zones.
    // sp OR hp: standard armor uses sp (Stopping Power); shields (CPR p.195) use hp (Hit Points).
    Array.isArray(item.covers) && (item.covers as unknown[]).length > 0 &&
    (item.covers as unknown[]).every((c: unknown) => c === 'head' || c === 'body') &&
    (typeof item.sp === 'number' || typeof item.hp === 'number') &&
    typeof item.penalty === 'number' &&
    typeof item.cost === 'number',

  cyberware: (item) =>
    typeof item.type === 'string' && item.type.length > 0 &&
    typeof item.humanity_loss === 'string' &&
    typeof item.install === 'string' &&
    typeof item.cost === 'number',

  gear: (item) =>
    typeof item.category === 'string' && item.category.length > 0 &&
    typeof item.cost === 'number',

  fashion: (item) =>
    typeof item.category === 'string' && item.category.length > 0 &&
    typeof item.style === 'string' && item.style.length > 0 &&
    typeof item.cost === 'number',

  programs: (item) => {
    const VALID_PROGRAM_TYPES = ['booster', 'defender', 'attacker', 'black_ice', 'cyberdeck', 'hardware', 'demon'];
    if (!VALID_PROGRAM_TYPES.includes(item.type as string)) return false;
    if (typeof item.cost !== 'number') return false;
    // Stats (atk/def/rez) are required for active combat programs; cyberdecks/hardware/demons omit them
    const requiresStats = item.type === 'booster' || item.type === 'defender' || item.type === 'attacker' || item.type === 'black_ice';
    if (requiresStats) {
      if (typeof item.slot_cost !== 'number') return false;
      if (typeof item.stats !== 'object' || item.stats === null) return false;
      const stats = item.stats as Record<string, unknown>;
      if (typeof stats.atk !== 'number' || typeof stats.def !== 'number' || typeof stats.rez !== 'number') return false;
    }
    return true;
  },

  vehicles: (item) =>
    typeof item.cost === 'number',
};

const BASE_CATALOGS: Record<keyof GameDataCache, string> = {
  weapons:   path.join(BASE_DATA_DIR, 'weapons.json'),
  armor:     path.join(BASE_DATA_DIR, 'armor.json'),
  cyberware: path.join(BASE_DATA_DIR, 'cyberware.json'),
  gear:      path.join(BASE_DATA_DIR, 'gear.json'),
  fashion:   path.join(BASE_DATA_DIR, 'fashion.json'),
  programs:  path.join(BASE_DATA_DIR, 'programs.json'),
  vehicles:  path.join(BASE_DATA_DIR, 'vehicles.json'),
};

export class GameDataService {
  private cache: GameDataCache | null = null;

  constructor(private correctionStore?: CorrectionStoreService) {}

  init(): void {
    // Create directories if needed
    fs.mkdirSync(EXPANSIONS_DIR, { recursive: true });
    fs.mkdirSync(STAGING_DIR, { recursive: true });
    this.loadAll();
  }

  private loadAll(): void {
    // Scan expansions dir for *.json (exclude staging subdirectory).
    // Done first so we know which slugs have expansion files before loading base catalogs.
    const resolvedExpansionsDir = path.resolve(EXPANSIONS_DIR);
    const expansionFiles = fs.existsSync(EXPANSIONS_DIR)
      ? fs.readdirSync(EXPANSIONS_DIR)
          .filter(f => f.endsWith('.json'))
          // SEC: path.basename() strips any traversal sequences from filesystem entries (A03)
          .map(f => path.join(resolvedExpansionsDir, path.basename(f))) // nosemgrep: path-join-resolve-traversal
      : [];

    // If an expansion file exists for the core rulebook slug, skip the static base catalogs —
    // the expansion file is the authoritative version (it has extraction_metadata and source tags).
    // Loading both would merge the same items twice into the in-memory cache.
    const expansionSlugs = new Set(expansionFiles.map(f => path.basename(f, '.json')));
    const skipBase = expansionSlugs.has('cyberpunk-red');

    // Load base catalogs (skipped per-category when an expansion override exists)
    const base: GameDataCache = {
      weapons:   skipBase ? [] : this.readJson(BASE_CATALOGS.weapons),
      armor:     skipBase ? [] : this.readJson(BASE_CATALOGS.armor),
      cyberware: skipBase ? [] : this.readJson(BASE_CATALOGS.cyberware),
      gear:      skipBase ? [] : this.readJson(BASE_CATALOGS.gear),
      fashion:   skipBase ? [] : this.readJson(BASE_CATALOGS.fashion),
      programs:  skipBase ? [] : this.readJson(BASE_CATALOGS.programs),
      vehicles:  skipBase ? [] : this.readJson(BASE_CATALOGS.vehicles),
    };
    if (skipBase) {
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
          if (key in parsed && Array.isArray(parsed[key])) {
            // SEC: Validate each item is a non-null object with a 'name' field (minimum schema)
            const validItems = (parsed[key] as unknown[]).filter(item => {
              if (typeof item !== 'object' || item === null) return false;
              const obj = item as Record<string, unknown>;
              return typeof obj.name === 'string' && obj.name.length > 0 && obj.name.length <= 200;
            });

            const skipped = (parsed[key] as unknown[]).length - validItems.length;
            if (skipped > 0) {
              console.warn(`[GameDataService] Skipped ${skipped} invalid items in ${key} from ${path.basename(filePath)}`);
            }

            const sourceName = path.basename(filePath, '.json');
            const taggedItems = validItems.map(item => {
              const record = item as Record<string, unknown>;
              // Filter __proto__/constructor/prototype keys before spreading to prevent prototype pollution
              const safe: Record<string, unknown> = {};
              for (const k of Object.keys(record)) {
                if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
                  safe[k] = record[k];
                }
              }
              return { ...safe, source: sourceName };
            });
            const categoryValidator = EXPANSION_VALIDATORS[key];
            if (categoryValidator) {
              const catValid = taggedItems.filter(item => categoryValidator(item as Record<string, unknown>));
              const catSkipped = taggedItems.length - catValid.length;
              if (catSkipped > 0) {
                console.warn(`[GameDataService] Skipped ${catSkipped} invalid ${key} items from ${sourceName} (failed category validation)`);
              }
              (base[key] as unknown[]).push(...catValid);
            } else {
              (base[key] as unknown[]).push(...taggedItems);
            }
          }
        }
      } catch (err) {
        console.warn(`[GameDataService] Failed to load expansion ${path.basename(filePath)}:`, err); // nosemgrep: unsafe-formatstring
      }
    }

    // Per-category fallback: if an expansion replaced the base catalogs but produced 0 valid items
    // for a category (e.g. due to extraction errors), fall back to the static base catalog so the
    // category is never empty when real data exists.
    if (skipBase) {
      for (const key of VALID_CATEGORIES) {
        if ((base[key] as unknown[]).length === 0 && key in BASE_CATALOGS) {
          try {
            const fallback = this.readJson(BASE_CATALOGS[key]);
            if (fallback.length > 0) {
              (base[key] as unknown[]).push(...fallback);
              console.log(`[GameDataService] ${key}: expansion returned 0 valid items — fell back to static base catalog (${fallback.length} items)`);
            }
          } catch { /* base catalog may not exist for this category */ }
        }
      }
    }

    // Apply correction overlay: re-apply active admin corrections as final pass.
    if (this.correctionStore) {
      this.applyOverlay(base);
    }

    this.cache = base;
    console.log(`[GameDataService] Loaded: weapons=${base.weapons.length}, armor=${base.armor.length}, cyberware=${base.cyberware.length}, gear=${base.gear.length}, fashion=${base.fashion.length}, programs=${base.programs.length}, vehicles=${base.vehicles.length}`);
  }

  private applyOverlay(data: GameDataCache): void {
    const corrections = this.correctionStore!.listActive();

    // Phase 1: item_remove — process before upserts/patches so removed items don't get patched
    for (const c of corrections.filter(x => x.correction_type === 'item_remove')) {
      if (!VALID_CATEGORIES.has(c.category as keyof GameDataCache)) {
        this.correctionStore!.markStale(c.id, 'item_not_found');
        continue;
      }
      const items = data[c.category as keyof GameDataCache] as Array<Record<string, unknown>>;
      const idx = items.findIndex(
        i => typeof i.name === 'string' && i.name.toLowerCase() === c.item_name.toLowerCase()
      );
      if (idx === -1) {
        // Already gone — idempotent
        this.correctionStore!.markApplied(c.id);
        continue;
      }
      items.splice(idx, 1);
      this.correctionStore!.markApplied(c.id);
    }

    // Phase 2: item_upsert — replace or append by name
    for (const c of corrections.filter(x => x.correction_type === 'item_upsert')) {
      if (!VALID_CATEGORIES.has(c.category as keyof GameDataCache)) {
        this.correctionStore!.markStale(c.id, 'item_not_found');
        continue;
      }
      if (!c.item_json) {
        this.correctionStore!.markStale(c.id, 'item_not_found');
        continue;
      }
      let upsertItem: Record<string, unknown>;
      try {
        upsertItem = JSON.parse(c.item_json) as Record<string, unknown>;
      } catch {
        this.correctionStore!.markStale(c.id, 'item_not_found');
        continue;
      }
      const items = data[c.category as keyof GameDataCache] as Array<Record<string, unknown>>;
      const idx = items.findIndex(
        i => typeof i.name === 'string' && i.name.toLowerCase() === c.item_name.toLowerCase()
      );
      if (idx >= 0) {
        items[idx] = upsertItem;
      } else {
        items.push(upsertItem);
      }
      this.correctionStore!.markApplied(c.id);
    }

    // Phase 3: field_patch — apply per-field corrections to existing items
    for (const c of corrections.filter(x => x.correction_type === 'field_patch' || !x.correction_type)) {
      if (!VALID_CATEGORIES.has(c.category as keyof GameDataCache)) {
        this.correctionStore!.markStale(c.id, 'item_not_found');
        continue;
      }
      const items = data[c.category as keyof GameDataCache] as Array<Record<string, unknown>>;
      const item = items.find(
        i => typeof i.name === 'string' && i.name.toLowerCase() === c.item_name.toLowerCase()
      );
      if (!item) {
        this.correctionStore!.markStale(c.id, 'item_not_found');
        continue;
      }
      // Allow adding new optional fields (old_value = '' signals "field did not exist")
      if (!(c.field in item) && c.old_value !== '') {
        this.correctionStore!.markStale(c.id, 'field_not_found');
        continue;
      }
      const currentVal = String(item[c.field] ?? '');
      // Skip if value already matches new_value (idempotent), but don't mark stale.
      // Mark stale only when source value changed to something unexpected.
      if (currentVal !== c.old_value && currentVal !== c.new_value) {
        this.correctionStore!.markStale(c.id, 'value_changed');
        continue;
      }
      // Type-preserving coercion: numeric → Number, boolean string → boolean, else string
      const existingType = typeof item[c.field];
      if (existingType === 'number') {
        item[c.field] = Number(c.new_value);
      } else if (existingType === 'boolean' || c.new_value === 'true' || c.new_value === 'false') {
        item[c.field] = c.new_value === 'true';
      } else {
        item[c.field] = c.new_value;
      }
      this.correctionStore!.markApplied(c.id);
    }
  }

  private readJson(filePath: string): unknown[] {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    // All base catalog JSONs are top-level arrays (verified: weapons.json, armor.json, fashion.json, etc.)
    // Defensive fallback for expansion files that might use object wrappers
    return Array.isArray(parsed) ? parsed : (parsed as Record<string, unknown[]>).items ?? (parsed as Record<string, unknown[]>).data ?? [];
  }

  reloadGameData(): GameDataCache {
    this.loadAll();
    return this.getAll();
  }

  getAll(): GameDataCache {
    if (!this.cache) throw new Error('GameDataService not initialized');
    return this.cache;
  }

  getWeapons():   unknown[] { return this.getAll().weapons; }
  getArmor():     unknown[] { return this.getAll().armor; }
  getCyberware(): unknown[] { return this.getAll().cyberware; }
  getGear():      unknown[] { return this.getAll().gear; }
  getFashion():   unknown[] { return this.getAll().fashion; }
  getPrograms():  unknown[] { return this.getAll().programs; }
  getVehicles():  unknown[] { return this.getAll().vehicles; }

  getCounts(): Record<keyof GameDataCache, number> {
    const all = this.getAll();
    return {
      weapons:   all.weapons.length,
      armor:     all.armor.length,
      cyberware: all.cyberware.length,
      gear:      all.gear.length,
      fashion:   all.fashion.length,
      programs:  all.programs.length,
      vehicles:  all.vehicles.length,
    };
  }

  /**
   * Look up an item by composite key (e.g. "weapons:knife").
   * Searches the merged catalog (base + expansions) so expansion items are found.
   * Returns the full item object and the catalog category key.
   * Used by InventoryService to derive server-side prices (never trust client prices).
   */
  getItemByKey(itemKey: string): { item: Record<string, unknown>; catalogCategory: string } | undefined {
    const colonIdx = itemKey.indexOf(':');
    if (colonIdx === -1) return undefined;
    const catalogCategory = itemKey.slice(0, colonIdx);
    const name = itemKey.slice(colonIdx + 1);
    // SEC: Validate against VALID_CATEGORIES allowlist to prevent prototype pollution (A08)
    if (!VALID_CATEGORIES.has(catalogCategory as keyof GameDataCache)) return undefined;
    const all = this.getAll();
    const catalog = all[catalogCategory as keyof GameDataCache] as Array<Record<string, unknown>>;
    const item = catalog.find(i => typeof i.name === 'string' && i.name.toLowerCase() === name.toLowerCase());
    if (!item) return undefined;
    return { item, catalogCategory };
  }
}

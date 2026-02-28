import fs from 'fs';
import path from 'path';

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

  init(): void {
    // Create directories if needed
    fs.mkdirSync(EXPANSIONS_DIR, { recursive: true });
    fs.mkdirSync(STAGING_DIR, { recursive: true });
    this.loadAll();
  }

  private loadAll(): void {
    // Load base catalogs
    const base: GameDataCache = {
      weapons:   this.readJson(BASE_CATALOGS.weapons),
      armor:     this.readJson(BASE_CATALOGS.armor),
      cyberware: this.readJson(BASE_CATALOGS.cyberware),
      gear:      this.readJson(BASE_CATALOGS.gear),
      fashion:   this.readJson(BASE_CATALOGS.fashion),
      programs:  this.readJson(BASE_CATALOGS.programs),
      vehicles:  this.readJson(BASE_CATALOGS.vehicles),
    };

    // Scan expansions dir for *.json (exclude staging subdirectory)
    const resolvedExpansionsDir = path.resolve(EXPANSIONS_DIR);
    const expansionFiles = fs.existsSync(EXPANSIONS_DIR)
      ? fs.readdirSync(EXPANSIONS_DIR)
          .filter(f => f.endsWith('.json'))
          // SEC: path.basename() strips any traversal sequences from filesystem entries (A03)
          .map(f => path.join(resolvedExpansionsDir, path.basename(f))) // nosemgrep: path-join-resolve-traversal
      : [];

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
            (base[key] as unknown[]).push(...taggedItems);
          }
        }
      } catch (err) {
        console.warn(`[GameDataService] Failed to load expansion ${path.basename(filePath)}:`, err); // nosemgrep: unsafe-formatstring
      }
    }

    this.cache = base;
    console.log(`[GameDataService] Loaded: weapons=${base.weapons.length}, armor=${base.armor.length}, cyberware=${base.cyberware.length}, gear=${base.gear.length}, fashion=${base.fashion.length}, programs=${base.programs.length}, vehicles=${base.vehicles.length}`);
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
}

// #255 Phase 1: the synthetic Core catalog used by tests instead of the deleted RTG baselines.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { CATALOG_VALIDATORS } from '../catalogGuards.js';
import { catalogIceStatsComplete } from '../iceStats.js';
import { parseTreatmentOptions } from '../../combat/rules.js';
import { CATALOG_CATEGORIES } from '../../types/gamedata.js';
import type { CriticalInjuryRecord, NetrunnerProgram } from '../../types/gamedata.js';
import { ICE_TYPES } from '../../types/netrun.js';
import { GameDataService } from '../../../main/services/GameDataService.js';
import { SYNTHETIC_CORE, SYN_ICE, SYN_WEAPON_EXOTIC, SYN_WEAPON_PISTOL, writeSyntheticCore } from './syntheticCatalog.js';

const dataDir = () => process.env.DATA_DIR!;

describe('synthetic catalog fixture (#255)', () => {
  it('every row passes CATALOG_VALIDATORS for its category, and no category is empty', () => {
    for (const cat of CATALOG_CATEGORIES) {
      const rows = SYNTHETIC_CORE[cat];
      expect(rows.length, cat).toBeGreaterThan(0);
      const rejected = rows.filter(r => !CATALOG_VALIDATORS[cat](r));
      expect(rejected, cat).toEqual([]);
    }
  });

  it('#475: the extended pistol and the invented exotic pass the weapons guard; the exotic is not in SYNTHETIC_CORE', () => {
    expect(SYN_WEAPON_PISTOL).toMatchObject({ hands: 1, ammo_type: 'heavy_pistol' });
    expect(CATALOG_VALIDATORS.weapons(SYN_WEAPON_PISTOL)).toBe(true);
    expect(CATALOG_VALIDATORS.weapons(SYN_WEAPON_EXOTIC)).toBe(true);
    expect(SYN_WEAPON_EXOTIC).toMatchObject({ type: 'exotic', counterpart: SYN_WEAPON_PISTOL.name });
    expect(SYNTHETIC_CORE.weapons.some(w => w.name === SYN_WEAPON_EXOTIC.name)).toBe(false);
  });

  it('writeSyntheticCore + GameDataService gives core status loaded and 11 body + 11 head injury rows', () => {
    const expansionsDir = path.join(fs.mkdtempSync(path.join(dataDir(), 'syn-')), 'expansions');
    writeSyntheticCore(expansionsDir);
    const svc = new GameDataService(undefined, { expansionsDir });
    svc.init();
    expect(svc.getCoreStatus()).toBe('loaded');
    const injuries = svc.getAll()['critical-injuries'] as CriticalInjuryRecord[];
    const rolls = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    for (const location of ['body', 'head'] as const) {
      expect(injuries.filter(r => r.location === location).map(r => r.roll).sort((a, b) => a - b)).toEqual(rolls);
    }
    for (const cat of CATALOG_CATEGORIES) expect(svc.getAll()[cat], cat).toHaveLength(SYNTHETIC_CORE[cat].length + (cat === 'gear' ? SYNTHETIC_CORE.economy.filter((r) => r.kind === 'vehicle-upgrade').length : 0)); // #592: upgrades are sold as gear
  });

  it('every injury quick_fix/treatment cell parses, and the required cell shapes are present', () => {
    const rows = SYNTHETIC_CORE['critical-injuries'] as CriticalInjuryRecord[];
    expect(rows).toHaveLength(22);
    for (const row of rows) {
      expect(parseTreatmentOptions(row.quick_fix), row.quick_fix).not.toBeNull();
      expect(parseTreatmentOptions(row.treatment), row.treatment).not.toBeNull();
      expect(row.death_save_penalty).toBeGreaterThanOrEqual(0);
      expect(row.death_save_penalty).toBeLessThanOrEqual(10);
    }
    expect(rows.some(r => r.quick_fix === 'N/A')).toBe(true);
    const treatments = new Set(rows.map(r => r.treatment));
    for (const t of ['Quick Fix removes Injury Effect permanently', 'First Aid or Paramedic DV13',
      'Paramedic DV15 or Surgery DV13', 'Surgery DV17', 'First Aid DV10']) {
      expect(treatments.has(t), t).toBe(true);
    }
    expect(rows.find(r => r.location === 'head' && r.roll === 9)?.name).toBe('Cracked Skull');
  });

  it('has one Black ICE row per ICE type, each with complete catalog stats and slot_cost 2', () => {
    const programs = SYNTHETIC_CORE.programs as NetrunnerProgram[];
    for (const t of ICE_TYPES) {
      const row = programs.find(p => p.type === 'black_ice' && p.name.toLowerCase() === t);
      expect(row, t).toBe(SYN_ICE[t]);
      expect(catalogIceStatsComplete(row!.stats), t).toBe(true);
      expect(row!.slot_cost).toBe(2);
    }
    expect(programs.filter(p => p.type === 'black_ice')).toHaveLength(12);
  });

  it('uses no row name the old real-data suites asserted (e.g. Broken Ribs, Light Melee Weapon)', () => {
    const DENY = ['Broken Ribs', 'Light Melee Weapon', 'Medium Pistol', 'Neural Link', 'Eraser', 'Sword', 'Hammer',
      'Deckkrash', 'Martial Arts', 'Autofire', 'Handgun', 'Biomonitor'].map(n => n.toLowerCase());
    const names = CATALOG_CATEGORIES.flatMap(cat => SYNTHETIC_CORE[cat]
      .map(r => (r as { name?: unknown }).name)
      .filter((n): n is string => typeof n === 'string')
      .map(n => n.toLowerCase()));
    expect(names.filter(n => DENY.includes(n))).toEqual([]);
  });
});

describe('writeSyntheticCore guard (#255 S3)', () => {
  let outside: string;

  beforeEach(() => {
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'syn-out-'));
  });

  afterEach(() => {
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('(a) refuses a target outside DAEMON_TEST_ROOT and creates nothing', () => {
    expect(() => writeSyntheticCore(path.join(outside, 'exp'))).toThrow();
    expect(fs.existsSync(path.join(outside, 'exp'))).toBe(false);
  });

  it('(b) refuses a target under a symlink (inside DATA_DIR) that points outside', () => {
    const link = path.join(fs.mkdtempSync(path.join(dataDir(), 'syn-b-')), 'link');
    fs.symlinkSync(outside, link);
    expect(() => writeSyntheticCore(path.join(link, 'exp'))).toThrow();
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('(c) refuses when cyberpunk-red.json is a symlink to a file outside; the target is unchanged', () => {
    const dir = fs.mkdtempSync(path.join(dataDir(), 'syn-c-'));
    const victim = path.join(outside, 'victim.json');
    fs.writeFileSync(victim, 'original');
    fs.symlinkSync(victim, path.join(dir, 'cyberpunk-red.json'));
    expect(() => writeSyntheticCore(dir)).toThrow();
    expect(fs.readFileSync(victim, 'utf8')).toBe('original');
  });

  it('(d) refuses when cyberpunk-red.json is a dangling symlink; the link target is not created', () => {
    const dir = fs.mkdtempSync(path.join(dataDir(), 'syn-d-'));
    fs.symlinkSync(path.join(outside, 'nofile'), path.join(dir, 'cyberpunk-red.json'));
    expect(() => writeSyntheticCore(dir)).toThrow();
    expect(fs.existsSync(path.join(outside, 'nofile'))).toBe(false);
  });

  it('(e) refuses when an ancestor of the target is a dangling symlink', () => {
    const dir = fs.mkdtempSync(path.join(dataDir(), 'syn-e-'));
    const dangling = path.join(dir, 'gone');
    fs.symlinkSync(path.join(outside, 'missing-dir'), dangling);
    expect(() => writeSyntheticCore(path.join(dangling, 'exp'))).toThrow();
    expect(fs.existsSync(path.join(outside, 'missing-dir'))).toBe(false);
  });

  it('writes a regular file inside DATA_DIR and replaces an existing regular file', () => {
    const dir = fs.mkdtempSync(path.join(dataDir(), 'syn-ok-'));
    fs.writeFileSync(path.join(dir, 'cyberpunk-red.json'), 'old');
    const file = writeSyntheticCore(dir);
    expect(file).toBe(path.join(dir, 'cyberpunk-red.json'));
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(parsed.extraction_metadata.weapons).toEqual({ status: 'success', count: SYNTHETIC_CORE.weapons.length });
  });
});

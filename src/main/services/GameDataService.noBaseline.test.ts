// #255 Phase 3: no committed baseline catalogs, and no production base directory.
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { GameDataService } from './GameDataService.js';
import { CATALOG_CATEGORIES } from '../../shared/types/gamedata.js';
import { writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const BASELINE_DIR = 'src/shared/data/cyberpunk-red';
// The 11 removed baseline files: every catalog category except lifepath (which never had one).
// lifepath (#260) and situational-modifiers (#468) and role-templates (#484) and net-architecture (#573) never had a baseline file
const BASELINE_FILES = CATALOG_CATEGORIES.filter(c => c !== 'lifepath' && c !== 'situational-modifiers' && c !== 'role-templates' && c !== 'net-architecture' && c !== 'item-repair' && c !== 'medical-services' && c !== 'range-table' && c !== 'special-moves' && c !== 'economy' && c !== 'hazards' && c !== 'npc-stat-blocks' && c !== 'encounters' && c !== 'role-abilities').map(c => `${BASELINE_DIR}/${c}.json`);

/** Files git tracks under BASELINE_DIR. Fails loudly (never a silent pass) without git or a .git checkout. */
function trackedBaselineFiles(): string[] {
  const failure = 'noBaseline: needs git and a .git checkout to list tracked files';
  if (!fs.existsSync(path.join(repoRoot, '.git'))) throw new Error(failure);
  let out: string;
  try {
    out = execFileSync('git', ['ls-files', '-z', '--', BASELINE_DIR], { cwd: repoRoot, encoding: 'utf8' });
  } catch {
    throw new Error(failure);
  }
  return out.split('\0').filter(f => f.length > 0);
}

function emptyExpansionsDir(): string {
  return path.join(fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'no-baseline-')), 'expansions');
}

describe('GameDataService without baseline catalogs (#255)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('git tracks none of the 11 baseline catalog JSONs under src/shared/data/cyberpunk-red/', () => {
    expect(BASELINE_FILES).toHaveLength(11);
    const tracked = trackedBaselineFiles();
    expect(tracked.filter(f => BASELINE_FILES.includes(f))).toEqual([]);
    // The sourcebook hint registry moved out too (#255 Phase 4): no tracked JSON is left in that directory.
    expect(tracked.filter(f => f.endsWith('.json'))).toEqual([]);
  });

  it('no Core file and no baseDataDir -> every category empty, status not_imported, no base-dir read', () => {
    const touched: string[] = [];
    const record = (p: unknown) => { touched.push(String(p)); };
    const realRead = fs.readFileSync;
    const realExists = fs.existsSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      record(p);
      return (realRead as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.readFileSync);
    vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
      record(p);
      return realExists(p);
    });

    const svc = new GameDataService(undefined, { expansionsDir: emptyExpansionsDir() });
    svc.init();
    svc.reloadGameData();
    for (const cat of CATALOG_CATEGORIES) {
      expect(svc.getAll()[cat], cat).toEqual([]);
      expect(svc.getBaseCatalog(cat), cat).toEqual([]);
    }
    expect(svc.getCoreStatus()).toBe('not_imported');
    // The spies are live (the expansions dir is checked), so the next assertion is not vacuous.
    expect(touched.length).toBeGreaterThan(0);
    expect(touched.filter(p => p.includes(BASELINE_DIR) || p.includes(path.join('shared', 'data', 'cyberpunk-red')))).toEqual([]);
  });

  it('a Core file with zero valid weapons keeps weapons empty (no fallback rows without baseDataDir)', () => {
    const expansionsDir = emptyExpansionsDir();
    // One invalid weapon row (no damage, negative cost); every other category keeps its synthetic rows.
    writeSyntheticCore(expansionsDir, { weapons: [{ name: 'Broken Row', type: 'melee', rof: 1, cost: -1, availability: 'costly' }] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const svc = new GameDataService(undefined, { expansionsDir });
    svc.init();
    expect(svc.getAll().weapons).toEqual([]);
    expect(svc.getAll().armor.length).toBeGreaterThan(0);
  });
});

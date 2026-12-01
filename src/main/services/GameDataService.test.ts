import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// SEC: every test uses a temp expansionsDir so it never reads or writes the developer's real
// ./data/expansions (an interrupted run could otherwise leave a fixture that the app then serves
// as a real catalog item, and a local cyberpunk-red.json could change skipBase behavior).
describe('GameDataService', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
  });

  /** A fresh temp expansions dir (not created yet) per call; removed after the test. */
  function tempExpansionsDir(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gds-test-'));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    return path.join(root, 'expansions');
  }

  /** Writes a fixture expansion JSON into the given (possibly new) expansions dir. */
  function writeFixture(expansionsDir: string, file: string, content: unknown): void {
    fs.mkdirSync(expansionsDir, { recursive: true });
    fs.writeFileSync(path.join(expansionsDir, file), JSON.stringify(content));
  }

  it('with no Core file and no baseDataDir every category is empty and core status is not_imported (#255)', async () => {
    const { GameDataService } = await import('./GameDataService.js');
    const { CATALOG_CATEGORIES } = await import('../../shared/types/gamedata.js');
    const svc = new GameDataService(undefined, { expansionsDir: tempExpansionsDir() });
    expect(() => svc.init()).not.toThrow();
    for (const cat of CATALOG_CATEGORIES) expect(svc.getAll()[cat], cat).toEqual([]);
    expect(svc.getCoreStatus()).toBe('not_imported');
  });

  it('reloadGameData returns fresh data', async () => {
    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService(undefined, { expansionsDir: tempExpansionsDir() });
    svc.init();
    const first = svc.getWeapons().length;
    const result = svc.reloadGameData();
    expect(result.weapons.length).toBe(first);
  });

  it('merges expansion JSON into base arrays', async () => {
    const expansionsDir = tempExpansionsDir();
    writeFixture(expansionsDir, '_test-fixture.json', {
      weapons: [{ name: 'TestGun', type: 'ranged', damage: '2d6', rof: 1, cost: 500, availability: 'costly' }]
    });

    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService(undefined, { expansionsDir });
    svc.init();
    const weapons = svc.getWeapons();
    expect(weapons.some((w: any) => w.name === 'TestGun')).toBe(true);
  });

  it('getCounts returns numeric counts for all categories', async () => {
    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService(undefined, { expansionsDir: tempExpansionsDir() });
    svc.init();
    const counts = svc.getCounts();
    expect(typeof counts.weapons).toBe('number');
    expect(typeof counts.armor).toBe('number');
    expect(typeof counts.cyberware).toBe('number');
    expect(typeof counts.gear).toBe('number');
    expect(typeof counts.fashion).toBe('number');
  });

  it('creates expansions and staging directories on init', async () => {
    const expansionsDir = tempExpansionsDir();
    expect(fs.existsSync(expansionsDir)).toBe(false);

    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService(undefined, { expansionsDir });
    svc.init();
    expect(fs.existsSync(expansionsDir)).toBe(true);
    expect(fs.existsSync(path.join(expansionsDir, 'staging'))).toBe(true);
  });

  it('throws when getAll called before init', async () => {
    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService(undefined, { expansionsDir: tempExpansionsDir() });
    expect(() => svc.getAll()).toThrow('GameDataService not initialized');
  });

  it('rejects armor expansion items with missing covers field', async () => {
    const expansionsDir = tempExpansionsDir();
    writeFixture(expansionsDir, '_test-armor-fixture.json', {
      armor: [
        { name: 'ValidArmor', covers: ['head'], sp: 11, penalty: 0, cost: 100, availability: 'costly' },
        { name: 'BadArmor' },  // missing covers — crash-critical
      ]
    });

    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService(undefined, { expansionsDir });
    svc.init();
    const armor = svc.getArmor();
    expect(armor.some((a: any) => a.name === 'ValidArmor')).toBe(true);
    expect(armor.some((a: any) => a.name === 'BadArmor')).toBe(false);
  });

  it('rejects weapon expansion items with invalid type', async () => {
    const expansionsDir = tempExpansionsDir();
    writeFixture(expansionsDir, '_test-weapon-fixture.json', {
      weapons: [
        { name: 'ValidGun', type: 'ranged', damage: '2d6', rof: 1, cost: 500, availability: 'costly' },
        { name: 'BadWeapon', type: 'unknown_type', damage: '1d6', rof: 1, cost: 100, availability: 'costly' },  // invalid type
      ]
    });

    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService(undefined, { expansionsDir });
    svc.init();
    const weapons = svc.getWeapons();
    expect(weapons.some((w: any) => w.name === 'ValidGun')).toBe(true);
    expect(weapons.some((w: any) => w.name === 'BadWeapon')).toBe(false);
  });
});

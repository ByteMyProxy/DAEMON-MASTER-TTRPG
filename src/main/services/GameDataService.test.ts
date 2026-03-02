import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('GameDataService', () => {
  const expansionsDir = path.resolve('./data/expansions');
  let fixturePath: string | undefined;

  afterEach(() => {
    // Clean up any test fixture files
    if (fixturePath && fs.existsSync(fixturePath)) {
      fs.unlinkSync(fixturePath);
      fixturePath = undefined;
    }
  });

  it('loads base catalogs without error', async () => {
    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService();
    // Should not throw — base catalogs exist in the repo
    expect(() => svc.init()).not.toThrow();
    expect(svc.getWeapons().length).toBeGreaterThan(0);
  });

  it('reloadGameData returns fresh data', async () => {
    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService();
    svc.init();
    const first = svc.getWeapons().length;
    const result = svc.reloadGameData();
    expect(result.weapons.length).toBe(first);
  });

  it('merges expansion JSON into base arrays', async () => {
    // Write a fixture expansion JSON into data/expansions/
    fs.mkdirSync(expansionsDir, { recursive: true });
    fixturePath = path.join(expansionsDir, '_test-fixture.json');
    fs.writeFileSync(fixturePath, JSON.stringify({
      weapons: [{ name: 'TestGun', type: 'ranged', damage: '2d6', rof: 1, cost: 500 }]
    }));

    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService();
    svc.init();
    const weapons = svc.getWeapons();
    expect(weapons.some((w: any) => w.name === 'TestGun')).toBe(true);
  });

  it('getCounts returns numeric counts for all categories', async () => {
    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService();
    svc.init();
    const counts = svc.getCounts();
    expect(typeof counts.weapons).toBe('number');
    expect(typeof counts.armor).toBe('number');
    expect(typeof counts.cyberware).toBe('number');
    expect(typeof counts.gear).toBe('number');
    expect(typeof counts.fashion).toBe('number');
  });

  it('creates expansions and staging directories on init', async () => {
    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService();
    svc.init();
    expect(fs.existsSync(expansionsDir)).toBe(true);
    expect(fs.existsSync(path.join(expansionsDir, 'staging'))).toBe(true);
  });

  it('throws when getAll called before init', async () => {
    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService();
    expect(() => svc.getAll()).toThrow('GameDataService not initialized');
  });

  it('rejects armor expansion items with missing covers field', async () => {
    fs.mkdirSync(expansionsDir, { recursive: true });
    fixturePath = path.join(expansionsDir, '_test-armor-fixture.json');
    fs.writeFileSync(fixturePath, JSON.stringify({
      armor: [
        { name: 'ValidArmor', covers: ['head'], sp: 11, penalty: 0, cost: 100, availability: 'costly' },
        { name: 'BadArmor' },  // missing covers — crash-critical
      ]
    }));

    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService();
    svc.init();
    const armor = svc.getArmor();
    expect(armor.some((a: any) => a.name === 'ValidArmor')).toBe(true);
    expect(armor.some((a: any) => a.name === 'BadArmor')).toBe(false);
  });

  it('rejects weapon expansion items with invalid type', async () => {
    fs.mkdirSync(expansionsDir, { recursive: true });
    fixturePath = path.join(expansionsDir, '_test-weapon-fixture.json');
    fs.writeFileSync(fixturePath, JSON.stringify({
      weapons: [
        { name: 'ValidGun', type: 'ranged', damage: '2d6', rof: 1, cost: 500 },
        { name: 'BadWeapon', type: 'unknown_type', damage: '1d6', rof: 1, cost: 100 },  // invalid type
      ]
    }));

    const { GameDataService } = await import('./GameDataService.js');
    const svc = new GameDataService();
    svc.init();
    const weapons = svc.getWeapons();
    expect(weapons.some((w: any) => w.name === 'ValidGun')).toBe(true);
    expect(weapons.some((w: any) => w.name === 'BadWeapon')).toBe(false);
  });
});

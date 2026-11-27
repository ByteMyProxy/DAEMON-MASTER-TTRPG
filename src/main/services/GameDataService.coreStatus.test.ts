// #254 Phase 1: GameDataService.getCoreStatus() from loadAll (temp expansionsDir/baseDataDir; never ./data).
// Expected values are hand-derived from the plan (coreStatus: !skipBase -> not_imported; core valid items > 0 -> loaded; else no_items).
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GameDataService } from './GameDataService.js';

const W = { name: 'Test Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 12, cost: 50, skill: 'Handgun', concealable: true, availability: 'costly' };

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function setup(expansions: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-254-'));
  const baseDataDir = path.join(root, 'base');
  const expansionsDir = path.join(root, 'expansions');
  const templatesDir = path.join(root, 'no-tpl');
  fs.mkdirSync(baseDataDir);
  fs.mkdirSync(expansionsDir);
  for (const [k, v] of Object.entries(expansions)) {
    fs.writeFileSync(path.join(expansionsDir, `${k}.json`), typeof v === 'string' ? v : JSON.stringify(v));
  }
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const svc = new GameDataService(undefined, { baseDataDir, expansionsDir, templatesDir });
  svc.init();
  return { svc, expansionsDir };
}

describe('GameDataService.getCoreStatus (#254)', () => {
  it('no expansion files -> not_imported', () => {
    expect(setup().svc.getCoreStatus()).toBe('not_imported');
  });
  it('only a supplement (hot-pursuit.json) with one valid weapon -> not_imported', () => {
    expect(setup({ 'hot-pursuit': { weapons: [W] } }).svc.getCoreStatus()).toBe('not_imported');
  });
  it('cyberpunk-red.json with one valid weapon -> loaded', () => {
    expect(setup({ 'cyberpunk-red': { weapons: [W] } }).svc.getCoreStatus()).toBe('loaded');
  });
  it('cyberpunk-red.json {"weapons":[]} -> no_items', () => {
    expect(setup({ 'cyberpunk-red': { weapons: [] } }).svc.getCoreStatus()).toBe('no_items');
  });
  it('cyberpunk-red.json that is not JSON -> no_items', () => {
    expect(setup({ 'cyberpunk-red': 'not json {' }).svc.getCoreStatus()).toBe('no_items');
  });
  it('core file removed then reloadGameData() -> not_imported', () => {
    const { svc, expansionsDir } = setup({ 'cyberpunk-red': { weapons: [W] } });
    expect(svc.getCoreStatus()).toBe('loaded');
    fs.unlinkSync(path.join(expansionsDir, 'cyberpunk-red.json'));
    svc.reloadGameData();
    expect(svc.getCoreStatus()).toBe('not_imported');
  });
});

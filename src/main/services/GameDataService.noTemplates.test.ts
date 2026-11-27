// #353 Phase 4 (plan .omc/02_plans/issue-353.md). Owner decision on #255 (2026-11-08): "the runtime template fill is
// removed (catalog is empty until import). Template files remain only as test fixtures and schema examples."
// Expected: with empty base and expansion dirs and the service's default options, every category is [] and nothing
// carries source 'template'; the #258 example items are not purchasable. Temp dirs only; never touches ./data.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GameDataService } from './GameDataService.js';
import { CATALOG_CATEGORIES } from '../../shared/types/gamedata.js';

const roots: string[] = [];
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true });
});

function emptyService() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-353-'));
  roots.push(root);
  const baseDataDir = path.join(root, 'base');
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(baseDataDir);
  fs.mkdirSync(expansionsDir);
  const svc = new GameDataService(undefined, { baseDataDir, expansionsDir });
  svc.init();
  return svc;
}

describe('GameDataService: no runtime template fill (#353)', () => {
  it('empty base and no imports -> every category is empty', () => {
    const all = emptyService().getAll() as Record<string, unknown[]>;
    for (const cat of CATALOG_CATEGORIES) expect(all[cat]).toEqual([]);
  });

  it('no item ever carries source "template"', () => {
    const all = emptyService().getAll() as Record<string, Array<Record<string, unknown>>>;
    const tagged = CATALOG_CATEGORIES.flatMap(c => all[c] ?? []).filter(i => i.source === 'template');
    expect(tagged).toEqual([]);
  });

  it('the #258 example items cannot be priced', () => {
    const svc = emptyService();
    // Composite key "<category>:<name>" (GameDataService.getItemByKey).
    expect(svc.getItemByKey('armor:[EXAMPLE] Sample Jacket')).toBeUndefined();
    expect(svc.getItemByKey('weapons:[EXAMPLE] Sample Pistol')).toBeUndefined();
  });
});

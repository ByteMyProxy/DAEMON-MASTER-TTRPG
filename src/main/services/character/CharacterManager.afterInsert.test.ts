// Issue #309: CharacterManager.create runs `afterInsert` inside its transaction, so a failing
// inventory clone (campaign export) leaves no inventory-less library character behind.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from '../inventory/InventoryService.js';
import { CharacterManager } from './CharacterManager.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import { legalBuild } from '../../../shared/data/__fixtures__/legalCharacter.js';

let root: string;
let db: DatabaseService;
let manager: CharacterManager;

const makeChar = (name: string): CyberpunkCharacter => ({
  name,
  role: 'Solo',
  ...legalBuild({ BODY: 5, EMP: 5 }),
  hp: { current: 25, max: 25 },
  cyberware: [], gear: [], weapons: [],
});

const countByName = (name: string): number =>
  (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM characters WHERE name = ?').get(name) as { n: number }).n;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'char-after-insert-'));
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(expansionsDir);
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  const gameData = new GameDataService(undefined, { expansionsDir });
  gameData.init();
  manager = new CharacterManager(db, new InventoryService(db, gameData));
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('CharacterManager.create afterInsert (#309)', () => {
  it('rolls back the character row when afterInsert throws', async () => {
    await expect(
      manager.create(
        { data: makeChar('Rollback Test'), origin: 'exported' },
        { skipInventorySeed: true, afterInsert: () => { throw new Error('clone failed'); } },
      ),
    ).rejects.toThrow('clone failed');
    expect(countByName('Rollback Test')).toBe(0);
  });

  it('rejects an async afterInsert and rolls the character row back', async () => {
    await expect(
      manager.create(
        { data: makeChar('Async Hook Test'), origin: 'exported' },
        { skipInventorySeed: true, afterInsert: (async () => {}) as unknown as () => void },
      ),
    ).rejects.toThrow('afterInsert must be synchronous');
    expect(countByName('Async Hook Test')).toBe(0);
  });

  it('passes the new character id to afterInsert and keeps the row on success', async () => {
    let seen: string | null = null;
    const created = await manager.create(
      { data: makeChar('Commit Test'), origin: 'exported' },
      { skipInventorySeed: true, afterInsert: (id) => { seen = id; } },
    );
    expect(seen).toBe(created.id);
    expect(countByName('Commit Test')).toBe(1);
  });
});

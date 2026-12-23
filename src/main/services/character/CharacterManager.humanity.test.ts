// Epic #294: a library sheet save must not overwrite the server-authoritative Humanity in characters.data.
// A stored valid humanity is kept and the client's value ignored; with no stored humanity the client value is accepted.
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

const makeChar = (humanity?: number): CyberpunkCharacter => ({
  name: 'Sheet',
  role: 'Solo',
  ...legalBuild({ BODY: 5, EMP: 6 }),
  hp: { current: 25, max: 25 },
  cyberware: [], gear: [], weapons: [],
  ...(humanity === undefined ? {} : { humanity }),
});

const storedHumanity = (id: string): unknown =>
  (JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data) as Record<string, unknown>).humanity;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'char-humanity-'));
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

describe('CharacterManager.update keeps the stored Humanity (#294)', () => {
  it('a stored valid humanity is kept and the client value ignored', async () => {
    const created = await manager.create({ data: makeChar(40) }, { skipInventorySeed: true });
    const updated = await manager.update(created.id, { data: { ...makeChar(60), name: 'Renamed' } });
    expect(storedHumanity(created.id)).toBe(40);
    expect(updated.data.humanity).toBe(40);
    expect(updated.data.name).toBe('Renamed');
  });

  it('a stored valid humanity is kept when the client omits it', async () => {
    const created = await manager.create({ data: makeChar(40) }, { skipInventorySeed: true });
    await manager.update(created.id, { data: makeChar() });
    expect(storedHumanity(created.id)).toBe(40);
  });

  it('with no stored humanity the client value is accepted', async () => {
    const created = await manager.create({ data: makeChar() }, { skipInventorySeed: true });
    expect(storedHumanity(created.id)).toBeUndefined();
    const updated = await manager.update(created.id, { data: makeChar(50) });
    expect(storedHumanity(created.id)).toBe(50);
    expect(updated.data.humanity).toBe(50);
  });
});

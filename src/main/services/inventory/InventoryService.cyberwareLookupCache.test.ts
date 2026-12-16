// Issue #477 R-S1: the server builds the cyberware install lookup once per catalog array (`cachedCyberwareLookup`),
// not once per call. `readCyberware` is wrapped to record the lookup it receives; `makeCyberwareLookup` is not
// visible here (the cache calls it internally), so identity of the received lookup is the evidence.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import type { CyberwareLookup } from '../../../shared/data/cyberwareInstall.js';

const seen: CyberwareLookup[] = [];
vi.mock('../../../shared/data/cyberwareInstall.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../../shared/data/cyberwareInstall.js')>();
  return {
    ...orig,
    readCyberware: (...args: Parameters<typeof orig.readCyberware>) => {
      seen.push(args[1]);
      return orig.readCyberware(...args);
    },
  };
});

const { DatabaseService } = await import('../database/sqlite.js');
const { GameDataService } = await import('../GameDataService.js');
const { InventoryService } = await import('./InventoryService.js');
const { getDataDir } = await import('../../utils/dataDir.js');

const CW = { humanity_loss: '2', cost: 100, install: 'clinic' };
const CATALOG = [
  { ...CW, type: 'cyberlimbs', name: 'Cyberarm', foundational: true, slots_provided: 4 },
  { ...CW, name: '[EXAMPLE] Grip Pad', type: 'cyberlimbs', requires: 'Cyberarm' },
];

let root: string;
let expansionsDir: string;
let db: InstanceType<typeof DatabaseService>;
let gds: InstanceType<typeof GameDataService>;
let svc: InstanceType<typeof InventoryService>;

beforeEach(() => {
  seen.length = 0;
  root = fs.mkdtempSync(path.join(getDataDir(), 'inv-cw-cache-'));
  expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(expansionsDir);
  fs.writeFileSync(path.join(expansionsDir, 'cyberpunk-red.json'), JSON.stringify({ cyberware: CATALOG }));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  gds = new GameDataService(undefined, { expansionsDir });
  gds.init();
  svc = new InventoryService(db, gds);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function character(): string {
  const id = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare('INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, 'T', 'Solo', JSON.stringify({ name: 'T', role: 'Solo', stats: { EMP: 5, BODY: 5 } }), now, now);
  svc.adjustBalance(id, 10000, 'test funds');
  return id;
}

describe('cyberware lookup cache (#477, R-S1)', () => {
  it('two install calls use the one lookup built for the catalog array', () => {
    const c = character();
    const [arm] = svc.checkout(c, [{ itemKey: 'cyberware:Cyberarm', quantity: 1 }], 'street').items.map(i => i.id);
    const [pad] = svc.checkout(c, [{ itemKey: 'cyberware:[EXAMPLE] Grip Pad', quantity: 1 }], 'street').items.map(i => i.id);
    svc.installCyberware(c, arm, 'left');
    svc.installCyberware(c, pad, 'left');
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(new Set(seen).size).toBe(1);
  });

  it('a reload replaces the catalog array, so the next call gets a different lookup', () => {
    const c = character();
    const [arm] = svc.checkout(c, [{ itemKey: 'cyberware:Cyberarm', quantity: 1 }], 'street').items.map(i => i.id);
    svc.installCyberware(c, arm, 'left');
    const first = seen[seen.length - 1];
    gds.reloadGameData();
    svc.uninstallCyberware(c, arm);
    expect(seen[seen.length - 1]).not.toBe(first);
  });
});

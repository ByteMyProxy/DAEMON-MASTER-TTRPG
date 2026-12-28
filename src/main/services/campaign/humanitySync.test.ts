// Issue #292 (plan: .omc/02_plans/issue-292.md, Phase 3). characters.data.humanity is authoritative;
// world-state.json is a mirror overlaid on every read. Harness: temp DATA_DIR campaign + real DatabaseService,
// CampaignManager, SessionManager (snapshot-fidelity.test.ts pattern). For the pending-roll test (A2): an
// InventoryService constructed with an injected rng (sequence) and clock (`now`), and a GameDataService backed by a
// temp expansionsDir/cyberpunk-red.json holding one literal cyberware row
// { name: 'Neural Link', type: 'neuralware', humanity_loss: '7 (2d6)', foundational: true, slots_provided: 5,
//   cost 100, install 'clinic' } (the #288 InventoryService.cyberware.test.ts harness).
// Valid Humanity everywhere (overlay, mirror, restore) = a finite number in [-100, 100]; anything else is removed.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { makeOlder } from './__fixtures__/olderSnapshot.js';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from '../inventory/InventoryService.js';
import { CampaignManager } from './CampaignManager.js';
import { SessionManager } from './SessionManager.js';
import { CombatService } from '../combat/CombatService.js';
import { updateJson } from '../../utils/json.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import { installAverage } from '../inventory/__fixtures__/installAverage.js';

const NEURAL_LINK = { name: 'Neural Link', type: 'neuralware', humanity_loss: '7 (2d6)', foundational: true, slots_provided: 5, cost: 100, install: 'clinic' };
const T0 = Date.parse('2026-11-08T10:00:00.000Z');

let queue: number[] = [];
const rng = vi.fn((_min: number, _max: number): number => {
  const v = queue.shift();
  if (v === undefined) throw new Error('rng exhausted');
  return v;
});

let root: string;
let db: DatabaseService;
let inv: InventoryService;
let cm: CampaignManager;
let sm: SessionManager;
let combat: CombatService;
let campaignId: string;
let rowId: string;

const CHARACTER: CyberpunkCharacter = {
  name: 'Chrome', role: 'Solo',
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 4 },
  humanity: 40, ip: 3,
} as CyberpunkCharacter;

const wsPath = (id = campaignId) => path.join(root, 'campaigns', id, 'world-state.json');
const readWs = (id = campaignId): WorldState => JSON.parse(fs.readFileSync(wsPath(id), 'utf8')) as WorldState;
function writeWs(mutate: (ws: WorldState) => void, id = campaignId): void {
  const ws = readWs(id);
  mutate(ws);
  fs.writeFileSync(wsPath(id), JSON.stringify(ws));
}
const rawData = (id = rowId): string => (db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data;
function setData(mutate: (d: Record<string, unknown>) => void, id = rowId): void {
  const d = JSON.parse(rawData(id)) as Record<string, unknown>;
  mutate(d);
  db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify(d), id);
}
const dataHumanity = (id = rowId): unknown => (JSON.parse(rawData(id)) as Record<string, unknown>).humanity;

async function newCampaign(character: CyberpunkCharacter | null): Promise<{ campaignId: string; rowId: string | null }> {
  const campaign = await cm.create({ name: `Camp ${Math.random().toString(36).slice(2, 8)}`, tone: 'gritty' });
  if (!character) return { campaignId: campaign.id, rowId: null };
  await cm.assignCharacter(campaign.id, structuredClone(character));
  const row = db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaign.id) as { id: string };
  return { campaignId: campaign.id, rowId: row.id };
}

function snapshotFile(dataPath: string): string { return path.join(root, dataPath); }
function editSnapshot(dataPath: string, mutate: (env: Record<string, unknown>) => unknown): void {
  const env = JSON.parse(fs.readFileSync(snapshotFile(dataPath), 'utf8')) as Record<string, unknown>;
  const next = mutate(env) ?? env;
  fs.writeFileSync(snapshotFile(dataPath), JSON.stringify(next));
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'humanity-sync-'));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  const expansionsDir = fs.mkdtempSync(path.join(root, 'expansions-'));
  fs.writeFileSync(path.join(expansionsDir, 'cyberpunk-red.json'), JSON.stringify({ cyberware: [NEURAL_LINK] }));
  const gds = new GameDataService(undefined, { expansionsDir });
  gds.init();
  queue = [];
  rng.mockClear();
  inv = new InventoryService(db, gds, { rng, now: () => T0 });
  cm = new CampaignManager(db, root, inv);
  sm = new SessionManager(db, cm, root);
  combat = new CombatService(db, cm, gds, root, inv);
  const made = await newCampaign(CHARACTER);
  campaignId = made.campaignId;
  rowId = made.rowId!;
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('humanity overlay and mirror (#292)', () => {
  it('getCharacterData overlays humanity from characters.data', async () => {
    setData(d => { d.humanity = 33; });
    expect(readWs().character?.humanity).toBe(40);
    expect((await combat.getCharacterData(campaignId)).character?.humanity).toBe(33);
  });

  it('the overlay deletes humanity when characters.data has no valid value', async () => {
    for (const bad of ['absent', '33', 500, null] as const) {
      setData(d => { if (bad === 'absent') delete d.humanity; else d.humanity = bad; });
      const got = await combat.getCharacterData(campaignId);
      expect(got.character).not.toBeNull();
      expect(got.character).not.toHaveProperty('humanity');
      const exported = await cm.exportCharacter(campaignId);
      expect(exported).not.toBeNull();
      expect(exported).not.toHaveProperty('humanity');
      expect(readWs().character?.humanity).toBe(40);
    }
  });

  it('exportCharacter overlays humanity and the IP fields', async () => {
    setData(d => { d.humanity = 33; d.ip = 12; });
    expect(readWs().character?.ip).toBe(3);
    const exported = await cm.exportCharacter(campaignId);
    expect(exported?.humanity).toBe(33);
    expect(exported?.ip).toBe(12);
  });

  it('mirror writes the absolute current value', async () => {
    setData(d => { d.humanity = 33; });
    await cm.mirrorCharacterSheet(campaignId);
    expect(readWs().character?.humanity).toBe(33);
    setData(d => { d.humanity = 30; });
    await cm.mirrorCharacterSheet(campaignId);
    expect(readWs().character?.humanity).toBe(30);
    setData(d => { delete d.humanity; });
    await cm.mirrorCharacterSheet(campaignId);
    expect(readWs().character).not.toHaveProperty('humanity');
  });

  it('mirror is a no-op without a world-state character', async () => {
    writeWs(ws => { ws.character = null; });
    setData(d => { d.humanity = 33; });
    const before = fs.readFileSync(wsPath(), 'utf8');
    await cm.mirrorCharacterSheet(campaignId);
    expect(JSON.parse(fs.readFileSync(wsPath(), 'utf8'))).toEqual(JSON.parse(before));
    expect(readWs().character).toBeNull();
  });

  it('a delayed mirror after a restore writes the restored value', async () => {
    setData(d => { d.humanity = 33; });
    const restored = JSON.stringify({ ...(JSON.parse(rawData()) as Record<string, unknown>), humanity: 40 });
    const first = updateJson<WorldState>(wsPath(), state => {
      db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(restored, rowId);
      return state;
    }, readWs(), root);
    const mirror = cm.mirrorCharacterSheet(campaignId);
    await Promise.all([first, mirror]);
    expect(readWs().character?.humanity).toBe(40);
  });
});

describe('snapshots and humanity (#292)', () => {
  it('capture overlays humanity', async () => {
    setData(d => { d.humanity = 33; });
    const snap = await sm.saveSnapshot(campaignId, 'cap');
    const env = JSON.parse(fs.readFileSync(snapshotFile(snap.data_path), 'utf8')) as { world_state: WorldState };
    expect(env.world_state.character?.humanity).toBe(33);
    expect(readWs().character?.humanity).toBe(40);
  });

  it('restore writes characters.data humanity with the inventory', async () => {
    inv.adjustBalance(rowId, 1000, 'funds');
    const [nl] = inv.checkout(rowId, [{ itemKey: 'cyberware:Neural Link', quantity: 1 }], 'street').items.map(i => i.id);
    const snap = await sm.saveSnapshot(campaignId, 'before-install');
    installAverage(inv, rowId, nl);
    await cm.mirrorCharacterSheet(campaignId);
    expect(dataHumanity()).toBe(33);
    expect(readWs().character?.humanity).toBe(33);
    await sm.restoreSnapshot(snap.id, campaignId);
    expect(dataHumanity()).toBe(40);
    expect(readWs().character?.humanity).toBe(40);
    const row = db.getDatabase().prepare('SELECT equipped FROM character_inventory WHERE id = ?').get(nl) as { equipped: number };
    expect(row.equipped).toBe(0);
  });

  it('restore writes maximum HP, Death Save and the sheet areas back to the row (#487)', async () => {
    const stored = () => JSON.parse(rawData()) as Record<string, unknown>;
    writeWs(ws => { Object.assign(ws.character!, { hp: { current: 12, max: 35 }, death_save: 5, housing: '[EXAMPLE] Cube' }); });
    setData(d => { Object.assign(d, { hp: { current: 35, max: 35 }, death_save: 5, housing: '[EXAMPLE] Cube' }); });
    const snap = await sm.saveSnapshot(campaignId, 'vitals');
    setData(d => { Object.assign(d, { hp: { current: 60, max: 60 }, death_save: 9, housing: 'Moved', hp_max_override: 60 }); });
    await cm.mirrorCharacterSheet(campaignId);
    expect(readWs().character).toMatchObject({ hp: { current: 37, max: 60 }, death_save: 9, housing: 'Moved' });
    await sm.restoreSnapshot(snap.id, campaignId);
    expect(stored()).toMatchObject({ hp: { current: 12, max: 35 }, death_save: 5, housing: '[EXAMPLE] Cube' });
    expect(stored()).not.toHaveProperty('hp_max_override');
    expect(readWs().character).toMatchObject({ hp: { current: 12, max: 35 }, housing: '[EXAMPLE] Cube' });
  });

  it('restore writes humanity when the envelope has no inventory', async () => {
    const snap = await sm.saveSnapshot(campaignId, 'no-inv');
    editSnapshot(snap.data_path, env => { env.inventory = null; });
    setData(d => { d.humanity = 33; });
    await sm.restoreSnapshot(snap.id, campaignId);
    expect(dataHumanity()).toBe(40);
  });

  it('V1 restore writes humanity to the DB-verified owner row', async () => {
    const snap = await sm.saveSnapshot(campaignId, 'v1');
    editSnapshot(snap.data_path, env => env.world_state);
    setData(d => { d.humanity = 33; });
    await sm.restoreSnapshot(snap.id, campaignId);
    expect(dataHumanity()).toBe(40);
    expect(readWs().character?.humanity).toBe(40);

    const bare = await newCampaign(null);
    const snap2 = await sm.saveSnapshot(bare.campaignId, 'v1-bare');
    editSnapshot(snap2.data_path, env => ({ ...(env.world_state as Record<string, unknown>), character: { ...CHARACTER, humanity: 20 } }));
    const allBefore = db.getDatabase().prepare('SELECT id, data FROM characters ORDER BY id').all();
    await sm.restoreSnapshot(snap2.id, bare.campaignId);
    expect(readWs(bare.campaignId).character?.humanity).toBe(20);
    expect(db.getDatabase().prepare('SELECT id, data FROM characters ORDER BY id').all()).toEqual(allBefore);
  });

  it('an older envelope never clears the sheet areas, and its maximum HP takes the override with it (#487)', async () => {
    writeWs(ws => { Object.assign(ws.character!, { hp: { current: 50, max: 40 }, death_save: 5 }); });
    const snap = await sm.saveSnapshot(campaignId, 'v4-areas');
    editSnapshot(snap.data_path, env => {
      env.snapshot_version = 4;
      const ch = (env.world_state as { character: Record<string, unknown> }).character;
      Object.assign(ch, { hp: { current: 50, max: 40 } });
      for (const k of ['housing', 'hp_max_override']) delete ch[k];
    });
    setData(d => { Object.assign(d, { hp: { current: 60, max: 60 }, housing: '[EXAMPLE] Loft', hp_max_override: 60 }); });
    await sm.restoreSnapshot(snap.id, campaignId);
    const row = JSON.parse(rawData());
    expect(row).toMatchObject({ hp: { current: 40, max: 40 }, housing: '[EXAMPLE] Loft' });
    expect(row).not.toHaveProperty('hp_max_override');
    expect(readWs().character!.hp).toEqual({ current: 40, max: 40 });
  });

  it('restore keeps a living pending roll', async () => {
    inv.adjustBalance(rowId, 1000, 'funds');
    const [nl] = inv.checkout(rowId, [{ itemKey: 'cyberware:Neural Link', quantity: 1 }], 'street').items.map(i => i.id);
    const snap = await sm.saveSnapshot(campaignId, 'pending');
    queue = [3, 4];
    expect(inv.rollHumanityLossForInstall(rowId, nl)).toMatchObject({ dice: [3, 4], total: 7 });
    await sm.restoreSnapshot(snap.id, campaignId);
    const pending = db.getDatabase().prepare('SELECT item_key, dice FROM cyberware_hl_pending WHERE character_id = ?').all(rowId) as Array<{ item_key: string; dice: string }>;
    expect(pending).toEqual([{ item_key: 'cyberware:neural link', dice: '[3,4]' }]);
    queue = [1, 1];
    expect(inv.rollHumanityLossForInstall(rowId, nl)).toMatchObject({ dice: [3, 4], total: 7 });
    expect(rng).toHaveBeenCalledTimes(2);
  });

  it('restore removes humanity when the envelope carries no valid value', async () => {
    const other = await newCampaign({ ...CHARACTER, humanity: 25 } as CyberpunkCharacter);
    const otherBefore = rawData(other.rowId!);
    for (const bad of ['absent', -500, 101, '33'] as const) {
      const snap = await sm.saveSnapshot(campaignId, `bad-${String(bad)}`);
      editSnapshot(snap.data_path, env => {
        const ch = (env.world_state as { character: Record<string, unknown> }).character;
        if (bad === 'absent') delete ch.humanity; else ch.humanity = bad;
      });
      setData(d => { d.humanity = 33; });
      await sm.restoreSnapshot(snap.id, campaignId);
      expect(JSON.parse(rawData())).not.toHaveProperty('humanity');
      expect((await combat.getCharacterData(campaignId)).character).not.toHaveProperty('humanity');
    }
    expect(rawData(other.rowId!)).toBe(otherBefore);
  });

  it('pre-v4 restore without a valid humanity leaves the stored value; v4 without the key resets it (#294)', async () => {
    const v4 = await sm.saveSnapshot(campaignId, 'v4-absent');
    editSnapshot(v4.data_path, env => { delete (env.world_state as { character: Record<string, unknown> }).character.humanity; });
    setData(d => { d.humanity = 35; });
    await sm.restoreSnapshot(v4.id, campaignId);
    expect(JSON.parse(rawData())).not.toHaveProperty('humanity');

    for (const version of [2, 3] as const) {
      for (const bad of ['absent', -500, '33'] as const) {
        const snap = await sm.saveSnapshot(campaignId, `v${version}-${String(bad)}`);
        editSnapshot(snap.data_path, env => {
          env.snapshot_version = version;
          const ch = (env.world_state as { character: Record<string, unknown> }).character;
          if (bad === 'absent') delete ch.humanity; else ch.humanity = bad;
        });
        setData(d => { d.humanity = 35; });
        await sm.restoreSnapshot(snap.id, campaignId);
        expect(dataHumanity()).toBe(35);
      }
    }

    const v1 = await sm.saveSnapshot(campaignId, 'v1-absent');
    editSnapshot(v1.data_path, env => {
      const ws = env.world_state as { character: Record<string, unknown> };
      delete ws.character.humanity;
      return ws;
    });
    setData(d => { d.humanity = 35; });
    await sm.restoreSnapshot(v1.id, campaignId);
    expect(dataHumanity()).toBe(35);

    const v3 = await sm.saveSnapshot(campaignId, 'v3-valid');
    editSnapshot(v3.data_path, env => {
      env.snapshot_version = 3;
      (env.world_state as { character: Record<string, unknown> }).character.humanity = 20;
    });
    setData(d => { d.humanity = 35; });
    await sm.restoreSnapshot(v3.id, campaignId);
    expect(dataHumanity()).toBe(20);
  });

  it('restore leaves characters.data unchanged when the envelope has no character object', async () => {
    const snap = await sm.saveSnapshot(campaignId, 'null-char');
    makeOlder(root, snap.data_path, env => { env.world_state.character = null; });
    setData(d => { d.humanity = 33; });
    const before = rawData();
    await sm.restoreSnapshot(snap.id, campaignId);
    expect(rawData()).toBe(before);

    const snapV1 = await sm.saveSnapshot(campaignId, 'null-char-v1');
    editSnapshot(snapV1.data_path, env => ({ ...(env.world_state as Record<string, unknown>), character: null }));
    await sm.restoreSnapshot(snapV1.id, campaignId);
    expect(rawData()).toBe(before);
  });
});

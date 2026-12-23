// #473 Phase 4: jack-in loads the deck and programs a character bought at creation (or at the Market) from the
// inventory, but only `programs` rows whose `programs:<name>` key resolves (S2, S3), with the fallback deck rule (A4).
// Real SQLite + CharacterManager + InventoryService + CampaignManager over the synthetic catalog ([EXAMPLE] rows only)
// in this file's DATA_DIR.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { NetrunningService } from './NetrunningService.js';
import { installKit } from './__fixtures__/dive.js';
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { CharacterManager } from '../character/CharacterManager.js';
import { InventoryService } from '../inventory/InventoryService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { getDataDir } from '../../utils/dataDir.js';
import { updateJson } from '../../utils/json.js';
import type { LLMClient } from '../llm/LLMClient.js';
import type { NetFloor } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import {
  SYNTHETIC_CORE, SYN_PROGRAM_ATTACKER_DUAL, SYN_PROGRAM_BOOSTER, SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_DEFENDER,
  writeSyntheticCore,
} from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../../shared/data/__fixtures__/legalCharacter.js';

const SPARE_DECK = { ...SYN_PROGRAM_CYBERDECK, name: '[EXAMPLE] Spare Deck', effect: 'A second synthetic deck.' };
const FLOORS: NetFloor[] = [{ level: '0', floor_type: 'empty', description: 'Entry node', ice: [] }];
const ARCH = 'corp-server';

let root: string;
let expansionsDir: string;
let db: DatabaseService;
let gds: GameDataService;
let inv: InventoryService;
let cm: CharacterManager;
let campaigns: CampaignManager;
let service: NetrunningService;

const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;
const overrides = { programs: [...SYNTHETIC_CORE.programs, SPARE_DECK] };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(getDataDir(), 'netrun-creation-'));
  expansionsDir = path.join(root, 'expansions');
  writeSyntheticCore(expansionsDir, overrides);
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  gds = new GameDataService(undefined, { expansionsDir });
  gds.init();
  inv = new InventoryService(db, gds);
  cm = new CharacterManager(db, inv);
  campaigns = new CampaignManager(db, root, inv);
  service = new NetrunningService(db, campaigns, llm, gds, root);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const makeChar = (o: Partial<CyberpunkCharacter> = {}): CyberpunkCharacter => ({
  name: '[EXAMPLE] Vex', role: 'Netrunner',
  ...legalBuild({ BODY: 5, EMP: 5 }),
  cyberware: [], gear: [], weapons: [],
  ...o,
});
const program = (name: string) => ({ name, cost: 0, category: 'Program' });
const tool = (name: string) => ({ name, cost: 0, category: 'Tools' });

/** Create a library character, assign it to a new campaign (inventory cloned), save an architecture. */
async function createAndAssign(data: CyberpunkCharacter, beforeAssign?: (libraryId: string) => void) {
  const c = await cm.create({ data });
  beforeAssign?.(c.id);
  const campaign = await campaigns.create({ name: '[EXAMPLE] Run', tone: 'gritty' });
  await campaigns.assignCharacter(campaign.id, c.data, c.id);
  await service.saveArchitecture(campaign.id, ARCH, FLOORS);
  const charId = (db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaign.id) as { id: string }).id;
  installKit(db, charId);
  return { libraryId: c.id, campaignId: campaign.id, charId };
}

/** A Market-shape inventory row (checkout inserts equipped 0; the test sets the flag it needs). */
function insertRow(characterId: string, category: string, name: string, equipped: 0 | 1, key = `${category}:${name}`): void {
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?, ?, NULL)
  `).run(uuidv4(), characterId, key, name, category, JSON.stringify({ name }), new Date().toISOString(), equipped);
}

const setEquipped = (characterId: string, name: string) =>
  db.getDatabase().prepare('UPDATE character_inventory SET equipped = 1 WHERE character_id = ? AND item_name = ?').run(characterId, name);

const programNames = async (campaignId: string, deckName?: string) => {
  const { programs } = await service.jackIn(campaignId, ARCH, deckName);
  await service.jackOutUnsafe(campaignId);
  return programs.map(p => p.name);
};
const refusedDeck = (campaignId: string, deckName?: string) =>
  expect(service.jackIn(campaignId, ARCH, deckName)).rejects.toMatchObject({ statusCode: 409, message: NETRUN_ERRORS.NO_DECK });

describe('jack-in after character creation (#473)', () => {
  it('a created Netrunner jacks in with the bought deck and programs', async () => {
    const { libraryId, campaignId } = await createAndAssign(makeChar({
      gear: [program(SYN_PROGRAM_CYBERDECK.name), program('Glimmerscan'), program('Lattice Wall'), program('Spikefork')],
    }));
    // Order is the inventory's (acquired_at, id): the campaign copy gets fresh ids, so compare as a set.
    expect((await programNames(campaignId)).sort()).toEqual(['Glimmerscan', 'Lattice Wall', 'Spikefork']);
    const spent = SYN_PROGRAM_CYBERDECK.cost + SYN_PROGRAM_BOOSTER.cost + SYN_PROGRAM_DEFENDER.cost + SYN_PROGRAM_ATTACKER_DUAL.cost;
    expect(inv.getBalance(libraryId)).toBe(2550 - spent);
    expect(inv.getBalance(libraryId)).toBe(1730);
  });

  it('S2: gear and weapon rows named like a program are never loaded; a deck sent as Tools is loaded', async () => {
    const { campaignId, charId } = await createAndAssign(makeChar({
      gear: [tool(SYN_PROGRAM_CYBERDECK.name), program('Lattice Wall')],
    }));
    const deck = inv.getInventory(charId).find(r => r.item_name === SYN_PROGRAM_CYBERDECK.name)!;
    expect(deck).toMatchObject({ item_category: 'programs', item_key: `programs:${SYN_PROGRAM_CYBERDECK.name}`, equipped: 1 });
    insertRow(charId, 'gear', 'Glimmerscan', 1);
    insertRow(charId, 'weapon', 'Glimmerscan', 1, 'weapons:Glimmerscan');
    expect(await programNames(campaignId)).toEqual(['Lattice Wall']);
  });

  it('S3: an unpriced program equipped in the deck is not loaded after a later import defines it', async () => {
    const { campaignId } = await createAndAssign(
      makeChar({ gear: [tool(SYN_PROGRAM_CYBERDECK.name), program('[EXAMPLE] Ghost Prog')] }),
      libraryId => setEquipped(libraryId, '[EXAMPLE] Ghost Prog'),
    );
    writeSyntheticCore(expansionsDir, {
      programs: [...overrides.programs, {
        name: '[EXAMPLE] Ghost Prog', type: 'booster', class: 'Booster', cost: 100, availability: 'premium', slot_cost: 1,
        stats: { atk: 0, def: 0, rez: 5 }, effect: 'Invented.',
      }],
    });
    gds.reloadGameData();
    expect(gds.getProgramByName('[EXAMPLE] Ghost Prog')).toBeDefined();
    expect(await programNames(campaignId)).not.toContain('[EXAMPLE] Ghost Prog');
  });
});

describe('jack-in fallback deck rule (A4)', () => {
  it('a Market-bought single deck (equipped 0) with equipped programs and no loadout still loads them', async () => {
    const { campaignId, charId } = await createAndAssign(makeChar());
    insertRow(charId, 'programs', SYN_PROGRAM_CYBERDECK.name, 0);
    insertRow(charId, 'programs', 'Glimmerscan', 1);
    insertRow(charId, 'programs', 'Lattice Wall', 0);
    expect(await programNames(campaignId)).toEqual(['Glimmerscan']);
  });

  it('no deck owned: refused', async () => {
    const { campaignId, charId } = await createAndAssign(makeChar());
    insertRow(charId, 'programs', 'Glimmerscan', 1);
    await refusedDeck(campaignId);
  });

  it('two decks: the unequipped one passed as deckName gets []; the equipped one (named or alone equipped) loads', async () => {
    const { campaignId, charId } = await createAndAssign(makeChar());
    insertRow(charId, 'programs', SYN_PROGRAM_CYBERDECK.name, 1);
    insertRow(charId, 'programs', SPARE_DECK.name, 0);
    insertRow(charId, 'programs', 'Glimmerscan', 1);
    expect(await programNames(campaignId, SPARE_DECK.name)).toEqual([]);
    expect(await programNames(campaignId, SYN_PROGRAM_CYBERDECK.name)).toEqual(['Glimmerscan']);
    expect(await programNames(campaignId)).toEqual(['Glimmerscan']);
  });

  it('two unequipped decks and no deckName: refused', async () => {
    const { campaignId, charId } = await createAndAssign(makeChar());
    insertRow(charId, 'programs', SYN_PROGRAM_CYBERDECK.name, 0);
    insertRow(charId, 'programs', SPARE_DECK.name, 0);
    insertRow(charId, 'programs', 'Glimmerscan', 1);
    await refusedDeck(campaignId);
  });

  it('a loadout entry does not load an unpriced row by the name of a catalog program', async () => {
    const { campaignId, charId } = await createAndAssign(makeChar({ gear: [program(SYN_PROGRAM_CYBERDECK.name)] }));
    insertRow(charId, 'programs', 'Spikefork', 1, 'unpriced:programs:Spikefork');
    await updateJson<WorldState>(
      path.join(root, 'campaigns', campaignId, 'world-state.json'),
      (state) => ({ ...state, cyberdeck_loadout: [{ deck: SYN_PROGRAM_CYBERDECK.name, programs: ['Spikefork'] }] }),
      {} as WorldState,
      root,
    );
    expect(await programNames(campaignId)).toEqual([]);
  });

  it('a loadout entry for the deck wins over the equipped programs, until a program in it is sold', async () => {
    const { campaignId, charId } = await createAndAssign(makeChar({
      gear: [program(SYN_PROGRAM_CYBERDECK.name), program('Glimmerscan'), program('Lattice Wall')],
    }));
    insertRow(charId, 'programs', 'Spikefork', 0);
    expect(inv.getInventory(charId).filter(r => r.item_category === 'programs' && r.equipped === 1)).toHaveLength(3);
    await updateJson<WorldState>(
      path.join(root, 'campaigns', campaignId, 'world-state.json'),
      (state) => ({ ...state, cyberdeck_loadout: [{ deck: SYN_PROGRAM_CYBERDECK.name, programs: ['Spikefork'] }] }),
      {} as WorldState,
      root,
    );
    expect(await programNames(campaignId)).toEqual(['Spikefork']);
    expect(await programNames(campaignId, SYN_PROGRAM_CYBERDECK.name)).toEqual(['Spikefork']);
    db.getDatabase().prepare('DELETE FROM character_inventory WHERE character_id = ? AND item_name = ?').run(charId, 'Spikefork');
    expect(await programNames(campaignId)).toEqual([]);
  });

  // #658: updateLoadout never removes a sold deck's entry, so the inventory decides which entry may be used.
  describe('a loadout entry of a deck that was sold', () => {
    const soldDeck = async () => {
      const { campaignId, charId } = await createAndAssign(makeChar({ gear: [program(SYN_PROGRAM_CYBERDECK.name), program('Glimmerscan')] }));
      await updateJson<WorldState>(
        path.join(root, 'campaigns', campaignId, 'world-state.json'),
        (state) => ({ ...state, cyberdeck_loadout: [{ deck: SYN_PROGRAM_CYBERDECK.name, programs: ['Spikefork'] }] }),
        {} as WorldState,
        root,
      );
      db.getDatabase().prepare('DELETE FROM character_inventory WHERE character_id = ? AND item_name = ?').run(charId, SYN_PROGRAM_CYBERDECK.name);
      return { campaignId, charId };
    };

    it('is not used, unnamed or named: no deck, no jack-in', async () => {
      const { campaignId } = await soldDeck();
      await refusedDeck(campaignId);
      await refusedDeck(campaignId, SYN_PROGRAM_CYBERDECK.name);
    });

    it('a newly bought deck runs the equipped programs instead', async () => {
      const { campaignId, charId } = await soldDeck();
      insertRow(charId, 'programs', SPARE_DECK.name, 0);
      expect(await programNames(campaignId)).toEqual(['Glimmerscan']);
      expect(await programNames(campaignId, SPARE_DECK.name)).toEqual(['Glimmerscan']);
      await refusedDeck(campaignId, SYN_PROGRAM_CYBERDECK.name);
    });
  });

  it('two copies of one deck, the later one equipped: the equipped copy is used (#658)', async () => {
    const { campaignId, charId } = await createAndAssign(makeChar());
    insertRow(charId, 'programs', SYN_PROGRAM_CYBERDECK.name, 0);
    insertRow(charId, 'programs', SYN_PROGRAM_CYBERDECK.name, 1);
    insertRow(charId, 'programs', 'Glimmerscan', 1);
    expect(await programNames(campaignId, SYN_PROGRAM_CYBERDECK.name)).toEqual(['Glimmerscan']);
  });
});

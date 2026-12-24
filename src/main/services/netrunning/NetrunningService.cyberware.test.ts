// Issue #288 (plan: .omc/02_plans/issue-288.md, Phase 5 server). Seeded and imported cyberware rows now carry
// equipped = 1, so NetrunningService.jackIn's inventory fallback must not read a cyberware row named like a
// program as an installed program. Harness: temp dir campaign + real DatabaseService + GameDataService (temp
// expansionsDir with one program 'Sword', no cyberdeck loadout), characters row with campaign_id.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { NetrunningService } from './NetrunningService.js';
import { installKit } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import type { NetFloor } from '../../../shared/types/netrun.js';

const SWORD = {
  name: 'Sword', type: 'attacker', class: 'Anti-Program Attacker', cost: 50, availability: 'costly',
  slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 }, effect: 'Test effect.',
};
// #473: the inventory fallback needs a catalog deck row owned by the character.
const DECK = { name: 'Test Deck', type: 'cyberdeck', class: 'Cyberdeck', cost: 100, availability: 'premium', slot_cost: 0, slots: 7, effect: 'Test deck.' };
const FLOORS: NetFloor[] = [{ level: '0', floor_type: 'empty', description: 'Entry node', ice: [] }];

let root: string;
let db: DatabaseService;
let campaignManager: CampaignManager;
let service: NetrunningService;

const mockLLMClient = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'netrun-cyberware-'));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  campaignManager = new CampaignManager(db, root);
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(expansionsDir);
  fs.writeFileSync(path.join(expansionsDir, 'test-programs.json'), JSON.stringify({ programs: [SWORD, DECK] }));
  const gameDataService = new GameDataService(undefined, { expansionsDir });
  gameDataService.init();
  service = new NetrunningService(db, campaignManager, mockLLMClient, gameDataService, root);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function campaignWithInventoryRow(category: 'cyberware' | 'programs'): Promise<string> {
  const campaign = await campaignManager.create({ name: `Test ${category}`, tone: 'gritty' });
  const characterId = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(characterId, 'V', 'Netrunner', JSON.stringify({ name: 'V', role: 'Netrunner', role_ability_rank: 4 }), campaign.id, now, now);
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, 'Sword', ?, ?, 1, 50, ?, 1, NULL)
  `).run(uuidv4(), characterId, `${category}:Sword`, category, JSON.stringify({ name: 'Sword' }), now);
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, 'programs:Test Deck', 'Test Deck', 'programs', ?, 1, 100, ?, 1, NULL)
  `).run(uuidv4(), characterId, JSON.stringify({ name: 'Test Deck' }), now);
  if (category === 'programs') { // on the deck (#567)
    db.getDatabase().prepare(`UPDATE character_inventory SET item_data = json_set(item_data, '$.installed_on', (SELECT id FROM character_inventory WHERE item_name = 'Test Deck' AND character_id = ?)) WHERE item_name = 'Sword' AND character_id = ?`)
      .run(characterId, characterId);
  }
  installKit(db, characterId);
  await service.saveArchitecture(campaign.id, 'corp-server', FLOORS);
  return campaign.id;
}

describe('NetrunningService inventory fallback ignores cyberware (#288)', () => {
  it('an installed cyberware row named like a program is not reported as an installed program', async () => {
    const cyberwareCampaign = await campaignWithInventoryRow('cyberware');
    const cyberwareState = await service.jackIn(cyberwareCampaign, 'corp-server');
    expect(cyberwareState.programs.filter(p => p.name === 'Sword')).toHaveLength(0);
    expect(cyberwareState.programs).toHaveLength(0);

    const programCampaign = await campaignWithInventoryRow('programs');
    const programState = await service.jackIn(programCampaign, 'corp-server');
    expect(programState.programs.filter(p => p.name === 'Sword')).toHaveLength(1);
  });
});

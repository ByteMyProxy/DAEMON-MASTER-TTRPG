// Live-LLM test: opt-in only (RUN_LIVE_LLM_TESTS=1), so the default suite makes no LLM calls and stays deterministic.
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { NetrunningService } from './NetrunningService.js';
import { freshDive } from './__fixtures__/dive.js';
import { LLMClient } from '../llm/LLMClient.js';
import { updateJson } from '../../utils/json.js';
import { writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';

const HAS_CLAUDE_CLI = (() => { try { execSync('which claude', { stdio: 'pipe' }); return true; } catch { return false; } })();
const RUN_LIVE = process.env.RUN_LIVE_LLM_TESTS === '1' && HAS_CLAUDE_CLI;

describe.skipIf(!RUN_LIVE)('NetrunningService Integration', () => {
  let dir: string;
  let db: DatabaseService;
  let service: NetrunningService;
  let campaigns: CampaignManager;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'netrun-live-'));
    db = new DatabaseService(path.join(dir, 'test.sqlite'));
    campaigns = new CampaignManager(db, dir);
    writeSyntheticCore(path.join(dir, 'expansions'));
    const gameData = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
    gameData.init();
    service = new NetrunningService(db, campaigns, new LLMClient(), gameData, dir);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('the model names the rolled Files and Control Nodes, and the Architecture can be run', async () => {
    const { id } = await campaigns.create({ name: 'Test Netrun', tone: 'gritty' });
    await updateJson<Record<string, unknown>>(path.join(dir, 'campaigns', id, 'world-state.json'), (state) => ({
      ...state, character: { name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4, stats: { INT: 6 }, hp: { current: 30, max: 30 }, armor: { head: 0, body: 0 }, death_save: 5, critical_injuries: [] },
    }), {}, dir);
    const faces = [1, 3]; // Lobby: File, Control Node
    const floors = await service.generateArchitecture(id, 'standard', 'live', 'A night market noodle bar run by a retired fixer', 2, (min) => faces.shift() ?? min);
    console.log(JSON.stringify(floors));
    expect(floors.map((f) => [f.level, f.floor_type])).toEqual([['1', 'file'], ['2', 'control_node']]);
    expect(floors[0].files).toHaveLength(1);
    expect(floors[0].data).toBeTruthy();
    expect(floors[1].controls!.length).toBeGreaterThan(0);

    const run = await freshDive(service, dir, id, 'live');
    expect(run.floor_count).toBe(2);
    expect((await service.moveFloor(id, 'up')).current_floor).toBe(1);
    expect((await service.jackOutUnsafe(id)).active).toBe(false);
  }, 120_000); // the Claude CLI is slow
});

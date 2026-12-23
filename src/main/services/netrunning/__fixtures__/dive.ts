import { randomUUID } from 'crypto';
import path from 'path';
import { updateJson } from '../../../utils/json.js';
import type { RngFn } from '../../../../shared/dice/index.js';
import type { DatabaseService } from '../../database/sqlite.js';
import type { NetrunningService } from '../NetrunningService.js';
import type { WorldState } from '../../../../shared/types/session.js';
import type { NetFloor, NetrunState } from '../../../../shared/types/netrun.js';

/** Test fixture: the jack-in kit as inventory rows (names only; the deck is up to the test). */
export const KIT = [
  { category: 'cyberware', name: 'Neural Link', data: { foundational: true, slots_provided: 5 } },
  { category: 'cyberware', name: 'Interface Plugs', data: { requires: 'Neural Link', slot_cost: 1 } },
  { category: 'gear', name: 'Virtuality Goggles', data: {} },
] as const;

export function installKit(db: DatabaseService, characterId: string, without: readonly string[] = []): void {
  const insert = db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, ?, ?, 1, NULL, '2026-01-01T00:00:00.000Z', ?, NULL)`);
  for (const { category, name, data } of KIT) {
    if (without.includes(name)) continue;
    insert.run(randomUUID(), characterId, `${category}:${name}`, name, category, JSON.stringify({ name, ...data }), category === 'cyberware' ? 1 : 0);
  }
}

/** Ambush dice the runner always wins: the runner's d10 (9), then the ICE's (2), and so on. */
export function seesItComing(): RngFn {
  let i = 0;
  return () => (i++ % 2 === 0 ? 9 : 2);
}

/** Black ICE that always beats the runner: d10s alternate 2 (runner) and 9 (ICE), each d6 is `d6`, a random pick is the first. */
export function strikes(d6 = 3): RngFn {
  let i = 0;
  return (_min, max) => (max === 10 ? (i++ % 2 === 0 ? 2 : 9) : max === 6 ? d6 : 0);
}

/** Zaps one Black ICE down to 0 REZ (the server's default target without an `iceId`), with NET Actions to spare. */
export async function zapDown(service: NetrunningService, dataDir: string, campaignId: string, iceId?: string): Promise<NetrunState> {
  await updateJson<WorldState>(
    path.join(dataDir, 'campaigns', campaignId, 'world-state.json'), // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture: temp DATA_DIR and a generated id
    (state) => {
      const run = state.netrun_state!;
      const floors = run.floors.map((f) => ({ ...f, ice: f.ice.map((ic) => ({ ...ic, rez: { ...ic.rez, current: Math.min(1, ic.rez.current) } })) }));
      return { ...state, netrun_state: { ...run, floors, net_actions_remaining: run.net_actions_per_turn } };
    },
    {} as WorldState,
    dataDir,
  );
  const result = await service.attackICE(campaignId, 'zap', iceId, seesItComing());
  if (result.ice_status !== 'derezzed') throw new Error(`zapDown missed: ${result.log}`);
  return result.netrun;
}

const BLANK: NetFloor[] = ['0', '1', '2'].map((level) => ({ level, floor_type: 'empty', description: '[EXAMPLE] Floor', ice: [] }));

/**
 * Jacks in (three empty floors without an `architecture`) and puts the NET Action that Jack In cost back, so a test
 * starts at the beginning of a Turn. Black ICE on the first floor never catches the runner.
 */
export async function freshDive(service: NetrunningService, dataDir: string, campaignId: string, architecture?: string): Promise<NetrunState> {
  if (architecture === undefined) await service.saveArchitecture(campaignId, 'blank', BLANK);
  await service.jackIn(campaignId, architecture ?? 'blank', undefined, seesItComing());
  let run!: NetrunState;
  await updateJson<WorldState>(
    path.join(dataDir, 'campaigns', campaignId, 'world-state.json'), // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture: temp DATA_DIR and a generated id
    (state) => {
      run = { ...state.netrun_state!, net_actions_remaining: state.netrun_state!.net_actions_per_turn, turn_action: undefined };
      return { ...state, netrun_state: run };
    },
    {} as WorldState,
    dataDir,
  );
  return run;
}

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  };
});

import { ApiError, apiClient } from '@/lib/api';
import { turnKey } from '@/lib/enemyTurn';
import { useCombatStore, npcCombatantsFromView, queueRows } from './combatStore';
import { useCampaignStore } from './campaignStore';
import type { Campaign } from '@shared/types/campaign';
import type { CombatantView, EncounterView } from '@shared/types/combat';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const ENCOUNTER = '22222222-2222-4222-8222-222222222222';
const PLAYER_ROW = '33333333-3333-4333-8333-333333333333';

const api = apiClient as unknown as {
  get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn>;
};

function row(id: string, name: string, extra: Partial<CombatantView> = {}): CombatantView {
  return {
    id, kind: 'npc', name, npc_id: null, sort: 1,
    hp: { current: 20, max: 20 },
    armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } },
    stats: { REF: 6 }, skills: {}, critical_injuries: [], death_save_penalty: 0, defeated: false, can_dodge: false,
    initiative: null, initiative_roll: null,
    ...extra,
  };
}

function viewOf(npcs: CombatantView[], turn: Partial<EncounterView> = {}): EncounterView {
  return {
    id: ENCOUNTER, campaign_id: CAMPAIGN,
    combatants: [row(PLAYER_ROW, 'V', { kind: 'player', sort: 0, stats: { REF: 8 } }), ...npcs],
    round: null, active_combatant_id: null, turn_version: 0, order: [],
    ...turn,
  };
}

const rolled = (initiative: number, tie_breaks: number[] = []) => ({
  initiative,
  initiative_roll: { ref: 6, d10: 5, applied_modifiers: [], tie_breaks },
});

function reset() {
  useCombatStore.setState({ encounter: null, combatants: [], combatLog: [], error: null });
  vi.clearAllMocks();
}

describe('queueRows (#469)', () => {
  it('rows follow the server order with the active row marked; unrolled rows come last', () => {
    const view = viewOf([
      row('a', '[EXAMPLE] A', { sort: 1, ...rolled(9) }),
      row('b', '[EXAMPLE] B', { sort: 2, ...rolled(15, [7]) }),
      row('n', '[EXAMPLE] No REF', { sort: 3, stats: {} }),
    ], { round: 1, active_combatant_id: PLAYER_ROW, turn_version: 3, order: ['b', PLAYER_ROW, 'a'] });
    view.combatants[0] = { ...view.combatants[0], ...rolled(12) };
    const rows = queueRows(view);
    expect(rows.map((r) => r.id)).toEqual(['b', PLAYER_ROW, 'a', 'n']);
    expect(rows.map((r) => r.isActive)).toEqual([false, true, false, false]);
    expect(rows[0].tie_breaks).toEqual([7]);
    expect(rows[3]).toMatchObject({ initiative: null, refMissing: true, kind: 'npc' });
    expect(rows.slice(0, 3).every((r) => !r.refMissing)).toBe(true);
    expect(rows[3].lowered).toEqual([]);
    const hurt = { ...view, combatants: view.combatants.map((c) => ({ ...c, timed_penalties: [{ stat: 'DEX' as const, value: 3, source: 's', label: '[EXAMPLE] Scrub' }] })) };
    expect(queueRows(hurt)[3].lowered).toEqual(['DEX -3 ([EXAMPLE] Scrub)']);
    expect(queueRows(null)).toEqual([]);
  });

  it('a Defense never needs a REF (#581)', () => {
    const rows = queueRows(viewOf([row('d', '[EXAMPLE] Turret', { stats: {}, defense_spot: '' })]));
    expect(rows.map((r) => [r.defense, r.refMissing])).toEqual([[false, false], [true, false]]);
  });

  it('an unrolled row with a REF is not REF-needed; defeated comes from the flag', () => {
    const view = viewOf([row('a', '[EXAMPLE] A', { defeated: true, hp: { current: 5, max: 20 } })]);
    const rows = queueRows(view);
    expect(rows.map((r) => r.id)).toEqual([PLAYER_ROW, 'a']);
    expect(rows.every((r) => !r.refMissing)).toBe(true);
    expect(rows[1].defeated).toBe(true);
    // the player at 0 HP is not defeated (Core PDF p.187)
    const atZero = viewOf([]);
    atZero.combatants[0] = { ...atZero.combatants[0], hp: { current: 0, max: 40 } };
    expect(queueRows(atZero)[0].defeated).toBe(false);
  });
});

describe('queueRows terms (#548)', () => {
  it('carries the named terms of a rolled Initiative', () => {
    const term = { source: 'cyberware' as const, label: '[EXAMPLE] Wire', value: 4 };
    const { initiative, initiative_roll } = rolled(15);
    const rows = queueRows(viewOf([row('a', '[EXAMPLE] A', { initiative, initiative_roll: { ...initiative_roll, applied_modifiers: [term] } }), row('b', '[EXAMPLE] B', { sort: 2 })]));
    expect(rows.find((r) => r.id === 'a')?.applied_modifiers).toEqual([term]);
    expect(rows.find((r) => r.id === 'b')?.applied_modifiers).toEqual([]);
  });
});

describe('combatStore selector stability (A5)', () => {
  beforeEach(reset);

  it('two reads with no state change give the same encounter reference', () => {
    useCombatStore.getState().applyEncounter(viewOf([row('a', '[EXAMPLE] A')]));
    const first = useCombatStore.getState().encounter;
    const second = useCombatStore.getState().encounter;
    expect(first).toBe(second);
    useCombatStore.getState().addLogEntry('[EXAMPLE] unrelated');
    expect(useCombatStore.getState().encounter).toBe(first);
  });
});

describe('npcCombatantsFromView', () => {
  it('maps NPC rows only, armor current SP, HP and the server Initiative onto the tracker shape', () => {
    const view = viewOf([row('N', 'Goon', {
      hp: { current: 7, max: 30 }, defeated: true, initiative: 14,
      armor: { head: { current: 4, max: 7 }, body: { current: 11, max: 11 } },
    }), row('X', 'No HP', { hp: null })]);
    expect(npcCombatantsFromView(view)).toEqual([
      { id: 'N', name: 'Goon', hp: { current: 7, max: 30 }, armor: { head_sp: 4, body_sp: 11 }, initiative: 14, isPlayer: false, defeated: true },
      { id: 'X', name: 'No HP', hp: { current: 0, max: 0 }, armor: { head_sp: 0, body_sp: 0 }, initiative: null, isPlayer: false, defeated: false },
    ]);
    expect(npcCombatantsFromView(null)).toEqual([]);
  });
});

describe('combatStore server calls', () => {
  beforeEach(reset);

  it('addNpc starts an encounter when none and posts the row without an initiative key', async () => {
    const added = row('44444444-4444-4444-8444-444444444444', 'Goon');
    api.post.mockImplementation(async (path: string) => {
      if (path === '/api/game/encounter') return { encounter: viewOf([]) };
      return { combatant: added };
    });
    api.get.mockResolvedValue({ encounter: viewOf([added]) });
    const ok = await useCombatStore.getState().addNpc(CAMPAIGN, { name: 'Goon', hp_max: 20 });
    expect(ok).toBe(true);
    expect(api.post).toHaveBeenNthCalledWith(1, '/api/game/encounter', { campaign_id: CAMPAIGN });
    expect(api.post).toHaveBeenNthCalledWith(2, `/api/game/encounter/${CAMPAIGN}/combatants`, { name: 'Goon', hp_max: 20 });
    expect(Object.hasOwn(api.post.mock.calls[1][1] as object, 'initiative')).toBe(false);
    expect(useCombatStore.getState().combatants.map((c) => [c.id, c.initiative])).toEqual([[added.id, null]]);
  });

  it('rollInitiative posts the modifiers and applies the returned view', async () => {
    const after = viewOf([row('a', '[EXAMPLE] A', rolled(11))], { round: 1, active_combatant_id: 'a', turn_version: 1, order: ['a', PLAYER_ROW] });
    api.post.mockResolvedValue({ encounter: after });
    const term = { source: 'manual' as const, label: '[EXAMPLE] Ambushed', value: -2 };
    await useCombatStore.getState().rollInitiative(CAMPAIGN, [term]);
    expect(api.post).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/initiative`, { modifiers: [term] });
    expect(useCombatStore.getState().encounter).toBe(after);
    await useCombatStore.getState().rollInitiative(CAMPAIGN);
    expect(api.post).toHaveBeenLastCalledWith(`/api/game/encounter/${CAMPAIGN}/initiative`, {});
  });

  it('nextTurn posts the compare-and-swap body from the stored view', async () => {
    const before = viewOf([row('a', '[EXAMPLE] A', rolled(11))], { round: 1, active_combatant_id: PLAYER_ROW, turn_version: 3, order: [PLAYER_ROW, 'a'] });
    useCombatStore.getState().applyEncounter(before);
    const after = { ...before, active_combatant_id: 'a', turn_version: 4 };
    api.post.mockResolvedValue({ encounter: after });
    await useCombatStore.getState().nextTurn(CAMPAIGN);
    expect(api.post).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/next-turn`, {
      expected_active_id: PLAYER_ROW, expected_version: 3,
    });
    expect(useCombatStore.getState().encounter).toBe(after);
  });

  it('nextTurn: damage at the end of the Turn that ended a stabilization is a line of that Turn (#535)', async () => {
    const before = viewOf([row('a', '[EXAMPLE] A', rolled(11))], { round: 1, active_combatant_id: PLAYER_ROW, turn_version: 3, order: [PLAYER_ROW, 'a'] });
    const said = async (hp: number, stabilized: boolean) => {
      useCombatStore.getState().applyEncounter(before);
      useCombatStore.setState({ status: { hp: { current: 20, max: 40 }, stabilized: true } as never, statusFor: CAMPAIGN, combatLog: [] });
      api.post.mockResolvedValue({ encounter: { ...before, active_combatant_id: 'a', turn_version: 4 } });
      api.get.mockResolvedValue({ hp: { current: hp, max: 40 }, stabilized });
      await useCombatStore.getState().nextTurn(CAMPAIGN);
      return useCombatStore.getState().combatLog;
    };
    expect(await said(20, true)).toEqual([]);
    expect(await said(17, false)).toEqual([expect.objectContaining({ text: 'After the end of the Turn: HP 20 → 17, no longer stabilized', turn: turnKey(before) })]);
  });

  it('nextTurn: a 409 TURN_CHANGED re-fetches silently; another 409 or a 500 sets the error', async () => {
    const before = viewOf([], { round: 1, active_combatant_id: PLAYER_ROW, turn_version: 3, order: [PLAYER_ROW] });
    const fresh = { ...before, turn_version: 5 };
    useCombatStore.getState().applyEncounter(before);
    api.post.mockRejectedValue(new ApiError(409, 'The turn has already changed'));
    api.get.mockResolvedValue({ encounter: fresh });
    await useCombatStore.getState().nextTurn(CAMPAIGN);
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(useCombatStore.getState().error).toBeNull();
    expect(useCombatStore.getState().encounter).toBe(fresh);

    api.get.mockClear();
    api.post.mockRejectedValue(new ApiError(409, 'No combatant can take a turn'));
    await useCombatStore.getState().nextTurn(CAMPAIGN);
    expect(api.get).not.toHaveBeenCalled();
    expect(useCombatStore.getState().error).toBe('No combatant can take a turn');

    useCombatStore.setState({ error: null });
    api.post.mockRejectedValue(new ApiError(500, 'Internal server error'));
    await useCombatStore.getState().nextTurn(CAMPAIGN);
    expect(api.get).not.toHaveBeenCalled();
    expect(useCombatStore.getState().error).toBe('Internal server error');
  });

  it('the status is read again after the fight moved on, and not after a refusal (#548)', async () => {
    const view = viewOf([], { round: 1, active_combatant_id: PLAYER_ROW, order: [PLAYER_ROW] });
    const statusReads = () => api.get.mock.calls.filter(([url]) => String(url).includes('/combat-status/')).length;
    api.post.mockResolvedValue({ encounter: view });
    api.get.mockResolvedValue({});
    useCombatStore.getState().applyEncounter(view);
    await useCombatStore.getState().rollInitiative(CAMPAIGN);
    expect(statusReads()).toBe(1);
    await useCombatStore.getState().nextTurn(CAMPAIGN);
    expect(statusReads()).toBe(2);
    await useCombatStore.getState().endEncounter(CAMPAIGN);
    expect(statusReads()).toBe(3);
    useCombatStore.getState().applyEncounter(view);
    api.post.mockRejectedValue(new ApiError(409, 'No combatant can take a turn'));
    await useCombatStore.getState().nextTurn(CAMPAIGN);
    expect(statusReads()).toBe(3);
  });

  describe('damageNpc (#655)', () => {
    const result = {
      attack: { hit: true, rollResult: 0, dv: 0, critical: false }, hp_before: 20, hp_after: 16, death_save_required: false,
    };
    afterEach(() => { useCampaignStore.setState({ activeCampaign: null }); });

    it('posts the hit to the damage route, returns the result, re-reads and never PATCHes', async () => {
      useCombatStore.getState().applyEncounter(viewOf([row('N', 'Goon')]));
      api.post.mockResolvedValue(result);
      api.get.mockResolvedValue({ encounter: viewOf([row('N', 'Goon', { hp: { current: 16, max: 20 } })]) });
      const answer = await useCombatStore.getState().damageNpc(CAMPAIGN, 'N', { amount: 15, target: 'head', attackKind: 'melee' });
      expect(answer).toEqual(result);
      expect(api.post).toHaveBeenCalledWith(
        `/api/game/encounter/${CAMPAIGN}/combatants/N/damage`, { amount: 15, location: 'head', attack_kind: 'melee' },
      );
      expect(api.patch).not.toHaveBeenCalled();
      expect(useCombatStore.getState().combatants[0].hp.current).toBe(16);
    });

    it('Direct sends the amount only', async () => {
      api.post.mockResolvedValue(result);
      api.get.mockResolvedValue({ encounter: viewOf([]) });
      await useCombatStore.getState().damageNpc(CAMPAIGN, 'N', { amount: 4, target: 'direct', attackKind: 'melee' });
      expect(api.post.mock.calls[0][1]).toEqual({ amount: 4 });
    });

    it('a refusal rejects with the server text and still re-reads', async () => {
      api.post.mockRejectedValue(new ApiError(409, 'Combatant is defeated'));
      api.get.mockResolvedValue({ encounter: viewOf([row('N', 'Goon', { defeated: true })]) });
      await expect(useCombatStore.getState().damageNpc(CAMPAIGN, 'N', { amount: 4, target: 'body', attackKind: 'ranged' }))
        .rejects.toThrow('Combatant is defeated');
      expect(useCombatStore.getState().combatants[0].defeated).toBe(true);
    });

    it('does not re-read when another campaign became active during the request', async () => {
      useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } as Campaign });
      api.post.mockImplementation(async () => {
        useCampaignStore.setState({ activeCampaign: { id: '99999999-9999-4999-8999-999999999999' } as Campaign });
        return result;
      });
      await useCombatStore.getState().damageNpc(CAMPAIGN, 'N', { amount: 4, target: 'body', attackKind: 'ranged' });
      expect(api.get.mock.calls.filter(([url]) => !String(url).startsWith('/api/game/places/'))).toEqual([]); // the other campaign reads its own places
    });

    it('an encounter answer (or failure) for a campaign that is no longer active is dropped', async () => {
      const shown = viewOf([row('B', 'Shown')]);
      // What the campaign the player went to shows
      const leave = () => {
        useCampaignStore.setState({ activeCampaign: { id: '99999999-9999-4999-8999-999999999999' } as Campaign });
        useCombatStore.getState().applyEncounter(shown);
      };
      useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } as Campaign });
      api.get.mockImplementationOnce(async () => { leave(); return { encounter: viewOf([row('N', 'Late')]) }; });
      await useCombatStore.getState().fetchEncounter(CAMPAIGN);
      expect(useCombatStore.getState().encounter).toBe(shown);

      useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } as Campaign });
      api.get.mockImplementationOnce(async () => { leave(); throw new ApiError(500, 'Internal server error'); });
      await useCombatStore.getState().fetchEncounter(CAMPAIGN);
      expect(useCombatStore.getState().error).toBeNull();
    });
  });

  describe('the player leaves the campaign during a request (epic #675 final review)', () => {
    const shown = viewOf([row('B', 'Shown')]);
    // The campaign the player goes to shows its own encounter and log
    const leave = () => {
      useCampaignStore.setState({ activeCampaign: { id: '99999999-9999-4999-8999-999999999999' } as Campaign });
      store().applyEncounter(shown);
      useCombatStore.setState({ combatLog: [{ text: 'kept', round: null }] });
    };
    const late = async () => { leave(); return { encounter: viewOf([row('N', 'Late')]), hp: { current: 1, max: 1 } }; };
    const lateFailure = async () => { leave(); throw new ApiError(500, 'Internal server error'); };
    const store = () => useCombatStore.getState();
    beforeEach(() => {
      reset();
      useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } as Campaign });
      store().applyEncounter(viewOf([row('A', 'Left')]));
    });
    afterEach(() => { useCampaignStore.setState({ activeCampaign: null }); });

    const actions: [string, () => Promise<unknown>][] = [
      ['fetchStatus', () => store().fetchStatus(CAMPAIGN)],
      ['startEncounter', () => store().startEncounter(CAMPAIGN)],
      ['endEncounter', () => store().endEncounter(CAMPAIGN)],
      ['rollInitiative', () => store().rollInitiative(CAMPAIGN)],
      ['nextTurn', () => store().nextTurn(CAMPAIGN)],
      ['patchCombatant', () => store().patchCombatant(CAMPAIGN, 'B', { defeated: true })],
      ['removeNpc', () => store().removeNpc(CAMPAIGN, 'B')],
      ['startCombat', () => store().startCombat(CAMPAIGN)],
      ['endCombat', () => store().endCombat(CAMPAIGN)],
    ];
    for (const [kind, answer] of [['a late answer', late], ['a late failure', lateFailure]] as const) {
      it.each(actions)(`%s: ${kind} changes nothing on screen`, async (_name, act) => {
        for (const m of [api.get, api.post, api.patch, api.delete]) m.mockImplementation(answer);
        await act();
        expect(store()).toMatchObject({ encounter: shown, status: null, error: null, loading: false, combatLog: [{ text: 'kept', round: null }] });
      });
    }
  });

  it('healNpc clamps the PATCH to max HP', async () => {
    useCombatStore.getState().applyEncounter(viewOf([row('N', 'Goon', { hp: { current: 19, max: 20 } })]));
    api.patch.mockResolvedValue({});
    api.get.mockResolvedValue({ encounter: viewOf([row('N', 'Goon')]) });
    await useCombatStore.getState().healNpc(CAMPAIGN, 'N', 5);
    expect(api.patch).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/N`, { hp_current: 20 });
  });

  it('removeNpc sends DELETE and re-reads the encounter', async () => {
    useCombatStore.getState().applyEncounter(viewOf([row('A', 'A')]));
    api.delete.mockResolvedValue(undefined);
    api.get.mockResolvedValue({ encounter: viewOf([]) });
    await useCombatStore.getState().removeNpc(CAMPAIGN, 'A');
    expect(api.delete).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/A`);
    expect(useCombatStore.getState().combatants).toEqual([]);
  });

  it('a failed PATCH sets the error text', async () => {
    useCombatStore.getState().applyEncounter(viewOf([row('N', 'Goon')]));
    api.patch.mockRejectedValue(new ApiError(409, 'Combatant is defeated'));
    api.get.mockResolvedValue({ encounter: viewOf([row('N', 'Goon')]) });
    await useCombatStore.getState().patchCombatant(CAMPAIGN, 'N', { defeated: true });
    expect(useCombatStore.getState().error).toBe('Combatant is defeated');
  });

  it('startCombat ends the active encounter and starts a new one (Initiative not rolled)', async () => {
    useCombatStore.getState().applyEncounter(viewOf([row('A', 'A', rolled(15))], { round: 2, active_combatant_id: 'A', turn_version: 6, order: ['A'] }));
    api.post.mockImplementation(async (path: string) =>
      (path === '/api/game/encounter' ? { encounter: { ...viewOf([]), id: '55555555-5555-4555-8555-555555555555' } } : { encounter: null }));
    await useCombatStore.getState().startCombat(CAMPAIGN);
    expect(api.post).toHaveBeenNthCalledWith(1, `/api/game/encounter/${CAMPAIGN}/end`);
    expect(api.post).toHaveBeenNthCalledWith(2, '/api/game/encounter', { campaign_id: CAMPAIGN });
    const s = useCombatStore.getState();
    expect(s.encounter?.id).toBe('55555555-5555-4555-8555-555555555555');
    expect(s.encounter?.round).toBeNull();
    expect(s.combatants).toEqual([]);
  });

  it('endCombat treats a 404 (no active encounter) as ended and clears the tracker', async () => {
    useCombatStore.getState().applyEncounter(viewOf([row('Rival', 'Rival', rolled(13))], { round: 1, active_combatant_id: 'Rival', turn_version: 1, order: ['Rival'] }));
    api.post.mockRejectedValue(new ApiError(404, 'Encounter not found'));
    await useCombatStore.getState().endCombat(CAMPAIGN);
    const s = useCombatStore.getState();
    expect(s.error).toBeNull();
    expect(s.encounter).toBeNull();
    expect(s.combatants).toEqual([]);
  });

  it('endCombat keeps the encounter when the end fails for another reason', async () => {
    useCombatStore.getState().applyEncounter(viewOf([row('A', 'A')]));
    api.post.mockRejectedValue(new ApiError(500, 'Internal server error'));
    await useCombatStore.getState().endCombat(CAMPAIGN);
    const s = useCombatStore.getState();
    expect(s.error).toBe('Internal server error');
    expect(s.combatants.map((c) => c.id)).toEqual(['A']);
  });
});

describe('clearNpcJam (#649)', () => {
  const NPC = '44444444-4444-4444-8444-444444444444';
  beforeEach(reset);

  it('posts the kind and re-reads the encounter', async () => {
    const view = viewOf([row(NPC, '[EXAMPLE] Ganger')]);
    api.post.mockResolvedValueOnce({ combatant: view.combatants[1], was_jammed: true });
    api.get.mockResolvedValueOnce({ encounter: view });
    await useCombatStore.getState().clearNpcJam(CAMPAIGN, NPC, 'ranged');
    expect(api.post).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/${NPC}/clear-jam`, { attack_kind: 'ranged' });
    expect(useCombatStore.getState().encounter).toEqual(view);
  });

  it('rethrows a refusal so the Attack form shows it', async () => {
    api.post.mockRejectedValueOnce(new ApiError(404, 'Combatant not found'));
    api.get.mockResolvedValueOnce({ encounter: null });
    await expect(useCombatStore.getState().clearNpcJam(CAMPAIGN, NPC, 'ranged')).rejects.toThrow('Combatant not found');
  });
});

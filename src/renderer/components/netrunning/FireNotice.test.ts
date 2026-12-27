// @vitest-environment jsdom
// #569, #773: what burns, the deck or the character, and who can put it out. Invented data; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { FireNotice } from './FireNotice';
import { InitiativeTracker } from '@/pages/CombatPage';
import { useCampaignStore } from '@/state/campaignStore';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import type { Campaign } from '@shared/types/campaign';
import type { CombatantView, CombatStatus, EncounterView } from '@shared/types/combat';
import type { NetrunState } from '@shared/types/netrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const row = (id: string, extra: Partial<CombatantView> = {}) => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 }, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } },
  stats: {}, skills: {}, critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], weapons: null, defeated: false, can_dodge: false,
  initiative: null, initiative_roll: null, defense_spot: null, shield: null, grapple: null, ...extra,
}) as unknown as CombatantView;
const fight = (...combatants: CombatantView[]) => ({ id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [], combatants, blast: null }) as unknown as EncounterView;
const run = (...types: string[]) => ({ active: true, status_effects: types.map((type) => ({ type })) }) as unknown as NetrunState;

let host: HTMLElement;
let root: Root;
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text));
const notice = async (encounter: EncounterView | null, state: NetrunState | null = null, onFire = true) => {
  await act(async () => {
    useCombatStore.setState({ encounter, statusFor: CAMPAIGN, status: { on_fire: onFire } as CombatStatus });
    useNetrunningStore.setState({ state, error: null, loading: false });
    root.render(createElement(FireNotice, { campaignId: CAMPAIGN }));
  });
  return host.textContent!;
};

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockRejectedValue(new ApiError(503, 'Stub'));
  useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } as Campaign });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => { root.unmount(); });
  host.remove();
  useCombatStore.setState({ encounter: null, status: null, statusFor: null });
  useNetrunningStore.setState({ state: null });
});

describe('FireNotice', () => {
  it('says what burns, and leaves a burning deck to the status bar during a run', async () => {
    expect(await notice(fight(row('you', { kind: 'player', burning: 2 })))).toContain('You are on fire');
    expect(await notice(null)).toContain('Your cyberdeck is on fire');
    expect(await notice(fight(row('you', { kind: 'player', burning: 2 })), run())).toContain('You are on fire');
    expect(await notice(fight(row('you', { kind: 'player', burning: 2 })), run('cyberdeck_fire'))).toBe('');
    expect(await notice(null, run('cyberdeck_fire'))).toBe('');
    expect(await notice(null, null, false)).toBe('');
  });
});

describe('the tracker', () => {
  const show = (encounter: EncounterView) => act(async () => {
    useCombatStore.setState({ encounter });
    root.render(createElement(InitiativeTracker, { ...useCombatStore.getState(), campaignId: CAMPAIGN, character: null, encounter }));
  });

  it('has the Action for whoever burns, and shows a refusal', async () => {
    await show(fight(row('guard', { burning: 4 }), row('thug', { sort: 2 })));
    expect(host.textContent).toContain('On fire (4 HP each Turn)');
    expect([...host.querySelectorAll('button')].filter((b) => b.textContent === 'Put out (Action)')).toHaveLength(1);
    api.post.mockRejectedValueOnce(new ApiError(409, '[EXAMPLE] refused'));
    await act(async () => { button('Put out')!.click(); });
    expect(api.post.mock.calls[0][0]).toBe(`/api/game/encounter/${CAMPAIGN}/combatants/guard/put-out`);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('[EXAMPLE] refused');
    await show(fight(row('guard', { burning: 4, defeated: true })));
    expect(button('Put out')).toBeUndefined();
  });

  it('a Defense burns too, but nobody on board puts it out', async () => {
    await show(fight(row('walker', { burning: 4, defense_spot: '' })));
    expect(host.textContent).toContain('On fire (4 HP each Turn)');
    expect(button('Put out')).toBeUndefined();
  });
});

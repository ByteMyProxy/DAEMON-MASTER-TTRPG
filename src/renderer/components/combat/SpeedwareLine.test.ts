// @vitest-environment jsdom
// #548: the Speedware line next to Roll Initiative, and its term in the tracker. Invented [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { useCombatStore } from '@/state/combatStore';
import type { SpeedwareView } from '@shared/data/speedware';
import { SpeedwareLine, speedwareText } from './SpeedwareLine';
import { InitiativeTracker } from '@/pages/CombatPage';
import type { EncounterView } from '@shared/types/combat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const ready: SpeedwareView = { name: '[EXAMPLE] Coil', kind: 'activated', bonus: 7, active: false, cooldown_hours: 0 };

describe('speedwareText', () => {
  it.each([
    [{ ...ready, kind: 'always_on', bonus: 4, active: true }, '[EXAMPLE] Coil +4 to Initiative'],
    [ready, '[EXAMPLE] Coil +7 to Initiative once activated'],
    [{ ...ready, active: true, cooldown_hours: 3 }, '[EXAMPLE] Coil +7 to Initiative, active'],
    [{ ...ready, active: true, last_round: 5, cooldown_hours: 3 }, '[EXAMPLE] Coil +7 to Initiative, active through Round 5'],
    [{ ...ready, cooldown_hours: 1 }, '[EXAMPLE] Coil +7 to Initiative, cooling down for 1 hour'],
    [{ name: '[EXAMPLE] Coil', kind: 'unreadable', active: false, cooldown_hours: 0 }, '[EXAMPLE] Coil: its text in the catalog cannot be read, so it gives no Initiative bonus'],
  ] as [SpeedwareView, string][])('%#', (view, text) => expect(speedwareText(view)).toBe(text));
});

describe('SpeedwareLine', () => {
  let container: HTMLElement;
  let root: Root;
  const show = (speedware: SpeedwareView | null, rolled = false) => act(async () => {
    useCombatStore.setState({ status: { speedware } as never, statusFor: 'c' });
    root.render(createElement(SpeedwareLine, { campaignId: 'c', rolled }));
  });
  const button = () => container.querySelector('button');
  beforeEach(() => {
    vi.resetAllMocks();
    useCampaignStore.setState({ activeCampaign: { id: 'c' } as never });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    useCombatStore.setState({ status: null, statusFor: null });
    useCampaignStore.setState({ activeCampaign: null });
  });

  it('shows nothing without a piece or for another campaign, and a button only when it is ready', async () => {
    await show(null);
    expect(container.textContent).toBe('');
    await show({ ...ready, cooldown_hours: 2 });
    expect(button()).toBeNull();
    await show(ready);
    expect(button()).not.toBeNull();
    expect(container.textContent).not.toContain('already rolled');
    await show(ready, true);
    expect(container.textContent).toContain('already rolled');
    await act(async () => { useCombatStore.setState({ statusFor: 'other' }); });
    expect(container.textContent).toBe('');
  });

  it('activates and reads the status again; a refusal is shown', async () => {
    await show(ready);
    api.post.mockResolvedValue({});
    api.get.mockResolvedValue({ speedware: { ...ready, active: true, cooldown_hours: 3 } });
    await act(async () => { button()!.click(); });
    expect(api.post).toHaveBeenCalledWith('/api/game/speedware', { campaign_id: 'c' });
    expect(container.textContent).toBe('[EXAMPLE] Coil +7 to Initiative, active');
    await show(ready);
    api.post.mockRejectedValue(new ApiError(409, '[EXAMPLE] refused'));
    await act(async () => { button()!.click(); });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('[EXAMPLE] refused');
  });

  it('the tracker has the line, names the term of a rolled Initiative and logs it', async () => {
    const hero = {
      id: 'p', kind: 'player', name: '[EXAMPLE] V', npc_id: null, sort: 0, hp: { current: 20, max: 20 },
      armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 6 }, skills: {}, critical_injuries: [],
      death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], weapons: null, defeated: false, can_dodge: false, initiative: null, initiative_roll: null,
    };
    const view = (more: object) => ({ id: 'e', campaign_id: 'c', round: null, active_combatant_id: null, turn_version: 0, order: [], combatants: [{ ...hero, ...more }] }) as unknown as EncounterView;
    const Tracker = () => {
      const s = useCombatStore();
      return createElement(InitiativeTracker, {
        campaignId: 'c', character: null, encounter: s.encounter, rollInitiative: s.rollInitiative, addNpc: s.addNpc, removeNpc: s.removeNpc,
        damageNpc: s.damageNpc, healNpc: s.healNpc, patchCombatant: s.patchCombatant, addLogEntry: s.addLogEntry, nextTurn: s.nextTurn,
        startCombat: s.startCombat, endCombat: s.endCombat,
      });
    };
    const always = { ...ready, kind: 'always_on', bonus: 4, active: true };
    api.get.mockResolvedValue({ speedware: always });
    api.post.mockResolvedValue({ encounter: view({ initiative: 15, initiative_roll: { ref: 6, d10: 5, tie_breaks: [], applied_modifiers: [{ source: 'cyberware', label: '[EXAMPLE] Coil', value: 4 }] } }) });
    await act(async () => {
      useCombatStore.setState({ status: { speedware: always } as never, statusFor: 'c', encounter: view({}), combatLog: [] });
      root.render(createElement(Tracker));
    });
    expect(container.textContent).toContain('[EXAMPLE] Coil +4 to Initiative');
    expect(container.textContent).not.toContain('Initiative: [EXAMPLE] Coil');
    await act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent!.includes('Roll Initiative'))!.click(); });
    expect(container.textContent).toContain('Initiative: [EXAMPLE] Coil +4');
    expect(JSON.stringify(useCombatStore.getState().combatLog)).toContain('rolled 15 ([EXAMPLE] Coil +4)');
    act(() => { useCombatStore.setState({ encounter: null, combatLog: [] }); });
  });
});

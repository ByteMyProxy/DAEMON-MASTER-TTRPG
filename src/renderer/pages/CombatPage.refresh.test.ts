// @vitest-environment jsdom
// #495: a status refresh keeps the open tab, the typed fields and the last result; another campaign starts from nothing.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { useCombatStore } from '@/state/combatStore';
import { CarePanel } from '@/components/combat/CarePanel';
import { CombatPage } from './CombatPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const STATUS = {
  hp: { current: 30, max: 40 }, on_fire: false,
  armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  critical_injuries: [], death_save_penalty: 0, inventory_character_id: null, shields: [], repairs: [], timed_penalties: [],
  armor_penalty: 0, wound_state: 'light', wound_penalty: 0, effective_stats: { REF: null, DEX: null, MOVE: null, EMP: null, BODY: null }, cyberarm: false, weapons: [],
};

describe('CombatPage status refresh (#495)', () => {
  let container: HTMLElement;
  let root: Root;
  /** Answers to the combat-status requests still open. */
  let pending: Array<(status: unknown) => void>;
  const answer = () => act(async () => { pending.splice(0).forEach((done) => done({ ...STATUS })); });
  const activate = (id: string) => act(async () => { useCampaignStore.setState({ activeCampaign: { id, name: '[EXAMPLE]' } } as never); });
  const amount = () => container.querySelector<HTMLInputElement>('[aria-label="Damage amount"]');

  beforeEach(async () => {
    vi.resetAllMocks();
    pending = [];
    api.get.mockImplementation((url: string) =>
      url.includes('/combat-status/') ? new Promise((done) => { pending.push(done); })
        : url.includes('/encounter/') ? Promise.resolve({ encounter: null }) : Promise.reject(new Error('[EXAMPLE] not here')));
    useCombatStore.setState({ status: null, statusFor: null, loading: false, error: null });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await activate(A);
    await act(async () => { root.render(createElement(CombatPage)); });
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    useCampaignStore.setState({ activeCampaign: null });
  });

  it('shows the placeholder for the first load only and keeps what was typed', async () => {
    expect(container.textContent).toContain('Loading combat status');
    await answer();
    const field = amount()!;
    expect(field).not.toBeNull();
    await act(async () => { void useCombatStore.getState().fetchStatus(A); });
    expect(useCombatStore.getState().loading).toBe(true);
    expect(amount()).toBe(field);
    await answer();
    expect(amount()).toBe(field);
  });

  it('never shows the status of the campaign the player has left', async () => {
    await answer();
    await activate(B);
    expect(useCombatStore.getState().status).toBeNull();
    expect(container.textContent).toContain('Loading combat status');
    await answer();
    expect(useCombatStore.getState().statusFor).toBe(B);
    // A late refresh for the old campaign changes nothing
    await act(async () => { void useCombatStore.getState().fetchStatus(A); });
    expect(useCombatStore.getState().status).not.toBeNull();
  });

  it('reads the encounter again after a stabilization: it can leave the character Unconscious (#526)', async () => {
    await act(async () => { root.render(createElement(CarePanel, {
      campaignId: A, characterName: 'V', status: { ...STATUS, hp: { current: 0, max: 40 } } as never, setLastResult: () => undefined, refreshFight: useCombatStore.getState().refreshFight,
    })); });
    const stabilize = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.textContent === 'Stabilize')!;
    await act(async () => { stabilize.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
    const level = container.querySelector<HTMLInputElement>('[aria-label="Stabilization skill level"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(level, '4');
      level.dispatchEvent(new Event('input', { bubbles: true }));
    });
    api.get.mockClear();
    api.post.mockResolvedValue({ success: true, roll: 20, dv: 15, hp_before: 0, hp_after: 1, unconscious: true });
    await act(async () => { [...container.querySelectorAll('button')].filter((b) => b.textContent?.startsWith('Stabilize') && b.getAttribute('role') !== 'tab')[0].click(); });
    expect(api.post).toHaveBeenCalledWith('/api/game/stabilize', expect.anything());
    expect(api.get.mock.calls.map(([url]) => url)).toContain(`/api/game/encounter/${A}`);
  });

  it('a result that comes after the player left the campaign is in nobody else\'s log', async () => {
    await activate(B);
    act(() => {
      useCombatStore.getState().addLogEntry('late line', A);
      useCombatStore.getState().setLastResult({} as never, 'late result', A);
    });
    expect(useCombatStore.getState()).toMatchObject({ combatLog: [], last: null });
    act(() => { useCombatStore.getState().addLogEntry('own line', B); });
    expect(useCombatStore.getState().combatLog.map((l) => l.text)).toEqual(['own line']);
  });
});

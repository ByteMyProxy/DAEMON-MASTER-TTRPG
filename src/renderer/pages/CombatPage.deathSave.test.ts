// @vitest-environment jsdom
// #650: a refused Death Save shows the server's text instead of looking like a dead button. Network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { DeathSave } from '@/components/combat/DeathSave';
import type { CombatStatus } from '@shared/types/combat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = apiClient as unknown as { post: ReturnType<typeof vi.fn> };
const NO_BODY = 'Your character has no usable BODY STAT for this action';

const DYING: CombatStatus = {
  hp: { current: 0, max: 40 },
  armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  critical_injuries: [], death_save_penalty: 0, inventory_character_id: null, shields: [], repairs: [],
  armor_penalty: 0, wound_state: 'mortal', wound_penalty: -4, effective_stats: { REF: null, DEX: null, MOVE: null, EMP: null, BODY: null }, cyberarm: false, weapons: [],
};

describe('Death Save refusal (#650)', () => {
  let container: HTMLElement;
  let root: Root;
  const roll = () => act(async () => {
    [...container.querySelectorAll('button')].find((b) => b.textContent === 'Roll Death Save')!.click();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(createElement(DeathSave, { campaignId: '11111111-1111-4111-8111-111111111111', status: DYING, onDone: async () => undefined }));
    });
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
  });

  const show = (over: Partial<CombatStatus>, encounter: object | null = null) => act(() => {
    root.render(createElement(DeathSave, { campaignId: '11111111-1111-4111-8111-111111111111', status: { ...DYING, ...over }, encounter: encounter as never, onDone: async () => undefined }));
  });

  it('says when the next one is, that they are dead, and that they are out for a minute (#531)', async () => {
    show({ death_save_due: false }, { combatants: [] });
    expect(container.textContent).toContain('at the start of your next Turn');
    expect(container.querySelector('button')).toBeNull();
    show({ dead: 'hunger' });
    expect(container.textContent).toContain('Starved to death.');
    expect(container.querySelector('button')).toBeNull();
    show({ hp: { current: 1, max: 40 }, unconscious: true }, { combatants: [] });
    expect(container.textContent).toBe(''); // in a fight the Turns count the minute
    show({ hp: { current: 1, max: 40 }, unconscious: true });
    api.post.mockResolvedValueOnce({ unconscious: false });
    await act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent === 'A minute has passed')!.click(); });
    expect(api.post).toHaveBeenCalledWith('/api/game/wake', { campaign_id: '11111111-1111-4111-8111-111111111111' });
  });

  it('replaces an older result with the refusal, and a later roll clears the refusal', async () => {
    api.post.mockResolvedValueOnce({ roll: 3, target: 6, survived: true });
    await roll();
    expect(container.textContent).toContain('rolled 3, must roll under 6');

    api.post.mockRejectedValueOnce(new ApiError(409, NO_BODY));
    await roll();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(NO_BODY);
    expect(container.textContent).not.toContain('rolled 3');

    api.post.mockResolvedValueOnce({ roll: 9, target: 6, survived: false });
    await roll();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain('rolled 9, must roll under 6');
  });
});

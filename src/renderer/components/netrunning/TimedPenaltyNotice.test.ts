// @vitest-environment jsdom
// #570: what a Liche or a Scorpion lowered is on screen with its cause, and one hour ends it. Invented [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { TimedPenaltyNotice } from './TimedPenaltyNotice';
import { useCombatStore } from '@/state/combatStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { get, post } = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const LOWERED = { timed_penalties: [{ stat: 'REF', value: 3, source: 'net/ice-0-0', label: '[EXAMPLE] Liche' }] };

describe('TimedPenaltyNotice', () => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(async () => {
    vi.clearAllMocks();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => {
      useCombatStore.setState({ status: LOWERED } as never);
      root.render(createElement(TimedPenaltyNotice, { campaignId: 'c' }));
    });
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    host.remove();
    useCombatStore.setState({ status: null });
  });
  const press = () => act(async () => { host.querySelector('button')!.click(); });

  it('names the STAT, the amount and the Black ICE; after an hour it is gone', async () => {
    expect(host.textContent).toContain('REF -3 ([EXAMPLE] Liche)');
    post.mockResolvedValue({ hours: 1, deck_jobs: [] });
    get.mockResolvedValue({ timed_penalties: [] });
    await press();
    expect(post.mock.calls).toEqual([['/api/game/pass-time', { campaign_id: 'c', hours: 1 }]]);
    expect(host.textContent).toBe('');
  });

  it('leaves out what the vacuum took: no hour gives that back (#537)', async () => {
    const vacuum = { stat: 'INT', value: 4, source: 'vacuum/0', label: 'Vacuum' };
    await act(async () => { useCombatStore.setState({ status: { timed_penalties: [...LOWERED.timed_penalties, vacuum] } } as never); });
    expect(host.textContent).toContain('REF -3');
    expect(host.textContent).not.toContain('Vacuum');
    await act(async () => { useCombatStore.setState({ status: { timed_penalties: [vacuum] } } as never); });
    expect(host.textContent).toBe('');
  });

  it('says why no time can pass', async () => {
    post.mockRejectedValue(new Error('End the combat before time can pass'));
    await press();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('End the combat before time can pass');
    expect(host.textContent).toContain('REF -3');
  });
});

// @vitest-environment jsdom
// #618: the in-game date on the sheet. Network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { characterChanged } from '@/lib/campaignCharacter';
import { useCombatStore } from '@/state/combatStore';
import { GameDatePanel } from './GameDatePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const [get, post, put] = [apiClient.get, apiClient.post, apiClient.put].map((f) => f as unknown as ReturnType<typeof vi.fn>);

describe('GameDatePanel', () => {
  let box: HTMLElement; let root: Root; const changed = vi.fn();
  const button = (text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === text)!;
  const press = async (text: string) => { await act(async () => { button(text).click(); }); };
  beforeEach(async () => {
    vi.clearAllMocks();
    get.mockResolvedValue({ character: null, game_date: '2045-01-31' });
    box = document.body.appendChild(document.createElement('div')); root = createRoot(box);
    await act(async () => { root.render(createElement(GameDatePanel, { campaignId: 'k1', onChanged: changed })); });
  });
  afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); });

  it('passes a week from the day shown and says what came of it', async () => {
    post.mockResolvedValue({ hours: 16, date: '2045-02-01', stopped: true, living: [{ date: '2045-02-01', kind: 'unpaid', what: 'rent', name: '[EXAMPLE] Shed', eb: 9, at: 'x' }] });
    await press('1 week passes');
    expect(post).toHaveBeenCalledWith('/api/game/pass-time', { campaign_id: 'k1', hours: 168, from: '2045-01-31' });
    expect(box.querySelector('[role=status]')!.textContent).toMatch(/1.*2045.*Rent \(\[EXAMPLE\] Shed\) not paid.*Time stopped here/);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('hustles for a week, not without a character and not while the GM plays them (#622)', async () => {
    expect(button('Hustle for a week')).toBeUndefined();
    get.mockResolvedValue({ character: null, character_id: 'c1', campaign_character_id: 'c1', game_date: '2045-01-31' });
    await act(async () => { await characterChanged('k1'); });
    post.mockResolvedValue({ hours: 168, date: '2045-02-07', living: [{ date: '2045-02-07', kind: 'hustle', name: '[EXAMPLE] Guarded crates.', eb: 0, roll: 2, at: 'x' }] });
    await press('Hustle for a week');
    expect(post).toHaveBeenCalledWith('/api/game/hustle', { campaign_id: 'k1', from: '2045-01-31' });
    expect(box.querySelector('[role=status]')!.textContent).toContain('Hustled for a week, rolled 2: [EXAMPLE] Guarded crates. Earned: 0 eb.');
    await act(async () => { useCombatStore.setState({ statusFor: 'k1', status: { gm_controlled: true } as never }); });
    expect(button('Hustle for a week').disabled).toBe(true);
    await act(async () => { useCombatStore.setState({ statusFor: null, status: null }); });
  });

  it('sets a valid date only, and shows a refusal', async () => {
    put.mockRejectedValue(new ApiError(409, 'Refused'));
    await press('Set the date');
    const input = box.querySelector('input')!;
    const type = async (v: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); }); };
    await type('2045-02-30');
    expect(button('Save').disabled).toBe(true);
    await type('2046-02-03');
    await press('Save');
    expect(put).toHaveBeenCalledWith('/api/game/date', { campaign_id: 'k1', date: '2046-02-03' });
    expect(box.querySelector('[role=alert]')!.textContent).toBe('Refused');
  });
});

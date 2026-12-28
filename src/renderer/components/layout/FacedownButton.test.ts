// @vitest-environment jsdom
// #626: a Facedown in the chat, the choice of a player who lost, and the card of the Reputation page. Invented names; network calls are stubs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { FacedownCard } from '@/components/reputation/FacedownCard';
import { useCombatStore } from '@/state/combatStore';
import { FACEDOWN_ERRORS, type FacedownView } from '@shared/combat/facedown';
import { FacedownButton } from './FacedownButton';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const C = 'camp';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const side = (total: number) => ({ cool: 5, reputation: 1, modifier: 0, total, applied_modifiers: [], d10Roll: total - 6 });
const lost = { id: 'x', name: '[EXAMPLE] Boss', player: side(8), opponent: side(12), outcome: 'npc' as const, at: '2026-01-01T00:00:00Z', fear_id: 'f', message_id: 'm' };
const FEAR = { id: 'f', by: 'player' as const, name: '[EXAMPLE] Boss', at: '2026-01-01T00:00:00Z' };
const view = (more: Partial<FacedownView> = {}): FacedownView => ({ last: null, fears: [], done: null, decided: [], ...more });
let stored: FacedownView;
let host: HTMLElement;
let root: Root;
const buttons = () => [...host.querySelectorAll('button')].map((b) => b.textContent);
const click = (text: string) => act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent!.startsWith(text))!.click(); });
const show = (el: ReactElement) => act(async () => { root.render(el); });
const chat = (more: object = {}) => createElement(FacedownButton, { campaignId: C, messageId: 'm', call: { opponent: '[EXAMPLE] Boss' }, newest: true, ...more });

beforeEach(() => {
  vi.clearAllMocks();
  stored = view();
  api.get.mockImplementation(async (url: string) => (url.includes('combat-status') ? { facedown: stored } : { encounter: null }));
  act(() => { useCombatStore.setState({ statusFor: C, status: { facedown: stored } as never, encounter: null }); });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => { root.unmount(); useCombatStore.setState({ statusFor: null, status: null }); }); host.remove(); });

describe('the call in the chat', () => {
  it('rolls, shows both rolls and asks the loser', async () => {
    await show(chat());
    api.post.mockImplementationOnce(async () => { stored = view({ last: lost, fears: [FEAR], done: 'm' }); return lost; });
    await click('Facedown with [EXAMPLE] Boss');
    expect(api.post).toHaveBeenCalledWith('/api/game/facedown', { campaign_id: C, message_id: 'm' });
    expect(host.textContent).toContain('You 8 (COOL 5 + 1 Reputation, die 2) vs [EXAMPLE] Boss 12');
    expect(buttons()).toEqual(['Back down', 'Stand firm (-2)']);
    api.post.mockImplementationOnce(async () => { stored = view({ last: { ...lost, choice: 'back_down' }, done: 'm' }); return stored; });
    await click('Back down');
    expect(api.post).toHaveBeenLastCalledWith('/api/game/facedown/choice', { campaign_id: C, id: 'x', choice: 'back_down' });
    expect(buttons()).toEqual([]);
    expect(host.textContent).toContain('You back down');
  });

  it('an older message, one that was rolled and an unread status offer nothing; a refusal is shown', async () => {
    await show(chat({ newest: false }));
    expect(buttons()).toEqual([]);
    act(() => { useCombatStore.setState({ status: { facedown: view({ done: 'm' }) } as never }); });
    await show(chat());
    expect(buttons()).toEqual([]);
    act(() => { useCombatStore.setState({ status: null }); });
    expect(buttons()).toEqual([]);
    act(() => { useCombatStore.setState({ status: { facedown: view() } as never }); });
    api.post.mockRejectedValueOnce(new ApiError(409, FACEDOWN_ERRORS.NO_COOL));
    await click('Facedown with');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(FACEDOWN_ERRORS.NO_COOL);
  });
});

describe('the card of the Reputation page', () => {
  it('says who is held back, and a defeat ends it', async () => {
    stored = view({ last: lost, fears: [FEAR, { ...FEAR, id: 'g', by: 'npc' }] });
    await show(createElement(FacedownCard, { campaignId: C }));
    expect(host.textContent).toContain('You lost a Facedown to [EXAMPLE] Boss: -2');
    api.post.mockImplementationOnce(async () => { stored = view({ last: lost }); return stored; });
    await click('Defeated');
    expect(api.post).toHaveBeenCalledWith('/api/game/facedown/over', { campaign_id: C, fear_id: 'f' });
    expect(host.textContent).toContain('Nobody is held back.');
  });

  it('is not there without a Facedown', async () => {
    await show(createElement(FacedownCard, { campaignId: C }));
    expect(host.textContent).toBe('');
  });
});

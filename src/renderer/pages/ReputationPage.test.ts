// @vitest-environment jsdom
// #625: the Reputation page: level, deed, flag, history, an award and a correction. Invented deeds.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient, ApiError } from '@/lib/api';
import { REPUTATION_ERRORS } from '@shared/rules/reputation';
import { useCampaignStore } from '@/state/campaignStore';
import { useGMContextStore } from '@/state/gmContextStore';
import { useReputationStore } from '@/state/reputationStore';
import { ReputationPage } from './ReputationPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); // jsdom has none, the checkbox asks for it
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const heat = { level: 0, decay: 0.1, sources: [], consequence_tier: 'none' };
let status: Record<string, unknown>;
let root: Root;
let host: HTMLDivElement;

const $ = <T extends Element>(q: string) => host.querySelector<T>(q);
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const type = (id: string, value: string) => act(async () => {
  const el = $<HTMLInputElement>(`#${id}`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(async () => {
  status = {
    base: 5, deed: '[EXAMPLE] Saved a block', faction_modifiers: {}, corpo_heat: heat,
    events: [{ at: '2026-01-01T00:00:00Z', reason: '[EXAMPLE] Saved a block', level: 5, replaced: true }, { at: '2026-01-02T00:00:00Z', reason: 'deal', amount: 1, faction: 'X' }],
  };
  api.get.mockReset().mockImplementation(async () => status);
  api.post.mockReset();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { useCampaignStore.setState({ activeCampaign: { id: A } as never }); });
  await act(async () => { root.render(createElement(ReputationPage)); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); useCampaignStore.setState({ activeCampaign: null }); });
  host.remove();
});

describe('Reputation page (#625)', () => {
  it('shows level, deed and history, and tells the GM', () => {
    expect(host.textContent).toContain('[EXAMPLE] Saved a block');
    expect($('[aria-label="Reputation history"]')!.textContent).toBe('2026-01-01 Level 5 [EXAMPLE] Saved a block');
    expect(host.textContent).not.toContain('NEGATIVE');
    expect((useGMContextStore.getState().contexts as Record<string, unknown>).reputation).toMatchObject({ level: 5, negative: false });
  });

  it('a shameful deed of a lower level asks whether it replaces', async () => {
    await type('rep-level', '3');
    expect(button('Award Reputation').disabled).toBe(true); // no deed yet
    await type('rep-deed', '[EXAMPLE] Ran');
    expect($('#rep-replace')).toBeNull();
    await click($('#rep-negative')!);
    await click($('#rep-replace')!);
    status = { ...status, base: 3, deed: '[EXAMPLE] Ran', negative: true };
    api.post.mockResolvedValue({ replaced: true, previous: {}, current: { base: 3, deed: '[EXAMPLE] Ran', negative: true } });
    await click(button('Award Reputation'));
    expect(api.post).toHaveBeenCalledWith('/api/game/reputation', { campaign_id: A, level: 3, deed: '[EXAMPLE] Ran', negative: true, replace: true });
    expect($('[role="status"]')!.textContent).toBe('Reputation is now 3 (negative): [EXAMPLE] Ran');
    expect(host.textContent).toContain('NEGATIVE');
  });

  it('a correction may be 0 and needs no deed; a refusal is a fixed text', async () => {
    await type('rep-level', '0');
    expect(button('Award Reputation').disabled).toBe(true);
    await click(button('Correct'));
    expect(['rep-level', 'rep-deed'].map((i) => $<HTMLInputElement>(`#${i}`)!.value)).toEqual(['5', '[EXAMPLE] Saved a block']); // starts from what is stored
    await type('rep-level', '0');
    await type('rep-deed', '');
    api.post.mockRejectedValue(new ApiError(500, 'secret'));
    await click(button('Set Reputation'));
    expect(api.post).toHaveBeenCalledWith('/api/game/reputation', { campaign_id: A, level: 0, deed: '', negative: false, correction: true });
    expect($('[role="status"]')!.textContent).toBe(REPUTATION_ERRORS.FAILED);
  });

  it('takes no level the table does not have', async () => {
    await type('rep-deed', 'x');
    for (const bad of ['', '11', '-1', '2.5']) {
      await type('rep-level', bad);
      expect(button('Award Reputation').disabled).toBe(true);
    }
  });

  it('what was typed for one campaign is gone in the next, and a new read keeps it', async () => {
    await type('rep-deed', 'half a sen');
    await act(async () => { await useReputationStore.getState().fetch(A); });
    expect($<HTMLInputElement>('#rep-deed')!.value).toBe('half a sen');
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: B } as never }); });
    expect($<HTMLInputElement>('#rep-deed')!.value).toBe('');
  });
});

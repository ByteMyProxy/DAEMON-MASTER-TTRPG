// @vitest-environment jsdom
// #622: how a job ended and what it pays. Network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { characterChanged } from '@/lib/campaignCharacter';
import { useCampaignStore } from '@/state/campaignStore';
import { MissionsPage } from '@/pages/MissionsPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const [get, post] = [apiClient.get, apiClient.post].map((f) => f as unknown as ReturnType<typeof vi.fn>);
const JOB = { id: 'm1', name: '[EXAMPLE] Tam &amp; Co', type: 'sabotage', fixer: '&lt;Tam&gt;', danger: 'dangerous', pay: 1430 };

describe('jobs under way', () => {
  let box: HTMLElement; let root: Root; let jobs: object[];
  const button = (text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === text)!;
  const press = async (text: string) => { await act(async () => { button(text).click(); }); };
  const type = async (v: string) => { await act(async () => { const input = box.querySelector('input')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); }); };
  const show = async () => { await act(async () => { root.render(createElement(MissionsPage)); }); };
  beforeEach(() => {
    vi.clearAllMocks();
    jobs = [JOB];
    get.mockImplementation(async (url: string) => (url === '/api/missions/active/k1' ? jobs : { character: null }));
    useCampaignStore.setState({ activeCampaign: { id: 'k1' } as never });
    box = document.body.appendChild(document.createElement('div')); root = createRoot(box);
  });
  afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); useCampaignStore.setState({ activeCampaign: null }); });

  it('shows the danger and the pay, and pays a finished job without asking for an amount', async () => {
    await show();
    expect(box.textContent).toContain('[EXAMPLE] Tam & Co');
    expect(box.textContent).toContain('Dangerous job · pays 1,430 eb per person · from <Tam>');
    post.mockImplementation(async () => { jobs = []; return { paid: 1430 }; });
    await press('Done, 1,430 eb');
    expect(post).toHaveBeenCalledWith('/api/missions/complete/k1/m1', { outcome: 'success' });
    expect(box.querySelector('[role=status]')!.textContent).toBe('[EXAMPLE] Tam & Co: 1,430 eb paid.');
    expect(box.textContent).toContain('Mission Board');
  });

  it('an undo or a restored snapshot brings the job back on screen', async () => {
    jobs = [];
    await show();
    expect(button('Done, 1,430 eb')).toBeUndefined();
    jobs = [JOB];
    await act(async () => { await characterChanged('k1'); });
    expect(button('Done, 1,430 eb')).toBeDefined();
  });

  it('sends what the GM gives for half a job, whole amounts only, and shows a refusal', async () => {
    await show();
    await type('7.5');
    expect(button('Partly done').disabled).toBe(true);
    await type('700');
    post.mockRejectedValue(new ApiError(409, 'Refused'));
    await press('Partly done');
    expect(post).toHaveBeenCalledWith('/api/missions/complete/k1/m1', { outcome: 'partial', pay: 700 });
    expect(box.querySelector('[role=alert]')!.textContent).toBe('Refused');
  });

  it('an older job without a danger needs an amount', async () => {
    jobs = [{ ...JOB, danger: undefined, pay: undefined }];
    await show();
    expect(button('Done, with the pay entered').disabled).toBe(true);
    await type('250');
    post.mockResolvedValue({ paid: 250 });
    await press('Done, with the pay entered');
    expect(post).toHaveBeenCalledWith('/api/missions/complete/k1/m1', { outcome: 'success', pay: 250 });
  });
});

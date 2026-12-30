// @vitest-environment jsdom
// #541: Trauma Team coverage on the sheet. Invented [EXAMPLE] data; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { TraumaTeamPanel } from './TraumaTeamPanel';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_ECONOMY } from '@shared/data/__fixtures__/syntheticCatalog';
import { TRAUMA_TEAM_ERRORS } from '@shared/rules/traumaTeam';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const put = apiClient.put as unknown as ReturnType<typeof vi.fn>;
const sheet = (trauma_team?: object) => ({ name: '[EXAMPLE] V', role: 'Solo', living: { trauma_team } } as unknown as CyberpunkCharacter);

describe('TraumaTeamPanel', () => {
  let box: HTMLElement; let root: Root; const saved = vi.fn();
  const render = async (props: Parameters<typeof TraumaTeamPanel>[0]) => { await act(async () => { root.render(createElement(TraumaTeamPanel, props)); }); };
  const buttons = () => [...box.querySelectorAll('button')];
  beforeEach(() => {
    vi.clearAllMocks(); put.mockResolvedValue({ balance: 5 });
    setCatalogSnapshot({ economy: SYN_ECONOMY } as never);
    box = document.body.appendChild(document.createElement('div')); root = createRoot(box);
  });
  afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); setCatalogSnapshot({}); });

  it('without coverage: a button per tier with its price', async () => {
    await render({ character: sheet(), characterId: 'c1', onSaved: saved });
    expect([buttons().map((b) => b.textContent), box.querySelector('select')]).toEqual([['Silver, this month 85 eb', 'Executive, this month 145 eb'], null]);
    await act(async () => { buttons()[1].click(); });
    expect(put).toHaveBeenCalledWith('/api/inventory/c1/trauma-team', { tier: 'executive' });
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it('with coverage: what it is, and what comes next month; a refusal is shown', async () => {
    put.mockRejectedValue(new ApiError(409, 'The GM plays the character'));
    await render({ character: sheet({ tier: 'silver', since: '2045-01-05', next: 'none' }), characterId: 'c1', onSaved: saved });
    expect(box.textContent).toContain('Silver, 85 eb a monthSurgery costs what a hospital charges. Covered since');
    const select = box.querySelector('select')!;
    expect([select.value, buttons()]).toEqual(['none', []]);
    await act(async () => { select.value = 'executive'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(put).toHaveBeenCalledWith('/api/inventory/c1/trauma-team', { tier: 'executive' });
    expect([box.querySelector('[role=alert]')!.textContent, saved.mock.calls.length]).toEqual(['The GM plays the character', 0]);
  });

  it('without the prices nothing can be bought; read-only without a character id', async () => {
    setCatalogSnapshot({});
    await render({ character: sheet(), characterId: 'c1', onSaved: saved });
    expect([buttons(), box.textContent]).toEqual([[], expect.stringContaining(TRAUMA_TEAM_ERRORS.NO_PRICE)]);
    await render({ character: sheet({ tier: 'executive' }) });
    expect([box.querySelector('select'), box.textContent]).toEqual([null, expect.stringContaining('Executive, cost not in catalog a month')]);
  });
});

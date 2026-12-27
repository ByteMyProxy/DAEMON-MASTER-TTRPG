// @vitest-environment jsdom
// #616: home and Lifestyle on the sheet. Invented [EXAMPLE] data; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { LivingPanel } from './LivingPanel';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_ECONOMY } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const put = apiClient.put as unknown as ReturnType<typeof vi.fn>;
const RATIONS = '[EXAMPLE] Dry Rations'; const BISTRO = '[EXAMPLE] Bistro';
const sheet = (living?: object) => ({ name: '[EXAMPLE] V', role: 'Solo', living } as unknown as CyberpunkCharacter);

describe('LivingPanel', () => {
  let box: HTMLElement; let root: Root; const saved = vi.fn();
  const render = async (props: Parameters<typeof LivingPanel>[0]) => { await act(async () => { root.render(createElement(LivingPanel, props)); }); };
  const select = () => box.querySelector('select');
  const pick = async (value: string) => { await act(async () => { const s = select()!; s.value = value; s.dispatchEvent(new Event('change', { bubbles: true })); }); };
  beforeEach(() => {
    vi.clearAllMocks(); put.mockResolvedValue({});
    setCatalogSnapshot({ economy: SYN_ECONOMY } as never);
    box = document.body.appendChild(document.createElement('div')); root = createRoot(box);
  });
  afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); setCatalogSnapshot({}); });

  it('shows both with their monthly cost and sends a new tier', async () => {
    await render({ character: sheet({ lifestyle: { name: RATIONS }, home: { name: '[EXAMPLE] Shed', tenure: 'rented' } }), characterId: 'c1', onSaved: saved });
    expect(box.textContent).toContain('[EXAMPLE] Shed, rented660 eb a month');
    expect(box.textContent).toContain(`${RATIONS}, 70 eb a month[EXAMPLE] One film a month.`);
    expect(select()!.value).toBe(RATIONS);
    await pick(BISTRO);
    expect(put).toHaveBeenCalledWith('/api/inventory/c1/lifestyle', { name: BISTRO });
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it('shows the tier of the next month, a refusal, and a corporate home without rent', async () => {
    put.mockRejectedValue(new ApiError(409, 'The GM plays the character'));
    await render({ character: sheet({ lifestyle: { name: RATIONS, next: BISTRO }, home: { name: 'Gone', tenure: 'corporate' } }), characterId: 'c1', onSaved: saved });
    expect(select()!.value).toBe(BISTRO);
    expect(box.textContent).toContain('Gone, from the CorporationNo rent');
    await pick(RATIONS);
    expect(box.querySelector('[role=alert]')!.textContent).toBe('The GM plays the character');
    expect(saved).not.toHaveBeenCalled();
  });

  it('read-only without a character id, and says so when the table is missing', async () => {
    await render({ character: sheet() });
    expect([select(), box.textContent]).toEqual([null, expect.stringContaining('HomeNone')]);
    setCatalogSnapshot({});
    await act(async () => { root.unmount(); }); root = createRoot(box);
    await render({ character: sheet({ lifestyle: { name: RATIONS } }), characterId: 'c1', onSaved: saved });
    expect(select()).toBeNull();
    expect(box.textContent).toContain('cost not in catalog');
    expect(box.textContent).toContain('Import the Core Rulebook');
  });
});

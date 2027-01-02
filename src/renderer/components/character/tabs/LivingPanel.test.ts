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

  it('offers no bill of a dead character for payment', async () => {
    const living = { lifestyle: { name: RATIONS, paid_through: '2045-01' }, hospital_debts: [{ eb: 240, due: '2045-02' }] };
    const props = { character: sheet(living), characterId: 'c1', gameDate: '2045-02-03', onSaved: saved };
    await render(props);
    expect(box.textContent).toMatch(/Not paid this month/);
    await render({ ...props, dead: true });
    expect([/Not paid this month/.test(box.textContent!), [...box.querySelectorAll('button')].filter((b) => /pay/i.test(b.textContent!)).map((b) => b.textContent)]).toEqual([false, []]);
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

  it('offers what a home allows with its price, sends it and takes the new balance; an Exec can leave (#617)', async () => {
    const post = apiClient.post as unknown as ReturnType<typeof vi.fn>;
    post.mockResolvedValue({ balance: 40 });
    const press = async (text: string) => { await act(async () => { [...box.querySelectorAll('button')].find((b) => b.textContent === text)!.click(); }); };
    const buttons = () => [...box.querySelectorAll('button')].map((b) => b.textContent);
    const other = async (value: string) => { await act(async () => { const s = box.querySelectorAll('select')[1]; s.value = value; s.dispatchEvent(new Event('change', { bubbles: true })); }); };
    await render({ character: { ...sheet({ home: { name: '[EXAMPLE] Bunk', tenure: 'rented' }, owned: ['[EXAMPLE] Loft'] }), role_ability_rank: 4 }, characterId: 'c1', onSaved: saved });
    expect(box.textContent).toContain('Also owned[EXAMPLE] Loft');
    await other('[EXAMPLE] Company Flat');
    expect([buttons(), box.textContent!.includes('Only a Corporation gives this home')]).toEqual([[], true]);
    await other('[EXAMPLE] Shed');
    expect(buttons()).toEqual(['Rent, first month 660 eb', 'Buy 9,100 eb']);
    await press('Buy 9,100 eb');
    expect(post).toHaveBeenCalledWith('/api/inventory/c1/home', { act: 'buy', name: '[EXAMPLE] Shed' });
    expect(saved).toHaveBeenCalled();
    await render({ character: { ...sheet(), role: 'Exec', role_ability_rank: 4 } as never, characterId: 'c1', onSaved: saved });
    await other('[EXAMPLE] Company Flat');
    expect(buttons()).toEqual(['Move in (Corporation pays)', 'Left the Corporation']);
    await press('Left the Corporation');
    expect(put).toHaveBeenCalledWith('/api/inventory/c1/corporation', { member: false });
    await render({ character: { ...sheet(), role: 'Solo', role_ability_rank: 4, role_ranks: [{ role: 'Exec', gains: Array.from({ length: 4 }, () => ({})) }, { role: 'Solo', gains: Array.from({ length: 4 }, () => ({})) }] } as never, characterId: 'c1', onSaved: saved }); // #503: an Exec before
    expect(buttons()).toContain('Left the Corporation');
  });

  it('says what is due and what comes of it, pays it, and lets the player choose what is paid first (#618)', async () => {
    const post = apiClient.post as unknown as ReturnType<typeof vi.fn>;
    post.mockResolvedValue({ balance: 5 });
    const living = { lifestyle: { name: RATIONS, paid_through: '2045-01' }, home: { name: '[EXAMPLE] Shed', tenure: 'rented', paid_through: '2045-01' }, events: [{ date: '2045-02-01', kind: 'unpaid', what: 'rent', name: '[EXAMPLE] Shed', eb: 660, at: '2026-01-01T00:00:00Z' }] };
    await render({ character: sheet(living), characterId: 'c1', gameDate: '2045-02-01', onSaved: saved });
    const alert = box.querySelector('[role=alert]')!;
    expect(alert.textContent).toContain('Unpaid rent means eviction tomorrow. After a week');
    expect([...alert.querySelectorAll('button')].map((b) => b.textContent)).toEqual([`Pay ${RATIONS}, 70 eb`, 'Pay the rent, 660 eb']);
    await act(async () => { alert.querySelectorAll('button')[1].click(); });
    expect(post).toHaveBeenCalledWith('/api/inventory/c1/pay-bill', { what: 'rent' });
    expect(box.textContent).toContain('Lifestyle for this month');
    expect(box.querySelector('ul')!.textContent).toContain('Rent ([EXAMPLE] Shed) not paid');
    await act(async () => { const s = box.querySelectorAll('select')[1]; s.value = 'rent'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(put).toHaveBeenCalledWith('/api/inventory/c1/pay-first', { what: 'rent' });
    await render({ character: sheet(living), characterId: 'c1', onSaved: saved }); // a library character
    expect([box.querySelector('[role=alert]'), box.textContent!.includes('pay first')]).toEqual([null, false]);
  });
});

// @vitest-environment jsdom
// #623: the services list on the sheet, the GM's offer in the chat and the hospital. Invented [EXAMPLE] data; the API is a stub.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { stripOfferFences } from '@/lib/mechanicsDispatcher';
import { useCombatStore } from '@/state/combatStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_ECONOMY } from '@shared/data/__fixtures__/syntheticCatalog';
import { HOSPITAL_ERRORS, SERVICE_ERRORS } from '@shared/rules/services';
import type { CombatStatus } from '@shared/types/combat';
import { ServicesPanel } from './character/tabs/ServicesPanel';
import { HospitalPanel } from './combat/HospitalPanel';
import { ServiceButton } from './layout/ServiceButton';
import { useInventoryStore } from '@/state/inventoryStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const post = apiClient.post as unknown as ReturnType<typeof vi.fn>;
const [GUIDE, RIDE] = ['[EXAMPLE] Guide, Per Hour', '[EXAMPLE] Rickshaw'];
let box: HTMLElement; let root: Root;
const render = (el: ReactElement) => act(async () => { root.render(el); });
const button = (text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === text);
const press = (text: string) => act(async () => { button(text)!.click(); });
const pick = (value: string) => act(async () => { const s = box.querySelector('select')!; s.value = value; s.dispatchEvent(new Event('change', { bubbles: true })); });
const status = (over: object = {}) => ({ inventory_character_id: 'c1', hp: { current: 40, max: 40 }, critical_injuries: [], hospital: null, service_done: null, ...over } as unknown as CombatStatus);

beforeEach(() => {
  vi.clearAllMocks();
  (apiClient.get as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({});
  setCatalogSnapshot({ economy: SYN_ECONOMY } as never);
  useCombatStore.setState({ status: null, statusFor: null, refreshFight: async () => undefined });
  box = document.body.appendChild(document.createElement('div')); root = createRoot(box);
});
afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); setCatalogSnapshot({}); });

describe('ServicesPanel', () => {
  const panel = () => render(createElement(ServicesPanel, { campaignId: 'k1', characterId: 'c1' }));
  it('pays a service by the hour, and offers nothing the app does elsewhere', async () => {
    await panel();
    expect([...box.querySelectorAll('option')].map((o) => o.value)).toEqual(['', RIDE, GUIDE]);
    expect(button('Pay')!.disabled).toBe(true);
    await pick(GUIDE);
    await act(async () => {
      const input = box.querySelector('input')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '3');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    post.mockResolvedValue({ balance: 10, event: { date: '2045-01-01', kind: 'service', name: `3 x ${GUIDE}`, eb: 390, at: 'x' } });
    await press('Pay 390 eb');
    expect(post).toHaveBeenCalledWith('/api/game/service', { campaign_id: 'k1', name: GUIDE, quantity: 3 });
    expect(box.querySelector('[role=status]')!.textContent).toBe(`Paid for 3 x ${GUIDE}: 390 eb.`);
  });
  it('shows a refusal, and says when the list is missing', async () => {
    await panel();
    await pick(RIDE);
    post.mockRejectedValue(new ApiError(400, 'Insufficient funds'));
    await press('Pay 25 eb');
    expect(box.querySelector('[role=alert]')!.textContent).toBe('Insufficient funds');
    setCatalogSnapshot({});
    await act(async () => { root.unmount(); }); root = createRoot(box);
    await panel();
    expect(box.textContent).toContain(SERVICE_ERRORS.NO_TABLE);
  });
});

describe('ServiceButton', () => {
  const offer = (name: string, newest = true) => render(createElement(ServiceButton, { campaignId: 'k1', messageId: 'm1', offer: { name, quantity: 2 }, newest }));
  it('pays the offer at the price of the catalog, once', async () => {
    useCombatStore.setState({ status: status(), statusFor: 'k1' });
    await offer(GUIDE);
    useInventoryStore.setState({ characterId: 'c1', balance: 500 });
    (apiClient.get as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => (url.endsWith('/balance') ? { balance: 240 } : {}));
    post.mockResolvedValue({});
    await press(`Pay 260 eb: 2 x ${GUIDE}`);
    expect(post).toHaveBeenCalledWith('/api/game/service', { campaign_id: 'k1', message_id: 'm1' });
    expect(useInventoryStore.getState().balance).toBe(240); // what the Market and the cart show
    await act(async () => { useCombatStore.setState({ status: status({ service_done: 'm1' }) }); });
    expect(box.textContent).toBe(`Paid: 2 x ${GUIDE}`);
  });
  it('an older message offers nothing, and an unknown service has no button', async () => {
    useCombatStore.setState({ status: status(), statusFor: 'k1' });
    await offer(GUIDE, false);
    expect(box.textContent).toBe('');
    await offer('Yacht');
    expect([box.querySelector('button'), box.textContent]).toEqual([null, `2 x Yacht: ${SERVICE_ERRORS.UNKNOWN}`]);
  });
  it('the fence is never shown as text', () => {
    expect(stripOfferFences('[EXAMPLE] Hop on.\n<!--SERVICE\n{"name":"Taxi"}\nSERVICE-->').trim()).toBe('[EXAMPLE] Hop on.');
  });
});

describe('HospitalPanel', () => {
  const panel = (over: object = {}, inFight = false) => render(createElement(HospitalPanel, { campaignId: 'k1', status: status(over), inFight }));
  const eye = { name: 'Lost Eye', body_part: 'head', effect: 'x' };
  it('treats an injury with its replacement part included', async () => {
    await panel({ critical_injuries: [eye] });
    await pick('head:Lost Eye');
    expect(box.textContent).not.toContain('Part bought separately');
    post.mockResolvedValue({ care: 'Lost Eye', dv: 13, injury: { ...eye, treated: true, replaced_by: 'cloned' } });
    await press('Treat (4 hours)');
    expect(post).toHaveBeenCalledWith('/api/game/hospital', { campaign_id: 'k1', care: 'treat', injury_name: 'Lost Eye', body_part: 'head', replacement: { part: 'cloned', bought: false } });
    expect(box.querySelector('[role=status]')!.textContent).toBe('Lost Eye treated; replaced by a cloned part, 4 hours later.');
  });
  it('shows the bill so far and checks out', async () => {
    await panel({ hp: { current: 5, max: 40 }, hospital: { dv: 13, treated: ['Stabilization'], nights: 1, bill: { eb: 330, treatment: 240, bed: 90 } } });
    expect(box.textContent).toContain('In the hospital: Stabilization; 1 night in bed');
    post.mockResolvedValue({ event: { date: '2045-01-01', kind: 'hospital', name: 'DV13 treatment', eb: 100, owed: 230, at: 'x' } });
    await press('Check out and pay 330 eb');
    expect(post).toHaveBeenCalledWith('/api/game/hospital/checkout', { campaign_id: 'k1' });
    expect(box.querySelector('[role=status]')!.textContent).toBe('Left the hospital (DV13 treatment). Paid: 100 eb. Still owed: 230 eb, due when the next month begins.');
    post.mockRejectedValue(new ApiError(409, HOSPITAL_ERRORS.STABLE));
    await press('Stabilize');
    expect(box.querySelector('[role=alert]')!.textContent).toBe(HOSPITAL_ERRORS.STABLE);
  });
  it('says what Trauma Team pays for, and bills only the nights (#542)', async () => {
    await panel({ hp: { current: 5, max: 40 }, hospital: { dv: 0, treated: ['Trauma Team (Silver)'], nights: 1, covered: 'silver', bill: { eb: 90, treatment: 0, bed: 90 } } });
    expect(box.textContent).toContain('Trauma Team (Silver) pays for every treatment but Surgery, not for the nights.');
    expect(button('Check out and pay 90 eb')).toBeDefined();
    await panel({ hospital: { dv: 0, treated: ['Trauma Team (Executive)'], nights: 0, covered: 'executive', bill: { eb: 0, treatment: 0, bed: 0 } } });
    expect(box.textContent).toContain('Trauma Team (Executive) pays for every treatment, not for the nights.');
  });
  it('does not stabilize twice', async () => {
    await panel({ hp: { current: 5, max: 40 }, stabilized: true });
    expect([button('Stabilize')!.disabled, box.textContent!.includes('Stabilized already')]).toEqual([true, true]);
  });
  it('not in a fight, not without a character, not without the prices', async () => {
    await panel({ hp: { current: 5, max: 40 } }, true);
    expect([button('Stabilize')!.disabled, box.textContent!.includes('Not during a fight')]).toEqual([true, true]);
    await panel({ inventory_character_id: null });
    expect(button('Stabilize')).toBeUndefined();
    setCatalogSnapshot({});
    await act(async () => { root.unmount(); }); root = createRoot(box);
    await panel();
    expect(box.textContent).toBe(`${HOSPITAL_ERRORS.NO_TABLE}.`);
  });
});

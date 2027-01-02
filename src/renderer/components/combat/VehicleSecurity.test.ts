// @vitest-environment jsdom
// #593: a vehicle with a Security Upgrade: who tries what, and what is sent. Invented [EXAMPLE] data; the API is a stub.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(async () => ({})), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { DEFENCE_ROWS } from '@shared/data/__fixtures__/vehicleDefences';
import { VehicleSecurity } from './VehicleSecurity';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const post = apiClient.post as unknown as ReturnType<typeof vi.fn>;
const setLastResult = vi.fn();
let container: HTMLElement;
let root: Root;
const car = { inventory_id: 'v', name: 'Tin Car', lock_dv: 14, cloak: { dv: 16, on: false } };
const show = (combatants: object[] | null, vehicles: object[] = [car]) => act(async () => {
  useCombatStore.setState({ encounter: combatants && { id: 'e', combatants }, setLastResult, refreshFight: async () => undefined } as never);
  root.render(createElement(VehicleSecurity, { campaignId: 'a', status: { vehicles } as never }));
});
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text))!;
const click = (text: string) => act(async () => { button(text).click(); });
const choose = (label: string, value: string) => act(async () => {
  const s = container.querySelector(`[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(s, value);
  s.dispatchEvent(new Event('change', { bubbles: true }));
});
const sent = () => post.mock.calls.at(-1);

beforeEach(() => {
  vi.clearAllMocks();
  setCatalogSnapshot({ economy: DEFENCE_ROWS } as never);
  post.mockResolvedValue({ combatant_id: null, name: 'Vex', vehicle: 'Tin Car', opened: true, check: { total: 20, dv: 14, d10Roll: 5, applied_modifiers: [] } });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

it('nothing while the catalog does not say what the upgrade does', async () => {
  setCatalogSnapshot({ economy: [] } as never);
  await show(null);
  expect(container.textContent).toBe('');
});

it('outside a fight the character tries: somebody else\'s vehicle, or an own one', async () => {
  await show(null);
  await click('Open it');
  expect(sent()).toEqual(['/api/game/vehicle-lock', { campaign_id: 'a', near: true }]);
  expect(container.textContent).toContain('20 vs DV 14, open');
  expect(setLastResult).toHaveBeenCalled();
  await choose('Vehicle with a Security Upgrade', 'v');
  await click('Use a wrong key');
  expect(sent()).toEqual(['/api/game/vehicle-lock', { campaign_id: 'a', inventory_id: 'v', near: true, wrong_key: true }]);
  expect(button('Look for it').disabled).toBe(true); // it is not cloaked
});

it('in a fight whoever is chosen, never a vehicle', async () => {
  const person = (id: string, more: object = {}) => ({ id, name: id, kind: 'npc', defense_spot: null, defeated: false, ...more });
  await show([person('you', { kind: 'player' }), person('ann'), person('van', { defense_spot: '' })]);
  expect([...container.querySelectorAll('[aria-label="Who tries it"] option')].map((o) => o.textContent)).toEqual(['you', 'ann']);
  await choose('Who tries it', 'ann');
  post.mockResolvedValue({ combatant_id: 'ann', name: 'ann', vehicle: 'x', seen: false, check: { total: 3, dv: 16, d10Roll: 5, applied_modifiers: [] } });
  await click('Look for it');
  expect(sent()).toEqual(['/api/game/vehicle-spot', { campaign_id: 'a', combatant_id: 'ann' }]);
  post.mockRejectedValue(new Error('Refused'));
  await click('Open it');
  expect(container.querySelector('[role="alert"]')!.textContent).toBe('Refused');
});
